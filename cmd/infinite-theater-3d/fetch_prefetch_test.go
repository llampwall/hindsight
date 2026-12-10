// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"bytes"
	"compress/zlib"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/haloapi"
	"github.com/llampwall/infinite-theater-3d/internal/mapmesh"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// fetchOrderServer serves a three-chunk film whose manifest lists the chunks out of order
// (2, 0, 1) and records every request it gets, in order.
type fetchOrderServer struct {
	*httptest.Server
	mu       sync.Mutex
	events   []string
	statsErr bool
}

func (s *fetchOrderServer) record(event string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.events = append(s.events, event)
}

func (s *fetchOrderServer) log() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.events...)
}

func newFetchOrderServer(t *testing.T) *fetchOrderServer {
	t.Helper()
	var compressed bytes.Buffer
	zw := zlib.NewWriter(&compressed)
	_, _ = zw.Write([]byte("film-data"))
	_ = zw.Close()
	s := &fetchOrderServer{}
	var base string
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/films/matches/abc/spectate":
			s.record("manifest")
			chunk := func(i int) string {
				return fmt.Sprintf(`{"Index":%d,"ChunkType":%d,"ChunkSize":%d,"FileRelativePath":"c%d"}`, i, i+1, compressed.Len(), i)
			}
			fmt.Fprintf(w, `{"BlobStoragePathPrefix":%q,"CustomData":{"Chunks":[%s,%s,%s]}}`, base+"/blob", chunk(2), chunk(0), chunk(1))
		case strings.HasPrefix(r.URL.Path, "/blob/c"):
			s.record("chunk " + strings.TrimPrefix(r.URL.Path, "/blob/c"))
			_, _ = w.Write(compressed.Bytes())
		case r.URL.Path == "/matches/abc/stats":
			s.record("stats")
			if s.statsErr {
				w.WriteHeader(http.StatusInternalServerError)
				return
			}
			fmt.Fprint(w, `{"MatchInfo":{"UgcGameVariant":{"PublicName":"Slayer"}},"Players":[]}`)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	base = s.URL
	t.Cleanup(s.Close)
	return s
}

func fetchOrderAPI(s *fetchOrderServer) *haloapi.Client {
	return haloapi.New(s.Client(), haloapi.Endpoints{Stats: s.URL, Discovery: s.URL, Economy: s.URL}, "fake", "fake")
}

// TestFetchStoresMatchDataBeforeTheOtherChunks: the film's chunk 0 and the match data come first,
// the early build step runs between them and the other chunks, and the replay build comes last.
// The manifest lists chunk 0 second; it is downloaded first anyway, and the saved manifest keeps
// the manifest's order.
func TestFetchStoresMatchDataBeforeTheOtherChunks(t *testing.T) {
	s := newFetchOrderServer(t)
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	opts := fetchOptions{
		build:    func(*store.Root, string) error { s.record("build"); return nil },
		prefetch: func(context.Context, string) { s.record("prefetch") },
	}
	if err = fetchPipeline(context.Background(), root, fetchOrderAPI(s), "abc", opts); err != nil {
		t.Fatal(err)
	}
	want := []string{"manifest", "chunk 0", "stats", "prefetch", "chunk 2", "chunk 1", "build"}
	if got := s.log(); strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("order = %v, want %v", got, want)
	}
	manifest, _ := root.MatchManifestPath("abc")
	raw, err := os.ReadFile(manifest)
	if err != nil {
		t.Fatal(err)
	}
	var saved savedManifest
	if err = json.Unmarshal(raw, &saved); err != nil {
		t.Fatal(err)
	}
	var indexes []int
	for _, c := range saved.Chunks {
		indexes = append(indexes, c.Index)
	}
	if fmt.Sprint(indexes) != "[2 0 1]" {
		t.Fatalf("saved manifest order = %v, want the manifest's [2 0 1]", indexes)
	}
}

// TestFetchMatchDataFailureDoesNotStopTheFilm: a failed stats request starts no early build and
// does not stop the film download; the fetch then fails on the match data step, as it did when the
// data came after the film.
func TestFetchMatchDataFailureDoesNotStopTheFilm(t *testing.T) {
	s := newFetchOrderServer(t)
	s.statsErr = true
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	opts := fetchOptions{
		build:    func(*store.Root, string) error { s.record("build"); return nil },
		prefetch: func(context.Context, string) { s.record("prefetch") },
	}
	err = fetchPipeline(context.Background(), root, fetchOrderAPI(s), "abc", opts)
	var stepErr *fetchStepError
	if !errors.As(err, &stepErr) || stepErr.Step != fetchStepMatchData {
		t.Fatalf("error = %v, want the %q step", err, fetchStepMatchData)
	}
	// The service client retries a failed request: the stats request may appear more than once.
	var got []string
	for _, event := range s.log() {
		if len(got) == 0 || got[len(got)-1] != event {
			got = append(got, event)
		}
	}
	want := []string{"manifest", "chunk 0", "stats", "chunk 2", "chunk 1"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("order = %v, want %v", got, want)
	}
}

// earlyBuildFixture is a store holding a match whose map variant and first `chunks` chunks are
// stored and whose decode has not run: no match.json. The chunks are the repository's minifilm.
func earlyBuildFixture(t *testing.T, id string, chunks int) *store.Root {
	t.Helper()
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	chunkDir, _ := root.MatchChunksDir(id)
	for i := 0; i < chunks; i++ {
		name := fmt.Sprintf("chunk_%02d.bin", i)
		raw, err := os.ReadFile(filepath.Join("testdata", "minifilm_fb1a1a72", name))
		if err != nil {
			t.Fatal(err)
		}
		if err = root.WriteFile(filepath.Join(chunkDir, name), raw); err != nil {
			t.Fatal(err)
		}
	}
	// The map variant is the film's own map's, so a layer's shared cache key is formed from the
	// asset and version, as for a real match.
	ident, err := earlyIdentity(root, id)
	if err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		"stats.json":      `{"gameVariantName":"Capture the Flag","gameVariantCategory":15}`,
		"stats-full.json": fmt.Sprintf(`{"MatchInfo":{"MapVariant":{"AssetId":%q,"VersionId":"version"}}}`, ident.MapAssetID),
		"map.mvar":        "variant",
	}
	for name, data := range files {
		if err = root.WriteFile(variantPath(root, id, name), []byte(data)); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

// blockedBuildRunner is a runner whose builds never finish on their own: they record the job keys
// they are asked to build, in order, and block until the test ends.
func blockedBuildRunner(t *testing.T, root *store.Root) (*meshjobs.Runner, func() []string) {
	t.Helper()
	var mu sync.Mutex
	var built []string
	release := make(chan struct{})
	build := func(ctx context.Context, module, game, out string) (meshjobs.BuildResult, error) {
		mu.Lock()
		built = append(built, module)
		mu.Unlock()
		select {
		case <-ctx.Done():
		case <-release:
		}
		return meshjobs.BuildResult{}, errors.New("test build")
	}
	r, err := meshjobs.New(build, "", func(string) bool { return false })
	if err != nil {
		t.Fatal(err)
	}
	r.SetDest(func(module string) string { return filepath.Join(root.Dir(), "out", module) })
	r.Start()
	t.Cleanup(func() { close(release); r.Stop(2 * time.Second) })
	return r, func() []string {
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			mu.Lock()
			n := len(built)
			mu.Unlock()
			if n > 0 {
				break
			}
			time.Sleep(5 * time.Millisecond)
		}
		mu.Lock()
		defer mu.Unlock()
		return append([]string(nil), built...)
	}
}

// TestPrefetchBuildsQueuesThisMatchAtStandard: the early step reads the map from chunk_00 alone,
// queues the match's map mesh then its variant layer at Standard quality through the runner's
// queue, never writes match.json, and a second call joins the queued builds.
func TestPrefetchBuildsQueuesThisMatchAtStandard(t *testing.T) {
	const id = "abc"
	root := earlyBuildFixture(t, id, 1)
	jobs, builtKeys := blockedBuildRunner(t, root)
	h := newServerHandlers(root, "", jobs, weapons.Catalog{}, testLabelCatalog)
	h.prefetchBuilds(context.Background(), id)
	h.prefetchBuilds(context.Background(), id)

	meta, ok := earlyMatches.get(root, id)
	if !ok || meta.MapModule == "" || meta.Build == "" {
		t.Fatalf("early summary = %+v, %v", meta, ok)
	}
	defer earlyMatches.forget(root, id)
	if _, err := root.MatchMeta(id); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("match.json written by the early step: %v", err)
	}
	mapKey := meshjobs.JobKey(meshKeyOf(meta), meshjobs.QualityStandard)
	variantKey := variantJobKey(id, meshjobs.QualityStandard)
	if got := builtKeys(); len(got) != 1 || got[0] != mapKey {
		t.Fatalf("first build = %v, want the map mesh %q", got, mapKey)
	}
	snap := jobs.Snapshot(variantKey)
	if snap.State != meshjobs.StateQueued {
		t.Fatalf("variant layer state = %q, want queued behind the map", snap.State)
	}
	for _, key := range []string{mapKey, variantKey} {
		if strings.Contains(key, "high") {
			t.Fatalf("key %q is not Standard", key)
		}
	}
	if _, queued := jobs.Activity(); len(queued) != 1 {
		t.Fatalf("queued = %v after two calls, want the variant layer once", queued)
	}
}

// TestPrefetchBuildsSkipsWithoutAMapVariant: a match with no map variant gets its map mesh only.
func TestPrefetchBuildsSkipsWithoutAMapVariant(t *testing.T) {
	const id = "abc"
	root := earlyBuildFixture(t, id, 1)
	if err := os.Remove(variantPath(root, id, "map.mvar")); err != nil {
		t.Fatal(err)
	}
	jobs, builtKeys := blockedBuildRunner(t, root)
	h := newServerHandlers(root, "", jobs, weapons.Catalog{}, testLabelCatalog)
	h.prefetchBuilds(context.Background(), id)
	defer earlyMatches.forget(root, id)
	if got := builtKeys(); len(got) != 1 {
		t.Fatalf("builds = %v, want the map mesh only", got)
	}
	if _, queued := jobs.Activity(); len(queued) != 0 {
		t.Fatalf("queued = %v, want none", queued)
	}
}

// TestPrefetchBuildsUnreadableFilmQueuesNothing: a chunk_00 that names no map starts no build and
// leaves no early summary.
func TestPrefetchBuildsUnreadableFilmQueuesNothing(t *testing.T) {
	const id = "abc"
	root := earlyBuildFixture(t, id, 1)
	chunkDir, _ := root.MatchChunksDir(id)
	if err := os.WriteFile(filepath.Join(chunkDir, "chunk_00.bin"), []byte("not a film"), 0o600); err != nil {
		t.Fatal(err)
	}
	jobs, _ := blockedBuildRunner(t, root)
	h := newServerHandlers(root, "", jobs, weapons.Catalog{}, testLabelCatalog)
	h.prefetchBuilds(context.Background(), id)
	if _, ok := earlyMatches.get(root, id); ok {
		t.Fatal("an early summary was kept for an unreadable film")
	}
	if running, queued := jobs.Activity(); running != nil || len(queued) != 0 {
		t.Fatalf("running %v queued %v, want nothing", running, queued)
	}
}

// TestMatchMetaForBuildPrefersTheStoredSummary: the early summary serves a match with no
// match.json; once the decode has saved one, the stored summary is what a build reads.
func TestMatchMetaForBuildPrefersTheStoredSummary(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, err = matchMetaForBuild(root, "abc"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("unknown match: %v", err)
	}
	earlyMatches.put(root, store.Match{MatchID: "abc", MapModule: "early"})
	defer earlyMatches.forget(root, "abc")
	if m, err := matchMetaForBuild(root, "abc"); err != nil || m.MapModule != "early" {
		t.Fatalf("early: %+v, %v", m, err)
	}
	if err = root.SaveMatchMeta("abc", store.Match{MatchID: "abc", MapModule: "stored", ImportedAt: "2026-01-01T00:00:00Z"}); err != nil {
		t.Fatal(err)
	}
	if m, err := matchMetaForBuild(root, "abc"); err != nil || m.MapModule != "stored" {
		t.Fatalf("stored: %+v, %v", m, err)
	}
}

// TestEarlyAndOpenBuildsShareMapAndKey: one match, two paths. The open path reads the summary the
// decode saves from the whole film (the decode's input and report, then matchOfIdentity, as
// buildStored does); the early path reads it from chunk_00 alone. Both name the same map module,
// map key and game build, so both compute the same variant cache key, and a layer cached under that
// key is found by a build of either (the build has no game to read, so a cache miss would fail it).
//
// The repository's minifilm is cut short: its decode refuses it after reading the identity, and
// the report it returns carries the identity read to that point.
func TestEarlyAndOpenBuildsShareMapAndKey(t *testing.T) {
	const id = "fb1a1a72-0000-0000-0000-000000000000"

	openRoot := earlyBuildFixture(t, id, 3)
	_, report, err := build.Build(context.Background(), storedDecodeInput(openRoot, id, importFlags{}))
	if err == nil || !strings.Contains(err.Error(), "decode") {
		t.Fatalf("the cut-short minifilm should be refused by the decode, got %v", err)
	}
	stored := matchOfIdentity(id, report.Identity())
	stored.ImportedAt = "2026-01-01T00:00:00Z"
	if err = openRoot.SaveMatchMeta(id, stored); err != nil {
		t.Fatal(err)
	}
	// What a build of the open path reads is the stored summary, with the map version MatchMeta
	// takes from the stored stats.
	if stored, err = openRoot.MatchMeta(id); err != nil {
		t.Fatal(err)
	}

	earlyRoot := earlyBuildFixture(t, id, 1)
	jobs, _ := blockedBuildRunner(t, earlyRoot)
	h := newServerHandlers(earlyRoot, "", jobs, weapons.Catalog{}, testLabelCatalog)
	h.prefetchBuilds(context.Background(), id)
	defer earlyMatches.forget(earlyRoot, id)
	early, ok := earlyMatches.get(earlyRoot, id)
	if !ok {
		t.Fatal("no early summary")
	}

	if stored.MapModule == "" || stored.Build == "" || stored.MapAssetID == "" {
		t.Fatalf("stored summary is missing identity fields: %+v", stored)
	}
	if early.MapModule != stored.MapModule || early.MapAssetID != stored.MapAssetID || early.Build != stored.Build || early.MapName != stored.MapName {
		t.Fatalf("early summary %+v differs from the stored one %+v", early, stored)
	}
	if meshKeyOf(early) != meshKeyOf(stored) {
		t.Fatalf("map mesh keys differ: %q and %q", meshKeyOf(early), meshKeyOf(stored))
	}

	// The layer's shared cache file is named by the same inputs on both paths. The early path has no
	// match.json: the build reads the early summary (matchMetaForBuild), and the name the open path
	// computes from the stored one is the same.
	storedGLB := variantSharedGLB(openRoot, id, meshjobs.QualityStandard)
	earlyGLB := variantSharedGLB(earlyRoot, id, meshjobs.QualityStandard)
	if storedGLB == "" || filepath.Base(storedGLB) != filepath.Base(earlyGLB) {
		t.Fatalf("variant cache files differ: stored %q, early %q", storedGLB, earlyGLB)
	}
	if strings.HasPrefix(filepath.Base(storedGLB), "mvar-") {
		t.Fatalf("the layer is keyed by its inputs, not by its map version and asset: %q", storedGLB)
	}

	// A layer cached under that name is found by a build of either path (the build has no game to
	// read, so a cache miss would fail it).
	layer := formatGLB(t, mapmesh.BuildFormat, false, map[string]any{mapmesh.VariantRevisionKey: mapmesh.VariantRevision})
	for name, root := range map[string]*store.Root{"open": openRoot, "early": earlyRoot} {
		shared := variantSharedGLB(root, id, meshjobs.QualityStandard)
		if err = root.WriteFile(shared, layer); err != nil {
			t.Fatal(err)
		}
		out := variantPath(root, id, "variant.glb")
		if _, err = buildMatchVariant(context.Background(), root, id, "missing-game", out, meshjobs.QualityStandard); err != nil {
			t.Fatalf("%s build missed the shared cache entry: %v", name, err)
		}
	}
}

// TestForgeMeshMatchFindsAMatchBeingFetched: the world mesh of a Forge map is built from a match on
// it that has its map variant; a match whose decode has not saved match.json yet counts, through its
// early summary, and keys the mesh by the map version the stored stats name, as its stored summary
// will.
func TestForgeMeshMatchFindsAMatchBeingFetched(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	const asset = "a54808fb-9bf5-432a-a3c3-f76cbea944c1"
	if err = root.WriteFile(variantPath(root, "bbbb", "stats-full.json"),
		[]byte(`{"MatchInfo":{"MapVariant":{"AssetId":"`+asset+`","VersionId":"v1"}}}`)); err != nil {
		t.Fatal(err)
	}
	early := root.CompleteMatch(store.Match{MatchID: "bbbb", MapName: "Fortress - Ranked", MapAssetID: asset, MapModule: "fo09_academy"})
	if early.MapAssetVersion != "v1" {
		t.Fatalf("completed summary version = %q, want the stats' v1", early.MapAssetVersion)
	}
	key := meshKeyOf(early)
	if key != forgeMeshKey(asset, "v1") {
		t.Fatalf("early mesh key = %q, want the Forge map version's", key)
	}
	earlyMatches.put(root, early)
	defer earlyMatches.forget(root, "bbbb")
	if _, ok := forgeMeshMatch(root, key); ok {
		t.Fatal("a match without its map variant chosen")
	}
	if err = root.WriteFile(variantPath(root, "bbbb", "map.mvar"), []byte{1}); err != nil {
		t.Fatal(err)
	}
	if m, ok := forgeMeshMatch(root, key); !ok || m.MatchID != "bbbb" {
		t.Fatalf("forge match %+v %v", m, ok)
	}
}

// TestCompleteMatchReadsTheVersionOfTheSameMap: a summary gets the map version only from stats that
// name its own map; other stats, or none, leave it empty, as MatchMeta does for a stored summary.
func TestCompleteMatchReadsTheVersionOfTheSameMap(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if got := root.CompleteMatch(store.Match{MatchID: "cccc", MapAssetID: "asset"}); got.MapAssetVersion != "" {
		t.Fatalf("no stats: version %q", got.MapAssetVersion)
	}
	if err = root.WriteFile(variantPath(root, "cccc", "stats-full.json"), []byte(`{"MatchInfo":{"MapVariant":{"AssetId":"other","VersionId":"v9"}}}`)); err != nil {
		t.Fatal(err)
	}
	if got := root.CompleteMatch(store.Match{MatchID: "cccc", MapAssetID: "asset"}); got.MapAssetVersion != "" {
		t.Fatalf("another map's stats: version %q", got.MapAssetVersion)
	}
	if got := root.CompleteMatch(store.Match{MatchID: "cccc", MapAssetID: "other"}); got.MapAssetVersion != "v9" {
		t.Fatalf("own map's stats: version %q, want v9", got.MapAssetVersion)
	}
}
