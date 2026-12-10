// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package hostserver

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"

	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

const registerMatchID = "fb1a1a72-0000-4000-8000-000000000001"

// rosterStats is a match payload with two humans and a bot (every id is a made-up value), on two
// teams, with a duration and no game mode name.
const rosterStats = `{"MatchInfo":{"Duration":"PT10M30.5S","MapVariant":{"AssetId":"map","VersionId":"ver"}},` +
	`"Players":[` +
	`{"PlayerId":"xuid(1111)","Gamertag":"Alpha","LastTeamId":0,"PlayerTeamStats":[{"TeamId":0,"Stats":{"CoreStats":{"Kills":5,"Deaths":2,"Assists":1}}}]},` +
	`{"PlayerId":"xuid(2222)","Gamertag":"Bravo","LastTeamId":1,"PlayerTeamStats":[{"TeamId":1,"Stats":{"CoreStats":{"Kills":3,"Deaths":4,"Assists":0}}}]},` +
	`{"PlayerId":"bid(7.0)","Gamertag":"Charlie [bot]","LastTeamId":1,"PlayerTeamStats":[{"TeamId":1,"Stats":{"CoreStats":{"Kills":1,"Deaths":6,"Assists":0}}}]}]}`

// rosterHalo answers the registration's reads with canned documents.
type rosterHalo struct{}

func (rosterHalo) RoundTrip(r *http.Request) (*http.Response, error) {
	body, status := "", http.StatusNotFound
	switch p := r.URL.Path; {
	case strings.HasSuffix(p, "/stats"):
		body, status = rosterStats, 200
	case strings.Contains(p, "/Maps/map/versions/ver"):
		body, status = `{"AssetId":"map","VersionId":"ver","Files":{"Prefix":"https://blob.example/map","FileRelativePaths":["map.mvar"]}}`, 200
	case r.URL.Host == "blob.example":
		body, status = "map-data", 200
	case strings.Contains(p, "/customization"):
		body, status = `{"ArmorCores":{"ArmorCores":[]},"SpartanBody":{"BodyType":"Medium"}}`, 200
	}
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}, Request: r}, nil
}

// minifilmChunk0 is the first chunk of the decoder's minifilm, read from the decoder module.
func minifilmChunk0(t *testing.T) []byte {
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

func registerHost(t *testing.T) *Host {
	t.Helper()
	return openWith(t, Options{
		DataDir:     t.TempDir(),
		HTTPClient:  &http.Client{Transport: rosterHalo{}},
		Credentials: func(context.Context) (Credentials, error) { return Credentials{Spartan: "tok", Clearance: "clr"}, nil },
	})
}

// A registered match's summary carries the players and the length the match stats give, so the
// armor route serves them (the bot with its reason), and the host's own game mode name lands in
// the stored stats when the service gave none.
func TestRegisterFillsTheSummary(t *testing.T) {
	x := registerHost(t)
	if err := x.Register(context.Background(), Match{ID: registerMatchID, ModeName: "Slayer", Chunk0: minifilmChunk0(t)}); err != nil {
		t.Fatal(err)
	}
	meta, err := x.h.root.MatchMeta(registerMatchID)
	if err != nil {
		t.Fatal(err)
	}
	want := []store.Player{
		{Name: "Alpha", XUID: "1111", TeamID: 0},
		{Name: "Bravo", XUID: "2222", TeamID: 1},
		// The stats ids come from matchFacts, which keeps what the "xuid(...)" wrapper does not
		// cover (a bot's bid) as it reads it.
		{Name: "Charlie [bot]", XUID: "bid(7.0", TeamID: 1, IsBot: true},
	}
	if !reflect.DeepEqual(meta.Players, want) {
		t.Fatalf("stored players = %+v, want %+v", meta.Players, want)
	}
	if meta.DurationMS != 630500 {
		t.Fatalf("stored duration = %d ms, want 630500", meta.DurationMS)
	}
	statsPath, _ := x.h.root.MatchStatsPath(registerMatchID)
	var stats struct {
		Mode string `json:"gameVariantName"`
	}
	raw := readFileOrFail(t, statsPath)
	if err := json.Unmarshal(raw, &stats); err != nil || stats.Mode != "Slayer" {
		t.Fatalf("stored game mode = %q (%v), want the host's Slayer", stats.Mode, err)
	}

	rec := httptest.NewRecorder()
	x.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/matches/"+registerMatchID+"/spartans", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("spartans: %d %s", rec.Code, rec.Body.String())
	}
	var got struct {
		Players []struct {
			XUID   string `json:"xuid"`
			Reason string `json:"reason"`
		} `json:"players"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Players) != 3 {
		t.Fatalf("the armor route lists %d players, want 3: %s", len(got.Players), rec.Body.String())
	}
}

func readFileOrFail(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// A summary that already has its players and length is returned as it is; one without gets them
// from the stored stats.
func TestCompleteSummaryKeepsWhatIsThere(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{"stats.json": `{"players":[{"name":"Alpha","xuid":"1111","teamId":0}]}`, "stats-full.json": rosterStats} {
		if err := root.WriteFile(variantPath(root, registerMatchID, name), []byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	filled := completeSummary(root, store.Match{MatchID: registerMatchID})
	if len(filled.Players) != 1 || filled.Players[0].Name != "Alpha" || filled.DurationMS != 630500 {
		t.Fatalf("completed summary = %+v", filled)
	}
	kept := completeSummary(root, store.Match{MatchID: registerMatchID, DurationMS: 5, Players: []store.Player{{Name: "Zed", XUID: "9"}}})
	if len(kept.Players) != 1 || kept.Players[0].Name != "Zed" || kept.DurationMS != 5 {
		t.Fatalf("a filled summary was changed: %+v", kept)
	}
}

// minifilmMapIDByte is a byte inside the map asset id of the minifilm's first chunk: flipping a
// bit of it gives an id no table holds.
const minifilmMapIDByte = 845424

// A film whose map no table holds is refused with ErrMapUnknown unless the host names the map;
// the summary of a registered match carries the film's own build key and map asset id.
func TestRegisterIdentityFromTheFirstChunk(t *testing.T) {
	x := registerHost(t)
	good := minifilmChunk0(t)
	if err := x.Register(context.Background(), Match{ID: registerMatchID, Chunk0: good}); err != nil {
		t.Fatal(err)
	}
	meta, err := x.h.root.MatchMeta(registerMatchID)
	if err != nil {
		t.Fatal(err)
	}
	want, err := build.IdentityOfChunk0(build.Input{}, good)
	if err != nil {
		t.Fatal(err)
	}
	if meta.Build == "" || meta.Build != want.Build || meta.MapAssetID != want.MapAssetID || meta.MapModule != want.MapModule || meta.MapName != want.MapName {
		t.Fatalf("summary = %+v, want the film's identity %+v", meta, want)
	}

	unknown := minifilmChunk0(t)
	unknown[minifilmMapIDByte] ^= 0x01
	other := "00000000-0000-4000-8000-0000000000f2"
	if err := x.Register(context.Background(), Match{ID: other, Chunk0: unknown}); !errors.Is(err, ErrMapUnknown) {
		t.Fatalf("an unrecognised map: %v, want ErrMapUnknown", err)
	}
	if err := x.Register(context.Background(), Match{ID: other, MapName: "Aquarius", Chunk0: unknown}); err != nil {
		t.Fatalf("the host named the map: %v", err)
	}
	if m, err := x.h.root.MatchMeta(other); err != nil || m.MapModule == "" || m.MapName != "Aquarius" {
		t.Fatalf("summary of the named map = %+v, %v", m, err)
	}
	if st := x.Status(other, meshjobs.QualityStandard); st.Err != nil {
		t.Fatalf("the refusal was not forgotten by the registration that followed: %+v", st)
	}
}
