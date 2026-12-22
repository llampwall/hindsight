// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_loadreports.go — WITH DIAGNOSTICS ON (serve_diagnostics.go), EVERY 3D LOAD WRITES A
// REPORT, with nobody watching. Off, the routes answer and do nothing.
//
// The page opens a load (`POST /api/load-reports/start`) when its 3D view starts loading and
// closes it (`POST /api/load-reports`) when the load is ready, fails, stalls or is left. Between
// the two the diagnostics sampler (diag_sampler.go) samples the app's process tree once a second
// (CPU, disk bytes, working set; the GPU's use and memory from Windows' counters, gpu_counters_windows.go)
// and records every request answered (path, status, bytes, time). The close carries the page's own figures (phases, steps,
// freezes, late links, compile waits, renderer counts); the server adds its samples, the requests,
// the setup steps that rebuilt caches since the previous report, and a label (the map, whether
// this build opened it before, a rebuild, the session's first load), and writes
// <data>/logs/loads/<time>-<id>.json plus one line in index.jsonl. `GET /api/load-reports` lists
// the latest; `node tools/theater.mjs loads` prints them.

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	loadWindowMax     = 20 * time.Minute
	loadWindowsOpen   = 4
	loadReportsKept   = 300
	loadReportMaxBody = 4 << 20
	loadRequestsKept  = 2000
	loadMemoryWait    = 5 * time.Second
)

// procTotals: the app's process tree's cumulative counters, and the machine's CPU time.
type procTotals struct {
	cpuTicks, readBytes, writeBytes, workingSet, sysBusy, sysTotal uint64
	processes                                                      int
}

// loadSample is one second of a load: the app's processes' share of the machine's CPU (100 is
// every core busy), the machine's, the disk bytes the app read and wrote in that second, its
// working set, and the GPU's use and memory when known.
type loadSample struct {
	T            float64  `json:"t"`
	CPU          float64  `json:"cpu"`
	SysCPU       float64  `json:"sysCpu"`
	ReadMB       float64  `json:"readMB"`
	WriteMB      float64  `json:"writeMB"`
	WorkingSetMB float64  `json:"workingSetMB"`
	Processes    int      `json:"processes"`
	GPU          *float64 `json:"gpu,omitempty"`
	GPUMemMB     *float64 `json:"gpuMemMB,omitempty"`
	// GPUMemAppMB: this app's share of GPUMemMB.
	GPUMemAppMB *float64 `json:"gpuMemAppMB,omitempty"`
	gpuTotalMB  float64
}

// loadRequest is one request answered during the load (t: seconds since its start).
type loadRequest struct {
	T      float64 `json:"t"`
	Method string  `json:"method,omitempty"` // empty for GET
	Path   string  `json:"path"`
	Status int     `json:"status"`
	Bytes  int64   `json:"bytes"`
	Ms     float64 `json:"ms"`
}

type loadReports struct {
	dir     string
	setup   string // the setup steps' log (setup-steps.jsonl)
	build   string
	sampler *diagSampler
	now     func() time.Time
	// system: the host's machine info (appSystemInfo), stamped on every report.
	system func() hostSystem
	// mapNameOf names a stored match's map ("" when unknown): the label's first word.
	mapNameOf func(matchID string) string
	// redo: the work-redone record a report lists from (workRedone; tests give their own).
	redo *redoLog
	// redoFrom: when the previous report was written (zero before the first: everything since the
	// process started). Guarded by mu.
	redoFrom time.Time

	mu sync.Mutex
	// open: each open load's start.
	open map[string]time.Time
	// order: the open loads' ids, oldest first.
	order []string
}

func newLoadReports(dataDir string, sampler *diagSampler) *loadReports {
	return &loadReports{
		dir:     filepath.Join(dataDir, logsDirName(), "loads"),
		setup:   filepath.Join(dataDir, logsDirName(), "setup-steps.jsonl"),
		build:   buildStamp(),
		sampler: sampler,
		now:     time.Now,
		system:  appSystemInfo,
		redo:    workRedone,
		open:    map[string]time.Time{},
	}
}

// buildStamp names the running build: the version and the executable's time (a dev build's
// version never changes; each packaged exe replaces the last in place).
func buildStamp() string {
	exe, err := os.Executable()
	if err != nil {
		return Version
	}
	st, err := os.Stat(exe)
	if err != nil {
		return Version
	}
	return Version + " " + st.ModTime().Format("2006-01-02 15:04:05")
}

var loadIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

func loadLease(id string) string { return "load:" + id }

// begin opens a load and takes the sampler for it (up to loadWindowMax); a known id is left as it
// is. Past loadWindowsOpen loads the oldest is closed unreported (a page that never came back).
func (l *loadReports) begin(id string) {
	l.mu.Lock()
	if _, ok := l.open[id]; ok {
		l.mu.Unlock()
		return
	}
	dropped := ""
	if len(l.order) >= loadWindowsOpen {
		dropped = l.order[0]
		delete(l.open, dropped)
		l.order = l.order[1:]
	}
	started := l.now()
	l.open[id] = started
	l.order = append(l.order, id)
	l.mu.Unlock()
	if dropped != "" {
		l.sampler.drop(loadLease(dropped))
	}
	l.sampler.want(loadLease(id), started.Add(loadWindowMax))
	go l.logMemoryAtStart(id, started)
}

// logMemoryAtStart logs the video memory at the load's first reading, at once: a load that takes
// the PC down writes no report. It waits a few seconds for the counters.
func (l *loadReports) logMemoryAtStart(id string, started time.Time) {
	for end := time.Now().Add(loadMemoryWait); time.Now().Before(end); time.Sleep(l.sampler.every) {
		samples, _ := l.sampler.window(started, started, started.Add(loadWindowMax))
		for _, x := range samples {
			if x.GPUMemMB != nil {
				log.Printf("load %s: video memory at start %.0f MB used, %.0f MB free", id, *x.GPUMemMB, max(0, x.gpuTotalMB-*x.GPUMemMB))
				return
			}
		}
	}
	log.Printf("load %s: video memory at start unknown", id)
}

// end closes a load and releases its lease; ok false for an unknown id.
func (l *loadReports) end(id string) (started time.Time, ok bool) {
	l.mu.Lock()
	started, ok = l.open[id]
	delete(l.open, id)
	for i, o := range l.order {
		if o == id {
			l.order = append(l.order[:i], l.order[i+1:]...)
			break
		}
	}
	l.mu.Unlock()
	if ok {
		l.sampler.drop(loadLease(id))
	}
	return started, ok
}

// clientLoad: the fields of the page's report the server reads (the rest is kept as sent).
type clientLoad struct {
	ID               string             `json:"id"`
	Outcome          string             `json:"outcome"`
	Error            string             `json:"error"`
	ContextLost      bool               `json:"contextLost"`
	MatchID          string             `json:"matchId"`
	MapName          string             `json:"mapName"`
	MeshPath         string             `json:"meshPath"`
	TotalMs          float64            `json:"totalMs"`
	Phases           map[string]float64 `json:"phases"`
	SessionLoad      int                `json:"sessionLoad"`
	MapSeenInSession bool               `json:"mapSeenInSession"`
	MapReused        bool               `json:"mapReused"`
	VariantBuilt     bool               `json:"variantBuilt"`
	System           pageSystem         `json:"system"`
	View             json.RawMessage    `json:"view"`
	Renderer         struct {
		GPU string `json:"gpu"`
	} `json:"renderer"`
	Late struct {
		Loading   int     `json:"loading"`
		LoadingMs float64 `json:"loadingMs"`
		Shown     int     `json:"shown"`
		ShownMs   float64 `json:"shownMs"`
	} `json:"late"`
	LongTasks struct {
		Count   int     `json:"count"`
		TotalMs float64 `json:"totalMs"`
		MaxMs   float64 `json:"maxMs"`
	} `json:"longTasks"`
}

type loadSummary struct {
	CPUAvg           float64 `json:"cpuAvg"`
	CPUMax           float64 `json:"cpuMax"`
	SysCPUAvg        float64 `json:"sysCpuAvg"`
	ReadMB           float64 `json:"readMB"`
	WriteMB          float64 `json:"writeMB"`
	WorkingSetPeakMB float64 `json:"workingSetPeakMB"`
	GPUAvg           float64 `json:"gpuAvg,omitempty"`
	GPUMax           float64 `json:"gpuMax,omitempty"`
	GPUMemPeakMB     float64 `json:"gpuMemPeakMB,omitempty"`
	// GPUMemFreeStartMB: the free video memory at the load's first reading. GPUMemAddedMB: how far
	// the use rose above that reading at most (whatever else the PC did included).
	// GPUMemAppPeakMB: the most this app held itself.
	GPUMemFreeStartMB float64 `json:"gpuMemFreeStartMB,omitempty"`
	GPUMemAddedMB     float64 `json:"gpuMemAddedMB,omitempty"`
	GPUMemAppPeakMB   float64 `json:"gpuMemAppPeakMB,omitempty"`
	Requests          int     `json:"requests"`
	RequestMB         float64 `json:"requestMB"`
	SlowestRequest    string  `json:"slowestRequest,omitempty"`
	SlowestRequestMs  float64 `json:"slowestRequestMs,omitempty"`
}

func summarize(samples []loadSample, requests []loadRequest) loadSummary {
	var s loadSummary
	gpuN := 0
	memStart := -1.0
	for _, x := range samples {
		s.CPUAvg += x.CPU
		s.SysCPUAvg += x.SysCPU
		s.CPUMax = max(s.CPUMax, x.CPU)
		s.ReadMB += x.ReadMB
		s.WriteMB += x.WriteMB
		s.WorkingSetPeakMB = max(s.WorkingSetPeakMB, x.WorkingSetMB)
		if x.GPU != nil {
			gpuN++
			s.GPUAvg += *x.GPU
			s.GPUMax = max(s.GPUMax, *x.GPU)
		}
		if x.GPUMemMB != nil {
			if memStart < 0 {
				memStart = *x.GPUMemMB
				if x.gpuTotalMB > 0 {
					s.GPUMemFreeStartMB = x.gpuTotalMB - memStart
				}
			}
			s.GPUMemPeakMB = max(s.GPUMemPeakMB, *x.GPUMemMB)
			s.GPUMemAddedMB = s.GPUMemPeakMB - memStart
		}
		if x.GPUMemAppMB != nil {
			s.GPUMemAppPeakMB = max(s.GPUMemAppPeakMB, *x.GPUMemAppMB)
		}
	}
	if n := float64(len(samples)); n > 0 {
		s.CPUAvg /= n
		s.SysCPUAvg /= n
	}
	if gpuN > 0 {
		s.GPUAvg /= float64(gpuN)
	}
	s.Requests = len(requests)
	for _, r := range requests {
		s.RequestMB += float64(r.Bytes) / (1 << 20)
		if r.Ms > s.SlowestRequestMs {
			s.SlowestRequestMs, s.SlowestRequest = r.Ms, r.Path
		}
	}
	return s
}

// loadIndexLine is a report's line in index.jsonl: what `theater.mjs loads` prints.
type loadIndexLine struct {
	ID          string             `json:"id"`
	File        string             `json:"file"`
	Started     time.Time          `json:"started"`
	Build       string             `json:"build"`
	Label       string             `json:"label"`
	Key         string             `json:"key"`
	Outcome     string             `json:"outcome"`
	Error       string             `json:"error,omitempty"`       // why a failed load failed (the page's text)
	ContextLost bool               `json:"contextLost,omitempty"` // the WebGL context was lost at the report
	MatchID     string             `json:"matchId,omitempty"`
	TotalS      float64            `json:"totalS"`
	Phases      map[string]float64 `json:"phases,omitempty"`
	LateLoading float64            `json:"lateLoadingMs"`
	LateShown   float64            `json:"lateShownMs"`
	LongTaskMs  float64            `json:"longTaskMs"`
	LongTaskMax float64            `json:"longTaskMaxMs"`
	Summary     loadSummary        `json:"summary"`
	// Redone: how many pieces of work the app redid since the previous report (the report's
	// workRedone); nil in lines older than the list, so a reader tells "none" from "not recorded".
	Redone *int `json:"redone,omitempty"`
	// View: the settings it ran on (resolution, fov, app defaults, the canvas's pixels), as the
	// page sent them; absent in lines older than the stamp.
	View json.RawMessage `json:"view,omitempty"`
}

type loadReport struct {
	loadIndexLine
	Samples    []loadSample   `json:"samples"`
	Requests   []loadRequest  `json:"requests"`
	SetupSteps []setupLogLine `json:"setupSteps,omitempty"`
	// WorkRedone: everything rebuilt, re-decoded or fetched again since the previous report, each
	// with its reason (serve_redone.go). A repeat open on an unchanged build lists nothing.
	WorkRedone []redoLine `json:"workRedone"`
	// System: the machine it ran on (system_info.go); absent in reports older than it.
	System *systemBlock    `json:"system,omitempty"`
	Client json.RawMessage `json:"client"`
}

// mapKey: what two loads of the same map share (its name, else the mesh path without query).
func mapKey(c clientLoad) string {
	if c.MapName != "" {
		return c.MapName
	}
	if i := strings.IndexByte(c.MeshPath, '?'); i >= 0 {
		return c.MeshPath[:i]
	}
	return c.MeshPath
}

// readIndex returns the index's lines, oldest first (none when it is missing).
func (l *loadReports) readIndex() []loadIndexLine {
	return readJSONL[loadIndexLine](filepath.Join(l.dir, "index.jsonl"))
}

// rebuiltSince: the setup steps that rebuilt something (result "done") and ended after `since`.
func (l *loadReports) rebuiltSince(since time.Time) []setupLogLine {
	f, err := os.Open(l.setup)
	if err != nil {
		return nil
	}
	defer f.Close()
	var out []setupLogLine
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		var s setupLogLine
		if json.Unmarshal(sc.Bytes(), &s) != nil || s.Result != "done" || s.Step == "total" || s.Step == "warmup" {
			continue
		}
		if s.End.After(since) {
			out = append(out, s)
		}
	}
	return out
}

// labelOf names a load: the map, whether this build opened it before, what was rebuilt since the
// previous report, the session's first load or the map from the session's cache, the outcome.
func labelOf(c clientLoad, key, build string, previous []loadIndexLine, rebuilt []setupLogLine) string {
	parts := []string{key}
	if key == "" {
		parts = []string{c.MatchID}
	}
	seen := false
	for _, p := range previous {
		if p.Key == key && p.Build == build {
			seen = true
			break
		}
	}
	if !seen {
		parts = append(parts, "first open on this build")
	}
	if len(rebuilt) > 0 {
		names := make([]string, 0, len(rebuilt))
		for _, s := range rebuilt {
			names = append(names, s.Step)
		}
		parts = append(parts, "after rebuild: "+strings.Join(names, ", "))
	}
	switch {
	case c.SessionLoad == 1:
		parts = append(parts, "first load of the session")
	case c.MapReused:
		parts = append(parts, "map in the session's cache")
	case c.MapSeenInSession:
		parts = append(parts, "map loaded again")
	}
	if c.VariantBuilt {
		parts = append(parts, "variant built during the load")
	}
	if c.Outcome != "" && c.Outcome != "ready" {
		parts = append(parts, c.Outcome)
	}
	return strings.Join(parts, " · ")
}

// finish closes the load `raw` reports and writes its report; the index line it added.
func (l *loadReports) finish(raw []byte) (loadIndexLine, error) {
	var c clientLoad
	if err := json.Unmarshal(raw, &c); err != nil {
		return loadIndexLine{}, fmt.Errorf("bad load report: %w", err)
	}
	if !loadIDPattern.MatchString(c.ID) {
		return loadIndexLine{}, fmt.Errorf("bad load report id %q", c.ID)
	}
	if c.MapName == "" && c.MatchID != "" && l.mapNameOf != nil {
		c.MapName = l.mapNameOf(c.MatchID)
	}
	started := l.now().Add(-time.Duration(c.TotalMs * float64(time.Millisecond)))
	var samples []loadSample
	var requests []loadRequest
	if s, ok := l.end(c.ID); ok {
		started = s
		samples, requests = l.sampler.window(started, started, l.now())
	}
	previous := l.readIndex()
	since := started.Add(-30 * time.Minute)
	if n := len(previous); n > 0 && previous[n-1].Started.After(since) {
		since = previous[n-1].Started
	}
	rebuilt := l.rebuiltSince(since)
	key := mapKey(c)
	line := loadIndexLine{
		ID:          c.ID,
		File:        started.Format("20060102-150405") + "-" + c.ID + ".json",
		Started:     started,
		Build:       l.build,
		Label:       labelOf(c, key, l.build, previous, rebuilt),
		Key:         key,
		Outcome:     c.Outcome,
		Error:       c.Error,
		ContextLost: c.ContextLost,
		MatchID:     c.MatchID,
		TotalS:      c.TotalMs / 1000,
		Phases:      c.Phases,
		LateLoading: c.Late.LoadingMs,
		LateShown:   c.Late.ShownMs,
		LongTaskMs:  c.LongTasks.TotalMs,
		LongTaskMax: c.LongTasks.MaxMs,
		Summary:     summarize(samples, requests),
		View:        c.View,
	}
	page := c.System
	if page.Renderer == "" {
		page.Renderer = c.Renderer.GPU // a page older than the system stamp still names its GPU
	}
	// Work redone since the previous report was written in this process (the record is the
	// process's own), so the session's first report lists the startup's rebuilds too.
	l.mu.Lock()
	redoFrom := l.redoFrom
	l.redoFrom = l.now()
	l.mu.Unlock()
	redone := append(l.redo.since(started, redoFrom), repeatedFetches(requests)...)
	nRedone := len(redone)
	line.Redone = &nRedone
	report := loadReport{loadIndexLine: line, Samples: samples, Requests: requests, SetupSteps: rebuilt, WorkRedone: redone, System: newSystemBlock(l.system(), page).withBuild(), Client: raw}
	if err := os.MkdirAll(l.dir, 0o755); err != nil {
		return line, err
	}
	body, err := json.MarshalIndent(report, "", " ")
	if err != nil {
		return line, err
	}
	if err := os.WriteFile(filepath.Join(l.dir, line.File), body, 0o644); err != nil {
		return line, err
	}
	if s := line.Summary; s.GPUMemPeakMB > 0 {
		log.Printf("load %s (%s): video memory peak %.0f MB, %.0f MB above its start, this app %.0f MB", line.ID, line.Label, s.GPUMemPeakMB, s.GPUMemAddedMB, s.GPUMemAppPeakMB)
	}
	appendJSONL(filepath.Join(l.dir, "index.jsonl"), line, previous, loadReportsKept)
	pruneReports(l.dir, loadReportsKept)
	return line, nil
}

func (h serverHandlers) handleLoadReportStart(w http.ResponseWriter, r *http.Request) {
	var body struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil || !loadIDPattern.MatchString(body.ID) {
		http.Error(w, "bad load id", http.StatusBadRequest)
		return
	}
	if h.loads != nil && h.diag.enabled() {
		h.loads.begin(body.ID)
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h serverHandlers) handleLoadReport(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, loadReportMaxBody))
	if err != nil {
		http.Error(w, "bad load report", http.StatusBadRequest)
		return
	}
	if h.loads == nil || !h.diag.enabled() {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	line, err := h.loads.finish(raw)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	writeJSON(w, 200, line)
}

func (h serverHandlers) handleLoadReports(w http.ResponseWriter, r *http.Request) {
	if h.loads == nil {
		writeJSON(w, 200, []loadIndexLine{})
		return
	}
	lines := h.loads.readIndex()
	limit := 20
	if n, err := strconv.Atoi(r.URL.Query().Get("limit")); err == nil && n > 0 {
		limit = n
	}
	if len(lines) > limit {
		lines = lines[len(lines)-limit:]
	}
	if lines == nil {
		lines = []loadIndexLine{}
	}
	writeJSON(w, 200, lines)
}

func (h serverHandlers) handleLoadReportByID(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if h.loads == nil || !loadIDPattern.MatchString(id) {
		http.NotFound(w, r)
		return
	}
	for _, line := range h.loads.readIndex() {
		if line.ID == id {
			http.ServeFile(w, r, filepath.Join(h.loads.dir, line.File))
			return
		}
	}
	http.NotFound(w, r)
}

// statusRecorder notes a response's status and size for the load reports' request list.
type statusRecorder struct {
	http.ResponseWriter
	status int
	bytes  int64
}

func (s *statusRecorder) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) Write(p []byte) (int, error) {
	if s.status == 0 {
		s.status = http.StatusOK
	}
	n, err := s.ResponseWriter.Write(p)
	s.bytes += int64(n)
	return n, err
}

// Flush passes through, for streamed answers.
func (s *statusRecorder) Flush() {
	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (s *statusRecorder) Unwrap() http.ResponseWriter { return s.ResponseWriter }
