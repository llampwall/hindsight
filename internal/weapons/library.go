// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

// library.go builds the weapon model library on demand: one GLB per model key (every weapon in
// the catalog, the game's grenade projectiles, the equipment objects of the title's manifest
// (equipment.go), and the Spartan body), into the weapons folder of
// the data directory, then writes index.json (with each weapon's red-reticle range, reticle.go).
// It reuses the same per-model builders the build-weapon and build-spartan commands use (mapmesh),
// so the GLBs are byte-compatible with what a single-weapon build produces.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/mapmesh"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/parallel"
	"github.com/llampwall/infinite-theater-3d/internal/refdata"
	"github.com/llampwall/infinite-theater-3d/internal/spartanpieces"
	"github.com/llampwall/infinite-theater-3d/internal/texcompress"
	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"
)

// Options names a library build's inputs.
type Options struct {
	// Catalog is the set of model keys to build (from Discover).
	Catalog Catalog
	// GameRoot is the deploy root; empty auto-detects it.
	GameRoot string
	// DataDir is the data directory; the library lands in <DataDir>/weapons.
	DataDir string
	// Only, when non-empty, limits the weapon models this build writes to the catalog keys it
	// names (the ranked set, built by the first load; the rest of the catalog is the full
	// build's). Everything else runs as a full build, and the index's key list stays the full
	// catalog; the index is then marked partial (Index.Partial).
	Only []string
}

// Result summarizes a library build.
type Result struct {
	Built    int
	Skipped  int
	Coatings int
	Bytes    int64
	Seconds  float64
}

// Build builds the whole library described by opts.Catalog into <DataDir>/weapons and writes
// index.json. A weapon whose model cannot be read is marked with an empty <key>.none file (the
// view falls back to a placeholder) and the build continues. The grenade projectiles and the
// Spartan are always attempted. announce (nil accepted) receives a one-line log at each step.
func Build(ctx context.Context, opts Options, announce func(string)) (Result, error) {
	if announce == nil {
		announce = func(string) {}
	}
	start := time.Now()
	if opts.Catalog.Map == "" {
		return Result{}, errors.New("weapons: catalog has no map key")
	}
	gameRoot, err := resolveGameRoot(opts.GameRoot)
	if err != nil {
		return Result{}, err
	}
	module, ok := installedModule(gameRoot, opts.Catalog.Map)
	if !ok {
		return Result{}, fmt.Errorf("map %q is not installed", opts.Catalog.Map)
	}
	dir := LibraryBuildDir(opts.DataDir)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return Result{}, fmt.Errorf("weapons directory: %w", err)
	}

	ekurDir := spartanpieces.EkurDir(opts.DataDir)
	coats, err := spartanpieces.OpenCoatingWork(ekurDir)
	if err != nil {
		return Result{}, err
	}
	if coats == nil {
		slog.WarnContext(ctx, "weapon library without coatings: no ekur reference")
	}
	// Stamp of the export read by this build: the server compares it with the current
	// export to decide when a rebuild is due ("" when the build ran without an export).
	stamp, err := spartanpieces.EkurStamp(ekurDir)
	if err != nil {
		slog.WarnContext(ctx, "ekur stamp could not be read", "err", err)
	}
	a, err := himap.OuvreArsenal(gameRoot, module)
	if err != nil {
		return Result{}, err
	}
	// LOCAL-CHANGE (infinite-theater-3d): weapon models read hard-surface textures at 512
	// (the weapon is small on screen; the KTX2 pass keeps GPU memory in check).
	a.SurfaceCote(512)
	defer func() {
		if err := a.Close(); err != nil {
			slog.WarnContext(ctx, "closing arsenal", "err", err)
		}
	}()

	// The weapon models this build writes: all the catalog's, or the keys opts.Only names, in
	// catalog order (the ranked set, when set). The tail and the index's key list are the full
	// catalog's in both cases; only the index's partial flag records the subset.
	buildKeys, partial := buildKeysFor(opts.Catalog.Keys, opts.Only)
	// The region each weapon's sight draws on its model (the Bandit Evo's Holopoint), before any
	// weapon is built (weaponicons/sight_regions.go).
	ids := make([]uint32, 0, len(buildKeys))
	for _, k := range buildKeys {
		if id, err := parseKey(k); err == nil {
			ids = append(ids, id)
		}
	}
	weaponicons.ForceSightRegions(ctx, a, ids)

	var res Result
	w := modelWriter{a: a, dir: dir, coats: coats}
	// The weapon models are the bulk of the library build; report them per unit through the
	// runner's reporter (nil out of band), leaving the tail (grenades, equipment, Spartan,
	// index) to the runner's own 1 on success.
	rep := meshjobs.ProgressFromContext(ctx)
	if err := buildWeapons(ctx, w, buildKeys, &res, announce, rep); err != nil {
		return res, err
	}
	// The tail (other models, the tag passes, the coatings, the index) reports each step to the
	// runner over the last fifth of the bar, named, and logs how long each step took.
	tail := &tailProgress{ctx: ctx, rep: rep, next: announce, total: tailSteps}
	defer tail.finish()
	announce = tail.step
	announce("building grenade projectiles")
	if err := buildGrenades(ctx, a, gameRoot, module, dir, &res); err != nil {
		return res, err
	}
	announce("building equipment objects")
	labels := refdata.Labels()
	equipment, err := buildEquipment(ctx, w, planEquipment(labels.EquipmentFamilies, labels.DeployedEquipment), &res)
	if err != nil {
		return res, err
	}
	// The vehicle models are their own job (BuildVehicles), queued after setup: ranked matches
	// draw none, so the first load no longer waits for them.
	announce("building spartan body")
	if n, err := buildSpartanModel(ctx, gameRoot, module, dir); err != nil {
		return res, fmt.Errorf("spartan: %w", err)
	} else {
		res.Built++
		res.Bytes += n
	}

	idx := NewIndex(opts.Catalog.Keys, generatorLibrary)
	idx.EkurStamp = stamp
	idx.Equipment = equipment
	idx.Partial = partial
	if err := readTagFields(ctx, a, tagSource{gameRoot, module, dir}, &idx, announce); err != nil {
		return res, err
	}
	if idx.ShotEffects != nil {
		if err := buildProjectiles(ctx, a, gameRoot, module, dir, idx.ShotEffects, &res); err != nil {
			return res, err
		}
	}
	announce("building the stored matches' weapon charms")
	idx.Charms = readCharms(ctx, a, gameRoot, module, dir, opts.DataDir, idx.WeapKeys, &res)
	announce("building deployed equipment models")
	if idx.DeployedModels, err = buildDeployedModels(ctx, a, gameRoot, module, dir, &res); err != nil {
		return res, err
	}
	if coats != nil {
		announce("finishing the coatings")
		idx.Coatings, err = coats.Finish(ctx, a, dir)
		if err != nil {
			return res, err
		}
		res.Coatings = idx.Coatings.Coatings
		res.Bytes += idx.Coatings.Bytes
	}
	announce("writing the index")
	if err := writeIndex(dir, idx); err != nil {
		return res, err
	}
	res.Seconds = time.Since(start).Seconds()
	return res, nil
}

// buildKeysFor selects the catalog keys a build writes weapon models for: all of them when
// only is empty, the ones it names (in catalog order) otherwise, and reports whether only
// filtered the catalog down to a subset (the index's partial flag).
func buildKeysFor(catalog, only []string) (keys []string, partial bool) {
	if len(only) == 0 {
		return catalog, false
	}
	set := make(map[string]bool, len(only))
	for _, k := range only {
		set[k] = true
	}
	keys = make([]string, 0, len(only))
	for _, k := range catalog {
		if set[k] {
			keys = append(keys, k)
		}
	}
	return keys, len(keys) < len(catalog)
}

// tailSteps is the number of steps the library build announces after the weapon models (the
// other models, the tag passes, the coatings, the index); a build that skips some (no coatings)
// ends before its last share, and the runner sets 1 on success.
const tailSteps = 26

// tailProgress reports the steps after the weapon models, which used to run under a bar frozen at
// the last weapon ("192/192"): each step takes the next share of 0.8..1, under its own name, and
// the time the previous step took is logged.
type tailProgress struct {
	ctx   context.Context
	rep   meshjobs.ProgressReporter
	next  func(string)
	total int
	done  int
	stage string
	at    time.Time
}

func (t *tailProgress) step(stage string) {
	t.finish()
	t.stage, t.at = stage, time.Now()
	if t.rep != nil {
		frac := 0.8 + 0.2*float64(t.done)/float64(t.total)
		t.rep.Report(min(frac, 0.99), stage)
	}
	t.done++
	t.next(stage)
}

// finish logs the running step's duration (nothing before the first step).
func (t *tailProgress) finish() {
	if t.stage == "" {
		return
	}
	slog.InfoContext(t.ctx, "weapons library step", "step", t.stage, "seconds", time.Since(t.at).Seconds())
	t.stage = ""
}

// vehicleModelKeys are the game chassis used by the replay's vehicle families: Warthog,
// Mongoose, Ghost, Scorpion, Wasp, Banshee, Wraith, Chopper; then Falcon (0000254b), Shade
// (000df0c4), the Banished auto turret (038df01a, a map element), and the two fixed turret
// chassis the film names (3a8060e2, the gatling and mortar post; b857fb95, the generic turret),
// all read on the installed game 2026-11-21. The Shade Turret emplacement (c52938d3, the chassis the
// film names on Deadlock) is its own base that mounts the Shade gun 000df0c4 at its "turret" marker
// (Library docs/SOLVED.md, Vehicle effects and moving parts; `libtool about c52938d3`, 2026-12-08),
// so its gunner seat comes through mountedSeats. A key the game does not carry is skipped.
var vehicleModelKeys = []string{"fe32c0f4", "af31ab1a", "5b80c406", "0000d3db", "b65b3b4a", "000026ed", "00002706", "002ba902",
	"0000254b", "000df0c4", "038df01a", "3a8060e2", "b857fb95", "c52938d3"}

// vehicleSeatNames are the seat markers of a vehicle's render model, by object key, named by the
// seat index the view reads (`vehicleSeats[ride.seat]`). The Warthog's gunner seat is not on the
// chassis: each turret the chassis mounts carries it as `warthog_g` (3c771797, node 1) on its own
// model (chaingun dd7f9102 mode c0803caa (-0.121, -0.001, 0.319), Gauss 64b925eb mode 9c7f3b54 and
// rocket bcfb852f mode be74e831 (-0.121, -0.001, 0.319); `libtool markers <id> -name warthog_g`,
// 2026-12-08); the chassis mode 561f2ca7 has no such marker. mountedSeats composes it through the
// chassis marker the turret is mounted at. Seat 2 is the film's gunner seat on the Warthog family
// (`object-parent-state` i10, third_party/film-decoder replay/document_vehicles.go VehicleRide.Seat).
// The emplacements carry their one gunner seat on their own model, named by the seat block's
// `marker name` (= its label): the Shade 000df0c4 seat 0 `shade_d` (314fb620, flags driver+gunner,
// mode fa88c317 node 1 (-0.096, -0.025, -0.115)); both fixed turret chassis seat 0 `turret_g`
// (f74760e6, flags gunner), the Scrap Cannon post 3a8060e2 (mode 1c645961, node 0 b_pedestal) and
// the generic turret b857fb95 (mode 1c8f09d8), both at (-0.391, 0, 0.250) (`libtool tag <id> -grep
// seats`, `libtool markers <id> -name <hash>`, 2026-12-08).
var vehicleSeatNames = map[string]map[string]string{
	"fe32c0f4": {"driver": "0", "passenger": "1"},
	"5b80c406": {"ghost_d": "0"},
	"dd7f9102": {"warthog_g": "2"},
	"64b925eb": {"warthog_g": "2"},
	"bcfb852f": {"warthog_g": "2"},
	"000df0c4": {"shade_d": "0"},
	"3a8060e2": {"turret_g": "0"},
	"b857fb95": {"turret_g": "0"},
}

// mountedSeats returns `seats` (the chassis' own) with the seats of the objects `mounts` poses
// directly on the chassis render model `mode` (one level: the turrets), each moved into the
// chassis frame by the parent marker it is mounted at, the way himap.ObjetMonte poses the child
// (its origin at the marker's model-space frame; a mount with a child marker is not posed there,
// so it is skipped here too). The chassis' own seats are never overwritten.
func mountedSeats(ctx context.Context, a *himap.Arsenal, key string, mode uint32, mounts []himap.Montage, seats map[string][3]float64) map[string][3]float64 {
	out := make(map[string][3]float64, len(seats)+1)
	for k, v := range seats {
		out[k] = v
	}
	for _, mt := range mounts {
		child := fmt.Sprintf("%08x", mt.Objet)
		if len(vehicleSeatNames[child]) == 0 || mt.Enfant != 0 {
			continue
		}
		parent, err := a.MarqueursDuModele(mode, map[uint32]bool{mt.Parent: true})
		if err != nil || len(parent) == 0 {
			slog.WarnContext(ctx, "vehicle mount seat without its parent marker", "vehicle", key, "child", child, "err", err)
			continue
		}
		for seat, p := range vehicleSeats(ctx, a, child, mt.Modele.Mode) {
			if _, own := out[seat]; !own {
				out[seat] = parent[0].Model.Applique(p)
			}
		}
	}
	return out
}

func vehicleSeats(ctx context.Context, a *himap.Arsenal, key string, mode uint32) map[string][3]float64 {
	names := vehicleSeatNames[key]
	wanted := map[uint32]bool{}
	seats := map[uint32]string{}
	for name, seat := range names {
		hash := himap.NomAnimation(name)
		wanted[hash] = true
		seats[hash] = seat
	}
	out := map[string][3]float64{}
	if len(wanted) == 0 {
		return out
	}
	markers, err := a.MarqueursDuModele(mode, wanted)
	if err != nil {
		slog.WarnContext(ctx, "vehicle seat markers unavailable", "vehicle", key, "err", err)
		return out
	}
	for _, marker := range markers {
		out[seats[marker.Nom]] = marker.Model.Trans
	}
	return out
}

// vehicleVariants are the chassis' hlmt variants built as their own model (VehicleVariantKey), each
// drawn with the regions and the mounts that variant names (vehicleMounts). The Warthog's model
// daf7f543 (read on the installed game 2026-11-22 through the Library's chain): `default` mounts
// the chaingun turret vehi dd7f9102 at its `turret` marker, `gauss` the Gauss turret 64b925eb,
// `rocket` the rocket turret bcfb852f, `unarmed` (the Razorback) no turret.
var vehicleVariants = map[string][]string{
	"fe32c0f4": {"unarmed", "gauss", "rocket"},
}

// VehicleVariantKey is the library key of chassis `key` drawn in its variant `variant`.
func VehicleVariantKey(key, variant string) string { return key + "-" + variant }

// vehicleMuzzleNames are the chassis markers a vehicle's shots leave from, read on the installed
// game (2026-11-21, Breaker): the guns rigid with the chassis carry primary_trigger and
// secondary_trigger on the chassis model itself (Ghost, Banshee, Chopper, Wasp, Mongoose, one
// instance per barrel); Warthog, Scorpion and Wraith carry only `turret`, where their separate
// turret object mounts (its own muzzles are on that object, not read here).
var vehicleMuzzleNames = []string{"primary_trigger", "secondary_trigger", "turret"}

// vehicleMuzzles reads the chassis `id`'s weapon markers: per marker name, every instance's
// position in the model's frame (the same frame as vehicleSeats); empty when the model has none.
func vehicleMuzzles(ctx context.Context, a *himap.Arsenal, key string, mode uint32) map[string][][3]float64 {
	wanted := map[uint32]bool{}
	names := map[uint32]string{}
	for _, name := range vehicleMuzzleNames {
		hash := himap.NomAnimation(name)
		wanted[hash] = true
		names[hash] = name
	}
	out := map[string][][3]float64{}
	markers, err := a.MarqueursDuModele(mode, wanted)
	if err != nil {
		slog.WarnContext(ctx, "vehicle weapon markers unavailable", "vehicle", key, "err", err)
		return out
	}
	for _, marker := range markers {
		out[names[marker.Nom]] = append(out[names[marker.Nom]], marker.Model.Trans)
	}
	return out
}

// vehicleMountDepth bounds how deep mounts are followed (The Library's maxAttachmentDepth).
const vehicleMountDepth = 4

// vehicleMounts resolves the mounts variant `variant` of chain c names (MountsOf: the first
// variant for 0) into the models himap draws, each child in the variant the mount names when its
// model carries it, else in its own drawn variant, with the child's own mounts below it. A child
// whose render model is already drawn above it (a model that mounts itself) is not followed.
func vehicleMounts(ctx context.Context, gm *library.Game, c *library.VehicleChain, variant uint32, above map[uint32]bool, depth int) []himap.Montage {
	if depth >= vehicleMountDepth {
		return nil
	}
	var out []himap.Montage
	for _, mt := range c.MountsOf(variant) {
		child, err := gm.ObjectChain(mt.ChildObject, mt.ChildGroup)
		if err != nil || child.RenderModel == 0 || above[child.RenderModel] {
			slog.DebugContext(ctx, "vehicle mount skipped", "parent", fmt.Sprintf("%08x", c.ID),
				"child", fmt.Sprintf("%08x", mt.ChildObject), "group", mt.ChildGroup, "err", err)
			continue
		}
		v := child.Variant
		if mt.ChildVariant != 0 && child.HasVariant(mt.ChildVariant) {
			v = mt.ChildVariant
		}
		below := map[uint32]bool{child.RenderModel: true}
		for k := range above {
			below[k] = true
		}
		out = append(out, himap.Montage{Parent: mt.ParentMarker, Enfant: mt.ChildMarker, Objet: mt.ChildObject,
			Modele:  himap.ModeleMonte{Hlmt: child.Model, Mode: child.RenderModel, Variante: v},
			Enfants: vehicleMounts(ctx, gm, child, v, below, depth+1)})
	}
	return out
}

// vehicleBuild is everything buildVehicleModels hands each vehicle to the worker pool: the
// shared arsenal (its per-build asset cache is shared by the pool, so a render model the base and
// a variant both pose, or that the base and a mounted turret both draw, is decoded once), the one
// module index the chains resolve against, and the output folder.
type vehicleBuild struct {
	a     *himap.Arsenal
	gm    *library.Game
	dir   string
	seats *seatsMemo
	muzz  *muzzMemo
	// shields: the models' energy-shield materials (vehicle_shields.go).
	shields *vehicleShields
}

// modelMemo memoizes a render model's seats or weapon markers (its own markers read once) across
// the vehicles and variants that share a render model. Keyed by render model. The per-key
// sync.Once (memoEntry.once) reads the markers exactly once even when two goroutines ask for the
// same model at the same instant, and the read runs outside the map lock: mu guards only the
// lookup and insert, so different models' markers are read in parallel.
type modelMemo[V any] struct {
	mu    sync.Mutex
	table map[uint32]*memoEntry[V]
	read  func(ctx context.Context, a *himap.Arsenal, key string, mode uint32) V
}

// memoEntry is one render model's memo slot: a sync.Once that reads exactly once and the value.
type memoEntry[V any] struct {
	once sync.Once
	val  V
}

// get returns the memoized value for the render model `mode`, reading it on first use.
func (m *modelMemo[V]) get(ctx context.Context, a *himap.Arsenal, key string, mode uint32) V {
	m.mu.Lock()
	if m.table == nil {
		m.table = map[uint32]*memoEntry[V]{}
	}
	e, ok := m.table[mode]
	if !ok {
		e = &memoEntry[V]{}
		m.table[mode] = e
	}
	m.mu.Unlock()
	e.once.Do(func() { e.val = m.read(ctx, a, key, mode) })
	return e.val
}

// seatsMemo memoizes a render model's seats.
type seatsMemo struct {
	modelMemo[map[string][3]float64]
}

// muzzMemo memoizes a render model's weapon markers.
type muzzMemo struct {
	modelMemo[map[string][][3]float64]
}

// vehicleOutcome is one vehicle's result from the parallel build pool, keyed by its position in
// the keys slice (never by completion order), so the merge after the pool sums res exactly as the
// old sequential loop did regardless of dispatch order.
type vehicleOutcome struct {
	bytes   int64
	skipped bool
}

// buildVehicleModels writes each chassis' GLB, and its variants', from the model chain The
// Library's reader names (library.VehicleChain: root hlmt, its render model, the drawn variant
// and that variant's mounts), drawn by himap.ObjetMonte. The chassis and the Warthog's variants
// are independent, so they run on a bounded worker pool (internal/parallel, sized from
// GOMAXPROCS and never above it) over one shared module index; the arsenal's asset cache and the
// seats/muzzle memos mean a render model the base and a variant both pose is decoded and read once.
func buildVehicleModels(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string, res *Result) error {
	paths, err := himap.GeometrySearchPathMonde(gameRoot, module)
	if err != nil {
		return fmt.Errorf("vehicle chain: %w", err)
	}
	gm, err := library.OpenModules(paths...)
	if err != nil {
		return fmt.Errorf("vehicle chain: %w", err)
	}
	defer func() { _ = gm.Close() }()
	// The build's arsenal holds one decoded asset per render model it poses; drop the cache when
	// the step ends so the assets are freed (the build keeps the arsenal for the later tag reads,
	// which do not pose these render models).
	defer a.ResetAssetCache()

	b := vehicleBuild{
		a:       a,
		gm:      gm,
		dir:     dir,
		seats:   &seatsMemo{modelMemo[map[string][3]float64]{read: vehicleSeats}},
		muzz:    &muzzMemo{modelMemo[map[string][][3]float64]{read: vehicleMuzzles}},
		shields: newVehicleShields(a, gameRoot, module, dir),
	}
	defer b.shields.close(ctx)
	outcomes := make([]vehicleOutcome, len(vehicleModelKeys))
	err = parallel.Run(ctx, parallel.Sequence(len(vehicleModelKeys)), parallel.WorkersFor(ctx), nil,
		func(ctx context.Context, i int) error {
			o, berr := b.buildOne(ctx, vehicleModelKeys[i])
			outcomes[i] = o
			return berr
		})
	if err != nil {
		return err
	}
	for _, o := range outcomes {
		if o.skipped {
			res.Skipped++
			continue
		}
		res.Built++
		res.Bytes += o.bytes
	}
	return nil
}

// buildOne resolves and writes one chassis and its variants, returning its outcome and any error.
// A vehicle whose chain or model cannot be read, or a variant the model does not carry or that
// cannot be read, is skipped (marked), as the sequential build did — those are not errors. A GLB
// or marker write failure IS an error and is returned: before this step ran in parallel that
// error stopped the whole build, and a silently skipped write would mark the job done with
// vehicles missing.
func (b *vehicleBuild) buildOne(ctx context.Context, key string) (vehicleOutcome, error) {
	id, err := parseKey(key)
	if err != nil {
		// parseKey only fails on a non-hex key; vehicleModelKeys are all valid, so this is
		// unreachable for a built-in key. Treated as a skip, never a hard failure.
		slog.WarnContext(ctx, "vehicle key unreadable", "vehicle", key, "err", err)
		return vehicleOutcome{skipped: true}, nil
	}
	c, err := b.gm.VehicleChain(id)
	if err != nil || c.RenderModel == 0 {
		slog.WarnContext(ctx, "vehicle without a model chain", "vehicle", key, "err", err)
		if werr := writeMarker(b.dir, key); werr != nil {
			return vehicleOutcome{skipped: true}, fmt.Errorf("vehicle %s marker: %w", key, werr)
		}
		return vehicleOutcome{skipped: true}, nil
	}
	above := map[uint32]bool{c.RenderModel: true}
	drawn := c.Variant
	seats := b.seats.get(ctx, b.a, key, c.RenderModel)
	muzzles := b.muzz.get(ctx, b.a, key, c.RenderModel)

	n, skipped, werr := b.writeChassis(ctx, key, c, drawn, above, seats, muzzles)
	if werr != nil {
		return vehicleOutcome{skipped: true}, werr
	}
	if skipped {
		return vehicleOutcome{skipped: true}, nil
	}
	// A variant shares the chassis' render model, hence its seats and muzzles.
	for _, variant := range vehicleVariants[key] {
		vbytes, werr := b.writeVariant(ctx, key, c, variant, above, seats, muzzles)
		if werr != nil {
			return vehicleOutcome{bytes: n}, werr
		}
		n += vbytes
	}
	return vehicleOutcome{bytes: n}, nil
}

// writeChassis draws the chassis in `drawn` (its drawn variant) and writes its GLB. It returns
// the byte count and a skip flag (true when the model has no visible triangle, so the caller
// marks the vehicle instead of building it); a GLB or marker write failure is returned as an
// error (the caller propagates it, which stops the build, as the sequential build did).
func (b *vehicleBuild) writeChassis(ctx context.Context, key string, c *library.VehicleChain, drawn uint32,
	above map[uint32]bool, seats map[string][3]float64, muzzles map[string][][3]float64) (int64, bool, error) {
	model := himap.ModeleMonte{Hlmt: c.Model, Mode: c.RenderModel, Variante: drawn}
	montages := vehicleMounts(ctx, b.gm, c, drawn, above, 0)
	m, mounts, err := b.a.ObjetMonte(ctx, model, montages)
	if errors.Is(err, himap.ErrSansModele) {
		if werr := writeMarker(b.dir, key); werr != nil {
			return 0, true, fmt.Errorf("vehicle %s marker: %w", key, werr)
		}
		return 0, true, nil
	}
	if err != nil {
		return 0, false, err
	}
	extras := map[string]any{"vehi": key, "vehicleSeats": mountedSeats(ctx, b.a, key, c.RenderModel, montages, seats),
		"vehicleMuzzles": muzzles, "vehicleMounts": mounts}
	if sh := b.shields.forModel(ctx, m); sh != nil {
		extras["shieldMaterials"] = sh
	}
	n, werr := writeModelGLB(ctx, b.dir, key, m, nil, generatorWeapon, extras)
	if werr != nil {
		return 0, false, fmt.Errorf("vehicle %s: %w", key, werr)
	}
	return n, false, nil
}

// writeVariant draws one named variant of the chassis and writes its GLB, returning its byte
// count and any error. The model lacking the variant, or the variant being unreadable, is NOT an
// error (the sequential build logged and skipped it); a GLB write failure is an error and is
// returned.
func (b *vehicleBuild) writeVariant(ctx context.Context, key string, c *library.VehicleChain, variant string,
	above map[uint32]bool, seats map[string][3]float64, muzzles map[string][][3]float64) (int64, error) {
	name := himap.NomAnimation(variant)
	if !c.HasVariant(name) {
		slog.WarnContext(ctx, "vehicle variant absent from its model", "vehicle", key, "variant", variant)
		return 0, nil
	}
	montages := vehicleMounts(ctx, b.gm, c, name, above, 0)
	vm, vn, err := b.a.ObjetMonte(ctx, himap.ModeleMonte{Hlmt: c.Model, Mode: c.RenderModel, Variante: name}, montages)
	if err != nil {
		slog.WarnContext(ctx, "vehicle variant unreadable", "vehicle", key, "variant", variant, "err", err)
		return 0, nil
	}
	vx := map[string]any{"vehi": key, "vehicleSeats": mountedSeats(ctx, b.a, key, c.RenderModel, montages, seats),
		"vehicleMuzzles": muzzles, "vehicleMounts": vn}
	if sh := b.shields.forModel(ctx, vm); sh != nil {
		vx["shieldMaterials"] = sh
	}
	n, werr := writeModelGLB(ctx, b.dir, VehicleVariantKey(key, variant), vm, nil, generatorWeapon, vx)
	if werr != nil {
		return 0, fmt.Errorf("vehicle %s %s: %w", key, variant, werr)
	}
	return n, nil
}

// tagSource names where the index's tag-read fields come from and where their files go.
type tagSource struct{ gameRoot, module, dir string }

// readTagFields fills the index fields read from the weapons' tags: the red-reticle ranges and
// the team banners (whose images land in src.dir).
func readTagFields(ctx context.Context, a *himap.Arsenal, src tagSource, idx *Index, announce func(string)) error {
	var err error
	announce("reading red reticle ranges")
	if idx.ReticleRanges, err = readReticleRanges(ctx, src.gameRoot, src.module, idx.WeapKeys); err != nil {
		return fmt.Errorf("red reticle ranges: %w", err)
	}
	announce("reading team banners")
	if idx.Banners, err = readBanners(ctx, a, src.gameRoot, src.module, src.dir, idx.WeapKeys); err != nil {
		return fmt.Errorf("team banners: %w", err)
	}
	announce("reading weapon idle effects")
	if idx.IdleEffects, err = readIdleEffects(ctx, a, src.gameRoot, src.module, src.dir, idx.WeapKeys); err != nil {
		return fmt.Errorf("idle effects: %w", err)
	}
	announce("reading weapon shot effects")
	if idx.ShotEffects, err = readShotEffects(ctx, a, src.gameRoot, src.module, src.dir, idx.WeapKeys); err != nil {
		return fmt.Errorf("shot effects: %w", err)
	}
	announce("reading the shield impact effect")
	if idx.ShieldHit, err = readShieldHit(ctx, a, src.gameRoot, src.module, src.dir); err != nil {
		return fmt.Errorf("shield impact: %w", err)
	}
	announce("reading the S7 scope lens")
	if idx.ScopeLens, err = readScopeLens(ctx, a, src.dir); err != nil {
		return fmt.Errorf("scope lens: %w", err)
	}
	announce("reading the shield events")
	if idx.ShieldEvents, err = readShieldEvents(ctx, a, src.gameRoot, src.module, src.dir); err != nil {
		return fmt.Errorf("shield events: %w", err)
	}
	announce("reading the shroud screen material")
	if idx.Shroud, err = readShroud(ctx, a, src.gameRoot, src.module, src.dir); err != nil {
		return fmt.Errorf("shroud material: %w", err)
	}
	announce("reading the drop wall")
	if idx.DropWall, err = readDropWall(ctx, a, src.gameRoot, src.module, src.dir, nil); err != nil {
		return fmt.Errorf("drop wall: %w", err)
	}
	announce("reading the pad glows")
	idx.PadGlows = readPadGlows(ctx, a, src.gameRoot, src.module, src.dir)
	announce("reading the active camo distortion")
	idx.ActiveCamo = readActiveCamo(ctx, a, src.dir, idx.WeapKeys)
	announce("reading the outline patterns")
	idx.OutlinePatterns = readOutlinePatterns(ctx, a, src.dir)
	announce("reading pad offsets")
	keys := append([]string{}, idx.WeapKeys...)
	for _, k := range idx.Equipment {
		keys = append(keys, k)
	}
	idx.PadOffsets = readPadOffsets(ctx, a, keys)
	announce("reading the left hand's IK")
	idx.HandIK = readHandIK(ctx, a, idx.WeapKeys)
	announce("reading ground scales")
	if idx.GroundScales, err = readGroundScales(ctx, src.gameRoot, src.module, keys); err != nil {
		return fmt.Errorf("ground scales: %w", err)
	}
	announce("reading the objective navpoint markers")
	idx.NavpointMarkers = readNavpointMarkers(ctx, a, idx.WeapKeys)
	announce("reading the Spartan's body markers")
	if idx.BodyMarkers, err = readBodyMarkers(ctx, src.gameRoot, src.module, shieldBodyMarkers(idx.ShotEffects)); err != nil {
		return fmt.Errorf("body markers: %w", err)
	}
	announce("reading the held equipment")
	if idx.HeldEquipment, err = readHeldEquipment(ctx, src.gameRoot, src.module, idx.Equipment); err != nil {
		return fmt.Errorf("held equipment: %w", err)
	}
	equipKeys := make([]string, 0, len(idx.Equipment))
	for _, k := range idx.Equipment {
		equipKeys = append(equipKeys, k)
	}
	idx.HeldAttach = readModelMarker(ctx, a, equipKeys, markerGadgetAttach)
	announce("reading the pad item effects")
	if idx.ShotEffects != nil {
		if err := readPadItems(ctx, a, src.gameRoot, src.module, src.dir, equipKeys, idx.ShotEffects); err != nil {
			return fmt.Errorf("pad item effects: %w", err)
		}
	}
	announce("reading the gadget effects")
	if idx.GadgetEffects, err = readGadgetEffects(ctx, a, src.gameRoot, src.module, src.dir, idx.Equipment); err != nil {
		return fmt.Errorf("gadget effects: %w", err)
	}
	return nil
}

// modelWriter names where a build reads its models (the arsenal) and how it writes their GLBs
// (the library folder, the coating work, nil accepted).
type modelWriter struct {
	a     *himap.Arsenal
	dir   string
	coats *spartanpieces.CoatingWork
}

// weaponOutcome is one weapon's result from the parallel build pool, keyed by its position in
// the keys slice given to buildWeapons (never by completion order), so the merge after the
// pool sums res.Built/res.Skipped/res.Bytes exactly as the old sequential loop did regardless
// of dispatch order.
type weaponOutcome struct {
	bytes   int64
	skipped bool
}

// buildWeapons writes the GLB of each weapon of keys on a bounded worker pool
// (internal/parallel), counting them into res (a weapon whose model cannot be read is marked
// with an empty <key>.none file, not an error; any other error is fatal and stops the whole
// build, as it did sequentially). rep (nil accepted) reports progress; a weapon key recorded
// through Runner.Prioritize (meshjobs.PriorityFromContext) is dispatched first, so a match the
// viewer just opened gets its own weapons sooner — the library's index is unaffected, since it
// is built from keys in its own given order (NewIndex), never from build order.
func buildWeapons(ctx context.Context, w modelWriter, keys []string, res *Result, announce func(string), rep meshjobs.ProgressReporter) error {
	total := len(keys)
	outcomes := make([]weaponOutcome, total)
	order := parallel.PriorityOrder(total, func(i int) string { return keys[i] }, meshjobs.PriorityFromContext(ctx))
	err := parallel.Run(ctx, order, parallel.WorkersFor(ctx), func(done int) {
		if rep != nil {
			rep.Report(0.8*float64(done)/float64(total), fmt.Sprintf("%d/%d", done, total))
		}
	}, func(ctx context.Context, i int) error {
		key := keys[i]
		announce("building weapon " + key)
		n, err := buildWeaponModel(ctx, w.a, key, w.dir, w.coats)
		if errors.Is(err, himap.ErrSansModele) {
			if merr := writeMarker(w.dir, key); merr != nil {
				return fmt.Errorf("marker for %s: %w", key, merr)
			}
			outcomes[i] = weaponOutcome{skipped: true}
			return nil
		}
		if err != nil {
			return fmt.Errorf("weapon %s: %w", key, err)
		}
		outcomes[i] = weaponOutcome{bytes: n}
		return nil
	})
	if err != nil {
		return err
	}
	for _, o := range outcomes {
		if o.skipped {
			res.Skipped++
			continue
		}
		res.Built++
		res.Bytes += o.bytes
	}
	return nil
}

// buildWeaponModel writes one weapon's painted GLB (its styled hard surfaces as
// raw images, extras.surfaceBrute and extras.style; the others baked) and
// returns its byte size.
func buildWeaponModel(ctx context.Context, a *himap.Arsenal, key, dir string, coats *spartanpieces.CoatingWork) (int64, error) {
	id, err := parseKey(key)
	if err != nil {
		return 0, err
	}
	m, err := a.Arme(ctx, id)
	if err != nil {
		return 0, err
	}
	return writeModelGLB(ctx, dir, key, m, coats, generatorWeapon, map[string]any{"weap": key})
}

// buildGrenades writes every grenade projectile's GLB, counting them into res (a projectile
// without a model is skipped, not an error). Each projectile's model is the one The Library's
// chain names (library.ObjectChain: root hlmt, its render model, the drawn variant), drawn by
// himap.ObjetMonte, not the byte scan Arsenal.Grenade makes.
func buildGrenades(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string, res *Result) error {
	projs, err := a.ProjectilesDeGrenade()
	if err != nil {
		if errors.Is(err, himap.ErrSansModele) {
			return nil
		}
		return fmt.Errorf("grenades: %w", err)
	}
	paths, err := himap.GeometrySearchPathMonde(gameRoot, module)
	if err != nil {
		return fmt.Errorf("grenade chain: %w", err)
	}
	gm, err := library.OpenModules(paths...)
	if err != nil {
		return fmt.Errorf("grenade chain: %w", err)
	}
	defer func() { _ = gm.Close() }()
	for rank, proj := range projs {
		n, err := buildGrenadeModel(ctx, a, gm, rank, proj, dir)
		if err != nil {
			if errors.Is(err, himap.ErrSansModele) {
				res.Skipped++
				continue
			}
			return fmt.Errorf("grenade %d: %w", rank, err)
		}
		res.Built++
		res.Bytes += n
	}
	return nil
}

// buildGrenadeModel writes one grenade projectile's GLB and returns its byte size.
func buildGrenadeModel(ctx context.Context, a *himap.Arsenal, gm *library.Game, rank int, proj uint32, dir string) (int64, error) {
	c, err := gm.ObjectChain(proj, library.GroupProjectile)
	if err != nil || c.RenderModel == 0 {
		return 0, fmt.Errorf("%w: grenade %d projectile %08x has no model chain (%v)", himap.ErrSansModele, rank, proj, err)
	}
	m, _, err := a.ObjetMonte(ctx, himap.ModeleMonte{Hlmt: c.Model, Mode: c.RenderModel, Variante: c.Variant}, nil)
	if err != nil {
		return 0, err
	}
	return writeModelGLB(ctx, dir, GrenadeKey(rank), m, nil, generatorGrenade, map[string]any{"grenade": rank})
}

// buildProjectiles writes the render model of every weapon's barrel projectile the shot table
// names (`WeaponShot.Projectile`), as a grenade's (`buildGrenadeModel`: The Library's chain from the
// `proj` tag, its hlmt, render model and drawn variant, drawn by himap.ObjetMonte), under
// `ProjectileKey`, and sets each weapon's `Model` to that key. A projectile without a model chain
// (a bullet) is skipped and keeps no key: it draws nothing in flight but its effects.
func buildProjectiles(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string, t *ShotTable, res *Result) error {
	paths, err := himap.GeometrySearchPathMonde(gameRoot, module)
	if err != nil {
		return fmt.Errorf("projectile chain: %w", err)
	}
	gm, err := library.OpenModules(paths...)
	if err != nil {
		return fmt.Errorf("projectile chain: %w", err)
	}
	defer func() { _ = gm.Close() }()
	built := map[string]bool{}
	for key, w := range t.Weapons {
		id, err := parseKey(w.Projectile)
		if err != nil {
			continue
		}
		mk := ProjectileKey(id)
		ok, seen := built[mk]
		if !seen {
			n, err := buildProjectileModel(ctx, a, gm, id, dir)
			switch {
			case errors.Is(err, himap.ErrSansModele):
				res.Skipped++
			case err != nil:
				slog.WarnContext(ctx, "projectile model unreadable", "proj", w.Projectile, "err", err)
			default:
				res.Built++
				res.Bytes += n
				ok = true
			}
			built[mk] = ok
		}
		if ok {
			w.Model = mk
			t.Weapons[key] = w
		}
	}
	return nil
}

// buildProjectileModel writes one barrel projectile's GLB and returns its byte size.
func buildProjectileModel(ctx context.Context, a *himap.Arsenal, gm *library.Game, proj uint32, dir string) (int64, error) {
	c, err := gm.ObjectChain(proj, library.GroupProjectile)
	if err != nil || c.RenderModel == 0 {
		return 0, fmt.Errorf("%w: projectile %08x has no model chain (%v)", himap.ErrSansModele, proj, err)
	}
	m, _, err := a.ObjetMonte(ctx, himap.ModeleMonte{Hlmt: c.Model, Mode: c.RenderModel, Variante: c.Variant}, nil)
	if err != nil {
		return 0, err
	}
	return writeModelGLB(ctx, dir, ProjectileKey(proj), m, nil, generatorGrenade, map[string]any{"proj": fmt.Sprintf("%08x", proj)})
}

// buildSpartanModel writes the Spartan body's animated GLB and returns its byte size, through
// the shared mapmesh builder (which re-opens the arsenal for the skin), so the model is
// identical to build-spartan's output.
func buildSpartanModel(ctx context.Context, gameRoot, module, dir string) (int64, error) {
	target := mapmesh.SpartanTarget{Module: module}
	summary, err := mapmesh.BuildSpartan(ctx, gameRoot, target, filepath.Join(dir, FileOf(KeySpartan)), generatorSpartan, nil)
	if err != nil {
		return 0, err
	}
	return summary.Bytes, nil
}

// parseKey parses a weapon or equipment model key into its `weap` or `eqip` tag GlobalID.
func parseKey(key string) (uint32, error) {
	id, err := strconv.ParseUint(key, 16, 32)
	if err != nil {
		return 0, fmt.Errorf("weapon key %q: not 8 hex digits", key)
	}
	return uint32(id), nil
}

// writeModelGLB writes the model's GLB to dir/FileOf(key) atomically and returns its byte
// size. coats (nil accepted) puts the coating style on the painted materials before the write.
// LOCAL-CHANGE (infinite-theater-3d): the GLB's PNG/JPEG textures are compressed to KTX2
// (Basis UASTC) before the write, the same pass the map build uses.
func writeModelGLB(ctx context.Context, dir, key string, m *himap.MaillageMonde, coats *spartanpieces.CoatingWork,
	generator string, extras map[string]any) (int64, error) {
	glb, err := paintModelGLB(ctx, m, coats, generator, extras)
	if err != nil {
		return 0, err
	}
	// LOCAL-CHANGE (infinite-theater-3d): Workers: 1 — buildWeapons already runs many weapons
	// at once on its own worker pool; texcompress's own internal pool (its default, half the
	// logical CPUs) would otherwise oversubscribe the same cores underneath it.
	glb, _, err = texcompress.CompressGLB(ctx, glb, texcompress.Options{Workers: 1})
	if err != nil {
		return 0, fmt.Errorf("ktx2: %w", err)
	}
	return writeGLB(dir, key, glb)
}

// paintModelGLB encodes the model's GLB with the axes extras; coats (nil accepted) puts the
// coating style on the painted materials.
func paintModelGLB(ctx context.Context, m *himap.MaillageMonde, coats *spartanpieces.CoatingWork,
	generator string, extras map[string]any) ([]byte, error) {
	return coats.PaintableGLB(ctx, m, func() ([]byte, error) {
		var buf bytes.Buffer
		err := himap.EcritGLB(&buf, m, generator, withAxes(extras))
		return buf.Bytes(), err
	}, nil)
}

// writeGLB writes glb to dir/FileOf(key) atomically and returns its byte size.
func writeGLB(dir, key string, glb []byte) (int64, error) {
	return writeFile(filepath.Join(dir, FileOf(key)), func(w ioWriter) error {
		_, err := w.Write(glb)
		return err
	})
}

// writeIndex writes the library index.json atomically.
func writeIndex(dir string, idx Index) error {
	raw, err := json.MarshalIndent(idx, "", "  ")
	if err != nil {
		return err
	}
	_, err = writeFile(filepath.Join(dir, "index.json"), func(w ioWriter) error {
		_, werr := w.Write(raw)
		return werr
	})
	return err
}

// writeMarker writes the empty <key>.none file for a weapon with no readable model.
func writeMarker(dir, key string) error {
	return os.WriteFile(filepath.Join(dir, key+".none"), nil, 0o644) //nolint:gosec // cache marker, set by the caller
}

// resolveGameRoot returns the deploy root, auto-detecting it when gameRoot is empty.
func resolveGameRoot(gameRoot string) (string, error) {
	if gameRoot != "" {
		return gameRoot, nil
	}
	return himap.DeployRoot()
}

// generator tags name the chain that produced each GLB, in its extras.
const (
	generatorLibrary   = "cmd/infinite-theater-3d build-weapons (halo-infinite-map-images, weapon library)"
	generatorWeapon    = "cmd/infinite-theater-3d build-weapons (halo-infinite-map-images, weapon model)"
	generatorGrenade   = "cmd/infinite-theater-3d build-weapons (halo-infinite-map-images, grenade projectile)"
	generatorEquipment = "cmd/infinite-theater-3d build-weapons (halo-infinite-map-images, equipment object)"
	generatorSpartan   = "cmd/infinite-theater-3d build-weapons (halo-infinite-map-images, spartan body)"
)
