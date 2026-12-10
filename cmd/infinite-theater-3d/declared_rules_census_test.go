// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// The declared-rules census over every cached match: each rule Hindsight used to read
// from the variant's display name (the score-target table, the regulation clock, the rounds
// reading, the score timeline kind, the random starts, the map's mode filters), against the
// same rule on what the match declares. Opt-in: IT3D_MODE_CENSUS_DATA names a data folder
// holding matches/<id>/. Every difference is listed, none dropped.

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/mapmesh"
)

// The retired name rules, kept here only to say where they disagreed.
var censusWords = regexp.MustCompile(`[^a-z0-9]+`)

func censusHas(name string, words ...string) bool {
	n := " " + censusWords.ReplaceAllString(strings.ToLower(name), " ") + " "
	for _, w := range words {
		if strings.Contains(n, " "+w+" ") {
			return true
		}
	}
	return false
}

func censusOldRegulation(variant string) (int, bool) {
	switch variant {
	case "CTF:Arena", "CTF:Arena Neutral Flag", "Team Slayer:Arena", "Slayer:Arena", "Slayer:Arena Super Fiesta", "Slayer:Arena Tactical", "Strongholds:Arena", "Arena:Slayer", "Arena:Team Slayer", "Ranked:Slayer":
		return 720, true
	}
	return 0, false
}

func censusOldRounds(variant string) bool {
	return variant == "Arena:Oddball" || variant == "Ranked:Oddball" || variant == "Oddball:Arena"
}

func censusOldTimeline(variant string) string {
	switch {
	case censusHas(variant, "ctf", "neutral flag", "king of the hill", "koth", "assault", "neutral bomb", "one bomb"):
		return "events"
	case censusHas(variant, "slayer", "team snipers"):
		return "hidden"
	}
	return ""
}

// censusOldFilterMode maps a name to the declared mode whose filters the retired name rule gave.
func censusOldFilterMode(variant string) string {
	for _, c := range []struct {
		mode  string
		words []string
	}{
		{"ctf", []string{"ctf", "capture the flag", "neutral flag"}}, {"strongholds", []string{"strongholds"}},
		{"oddball", []string{"oddball"}}, {"koth", []string{"king of the hill", "koth"}}, {"land_grab", []string{"land grab"}},
		{"stockpile", []string{"stockpile"}}, {"extraction", []string{"extraction"}}, {"assault", []string{"assault", "neutral bomb", "one bomb"}},
		{"infection", []string{"infection"}}, {"elimination", []string{"elimination"}}, {"total_control", []string{"total control"}},
		{"firefight", []string{"firefight"}},
	} {
		if censusHas(variant, c.words...) {
			return c.mode
		}
	}
	return ""
}

func TestDeclaredRulesCensus(t *testing.T) {
	data := os.Getenv("IT3D_MODE_CENSUS_DATA")
	if data == "" {
		t.Skip("IT3D_MODE_CENSUS_DATA not set")
	}
	dirs, err := os.ReadDir(storedMatchesDir(t, data))
	if err != nil {
		t.Fatal(err)
	}
	var diffs []string
	films := 0
	for _, d := range dirs {
		dir := filepath.Join(storedMatchesDir(t, data), d.Name())
		if _, err := os.Stat(filepath.Join(dir, "chunks", "chunk_00.bin")); err != nil {
			continue
		}
		films++
		id := d.Name()[:8]
		decl := build.StoredDeclaration(filepath.Join(dir, "stats.json"), filepath.Join(dir, "chunks"))
		var stats struct {
			Name string `json:"gameVariantName"`
		}
		if raw, err := os.ReadFile(filepath.Join(dir, "stats.json")); err == nil {
			_ = json.Unmarshal(raw, &stats)
		}
		var payload map[string]any
		if raw, err := os.ReadFile(filepath.Join(dir, "stats-full.json")); err == nil {
			_ = json.Unmarshal(raw, &payload)
		}
		mode := decl.Mode.Mode
		add := func(rule string, old, now any) {
			if fmt.Sprint(old) != fmt.Sprint(now) {
				diffs = append(diffs, fmt.Sprintf("%s %-22s name %-26q declared %-12q  was %v  now %v", id, rule, stats.Name, mode, old, now))
			}
		}
		oldTarget, okT := censusOldScoreTarget(stats.Name)
		newTarget, okN := decl.ScoreToWin()
		add("score target", fmt.Sprint(oldTarget, okT), fmt.Sprint(newTarget, okN))
		oldReg, okR := censusOldRegulation(stats.Name)
		newReg, okNR := contextRegulationSeconds(decl, payload)
		add("regulation clock", fmt.Sprint(oldReg, okR), fmt.Sprint(newReg, okNR))
		add("rounds reading", censusOldRounds(stats.Name), contextRoundsDecide(mode))
		header := contextJSON{}
		contextScoreTimelineKind(header, mode)
		now, _ := header["score_timeline_kind"].(string)
		add("score timeline kind", censusOldTimeline(stats.Name), now)
		oldRandom := censusHas(stats.Name, "castle wars", "fiesta", "husky raid")
		tiers := weaponTiersFor(decl)
		add("random starts", oldRandom, tiers != nil && tiers.RandomStarts)
		oldF, _ := json.Marshal(mapmesh.ModeFilters(censusOldFilterMode(stats.Name)))
		newF, _ := json.Marshal(mapmesh.ModeFilters(mode))
		if string(oldF) != string(newF) {
			add("map mode filters", "filters of "+censusOldFilterMode(stats.Name), "filters of "+mode)
		}
	}
	t.Logf("%d films, %d rule differences between the name and the declaration:", films, len(diffs))
	for _, line := range diffs {
		t.Log("  " + line)
	}
}
