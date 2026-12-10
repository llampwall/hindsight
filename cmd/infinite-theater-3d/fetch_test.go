// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"bytes"
	"compress/zlib"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/llampwall/infinite-theater-3d/internal/haloapi"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

type localOnlyTransport struct {
	host string
	base http.RoundTripper
}

func (t localOnlyTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.URL.Host != t.host {
		return nil, fmt.Errorf("unexpected outbound request to %s", r.URL.Host)
	}
	return t.base.RoundTrip(r)
}

func TestMatchFacts(t *testing.T) {
	raw := []byte(`{"MatchInfo":{"MapVariant":{"AssetId":"map"},"UgcGameVariant":{"PublicName":"Slayer"},"Playlist":{"PublicName":"Ranked Arena"}},"Players":[{"PlayerId":"xuid(123)","LastTeamId":1,"PlayerTeamStats":[{"TeamId":1,"Stats":{"CoreStats":{"Kills":5,"Deaths":2,"Assists":3}}}]}],"Teams":[{"TeamId":1,"Stats":{"CoreStats":{"Score":9,"RoundsWon":1,"RoundsLost":0,"RoundsTied":0}}},{"TeamId":0,"Stats":{"CoreStats":{"Score":10,"RoundsWon":2,"RoundsLost":0,"RoundsTied":0}}}]}`)
	f, mapID, _, playlist, err := matchFacts(raw)
	if err != nil {
		t.Fatal(err)
	}
	if mapID != "map" || f.GameVariantName != "Slayer" || len(f.Players) != 1 || f.Players[0].XUID != "123" || f.Players[0].Kills != 5 || f.TeamScores == nil || *f.TeamScores != [2]int{10, 9} {
		t.Fatalf("facts: %+v %s", f, mapID)
	}
	if playlist != "Ranked Arena" {
		t.Fatalf("playlist: %q", playlist)
	}
	if f.TeamRoundsWon == nil || (*f.TeamRoundsWon)[0] != [3]int{2, 0, 0} || (*f.TeamRoundsWon)[1] != [3]int{1, 0, 0} {
		t.Fatalf("rounds: %+v", f.TeamRoundsWon)
	}
}

func TestGameVariantRef(t *testing.T) {
	// NOTE: testdata/context/stats-full.json's UgcGameVariant carries only PublicName, no
	// AssetId/VersionId, so this reads empty strings the same as {}.
	raw, err := os.ReadFile(filepath.Join("testdata", "context", "stats-full.json"))
	if err != nil {
		t.Fatal(err)
	}
	if id, version := gameVariantRef(raw); id != "" || version != "" {
		t.Fatalf("testdata stats-full.json: id=%q version=%q", id, version)
	}
	if id, version := gameVariantRef([]byte(`{}`)); id != "" || version != "" {
		t.Fatalf("empty object: id=%q version=%q", id, version)
	}
	if id, version := gameVariantRef([]byte(`{"MatchInfo":{"UgcGameVariant":{"AssetId":"g1","VersionId":"v2"}}}`)); id != "g1" || version != "v2" {
		t.Fatalf("populated ref: id=%q version=%q", id, version)
	}
}

func TestStoreGameVariant(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ugcGameVariants/g1/versions/v1":
			fmt.Fprintf(w, `{"AssetId":"g1","VersionId":"v1","Files":{"Prefix":%q,"FileRelativePaths":["settings.bin"]}}`, "http://"+r.Host+"/blob")
		case "/blob/settings.bin":
			fmt.Fprint(w, "settings")
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	api := haloapi.New(s.Client(), haloapi.Endpoints{Discovery: s.URL}, "fake", "fake")
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	matchDir := filepath.Join(root.MatchesDir(), "abc")
	raw := []byte(`{"MatchInfo":{"UgcGameVariant":{"AssetId":"g1","VersionId":"v1"}}}`)
	if err := storeGameVariant(context.Background(), root, api, matchDir, raw); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(filepath.Join(matchDir, "gamevariant", "settings.bin")); err != nil || string(b) != "settings" {
		t.Fatalf("settings.bin: %s, %v", b, err)
	}
	manifest, err := os.ReadFile(filepath.Join(matchDir, "gamevariant", "manifest.json"))
	if err != nil || !bytes.Contains(manifest, []byte(`"assetId":"g1"`)) || !bytes.Contains(manifest, []byte(`"name":"settings.bin"`)) {
		t.Fatalf("manifest.json: %s, %v", manifest, err)
	}
	if doc, err := os.ReadFile(filepath.Join(matchDir, "gamevariant", "ugc-game-variant.json")); err != nil || !bytes.Contains(doc, []byte(`"AssetId":"g1"`)) {
		t.Fatalf("ugc-game-variant.json: %s, %v", doc, err)
	}
}

// TestStoreGameVariantEngineLink — a UGC game variant document that links to its engine game
// variant (EngineGameVariantLink) leads to the engine game variant's own document and files
// being stored too, under gamevariant\engine\.
func TestStoreGameVariantEngineLink(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ugcGameVariants/g1/versions/v1":
			fmt.Fprintf(w, `{"AssetId":"g1","VersionId":"v1","Files":{"Prefix":%q,"FileRelativePaths":["images/hero.png"]},"EngineGameVariantLink":{"AssetId":"e1","VersionId":"ev1"}}`, "http://"+r.Host+"/blob")
		case "/engineGameVariants/e1/versions/ev1":
			fmt.Fprintf(w, `{"AssetId":"e1","VersionId":"ev1","Files":{"Prefix":%q,"FileRelativePaths":["engine-settings.bin"]}}`, "http://"+r.Host+"/blob")
		case "/blob/engine-settings.bin":
			fmt.Fprint(w, "engine-settings")
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	api := haloapi.New(s.Client(), haloapi.Endpoints{Discovery: s.URL}, "fake", "fake")
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	matchDir := filepath.Join(root.MatchesDir(), "abc")
	raw := []byte(`{"MatchInfo":{"UgcGameVariant":{"AssetId":"g1","VersionId":"v1"}}}`)
	if err := storeGameVariant(context.Background(), root, api, matchDir, raw); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(matchDir, "gamevariant", "ugc-game-variant.json")); err != nil {
		t.Fatalf("ugc-game-variant.json: %v", err)
	}
	if doc, err := os.ReadFile(filepath.Join(matchDir, "gamevariant", "engine-game-variant.json")); err != nil || !bytes.Contains(doc, []byte(`"AssetId":"e1"`)) {
		t.Fatalf("engine-game-variant.json: %s, %v", doc, err)
	}
	if b, err := os.ReadFile(filepath.Join(matchDir, "gamevariant", "engine", "engine-settings.bin")); err != nil || string(b) != "engine-settings" {
		t.Fatalf("engine settings file: %s, %v", b, err)
	}
	manifest, err := os.ReadFile(filepath.Join(matchDir, "gamevariant", "manifest.json"))
	if err != nil || !bytes.Contains(manifest, []byte(`"engine":{`)) || !bytes.Contains(manifest, []byte(`"assetId":"e1"`)) {
		t.Fatalf("manifest.json engine object: %s, %v", manifest, err)
	}
}

// TestStoreGameVariantEngineLinkManyFiles — the real shape this was fixed for: an engine game
// variant listing 38 files (Competitive.bin, 18 per-language localization files, a guid file,
// 18 CustomGamesUIMarkup/*.bin files under a subfolder). Only the two root .bin/.txt files are
// kept; the rest are skipped, so the 32-file limit (which applies to kept files only) is never
// hit and nothing errors.
func TestStoreGameVariantEngineLinkManyFiles(t *testing.T) {
	langs := []string{"br", "chs", "cht", "de", "en", "es", "esmx", "fr", "it", "ja", "ko", "nl", "no", "pl", "ptbr", "ru", "sv", "tr"}
	var enginePaths []string
	enginePaths = append(enginePaths, "Competitive.bin", "Competitive_guid.txt")
	for _, l := range langs {
		enginePaths = append(enginePaths, "Competitive."+l)
	}
	for _, l := range langs {
		enginePaths = append(enginePaths, "CustomGamesUIMarkup/Slayer_CustomGamesUIMarkup_"+l+".bin")
	}
	if len(enginePaths) != 38 {
		t.Fatalf("fixture has %d paths, want 38", len(enginePaths))
	}
	enginePathsJSON, err := json.Marshal(enginePaths)
	if err != nil {
		t.Fatal(err)
	}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ugcGameVariants/g1/versions/v1":
			fmt.Fprintf(w, `{"AssetId":"g1","VersionId":"v1","Files":{"Prefix":%q,"FileRelativePaths":["images/hero.png"]},"EngineGameVariantLink":{"AssetId":"e1","VersionId":"ev1"}}`, "http://"+r.Host+"/blob")
		case "/engineGameVariants/e1/versions/ev1":
			fmt.Fprintf(w, `{"AssetId":"e1","VersionId":"ev1","Files":{"Prefix":%q,"FileRelativePaths":%s}}`, "http://"+r.Host+"/blob", enginePathsJSON)
		case "/blob/Competitive.bin":
			fmt.Fprint(w, "competitive-settings")
		case "/blob/Competitive_guid.txt":
			fmt.Fprint(w, "guid")
		default:
			t.Errorf("unexpected path %s (only the two root .bin/.txt files must be downloaded)", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	api := haloapi.New(s.Client(), haloapi.Endpoints{Discovery: s.URL}, "fake", "fake")
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	matchDir := filepath.Join(root.MatchesDir(), "abc")
	raw := []byte(`{"MatchInfo":{"UgcGameVariant":{"AssetId":"g1","VersionId":"v1"}}}`)
	if err := storeGameVariant(context.Background(), root, api, matchDir, raw); err != nil {
		t.Fatal(err)
	}
	engineDir := filepath.Join(matchDir, "gamevariant", "engine")
	if entries, err := os.ReadDir(engineDir); err != nil || len(entries) != 2 {
		names := []string{}
		for _, e := range entries {
			names = append(names, e.Name())
		}
		t.Fatalf("engine dir entries = %v, err %v, want exactly Competitive.bin and Competitive_guid.txt", names, err)
	}
	if b, err := os.ReadFile(filepath.Join(engineDir, "Competitive.bin")); err != nil || string(b) != "competitive-settings" {
		t.Fatalf("Competitive.bin: %s, %v", b, err)
	}
	if b, err := os.ReadFile(filepath.Join(engineDir, "Competitive_guid.txt")); err != nil || string(b) != "guid" {
		t.Fatalf("Competitive_guid.txt: %s, %v", b, err)
	}
	manifest, err := os.ReadFile(filepath.Join(matchDir, "gamevariant", "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(manifest, []byte(`"error"`)) {
		t.Fatalf("manifest.json unexpectedly reports an engine error: %s", manifest)
	}
	if !bytes.Contains(manifest, []byte(`"name":"Competitive.bin"`)) || !bytes.Contains(manifest, []byte(`"name":"Competitive_guid.txt"`)) {
		t.Fatalf("manifest.json missing kept engine files: %s", manifest)
	}
	if !bytes.Contains(manifest, []byte(`"skipped":[`)) || !bytes.Contains(manifest, []byte(`Competitive.en`)) || !bytes.Contains(manifest, []byte(`CustomGamesUIMarkup/Slayer_CustomGamesUIMarkup_en.bin`)) {
		t.Fatalf("manifest.json missing skipped engine files: %s", manifest)
	}
}

// TestStoreGameVariantNoEngineLink — the real shape this was fixed for: a ranked UGC game
// variant whose manifest lists only images (no settings file, no EngineGameVariantLink). Only
// its discovery document is stored; there is nothing to download and no engine subfolder.
func TestStoreGameVariantNoEngineLink(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/ugcGameVariants/g2/versions/v1":
			fmt.Fprintf(w, `{"AssetId":"g2","VersionId":"v1","Files":{"Prefix":%q,"FileRelativePaths":["images/hero.png","images/screenshot1.jpg"]}}`, "http://"+r.Host+"/blob")
		default:
			t.Errorf("unexpected path %s (an image must not be downloaded)", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	api := haloapi.New(s.Client(), haloapi.Endpoints{Discovery: s.URL}, "fake", "fake")
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	matchDir := filepath.Join(root.MatchesDir(), "abc")
	raw := []byte(`{"MatchInfo":{"UgcGameVariant":{"AssetId":"g2","VersionId":"v1"}}}`)
	if err := storeGameVariant(context.Background(), root, api, matchDir, raw); err != nil {
		t.Fatal(err)
	}
	if doc, err := os.ReadFile(filepath.Join(matchDir, "gamevariant", "ugc-game-variant.json")); err != nil || !bytes.Contains(doc, []byte(`"AssetId":"g2"`)) {
		t.Fatalf("ugc-game-variant.json: %s, %v", doc, err)
	}
	if _, err := os.Stat(filepath.Join(matchDir, "gamevariant", "engine-game-variant.json")); !os.IsNotExist(err) {
		t.Fatalf("expected no engine-game-variant.json, got err=%v", err)
	}
	if _, err := os.Stat(filepath.Join(matchDir, "gamevariant", "engine")); !os.IsNotExist(err) {
		t.Fatalf("expected no engine subfolder, got err=%v", err)
	}
	manifest, err := os.ReadFile(filepath.Join(matchDir, "gamevariant", "manifest.json"))
	if err != nil || bytes.Contains(manifest, []byte(`"engine"`)) || !bytes.Contains(manifest, []byte(`"skipped":["images/hero.png","images/screenshot1.jpg"]`)) {
		t.Fatalf("manifest.json: %s, %v", manifest, err)
	}
}

// TestGameVariantListLines — --list's output, built without a process: the UGC asset's paths
// come first (prefixed "ugc:"), then the linked engine asset's (prefixed "engine:").
func TestGameVariantListLines(t *testing.T) {
	got := gameVariantListLines([]string{"a", "b"}, []string{"c"})
	want := []string{"ugc:a", "ugc:b", "engine:c"}
	if len(got) != len(want) {
		t.Fatalf("lines = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("lines = %v, want %v", got, want)
		}
	}
	if lines := gameVariantListLines(nil, nil); len(lines) != 0 {
		t.Fatalf("expected no lines for two empty manifests: %v", lines)
	}
}

func TestFetchResume(t *testing.T) {
	var compressed bytes.Buffer
	zw := zlib.NewWriter(&compressed)
	_, _ = zw.Write([]byte("synthetic film"))
	_ = zw.Close()
	downloads := 0
	var base string
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/hi/films/matches/abc/spectate":
			fmt.Fprintf(w, `{"BlobStoragePathPrefix":%q,"CustomData":{"Chunks":[{"Index":0,"ChunkType":3,"ChunkSize":%d,"FileRelativePath":"chunk"}]}}`, base+"/blob", compressed.Len())
		case "/blob/chunk":
			downloads++
			_, _ = w.Write(compressed.Bytes())
		case "/hi/matches/abc/stats":
			fmt.Fprint(w, `{"Players":[]}`)
		default:
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	base = s.URL
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	api := haloapi.New(s.Client(), haloapi.Endpoints{Stats: s.URL + "/hi", Discovery: s.URL + "/hi", Economy: s.URL + "/hi"}, "fake", "fake")
	for i := 0; i < 2; i++ {
		if err := fetchMatch(context.Background(), root, api, "abc", nil); err == nil {
			t.Fatal("invalid film unexpectedly built")
		}
	}
	if downloads != 1 {
		t.Fatalf("downloaded %d times", downloads)
	}
	chunkDir, _ := root.MatchChunksDir("abc")
	if err := os.WriteFile(filepath.Join(chunkDir, "chunk_00.bin"), []byte("xxxxxxxxxxxxxx"), 0o600); err != nil {
		t.Fatal(err)
	}
	_ = fetchMatch(context.Background(), root, api, "abc", nil)
	if downloads != 2 {
		t.Fatalf("corrupt chunk was not downloaded again: %d", downloads)
	}
}

func TestFetchRejectsIncompleteFixture(t *testing.T) {
	const id = "fb1a1a72-0000-0000-0000-000000000000"
	chunks := make([][]byte, 3)
	for i := range chunks {
		raw, err := os.ReadFile(filepath.Join("testdata", "minifilm_fb1a1a72", fmt.Sprintf("chunk_%02d.bin", i)))
		if err != nil {
			t.Fatal(err)
		}
		var buf bytes.Buffer
		zw := zlib.NewWriter(&buf)
		_, _ = zw.Write(raw)
		_ = zw.Close()
		chunks[i] = buf.Bytes()
	}
	var base string
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/spectate"):
			fmt.Fprintf(w, `{"BlobStoragePathPrefix":%q,"CustomData":{"Chunks":[{"Index":0,"ChunkType":1,"ChunkSize":%d,"FileRelativePath":"0"},{"Index":1,"ChunkType":2,"ChunkSize":%d,"FileRelativePath":"1"},{"Index":2,"ChunkType":3,"ChunkSize":%d,"FileRelativePath":"2"}]}}`, base+"/blob", len(chunks[0]), len(chunks[1]), len(chunks[2]))
		case strings.HasPrefix(r.URL.Path, "/blob/"):
			i, _ := strconv.Atoi(path.Base(r.URL.Path))
			_, _ = w.Write(chunks[i])
		case strings.HasSuffix(r.URL.Path, "/stats"):
			fmt.Fprint(w, `{"MatchInfo":{"UgcGameVariant":{"PublicName":"Capture the Flag"}},"Players":[]}`)
		default:
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	base = s.URL
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	api := haloapi.New(s.Client(), haloapi.Endpoints{Stats: s.URL, Discovery: s.URL, Economy: s.URL}, "fake", "fake")
	if err = fetchMatch(context.Background(), root, api, id, nil); err == nil {
		t.Fatal("incomplete minifilm unexpectedly built")
	}
}

func TestFetchPipelineStoresArtifacts(t *testing.T) {
	var compressed bytes.Buffer
	zw := zlib.NewWriter(&compressed)
	_, _ = zw.Write([]byte("film-data"))
	_ = zw.Close()
	var base string
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/films/matches/abc/spectate":
			fmt.Fprintf(w, `{"BlobStoragePathPrefix":%q,"CustomData":{"Chunks":[{"Index":0,"ChunkType":3,"ChunkSize":%d,"FileRelativePath":"film"}]}}`, base+"/blob", compressed.Len())
		case "/blob/film":
			_, _ = w.Write(compressed.Bytes())
		case "/matches/abc/stats":
			fmt.Fprint(w, `{"MatchInfo":{"MapVariant":{"AssetId":"map","VersionId":"ver"},"UgcGameVariant":{"PublicName":"Slayer"}},"Players":[{"PlayerId":"xuid(123)","LastTeamId":1}]}`)
		case "/Maps/map/versions/ver":
			fmt.Fprintf(w, `{"Files":{"Prefix":%q,"FileRelativePaths":["base.mvar","map.mvar"]}}`, base+"/blob")
		case "/maps/map/versions/ver":
			// The map's public name: "map" is not in the identity table (a community Forge map).
			fmt.Fprint(w, `{"PublicName":"Test Forge Map"}`)
		case "/blob/map.mvar":
			fmt.Fprint(w, "map-data")
		case "/players/xuid(123)/customization":
			fmt.Fprint(w, `{"ArmorCores":{"ArmorCores":[]},"SpartanBody":{"BodyType":"Medium"}}`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	base = s.URL
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	serverURL, err := url.Parse(base)
	if err != nil {
		t.Fatal(err)
	}
	client := s.Client()
	client.Transport = localOnlyTransport{host: serverURL.Host, base: client.Transport}
	api := haloapi.New(client, haloapi.Endpoints{Stats: base, Discovery: base, Economy: base}, "fake", "fake")
	built := false
	opts := fetchOptions{build: func(root *store.Root, id string) error { built = true; return nil }}
	if err = fetchPipeline(context.Background(), root, api, "abc", opts); err != nil {
		t.Fatal(err)
	}
	if !built {
		t.Fatal("build not called")
	}
	for _, name := range []string{"manifest.json", "stats.json", "stats-full.json", "map.mvar", "customization/123.json", "chunks/chunk_00.bin"} {
		if _, err = os.Stat(filepath.Join(root.MatchesDir(), "abc", name)); err != nil {
			t.Fatal(err)
		}
	}
	full, err := os.ReadFile(filepath.Join(root.MatchesDir(), "abc", "stats-full.json"))
	if err != nil || !bytes.Contains(full, []byte(`"PlayerId":"xuid(123)"`)) {
		t.Fatalf("full stats not saved: %s, %v", full, err)
	}
	// A map the identity table does not hold keeps its public name for the decode's Forge fallback.
	if stats, err := os.ReadFile(filepath.Join(root.MatchesDir(), "abc", "stats.json")); err != nil || !bytes.Contains(stats, []byte(`"mapName":"Test Forge Map"`)) {
		t.Fatalf("map name not recorded: %s, %v", stats, err)
	}
	// A build that fails after a complete download names its step and keeps its cause.
	cause := errors.New("no bounds")
	opts.build = func(*store.Root, string) error { return cause }
	err = fetchPipeline(context.Background(), root, api, "abc", opts)
	var stepErr *fetchStepError
	if !errors.As(err, &stepErr) || stepErr.Step != fetchStepBuild || !errors.Is(err, cause) {
		t.Fatalf("build failure = %v, want the %q step wrapping its cause", err, fetchStepBuild)
	}
	if err.Error() != "replay build failed: no bounds" {
		t.Fatalf("message = %q", err.Error())
	}
}

func TestFetchContextArtifacts(t *testing.T) {
	var calls = map[string]int{}
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls[r.URL.Path]++
		switch r.URL.Path {
		case "/matches/abc/skill":
			fmt.Fprint(w, `{"Value":[]}`)
		case "/playlists/pl/versions/ver":
			fmt.Fprint(w, `{"PublicName":"Ranked Arena"}`)
		case "/mapModePairs/pair/versions/ver":
			fmt.Fprint(w, `{"PublicName":"Ranked:Oddball on Live Fire"}`)
		case "/Waypoint/file/medals/metadata.json":
			fmt.Fprint(w, `{"Medals":[{"nameId":42,"name":{"value":"Test"},"spriteIndex":0}]}`)
		case "/Waypoint/file/medals/images/medal_sheet_xl.png":
			img := image.NewRGBA(image.Rect(0, 0, 256, 256))
			_ = png.Encode(w, img)
		case "/Maps/map/versions/ver":
			fmt.Fprintf(w, `{"Files":{"Prefix":%q,"FileRelativePaths":["thumbnail.png"]}}`, "http://"+r.Host+"/blob")
		case "/blob/thumbnail.png":
			fmt.Fprint(w, "map-image")
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			w.WriteHeader(404)
		}
	}))
	defer s.Close()
	u, _ := url.Parse(s.URL)
	client := s.Client()
	client.Transport = localOnlyTransport{host: u.Host, base: client.Transport}
	api := haloapi.New(client, haloapi.Endpoints{Stats: s.URL, Discovery: s.URL, Economy: s.URL, Skill: s.URL, GameCMS: s.URL}, "fake", "fake")
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	raw := []byte(`{"MatchInfo":{"Playlist":{"AssetId":"pl","VersionId":"ver"},"PlaylistMapModePair":{"AssetId":"pair","VersionId":"ver"},"MapVariant":{"AssetId":"map","VersionId":"ver"}},"Players":[{"PlayerId":"xuid(123)"}]}`)
	for i := 0; i < 2; i++ {
		if err := fetchContextArtifacts(context.Background(), root, api, "abc", raw); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range []string{"matches/abc/skill.json", "matches/abc/playlist.json", "matches/abc/map-mode-pair.json", "medals/metadata.json", "static/medals/halo_infinite/42.png", "static/maps/halo_infinite/map.png"} {
		if _, err := os.Stat(filepath.Join(root.Dir(), filepath.FromSlash(p))); err != nil {
			t.Errorf("%s: %v", p, err)
		}
	}
	if calls["/Waypoint/file/medals/metadata.json"] != 1 || calls["/Waypoint/file/medals/images/medal_sheet_xl.png"] != 1 {
		t.Fatalf("catalog not reused: %v", calls)
	}
}

// A manifest another player published can name a path with backslashes and "..": nothing is
// written outside the game variant folder, and the refused file is reported as skipped.
func TestWriteGameVariantFilesRefusesUnsafeNames(t *testing.T) {
	tmp := t.TempDir()
	root, err := store.New(tmp)
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root.MatchesDir(), "0abc", "gamevariant")
	evil := `b/..\..\..\..\x.bin`
	files := haloapi.GameVariantFiles{
		AssetID: "g1",
		Paths:   []string{"a/x.bin", evil, "c/y.bin", "d/.."},
		Files:   map[string][]byte{"a/x.bin": []byte("a"), evil: []byte("evil"), "c/y.bin": []byte("y"), "d/..": []byte("dots")},
	}
	m, err := writeGameVariantFiles(root, dir, files)
	if err != nil {
		t.Fatal(err)
	}
	if len(m.Files) != 2 || len(m.Skipped) != 2 {
		t.Fatalf("manifest: %d files, skipped %v; want the two safe files and two skipped", len(m.Files), m.Skipped)
	}
	err = filepath.WalkDir(tmp, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		if rel, rerr := filepath.Rel(dir, p); rerr != nil || !filepath.IsLocal(rel) {
			if !strings.HasSuffix(filepath.ToSlash(p), "/store.json") {
				t.Errorf("file written outside the game variant folder: %s", p)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(filepath.Join(dir, "y.bin")); err != nil || string(b) != "y" {
		t.Fatalf("the safe file after the refused one was not written: %q, %v", b, err)
	}
}
