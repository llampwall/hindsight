// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package build

import (
	"context"
	"errors"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"

	"github.com/llampwall/infinite-theater-3d/internal/refdata"
)

// miniFilmDir is the published decoder's minifilm (three real chunks of one film), read from the
// module the build already fetched: the application keeps no copy of the decoder's test data.
func miniFilmDir(t *testing.T) string {
	t.Helper()
	out, err := exec.Command("go", "list", "-m", "-f", "{{.Dir}}", "github.com/JGtm/halo-infinite-film-decoder").Output()
	if err != nil {
		t.Fatalf("locate the film decoder module: %v", err)
	}
	dir := strings.TrimSpace(string(out))
	if dir == "" {
		t.Fatal("the film decoder module has no directory")
	}
	return filepath.Join(dir, "replay", "testdata", "minifilm_fb1a1a72")
}

// minifilmMapIDByte is a byte inside the map asset id of the minifilm's first chunk (the id is
// not byte aligned, so it cannot be searched for): flipping a bit of it gives an id no table
// holds. unknownMapChunk0 checks the effect, so a changed minifilm fails there, not silently.
const minifilmMapIDByte = 845424

// unknownMapChunk0 is the minifilm's first chunk with its map asset id changed to one no table
// holds: the film still reads, but its map is not recognised.
func unknownMapChunk0(t *testing.T) []byte {
	t.Helper()
	chunk0, err := decfilm.ReadFilmChunk(miniFilmDir(t), 0)
	if err != nil {
		t.Fatal(err)
	}
	before, err := decfilm.ReadMatchInfo(chunk0)
	if err != nil || before.CarteAssetID == nil {
		t.Fatalf("read the minifilm's match info: %v", err)
	}
	was := *before.CarteAssetID
	chunk0[minifilmMapIDByte] ^= 0x01
	after, err := decfilm.ReadMatchInfo(chunk0)
	if err != nil || after.CarteAssetID == nil || *after.CarteAssetID == was {
		t.Fatalf("flipping byte %d no longer changes the minifilm's map asset id (%v): find a byte of the id again", minifilmMapIDByte, err)
	}
	return chunk0
}

// TestIdentityOfChunk0MatchesTheDecodeReport: for one film, the identity read from chunk_00's
// bytes alone is the identity the full decode reports (map name, asset id, module, game build).
func TestIdentityOfChunk0MatchesTheDecodeReport(t *testing.T) {
	// The minifilm is cut short: the decode refuses it once the identity is read, and the report it
	// returns with that refusal carries the identity.
	_, report, err := Build(context.Background(), Input{ChunkDir: miniFilmDir(t)})
	if err == nil || !strings.Contains(err.Error(), "decode") {
		t.Fatalf("the cut-short minifilm should be refused by the decode, got %v", err)
	}
	want := report.Identity()
	if want.MapModule == "" || want.Build == "" || want.MapAssetID == "" || want.MapName == "" {
		t.Fatalf("the decode's identity is incomplete: %+v", want)
	}
	chunk0, err := decfilm.ReadFilmChunk(miniFilmDir(t), 0) // the decompressed bytes, as a caller's archive hands them
	if err != nil {
		t.Fatal(err)
	}
	got, err := IdentityOfChunk0(Input{}, chunk0)
	if err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("identity from bytes = %+v, decode report = %+v", got, want)
	}
}

// TestIdentityOfChunk0Refusals: bytes that are no film, or no bytes, are errors; the first keeps
// the decode's advice and is not an unknown map.
func TestIdentityOfChunk0Refusals(t *testing.T) {
	_, err := IdentityOfChunk0(Input{}, []byte("not a film"))
	if err == nil || !strings.Contains(err.Error(), "pass --map") || errors.Is(err, refdata.ErrMapUnknown) {
		t.Fatalf("unreadable chunk_00: %v", err)
	}
	if _, err := IdentityOfChunk0(Input{}, nil); err == nil {
		t.Fatal("no bytes: want an error")
	}
}

// TestIdentityOfChunk0UnknownMap: a film whose map no table holds is the decode's refusal, typed
// ErrMapUnknown; the host's name, the match's own link and a Forge canvas each resolve it the way
// they resolve a decode.
func TestIdentityOfChunk0UnknownMap(t *testing.T) {
	chunk0 := unknownMapChunk0(t)
	if _, err := IdentityOfChunk0(Input{}, chunk0); !errors.Is(err, refdata.ErrMapUnknown) {
		t.Fatalf("an unknown map: %v, want ErrMapUnknown", err)
	}
	id, err := IdentityOfChunk0(Input{MapName: "Aquarius"}, chunk0)
	if err != nil || id.MapName != "Aquarius" || id.MapModule == "" {
		t.Fatalf("a named map: %+v, %v", id, err)
	}
	forge := &ForgeMap{Canvas: "fo09_academy", Name: "Community Octagon"}
	id, err = IdentityOfChunk0(Input{ForgeMap: forge}, chunk0)
	if err != nil || id.MapModule != "fo09_academy" || id.MapName != "Community Octagon" || id.MapAssetID == "" {
		t.Fatalf("a Forge map: %+v, %v", id, err)
	}
	if _, err := IdentityOfChunk0(Input{ForgeMap: &ForgeMap{Canvas: "not_a_canvas"}}, chunk0); !errors.Is(err, refdata.ErrMapUnknown) {
		t.Fatalf("an unknown canvas: %v, want ErrMapUnknown", err)
	}
}
