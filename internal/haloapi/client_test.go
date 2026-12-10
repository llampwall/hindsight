// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package haloapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type mapFixtureTransport func(*http.Request) (*http.Response, error)

func (f mapFixtureTransport) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestPublishedMapFilesVersion(t *testing.T) {
	// INFERRED: the discovery asset document exposes VersionId beside AssetId.
	for _, version := range []string{"v1", ""} {
		client := &http.Client{Transport: mapFixtureTransport(func(r *http.Request) (*http.Response, error) {
			body := "variant"
			if strings.Contains(r.URL.Path, "/Maps/") {
				body = fmt.Sprintf(`{"AssetId":"map","VersionId":%q,"Files":{"Prefix":"https://fixture.test/blob","FileRelativePaths":["map.mvar"]}}`, version)
			}
			return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: r}, nil
		})}
		c := New(client, Endpoints{Discovery: "https://fixture.test"}, "", "")
		c.interval = 0
		files, err := c.MapFiles(context.Background(), "map", "")
		if err != nil || files.AssetID != "map" || files.Version != version || string(files.Mvar) != "variant" {
			t.Fatalf("version %q: %+v, %v", version, files, err)
		}
	}
}

func TestGameVariantFiles(t *testing.T) {
	// A manifest with two files downloads both.
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/hi/ugcGameVariants/g1/versions/v1":
			fmt.Fprintf(w, `{"AssetId":"g1","VersionId":"v1","Files":{"Prefix":%q,"FileRelativePaths":["settings.bin","meta.json","thumbnail.PNG"]}}`, "http://"+r.Host+"/blob")
		case "/blob/settings.bin":
			fmt.Fprint(w, "settings")
		case "/blob/meta.json":
			fmt.Fprint(w, "meta")
		default:
			t.Errorf("unexpected path %s (an image must not be downloaded)", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	c := New(s.Client(), Endpoints{Discovery: s.URL + "/hi"}, "", "")
	c.interval = 0
	ctx := context.Background()
	files, err := c.GameVariantFiles(ctx, "g1", "v1")
	if err != nil || files.AssetID != "g1" || files.Version != "v1" || len(files.Files) != 2 || string(files.Files["settings.bin"]) != "settings" || string(files.Files["meta.json"]) != "meta" {
		t.Fatalf("game variant files: %+v, %v", files, err)
	}
	// An image path is skipped (not downloaded) and reported in Skipped.
	if len(files.Skipped) != 1 || files.Skipped[0] != "thumbnail.PNG" {
		t.Fatalf("skipped: %+v", files.Skipped)
	}

	// A manifest with no files errors.
	s2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"AssetId":"g2","Files":{"Prefix":"","FileRelativePaths":[]}}`)
	}))
	defer s2.Close()
	c2 := New(s2.Client(), Endpoints{Discovery: s2.URL}, "", "")
	c2.interval = 0
	if _, err := c2.GameVariantFiles(ctx, "g2", ""); err == nil {
		t.Fatal("expected error for a manifest with no files")
	}

	// An asset id mismatch errors.
	s3 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, `{"AssetId":"other","Files":{"Prefix":"http://x/blob","FileRelativePaths":["a"]}}`)
	}))
	defer s3.Close()
	c3 := New(s3.Client(), Endpoints{Discovery: s3.URL}, "", "")
	c3.interval = 0
	if _, err := c3.GameVariantFiles(ctx, "g3", ""); err == nil {
		t.Fatal("expected error for an asset identity mismatch")
	}

	// More than 32 files errors.
	paths := make([]string, 33)
	for i := range paths {
		paths[i] = fmt.Sprintf("f%d", i)
	}
	pathsJSON, _ := json.Marshal(paths)
	var s4URL string
	s4 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, `{"AssetId":"g4","Files":{"Prefix":%q,"FileRelativePaths":%s}}`, s4URL+"/blob", pathsJSON)
	}))
	defer s4.Close()
	s4URL = s4.URL
	c4 := New(s4.Client(), Endpoints{Discovery: s4.URL}, "", "")
	c4.interval = 0
	_, err = c4.GameVariantFiles(ctx, "g4", "")
	if err == nil {
		t.Fatal("expected error for too many files")
	}
	// The limit error names the count it stopped at.
	if !strings.Contains(err.Error(), "32 files") {
		t.Fatalf("limit error does not name the count: %v", err)
	}
}

// TestEngineGameVariantFilesFrom — the engine game variant keep rule: only a root file (no
// "/") with a .bin or .txt extension. A manifest with 38 files (as a real ranked engine game
// variant has been seen listing: a root .bin and .txt, 18 per-language localization files at
// the root, and 18 files under a CustomGamesUIMarkup subfolder) keeps exactly the two root
// .bin/.txt files; the rest are skipped, so the 32-file limit (which applies only to kept
// files) is never hit.
func TestEngineGameVariantFilesFrom(t *testing.T) {
	paths := []string{"Competitive.bin", "Competitive_guid.txt"}
	for _, lang := range []string{"br", "chs", "cht", "de", "en", "es", "esmx", "fr", "it", "ja", "ko", "nl", "no", "pl", "ptbr", "ru", "sv", "tr"} {
		paths = append(paths, "Competitive."+lang)
		paths = append(paths, "CustomGamesUIMarkup/Slayer_CustomGamesUIMarkup_"+lang+".bin")
	}
	if len(paths) != 38 {
		t.Fatalf("fixture has %d paths, want 38", len(paths))
	}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/blob/Competitive.bin":
			fmt.Fprint(w, "settings")
		case "/blob/Competitive_guid.txt":
			fmt.Fprint(w, "guid")
		default:
			t.Errorf("unexpected download %s (only the two root .bin/.txt files must be downloaded)", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	c := New(s.Client(), Endpoints{}, "", "")
	c.interval = 0
	m := GameVariantManifest{AssetID: "e1", Prefix: s.URL + "/blob", Paths: paths}
	files, err := c.EngineGameVariantFilesFrom(context.Background(), m)
	if err != nil {
		t.Fatal(err)
	}
	if len(files.Files) != 2 || string(files.Files["Competitive.bin"]) != "settings" || string(files.Files["Competitive_guid.txt"]) != "guid" {
		t.Fatalf("kept files: %+v", files.Files)
	}
	if len(files.Skipped) != 36 {
		t.Fatalf("skipped = %d, want 36: %v", len(files.Skipped), files.Skipped)
	}
}

func TestEndpointsAndFilmGone(t *testing.T) {
	var base string
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-343-authorization-spartan") != "test-spartan" && r.URL.Path != "/blob/chunk" && r.URL.Path != "/blob/map.mvar" && r.URL.Path != "/blob/lightprobes.blob" && r.URL.Path != "/blob/cubemap.blob" {
			t.Errorf("missing auth for %s", r.URL.Path)
		}
		switch r.URL.Path {
		case "/hi/players/xuid(123)/matches":
			if r.URL.Query().Get("start") != "50" {
				t.Errorf("history page start %q", r.URL.Query().Get("start"))
			}
			fmt.Fprint(w, `{"Results":[{"MatchId":"abc","MatchInfo":{"StartTime":"t","MapVariant":{"AssetId":"m1","VersionId":"v1"},"UgcGameVariant":{"AssetId":"g1","VersionId":"v2"}}}]}`)
		case "/hi/maps/m1/versions/v1":
			fmt.Fprint(w, `{"PublicName":"Live Fire - Ranked"}`)
		case "/hi/ugcGameVariants/g1/versions/v2":
			fmt.Fprint(w, `{"PublicName":"Ranked:Oddball"}`)
		case "/hi/matches/abc/stats":
			fmt.Fprint(w, `{"Players":[]}`)
		case "/hi/films/matches/abc/spectate":
			fmt.Fprintf(w, `{"BlobStoragePathPrefix":%q,"CustomData":{"Chunks":[{"Index":0,"ChunkSize":3,"FileRelativePath":"chunk"}]}}`, base+"/blob")
		case "/hi/films/matches/gone/spectate":
			w.WriteHeader(404)
		case "/hi/Maps/map":
			fmt.Fprintf(w, `{"Files":{"Prefix":%q,"FileRelativePaths":["map.mvar","lightprobes.blob","cubemap.blob"]}}`, base+"/blob")
		case "/hi/players/xuid(123)/customization":
			fmt.Fprint(w, `{"ArmorCores":{}}`)
		case "/blob/chunk":
			fmt.Fprint(w, "abc")
		case "/blob/map.mvar":
			fmt.Fprint(w, "map")
		case "/blob/lightprobes.blob":
			fmt.Fprint(w, "probes")
		case "/blob/cubemap.blob":
			fmt.Fprint(w, "cubes")
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	base = s.URL
	c := New(s.Client(), Endpoints{Stats: s.URL + "/hi", Discovery: s.URL + "/hi", Economy: s.URL + "/hi"}, "test-spartan", "test-clearance")
	c.interval = 0
	ctx := context.Background()
	ms, err := c.Matches(ctx, "123", 50, 1)
	if err != nil {
		t.Fatal(err)
	}
	if len(ms) != 1 || ms[0].Map != "Live Fire - Ranked" || ms[0].Mode != "Ranked:Oddball" {
		t.Fatalf("names not resolved from asset ids: %+v", ms)
	}
	if got := c.ModeName(ctx, []byte(`{"MatchInfo":{"UgcGameVariant":{"AssetId":"g1","VersionId":"v2"}}}`)); got != "Ranked:Oddball" {
		t.Fatalf("mode name %q", got)
	}
	if _, err := c.Stats(ctx, "abc"); err != nil {
		t.Fatal(err)
	}
	m, _, err := c.Manifest(ctx, "abc")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = c.Chunk(ctx, m.Prefix, m.Custom.Chunks[0]); err != nil {
		t.Fatal(err)
	}
	if _, err = c.Mvar(ctx, "map", ""); err != nil {
		t.Fatal(err)
	}
	if f, err := c.MapFiles(ctx, "map", ""); err != nil || string(f.Mvar) != "map" || string(f.LightProbes) != "probes" || f.LightProbesErr != nil || string(f.Cubemaps) != "cubes" || f.CubemapsErr != nil {
		t.Fatalf("map files %q %q %v %v", f.Mvar, f.LightProbes, f.LightProbesErr, err)
	}
	if _, err = c.Customization(ctx, "123"); err != nil {
		t.Fatal(err)
	}
	_, _, err = c.Manifest(ctx, "gone")
	var gone *FilmUnavailableError
	if !errors.As(err, &gone) {
		t.Fatalf("expected film unavailable: %v", err)
	}
}

func TestXUIDForGamertag(t *testing.T) {
	var gotEscaped string
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-343-authorization-spartan") != "test-spartan" || r.Header.Get("343-clearance") != "test-clearance" {
			t.Errorf("missing auth for %s", r.URL.Path)
		}
		switch r.URL.Path {
		case "/users/gt(Some Player)":
			gotEscaped = r.URL.EscapedPath()
			fmt.Fprint(w, `{"xuid":"2533274812345678","gamertag":"Some Player","gamerpic":{}}`)
		case "/users/gt(Numeric)":
			fmt.Fprint(w, `{"xuid":2533274800000001,"gamertag":"Numeric"}`)
		case "/users/gt(Wrapped)":
			fmt.Fprint(w, `{"xuid":"xuid(42)","gamertag":"Wrapped"}`)
		case "/users/gt(Broken)":
			fmt.Fprint(w, `{"gamertag":"Broken"}`)
		default:
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	c := New(s.Client(), Endpoints{Profile: s.URL + "/"}, "test-spartan", "test-clearance")
	c.interval = 0
	ctx := context.Background()
	xuid, err := c.XUIDForGamertag(ctx, "  Some Player ")
	if err != nil || xuid != "2533274812345678" {
		t.Fatalf("xuid %q err %v", xuid, err)
	}
	if gotEscaped != "/users/gt(Some%20Player)" {
		t.Fatalf("gamertag not path-escaped: %q", gotEscaped)
	}
	if xuid, err = c.XUIDForGamertag(ctx, "Numeric"); err != nil || xuid != "2533274800000001" {
		t.Fatalf("numeric xuid %q err %v", xuid, err)
	}
	if xuid, err = c.XUIDForGamertag(ctx, "Wrapped"); err != nil || xuid != "42" {
		t.Fatalf("wrapped xuid %q err %v", xuid, err)
	}
	_, err = c.XUIDForGamertag(ctx, "Nobody")
	var notFound *GamertagNotFoundError
	if !errors.As(err, &notFound) || notFound.Gamertag != "Nobody" {
		t.Fatalf("expected not found: %v", err)
	}
	if _, err = c.XUIDForGamertag(ctx, "Broken"); err == nil || errors.As(err, &notFound) {
		t.Fatalf("expected invalid response: %v", err)
	}
	if _, err = c.XUIDForGamertag(ctx, "   "); err == nil {
		t.Fatal("empty gamertag accepted")
	}
}

func TestRetriesAndBlobDoesNotCarryCredentials(t *testing.T) {
	attempts := 0
	var base string
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/blob" {
			if r.Header.Get("x-343-authorization-spartan") != "" || r.Header.Get("343-clearance") != "" {
				t.Error("credentials sent to blob")
			}
			fmt.Fprint(w, "abc")
			return
		}
		attempts++
		if attempts < 3 {
			w.WriteHeader(503)
			return
		}
		fmt.Fprint(w, `{"MatchInfo":{}}`)
	}))
	defer s.Close()
	base = s.URL
	c := New(s.Client(), Endpoints{Stats: base, Discovery: base, Economy: base}, "test-secret", "test-clearance")
	c.interval = 0
	if _, err := c.Stats(context.Background(), "abc"); err != nil || attempts != 3 {
		t.Fatalf("retry %d %v", attempts, err)
	}
	if _, err := c.Chunk(context.Background(), base, Chunk{Path: "blob", Size: 3}); err != nil {
		t.Fatal(err)
	}
}

// A manifest path with a backslash or ".." is never fetched; it is reported as skipped.
func TestGameVariantFilesRefusesUnsafePaths(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/hi/ugcGameVariants/g1/versions/v1":
			paths, _ := json.Marshal([]string{"settings.bin", "b/..\\..\\x.bin", "a/../../y.bin", "/abs.bin"})
			fmt.Fprintf(w, `{"AssetId":"g1","VersionId":"v1","Files":{"Prefix":%q,"FileRelativePaths":%s}}`, "http://"+r.Host+"/blob", paths)
		case "/blob/settings.bin":
			fmt.Fprint(w, "settings")
		default:
			t.Errorf("unexpected request %s: an unsafe path must not be fetched", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	c := New(s.Client(), Endpoints{Discovery: s.URL + "/hi"}, "", "")
	c.interval = 0
	files, err := c.GameVariantFiles(context.Background(), "g1", "v1")
	if err != nil || len(files.Paths) != 1 || files.Paths[0] != "settings.bin" || len(files.Skipped) != 3 {
		t.Fatalf("files: %+v, %v", files, err)
	}
}
