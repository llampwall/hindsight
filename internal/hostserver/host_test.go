// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package hostserver

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
)

func openTestHost(t *testing.T, allow func(*http.Request) bool) *Host {
	t.Helper()
	return openWith(t, Options{DataDir: t.TempDir(), AllowOrigin: allow})
}

func openWith(t *testing.T, o Options) *Host {
	t.Helper()
	x, err := Open(o)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	t.Cleanup(func() { x.Close(time.Second) })
	return x
}

func TestHostOpensOnePerProcess(t *testing.T) {
	x := openTestHost(t, nil)
	if _, err := Open(Options{DataDir: t.TempDir()}); !errors.Is(err, ErrOpen) {
		t.Fatalf("second Open: got %v, want ErrOpen", err)
	}
	x.Close(time.Second)
	y, err := Open(Options{DataDir: t.TempDir()})
	if err != nil {
		t.Fatalf("Open after Close: %v", err)
	}
	y.Close(time.Second)
}

func TestHostStatusWithoutGame(t *testing.T) {
	x := openTestHost(t, nil)
	if s := x.Status("00000000-0000-0000-0000-000000000000", meshjobs.QualityStandard); s.State != StateAbsent {
		t.Fatalf("unregistered match: state %q, want %q", s.State, StateAbsent)
	}
}

// muxNotFound is the body http.ServeMux gives a path no route matches.
const muxNotFound = "404 page not found\n"

// The host answers the routes the scene reads and nothing of the app's own screens.
func TestHostServesOnlyTheScenesRoutes(t *testing.T) {
	h := openTestHost(t, nil).Handler()
	for _, tc := range []struct {
		method, path string
		want         int
	}{
		{http.MethodGet, "/api/auth/state", http.StatusNotFound},
		{http.MethodGet, "/api/matches", http.StatusNotFound},
		{http.MethodPost, "/api/films/import", http.StatusNotFound},
		{http.MethodGet, "/api/update/self", http.StatusNotFound},
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(tc.method, tc.path, nil))
		if w.Code != tc.want || w.Body.String() != muxNotFound {
			t.Errorf("%s %s: %d %q, want the mux's own 404", tc.method, tc.path, w.Code, w.Body.String())
		}
	}
	// A route the scene reads reaches its handler: its answer for an unknown match is the
	// handler's, not the mux's.
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, "/api/matches/00000000-0000-0000-0000-000000000000/mesh/state", nil))
	if w.Body.String() == muxNotFound {
		t.Errorf("mesh/state is not bound")
	}
}

// The host decides the origin rule of state-changing requests; a GET is never checked.
func TestHostOriginRuleIsTheHosts(t *testing.T) {
	var asked int
	h := openTestHost(t, func(r *http.Request) bool { asked++; return r.Header.Get("Origin") == "https://app.example" }).Handler()
	post := func(origin string) int {
		r := httptest.NewRequest(http.MethodPost, "/api/matches/00000000-0000-0000-0000-000000000000/mesh/cancel", nil)
		r.Header.Set("Origin", origin)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	if got := post("https://other.example"); got != http.StatusForbidden {
		t.Errorf("foreign origin: %d, want 403", got)
	}
	if got := post("https://app.example"); got == http.StatusForbidden {
		t.Errorf("the host's own origin was refused by the app's loopback rule")
	}
	r := httptest.NewRequest(http.MethodGet, "/api/matches/00000000-0000-0000-0000-000000000000/mesh/state", nil)
	r.Header.Set("Origin", "https://other.example")
	h.ServeHTTP(httptest.NewRecorder(), r)
	if asked != 2 {
		t.Errorf("the origin rule was asked %d times, want 2 (the two POSTs)", asked)
	}
}

const testMatchID = "00000000-0000-4000-8000-000000000001"

// recordingTransport is a host's own HTTP transport: it answers every request with a 404 and
// remembers it.
type recordingTransport struct {
	mu   sync.Mutex
	reqs []*http.Request
}

func (t *recordingTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	t.mu.Lock()
	t.reqs = append(t.reqs, r)
	t.mu.Unlock()
	return &http.Response{StatusCode: http.StatusNotFound, Body: http.NoBody, Header: http.Header{}, Request: r}, nil
}

type ctxKey struct{}

// Without an HTTP client and credentials from the host, a read of the Halo API fails before any
// request: the package never opens a transport of its own.
func TestRegisterWithoutNetworkFailsAtOnce(t *testing.T) {
	x := openTestHost(t, nil)
	err := x.Register(context.Background(), Match{ID: testMatchID, Chunk0: []byte("film")})
	if !errors.Is(err, ErrNoNetwork) {
		t.Fatalf("Register without network: %v, want ErrNoNetwork", err)
	}
	// One of the two alone is still no network.
	x.Close(time.Second)
	y := openWith(t, Options{DataDir: t.TempDir(), HTTPClient: &http.Client{Transport: &recordingTransport{}}})
	if err := y.Register(context.Background(), Match{ID: testMatchID, Chunk0: []byte("film")}); !errors.Is(err, ErrNoNetwork) {
		t.Fatalf("Register with a client and no credentials: %v, want ErrNoNetwork", err)
	}
}

// Every request of a registration goes through the transport the host lent, carries the tokens
// the host's Credentials gave for that call, and Credentials sees the call's own context.
func TestRegisterReadsThroughTheHostsTransport(t *testing.T) {
	tr := &recordingTransport{}
	var seen any
	x := openWith(t, Options{
		DataDir:    t.TempDir(),
		HTTPClient: &http.Client{Transport: tr},
		Credentials: func(ctx context.Context) (Credentials, error) {
			seen = ctx.Value(ctxKey{})
			return Credentials{Spartan: "spartan-token", Clearance: "clearance-id"}, nil
		},
	})
	ctx := context.WithValue(context.Background(), ctxKey{}, "player-a")
	if err := x.Register(ctx, Match{ID: testMatchID, Chunk0: []byte("film")}); err == nil {
		t.Fatal("Register against a transport that answers 404 succeeded")
	}
	if seen != "player-a" {
		t.Errorf("Credentials saw context value %v, want the Register call's", seen)
	}
	tr.mu.Lock()
	defer tr.mu.Unlock()
	if len(tr.reqs) == 0 {
		t.Fatal("the registration made no request through the host's transport")
	}
	r := tr.reqs[0]
	if !strings.Contains(r.URL.Host, "halowaypoint") || !strings.Contains(r.URL.Path, testMatchID) {
		t.Errorf("first request %s, want the match's stats document", r.URL)
	}
	if r.Header.Get("x-343-authorization-spartan") != "spartan-token" || r.Header.Get("343-clearance") != "clearance-id" {
		t.Errorf("request tokens %q / %q, want the host's", r.Header.Get("x-343-authorization-spartan"), r.Header.Get("343-clearance"))
	}
}

// A match refused for its map reads failed with the typed cause until it is registered again or
// removed; any other refusal says nothing of the match and is not remembered.
func TestMapUnknownRefusalIsRemembered(t *testing.T) {
	x := openTestHost(t, nil)
	x.noteRefusal(testMatchID, fmt.Errorf("register: map identity: %w", ErrMapUnknown))
	st := x.Status(testMatchID, meshjobs.QualityHigh)
	if st.State != StateFailed || !errors.Is(st.Err, ErrMapUnknown) || st.Error == "" {
		t.Fatalf("Status after the refusal = %+v, want failed with ErrMapUnknown", st)
	}
	if _, err := x.RemoveMatch(testMatchID); err != nil {
		t.Fatal(err)
	}
	if st := x.Status(testMatchID, meshjobs.QualityHigh); st.State != StateAbsent || st.Err != nil {
		t.Fatalf("Status after RemoveMatch = %+v, want absent", st)
	}
	x.noteRefusal(testMatchID, errors.New("film unreadable"))
	if st := x.Status(testMatchID, meshjobs.QualityHigh); st.State != StateAbsent {
		t.Fatalf("a refusal that is not about the map was remembered: %+v", st)
	}
}
