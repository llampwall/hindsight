// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package build turns a folder of theater film chunks into the replay document the viewer
// reads, in process, with no LevelUp application code: the vendored decoder is the whole
// pipeline (film load, killsource, statborg second decode, document assembly). The map
// quantization catalog defaults to the embedded reference catalog (internal/refdata); a
// given path overrides it.
package build

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/JGtm/halo-infinite-film-decoder/filmcache"
	"github.com/JGtm/halo-infinite-film-decoder/highlightevent"
	"github.com/JGtm/halo-infinite-film-decoder/memguard"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// Input describes what a standalone decode is given. ChunkDir, CatalogPath and MapName are
// required; every other field is optional, and an absent input degrades the document,
// never the build.
type Input struct {
	// ChunkDir is the folder holding chunk_00.bin, chunk_01.bin, ...
	ChunkDir string
	Zone     replay.ZoneInput
	// FlagSpawns includes the team and neutral stands from the stored map variant, if any.
	FlagSpawns []replay.FlagSpawn
	// ManifestPath is the film manifest (chunk index, types, start_ms). Absent: the film
	// still loads, but entity records and the bomb clock are not datable (no score curve).
	ManifestPath string
	// StatsPath is the optional match-stats JSON (see Stats). Absent: the document builds
	// from the film alone (see Report).
	StatsPath string
	// CatalogPath is the map quantization catalog (map bounds and axis widths). Empty: the
	// embedded reference catalog (internal/refdata) is used. A given path overrides it.
	// The bounds themselves are never derivable from the film: the decoder emits raw quanta
	// without them, and BuildFromFilm refuses to produce a document rather than wrong
	// coordinates.
	CatalogPath string
	// MatchID names the match in the document. Absent: derived from the manifest file
	// name (the cache convention <short8>.json) or the chunks folder name, expanded to
	// <short8>-0000-0000-0000-000000000000.
	MatchID string
	// TitleSlug names the title in the document. Empty = the viewer default.
	TitleSlug string
	// MapName is the display name of the map, looked up in the catalog. The name written
	// in the film (chunk_00 match info) is never a catalog key; the catalog keys are
	// display names (e.g. "Live Fire"). Required.
	MapName string
	// MatchMap is the map the match's own metadata names (the stored map-mode pair). When
	// MapName is empty and the identity table does not hold the film's map asset id, the map
	// is resolved from it, provided it names that same asset id. Absent: the identity table
	// alone resolves the map.
	MatchMap MapLink
	// ScoreTarget is the variant's victory score (LevelUp regulation.toml [score_target]),
	// published on the score timeline when the film's final scores do not exceed it.
	// Absent: the timeline carries no target and the viewer bars stay unfilled.
	ScoreTarget int
	// ForgeMap is the Forge canvas the match's map variant is built on, with the map's public
	// name; nil for a native map or without a stored variant. A community Forge map is in
	// neither the identity table nor the bounds catalog, but the catalog's maps on the same
	// canvas all carry that canvas's quantization box (every Forge canvas shares one, 2026-11-18
	// catalog: 81 entries), so the film decodes with it. Never consulted for a map the table
	// and the catalog resolve.
	ForgeMap *ForgeMap
}

// ForgeMap names a Forge map whose film the identity table cannot resolve (Input.ForgeMap).
type ForgeMap struct {
	// Canvas is the canvas module (himap.Canevas*, e.g. fo09_academy).
	Canvas string
	// Name is the map's public name, published as the report's map name; may be empty.
	Name string
}

// StatsPlayer is one row of the match stats scoreboard.
type StatsPlayer struct {
	Name    string `json:"name"`
	XUID    string `json:"xuid"`
	TeamID  int    `json:"teamId"`
	Kills   int    `json:"kills"`
	Deaths  int    `json:"deaths"`
	Assists int    `json:"assists"`
}

// Stats is the optional match facts the decoder needs from outside the film, mirroring the
// LevelUp type port.MatchFacts (the players and team scores are the fields the document
// consumes). The names are not consumed by the document (the film's own player table
// names it), but the match summary (store.Match) prefers the stats' names when --stats is
// given: a stats file is the operator's own data and wins over the film's death feed.
type Stats struct {
	// GameVariantName is the playlist variant as the API names it ("Oddball", "CTF", ...).
	// Drives the mode gates (skull, flag, bomb, VIP layers) and the objective family.
	GameVariantName string `json:"gameVariantName"`
	// GameVariantCategory is the service's declared mode of the variant
	// (MatchInfo.GameVariantCategory: 15 CTF, 18 Oddball, ...). With the film's own variant it
	// decides every mode gate (decfilm.DeclaredModeOf); the name above is for display only.
	// Zero in a stats.json written before it existed: loadStats then reads it from the
	// stats-full.json beside it.
	GameVariantCategory int `json:"gameVariantCategory,omitempty"`
	// DeclaredMode is the match's declared mode (StoredDeclaration's Mode.Mode), set by the
	// server before its context rules read it (the rounds reading); never stored.
	DeclaredMode string `json:"-"`
	// Players are the scoreboard rows. The (kills, deaths, assists) triple is the pairing
	// key of the statborg entity slot to the player, so a row with empty counters pairs
	// nothing and degrades the score curve and the objective attribution.
	Players []StatsPlayer `json:"players"`
	// TeamScores are the final scores, team 0 then team 1. Absent: the score resolution
	// falls back to the per-team frag sums.
	TeamScores *[2]int `json:"teamScores"`
	// TeamRoundsWon are the per-team won/lost/tied round counts from the match stats
	// (TeamStats.CoreStats.RoundsWon/...), team 0 then team 1. RoundsDecide modes read
	// the result in rounds, and without these the score label can show the losing team
	// first (the final team score is a cumulative total, not the result on those modes).
	// Absent: the round reading is not available and the score falls back to points.
	TeamRoundsWon *[2][3]int `json:"teamRoundsWon,omitempty"`
	// MapName is the map's public name as the discovery service gives it, recorded at fetch for
	// a map the identity table does not hold (a community Forge map): see Input.ForgeMap.
	MapName string `json:"mapName,omitempty"`
}

// Report states, field by field, what the document is missing or degraded because of an
// absent input. WithoutStats and WithoutManifest name the document fields concerned.
type Report struct {
	MatchID         string                          `json:"matchId"`
	MapName         string                          `json:"mapName,omitempty"`
	MapAssetID      string                          `json:"mapAssetId,omitempty"`
	MapModule       string                          `json:"mapModule,omitempty"`
	Build           string                          `json:"build,omitempty"`
	Tracks          int                             `json:"tracks"`
	FrameCount      int                             `json:"frameCount"`
	FrameInterval   int                             `json:"frameIntervalMs"`
	DurationMS      int                             `json:"durationMs,omitempty"`
	Kills           int                             `json:"kills,omitempty"`
	Shots           int                             `json:"shots,omitempty"`
	KillDetails     []KillDetail                    `json:"-"`
	Events          []highlightevent.HighlightEvent `json:"-"`
	WithoutManifest []string                        `json:"withoutManifest,omitempty"`
	WithoutStats    []string                        `json:"withoutStats,omitempty"`
}

// ErrUnreadable is a clear error (never a panic) for a chunk folder that cannot be loaded.
var ErrUnreadable = errors.New("film chunks unreadable")

// MemoryExceededMessage is the line a decode logs just before its memory guard stops the
// process. A parent that ran the decode in a child process reads it to name the failure.
const MemoryExceededMessage = "memory limit exceeded, stopping decode"

// MemoryLimitBytes is the footprint at which the guard stops a decode.
var MemoryLimitBytes = memguard.HardLimitFor(memguard.DefaultLimitGiB)

// Build decodes the film of in.ChunkDir and assembles the replay document. The decode is
// guarded by the decoder's memory sentinel (memguard), armed at its default ceiling: an
// out-of-memory decode stops with its reason instead of taking the machine hostage.
//
// THE GUARD MEASURES AND STOPS THE WHOLE PROCESS (os.Exit), so a long-lived process must not
// call Build itself: the app runs it in a child process (cmd/infinite-theater-3d/decodechild.go).
func Build(ctx context.Context, in Input) (replay.ReplayDocument, Report, error) {
	entry, err := resolveMapEntry(in)
	if err != nil {
		return replay.ReplayDocument{}, Report{}, err
	}
	matchID := resolveMatchID(in)
	guard := memguard.Arm(ctx, "infinite-theater-3d decode", memguard.DefaultLimitGiB,
		func(peak uint64) {
			slog.ErrorContext(ctx, MemoryExceededMessage, "peak_bytes", peak)
			os.Exit(2)
		}, memguard.WithArmMessage("infinite-theater-3d decode: memory ceiling armed for this decode"))
	defer guard.Disarm()

	film, hadManifest := loadFilm(ctx, in, matchID)
	if film == nil {
		return replay.ReplayDocument{}, Report{}, fmt.Errorf("%w: %s", ErrUnreadable, in.ChunkDir)
	}
	report := newReport(matchID, in, entry.Module, hadManifest)
	fillMapIdentity(&report, in, film.Chunk(0))
	report.Build = buildOfChunk0(film.Chunk(0))
	deaths := scanDeaths(ctx, matchID, film)
	killsource := decodeKills(ctx, matchID, film, entry)
	opts, live := buildOptions(ctx, matchID, film, deaths, killsource, in, entry)
	doc, err := replay.BuildFromFilm(ctx, matchID, in.TitleSlug, film, opts)
	if err != nil {
		return replay.ReplayDocument{}, report, fmt.Errorf("decode %s: %w", matchID, err)
	}
	// No kill feed (missing from the film), or one whose line-by-line attribution is refused
	// (LineByLinePublishable: the finished film aa631d34 publishes none of its 141 feed kills):
	// the counters and lives name the kills, each with its source. A film without match stats also
	// gets its score lines from the slots they name (filmkills.go).
	filmDetails := withFilmKills(ctx, matchID, &doc, opts, live, deaths, killsource)
	fillReport(&report, doc, killsource)
	report.KillDetails = killDetails(killsource, withFeedXUIDs(killsource, withFilmSeats(ctx, matchID, film, deaths)))
	if len(report.KillDetails) == 0 {
		// The kill feed published no line (missing from the film, or a refused feed): the kills the
		// counters and lives published carry their fatal damage's source instead.
		report.KillDetails = filmDetails
	}
	report.Events = filmEvents(ctx, matchID, film)
	return doc, report, nil
}

// loadFilm loads the chunks once, merging the manifest index when it is readable. It
// returns a nil film (never an error) when the folder is not readable: the error is
// wrapped and raised by the caller at the single place that owns the message.
func loadFilm(ctx context.Context, in Input, matchID string) (*decfilm.Film, bool) {
	src := openManifest(ctx, in, matchID)
	film, err := decfilm.LoadDir(in.ChunkDir, srcMeta(src))
	if err != nil {
		slog.WarnContext(ctx, "film chunks unreadable", "err", err, "match_id", matchID, "dir", in.ChunkDir)
		return nil, src != nil
	}
	if src == nil {
		// Without a manifest LoadDir synthesized numbers from the file names: usable, but
		// nothing in the film is datable (entity records, bomb clock).
		slog.InfoContext(ctx, "film without manifest: replay without score curve", "match_id", matchID)
		return film, false
	}
	return film, true
}

// openManifest reads the optional manifest. An unreadable file degrades to nil (logged),
// it never fails the build: a film absent from a partial cache is the nominal case.
func openManifest(ctx context.Context, in Input, matchID string) *filmcache.Source {
	if in.ManifestPath == "" {
		return nil
	}
	raw, err := os.ReadFile(in.ManifestPath)
	if err != nil {
		slog.WarnContext(ctx, "film manifest unreadable", "err", err, "match_id", matchID, "path", in.ManifestPath)
		return nil
	}
	chunks, err := filmcache.ParseManifest(raw)
	if err != nil {
		slog.WarnContext(ctx, "film manifest invalid", "err", err, "match_id", matchID, "path", in.ManifestPath)
		return nil
	}
	return filmcache.NewSource(chunks, in.ChunkDir)
}

func srcMeta(src *filmcache.Source) []decfilm.ChunkMeta {
	if src == nil {
		return nil
	}
	return src.Meta()
}

// buildOfChunk0 reads the build key of chunk_00 (the film's own identity, a section
// ReadMatchInfo does not return on its own). Empty when the film carries no identity.
func buildOfChunk0(chunk0 []byte) string {
	return replay.CleDeChunk0(chunk0).Build
}

// fillMapIdentity writes the map the film itself names (chunk_00's map asset id) into the
// report, and repairs the map name when resolution went through the film (in.MapName was
// absent, so the report does not carry it yet). The film without a readable identity
// degrades to an empty field: the map name is still known (resolution succeeded to reach
// this point), the id is simply not published.
func fillMapIdentity(r *Report, in Input, chunk0 []byte) {
	if len(chunk0) == 0 {
		return
	}
	info, err := decfilm.ReadMatchInfo(chunk0)
	if err != nil || info.CarteAssetID == nil {
		return
	}
	r.MapAssetID = guidString(*info.CarteAssetID)
	if r.MapName == "" {
		if name, err := mapNameOfAsset(r.MapAssetID, in.MatchMap); err == nil {
			r.MapName = name
		} else if in.ForgeMap != nil {
			r.MapName = in.ForgeMap.Name
		}
	}
}

// scanDeaths reads the death feed once; its error degrades the lives and the attachments,
// it never fails the build (a film without a readable highlight chunk still replays).
func scanDeaths(ctx context.Context, matchID string, film *decfilm.Film) []types.Death {
	deaths, err := decfilm.ScanDeaths(film)
	if err != nil {
		slog.WarnContext(ctx, "death feed unreadable: lives and attachments degrade", "err", err, "match_id", matchID)
	}
	return deaths
}

// decodeKills decodes the kill feed; its error degrades the kill layers, never the build.
func decodeKills(ctx context.Context, matchID string, film *decfilm.Film, entry decfilm.MapQuantEntry) *decfilm.Result {
	opts := decfilm.DefaultOptions()
	opts.Carte = &entry
	res, err := decfilm.Decode(ctx, matchID, film, &opts)
	if err != nil {
		slog.WarnContext(ctx, "kill feed not decoded: kill layers degrade", "err", err, "match_id", matchID)
		if errors.Is(err, decfilm.ErrNoKillFeed) {
			// A film without its kill feed (a growing film before its final chunk is written) still
			// declares its bots: keep that roster so their bodies are named and drawn. Nil when
			// the film declares no bot.
			return decfilm.ResultatDeBotsSansKillFeed(film)
		}
		return nil
	}
	return res
}

func newReport(matchID string, in Input, module string, hadManifest bool) Report {
	r := Report{MatchID: matchID, MapName: in.MapName, MapModule: module}
	if in.ManifestPath == "" || !hadManifest {
		r.WithoutManifest = []string{
			"scoreTimeline (entity records are not datable without chunk start_ms)",
			"bombArmings (the armament ring is dated on the manifest clock)",
		}
	}
	if in.StatsPath == "" {
		r.WithoutStats = withoutStatsFields()
	}
	return r
}

// withoutStatsFields lists, in the order the document exposes them, the fields that are
// empty or degraded when no match stats are provided.
func withoutStatsFields() []string {
	return []string{
		"scoreTimeline players (no scoreboard rows to pair the statborg slots to)",
		"scoreTimeline teamScores (final scores absent; the curve pairs by frag sums instead)",
		"objectives attribution (the per-round identity bridge has no match lines)",
		"identity scoreboard resolution (participants absent from the identity registry)",
		"coverage.teams control (the film's teams are not checked against the scoreboard)",
		"zoneStates team ownership (ZoneInput.TeamByXUID empty)",
		"bombStats bomb_carriers_killed (no resolved killer/victim pairs)",
	}
}

func fillReport(r *Report, doc replay.ReplayDocument, killsource *decfilm.Result) {
	r.Tracks = len(doc.Tracks)
	r.FrameCount = doc.FrameCount
	r.FrameInterval = doc.FrameIntervalMS
	r.DurationMS = doc.DurationMS
	if killsource != nil {
		r.Kills = len(killsource.Kills)
	}
	r.Shots = len(doc.Shots)
}
