// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// weapon_models.go builds first-person rigs in a player's weapon model, on request: the weapon's
// rig (its arms, model and clips, as Build writes it) with the weapon model's permutation forced on
// every region it lists, over the sight's forced regions. Every weapon with weapon models draws its
// third-person model in first person (himap TestFirstPersonWeaponModelRegions: no first-person
// block names another `mode`), so the region map is the third-person build's. The record is
// weapons.WeaponModelRecordFor's (the Bandit Evo wears the M392's). The rig file lands beside the
// library's own (content-digest `rig-<hash>.glb`, its textures in the shared depot), so the
// library's file route serves it; <weap>@model-<hex>.rig names it, and .nomodel marks a pair the
// rig cannot draw (no such weapon model, a region the model lacks on another weapon's record, or no
// first-person block).
package firstperson

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/llampwall/infinite-theater-3d/internal/spartanpieces"
	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
)

// ErrNoWeaponModelRig: the pair has no first-person rig in that weapon model.
var ErrNoWeaponModelRig = errors.New("firstperson: no weapon model rig for this weapon")

// weaponModelRigMu serializes the on-request builds: each opens the game's module index.
var weaponModelRigMu sync.Mutex

// weaponModelRigNote is the file naming pair key's rig (its content is the rig file name).
func weaponModelRigNote(dir, key string) string { return filepath.Join(dir, key+".rig") }

func weaponModelRigMarker(dir, key string) string { return filepath.Join(dir, key+".nomodel") }

// WeaponModelRigFile returns the rig file name of pair `key` (`<weap>@model-<hex>`), or
// ErrNoWeaponModelRig when an earlier build found none; ok false when neither is cached.
func WeaponModelRigFile(dataDir, key string) (file string, ok bool, err error) {
	dir := filepath.Join(dataDir, "first-person")
	if raw, e := os.ReadFile(weaponModelRigNote(dir, key)); e == nil {
		name := strings.TrimSpace(string(raw))
		if IsLibraryFileName(name) {
			if _, e := os.Stat(filepath.Join(dir, name)); e == nil {
				return name, true, nil
			}
		}
	}
	if _, e := os.Stat(weaponModelRigMarker(dir, key)); e == nil {
		return "", true, fmt.Errorf("%w: %s", ErrNoWeaponModelRig, key)
	}
	return "", false, nil
}

// BuildWeaponModelRig builds weapon `weap`'s first-person rig in weapon model `model` of record
// `record`'s customization (the rig's file name), or ErrNoWeaponModelRig (marked, never the
// default rig) when the game has no such weapon model for it, its model lacks a region the
// weapon model draws, or it has no first-person block.
func BuildWeaponModelRig(ctx context.Context, opts Options, weap, record, model uint32, key string) (string, error) {
	weaponModelRigMu.Lock()
	defer weaponModelRigMu.Unlock()
	if file, ok, err := WeaponModelRigFile(opts.DataDir, key); ok {
		return file, err
	}
	gameRoot, module, err := ResolveModule(ctx, opts)
	if err != nil {
		return "", err
	}
	dir := filepath.Join(opts.DataDir, "first-person")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	a, err := himap.OuvreArsenal(gameRoot, module)
	if err != nil {
		return "", err
	}
	defer func() { _ = a.Close() }()
	a.SurfaceCote(1024) // the library's own cap (Build)
	none := func(why error) (string, error) {
		if err := os.WriteFile(weaponModelRigMarker(dir, key), nil, 0o644); err != nil { //nolint:gosec // cache marker
			return "", err
		}
		return "", fmt.Errorf("%w: %s: %v", ErrNoWeaponModelRig, key, why)
	}
	weapons, _ := a.ArmesPremierePersonne()
	var src *himap.SourcesArme
	for i := range weapons {
		if weapons[i].Arme == weap {
			src = &weapons[i]
		}
	}
	if src == nil {
		return none(errors.New("no first-person block"))
	}
	recs, err := a.EnregistrementsArmes()
	if err != nil {
		return "", err
	}
	w, err := himap.WeaponModelDeLArme(recs, record, model)
	if errors.Is(err, himap.ErrSansWeaponModel) {
		return none(err)
	}
	if err != nil {
		return "", err
	}
	// A region the model lacks keeps its variant's permutation, as in the third-person build
	// (himap avecRegionsForcees); drawn on another weapon's record (the Evo), every region must be
	// there, as ArmeWeaponModelDe requires.
	if missing, err := a.RegionsAbsentesPremierePersonne(ctx, *src, w); err != nil {
		return "", err
	} else if len(missing) > 0 && record != weap {
		return none(fmt.Errorf("first-person model lacks regions %08x", missing))
	} else if len(missing) > 0 {
		slog.InfoContext(ctx, "first-person weapon model: regions the model lacks keep its variant", "pair", key, "regions", fmt.Sprintf("%08x", missing))
	}
	// The sight's forced regions first (the Evo's Holopoint), then the weapon model's over them.
	force := himap.VarianteModele{}
	if raw, err := a.TagArme(weap); err == nil {
		if sight, err := weaponicons.SightRegions(raw, a.ExtraitTag); err == nil {
			for r, p := range sight {
				force[r] = p
			}
		}
	}
	for r, p := range w.Variante() {
		force[r] = p
	}
	a.ForceRegions(weap, force)
	ekurDir := spartanpieces.EkurDir(opts.DataDir)
	coats, err := spartanpieces.OpenCoatingWork(ekurDir)
	if err != nil {
		return "", err
	}
	dep := &depot{dir: dir, seen: map[string]bool{}}
	memo := &rigMemo{entry: map[cleFull]*rigInFlight{}}
	file, _, err := buildRig(ctx, a, *src, fmt.Sprintf("%08x", weap), dir, dep, coats, memo)
	if err != nil {
		return "", err
	}
	if err := os.WriteFile(weaponModelRigNote(dir, key), []byte(file), 0o644); err != nil { //nolint:gosec // cache note
		return "", err
	}
	return file, nil
}
