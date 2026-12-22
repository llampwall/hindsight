// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A watch keeps the sampler running; a freeze posted later gets the samples and requests around
// it, a label and its own file, and the list and by-id routes find it.
func TestFreezesWatchRecordAndList(t *testing.T) {
	on := true
	sampler := testSampler()
	f := newFreezeReports(t.TempDir(), sampler)
	f.build = "test-build"
	f.mapNameOf = func(id string) string { return map[string]string{"m1": "Live Fire"}[id] }
	h := serverHandlers{freezes: f, sampler: sampler, diag: &diagnostics{setting: &on}}
	mux := h.buildMux()
	do := func(method, path, body string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
		return rec
	}
	if rec := do("POST", "/api/freezes/watch", `{"id":"w1"}`); rec.Code != 204 || !sampler.active() {
		t.Fatalf("watch: %d, running %v", rec.Code, sampler.active())
	}
	start := time.Now()
	sampler.record("GET", "/api/matches/m1/variant.glb", 200, 5<<20, 0)
	time.Sleep(40 * time.Millisecond)
	body := fmt.Sprintf(`{"watch":"w1","freezes":[{"id":"w1-1","epochMs":%d,"ms":3200,"matchId":"m1","filmMs":134000,"view":{"resolution":"1080p"},"causes":["2 late links","HUD paint"]}]}`, start.UnixMilli())
	rec := do("POST", "/api/freezes", body)
	if rec.Code != 200 {
		t.Fatalf("post: %d %s", rec.Code, rec.Body)
	}
	var lines []freezeIndexLine
	if err := json.Unmarshal(rec.Body.Bytes(), &lines); err != nil || len(lines) != 1 {
		t.Fatalf("lines: %s", rec.Body)
	}
	line := lines[0]
	if line.Label != "Live Fire · 3.2 s at 2:14 · 2 late links · HUD paint" {
		t.Fatalf("label %q", line.Label)
	}
	if line.Summary.CPUMax < 24 || line.Summary.CPUMax > 26 || line.Summary.GPUMax != 40 || line.Summary.Requests != 1 {
		t.Fatalf("summary %+v", line.Summary)
	}
	raw, err := os.ReadFile(filepath.Join(f.dir, line.File))
	if err != nil || !strings.Contains(string(raw), "/api/matches/m1/variant.glb") {
		t.Fatalf("file: %v %s", err, raw)
	}
	if rec := do("GET", "/api/freezes?limit=5", ""); !strings.Contains(rec.Body.String(), `"w1-1"`) || !strings.Contains(rec.Body.String(), `"view":{"resolution":"1080p"}`) {
		t.Fatalf("list: %s", rec.Body)
	}
	if rec := do("GET", "/api/freezes/w1-1", ""); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"samples"`) {
		t.Fatalf("by id: %d", rec.Code)
	}
	if rec := do("POST", "/api/freezes/watch", `{"id":"w1","end":true}`); rec.Code != 204 || sampler.active() {
		t.Fatalf("end: %d, running %v", rec.Code, sampler.active())
	}
}

// Off, a watch takes no lease and a freeze is dropped.
func TestFreezesDoNothingWithDiagnosticsOff(t *testing.T) {
	sampler := testSampler()
	f := newFreezeReports(t.TempDir(), sampler)
	h := serverHandlers{freezes: f, sampler: sampler, diag: &diagnostics{}}
	mux := h.buildMux()
	for _, c := range []struct{ path, body string }{
		{"/api/freezes/watch", `{"id":"w1"}`},
		{"/api/freezes", `{"freezes":[{"id":"w1-1","epochMs":1,"ms":500}]}`},
	} {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest("POST", c.path, strings.NewReader(c.body)))
		if rec.Code != 204 {
			t.Fatalf("%s: %d", c.path, rec.Code)
		}
	}
	if sampler.active() {
		t.Fatal("sampling with diagnostics off")
	}
	if _, err := os.Stat(f.dir); !os.IsNotExist(err) {
		t.Fatal("wrote freezes with diagnostics off")
	}
}
