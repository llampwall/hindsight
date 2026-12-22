// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

// weapon_models.go builds weapon models on request: one GLB per (weapon, weapon model) pair, the
// weapon drawn with the weapon model's permutation on every region it lists
// (himap.Arsenal.ArmeWeaponModel, the customization globals' themes). A weapon model is the game
// menu's "Weapon Model" item (The Surgeon, Corpsewrap, Inferno Bandit), not its "Weapon Kit".
// Weapon models are never built up front: a weapon model StringID is shared across weapons, so
// the key is always the pair, `<weapon key>@model-<hex>`. The files live in
// <data>\weapons\models\r<WeaponModelRevision>, keyed by their inputs and this builder's
// revision, never by the app build. They are not drawn in the scene yet: that waits for the
// film's weapon model source.

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/parallel"
	"github.com/llampwall/infinite-theater-3d/internal/spartanpieces"
	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// WeaponModelRevision is this builder's revision: bump it when a weapon model GLB's content would
// change for the same inputs. It names the folder, so a bump leaves the old files unread.
// 2: the Bandit Evo builds from the M392's record (WeaponModelRecordFor); revision 1 cached its
// pairs as having no weapon model.
// 3: the surface-color glow (shader c1505561, the Inferno Bandit's lava 42b09267) exports its light
// (himap formesEmissives); revision 2 baked it with no emission.
const WeaponModelRevision = 3

// generatorWeaponModelGLB names the chain that produced a weapon model GLB, in its extras.
const generatorWeaponModelGLB = "cmd/infinite-theater-3d build-weapons (halo-infinite-map-images, weapon model)"

// weaponModelKeySep separates the weapon key from the weapon model's hex in a key.
const weaponModelKeySep = "@model-"

// ErrNoWeaponModel: the weapon has no weapon model of that name.
var ErrNoWeaponModel = errors.New("weapons: no such weapon model for this weapon")

// WeaponModelPair is one (weapon, weapon model) request.
type WeaponModelPair struct {
	Weapon      uint32
	WeaponModel uint32
}

// Key is the pair's model key, `<weapon key>@model-<hex>`.
func (p WeaponModelPair) Key() string {
	return fmt.Sprintf("%08x%s%08x", p.Weapon, weaponModelKeySep, p.WeaponModel)
}

// ParseWeaponModelKey parses a weapon model key `<8 hex>@model-<8 hex>` (lower case).
func ParseWeaponModelKey(key string) (WeaponModelPair, bool) {
	w, m, ok := strings.Cut(key, weaponModelKeySep)
	if !ok || len(w) != 8 || len(m) != 8 || strings.ToLower(key) != key {
		return WeaponModelPair{}, false
	}
	wi, err1 := strconv.ParseUint(w, 16, 32)
	mi, err2 := strconv.ParseUint(m, 16, 32)
	if err1 != nil || err2 != nil {
		return WeaponModelPair{}, false
	}
	return WeaponModelPair{Weapon: uint32(wi), WeaponModel: uint32(mi)}, true
}

// WeaponModelsRoot is the folder of every revision's weapon model GLBs. They have a revision of
// their own, so they lie beside the library's revisions, not in one.
func WeaponModelsRoot(dataDir string) string {
	return filepath.Join(dataDir, LibraryName, "models")
}

// WeaponModelDir is the folder of this revision's weapon model GLBs.
func WeaponModelDir(dataDir string) string {
	return filepath.Join(WeaponModelsRoot(dataDir), fmt.Sprintf("r%d", WeaponModelRevision))
}

// noWeaponModelFile is the marker a pair the game has no weapon model for leaves, so a repeat
// request answers without reopening the game files.
func noWeaponModelFile(dir, key string) string { return filepath.Join(dir, key+".nomodel") }

// WeaponModelOptions names a weapon model build's inputs.
type WeaponModelOptions struct {
	// GameRoot is the deploy root; empty auto-detects it.
	GameRoot string
	// DataDir is the data directory; the GLBs land in WeaponModelDir(DataDir).
	DataDir string
	// Map is an installed map key whose index covers the game's weapons (the weapon catalog's).
	Map string
}

// WeaponModelResult is one pair's outcome: the GLB path, or Err (ErrNoWeaponModel for a pair the
// game lacks).
type WeaponModelResult struct {
	Pair WeaponModelPair
	Path string
	Err  error
}

// weaponModelMu serializes weapon model builds: each opens the game's module index.
var weaponModelMu sync.Mutex

// WeaponModelFile returns the cached GLB of pair, or ErrNoWeaponModel when an earlier build found
// no such weapon model; ok false when neither is cached.
func WeaponModelFile(dataDir string, p WeaponModelPair) (path string, ok bool, err error) {
	dir := WeaponModelDir(dataDir)
	full := filepath.Join(dir, FileOf(p.Key()))
	if info, e := os.Stat(full); e == nil && !info.IsDir() {
		return full, true, nil
	}
	if _, e := os.Stat(noWeaponModelFile(dir, p.Key())); e == nil {
		return "", true, fmt.Errorf("%w: %s", ErrNoWeaponModel, p.Key())
	}
	return "", false, nil
}

// BuildWeaponModels builds the GLB of each pair not already cached, through the weapon builder's
// own path (the arsenal, the sight's forced regions, the coating paint, the KTX2 pass). A pair
// the game has no weapon model for gets ErrNoWeaponModel in its result, never the default model.
func BuildWeaponModels(ctx context.Context, opts WeaponModelOptions, pairs []WeaponModelPair) ([]WeaponModelResult, error) {
	weaponModelMu.Lock()
	defer weaponModelMu.Unlock()
	out := make([]WeaponModelResult, len(pairs))
	var todo []int
	for i, p := range pairs {
		out[i].Pair = p
		if path, ok, err := WeaponModelFile(opts.DataDir, p); ok {
			out[i].Path, out[i].Err = path, err
			continue
		}
		todo = append(todo, i)
	}
	if len(todo) == 0 {
		return out, nil
	}
	if opts.Map == "" {
		return out, errors.New("weapons: weapon model build without a map key")
	}
	gameRoot, err := resolveGameRoot(opts.GameRoot)
	if err != nil {
		return out, err
	}
	module, ok := installedModule(gameRoot, opts.Map)
	if !ok {
		return out, fmt.Errorf("map %q is not installed", opts.Map)
	}
	dir := WeaponModelDir(opts.DataDir)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return out, fmt.Errorf("weapon models directory: %w", err)
	}
	t0 := time.Now()
	coats, err := spartanpieces.OpenCoatingWork(spartanpieces.EkurDir(opts.DataDir))
	if err != nil {
		return out, err
	}
	a, err := himap.OuvreArsenal(gameRoot, module)
	if err != nil {
		return out, err
	}
	defer func() { _ = a.Close() }()
	a.SurfaceCote(512) // the weapon library's own cap (Build)
	tOpen := time.Now()
	ids := make([]uint32, 0, len(todo))
	for _, i := range todo {
		ids = append(ids, pairs[i].Weapon)
	}
	weaponicons.ForceSightRegions(ctx, a, ids)
	tSight := time.Now()
	// The pairs build on a bounded pool over the one arsenal, as the weapon library's models do
	// (buildWeapons): the forced regions are set above and only read from here on.
	var meshNs, writeNs atomic.Int64
	err = parallel.Run(ctx, todo, parallel.WorkersFor(ctx), nil, func(ctx context.Context, i int) error {
		p := pairs[i]
		tm := time.Now()
		m, err := a.ArmeWeaponModelDe(ctx, p.Weapon, WeaponModelRecordFor(p.Weapon), p.WeaponModel)
		meshNs.Add(int64(time.Since(tm)))
		if errors.Is(err, himap.ErrRegionsAbsentes) {
			slog.WarnContext(ctx, "weapon model not drawn on this weapon's render model", "pair", p.Key(), "err", err)
		}
		if errors.Is(err, himap.ErrSansWeaponModel) || errors.Is(err, himap.ErrRegionsAbsentes) {
			out[i].Err = fmt.Errorf("%w: %s", ErrNoWeaponModel, p.Key())
			if merr := os.WriteFile(noWeaponModelFile(dir, p.Key()), nil, 0o644); merr != nil { //nolint:gosec // cache marker
				return merr
			}
			return nil
		}
		if err != nil {
			out[i].Err = err
			return nil
		}
		extras := map[string]any{"weap": fmt.Sprintf("%08x", p.Weapon), "weapon_model": fmt.Sprintf("%08x", p.WeaponModel),
			"weapon_model_revision": WeaponModelRevision}
		tw := time.Now()
		_, err = writeModelGLB(ctx, dir, p.Key(), m, coats, generatorWeaponModelGLB, extras)
		writeNs.Add(int64(time.Since(tw)))
		if err != nil {
			out[i].Err = err
			return nil
		}
		out[i].Path = filepath.Join(dir, FileOf(p.Key()))
		return nil
	})
	slog.InfoContext(ctx, "weapon models built", "pairs", len(todo),
		"arsenal_open", tOpen.Sub(t0).Round(time.Millisecond), "sight_regions", tSight.Sub(tOpen).Round(time.Millisecond),
		"mesh_sum", time.Duration(meshNs.Load()).Round(time.Millisecond), "paint_write_sum", time.Duration(writeNs.Load()).Round(time.Millisecond),
		"wall", time.Since(t0).Round(time.Millisecond))
	return out, err
}

// Weapon keys (`weap` TagIds) of the ranked Bandit Evo and the M392 Bandit.
const (
	WeapBanditEvo  = 0x6acdc44d
	WeapBanditM392 = 0x2fb21c87
)

// WeaponModelRecordFor is the weapon whose customization record (and film weapon table record)
// weapon weap's weapon models come from. The ranked Bandit Evo has no record of its own; it wears
// the M392 Bandit's (CONFIRMED by Jordan, 2026-12-20: the two share their weapon models), drawn on
// the Evo's own render model. Every other weapon wears its own record.
func WeaponModelRecordFor(weap uint32) uint32 {
	if weap == WeapBanditEvo {
		return WeapBanditM392
	}
	return weap
}