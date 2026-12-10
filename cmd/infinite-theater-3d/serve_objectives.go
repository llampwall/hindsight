// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_objectives.go — the replay document's mapObjectives, derived when the document is
// served (as LevelUp's replay service does) from the match's map variant and its mode, so
// matches fetched before this field existed get it without a new fetch. The mode-to-role
// table mirrors LevelUp's config/titles/halo_infinite/mappings/objective_roles.toml.
//
// It also holds the served-document pipeline the objectives live in: the document is
// decoded once, every enrichment is applied (objectives, then the weapon steps, in
// LevelUp's GetReplay order), then re-encoded once, and the result is cached per match.

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"

	filesmapvar "github.com/JGtm/halo-infinite-files-reader/mapvar"
	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// objectiveSpecs are the map roles the DECLARED mode (decfilm.DeclaredMode.Mode, read by
// build.StoredDeclaration) serves; never a keyword of the variant's display name ("Husky Raid"
// is CTF: category Fiesta, and its film variant says so). The neutral flag variant cannot be
// told from CTF by anything the match declares; it serves the CTF roles.
func objectiveSpecs(mode string) []replay.ObjectiveRoleSpec {
	var out []replay.ObjectiveRoleSpec
	add := func(neutral, points bool, roles ...filesmapvar.Role) {
		for _, role := range roles {
			out = append(out, replay.ObjectiveRoleSpec{Role: role, Neutral: neutral, PointsOnly: points})
		}
	}
	switch mode {
	case decfilm.ModeCTF:
		add(false, true, filesmapvar.RoleFlagSpawn, filesmapvar.RoleFlagDelivery)
	case decfilm.ModeStrongholds:
		add(true, false, filesmapvar.RoleStrongholdZone)
	case decfilm.ModeOddball:
		add(false, true, filesmapvar.RoleOddballSpawn)
	case decfilm.ModeStockpile:
		add(false, true, filesmapvar.RoleStockpileSocket, filesmapvar.RoleStockpileNavpoint)
	case decfilm.ModeExtraction:
		add(true, false, filesmapvar.RoleExtractionZone)
	case decfilm.ModeAssault:
		add(false, true, filesmapvar.RoleAssaultBomb)
	case decfilm.ModeKOTH:
		add(true, false, filesmapvar.RoleHill)
	case decfilm.ModeLandGrab:
		add(true, false, filesmapvar.RoleLandGrabZone)
	}
	return out
}

// objectiveCatalog derives, from a raw map variant and the match's mode, both the served
// mapObjectives and the zone input the document build bakes live zone states from: one
// derivation, so the served zones and the baked zoneRef indexes share one order.
func objectiveCatalog(raw []byte, mode string) (*replay.MapObjectives, replay.ZoneInput, error) {
	specs := objectiveSpecs(mode)
	if len(specs) == 0 {
		return nil, replay.ZoneInput{}, nil
	}
	variant, err := filesmapvar.Parse(raw)
	if err != nil {
		return nil, replay.ZoneInput{}, err
	}
	return objectiveCatalogFromVariant(variant, mode, specs)
}

// objectiveCatalogFromVariant is objectiveCatalog over an already parsed variant.
func objectiveCatalogFromVariant(variant *filesmapvar.Variant, mode string, specs []replay.ObjectiveRoleSpec) (*replay.MapObjectives, replay.ZoneInput, error) {
	entry := replay.MapObjectivesEntry{Objectives: variant.Objectives()}
	objectives := replay.BuildMapObjectives(entry, specs)
	var zone replay.ZoneInput
	for _, spec := range specs {
		if spec.Role != filesmapvar.RoleHill && spec.Role != filesmapvar.RoleStrongholdZone {
			continue
		}
		zone.Zones = append(zone.Zones, entry.ZonesOfRole(spec.Role).Zones...)
		if zone.Roles != "" {
			zone.Roles += ","
		}
		zone.Roles += string(spec.Role)
	}
	zone.Hill = mode == decfilm.ModeKOTH
	return objectives, zone, nil
}

// matchDeclaration reads what a stored match declares (build.StoredDeclaration): its mode and
// its film variant's rules.
func matchDeclaration(root *store.Root, id string) build.Declaration {
	statsPath, _ := root.MatchStatsPath(id)
	chunkDir, _ := root.MatchChunksDir(id)
	return build.StoredDeclaration(statsPath, chunkDir)
}

// matchObjectiveCatalog is objectiveCatalog over a stored match's map.mvar and its declared
// mode; a missing file or an undeclared mode yields no catalog, never an error.
func matchObjectiveCatalog(root *store.Root, id string) (*replay.MapObjectives, replay.ZoneInput, error) {
	mode := matchDeclaration(root, id).Mode.Mode
	if len(objectiveSpecs(mode)) == 0 {
		return nil, replay.ZoneInput{}, nil
	}
	raw, err := os.ReadFile(variantPath(root, id, "map.mvar"))
	if os.IsNotExist(err) {
		return nil, replay.ZoneInput{}, nil
	}
	if err != nil {
		return nil, replay.ZoneInput{}, err
	}
	return objectiveCatalog(raw, mode)
}

// servedReplay is one match's served document and the stamp of the files it was made from.
type servedReplay struct {
	stamp string
	gz    []byte
}

// servedReplays caches each match's served document by its replay file path: applying the
// enrichments decodes and re-encodes the whole document (most of a second), so it runs once
// per change of the replay, the map variant, the stats or the summary, never once per load.
var servedReplays = struct {
	sync.Mutex
	byPath map[string]servedReplay
}{byPath: map[string]servedReplay{}}

// replayWithEnrichments returns the stored gzip document with every served-side enrichment
// applied: mapObjectives, then the weapon steps (pads, tiers, labels, pad-join check), in
// LevelUp's GetReplay order. The document is decoded once and re-encoded once. A failure to
// decode it is logged and serves the stored document raw unchanged.
func replayWithEnrichments(ctx context.Context, root *store.Root, id string, cat weaponsCatalog, raw []byte, game string) []byte {
	key := variantPath(root, id, "replay.json.gz")
	// A match stored before game variants were fetched gets its own now (warning on failure).
	backfillGameVariant(ctx, root, id)
	stamp := servedDocInputsStamp(root, id)
	servedReplays.Lock()
	cached, ok := servedReplays.byPath[key]
	servedReplays.Unlock()
	if ok && cached.stamp == stamp {
		return cached.gz
	}
	enriched, err := enrichReplayDocument(ctx, root, id, cat, raw, game)
	if err != nil {
		slog.WarnContext(ctx, "enrich replay document", "id", id, "err", err)
		return raw
	}
	servedReplays.Lock()
	servedReplays.byPath[key] = servedReplay{stamp: stamp, gz: enriched}
	servedReplays.Unlock()
	return enriched
}

// servedDocInputsStamp names the size and modification time of each file the served
// document is made from; any change to one of them changes the stamp.
func servedDocInputsStamp(root *store.Root, id string) string {
	var b strings.Builder
	for _, name := range []string{"replay.json.gz", "map.mvar", "stats.json", "match.json", filepath.Join("gamevariant", "manifest.json")} {
		if info, err := os.Stat(variantPath(root, id, name)); err == nil {
			fmt.Fprintf(&b, "%s:%d:%d;", name, info.Size(), info.ModTime().UnixNano())
		}
	}
	return b.String()
}

// enrichReplayDocument is the single decode-enrich-encode pass: the document is read once,
// every enrichment is applied to the struct, then it is written back once. Each enrichment
// is best-effort on its own inputs (an absent field is logged, never an error); the one
// hard failure is a document that does not decode at all.
func enrichReplayDocument(ctx context.Context, root *store.Root, id string, cat weaponsCatalog, raw []byte, game string) ([]byte, error) {
	doc, err := decodeReplayDocument(raw)
	if err != nil {
		return nil, err
	}
	variant, err := matchVariantFor(root, id)
	if err != nil {
		slog.WarnContext(ctx, "read map variant", "id", id, "err", err)
	}
	keys, err := matchKeysFor(root, id)
	if err != nil {
		slog.WarnContext(ctx, "read match keys", "id", id, "err", err)
		keys = matchMapKeys{}
	}

	// The stored document may predate the field and leave it empty: the server names the
	// title it serves, as LevelUp's server does.
	if doc.TitleSlug == "" {
		doc.TitleSlug = "halo_infinite"
	}

	// LevelUp's GetReplay order: objectives, then the weapon steps.
	// What the match DECLARES decides the mode's roles and the random starts, never its name.
	declared := matchDeclaration(root, id)
	objectives, _, err := matchObjectiveCatalog(root, id)
	if err != nil {
		slog.WarnContext(ctx, "derive map objectives", "id", id, "err", err)
	} else if objectives != nil {
		doc.MapObjectives = objectives
	}
	// The film's pad candidates the map confirms become pads; the rest are not served. A
	// promoted candidate carries its completed occupations with it, dated by the decoder:
	// without that row the web kept its taken weapon drawn on the pad.
	var promoted []replay.PadPickup
	doc.WeaponPads, promoted = promotePadCandidates(variant, doc.WeaponPads, doc.PadCandidates, doc.PadCandidatePicks)
	doc.PadPickups = append(doc.PadPickups, promoted...)
	doc.MapWeaponPads = mapWeaponPadsFor(ctx, id, keys, variant, doc.WeaponPads, padPickers(doc.WeaponPads, doc.PadPickups, doc.Tracks))
	var placed []replay.MapWeaponPadDTO
	var placedPicks []replay.PadPickup
	if variant != nil && len(doc.PadCandidates) > 0 {
		idx, err := openForgeWeapons(game)
		if err != nil {
			slog.WarnContext(ctx, "read Forge weapon definitions", "err", err)
		} else {
			resolved := map[uint32]uint32{}
			resolve := func(id uint32) uint32 {
				if value, ok := resolved[id]; ok {
					return value
				}
				resolved[id] = 0
				group, _, ok := idx.Lookup(id)
				if ok && group == "food" {
					if tag, err := idx.Extract(id); err == nil {
						resolved[id] = forgeWeapon(tag)
					}
				}
				return resolved[id]
			}
			doc.WeaponPads, placed, placedPicks = placedWeaponCandidates(variant, doc.WeaponPads, doc.PadCandidates, doc.PadCandidatePicks, resolve)
			if err := idx.Close(); err != nil {
				slog.WarnContext(ctx, "close Forge weapon definitions", "err", err)
			}
		}
	}
	doc.PadPickups = append(doc.PadPickups, placedPicks...)
	doc.PadCandidates = nil
	doc.PadCandidatePicks = nil
	if len(placed) > 0 {
		if doc.MapWeaponPads == nil {
			doc.MapWeaponPads = &replay.MapWeaponPads{}
		}
		doc.MapWeaponPads.Pads = append(doc.MapWeaponPads.Pads, placed...)
	}
	// Every equipment pad of the map, resolved from map.mvar and the game variant (serve_placed.go).
	// Every pickup spawn point of the variant (grenade dispensers included) also confirms a row's
	// InFilm: buildMapWeaponPads keeps grenade spawn points out of `doc.MapWeaponPads.Pads` (the
	// weapon-pad family list), so that list alone never confirms a Grenade-class row. The film's
	// own dispenser grenades confirm theirs too (filmGrenadePositions).
	confirmed := append(spawnPositionsOf(variant), filmGrenadePositions(doc.GrenadeItems)...)
	doc.MapWeaponPads = attachEquipmentPads(doc.MapWeaponPads, equipmentPadsFor(ctx, root, id), confirmed)
	doc.WeaponTiers = weaponTiersFor(declared)
	enrichWeaponLabels(ctx, cat, doc)
	checkWeaponTierJoin(ctx, id, cat, doc)

	return encodeReplayDocument(doc)
}

// matchVariantFor reads and parses the match's map variant; a missing or unparsable file
// returns nil so the steps that need it degrade to absent fields.
func matchVariantFor(root *store.Root, id string) (*mapvar.Variant, error) {
	raw, err := os.ReadFile(variantPath(root, id, "map.mvar"))
	if os.IsNotExist(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return mapvar.Parse(raw)
}

// decodeReplayDocument reads the stored gzip document into its struct form.
func decodeReplayDocument(raw []byte) (*replay.ReplayDocument, error) {
	doc, err := gunzipBytes(raw)
	if err != nil {
		return nil, err
	}
	var out replay.ReplayDocument
	if err = json.Unmarshal(doc, &out); err != nil {
		return nil, fmt.Errorf("invalid replay document: %w", err)
	}
	return &out, nil
}

// encodeReplayDocument writes the document back to the stored form (gzip JSON).
func encodeReplayDocument(doc *replay.ReplayDocument) ([]byte, error) {
	out, err := json.Marshal(doc)
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	if _, err = gz.Write(out); err != nil {
		return nil, err
	}
	if err = gz.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
