// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_placed.go — the map's placed objects, resolved by one rule (internal/placed): each
// object's map.mvar entry with the match's game variant overrides applied. The served document
// carries every equipment pad of the map so resolved (mapWeaponPads.equipmentPads), and each
// lit spawner an equipment pad stands at names that pad's class and glow, so the viewer draws an
// equipment pad's look from the row and from nothing else.
//
// The game variant is the engine one stored at fetch (gamevariant\engine\*.bin, storeGameVariant).
// A match stored before that has none until the backfill below fetches it; without it the map's
// props stand (EquipmentPadDTO.ModeApplied false).

import (
	"context"
	"fmt"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/haloapi"
	"github.com/llampwall/infinite-theater-3d/internal/placed"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// matchGameVariantDir is the match's stored game variant folder.
func matchGameVariantDir(root *store.Root, id string) string {
	return filepath.Join(filepath.Dir(variantPath(root, id, "map.mvar")), "gamevariant")
}

// engineGameVariantFor reads the match's stored engine game variant (the first `.bin` under
// gamevariant\engine\, by name); nil when there is none.
func engineGameVariantFor(root *store.Root, id string) ([]byte, string) {
	dir := filepath.Join(matchGameVariantDir(root, id), "engine")
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, ""
	}
	var names []string
	for _, e := range entries {
		if !e.IsDir() && filepath.Ext(e.Name()) == ".bin" {
			names = append(names, e.Name())
		}
	}
	sort.Strings(names)
	for _, n := range names {
		if b, err := os.ReadFile(filepath.Join(dir, n)); err == nil && len(b) > 0 {
			return b, n
		}
	}
	return nil, ""
}

// equipmentPadsFor resolves the match's placed objects and returns its equipment pads; nil when
// the match has no map variant or the variant does not resolve (logged).
func equipmentPadsFor(ctx context.Context, root *store.Root, id string) []replay.EquipmentPadDTO {
	mv, err := os.ReadFile(variantPath(root, id, "map.mvar"))
	if err != nil {
		return nil
	}
	gv, gvName := engineGameVariantFor(root, id)
	res, err := placed.Resolve(mv, gv, placed.Options{})
	if err != nil && gv != nil {
		slog.WarnContext(ctx, "placed objects: game variant unreadable, map props only", "id", id, "file", gvName, "err", err)
		res, err = placed.Resolve(mv, nil, placed.Options{})
	}
	if err != nil {
		slog.WarnContext(ctx, "placed objects", "id", id, "err", err)
		return nil
	}
	return equipmentPadRows(res)
}

// equipmentPadRows turns the resolved equipment pads into served rows.
func equipmentPadRows(res *placed.Result) []replay.EquipmentPadDTO {
	var out []replay.EquipmentPadDTO
	for _, o := range res.Objects {
		if o.Pad == nil {
			continue
		}
		row := replay.EquipmentPadDTO{
			Index: o.Index, ForgeType: fmt.Sprintf("%08x", o.ForgeType),
			X: float32(o.Pos.X), Y: float32(o.Pos.Y), Z: float32(o.Pos.Z),
			Class: o.Pad.Class, Glow: fmt.Sprintf("%08x", o.Pad.Glow),
			Container: o.Pad.ContainerVariant, Hologram: o.Pad.Hologram, ModeApplied: res.ModeApplied,
		}
		if o.Pad.Item != 0 {
			row.Item = fmt.Sprintf("%08x", o.Pad.Item)
		}
		out = append(out, row)
	}
	return out
}

// attachEquipmentPads puts the resolved equipment pads on the served pad layer and names, on each
// lit spawner an equipment pad stands at (within mapWeaponPadMatchM), that pad's class and glow. A
// row within that radius of ANY match-confirmed position (a lit weapon/equipment pad in `pads.Pads`,
// or one of `spawnPositions`, every pickup spawn point of the map's variant, grenade dispensers
// included) is marked InFilm: the match itself spawns something there, whatever that position's own
// kind or family is. Grenade dispensers have no entry in `pads.Pads` by design (buildMapWeaponPads
// excludes SpawnKindGrenade points there to keep them out of the weapon-pad family list), so without
// `spawnPositions` their rows never match and their glow draws nowhere (CONFIRMED regression,
// 65fab3fd on 3ddb0530e4: every Grenade-class row's InFilm stayed false).
func attachEquipmentPads(pads *replay.MapWeaponPads, rows []replay.EquipmentPadDTO, spawnPositions []mapvar.Vec3) *replay.MapWeaponPads {
	if len(rows) == 0 {
		return pads
	}
	if pads == nil {
		pads = &replay.MapWeaponPads{}
	}
	pads.EquipmentPads = append([]replay.EquipmentPadDTO(nil), rows...)
	rows = pads.EquipmentPads
	nearestRow := func(x, y, z float64) int {
		best, bestD := -1, mapWeaponPadMatchM
		for j, r := range rows {
			dx, dy, dz := x-float64(r.X), y-float64(r.Y), z-float64(r.Z)
			if d := dx*dx + dy*dy + dz*dz; d < bestD*bestD {
				best, bestD = j, math.Sqrt(d)
			}
		}
		return best
	}
	for i := range pads.Pads {
		p := &pads.Pads[i]
		if best := nearestRow(float64(p.X), float64(p.Y), float64(p.Z)); best >= 0 {
			p.EquipClass, p.EquipGlow = rows[best].Class, rows[best].Glow
			pads.EquipmentPads[best].InFilm = true
		}
	}
	for _, s := range spawnPositions {
		if best := nearestRow(s.X, s.Y, s.Z); best >= 0 {
			pads.EquipmentPads[best].InFilm = true
		}
	}
	return pads
}

// spawnPositionsOf returns the map variant's grenade dispenser spawn points, the one kind
// buildMapWeaponPads keeps out of `pads.Pads`, for attachEquipmentPads to confirm a row's InFilm by.
// Only that kind: every placed spawner is itself a spawn point, so all of them would confirm every
// row at its own position, and Live Fire's three classless aedf9cf0 rows drew a pad glow on bare
// floor (test.39, 2026-12-07). nil without a variant.
func spawnPositionsOf(variant *mapvar.Variant) []mapvar.Vec3 {
	if variant == nil {
		return nil
	}
	var out []mapvar.Vec3
	for _, p := range mapvar.SpawnPoints(variant) {
		if p.Kind == mapvar.SpawnKindGrenade {
			out = append(out, p.Pos)
		}
	}
	return out
}

// filmGrenadePositions returns where the film creates each dispenser grenade (`grenadeItems`, its
// position at creation, the tracks' axes as the equipment pad rows), for attachEquipmentPads to
// confirm a row's InFilm by: the film creating grenades on a dispenser is the match spawning
// something there. The variant's spawn points (spawnPositionsOf) alone missed one: matchmaking
// Recharge 205e48d5 creates 22 plasma grenades at (3.10, 5.20, 2.20), a Grenade row the variant's
// grenade spawn points do not reach, so its blue glow drew nowhere.
func filmGrenadePositions(items []replay.GrenadeItem) []mapvar.Vec3 {
	out := make([]mapvar.Vec3, 0, len(items))
	for _, g := range items {
		out = append(out, mapvar.Vec3{X: float64(g.X), Y: float64(g.Y), Z: float64(g.Z)})
	}
	return out
}

// gameVariantClient is the Halo API client the game variant backfill fetches with; an error
// (signed out, offline) skips it. Tests replace it.
var gameVariantClient = func(ctx context.Context, root *store.Root) (*haloapi.Client, error) {
	api, _, err := apiClient(ctx, root.Dir())
	return api, err
}

// gameVariantBackfillTimeout bounds one backfill: a slow service delays a match open by at most that.
const gameVariantBackfillTimeout = 20 * time.Second

// gameVariantTried holds the matches whose game variant backfill ran in this process.
var gameVariantTried = struct {
	sync.Mutex
	ids map[string]bool
}{ids: map[string]bool{}}

// backfillGameVariant fetches a stored match's game variant (storeGameVariant) when its
// gamevariant\ folder is missing, at most once per match per process. Every failure is a warning:
// the served document is then made from the map's props alone.
func backfillGameVariant(ctx context.Context, root *store.Root, id string) {
	if !store.MatchIDValid(id) {
		return
	}
	if _, err := os.Stat(matchGameVariantDir(root, id)); err == nil || !os.IsNotExist(err) {
		return
	}
	gameVariantTried.Lock()
	if gameVariantTried.ids[id] {
		gameVariantTried.Unlock()
		return
	}
	gameVariantTried.ids[id] = true
	gameVariantTried.Unlock()

	raw, err := os.ReadFile(variantPath(root, id, "stats-full.json"))
	if err != nil {
		slog.Warn("game variant backfill: no stored match stats", "id", id, "err", err)
		return
	}
	if gid, _ := gameVariantRef(raw); gid == "" {
		return
	}
	ctx, cancel := context.WithTimeout(ctx, gameVariantBackfillTimeout)
	defer cancel()
	api, err := gameVariantClient(ctx, root)
	if err != nil || api == nil {
		slog.Info("game variant backfill skipped: no Halo API client", "id", id, "err", err)
		return
	}
	if err := storeGameVariant(ctx, root, api, filepath.Dir(variantPath(root, id, "stats-full.json")), raw); err != nil {
		slog.Warn("game variant backfill failed, map props only", "id", id, "err", err)
		return
	}
	slog.Info("game variant backfilled", "id", id)
}
