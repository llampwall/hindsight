// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package store

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// Player is one player of the match summary, from the document's roster (the film's own
// player table): a name, the team the film writes for the player, and the bot flag. The
// xuid is omitted when the film did not name the player (a bot without a declaration).
type Player struct {
	Name   string `json:"name"`
	XUID   string `json:"xuid,omitempty"`
	TeamID int    `json:"teamId"`
	IsBot  bool   `json:"isBot"`
}

// Match is the small match.json summary the store lists: enough for a viewer to pick a
// match (id, map, build, duration, roster, import time) without reading the document.
type Match struct {
	MatchID         string   `json:"matchId"`
	MapName         string   `json:"mapName"`
	MapAssetID      string   `json:"mapAssetId,omitempty"`
	MapAssetVersion string   `json:"-"`
	MapModule       string   `json:"mapModule"`
	Build           string   `json:"build"`
	DurationMS      int      `json:"durationMs"`
	Players         []Player `json:"players"`
	ImportedAt      string   `json:"importedAt"`
}

// SaveMatchMeta writes match.json for id (atomically) and refreshes its row in the match index.
func (r *Root) SaveMatchMeta(id string, m Match) error {
	path, err := r.MatchMetaPath(id)
	if err != nil {
		return err
	}
	raw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	if err := r.WriteFile(path, append(raw, '\n')); err != nil {
		return err
	}
	r.indexPut(id)
	return nil
}

// LoadReplay reads the match's built document bytes (replay.json.gz).
func (r *Root) LoadReplay(id string) ([]byte, error) {
	path, err := r.MatchReplayPath(id)
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, fmt.Errorf("%w: %s", ErrNotFound, id)
		}
		return nil, err
	}
	return raw, nil
}

// MatchMeta reads the match's match.json.
func (r *Root) MatchMeta(id string) (Match, error) {
	var m Match
	path, err := r.MatchMetaPath(id)
	if err != nil {
		return m, err
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return m, fmt.Errorf("%w: %s", ErrNotFound, id)
		}
		return m, err
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		return m, fmt.Errorf("match %s: unreadable summary: %w", id, err)
	}
	m.MapAssetVersion = matchMapVersion(filepath.Dir(path), m.MapAssetID)
	return m, nil
}

// CompleteMatch gives a summary that is not stored yet the fields MatchMeta reads from the match's
// other files: the map variant version, from the stored stats. A summary whose id is not valid, or
// whose stats are missing or name another map, keeps an empty version, as MatchMeta leaves it.
func (r *Root) CompleteMatch(m Match) Match {
	if path, err := r.MatchMetaPath(m.MatchID); err == nil {
		m.MapAssetVersion = matchMapVersion(filepath.Dir(path), m.MapAssetID)
	}
	return m
}

func matchMapVersion(dir, asset string) string {
	raw, err := os.ReadFile(filepath.Join(dir, "stats-full.json"))
	if err != nil || asset == "" {
		return ""
	}
	var stats struct {
		Info struct {
			Map struct {
				ID      string `json:"AssetId"`
				Version string `json:"VersionId"`
			} `json:"MapVariant"`
		} `json:"MatchInfo"`
	}
	if json.Unmarshal(raw, &stats) != nil || stats.Info.Map.ID != asset {
		return ""
	}
	return stats.Info.Map.Version
}
