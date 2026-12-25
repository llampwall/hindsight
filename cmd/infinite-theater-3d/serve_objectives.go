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
	"hash/crc32"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"github.com/JGtm/halo-infinite-files-reader/mapvar"
	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// objectiveSpecs are the map roles the DECLARED mode (decfilm.DeclaredMode.Mode, read by
// build.StoredDeclaration) serves; never a keyword of the variant's display name ("Husky Raid"
// is CTF: category Fiesta, and its film variant says so). The neutral flag variant cannot be
// told from CTF by anything the match declares; it serves the CTF roles.
func objectiveSpecs(mode string) []replay.ObjectiveRoleSpec {
	var out []replay.ObjectiveRoleSpec
	add := func(neutral, points bool, roles ...mapvar.Role) {
		for _, role := range roles {
			out = append(out, replay.ObjectiveRoleSpec{Role: role, Neutral: neutral, PointsOnly: points})
		}
	}
	switch mode {
	case decfilm.ModeCTF:
		add(false, true, mapvar.RoleFlagSpawn, mapvar.RoleFlagDelivery)
	case decfilm.ModeStrongholds:
		add(true, false, mapvar.RoleStrongholdZone)
	case decfilm.ModeOddball:
		add(false, true, mapvar.RoleOddballSpawn)
	case decfilm.ModeStockpile:
		add(false, true, mapvar.RoleStockpileSocket, mapvar.RoleStockpileNavpoint)
	case decfilm.ModeExtraction:
		add(true, false, mapvar.RoleExtractionZone)
	case decfilm.ModeAssault:
		add(false, true, mapvar.RoleAssaultBomb)
	case decfilm.ModeKOTH:
		add(true, false, mapvar.RoleHill)
	case decfilm.ModeLandGrab:
		add(true, false, mapvar.RoleLandGrabZone)
	}
	return out
}

// buildObjectives keeps the zone order and the raw flag stands from the same
// variant used for the served markers. A display marker loses the neutral label.
type buildObjectives struct {
	replay.ZoneInput
	flagSpawns []replay.FlagSpawn
}

// objectiveCatalog derives both served objectives and the decoder inputs from a single parse.
func objectiveCatalog(raw []byte, mode string) (*replay.MapObjectives, buildObjectives, error) {
	specs := objectiveSpecs(mode)
	if len(specs) == 0 {
		return nil, buildObjectives{}, nil
	}
	variant, err := mapvar.Parse(raw)
	if err != nil {
		return nil, buildObjectives{}, err
	}
	return objectiveCatalogFromVariant(variant, mode, specs)
}

// objectiveCatalogFromVariant is objectiveCatalog over an already parsed variant.
func objectiveCatalogFromVariant(variant *mapvar.Variant, mode string, specs []replay.ObjectiveRoleSpec) (*replay.MapObjectives, buildObjectives, error) {
	entry := replay.MapObjectivesEntry{Objectives: variant.Objectives()}
	objectives := replay.BuildMapObjectives(entry, specs)
	var zone buildObjectives
	if mode == decfilm.ModeCTF {
		// Give the decoder both base flags and any neutral stand. The film
		// decides which are in play, even when two flags move at once.
		zone.flagSpawns = entry.SoclesDeDrapeau()
	}
	for _, spec := range specs {
		if spec.Role != mapvar.RoleHill && spec.Role != mapvar.RoleStrongholdZone {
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
func matchObjectiveCatalog(root *store.Root, id string) (*replay.MapObjectives, buildObjectives, error) {
	mode := matchDeclaration(root, id).Mode.Mode
	if len(objectiveSpecs(mode)) == 0 {
		return nil, buildObjectives{}, nil
	}
	raw, err := os.ReadFile(variantPath(root, id, "map.mvar"))
	if os.IsNotExist(err) {
		return nil, buildObjectives{}, nil
	}
	if err != nil {
		return nil, buildObjectives{}, err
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
func replayWithEnrichments(ctx context.Context, root *store.Root, id string, cat weaponsCatalog, raw []byte) []byte {
	gz, _ := replayEnriched(ctx, root, id, cat, raw)
	return gz
}

// replayEnriched is replayWithEnrichments, and the document itself when this call decoded it (nil when the
// answer is a kept one or the stored bytes: decode it from them).
func replayEnriched(ctx context.Context, root *store.Root, id string, cat weaponsCatalog, raw []byte) ([]byte, *replay.ReplayDocument) {
	key := variantPath(root, id, "replay.json.gz")
	// A match stored before game variants were fetched gets its own now (warning on failure).
	backfillGameVariant(ctx, root, id)
	// The document itself is named by its own bytes (the caller loaded them before this call, so a
	// file stamp taken here could describe a newer file than `raw`); the other inputs by their stamps,
	// taken before the enrichment and again after it: a result made while one of them was being
	// written is served but never kept.
	docPart := fmt.Sprintf("doc:%d:%08x;", len(raw), crc32.Checksum(raw, servedDocTable))
	stamp := docPart + servedDocInputsStamp(root, id)
	servedReplays.Lock()
	cached, ok := servedReplays.byPath[key]
	servedReplays.Unlock()
	if ok && cached.stamp == stamp {
		return cached.gz, nil
	}
	doc, err := enrichedDocument(ctx, root, id, cat, raw)
	if err != nil {
		slog.WarnContext(ctx, "enrich replay document", "id", id, "err", err)
		return raw, nil
	}
	enriched, err := encodeReplayDocument(doc)
	if err != nil {
		slog.WarnContext(ctx, "enrich replay document", "id", id, "err", err)
		return raw, nil
	}
	if docPart+servedDocInputsStamp(root, id) == stamp {
		servedReplays.Lock()
		servedReplays.byPath[key] = servedReplay{stamp: stamp, gz: enriched}
		servedReplays.Unlock()
	}
	return enriched, doc
}

// servedDocTable is the checksum table naming a served document's stored bytes (Castagnoli: the
// processor's own instruction, a few ms on a whole match).
var servedDocTable = crc32.MakeTable(crc32.Castagnoli)

// servedDocInputsStamp names the size and modification time of each file the served document is
// made from besides the document itself; any change to one of them changes the stamp. The engine
// game variants are among them: equipmentPadsFor reads them (engineGameVariantFor).
func servedDocInputsStamp(root *store.Root, id string) string {
	var b strings.Builder
	stat := func(name, path string) {
		if info, err := os.Stat(path); err == nil {
			fmt.Fprintf(&b, "%s:%d:%d;", name, info.Size(), info.ModTime().UnixNano())
		} else {
			fmt.Fprintf(&b, "%s:-;", name)
		}
	}
	for _, name := range []string{"map.mvar", "stats.json", "match.json", filepath.Join("gamevariant", "manifest.json")} {
		stat(name, variantPath(root, id, name))
	}
	dir := filepath.Join(matchGameVariantDir(root, id), "engine")
	if entries, err := os.ReadDir(dir); err == nil {
		var names []string
		for _, e := range entries {
			if !e.IsDir() && filepath.Ext(e.Name()) == ".bin" {
				names = append(names, e.Name())
			}
		}
		sort.Strings(names)
		for _, n := range names {
			stat(filepath.Join("gamevariant", "engine", n), filepath.Join(dir, n))
		}
	}
	return b.String()
}

// enrichedDocument is the stored document decoded once with every enrichment applied. A reader that wants the
// document, not the served bytes, takes it here: writing it out and reading it back costs more than all the
// rest. Each enrichment is best-effort on its own inputs (an absent field is logged, never an error); the
// one hard failure is a document that does not decode at all.
func enrichedDocument(ctx context.Context, root *store.Root, id string, cat weaponsCatalog, raw []byte) (*replay.ReplayDocument, error) {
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
	objectives, err := deriveObjectivesFromVariant(variant, declared.Mode.Mode)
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
		idx, err := openForgeWeapons()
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

	return doc, nil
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

// deriveObjectivesFromVariant is matchObjectives over an already-read variant: the mode's
// role specs applied to the variant's objectives; nil variant or no specs yield nil.
func deriveObjectivesFromVariant(variant *mapvar.Variant, mode string) (*replay.MapObjectives, error) {
	if variant == nil {
		return nil, nil
	}
	specs := objectiveSpecs(mode)
	if len(specs) == 0 {
		return nil, nil
	}
	objectives, _, err := objectiveCatalogFromVariant(variant, mode, specs)
	return objectives, err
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
