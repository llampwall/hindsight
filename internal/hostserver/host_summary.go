// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package hostserver

// host_summary.go - the summary of a registered match, completed from the stats the registration
// stored. A decode fills the summary's players from the film's roster and its length from the
// film; a registered match is not decoded, so its summary is written from the film's first chunk
// alone and would hold no player and no length: the armor route would answer an empty list and
// every Spartan would stay grey. The players and the length come from the stats instead.
// Written by hand: tools/genhostserver never touches it.

import (
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"strings"

	"github.com/JGtm/halo-infinite-film-decoder/replay"

	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// botIDPrefix opens the id the Halo API gives a bot ("bid(7.0)"); a human's is "xuid(N)".
const botIDPrefix = "bid("

// rosterOfStats is the match summary's players when only the match stats are known: the stats'
// scoreboard rows (name, id, team), put through rosterOf, so names and teams follow the same
// rules as a decode's roster. A row whose id is a bot's is flagged a bot. Nil when the stats
// are absent, unreadable or name no player.
func rosterOfStats(statsPath string) []store.Player {
	if statsPath == "" {
		return nil
	}
	raw, err := os.ReadFile(statsPath) //nolint:gosec // store path
	if err != nil {
		return nil
	}
	var stats build.Stats
	if err := json.Unmarshal(raw, &stats); err != nil {
		slog.Warn("roster: unreadable stats", "path", statsPath, "err", err)
		return nil
	}
	entries := make([]replay.RosterEntry, 0, len(stats.Players))
	for _, p := range stats.Players {
		team := p.TeamID
		entries = append(entries, replay.RosterEntry{
			XUID: p.XUID,
			Name: p.Name,
			Team: &team,
			Bot:  strings.HasPrefix(p.XUID, botIDPrefix),
		})
	}
	return rosterOf(replay.ReplayDocument{Roster: entries}, statsPath)
}

// durationOfStatsMS is the match length in milliseconds the full match payload gives
// (MatchInfo.Duration, else PlayableDuration, the same preference as the context header); 0 when
// the payload is absent or names none.
func durationOfStatsMS(fullStatsPath string) int {
	raw, err := os.ReadFile(fullStatsPath) //nolint:gosec // store path
	if err != nil {
		return 0
	}
	var p struct {
		Info struct {
			Duration         string `json:"Duration"`
			PlayableDuration string `json:"PlayableDuration"`
		} `json:"MatchInfo"`
	}
	if json.Unmarshal(raw, &p) != nil {
		return 0
	}
	for _, d := range []string{p.Info.Duration, p.Info.PlayableDuration} {
		if seconds, ok := contextDuration(d); ok && seconds > 0 {
			return int(seconds * 1000)
		}
	}
	return 0
}

// completeSummary fills what a summary lacks from the match's stored stats: its players when it
// has none, its length when it is zero. A summary that has them is returned as it is.
func completeSummary(root *store.Root, m store.Match) store.Match {
	if len(m.Players) == 0 {
		if players := rosterOfStats(optionalPath(root.MatchStatsPath(m.MatchID))); len(players) > 0 {
			m.Players = players
		}
	}
	if m.DurationMS == 0 && store.MatchIDValid(m.MatchID) {
		m.DurationMS = durationOfStatsMS(variantPath(root, m.MatchID, "stats-full.json"))
	}
	return m
}

// nameGameMode records the host's own name for the game mode in the match's stored stats when
// the service gave none (Match.ModeName). Stats the registration could not read are left as
// they are.
func nameGameMode(root *store.Root, id, mode string) error {
	if mode == "" {
		return nil
	}
	path, err := root.MatchStatsPath(id)
	if err != nil {
		return err
	}
	raw, err := os.ReadFile(path) //nolint:gosec // store path
	if err != nil {
		return fmt.Errorf("read stats: %w", err)
	}
	var stats build.Stats
	if err := json.Unmarshal(raw, &stats); err != nil {
		return fmt.Errorf("parse stats: %w", err)
	}
	if stats.GameVariantName != "" {
		return nil
	}
	stats.GameVariantName = mode
	out, err := json.Marshal(stats)
	if err != nil {
		return err
	}
	return root.WriteFile(path, out)
}
