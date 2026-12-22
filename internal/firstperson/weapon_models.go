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
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/llampwall/infinite-theater-3d/internal/parallel"
	"github.com/llampwall/infinite-theater-3d/internal/spartanpieces"
	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
)

// ErrNoWeaponModelRig: the pair has no first-person rig in that weapon model.
var ErrNoWeaponModelRig = errors.New("firstperson: no weapon model rig for this weapon")

// weaponModelRigMu serializes the batches (BuildWeaponModelRigs): each opens the game's module index.
var weaponModelRigMu sync.Mutex

// weaponModelRigNote is the file naming pair key's rig (its content is the rig file name).
func weaponModelRigNote(dir, key string) string { return filepath.Join(dir, key+".rig") }

func weaponModelRigMarker(dir, key string) string { return filepath.Join(dir, key+".nomodel") }

// WeaponModelRigFile returns the rig file name of pair `key` (`<weap>@model-<hex>`), or
// ErrNoWeaponModelRig when an earlier build found none; ok false when neither is cached. While the
// library is still read from the old folder (its number equals this build's), a note there counts
// too, but only one written after that library's index: notes name no revision and outlived every
// rebuild in place, so an earlier one may name an older revision's rig.
func WeaponModelRigFile(dataDir, key string) (file string, ok bool, err error) {
	own := LibraryBuildDir(dataDir)
	if file, ok, err := weaponModelRigIn(own, key, time.Time{}); ok {
		return file, ok, err
	}
	if old := LibraryDir(dataDir); old != own {
		if index, e := os.Stat(filepath.Join(old, IndexFile)); e == nil {
			return weaponModelRigIn(old, key, index.ModTime())
		}
	}
	return "", false, nil
}

// weaponModelRigIn is WeaponModelRigFile over one folder, for the notes written after `after`.
func weaponModelRigIn(dir, key string, after time.Time) (file string, ok bool, err error) {
	written := func(path string) bool {
		info, e := os.Stat(path)
		return e == nil && info.ModTime().After(after)
	}
	if note := weaponModelRigNote(dir, key); written(note) {
		if raw, e := os.ReadFile(note); e == nil {
			name := strings.TrimSpace(string(raw))
			if IsLibraryFileName(name) {
				if _, e := os.Stat(filepath.Join(dir, name)); e == nil {
					return name, true, nil
				}
			}
		}
	}
	if written(weaponModelRigMarker(dir, key)) {
		return "", true, fmt.Errorf("%w: %s", ErrNoWeaponModelRig, key)
	}
	return "", false, nil
}

// BuildWeaponModelRig builds weapon `weap`'s first-person rig in weapon model `model` of record
// `record`'s customization (the rig's file name), or ErrNoWeaponModelRig (marked, never the
// default rig) when the game has no such weapon model for it, its model lacks a region the
// weapon model draws, or it has no first-person block.
func BuildWeaponModelRig(ctx context.Context, opts Options, weap, record, model uint32, key string) (string, error) {
	res, err := BuildWeaponModelRigs(ctx, opts, []WeaponModelRigPair{{Weapon: weap, Record: record, Model: model, Key: key}})
	if err != nil {
		return "", err
	}
	return res[0].File, res[0].Err
}

// WeaponModelRigPair is one first-person weapon model rig request: weapon Weapon drawn in weapon
// model Model of record Record's customization, cached under Key (`<weap>@model-<hex>`).
type WeaponModelRigPair struct {
	Weapon, Record, Model uint32
	Key                   string
}

// WeaponModelRigResult is one pair's outcome: the rig's file name, or Err (ErrNoWeaponModelRig for
// a pair with no such rig, marked).
type WeaponModelRigResult struct {
	File string
	Err  error
}

// weaponModelRigPlan is one pair's resolved inputs, read before any rig is built: its weapon's
// first-person sources and the regions its build forces (the sight's, then the weapon model's).
type weaponModelRigPlan struct {
	i     int
	src   himap.SourcesArme
	force himap.VarianteModele
}

// BuildWeaponModelRigs builds the first-person rig of each pair not already cached with ONE
// arsenal open, the first-person weapon list and the weapon records read once. Each pair's rig is
// the one BuildWeaponModelRig always wrote (the same forced regions, a fresh depot and rig memo
// per pair, so the same content-digest file). Pairs on distinct weapons build in parallel
// (rigPoolSize); pairs on the same weapon go in successive rounds, since the forced regions are
// per weapon on the arsenal (himap ForceRegions, not safe alongside a running build). The error
// is the batch's own (the game files, the folder); a pair's own failure is in its result.
func BuildWeaponModelRigs(ctx context.Context, opts Options, pairs []WeaponModelRigPair) ([]WeaponModelRigResult, error) {
	weaponModelRigMu.Lock()
	defer weaponModelRigMu.Unlock()
	out := make([]WeaponModelRigResult, len(pairs))
	var todo []int
	for i, p := range pairs {
		if file, ok, err := WeaponModelRigFile(opts.DataDir, p.Key); ok {
			out[i] = WeaponModelRigResult{File: file, Err: err}
			continue
		}
		todo = append(todo, i)
	}
	if len(todo) == 0 {
		return out, nil
	}
	t0 := time.Now()
	gameRoot, module, err := ResolveModule(ctx, opts)
	if err != nil {
		return out, err
	}
	dir := LibraryBuildDir(opts.DataDir)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return out, err
	}
	a, err := himap.OuvreArsenal(gameRoot, module)
	if err != nil {
		return out, err
	}
	defer func() { _ = a.Close() }()
	a.SurfaceCote(1024) // the library's own cap (Build)
	tOpen := time.Now()
	none := func(i int, why error) error {
		key := pairs[i].Key
		if err := os.WriteFile(weaponModelRigMarker(dir, key), nil, 0o644); err != nil { //nolint:gosec // cache marker
			return err
		}
		out[i].Err = fmt.Errorf("%w: %s: %v", ErrNoWeaponModelRig, key, why)
		return nil
	}
	weapons, _ := a.ArmesPremierePersonne()
	srcOf := map[uint32]himap.SourcesArme{}
	for _, s := range weapons {
		srcOf[s.Arme] = s
	}
	recs, err := a.EnregistrementsArmes()
	if err != nil {
		return out, err
	}
	coats, err := spartanpieces.OpenCoatingWork(spartanpieces.EkurDir(opts.DataDir))
	if err != nil {
		return out, err
	}
	tLists := time.Now()
	var plans []weaponModelRigPlan
	for _, i := range todo {
		p := pairs[i]
		src, ok := srcOf[p.Weapon]
		if !ok {
			if err := none(i, errors.New("no first-person block")); err != nil {
				return out, err
			}
			continue
		}
		w, err := himap.WeaponModelDeLArme(recs, p.Record, p.Model)
		if errors.Is(err, himap.ErrSansWeaponModel) {
			if err := none(i, err); err != nil {
				return out, err
			}
			continue
		}
		if err != nil {
			out[i].Err = err
			continue
		}
		// A region the model lacks keeps its variant's permutation, as in the third-person build
		// (himap avecRegionsForcees); drawn on another weapon's record (the Evo), every region must
		// be there, as ArmeWeaponModelDe requires.
		if missing, err := a.RegionsAbsentesPremierePersonne(ctx, src, w); err != nil {
			out[i].Err = err
			continue
		} else if len(missing) > 0 && p.Record != p.Weapon {
			if err := none(i, fmt.Errorf("first-person model lacks regions %08x", missing)); err != nil {
				return out, err
			}
			continue
		} else if len(missing) > 0 {
			slog.InfoContext(ctx, "first-person weapon model: regions the model lacks keep its variant", "pair", p.Key, "regions", fmt.Sprintf("%08x", missing))
		}
		// The sight's forced regions first (the Evo's Holopoint), then the weapon model's over them.
		force := himap.VarianteModele{}
		if raw, err := a.TagArme(p.Weapon); err == nil {
			if sight, err := weaponicons.SightRegions(raw, a.ExtraitTag); err == nil {
				for r, pm := range sight {
					force[r] = pm
				}
			}
		}
		for r, pm := range w.Variante() {
			force[r] = pm
		}
		plans = append(plans, weaponModelRigPlan{i: i, src: src, force: force})
	}
	tRegions := time.Now()
	// The forced regions are per weapon on an arsenal, so each round (at most one pair per weapon)
	// gets an arsenal of its own, the first the one already open, and every pair of every round
	// builds on one bounded pool: a weapon carried in several weapon models no longer waits round
	// after round.
	rounds := weaponModelRigRounds(plans)
	arsenals := []*himap.Arsenal{a}
	defer func() {
		for _, x := range arsenals[1:] {
			_ = x.Close()
		}
	}()
	type job struct {
		a  *himap.Arsenal
		pl weaponModelRigPlan
	}
	var jobs []job
	for r, round := range rounds {
		if r >= len(arsenals) {
			x, err := himap.OuvreArsenal(gameRoot, module)
			if err != nil {
				return out, err
			}
			x.SurfaceCote(1024)
			arsenals = append(arsenals, x)
		}
		for _, pl := range round {
			arsenals[r].ForceRegions(pairs[pl.i].Weapon, pl.force)
			jobs = append(jobs, job{a: arsenals[r], pl: pl})
		}
	}
	// Round-robin dispatch over the rounds, so the first workers take distinct weapons.
	order := weaponModelRigOrder(rounds)
	tArsenals := time.Now()
	var rigNs atomic.Int64
	err = parallel.Run(ctx, order, rigPoolSize(ctx), nil, func(ctx context.Context, k int) error {
		jb := jobs[k]
		pl := jb.pl
		p := pairs[pl.i]
		dep := &depot{dir: dir, seen: map[string]bool{}}
		memo := &rigMemo{entry: map[cleFull]*rigInFlight{}}
		tr := time.Now()
		file, _, err := buildRig(ctx, jb.a, pl.src, fmt.Sprintf("%08x", p.Weapon), dir, dep, coats, memo)
		rigNs.Add(int64(time.Since(tr)))
		if err != nil {
			out[pl.i].Err = err
			return nil
		}
		if err := os.WriteFile(weaponModelRigNote(dir, p.Key), []byte(file), 0o644); err != nil { //nolint:gosec // cache note
			out[pl.i].Err = err
			return nil
		}
		out[pl.i].File = file
		return nil
	})
	slog.InfoContext(ctx, "first-person weapon model rigs built", "pairs", len(todo), "rigs", len(plans), "arsenals", len(arsenals),
		"workers", rigPoolSize(ctx), "arsenal_open", tOpen.Sub(t0).Round(time.Millisecond), "listings", tLists.Sub(tOpen).Round(time.Millisecond),
		"regions", tRegions.Sub(tLists).Round(time.Millisecond), "more_arsenals", tArsenals.Sub(tRegions).Round(time.Millisecond),
		"rig_sum", time.Duration(rigNs.Load()).Round(time.Millisecond), "rig_wall", time.Since(tArsenals).Round(time.Millisecond))
	return out, err
}

// weaponModelRigOrder is the dispatch order of the rounds' jobs (numbered round after round):
// the first job of every round, then the second, and so on.
func weaponModelRigOrder(rounds [][]weaponModelRigPlan) []int {
	var start []int
	n, longest := 0, 0
	for _, r := range rounds {
		start = append(start, n)
		n += len(r)
		longest = max(longest, len(r))
	}
	order := make([]int, 0, n)
	for k := 0; k < longest; k++ {
		for r, round := range rounds {
			if k < len(round) {
				order = append(order, start[r]+k)
			}
		}
	}
	return order
}

// weaponModelRigRounds splits plans into rounds holding at most one plan per weapon, in order. A
// weapon's plans with no forced region go first (ForceRegions ignores an empty set; each round has
// its own arsenal, so this only keeps the order stable).
func weaponModelRigRounds(plans []weaponModelRigPlan) [][]weaponModelRigPlan {
	ordered := append([]weaponModelRigPlan(nil), plans...)
	sort.SliceStable(ordered, func(i, j int) bool { return len(ordered[i].force) == 0 && len(ordered[j].force) > 0 })
	var rounds [][]weaponModelRigPlan
	next := map[uint32]int{}
	for _, pl := range ordered {
		weap := pl.src.Arme
		r := next[weap]
		next[weap] = r + 1
		if r == len(rounds) {
			rounds = append(rounds, nil)
		}
		rounds[r] = append(rounds[r], pl)
	}
	return rounds
}
