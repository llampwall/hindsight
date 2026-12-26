// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_builds.go — GET /api/builds: what the build runner is doing right now (the active
// build and the queue, in order), each named in plain words, for the header's activity
// indicator. Read-only: it changes nothing, so the read-only mode serves it.

import (
	"net/http"
	"strings"

	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// libraryLabels names the library jobs.
var libraryLabels = map[string]string{
	meshjobs.JobWeapons:         "Weapons",
	meshjobs.JobWeaponsFull:     "Weapons (all)",
	meshjobs.JobVehicles:        "Vehicles",
	meshjobs.JobSpartanPieces:   "Armor",
	meshjobs.JobFirstPerson:     "First-person arms",
	meshjobs.JobFirstPersonFull: "First-person arms (all)",
	meshjobs.JobAnnouncer:       "Announcer sounds",
	meshjobs.JobWeaponIcons:     "Weapon icons",
	meshjobs.JobHudIcons:        "HUD icons",
	meshjobs.JobRanks:           "Rank badges",
	meshjobs.JobBackdrop:        "Home backdrop",
}

// buildLabeler names build keys, reading the stored matches at most once per request.
type buildLabeler struct {
	root    *store.Root
	matches []store.Match
	read    bool
}

func (l *buildLabeler) stored() []store.Match {
	if !l.read {
		l.read = true
		// ListMatchesNow: during a match index rebuild the labels fall back to the raw keys.
		if ms, _, err := l.root.ListMatchesNow(); err == nil {
			l.matches = ms
		}
	}
	return l.matches
}

// label names one build key: a library by name, "variant:<match>" as "<map> Forge layer",
// "recode:<match>" (the stored document re-decoded) as "<map> match update", a map mesh key as
// "<map> map" (the name of any stored match whose meshKeyOf it is, a match-keyed Forge world
// "forge_<rev>_match_<id>" included), anything else as the key itself.
//
// A High build's key carries the quality suffix (meshjobs.JobKey); it is named like its
// Standard key with " (HQ)" after it, never shown raw. Bare match IDs are no build key since
// 919c7729 (map builds key by meshKeyOf), so one is shown as itself.
func (l *buildLabeler) label(key string) string {
	name, _ := l.job(key)
	return name
}

// job names one build key as label does, with the stored match the build can be cancelled
// through: a map's or a Forge layer's ("" for a library, a re-decoded document, or a key no
// stored match has). The header's build menu reads it, so it asks nothing per stored match.
func (l *buildLabeler) job(key string) (name, matchID string) {
	base, q := meshjobs.SplitQuality(key)
	name, matchID = l.baseJob(base)
	if q == meshjobs.QualityHigh {
		name += " (HQ)"
	}
	return name, matchID
}

// jobJSON is one build of the GET /api/builds answer: its key, its name and, when it has one,
// the match it is cancelled through.
func (l *buildLabeler) jobJSON(key string) map[string]any {
	name, matchID := l.job(key)
	out := map[string]any{"key": key, "label": name}
	if matchID != "" {
		out["matchId"] = matchID
	}
	return out
}

func (l *buildLabeler) baseJob(key string) (name, matchID string) {
	if s, ok := libraryLabels[key]; ok {
		return s, ""
	}
	if id, ok := strings.CutPrefix(key, variantPrefix); ok {
		for _, m := range l.stored() {
			if m.MatchID == id {
				if m.MapName == "" {
					return "Forge layer", id
				}
				return m.MapName + " Forge layer", id
			}
		}
		return "Forge layer", ""
	}
	if id, ok := strings.CutPrefix(key, recodePrefix); ok {
		for _, m := range l.stored() {
			if m.MatchID == id && m.MapName != "" {
				return m.MapName + " match update", ""
			}
		}
		return "Match update", ""
	}
	for _, m := range l.stored() {
		if meshKeyOf(m) == key {
			if m.MapName != "" {
				return m.MapName + " map", m.MatchID
			}
			matchID = m.MatchID
		}
	}
	return key, matchID
}

// handleBuilds answers GET /api/builds with {"active": {key, label, matchId?, elapsedMs, step} | null,
// "queued": [{key, label, matchId?}...], "overall": {done, total, fraction}}; with no build runner,
// nothing is active and nothing queued, and overall is zero. "overall" (LOCAL-CHANGE
// (infinite-theater-3d)) is what the top-of-page "Optimizing assets" banner reads
// (web/src/ui/OptimizeBanner.tsx): fraction folds in the active job's own progress (Runner.
// Progress for the completed job count, active.Progress for the one in flight), so it moves
// smoothly within a single big library build, not just between jobs. step is the active job's
// label plus its own unit count when the build reports one ("Weapons 84/190"), read from
// active.Stage (set by a library's own progress reporter, e.g. weapons.buildWeapons) when it
// looks like "<done>/<total>"; otherwise step is just the label.
func (h serverHandlers) handleBuilds(w http.ResponseWriter, r *http.Request) {
	out := map[string]any{"active": nil, "queued": []map[string]any{}, "overall": overallProgressJSON(0, 0, nil)}
	if h.jobs == nil {
		writeJSON(w, http.StatusOK, out)
		return
	}
	active, queued := h.jobs.Activity()
	l := &buildLabeler{root: h.root}
	if active != nil {
		job := l.jobJSON(active.ModuleKey)
		job["elapsedMs"] = active.ElapsedMs
		job["step"] = stepLabel(job["label"].(string), active.Stage)
		out["active"] = job
	}
	list := make([]map[string]any, 0, len(queued))
	for _, k := range queued {
		list = append(list, l.jobJSON(k))
	}
	out["queued"] = list
	done, total := h.jobs.Progress()
	out["overall"] = overallProgressJSON(done, total, active)
	writeJSON(w, http.StatusOK, out)
}

// stepLabel is label, with active's own unit count appended when stage looks like "<n>/<m>"
// (set by a library build's progress reporter): "Weapons" + "84/190" -> "Weapons 84/190".
// Any other stage (or none) leaves label unchanged.
func stepLabel(label, stage string) string {
	a, b, ok := strings.Cut(stage, "/")
	if !ok || a == "" || b == "" || strings.ContainsFunc(a, notDigit) || strings.ContainsFunc(b, notDigit) {
		return label
	}
	return label + " " + stage
}

func notDigit(r rune) bool { return r < '0' || r > '9' }

// overallProgressJSON is the "overall" field of GET /api/builds: fraction is 0 when total is 0
// (nothing has ever been enqueued), else (done + the active job's own fraction) / total,
// clamped to [0,1] (a job enqueued after done was read could otherwise round fraction over 1
// for an instant).
func overallProgressJSON(done, total int, active *meshjobs.Snapshot) map[string]any {
	fraction := 0.0
	if total > 0 {
		f := float64(done)
		if active != nil {
			f += active.Progress
		}
		fraction = f / float64(total)
		if fraction > 1 {
			fraction = 1
		}
		if fraction < 0 {
			fraction = 0
		}
	}
	return map[string]any{"done": done, "total": total, "fraction": fraction}
}
