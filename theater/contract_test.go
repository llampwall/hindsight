// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package theater_test

// contract_test.go - what a host process may rely on: a complete use of the package compiles and
// behaves as documented, and the exported surface only grows.

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"

	"github.com/llampwall/infinite-theater-3d/theater"
)

// The match the contract registers: a real film's first chunk (the decoder's minifilm) and stats
// that name a map variant and one player.
const contractMatchID = "fb1a1a72-0000-4000-8000-000000000001"

// fakeHalo is a host's HTTP transport: it answers the Halo services' URLs with canned documents
// and records what was asked.
type fakeHalo struct {
	mu    sync.Mutex
	calls []string
	// tokens are the Spartan tokens the requests to the Halo services carried, in order.
	tokens []string
}

func (f *fakeHalo) RoundTrip(r *http.Request) (*http.Response, error) {
	f.mu.Lock()
	f.calls = append(f.calls, r.URL.Host+r.URL.Path)
	if strings.HasSuffix(r.URL.Host, "halowaypoint.com") {
		f.tokens = append(f.tokens, r.Header.Get("x-343-authorization-spartan"))
	}
	f.mu.Unlock()
	body, status := "", http.StatusNotFound
	switch p := r.URL.Path; {
	case strings.HasSuffix(p, "/stats"):
		body, status = `{"MatchInfo":{"MapVariant":{"AssetId":"map","VersionId":"ver"},"UgcGameVariant":{"PublicName":"Slayer"}},"Players":[{"PlayerId":"xuid(123)","LastTeamId":1}]}`, 200
	case strings.Contains(p, "/Maps/map/versions/ver"):
		body, status = `{"AssetId":"map","VersionId":"ver","Files":{"Prefix":"https://blob.example/map","FileRelativePaths":["map.mvar"]}}`, 200
	case r.URL.Host == "blob.example":
		body, status = "map-data", 200
	case strings.Contains(p, "/customization"):
		body, status = `{"ArmorCores":{"ArmorCores":[]},"SpartanBody":{"BodyType":"Medium"}}`, 200
	}
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}, Request: r}, nil
}

func (f *fakeHalo) asked() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return strings.Join(f.calls, "|")
}

// miniChunk0 is the first chunk of the decoder's minifilm, decompressed, read from the decoder
// module the build already fetched.
func miniChunk0(t *testing.T) []byte {
	t.Helper()
	out, err := exec.Command("go", "list", "-m", "-f", "{{.Dir}}", "github.com/JGtm/halo-infinite-film-decoder").Output()
	if err != nil {
		t.Fatalf("locate the film decoder module: %v", err)
	}
	chunk0, err := decfilm.ReadFilmChunk(filepath.Join(strings.TrimSpace(string(out)), "replay", "testdata", "minifilm_fb1a1a72"), 0)
	if err != nil {
		t.Fatal(err)
	}
	return chunk0
}

// minifilmMapIdByte is a byte inside the map asset id of the decoder's minifilm first chunk (the
// id is not byte aligned, so it cannot be searched for): flipping a bit of it gives an id no table
// holds. unknownMapChunk0 checks the effect, so a changed minifilm fails there, not silently.
const minifilmMapIdByte = 845424

// unknownMapChunk0 is the minifilm's first chunk with its map asset id changed to one no table
// holds: the film still reads, but its map is not recognised.
func unknownMapChunk0(t *testing.T) []byte {
	t.Helper()
	chunk0 := miniChunk0(t)
	before, err := decfilm.ReadMatchInfo(chunk0)
	if err != nil || before.CarteAssetID == nil {
		t.Fatalf("read the minifilm's match info: %v", err)
	}
	was := *before.CarteAssetID
	chunk0[minifilmMapIdByte] ^= 0x01
	after, err := decfilm.ReadMatchInfo(chunk0)
	if err != nil || after.CarteAssetID == nil || *after.CarteAssetID == was {
		t.Fatalf("flipping byte %d no longer changes the minifilm's map asset id (%v): find a byte of the id again", minifilmMapIdByte, err)
	}
	return chunk0
}

// open opens a host over a temporary folder with no game, reading the fake Halo with a token the
// call's context names, and closes it with the test.
func open(t *testing.T, allow func(*http.Request) bool) (*theater.Host, *fakeHalo) {
	t.Helper()
	halo := &fakeHalo{}
	h, err := theater.Open(theater.Config{
		DataDir:     t.TempDir(),
		HTTPClient:  &http.Client{Transport: halo},
		Credentials: func(context.Context) (theater.Credentials, error) { return theater.Credentials{Spartan: "tok", Clearance: "clr"}, nil },
		AllowOrigin: allow,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { h.Close(time.Second) })
	return h, halo
}

func request(h http.Handler, method, path, origin string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// TestContractCompleteUse: Open, Register, Prepare, Status, Cancel, PrepareLibraries and Close,
// with a fake transport and no game. Registering stores the match through the host's transport
// and nothing else; without a game the builds read unavailable, never a panic.
func TestContractCompleteUse(t *testing.T) {
	h, halo := open(t, nil)
	chunk0 := miniChunk0(t)

	if st := h.Status(contractMatchID, theater.QualityStandard); st.State != theater.StateAbsent {
		t.Fatalf("status before registering = %+v, want absent", st)
	}
	if err := h.Register(context.Background(), theater.Match{ID: contractMatchID, MapName: "Aquarius", ModeName: "Slayer", Chunk0: chunk0}); err != nil {
		t.Fatal(err)
	}
	asked := halo.asked()
	for _, want := range []string{"/matches/" + contractMatchID + "/stats", "/Maps/map/versions/ver", "blob.example", "/players/xuid(123)/customization"} {
		if !strings.Contains(asked, want) {
			t.Errorf("the registration never asked for %q; asked: %s", want, asked)
		}
	}
	if len(halo.tokens) == 0 {
		t.Fatal("no request reached the Halo services")
	}
	for _, tok := range halo.tokens {
		if tok != "tok" {
			t.Fatalf("a request carried the token %q, want the host's", tok)
		}
	}
	for _, q := range []theater.Quality{theater.QualityStandard, theater.QualityHigh} {
		if st := h.Prepare(contractMatchID, q); st.State != theater.StateUnavailable {
			t.Errorf("Prepare(%s) without a game = %+v, want unavailable", q, st)
		}
		if st := h.Status(contractMatchID, q); st.State != theater.StateUnavailable {
			t.Errorf("Status(%s) without a game = %+v, want unavailable", q, st)
		}
		if st := h.Cancel(contractMatchID, q); st.State != theater.StateUnavailable {
			t.Errorf("Cancel(%s) without a game = %+v, want unavailable", q, st)
		}
	}
	for name, st := range map[string]theater.Status{
		"Prepare": h.Prepare(contractMatchID, "ultra"), "Status": h.Status(contractMatchID, "ultra"), "Cancel": h.Cancel(contractMatchID, "ultra"),
	} {
		if st.State != theater.StateFailed {
			t.Errorf("%s with an unknown quality = %+v, want failed", name, st)
		}
	}
	h.PrepareLibraries() // no game: a no-op, not a panic
	if st := h.LibrariesStatus(); st.State != theater.StateUnavailable {
		t.Errorf("LibrariesStatus without a game = %+v, want unavailable", st)
	}

	if err := h.Register(context.Background(), theater.Match{ID: "not a match id", Chunk0: chunk0}); err == nil {
		t.Error("an invalid match id was registered")
	}
	if err := h.Register(context.Background(), theater.Match{ID: contractMatchID}); err == nil {
		t.Error("a match without its first chunk was registered")
	}
}

// TestContractNoNetworkNoRegister: a host that lends no HTTP client cannot register a match, and
// the package makes no request of its own.
func TestContractNoNetworkNoRegister(t *testing.T) {
	h, err := theater.Open(theater.Config{DataDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	defer h.Close(time.Second)
	if err := h.Register(context.Background(), theater.Match{ID: contractMatchID, Chunk0: miniChunk0(t)}); err == nil {
		t.Fatal("Register without an HTTP client succeeded")
	}
}

// TestContractOneHostPerProcess: a second Open while a host is open is ErrAlreadyOpen, and a
// closed host's place can be taken.
func TestContractOneHostPerProcess(t *testing.T) {
	h, _ := open(t, nil)
	if _, err := theater.Open(theater.Config{DataDir: t.TempDir()}); !errors.Is(err, theater.ErrAlreadyOpen) {
		t.Fatalf("a second Open = %v, want ErrAlreadyOpen", err)
	}
	h.Close(time.Second)
	h2, err := theater.Open(theater.Config{DataDir: t.TempDir()})
	if err != nil {
		t.Fatalf("Open after Close: %v", err)
	}
	h.Close(time.Second) // closing a host again must not free the place the second one holds
	if _, err := theater.Open(theater.Config{DataDir: t.TempDir()}); !errors.Is(err, theater.ErrAlreadyOpen) {
		t.Fatalf("a stale Close freed the place of the open host: %v", err)
	}
	h2.Close(time.Second)
	if _, err := theater.Open(theater.Config{}); err == nil {
		t.Fatal("Open without a data folder succeeded")
	}
}

// TestContractMapUnknown: a match whose map is not recognised is refused with ErrMapUnknown (not
// only a message), leaves nothing registered, and reads StateFailed with Status.Err set, until it
// is registered again with a film that names a known map.
func TestContractMapUnknown(t *testing.T) {
	dir := t.TempDir()
	h, _ := openAt(t, dir)
	err := h.Register(context.Background(), theater.Match{ID: contractMatchID, Chunk0: unknownMapChunk0(t)})
	if !errors.Is(err, theater.ErrMapUnknown) {
		t.Fatalf("Register of an unrecognised map = %v, want ErrMapUnknown", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "matches", contractMatchID)); !os.IsNotExist(err) {
		t.Errorf("the refused match's folder is still on the disk: %v", err)
	}
	for _, q := range []theater.Quality{theater.QualityStandard, theater.QualityHigh} {
		for name, st := range map[string]theater.Status{"Status": h.Status(contractMatchID, q), "Prepare": h.Prepare(contractMatchID, q)} {
			if st.State != theater.StateFailed || !errors.Is(st.Err, theater.ErrMapUnknown) || st.Error == "" {
				t.Errorf("%s(%s) after the refusal = %+v, want failed with ErrMapUnknown", name, q, st)
			}
		}
	}
	// Any other refusal is not a map refusal: an invalid match id, a film that does not read.
	if err := h.Register(context.Background(), theater.Match{ID: "not a match id", Chunk0: unknownMapChunk0(t)}); errors.Is(err, theater.ErrMapUnknown) {
		t.Errorf("an invalid match id reads as an unknown map: %v", err)
	}
	if err := h.Register(context.Background(), theater.Match{ID: contractMatchID, Chunk0: []byte("not a film")}); errors.Is(err, theater.ErrMapUnknown) {
		t.Errorf("a film that does not read is an unknown map: %v", err)
	}
	// A film that names a known map registers, and the refusal is forgotten.
	if err := h.Register(context.Background(), theater.Match{ID: contractMatchID, Chunk0: miniChunk0(t)}); err != nil {
		t.Fatal(err)
	}
	if st := h.Status(contractMatchID, theater.QualityStandard); st.Err != nil || st.State == theater.StateFailed {
		t.Errorf("Status after a good registration = %+v, want no refusal", st)
	}
	// Removing the match forgets a refusal too.
	if err := h.Register(context.Background(), theater.Match{ID: contractMatchID, Chunk0: unknownMapChunk0(t)}); !errors.Is(err, theater.ErrMapUnknown) {
		t.Fatalf("second refusal = %v", err)
	}
	if _, err := h.RemoveMatch(contractMatchID); err != nil {
		t.Fatal(err)
	}
	if st := h.Status(contractMatchID, theater.QualityStandard); st.State != theater.StateAbsent || st.Err != nil {
		t.Errorf("Status after RemoveMatch = %+v, want absent", st)
	}
}

// TestContractGameNotFound: a GameRoot that is not a folder reads failed with ErrGameNotFound, not
// absent, once PrepareLibraries ran.
func TestContractGameNotFound(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "no-game-here")
	h, err := theater.Open(theater.Config{DataDir: t.TempDir(), GameRoot: missing})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { h.Close(time.Second) })
	h.PrepareLibraries()
	st := h.LibrariesStatus()
	if st.State != theater.StateFailed || !errors.Is(st.Err, theater.ErrGameNotFound) || !strings.Contains(st.Error, missing) {
		t.Fatalf("LibrariesStatus = %+v, want failed with ErrGameNotFound naming the folder", st)
	}
}
