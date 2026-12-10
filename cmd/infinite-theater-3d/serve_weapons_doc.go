// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_weapons_doc.go — the weapon fields the server adds when it serves a replay
// document, ported from LevelUp's replay service (GetReplay, apps/go-api/internal/service/
// replay_service.go). LevelUp reads the stored document and then adds, before sending:
//
//   - mapWeaponPads — the map's weapon pad locations crossed with the match's pads
//     (replay_map_weapon_pads.go + libs/film/replay/map_weapon_pads.go),
//   - weaponTiers   — the mode's random-start rule (replay_weapon_tiers.go, regulation.toml),
//   - the per-weapon label enrichment: canonical key, tint, role and impact
//     (replay_weapon_labels.go + libs/film/replay/identity.go),
//   - a cross-check of the pad join (replay_weapon_tier_check.go, analysis/weapontier).
//
// As in LevelUp, none of them is an error: a missing input leaves the field absent,
// the document is still served, and the gap is logged at warn.
//
// The pad locations are derived from the match's own map.mvar (mapvar.PadSpots), the same
// derivation LevelUp freezes into its versioned catalog; the label tables are the title's
// hand-written mappings embedded under internal/weapons/tables.

import (
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"strings"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// matchMapKeys is the map the weapon steps resolve against, read from the match's own files
// (the document does not name it). The mode is not read here: what the match declares
// (matchDeclaration) decides the weapon tiers.
type matchMapKeys struct {
	mapID string // match.json mapAssetId
}

// matchKeysFor reads the map id (match.json) of a match. An absent file leaves the key empty
// and the step it feeds degrades to an absent field, as in LevelUp; a file that exists but does
// not parse is an error.
func matchKeysFor(root *store.Root, id string) (matchMapKeys, error) {
	var keys matchMapKeys
	meta, err := os.ReadFile(variantPath(root, id, "match.json"))
	switch {
	case os.IsNotExist(err):
		// no summary: no map id, the pad layer stays absent.
	case err != nil:
		return keys, err
	default:
		var m struct {
			MapAssetID string `json:"mapAssetId"`
		}
		if err = json.Unmarshal(meta, &m); err != nil {
			return keys, err
		}
		keys.mapID = m.MapAssetID
	}
	return keys, nil
}

// mapWeaponPadsFor derives the lit pad layer for a match: the map's pad locations
// (its map.mvar) crossed with the match's pads, LevelUp's BuildMapWeaponPads rule, and with
// where each pad's pickers stood (`padPickers`). A missing or empty input returns nil (the
// field stays absent).
func mapWeaponPadsFor(ctx context.Context, id string, keys matchMapKeys, variant *mapvar.Variant,
	pads []replay.WeaponPad, pickers [][]mapvar.Vec3,
) *replay.MapWeaponPads {
	if keys.mapID == "" || variant == nil || len(pads) == 0 {
		return nil
	}
	spots := mapvar.PadSpots(variant)
	points := mapvar.SpawnPoints(variant)
	if len(spots) == 0 && len(points) == 0 {
		return nil
	}
	out := buildMapWeaponPads(spots, points, pads, pickers)
	if out == nil {
		slog.WarnContext(ctx, "map weapon pads: none confirmed although the match has pads",
			"id", id, "map_id", keys.mapID, "map_pads", len(spots), "match_pads", len(pads))
		return nil
	}
	return out
}

// weaponSpawnType is the Forge spawn point type that spawns weapons (mapvar lists it as
// SpawnKindUnknown): measured at 0 % non-weapon on n = 4 there, and on AIMBOTZ V2 the film's
// 11 weapon candidates (Bulldog, Heatwave, SPNKr, Hydra, S7 Sniper...) stand on these points
// within 7 mm.
const weaponSpawnType = 0x5f3fa667

// promotePadCandidates returns the match's pads followed by the film's pad candidates (items
// that appeared once at rest and were never taken, so the film's recurrence rule cannot call them
// pads) that the map confirms: a pad location (`PadSpots`) within the confirmation radius, or,
// for equipment or weapons, a matching spawn point. A site an existing pad already stands on
// confirms no candidate, and each site confirms at most one. Appended after the existing pads,
// so `padPickups[].pad` keeps its meaning. Without a map variant, the pads unchanged.
//
// It also returns the promoted pads' completed occupations (`candPicks`, `Pad` an index into
// `candidates`, already dated by the decoder) re-indexed to the new pads, for the caller to
// append to `padPickups`. Without them a promoted pad whose item was taken once and did not
// respawn before the end kept the taken weapon drawn on it (2026-12-01, deb8c6b1's S7 Sniper
// and Repulsor pads).
func promotePadCandidates(variant *mapvar.Variant, pads, candidates []replay.WeaponPad,
	candPicks []replay.PadPickup,
) ([]replay.WeaponPad, []replay.PadPickup) {
	var picked []replay.PadPickup
	if variant == nil || len(candidates) == 0 {
		return pads, picked
	}
	type site struct {
		pos        mapvar.Vec3
		equipOnly  bool
		weaponOnly bool
	}
	var sites []site
	for _, s := range mapvar.PadSpots(variant) {
		sites = append(sites, site{pos: s.Pos})
	}
	for _, p := range mapvar.SpawnPoints(variant) {
		if p.Kind == mapvar.SpawnKindEquipment {
			sites = append(sites, site{pos: p.Pos, equipOnly: true})
		} else if uint32(p.TypeID) == weaponSpawnType {
			sites = append(sites, site{pos: p.Pos, weaponOnly: true})
		}
	}
	near := func(a mapvar.Vec3, p replay.WeaponPad) bool {
		return mapvar.Dist3(a, mapvar.Vec3{X: float64(p.X), Y: float64(p.Y), Z: float64(p.Z)}) < mapWeaponPadMatchM
	}
	claimed := make([]bool, len(sites))
	for i, s := range sites {
		for _, p := range pads {
			if near(s.pos, p) {
				claimed[i] = true
				break
			}
		}
	}
	out := pads
	for ci, c := range candidates {
		for i, s := range sites {
			_, weapon := replay.PadWeaponFamilyKey(c.Weapon)
			if claimed[i] || (s.equipOnly && !isEquipmentPadItem(c.Weapon)) || (s.weaponOnly && !weapon) || !near(s.pos, c) {
				continue
			}
			claimed[i] = true
			out = append(out, c)
			picked = appendPicked(picked, candPicks, ci, len(out)-1)
			break
		}
	}
	return out, picked
}

// appendPicked copies the candidate `ci`'s completed occupations, re-indexed to the pad `pad`.
func appendPicked(out, candPicks []replay.PadPickup, ci, pad int) []replay.PadPickup {
	for _, p := range candPicks {
		if p.Pad != ci {
			continue
		}
		q := p
		q.Pad = pad
		out = append(out, q)
	}
	return out
}

// padFamilyEquipment is the family an EQUIPMENT pad publishes: a round floor pad whose item is
// a carried equipment (Repulsor, Threat Sensor, Drop Wall, Translocator...), drawn like a
// weapon pad (the item floats and turns above it).
const padFamilyEquipment = "equipment"

// buildMapWeaponPads crosses the map's pad locations with the match's pads: a location
// leaves only when a match pad confirms it within a metre (the nearest unclaimed one).
// Returns nil when nothing is confirmed, so the document's field stays absent.
// Ported from LevelUp's libs/film/replay BuildMapWeaponPads (map_weapon_pads.go).
//
// EQUIPMENT PADS. The map variant places them two ways, both measured on Live Fire: on the
// powerup pad type (`0x5E86D110`, the Translocator pad) and on the equipment spawn point type
// (`0xE42158DF`, the Repulsor pad, which `PadSpots` does not list). So a match pad whose item is
// an equipment family is published as `equipment` whatever pad type confirmed it, and the
// map's pickup spawn points (`SpawnPoints`, grenade points excepted) confirm the equipment pads
// no pad location claimed. CatalogN still counts the pad locations only.
//
// CONFIRMED BY ITS PICKUPS. A location no pad stands at may still be confirmed by a pad whose
// every dated pickup (`pickers`, where each picker stood) is within the same metre of it: the
// film misplaces some pads' weapons. Streets' second-floor subway rack (map object 147 at
// -1.05, -9, 2.52) has its BR75 created at -9.92, -18.35, -34.20 in all four Streets films in the
// library (2026-11-27; why is not decoded), while its eleven dated pickups put the picker 0.57 to
// 0.81 m from the rack, as the 71 pickups of the racks confirmed by position do (0.51 to 0.86 m).
func buildMapWeaponPads(spots []mapvar.PadSpot, points []mapvar.SpawnPoint, pads []replay.WeaponPad, pickers [][]mapvar.Vec3) *replay.MapWeaponPads {
	out := &replay.MapWeaponPads{CatalogN: len(spots)}
	taken := make([]bool, len(pads))
	spotPad := func(s mapvar.PadSpot, i int) {
		taken[i] = true
		family := string(s.Family)
		if isEquipmentPadItem(pads[i].Weapon) {
			family = padFamilyEquipment
		}
		out.Pads = append(out.Pads, replay.MapWeaponPadDTO{
			X: float32(s.Pos.X), Y: float32(s.Pos.Y), Z: float32(s.Pos.Z),
			Pad: i, Family: family,
			Forward: axisOf(s.Forward), Up: axisOf(s.Up),
		})
	}
	open := make([]mapvar.PadSpot, 0, len(spots))
	for _, s := range spots {
		i := confirmBy(s.Pos, pads, taken)
		if i < 0 {
			open = append(open, s)
			continue
		}
		spotPad(s, i)
	}
	for _, s := range open {
		if i := confirmByPickers(s.Pos, pickers, taken); i >= 0 {
			spotPad(s, i)
		}
		// Otherwise off: the film never saw it, it does not leave.
	}
	// Only equipment pads may be confirmed by a spawn point: a weapon or power-up pad the pad
	// locations did not confirm keeps its film position, as before.
	for i, p := range pads {
		if !isEquipmentPadItem(p.Weapon) {
			taken[i] = true
		}
	}
	for _, s := range points {
		if s.Kind == mapvar.SpawnKindGrenade {
			continue
		}
		i := confirmBy(s.Pos, pads, taken)
		if i < 0 {
			continue
		}
		taken[i] = true
		out.Pads = append(out.Pads, replay.MapWeaponPadDTO{
			X: float32(s.Pos.X), Y: float32(s.Pos.Y), Z: float32(s.Pos.Z),
			Pad: i, Family: padFamilyEquipment,
		})
	}
	if len(out.Pads) == 0 {
		return nil
	}
	return out
}

// isEquipmentPadItem says whether a match pad's item is a carried equipment: neither a weapon
// family (eight hex digits, `replay.PadWeaponFamilyKey`) nor a power-up (`powerup_*`).
func isEquipmentPadItem(weapon string) bool {
	if weapon == "" || strings.HasPrefix(weapon, "powerup_") {
		return false
	}
	_, isWeapon := replay.PadWeaponFamilyKey(weapon)
	return !isWeapon
}

// axisOf publishes an object axis as [x, y, z], or nil for a zero vector (an object the
// variant gives no orientation), so the field stays absent rather than claiming one.
func axisOf(v mapvar.Vec3) *[3]float32 {
	if v.X == 0 && v.Y == 0 && v.Z == 0 {
		return nil
	}
	return &[3]float32{float32(v.X), float32(v.Y), float32(v.Z)}
}

// confirmBy returns the index of the closest unclaimed match pad within mapWeaponPadMatchM,
// or -1. Ported from LevelUp's confirmePar.
func confirmBy(pos mapvar.Vec3, pads []replay.WeaponPad, taken []bool) int {
	best, bestD := -1, mapWeaponPadMatchM
	for i, p := range pads {
		if taken[i] {
			continue
		}
		d := mapvar.Dist3(pos, mapvar.Vec3{X: float64(p.X), Y: float64(p.Y), Z: float64(p.Z)})
		if d < bestD {
			best, bestD = i, d
		}
	}
	return best
}

// confirmByPickers returns the unclaimed match pad whose dated pickups all stood within
// mapWeaponPadMatchM of pos (the one whose farthest picker is nearest), or -1. A pad without a
// dated pickup confirms nothing.
func confirmByPickers(pos mapvar.Vec3, pickers [][]mapvar.Vec3, taken []bool) int {
	best, bestD := -1, mapWeaponPadMatchM
	for i, at := range pickers {
		if i >= len(taken) || taken[i] || len(at) == 0 {
			continue
		}
		far := 0.0
		for _, p := range at {
			far = max(far, mapvar.Dist3(pos, p))
		}
		if far < bestD {
			best, bestD = i, far
		}
	}
	return best
}

// padPickers is, for each match pad, where the picker of each dated pickup stood: their track
// at the pickup's frame (`padPickups` with a picker; `trackPoint`). A pickup whose picker has no
// track reaching that frame is left out.
func padPickers(pads []replay.WeaponPad, picks []replay.PadPickup, tracks []replay.Track) [][]mapvar.Vec3 {
	if len(picks) == 0 {
		return nil
	}
	byXUID := map[string][]*replay.Track{}
	for i := range tracks {
		if t := &tracks[i]; t.XUID != "" && len(t.Points) > 0 {
			byXUID[t.XUID] = append(byXUID[t.XUID], t)
		}
	}
	out := make([][]mapvar.Vec3, len(pads))
	for _, p := range picks {
		if p.Pad < 0 || p.Pad >= len(pads) || p.XUID == nil || *p.XUID == "" || p.T == nil {
			continue
		}
		pt, ok := trackPoint(byXUID[*p.XUID], *p.T)
		if !ok {
			continue
		}
		out[p.Pad] = append(out[p.Pad], mapvar.Vec3{X: float64(pt.X), Y: float64(pt.Y), Z: float64(pt.Z)})
	}
	return out
}

// mapWeaponPadMatchM is the confirmation radius in metres: the same threshold as LevelUp's
// measured plan (32 oracle positions on three maps, median 0.01 m).
const mapWeaponPadMatchM = 1.0

// weaponTiersFor resolves the match's weapon tier settings: a single fact, whether the variant
// draws its starting loadout at random, as its film's own game variant declares it
// (`Dotation.Aleatoire`: the Husky Raid films' variant sets it). nil when the film declares no
// loadout (serving randomStarts:false would assert what is unknown). It was a keyword of the
// mode name ("Castle Wars", "Fiesta", "Husky Raid"), LevelUp's regulation.toml rule.
func weaponTiersFor(d build.Declaration) *replay.WeaponTiersInfo {
	random, ok := d.RandomStarts()
	if !ok {
		return nil
	}
	return &replay.WeaponTiersInfo{RandomStarts: random}
}
