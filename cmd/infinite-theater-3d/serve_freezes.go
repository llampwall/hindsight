// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_freezes.go — WITH DIAGNOSTICS ON (serve_diagnostics.go), EVERY FREEZE IN A FILM WRITES A
// RECORD, with nobody watching. Off, the routes answer and do nothing.
//
// While a film is shown the page holds a watch (`POST /api/freezes/watch {"id"}`, renewed every
// 30 s, ended with `"end": true`), which keeps the diagnostics sampler (diag_sampler.go) running.
// A frame that took longer than the page's threshold (freezeWatch3d.ts) is posted a few seconds
// later (`POST /api/freezes {"watch", "freezes": [...]}`) with the page's own figures: the film time,
// what was linked, made or painted in it, the long animation frame's scripts. The server adds the
// app's CPU, disk and GPU from 5 s before to 3 s after it and the requests answered then, labels it
// (the map, how long, when in the film, the page's causes) and writes
// <data>/logs/freezes/<time>-<id>.json plus one line in index.jsonl. `GET /api/freezes` lists the
// latest; `node tools/theater.mjs freezes` prints them.

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	freezeWatchLease = 90 * time.Second
	freezesKept      = 1000
	freezeMaxBody    = 2 << 20
	freezesPerPost   = 50
	freezeBefore     = 5 * time.Second
	freezeAfter      = 3 * time.Second
)

type freezeReports struct {
	dir     string
	build   string
	sampler *diagSampler
	now     func() time.Time
	// system: the host's machine info (appSystemInfo), stamped on every record.
	system func() hostSystem
	// mapNameOf names a stored match's map ("" when unknown).
	mapNameOf func(matchID string) string

	mu sync.Mutex // one post written at a time (the index is appended)
}

func newFreezeReports(dataDir string, sampler *diagSampler) *freezeReports {
	return &freezeReports{dir: filepath.Join(dataDir, logsDirName(), "freezes"), build: buildStamp(), sampler: sampler, now: time.Now, system: appSystemInfo}
}

func watchLease(id string) string { return "watch:" + id }

// clientFreeze: the fields of the page's freeze the server reads (the rest is kept as sent).
type clientFreeze struct {
	ID      string          `json:"id"`
	EpochMs float64         `json:"epochMs"`
	Ms      float64         `json:"ms"`
	MatchID string          `json:"matchId"`
	FilmMs  *float64        `json:"filmMs"`
	Causes  []string        `json:"causes"`
	View    json.RawMessage `json:"view"`
}

type freezeSummary struct {
	CPUMax    float64 `json:"cpuMax"`
	SysCPUMax float64 `json:"sysCpuMax"`
	ReadMB    float64 `json:"readMB"`
	WriteMB   float64 `json:"writeMB"`
	GPUMax    float64 `json:"gpuMax,omitempty"`
	Requests  int     `json:"requests"`
}

// freezeIndexLine is a freeze's line in index.jsonl: what `theater.mjs freezes` prints.
type freezeIndexLine struct {
	ID      string        `json:"id"`
	File    string        `json:"file"`
	Started time.Time     `json:"started"`
	Build   string        `json:"build"`
	Label   string        `json:"label"`
	MatchID string        `json:"matchId,omitempty"`
	MapName string        `json:"mapName,omitempty"`
	FilmS   *float64      `json:"filmS,omitempty"`
	Ms      float64       `json:"ms"`
	Causes  []string      `json:"causes,omitempty"`
	Summary freezeSummary `json:"summary"`
	// View: the settings it ran on, as the page sent them (loadIndexLine.View).
	View json.RawMessage `json:"view,omitempty"`
}

type freezeReport struct {
	freezeIndexLine
	// Samples and requests: seconds from the freeze's start (negative before it).
	Samples  []loadSample  `json:"samples"`
	Requests []loadRequest `json:"requests"`
	// System: the machine it ran on (system_info.go); absent in records older than it.
	System *systemBlock    `json:"system,omitempty"`
	Client json.RawMessage `json:"client"`
}

// filmClock prints a film time as m:ss.
func filmClock(ms float64) string {
	s := int(math.Round(ms / 1000))
	return fmt.Sprintf("%d:%02d", s/60, s%60)
}

func freezeLabel(mapName string, c clientFreeze) string {
	parts := []string{}
	if mapName != "" {
		parts = append(parts, mapName)
	}
	took := fmt.Sprintf("%.1f s", c.Ms/1000)
	if c.Ms < 1000 {
		took = fmt.Sprintf("%.0f ms", c.Ms)
	}
	if c.FilmMs != nil {
		took += " at " + filmClock(*c.FilmMs)
	}
	parts = append(parts, took)
	if len(c.Causes) == 0 {
		parts = append(parts, "no cause seen")
	}
	parts = append(parts, c.Causes...)
	return strings.Join(parts, " · ")
}

// write records one post's freezes (page: the post's system stamp); the index lines it added.
func (f *freezeReports) write(raw []json.RawMessage, page pageSystem) ([]freezeIndexLine, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := os.MkdirAll(f.dir, 0o755); err != nil {
		return nil, err
	}
	index := filepath.Join(f.dir, "index.jsonl")
	previous := readJSONL[freezeIndexLine](index)
	var out []freezeIndexLine
	system := newSystemBlock(f.system(), page).withBuild()
	for _, r := range raw {
		var c clientFreeze
		if err := json.Unmarshal(r, &c); err != nil {
			return out, fmt.Errorf("bad freeze: %w", err)
		}
		if !loadIDPattern.MatchString(c.ID) || c.EpochMs <= 0 || c.Ms < 0 {
			return out, fmt.Errorf("bad freeze %q", c.ID)
		}
		started := time.UnixMilli(int64(c.EpochMs))
		samples, requests := f.sampler.window(started, started.Add(-freezeBefore), started.Add(time.Duration(c.Ms*float64(time.Millisecond))+freezeAfter))
		var s freezeSummary
		for _, x := range samples {
			// Its own figures: the samples whose second overlaps the freeze.
			if x.T < 0 || x.T > c.Ms/1000+1 {
				continue
			}
			s.CPUMax = max(s.CPUMax, x.CPU)
			s.SysCPUMax = max(s.SysCPUMax, x.SysCPU)
			s.ReadMB += x.ReadMB
			s.WriteMB += x.WriteMB
			if x.GPU != nil {
				s.GPUMax = max(s.GPUMax, *x.GPU)
			}
		}
		for _, q := range requests {
			if q.T+q.Ms/1000 >= 0 && q.T <= c.Ms/1000 {
				s.Requests++
			}
		}
		mapName := ""
		if c.MatchID != "" && f.mapNameOf != nil {
			mapName = f.mapNameOf(c.MatchID)
		}
		line := freezeIndexLine{
			ID:      c.ID,
			File:    started.Format("20060102-150405") + "-" + c.ID + ".json",
			Started: started,
			Build:   f.build,
			Label:   freezeLabel(mapName, c),
			MatchID: c.MatchID,
			MapName: mapName,
			Ms:      math.Round(c.Ms),
			Causes:  c.Causes,
			Summary: s,
			View:    c.View,
		}
		if c.FilmMs != nil {
			fs := math.Round(*c.FilmMs/100) / 10
			line.FilmS = &fs
		}
		body, err := json.MarshalIndent(freezeReport{freezeIndexLine: line, Samples: samples, Requests: requests, System: system, Client: r}, "", " ")
		if err != nil {
			return out, err
		}
		if err := os.WriteFile(filepath.Join(f.dir, line.File), body, 0o644); err != nil {
			return out, err
		}
		appendJSONL(index, line, previous, freezesKept)
		previous = append(previous, line)
		out = append(out, line)
	}
	pruneReports(f.dir, freezesKept)
	return out, nil
}

func (h serverHandlers) handleFreezeWatch(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID  string `json:"id"`
		End bool   `json:"end"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil || !loadIDPattern.MatchString(body.ID) {
		http.Error(w, "bad watch id", http.StatusBadRequest)
		return
	}
	switch {
	case h.freezes == nil:
	case body.End:
		h.freezes.sampler.drop(watchLease(body.ID))
	case h.diag.enabled():
		h.freezes.sampler.want(watchLease(body.ID), h.freezes.now().Add(freezeWatchLease))
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h serverHandlers) handleFreezes(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, freezeMaxBody))
	if err != nil {
		http.Error(w, "bad freezes", http.StatusBadRequest)
		return
	}
	if h.freezes == nil || !h.diag.enabled() {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	var body struct {
		Freezes []json.RawMessage `json:"freezes"`
		System  pageSystem        `json:"system"`
	}
	if err := json.Unmarshal(raw, &body); err != nil || len(body.Freezes) > freezesPerPost {
		http.Error(w, "bad freezes", http.StatusBadRequest)
		return
	}
	lines, err := h.freezes.write(body.Freezes, body.System)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	writeJSON(w, 200, lines)
}

func (h serverHandlers) handleFreezeList(w http.ResponseWriter, r *http.Request) {
	if h.freezes == nil {
		writeJSON(w, 200, []freezeIndexLine{})
		return
	}
	lines := readJSONL[freezeIndexLine](filepath.Join(h.freezes.dir, "index.jsonl"))
	limit := 20
	if n, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && n > 0 {
		limit = n
	}
	if len(lines) > limit {
		lines = lines[len(lines)-limit:]
	}
	if lines == nil {
		lines = []freezeIndexLine{}
	}
	writeJSON(w, 200, lines)
}

func (h serverHandlers) handleFreezeByID(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if h.freezes == nil || !loadIDPattern.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	for _, line := range readJSONL[freezeIndexLine](filepath.Join(h.freezes.dir, "index.jsonl")) {
		if line.ID == id {
			http.ServeFile(w, r, filepath.Join(h.freezes.dir, line.File))
			return
		}
	}
	http.NotFound(w, r)
}
