// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// stubRestart replaces the app's restart with a counter for the test.
func stubRestart(t *testing.T) *atomic.Int32 {
	t.Helper()
	var n atomic.Int32
	orig, origDelay := restartApp, moveRestartDelay
	restartApp = func() error { n.Add(1); return nil }
	moveRestartDelay = 10 * time.Millisecond
	t.Cleanup(func() { restartApp, moveRestartDelay = orig, origDelay })
	return &n
}

func storeRequest(t *testing.T, h http.Handler, method, path string, body any) (int, map[string]any) {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		_ = json.NewEncoder(&buf).Encode(body)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(method, path, &buf))
	out := map[string]any{}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out
}

// TestRestartArgs — the new copy gets this launch's arguments less --match, plus --restart.
func TestRestartArgs(t *testing.T) {
	for _, c := range []struct{ in, want []string }{
		{nil, []string{"--open", "--restart"}},
		{[]string{"serve", "--open", "--data", `D:\d`}, []string{"serve", "--open", "--data", `D:\d`, "--restart"}},
		{[]string{"--match", "abc", "--open"}, []string{"--open", "--restart"}},
		{[]string{"--match=abc", "--restart", "--ui", "window"}, []string{"--ui", "window", "--restart"}},
	} {
		if got := restartArgs(c.in); !reflect.DeepEqual(got, c.want) {
			t.Errorf("restartArgs(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

// TestMatchStoreStateAndUse — the panel's state comes from the index; using an empty folder
// saves it and restarts; a folder with other files, the current folder and one inside it are
// refused.
func TestMatchStoreStateAndUse(t *testing.T) {
	restarts := stubRestart(t)
	root := newFakeStore(t)
	h := newTestHandlers(root, nil)
	code, st := storeRequest(t, h, "GET", "/api/match-store", nil)
	if code != 200 || st["dir"] != root.MatchesDir() || st["matches"] != float64(1) || st["fixed"] != false || st["available"] != true {
		t.Fatalf("state %d %v", code, st)
	}
	if b, _ := st["bytes"].(float64); b <= 0 {
		t.Fatalf("bytes %v", st["bytes"])
	}
	other := t.TempDir()
	if err := os.WriteFile(filepath.Join(other, "notes.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	inside := filepath.Join(root.MatchesDir(), "sub")
	_ = os.MkdirAll(inside, 0o755)
	for _, refused := range []string{other, root.MatchesDir(), inside} {
		if code, out := storeRequest(t, h, "POST", "/api/match-store/use", map[string]string{"path": refused}); code != 400 {
			t.Fatalf("use %s: %d %v", refused, code, out)
		}
	}
	empty := t.TempDir()
	if code, out := storeRequest(t, h, "POST", "/api/match-store/use", map[string]string{"path": empty}); code != 200 || out["restarting"] != true {
		t.Fatalf("use: %d %v", code, out)
	}
	if s, _ := store.ReadSettings(root.Dir()); s.MatchesDir != empty {
		t.Fatalf("saved %q", s.MatchesDir)
	}
	if restarts.Load() != 1 {
		t.Fatalf("restarts %d", restarts.Load())
	}
}

// TestMatchStoreFixed — with the flag or the variable set, the panel says so and nothing changes.
func TestMatchStoreFixed(t *testing.T) {
	stubRestart(t)
	root := newFakeStore(t)
	h := newTestHandlers(root, nil)
	h.matchStore.loc = store.MatchesLocation{Dir: root.MatchesDir(), Source: store.SourceEnv}
	if _, st := storeRequest(t, h, "GET", "/api/match-store", nil); st["fixed"] != true || st["fixedBy"] != store.MatchesDirEnv {
		t.Fatalf("state %v", st)
	}
	if code, _ := storeRequest(t, h, "POST", "/api/match-store/use", map[string]string{"path": t.TempDir()}); code != 409 {
		t.Fatalf("use on a fixed store: %d", code)
	}
	if _, err := os.Stat(filepath.Join(root.Dir(), store.SettingsFileName)); !os.IsNotExist(err) {
		t.Fatal("a fixed store saved a setting")
	}
}

// TestMatchStorePickAnswersKind — the picker's folder comes back classified.
func TestMatchStorePickAnswersKind(t *testing.T) {
	root := newFakeStore(t)
	h := newTestHandlers(root, nil)
	existing := t.TempDir()
	_ = os.MkdirAll(filepath.Join(existing, "abcdef01"), 0o755)
	orig := pickFolder
	t.Cleanup(func() { pickFolder = orig })
	pickFolder = func(string, string) (string, bool, error) { return existing, true, nil }
	if _, out := storeRequest(t, h, "POST", "/api/match-store/pick", nil); out["kind"] != folderStore || out["matches"] != float64(1) {
		t.Fatalf("pick %v", out)
	}
	pickFolder = func(string, string) (string, bool, error) { return "", false, nil }
	if _, out := storeRequest(t, h, "POST", "/api/match-store/pick", nil); out["cancelled"] != true {
		t.Fatalf("cancelled pick %v", out)
	}
}

// TestMatchStoreMoveRoute — a move into an empty folder moves the match, saves the folder,
// refuses fetches while it runs and after, and restarts the app.
func TestMatchStoreMoveRoute(t *testing.T) {
	restarts := stubRestart(t)
	root := newFakeStore(t)
	h := newTestHandlers(root, nil)
	to := t.TempDir()
	if code, out := storeRequest(t, h, "POST", "/api/match-store/move", map[string]string{"path": to}); code != 202 {
		t.Fatalf("move: %d %v", code, out)
	}
	var st map[string]any
	for i := 0; i < 200; i++ {
		_, st = storeRequest(t, h, "GET", "/api/match-store", nil)
		if m, _ := st["move"].(map[string]any); m["state"] != "running" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	m, _ := st["move"].(map[string]any)
	if m["state"] != "done" {
		t.Fatalf("move state %v", st["move"])
	}
	if ids, _ := store.MatchFolders(to); !reflect.DeepEqual(ids, []string{"abc"}) {
		t.Fatalf("new folder holds %v", ids)
	}
	if code, out := storeRequest(t, h, "POST", "/api/matches/def/fetch", nil); code != 409 || !strings.Contains(out["error"].(string), "moved") {
		t.Fatalf("fetch during the move: %d %v", code, out)
	}
	if s, _ := store.ReadSettings(root.Dir()); s.MatchesDir != to {
		t.Fatalf("saved %q", s.MatchesDir)
	}
	for i := 0; i < 100 && restarts.Load() == 0; i++ {
		time.Sleep(10 * time.Millisecond)
	}
	if restarts.Load() != 1 {
		t.Fatalf("restarts %d", restarts.Load())
	}
}

// TestMatchStoreKeepsOriginalsUntilRemoved — a move keeps the original in the old store's
// holding folder; after the restart (a fresh panel state on the new store) the panel reports it
// as held; remove-originals is refused while a move runs, then deletes it and clears the record.
func TestMatchStoreKeepsOriginalsUntilRemoved(t *testing.T) {
	stubRestart(t)
	root := newFakeStore(t)
	h := newTestHandlers(root, nil)
	from, to := root.MatchesDir(), t.TempDir()
	if code, out := storeRequest(t, h, "POST", "/api/match-store/move", map[string]string{"path": to}); code != 202 {
		t.Fatalf("move: %d %v", code, out)
	}
	var st map[string]any
	for i := 0; i < 200; i++ {
		_, st = storeRequest(t, h, "GET", "/api/match-store", nil)
		if m, _ := st["move"].(map[string]any); m["state"] != "running" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	m, _ := st["move"].(map[string]any)
	prog, _ := m["progress"].(map[string]any)
	if m["state"] != "done" || prog["heldMatches"] != float64(1) {
		t.Fatalf("move %v", m)
	}
	held := filepath.Join(from, store.HeldDirName, "abc")
	if _, err := os.Stat(filepath.Join(held, "match.json")); err != nil {
		t.Fatalf("the original was not kept: %v", err)
	}

	// The restart: fresh handlers (a fresh panel state, same data folder) on the new store.
	moved, err := store.Open(root.Dir(), to)
	if err != nil {
		t.Fatal(err)
	}
	h2 := newTestHandlers(moved, nil)
	h2.matchStore.loc = store.MatchesLocation{Dir: to, Source: store.SourceSetting}
	_, st = storeRequest(t, h2, "GET", "/api/match-store", nil)
	oh, _ := st["originalsHeld"].(map[string]any)
	if oh["dir"] != from || oh["matches"] != float64(1) {
		t.Fatalf("originalsHeld after the restart %v", st["originalsHeld"])
	}
	if b, _ := oh["bytes"].(float64); b <= 0 {
		t.Fatalf("held bytes %v", oh["bytes"])
	}
	// A second move while those originals are held elsewhere would replace their record: refused.
	if code, out := storeRequest(t, h2, "POST", "/api/match-store/move", map[string]string{"path": t.TempDir()}); code != 409 || !strings.Contains(fmt.Sprint(out["error"]), from) {
		t.Fatalf("a second move with originals held: %d %v", code, out)
	}

	h2.matchStore.move.State = "running"
	if code, _ := storeRequest(t, h2, "POST", "/api/match-store/remove-originals", nil); code != 409 {
		t.Fatalf("remove during a move: %d", code)
	}
	h2.matchStore.move.State = "idle"
	code, out := storeRequest(t, h2, "POST", "/api/match-store/remove-originals", nil)
	if code != 200 || out["removed"] != float64(1) {
		t.Fatalf("remove: %d %v", code, out)
	}
	if _, err := os.Stat(filepath.Join(from, store.HeldDirName)); !os.IsNotExist(err) {
		t.Fatalf("the holding folder is still there: %v", err)
	}
	if ids, _ := store.MatchFolders(to); !reflect.DeepEqual(ids, []string{"abc"}) {
		t.Fatalf("the new store lost the match: %v", ids)
	}
	if _, st = storeRequest(t, h2, "GET", "/api/match-store", nil); st["originalsHeld"] != nil {
		t.Fatalf("originalsHeld after the removal %v", st["originalsHeld"])
	}
	if _, ok := store.ReadHeldRecord(root.Dir()); ok {
		t.Fatal("the record outlived the removal")
	}
	if code, _ := storeRequest(t, h2, "POST", "/api/match-store/remove-originals", nil); code != 409 {
		t.Fatalf("a second removal: %d", code)
	}
}

// TestMatchStoreUnavailable — a store opened on a missing saved folder reports it unavailable,
// refuses fetches and becomes available on Retry once the folder is back.
func TestMatchStoreUnavailable(t *testing.T) {
	gone := filepath.Join(t.TempDir(), "drive", "matches")
	root, err := store.OpenUnavailable(t.TempDir(), gone)
	if err != nil {
		t.Fatal(err)
	}
	h := newTestHandlers(root, nil)
	h.matchStore.loc = store.MatchesLocation{Dir: gone, Source: store.SourceSetting, Unavailable: true}
	if _, st := storeRequest(t, h, "GET", "/api/match-store", nil); st["available"] != false || st["dir"] != gone {
		t.Fatalf("state %v", st)
	}
	if code, _ := storeRequest(t, h, "POST", "/api/matches/abc/fetch", nil); code != 409 {
		t.Fatalf("fetch into a missing store: %d", code)
	}
	if code, _ := storeRequest(t, h, "POST", "/api/match-store/move", map[string]string{"path": t.TempDir()}); code != 409 {
		t.Fatalf("move from a missing store: %d", code)
	}
	if _, out := storeRequest(t, h, "POST", "/api/match-store/retry", nil); out["available"] != false {
		t.Fatalf("retry %v", out)
	}
	if err := os.MkdirAll(gone, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, out := storeRequest(t, h, "POST", "/api/match-store/retry", nil); out["available"] != true {
		t.Fatalf("retry after the folder is back %v", out)
	}
}

// TestMatchStoreMoveResumesAfterRestart — a move stopped by a power loss, a crash or the app
// closing leaves its marker in the target folder; after the restart (a fresh panel state) the
// panel still sees the folder as the stopped move's target and finishes the move into it. A
// marker naming another store does not open the folder to a move, and a folder holding only a
// marker and a partial copy counts as empty.
func TestMatchStoreMoveResumesAfterRestart(t *testing.T) {
	stubRestart(t)
	root := newFakeStore(t)
	h := newTestHandlers(root, nil)
	to := t.TempDir()
	// The stopped move had carried "def" over and started on "abc" (its partial copy).
	marker, _ := json.Marshal(moveMarker{From: root.MatchesDir()})
	for name, data := range map[string][]byte{
		moveMarkerName:                       marker,
		filepath.Join("def", "match.json"):   []byte(`{"matchId":"def"}`),
		filepath.Join(".moving-abc", "part"): []byte("partial"),
	} {
		if err := os.MkdirAll(filepath.Dir(filepath.Join(to, name)), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(to, name), data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	p, err := h.matchStore.inspect(to)
	if err != nil || p.Kind != folderStore || !p.Resume {
		t.Fatalf("inspect after the restart = %+v, %v; want a store to resume into", p, err)
	}
	if code, out := storeRequest(t, h, "POST", "/api/match-store/move", map[string]string{"path": to}); code != 202 {
		t.Fatalf("resume: %d %v", code, out)
	}
	var st map[string]any
	for i := 0; i < 200; i++ {
		_, st = storeRequest(t, h, "GET", "/api/match-store", nil)
		if m, _ := st["move"].(map[string]any); m["state"] != "running" {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if m, _ := st["move"].(map[string]any); m["state"] != "done" {
		t.Fatalf("move state %v", st["move"])
	}
	if ids, _ := store.MatchFolders(to); !reflect.DeepEqual(ids, []string{"abc", "def"}) {
		t.Fatalf("new folder holds %v", ids)
	}
	if _, err := os.Stat(filepath.Join(to, moveMarkerName)); !os.IsNotExist(err) {
		t.Fatalf("the marker outlived a finished move: %v", err)
	}
	if _, err := os.Stat(filepath.Join(root.MatchesDir(), store.HeldDirName, "abc")); err != nil {
		t.Fatalf("the resumed move did not keep the original aside: %v", err)
	}

	other := t.TempDir()
	alien, _ := json.Marshal(moveMarker{From: filepath.Join(t.TempDir(), "some other store")})
	if err := os.WriteFile(filepath.Join(other, moveMarkerName), alien, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(other, "def"), 0o755); err != nil {
		t.Fatal(err)
	}
	if p, _ := newMatchStoreState(root.Dir(), store.MatchesLocation{Dir: root.MatchesDir()}).inspect(other); p.Resume {
		t.Fatalf("a marker naming another store opened the folder to a move: %+v", p)
	}

	onlyMarker := t.TempDir()
	if err := os.WriteFile(filepath.Join(onlyMarker, moveMarkerName), marker, 0o644); err != nil {
		t.Fatal(err)
	}
	if kind, _, err := classifyFolder(onlyMarker); err != nil || kind != folderEmpty {
		t.Fatalf("a folder with only a move marker = %q, %v; want empty", kind, err)
	}
}