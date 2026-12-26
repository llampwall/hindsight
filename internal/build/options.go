// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package build

// options.go — assembling the replay.Options of a standalone decode, in the order
// LevelUp's replaybuild does it (statborg second decode, mode gates, per-round identity
// bridge, kill references), without any of the application glue: no DuckDB, no ports, no
// title registry, no job queue.

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strconv"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/JGtm/halo-infinite-film-decoder/types"

	"github.com/llampwall/infinite-theater-3d/internal/refdata"
)

// buildOptions assembles the decoder options from what the film already says plus the
// optional match stats. Every layer that needs an absent input gets its zero entry, and
// the document publishes the silence (its coverage sections), it does not invent data.
func buildOptions(ctx context.Context, matchID string, film *decfilm.Film, deaths []types.Death,
	killsource *decfilm.Result, in Input, entry decfilm.MapQuantEntry,
) (replay.Options, liveInputs) {
	stats, haveStats := loadStats(ctx, in)
	lines, teams, roster := linesOfStats(stats)
	recs, bursts, horloge := statborg(ctx, matchID, film)
	if !haveStats {
		// No API match (an imported film): the lines are the film's own counters (filmstats.go).
		lines, roster = filmLines(recs, deaths, killsource)
		slog.InfoContext(ctx, "match lines read from the film", "match_id", matchID, "lines", len(lines),
			"lines_detail", fmt.Sprint(lines))
		// The film's own player table (chunk_00 seats) names every human from the first chunk. A
		// film still being written has no death feed, so without the seats the player index of a
		// human is not read until the highlights chunk lands, and his lives stay unattached.
		roster = withFilmTableXUIDs(ctx, matchID, film, roster)
	}
	mode := declaredMode(ctx, matchID, stats.GameVariantCategory, film.Chunk(0))
	gates := replay.GardesDuMode(mode)
	in.Zone.TeamByXUID = teams
	if in.ScoreTarget == 0 {
		// The score to win the film's own game variant declares (replay.ScoreTarget's name
		// table is not read: it lacked "Ranked:CTF 5 Captures" and gave One Flag 3, its film 1).
		if info, ok := decfilm.DeclaredMatchInfo(film.Chunk(0)); ok && info.ScoreDeVictoire != nil && *info.ScoreDeVictoire > 0 {
			in.ScoreTarget = int(*info.ScoreDeVictoire)
		}
	}
	pont := replay.NouveauPontParManche(recs, deathInstants(deaths), lines, nil).WithSeats(filmSeats(ctx, matchID, film))
	kills, matchKills, causes := killRefs(killsource, withFeedXUIDs(killsource, withFilmSeats(ctx, matchID, film, deaths)))
	live := liveInputs{recs: recs, target: in.ScoreTarget, hill: mode.Family == decfilm.ObjectiveTypeHill, haveStats: haveStats}
	objectives, unnamed := objectivesOf(ctx, matchID, recs, deaths, objectiveFamily(mode, gates), pont)
	flag := replay.EntreeDuDrapeau(recs, bursts, pont, gates.Drapeau)
	flag.Spawns = in.FlagSpawns
	return replay.Options{
		MapQuant:          &entry,
		Zone:              in.Zone,
		Deaths:            deaths,
		RosterXUIDs:       roster,
		Participants:      participantsOf(stats),
		Bots:              botsOf(killsource),
		ScoreboardTeams:   teams,
		Score:             scoreInput(recs, lines, teams, stats, in.ScoreTarget, mode.Family == decfilm.ObjectiveTypeHill),
		Flag:              flag,
		Vip:               replay.EntreeDeLaCouronne(recs, gates.VIP),
		Skull:             replay.EntreeDuCrane(recs, gates.Crane, pont),
		Bomb:              replay.EntreeDeLaBombe(horloge, gates.Bombe),
		StatborgIdentity:  pont.Identite(),
		Objectives:        objectives,
		ObjectivesUnnamed: unnamed,
		NeutralDeaths:     neutralDeaths(ctx, matchID, killsource),
		Kills:             kills,
		MatchKills:        matchKills,
		KillCauses:        causes,
		ProfilDeBalayage:  profileOf(killsource),
		Labels:            refdata.Labels(),
		EquipmentEnergy:   refdata.EquipmentEnergy(),
	}, live
}

// liveInputs is what the film kill reading needs from the option assembly once the document is
// built (filmkills.go): the statborg records and the score layer's settings.
type liveInputs struct {
	recs      []types.StatRecord
	target    int
	hill      bool
	haveStats bool
}

// loadStats reads the optional match stats. Any problem degrades to the zero Stats and is
// logged, never returned: a bad optional input must not fail a decode the film alone can
// carry.
func loadStats(ctx context.Context, in Input) (Stats, bool) {
	var s Stats
	if in.StatsPath == "" {
		return s, false
	}
	raw, err := os.ReadFile(in.StatsPath)
	if err != nil {
		slog.WarnContext(ctx, "match stats unreadable: building from the film alone", "err", err, "path", in.StatsPath)
		return s, false
	}
	if err := jsonUnmarshal(raw, &s); err != nil {
		slog.WarnContext(ctx, "match stats invalid: building from the film alone", "err", err, "path", in.StatsPath)
		return s, false
	}
	if s.GameVariantCategory == 0 {
		s.GameVariantCategory = fullStatsCategory(filepath.Join(filepath.Dir(in.StatsPath), "stats-full.json"))
	}
	return s, true
}

// fullStatsCategory reads MatchInfo.GameVariantCategory from the raw match stats the fetch
// stores beside stats.json; 0 when the file is absent or unreadable (the film's own variant
// then declares the mode alone).
func fullStatsCategory(path string) int {
	raw, err := os.ReadFile(path) //nolint:gosec // store path
	if err != nil {
		return 0
	}
	var full struct {
		MatchInfo struct {
			GameVariantCategory int `json:"GameVariantCategory"`
		} `json:"MatchInfo"`
	}
	if jsonUnmarshal(raw, &full) != nil {
		return 0
	}
	return full.MatchInfo.GameVariantCategory
}

// statborg reads the entity records of the film once, with their capture bursts and the
// chunk clock of the manifest (the bomb armament ring is dated on it). Empty when the film
// has no datable records: the score curve and the mode layers then publish their silence.
func statborg(ctx context.Context, matchID string, film *decfilm.Film) ([]types.StatRecord, []int, map[int]int) {
	meta := film.Meta()
	if !hasDatableChunk(meta) {
		// LevelUp reads this section through the manifest-dated chunks (objectives.
		// StatRecordsAvecReplis); a film without manifest metadata has nothing datable,
		// so the entity records are not read and the score curve stays absent.
		if len(meta) > 0 {
			slog.InfoContext(ctx, "no manifest-dated chunks: entity records not read", "match_id", matchID)
		}
		return nil, nil, nil
	}
	recs := decfilm.StatRecords(film)
	if len(recs) == 0 {
		slog.InfoContext(ctx, "no entity records in the film: score curve empty", "match_id", matchID)
	}
	return recs, decfilm.CaptureBurstTimes(film), chunkClock(meta)
}

// hasDatableChunk says whether the film carries at least one manifest-dated chunk
// (a chunk type other than zero, the synthesized form LoadDir gives a file not in the manifest).
func hasDatableChunk(meta []decfilm.ChunkMeta) bool {
	for _, m := range meta {
		if m.ChunkType != 0 {
			return true
		}
	}
	return false
}

// chunkClock renders the manifest clock (start_ms per chunk index) that the bomb armament
// ring is dated on.
func chunkClock(meta []decfilm.ChunkMeta) map[int]int {
	out := make(map[int]int, len(meta))
	for _, m := range meta {
		out[m.Index] = m.StartMS
	}
	return out
}

// objectivesOf names the objective actions of the film and attributes them per round. The count is
// the objective actions the film names whose slot no player was found for: they are not published,
// and the document's coverage says so (coverage.objectives.noSlot).
func objectivesOf(ctx context.Context, matchID string, recs []types.StatRecord,
	deaths []types.Death, family string, pont *replay.PontParManche,
) ([]decfilm.IdentifiedEvent, int) {
	named := decfilm.NamedEventsFrom(recs, family, nil)
	if len(named) == 0 {
		return nil, 0
	}
	if deaths == nil {
		slog.WarnContext(ctx, "objective actions not identified: death feed unreadable", "match_id", matchID)
		return nil, decfilm.CountObjectiveFamily(named)
	}
	out, _ := decfilm.IdentifyNamedEventsByRound(named, pont.Identite())
	unnamed := decfilm.CountObjectiveFamily(named) - decfilm.CountObjectiveFamily(out)
	slog.InfoContext(ctx, "objective actions identified per round",
		"match_id", matchID, "named", len(named), "identified", len(out), "objective_actions_without_player", unnamed)
	return out, unnamed
}

// filmSeats is the players of the film's own table (chunk_00) in seat order; nil when it is unread or
// a seat holds no player.
func filmSeats(ctx context.Context, matchID string, film *decfilm.Film) []string {
	if film == nil {
		return nil
	}
	table, err := decfilm.ScanFilmPlayerTable(film)
	if err != nil {
		slog.InfoContext(ctx, "film player table unread: no stat slot named by its seat", "match_id", matchID, "err", err)
		return nil
	}
	out := make([]string, 0, len(table.Seats))
	for i, s := range table.Seats {
		if s.XUID == 0 || s.FilmIndex != i {
			return nil
		}
		out = append(out, formatXUID(s.XUID))
	}
	return out
}

// objectiveFamily is the objective family whose statborg slots are named for this match. The
// carrier gates have no zone flag (zones are not carried), so the zone family comes from the
// declared mode itself: without it a Strongholds, Total Control or Land Grab film named no
// zone_captures/zone_secures, the zone layer had no capture to pair its slots with, and every
// such film published no zoneStates (coverage.zones captures 0). VIP stays unnamed here, as
// before: its crown layer reads its own entry (replay.EntreeDeLaCouronne).
func objectiveFamily(mode decfilm.DeclaredMode, gates replay.GardesDesPorteurs) string {
	switch {
	case gates.Drapeau:
		return decfilm.ObjectiveTypeFlag
	case gates.Crane:
		return decfilm.ObjectiveTypeSkull
	case gates.Bombe:
		return decfilm.ObjectiveTypeBomb
	case mode.Family == decfilm.ObjectiveTypeZone:
		return decfilm.ObjectiveTypeZone
	default:
		return ""
	}
}

// neutralDeaths renders the deaths nobody claims, with their type resolved from the kill
// source decode. The pictogram of the title is LevelUp glue (an asset URL, not data); the
// stable kind identifier (the document's contract) needs no table. Without a killsource
// decode the layer is absent: the death feed lines keep their generic marker, which is
// the decoder's own rule for an unresolved nature.
func neutralDeaths(ctx context.Context, matchID string, res *decfilm.Result) []replay.NeutralDeath {
	if res == nil || len(res.UnclaimedDeaths) == 0 {
		return nil
	}
	if !res.LineByLinePublishable() {
		slog.InfoContext(ctx, "line-by-line attribution refused: neutral deaths without type", "match_id", matchID)
		return nil
	}
	var out []replay.NeutralDeath
	for _, d := range res.UnclaimedDeaths {
		if d.VictimXUID == 0 {
			continue
		}
		out = append(out, replay.NeutralDeath{
			XUID:   strconv.FormatUint(d.VictimXUID, 10),
			FeedMs: d.TimeMS,
			Kind:   string(d.Source.Class),
			Tinted: true,
		})
	}
	return out
}

// killRefs resolves, from the SAME killsource pass, the three kill entries the document
// consumes: the equipment-episode kills, the bomb-carrier pairs and the kill causes. The
// resolution is entirely film-native: the killer, assist and victim gamertags are resolved
// to xuids against the film's own death feed (each death record carries both the victim's
// xuid and gamertag), exactly as LevelUp does. Without a killsource decode, or with the
// line-by-line gate closed, the entries are zero: the document publishes the silence.
func killRefs(res *decfilm.Result, deaths []types.Death) (replay.KillsInput, replay.MatchKillsInput, []replay.KillCause) {
	if res == nil || !res.LineByLinePublishable() {
		return replay.KillsInput{}, replay.MatchKillsInput{}, nil
	}
	byGamertag, _ := gamertagXUIDIndex(deaths)
	bots := botBids(res)
	refs := make([]replay.EquipmentKillRef, 0, len(res.Kills))
	pairs := make([]replay.KillRef, 0, len(res.Kills))
	causes := make([]replay.KillCause, 0, len(res.Kills))
	for _, k := range res.Kills {
		killer, ok := byGamertag[k.Feed.Killer]
		if !ok {
			// A bot killer has no xuid: its cause is published under the bot's `bid(N.0)`, the
			// key the roster and the score lines give it. It has no equipment or pair entry (both
			// are keyed by xuid).
			if bid, isBot := bots[k.Feed.Killer]; isBot {
				cause := replay.KillCause{FeedMs: k.TimeMS, Killer: bid, Class: string(k.Source.Class), Category: categoryOf(k.Source.Category)}
				if v, vok := byGamertag[k.Victim]; vok {
					cause.Victim = formatXUID(v)
				} else {
					cause.Victim = bots[k.Victim]
				}
				causes = append(causes, cause)
			}
			continue // no resolved identity: the frag meets no slot, omitting is lossless
		}
		ref := replay.EquipmentKillRef{XUID: killer, TimeMS: k.TimeMS}
		if k.Assist.Known && k.Assist.Name != "" {
			if a, ok := byGamertag[k.Assist.Name]; ok {
				ref.AssistXUID, ref.AssistKnown = a, true
			}
		}
		refs = append(refs, ref)
		cause := replay.KillCause{
			FeedMs:   k.TimeMS,
			Killer:   formatXUID(killer),
			Class:    string(k.Source.Class),
			Category: categoryOf(k.Source.Category),
		}
		victim, vok := byGamertag[k.Victim]
		if vok {
			cause.Victim = formatXUID(victim)
			pairs = append(pairs, replay.KillRef{KillerXUID: killer, VictimXUID: victim, TimeMS: int64(k.TimeMS)})
		} else {
			cause.Victim = bots[k.Victim] // a bot victim: its `bid(N.0)`, empty when the roster lacks it
		}
		causes = append(causes, cause)
	}
	return replay.KillsInput{Read: true, Kills: refs, Paths: deathsPaths(res)},
		replay.MatchKillsInput{Read: true, Kills: pairs, Dropped: len(res.Kills) - len(pairs)}, causes
}

// botBids maps each bot the kill decode's roster declares, by its name with and without the
// "[bot]" suffix, to its `bid(N.0)` (the form the document's roster and score lines use).
func botBids(res *decfilm.Result) map[string]string {
	out := map[string]string{}
	for _, b := range res.Roster.Bots {
		id := replay.BotIdentity{BotID: b.BotID, BotIDLu: true}.Bid()
		if id == "" {
			continue
		}
		out[b.Name] = id
		out[b.Name+decfilm.BotSuffix] = id
	}
	return out
}

// withFilmSeats adds the film's own player table (chunk_00: each seat's xuid and gamertag, as the
// game wrote them) to the death feed, for the gamertag -> xuid table. The death feed names only
// players who died: a killer who never did (a human against bots) had no xuid, and every line he
// was credited with was dropped. The table is the start of the film, so a player who joined later
// is still named by the deaths alone. A seat and a death that disagree make the gamertag ambiguous
// (gamertagXUIDIndex), never one over the other.
func withFilmSeats(ctx context.Context, matchID string, film *decfilm.Film, deaths []types.Death) []types.Death {
	if film == nil {
		return deaths
	}
	table, err := decfilm.ScanFilmPlayerTable(film)
	if err != nil || len(table.Seats) == 0 {
		if err != nil {
			slog.InfoContext(ctx, "film player table unread: kill identities from the death feed only", "match_id", matchID, "err", err)
		}
		return deaths
	}
	out := make([]types.Death, 0, len(table.Seats)+len(deaths))
	for _, s := range table.Seats {
		if s.Gamertag != "" && s.XUID != 0 {
			out = append(out, types.Death{XUID: s.XUID, Gamertag: s.Gamertag})
		}
	}
	return append(out, deaths...)
}

// withFilmTableXUIDs adds the xuids the film's own player table seats (chunk_00) to the roster
// the player index table is read with. Unchanged when the table is unread.
func withFilmTableXUIDs(ctx context.Context, matchID string, film *decfilm.Film, roster []uint64) []uint64 {
	if film == nil {
		return roster
	}
	table, err := decfilm.ScanFilmPlayerTable(film)
	if err != nil || len(table.Seats) == 0 {
		return roster
	}
	seen := make(map[uint64]bool, len(roster)+len(table.Seats))
	out := make([]uint64, 0, len(roster)+len(table.Seats))
	for _, x := range roster {
		if !seen[x] {
			seen[x] = true
			out = append(out, x)
		}
	}
	added := 0
	for _, s := range table.Seats {
		if s.XUID != 0 && !seen[s.XUID] {
			seen[s.XUID] = true
			out = append(out, s.XUID)
			added++
		}
	}
	if added > 0 {
		slog.InfoContext(ctx, "index roster completed from the film's player table", "match_id", matchID, "added", added)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// withFeedXUIDs adds the kill feed's own gamertag -> xuid pairs (decfilm.Result.FeedXUIDs,
// LOCAL-CHANGE) to the deaths. The feed names every killer, including one who joined in progress
// and never died: neither the film's table nor the death feed carries him (96809be1, one such player), and
// his kills had no killer xuid. A disagreement with a seat or a death makes the gamertag
// ambiguous, as for the seats.
func withFeedXUIDs(res *decfilm.Result, deaths []types.Death) []types.Death {
	if res == nil || len(res.FeedXUIDs) == 0 {
		return deaths
	}
	names := make([]string, 0, len(res.FeedXUIDs))
	for name := range res.FeedXUIDs {
		names = append(names, name)
	}
	sort.Strings(names)
	out := make([]types.Death, 0, len(names)+len(deaths))
	for _, name := range names {
		if xuid := res.FeedXUIDs[name]; name != "" && xuid != 0 {
			out = append(out, types.Death{XUID: xuid, Gamertag: name})
		}
	}
	return append(out, deaths...)
}

// gamertagXUIDIndex builds the gamertag -> xuid table from the film's death feed. A gamertag
// seen under two xuids enters no table: neither is safer than the other, and its frags stay
// unresolved (the count of such gamertags is the ambiguity measure LevelUp logs).
func gamertagXUIDIndex(deaths []types.Death) (map[string]uint64, int) {
	out := make(map[string]uint64, len(deaths))
	ambiguous := map[string]bool{}
	for _, d := range deaths {
		if d.Gamertag == "" || ambiguous[d.Gamertag] {
			continue
		}
		if first, seen := out[d.Gamertag]; seen && first != d.XUID {
			ambiguous[d.Gamertag] = true
			delete(out, d.Gamertag)
			continue
		}
		out[d.Gamertag] = d.XUID
	}
	return out, len(ambiguous)
}

// deathsPaths renders the two death-reading paths' tallies into the artifact's coverage block
// (the health of the same decode that Read already qualifies). Nil when the pass is nil.
func deathsPaths(res *decfilm.Result) *replay.DeathsPathsCoverage {
	if res == nil {
		return nil
	}
	return &replay.DeathsPathsCoverage{
		Walk: pathTally(res.Stats.Walk),
		Scan: pathTally(res.Stats.Scan),
	}
}

func pathTally(s decfilm.PathStats) replay.DeathsPathTally {
	return replay.DeathsPathTally{Population: s.Population, Matched: s.Matched, Published: s.Published}
}

// categoryOf renders the damage modifier under its engine name (the stable identifiers of
// the document contract), empty when it is None.
func categoryOf(c decfilm.Category) string {
	names := []string{"None", "Headshot", "HeadshotMultiplier", "SilentMelee", "CollisionDamage", "AttachedDamage", "WeakSpot", "ChainedProjectile", "SweetHeat", "VehicleTransferDamage"}
	if c < 0 || int(c) >= len(names) {
		return ""
	}
	if c == decfilm.CategoryNone {
		return ""
	}
	return names[c]
}

// profileOf is the scan profile the killsource pass calibrated on THIS film; nil when the
// decode did not run, in which case the decoder keeps its default profile invariant.
func profileOf(res *decfilm.Result) *decfilm.ProfilDeBalayage {
	if res == nil {
		return nil
	}
	p := res.ProfilCalibre
	return &p
}
