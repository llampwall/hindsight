// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// testSampler: a sampler every 5 ms whose each sample is 1 s of machine time, 0.25 s of it the
// app's, 2 MiB read; the GPU at 40 %, 2 GiB.
func testSampler() *diagSampler {
	var n atomic.Uint64
	d := newDiagSampler()
	d.every = 5 * time.Millisecond
	d.sample = func() (procTotals, error) {
		k := n.Add(1)
		return procTotals{cpuTicks: k * 2_500_000, sysTotal: k * 10_000_000, sysBusy: k * 5_000_000, readBytes: k * 2 << 20, workingSet: 300 << 20, processes: 5}, nil
	}
	d.startGPU = func(context.Context) gpuReader {
		var k atomic.Uint64
		return func() (gpuReading, bool) {
			used := float64(min(1024*k.Add(1), 2048)) // 1 GiB, then 2
			return gpuReading{util: 40, memMiB: used, appMiB: used / 2, totalMiB: 16384}, true
		}
	}
	return d
}

func testLoadReports(t *testing.T) *loadReports {
	t.Helper()
	l := newLoadReports(t.TempDir(), testSampler())
	l.build = "test-build"
	l.redo = &redoLog{now: time.Now}
	return l
}

// eventually waits up to a second for cond.
func eventually(t *testing.T, what string, cond func() bool) {
	t.Helper()
	for i := 0; i < 200; i++ {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal(what)
}

func TestLoadReportsWindowSamplesRequestsAndWritesTheReport(t *testing.T) {
	l := testLoadReports(t)
	l.begin("load1")
	l.sampler.record("GET", "/api/matches/m/mesh.glb", 200, 3<<20, 1500*time.Millisecond)
	l.sampler.record("GET", "/api/load-reports", 200, 10, 0) // the diagnostics' own routes are never listed
	time.Sleep(40 * time.Millisecond)
	line, err := l.finish([]byte(`{"id":"load1","outcome":"ready","matchId":"m","mapName":"Live Fire","view":{"resolution":"1080p","fov":104,"appDefaults":true,"width":1920,"height":1080},"totalMs":61000,"sessionLoad":1,"late":{"loading":24,"loadingMs":141},"longTasks":{"count":3,"totalMs":900,"maxMs":500}}`))
	if err != nil {
		t.Fatal(err)
	}
	if line.Label != "Live Fire · first open on this build · first load of the session" {
		t.Fatalf("label %q", line.Label)
	}
	s := line.Summary
	if s.CPUAvg < 24 || s.CPUAvg > 26 || s.SysCPUAvg < 49 || s.SysCPUAvg > 51 || s.GPUMax != 40 || s.GPUMemPeakMB != 2048 || s.WorkingSetPeakMB != 300 {
		t.Fatalf("summary %+v", s)
	}
	if s.GPUMemFreeStartMB != 15360 || s.GPUMemAddedMB != 1024 || s.GPUMemAppPeakMB != 1024 {
		t.Fatalf("video memory %+v", s)
	}
	if s.Requests != 1 || s.SlowestRequest != "/api/matches/m/mesh.glb" || s.SlowestRequestMs != 1500 || s.RequestMB != 3 {
		t.Fatalf("requests %+v", s)
	}
	if line.LateLoading != 141 || line.LongTaskMax != 500 || line.TotalS != 61 {
		t.Fatalf("client figures %+v", line)
	}
	if index := l.readIndex(); len(index) != 1 || !strings.Contains(string(index[0].View), `"resolution":"1080p"`) {
		t.Fatalf("the index line lost the view settings: %+v", index)
	}
	raw, err := os.ReadFile(filepath.Join(l.dir, line.File))
	if err != nil {
		t.Fatal(err)
	}
	var report loadReport
	if err := json.Unmarshal(raw, &report); err != nil {
		t.Fatal(err)
	}
	var client clientLoad
	if len(report.Samples) == 0 || json.Unmarshal(report.Client, &client) != nil || client.MapName != "Live Fire" {
		t.Fatalf("report %s", raw)
	}
	// The load is closed and was the only lease: the sampler stops, and a request now is no one's.
	eventually(t, "sampler still running", func() bool { return !l.sampler.active() })
	l.sampler.record("GET", "/after", 200, 1, 0)
	if _, reqs := l.sampler.window(time.Time{}, time.Time{}, time.Now().Add(time.Hour)); len(reqs) != 1 {
		t.Fatalf("requests after the close: %+v", reqs)
	}
}

func TestDiagSamplerRunsWhileALeaseHoldsAndRestarts(t *testing.T) {
	d := testSampler()
	d.want("a", time.Now().Add(20*time.Millisecond))
	if !d.active() {
		t.Fatal("not running with a lease")
	}
	// The lease runs out on its own.
	eventually(t, "expired lease kept it running", func() bool { return !d.active() })
	n := 0
	d.mu.Lock()
	n = len(d.samples)
	d.mu.Unlock()
	if n == 0 {
		t.Fatal("no samples while running")
	}
	// A new lease starts it again, and two leases hold it until both are gone.
	d.want("a", time.Now().Add(time.Hour))
	d.want("b", time.Now().Add(time.Hour))
	d.drop("a")
	if !d.active() {
		t.Fatal("stopped with b's lease left")
	}
	d.drop("b")
	if d.active() {
		t.Fatal("running with no lease")
	}
}

func TestDiagnosticsSwitchEnvSettingAndDefault(t *testing.T) {
	dir := t.TempDir()
	t.Setenv(diagnosticsEnv, "")
	if d := newDiagnostics(dir); d.enabled() || d.state().Source != "default" {
		t.Fatalf("default: %+v", d.state())
	}
	t.Setenv(diagnosticsEnv, "1")
	d := newDiagnostics(dir)
	if !d.enabled() || d.state().Source != "env" {
		t.Fatalf("env: %+v", d.state())
	}
	off := false
	if err := d.set(&off); err != nil {
		t.Fatal(err)
	}
	// The setting outlives the app and beats the variable.
	if d := newDiagnostics(dir); d.enabled() || d.state().Source != "setting" {
		t.Fatalf("setting: %+v", d.state())
	}
	if err := d.set(nil); err != nil {
		t.Fatal(err)
	}
	if d := newDiagnostics(dir); !d.enabled() || d.state().Source != "env" {
		t.Fatalf("forgotten: %+v", d.state())
	}
	var nilSwitch *diagnostics
	if nilSwitch.enabled() {
		t.Fatal("a nil switch is on")
	}
}

// Off, the routes answer as before and record nothing: no lease, no file.
func TestLoadReportRoutesDoNothingWithDiagnosticsOff(t *testing.T) {
	l := testLoadReports(t)
	h := serverHandlers{loads: l, sampler: l.sampler, diag: &diagnostics{}}
	mux := h.buildMux()
	for _, c := range []struct{ path, body string }{
		{"/api/load-reports/start", `{"id":"r1"}`},
		{"/api/load-reports", `{"id":"r1","outcome":"ready","totalMs":5}`},
	} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("POST", c.path, strings.NewReader(c.body)))
		if rec.Code != 204 {
			t.Fatalf("%s: %d", c.path, rec.Code)
		}
	}
	if l.sampler.active() {
		t.Fatal("sampling with diagnostics off")
	}
	if _, err := os.Stat(l.dir); !os.IsNotExist(err) {
		t.Fatalf("wrote %s with diagnostics off", l.dir)
	}
}

func TestLoadReportsLabelARepeatOpenAndARebuild(t *testing.T) {
	l := testLoadReports(t)
	if _, err := l.finish([]byte(`{"id":"a","outcome":"ready","mapName":"Recharge","totalMs":1000,"sessionLoad":1}`)); err != nil {
		t.Fatal(err)
	}
	steps := `{"step":"weapons","start":"` + time.Now().Format(time.RFC3339Nano) + `","end":"` + time.Now().Add(time.Second).Format(time.RFC3339Nano) + `","result":"done"}` + "\n" +
		`{"step":"hud","start":"` + time.Now().Format(time.RFC3339Nano) + `","end":"` + time.Now().Add(time.Second).Format(time.RFC3339Nano) + `","result":"skipped-ready"}` + "\n"
	if err := os.WriteFile(l.setup, []byte(steps), 0o644); err != nil {
		t.Fatal(err)
	}
	line, err := l.finish([]byte(`{"id":"b","outcome":"stalled:variant-prepare","mapName":"Recharge","totalMs":1000,"sessionLoad":2,"mapSeenInSession":true,"mapReused":true}`))
	if err != nil {
		t.Fatal(err)
	}
	if line.Label != "Recharge · after rebuild: weapons · map in the session's cache · stalled:variant-prepare" {
		t.Fatalf("label %q", line.Label)
	}
	line, err = l.finish([]byte(`{"id":"c","outcome":"ready","mapName":"Recharge","totalMs":1000,"sessionLoad":3,"mapSeenInSession":true}`))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasSuffix(line.Label, "map loaded again") {
		t.Fatalf("label %q, want the map loaded again", line.Label)
	}
}

func TestLoadReportRoutes(t *testing.T) {
	l := testLoadReports(t)
	on := true
	h := serverHandlers{loads: l, sampler: l.sampler, diag: &diagnostics{setting: &on}}
	// The server's own mux: its patterns must register beside every other route without a conflict.
	mux := h.buildMux()
	do := func(method, path, body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
		return rec
	}
	if rec := do("POST", "/api/load-reports/start", `{"id":"../x"}`); rec.Code != 400 {
		t.Fatalf("bad id: %d", rec.Code)
	}
	if rec := do("POST", "/api/load-reports/start", `{"id":"r1"}`); rec.Code != 204 {
		t.Fatalf("start: %d", rec.Code)
	}
	if rec := do("POST", "/api/load-reports", `{"id":"r1","outcome":"ready","mapName":"Aquarius","totalMs":5}`); rec.Code != 200 {
		t.Fatalf("finish: %d %s", rec.Code, rec.Body)
	}
	rec := do("GET", "/api/load-reports?limit=5", "")
	var lines []loadIndexLine
	if err := json.Unmarshal(rec.Body.Bytes(), &lines); err != nil || len(lines) != 1 || lines[0].ID != "r1" {
		t.Fatalf("list: %s", rec.Body)
	}
	if rec := do("GET", "/api/load-reports/r1", ""); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"samples"`) {
		t.Fatalf("by id: %d", rec.Code)
	}
}

// TestLoadReportListsWorkRedone: a report lists the work redone since the previous report (a
// queued rebuild, a large answer fetched twice) and counts it on its index line, and carries the
// build identity in its system block; a report with nothing redone says 0, not "unknown".
func TestLoadReportListsWorkRedone(t *testing.T) {
	l := testLoadReports(t)
	l.begin("load1")
	l.redo.note("variant layer built", "variant:m", "absent")
	l.sampler.record("GET", "/api/weapons", 200, 19713503, 20*time.Millisecond)
	l.sampler.record("GET", "/api/weapons", 200, 19713503, 20*time.Millisecond)
	time.Sleep(20 * time.Millisecond)
	line, err := l.finish([]byte(`{"id":"load1","outcome":"ready","matchId":"m","mapName":"Recharge","totalMs":30000,"sessionLoad":2}`))
	if err != nil {
		t.Fatal(err)
	}
	if line.Redone == nil || *line.Redone != 2 {
		t.Fatalf("index line redone = %v, want 2", line.Redone)
	}
	raw, err := os.ReadFile(filepath.Join(l.dir, line.File))
	if err != nil {
		t.Fatal(err)
	}
	var report loadReport
	if err := json.Unmarshal(raw, &report); err != nil {
		t.Fatal(err)
	}
	if len(report.WorkRedone) != 2 || report.WorkRedone[0].What != "variant layer built" || report.WorkRedone[1].Key != "/api/weapons" {
		t.Fatalf("workRedone %+v", report.WorkRedone)
	}
	if report.System == nil || report.System.Build == nil || report.System.Build.Version == "" {
		t.Fatalf("system block has no build identity: %s", raw)
	}
	// The next report starts after this one: nothing redone since.
	l.begin("load2")
	time.Sleep(10 * time.Millisecond)
	line2, err := l.finish([]byte(`{"id":"load2","outcome":"ready","matchId":"m","mapName":"Recharge","totalMs":20000,"sessionLoad":3}`))
	if err != nil {
		t.Fatal(err)
	}
	if line2.Redone == nil || *line2.Redone != 0 {
		t.Fatalf("second report redone = %v, want 0", line2.Redone)
	}
}
