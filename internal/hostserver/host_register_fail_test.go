// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package hostserver

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
)

// cutBlob is rosterHalo with the map files' blob server down: the stats are stored, then the
// registration is interrupted.
type cutBlob struct{}

func (cutBlob) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Host == "blob.example" {
		return nil, errors.New("connection cut")
	}
	return rosterHalo{}.RoundTrip(r)
}

func matchFolder(x *Host, id string) string { return filepath.Join(x.h.root.MatchesDir(), id) }

func unknownMapFilm(t *testing.T) []byte {
	t.Helper()
	film := minifilmChunk0(t)
	film[minifilmMapIDByte] ^= 0x01
	return film
}

// A Register that fails for a map the film does not name leaves nothing of that match on the
// disk when it was not registered before.
func TestRegisterRefusedMapLeavesNothing(t *testing.T) {
	x := registerHost(t)
	if err := x.Register(context.Background(), Match{ID: registerMatchID, Chunk0: unknownMapFilm(t)}); !errors.Is(err, ErrMapUnknown) {
		t.Fatalf("an unrecognised map: %v, want ErrMapUnknown", err)
	}
	if _, err := os.Stat(matchFolder(x, registerMatchID)); !os.IsNotExist(err) {
		t.Errorf("the refused match's folder is still there: %v", err)
	}
	if st := x.Status(registerMatchID, meshjobs.QualityStandard); st.Err == nil {
		t.Errorf("the refusal is no longer remembered: %+v", st)
	}
}

// The same for a fetch interrupted after the stats were stored.
func TestRegisterInterruptedFetchLeavesNothing(t *testing.T) {
	x := openWith(t, Options{
		DataDir:     t.TempDir(),
		HTTPClient:  &http.Client{Transport: cutBlob{}},
		Credentials: func(context.Context) (Credentials, error) { return Credentials{Spartan: "tok", Clearance: "clr"}, nil },
	})
	if err := x.Register(context.Background(), Match{ID: registerMatchID, Chunk0: minifilmChunk0(t)}); err == nil {
		t.Fatal("Register with the map files cut succeeded")
	}
	if _, err := os.Stat(matchFolder(x, registerMatchID)); !os.IsNotExist(err) {
		t.Errorf("the interrupted match's folder is still there: %v", err)
	}
}

// A match that was registered before keeps its files when a later Register of it fails.
func TestRegisterFailureKeepsARegisteredMatch(t *testing.T) {
	x := registerHost(t)
	if err := x.Register(context.Background(), Match{ID: registerMatchID, Chunk0: minifilmChunk0(t)}); err != nil {
		t.Fatal(err)
	}
	if err := x.Register(context.Background(), Match{ID: registerMatchID, Chunk0: unknownMapFilm(t)}); !errors.Is(err, ErrMapUnknown) {
		t.Fatalf("second Register: %v, want ErrMapUnknown", err)
	}
	if _, err := x.h.root.MatchMeta(registerMatchID); err != nil {
		t.Errorf("the registered match lost its summary: %v", err)
	}
	if _, err := os.Stat(filepath.Join(matchFolder(x, registerMatchID), "map.mvar")); err != nil {
		t.Errorf("the registered match lost its map variant: %v", err)
	}
}
