// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"bytes"
	"compress/zlib"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	"github.com/JGtm/halo-infinite-film-decoder/filmcache"
	"github.com/JGtm/halo-infinite-film-decoder/finalise"
	"github.com/llampwall/infinite-theater-3d/internal/haloapi"
	"github.com/llampwall/infinite-theater-3d/internal/haloauth"
	"github.com/llampwall/infinite-theater-3d/internal/refdata"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

func authClient(dir string) *haloauth.Client {
	return haloauth.New(dir, nil, haloauth.DefaultEndpoints)
}
func apiClient(ctx context.Context, dir string) (*haloapi.Client, haloauth.Credentials, error) {
	return apiFor(ctx, authClient(dir))
}

func apiFor(ctx context.Context, auth *haloauth.Client) (*haloapi.Client, haloauth.Credentials, error) {
	t, err := auth.Current(ctx)
	if err != nil {
		return nil, t, err
	}
	return haloapi.New(nil, haloapi.DefaultEndpoints, t.Spartan, t.Clearance), t, nil
}

// publicClientID is this project's own Microsoft app registration (a public client: no
// secret exists). IT3D_CLIENT_ID or --client-id replaces it.
const publicClientID = "d3efe43c-09c8-4f73-a92e-e6883c46acd5"

func defaultClientID() string {
	if id := os.Getenv("IT3D_CLIENT_ID"); id != "" {
		return id
	}
	return publicClientID
}

func runLogin(args []string) error {
	fs := flag.NewFlagSet("login", flag.ContinueOnError)
	id := fs.String("client-id", defaultClientID(), "Microsoft public client ID")
	data := fs.String("data", "", dataDirHelp)
	if err := fs.Parse(args); err != nil {
		return err
	}
	dir, err := dataDirFor(*data)
	if err != nil {
		return err
	}
	t, err := authClient(dir).Login(context.Background(), *id, func(uri, code string) { fmt.Printf("Open %s and enter %s\n", uri, code) })
	if err == nil {
		fmt.Printf("Signed in as %s\n", t.Gamertag)
	}
	return err
}
func runLogout(args []string) error {
	fs := flag.NewFlagSet("logout", flag.ContinueOnError)
	data := fs.String("data", "", dataDirHelp)
	if err := fs.Parse(args); err != nil {
		return err
	}
	dir, err := dataDirFor(*data)
	if err != nil {
		return err
	}
	return authClient(dir).Logout()
}
func runMatches(args []string) error {
	fs := flag.NewFlagSet("matches", flag.ContinueOnError)
	data := fs.String("data", "", dataDirHelp)
	count := fs.Int("count", 10, "number of matches (1-25)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	dir, err := dataDirFor(*data)
	if err != nil {
		return err
	}
	api, t, err := apiClient(context.Background(), dir)
	if err != nil {
		return err
	}
	matches, err := api.Matches(context.Background(), t.XUID, 0, *count)
	if err != nil {
		return err
	}
	return json.NewEncoder(os.Stdout).Encode(matches)
}
func runFetch(args []string) error {
	fs := flag.NewFlagSet("fetch", flag.ContinueOnError)
	data := fs.String("data", "", dataDirHelp)
	matches := fs.String("matches", "", matchesDirHelp)
	id := fs.String("match", "", "match id")
	if err := fs.Parse(args); err != nil {
		return err
	}
	dir, err := dataDirFor(*data)
	if err != nil {
		return err
	}
	root, err := openStore(dir, *matches)
	if err != nil {
		return err
	}
	api, _, err := apiClient(context.Background(), dir)
	if err != nil {
		return err
	}
	ctx := context.Background()
	return fetchMatch(ctx, root, api, *id, nil)
}

type savedChunk struct {
	Index      int    `json:"index"`
	Type       int    `json:"chunk_type"`
	Start      int    `json:"start_ms"`
	Size       int    `json:"size_bytes"`
	RemoteSize int    `json:"remote_size"`
	RemotePath string `json:"remote_path_hash"`
	Digest     string `json:"sha256"`
}
type savedManifest struct {
	Chunks []savedChunk `json:"chunks"`
}
type fetchProgress func(string, int, int)

type fetchOptions struct {
	progress fetchProgress
	build    func(*store.Root, string) error
	// prefetch, when set, runs once the match's chunk_00, stats and map variant are stored and
	// before the other chunks download (the early build step, fetch_prefetch.go). It cannot
	// fail the fetch.
	prefetch func(ctx context.Context, id string)
}

// fetchMatch downloads a match and builds its replay. The build runs in a child process
// (decodechild.go): the decoder's memory guard stops the process it runs in.
func fetchMatch(ctx context.Context, root *store.Root, api *haloapi.Client, id string, progress fetchProgress) error {
	return fetchPipeline(ctx, root, api, id, fetchOptions{
		progress: progress,
		build:    func(root *store.Root, id string) error { return buildStoredInChild(ctx, root, id) },
		prefetch: buildPrefetchFrom(ctx),
	})
}
func fetchPipeline(ctx context.Context, root *store.Root, api *haloapi.Client, id string, opts fetchOptions) error {
	progress := opts.progress
	if !store.MatchIDValid(id) {
		return errors.New("invalid match id")
	}
	if progress == nil {
		progress = func(string, int, int) {}
	}
	// The match data (stats, map variant, armor) is fetched right after chunk_00 is stored: the
	// film's identity names the map, and the builds that only need the map and the variant can
	// start while the other chunks download. A failed data fetch does not stop the download:
	// it is reported after the film, as when the data came last.
	var dataErr error
	dataFetched := false
	fetchData := func() {
		dataErr = fetchArtifacts(ctx, root, api, id)
		dataFetched = true
	}
	total, err := fetchChunks(ctx, root, api, id, progress, func() {
		fetchData()
		if dataErr == nil && opts.prefetch != nil {
			opts.prefetch(ctx, id)
		}
	})
	if err != nil {
		return &fetchStepError{Step: fetchStepFilm, Err: err}
	}
	if !dataFetched { // a film without a chunk_00 in its manifest
		fetchData()
	}
	if dataErr != nil {
		return &fetchStepError{Step: fetchStepMatchData, Err: dataErr}
	}
	progress("building", total, total)
	if err = opts.build(root, id); err != nil {
		return &fetchStepError{Step: fetchStepBuild, Err: err}
	}
	return nil
}

// The steps of a match fetch, in order, as a failure names them.
const (
	fetchStepSignIn    = "sign-in"
	fetchStepFilm      = "film download"
	fetchStepMatchData = "match data download"
	fetchStepBuild     = "replay build"
)

// fetchStepError is a failed fetch: the step that failed and its cause. Its message is what
// the fetch state route reports and the server logs, so it names the step, not just "failed".
type fetchStepError struct {
	Step string
	Err  error
}

func (e *fetchStepError) Error() string { return e.Step + " failed: " + e.Err.Error() }
func (e *fetchStepError) Unwrap() error { return e.Err }

// chunkOrder is the order the film's chunks are downloaded in, as positions in the manifest:
// chunk 0 (the registry, which names the film's build and map) first, the others as the manifest
// lists them. The manifest's own order is not relied on to put chunk 0 first.
func chunkOrder(chunks []haloapi.Chunk) []int {
	order := make([]int, 0, len(chunks))
	for i, ch := range chunks {
		if ch.Index == 0 {
			order = append(order, i)
			break
		}
	}
	for i, ch := range chunks {
		if ch.Index != 0 {
			order = append(order, i)
		}
	}
	return order
}

// fetchChunks stores the film's chunks, chunk 0 first. afterFirst, when not nil, runs once
// chunk 0 is stored and recorded in the saved manifest.
func fetchChunks(ctx context.Context, root *store.Root, api *haloapi.Client, id string, progress fetchProgress, afterFirst func()) (int, error) {
	m, _, err := api.Manifest(ctx, id)
	if err != nil {
		return 0, err
	}
	if len(m.Custom.Chunks) == 0 {
		return 0, &haloapi.FilmUnavailableError{}
	}
	if !finalise.Finalise(m.Custom.Chunks, func(ch haloapi.Chunk) int { return ch.Type }) {
		return 0, errors.New("film is not finalized")
	}
	manifestPath, _ := root.MatchManifestPath(id)
	chunkDir, _ := root.MatchChunksDir(id)
	var saved savedManifest
	if raw, e := os.ReadFile(manifestPath); e == nil {
		_ = json.Unmarshal(raw, &saved)
	}
	old := map[int]savedChunk{}
	for _, ch := range saved.Chunks {
		old[ch.Index] = ch
	}
	saved.Chunks = nil
	done := map[int]savedChunk{} // by position in the manifest
	for n, i := range chunkOrder(m.Custom.Chunks) {
		ch := m.Custom.Chunks[i]
		if ch.Index < 0 || ch.Path == "" {
			return 0, errors.New("invalid film chunk metadata")
		}
		target := filmcache.CheminDuChunk(chunkDir, ch.Index)
		prev, ok := old[ch.Index]
		raw, e := os.ReadFile(target)
		remoteHash := fmt.Sprintf("%x", sha256.Sum256([]byte(ch.Path)))
		valid := ok && e == nil && len(raw) == prev.Size && prev.Size > 0 && prev.RemoteSize == ch.Size && prev.RemotePath == remoteHash && fmt.Sprintf("%x", sha256.Sum256(raw)) == prev.Digest
		if !valid {
			raw, e = api.Chunk(ctx, m.Prefix, ch)
			if e != nil {
				return 0, e
			}
			raw, e = inflateChunk(raw)
			if e != nil {
				return 0, errors.New("invalid compressed film chunk")
			}
			if len(raw) == 0 {
				return 0, errors.New("empty film chunk")
			}
			if e = root.WriteFile(target, raw); e != nil {
				return 0, e
			}
		}
		done[i] = savedChunk{Index: ch.Index, Type: ch.Type, Start: ch.Start, Size: len(raw), RemoteSize: ch.Size, RemotePath: remoteHash, Digest: fmt.Sprintf("%x", sha256.Sum256(raw))}
		// The saved manifest lists the stored chunks in the manifest's order, whatever the
		// order they were downloaded in.
		saved.Chunks = saved.Chunks[:0]
		for pos := range m.Custom.Chunks {
			if c, ok := done[pos]; ok {
				saved.Chunks = append(saved.Chunks, c)
			}
		}
		data, _ := json.Marshal(saved)
		if err = root.WriteFile(manifestPath, data); err != nil {
			return 0, err
		}
		progress("downloading", n+1, len(m.Custom.Chunks))
		if n == 0 && ch.Index == 0 && afterFirst != nil {
			afterFirst()
		}
	}
	return len(m.Custom.Chunks), nil
}
func fetchArtifacts(ctx context.Context, root *store.Root, api *haloapi.Client, id string) error {
	raw, err := api.Stats(ctx, id)
	if err != nil {
		return err
	}
	facts, mapID, mapVersion, _, err := matchFacts(raw)
	if err != nil {
		return errors.New("invalid match stats")
	}
	if facts.GameVariantName == "" {
		facts.GameVariantName = api.ModeName(ctx, raw)
	}
	// A map the identity table does not hold (a community Forge map) is named by the discovery
	// service, for the decode's Forge fallback (build.Input.ForgeMap).
	if _, err := refdata.LookupMapIdentity(mapID); err != nil && mapID != "" {
		facts.MapName = api.MapName(ctx, raw)
	}
	stats, _ := json.Marshal(facts)
	statsPath, _ := root.MatchStatsPath(id)
	if err = root.WriteFile(filepath.Join(filepath.Dir(statsPath), "stats-full.json"), raw); err != nil {
		return err
	}
	if err = root.WriteFile(statsPath, stats); err != nil {
		return err
	}
	if err = fetchContextArtifacts(ctx, root, api, id, raw); err != nil {
		slog.Warn("context metadata fetch failed", "id", id, "err", err)
	}
	if mapID != "" {
		files, e := api.MapFiles(ctx, mapID, mapVersion)
		if e != nil {
			return e
		}
		if e = root.WriteFile(filepath.Join(filepath.Dir(statsPath), "map.mvar"), files.Mvar); e != nil {
			return e
		}
		// A map published on a Forge canvas carries its own baked light probes, which its world
		// mesh draws instead of the canvas's (meshbuild.forgeProbes); optional.
		if files.LightProbesErr != nil {
			slog.Warn("map light probes fetch failed, the canvas's probes stay", "id", id, "map", mapID, "err", files.LightProbesErr)
		} else if files.LightProbes != nil {
			if e = root.WriteFile(filepath.Join(filepath.Dir(statsPath), haloapi.LightProbesFile), files.LightProbes); e != nil {
				return e
			}
		}
		// Its placed Cubemap objects' baked reflection cubes ride beside them; optional too. A map
		// with none gets an empty file, so the backfill does not ask again (hasMatchForgeCubes).
		if files.CubemapsErr != nil {
			slog.Warn("map cubemaps fetch failed, captured probes stay", "id", id, "map", mapID, "err", files.CubemapsErr)
		} else {
			if e = root.WriteFile(filepath.Join(filepath.Dir(statsPath), haloapi.CubemapsFile), files.Cubemaps); e != nil {
				return e
			}
		}
	}
	if e := storeGameVariant(ctx, root, api, filepath.Dir(statsPath), raw); e != nil {
		slog.Warn("game variant fetch failed", "id", id, "err", e)
	}
	for _, p := range facts.Players {
		if p.XUID == "" || strings.Trim(p.XUID, "0123456789") != "" {
			continue
		}
		if e := saveCustomization(ctx, root, api, id, p.XUID); e != nil {
			return e
		}
	}
	return nil
}

// gameVariantManifestFile is a game variant's manifest beside its downloaded files
// (<matchDir>\gamevariant\manifest.json).
type gameVariantManifestFile struct {
	Path string `json:"path"`
	Name string `json:"name"`
	Size int    `json:"size"`
}
type gameVariantManifest struct {
	AssetID string                    `json:"assetId"`
	Version string                    `json:"versionId"`
	Prefix  string                    `json:"prefix"`
	Files   []gameVariantManifestFile `json:"files"`
	// Skipped lists every file the manifest named but was not downloaded (a media file for the
	// UGC game variant; a localization file or anything under a subfolder for the engine game
	// variant), by its full relative path.
	Skipped []string `json:"skipped"`
	// Engine is the linked engine game variant's own entry, in the same shape, present
	// whenever the UGC document named an EngineGameVariantLink, nil otherwise. Error is set
	// instead of Files/Skipped when fetching or storing it failed, so the failure shows in the
	// stored manifest as well as the log.
	Engine *gameVariantManifest `json:"engine,omitempty"`
	Error  string               `json:"error,omitempty"`
}

// writeGameVariantFiles writes a downloaded GameVariantFiles' kept files under dir (a file
// per path, named by its base name, falling back to the full relative path with "/" replaced
// by "_" when two paths share a base name) and returns the manifest entry describing them.
func writeGameVariantFiles(root *store.Root, dir string, files haloapi.GameVariantFiles) (gameVariantManifest, error) {
	m := gameVariantManifest{AssetID: files.AssetID, Version: files.Version, Prefix: files.Prefix, Skipped: files.Skipped}
	seen := map[string]bool{}
	for _, p := range files.Paths {
		data := files.Files[p]
		// The path comes from a manifest another player published: cut at either separator
		// whatever the platform, and write only a name that is a plain local file name.
		name := p[strings.LastIndexAny(p, "/\\")+1:]
		if seen[name] {
			name = strings.NewReplacer("/", "_", "\\", "_").Replace(p)
		}
		if !gameVariantNameSafe(name) {
			slog.Warn("game variant file refused: unsafe name", "asset", files.AssetID, "path", p)
			m.Skipped = append(append([]string(nil), m.Skipped...), p)
			continue
		}
		seen[name] = true
		if err := root.WriteFile(filepath.Join(dir, name), data); err != nil {
			return gameVariantManifest{}, err
		}
		m.Files = append(m.Files, gameVariantManifestFile{Path: p, Name: name, Size: len(data)})
	}
	return m, nil
}

// gameVariantNameSafe says whether name may be written under the game variant folder: a plain
// local file name, with no separator of either kind, no ".." , colon or NUL, and not empty.
func gameVariantNameSafe(name string) bool {
	return name != "" && filepath.IsLocal(name) && !strings.ContainsAny(name, "/\\:\x00") && !strings.Contains(name, "..")
}

// storeGameVariant downloads the match's game variant: the UGC game variant's own files (the
// mode's settings, which decide which item each pad spawns) under <matchDir>\gamevariant\, its
// raw discovery document at gamevariant\ugc-game-variant.json, and, when the document links to
// one (EngineGameVariantLink), the linked engine game variant's raw document
// (gamevariant\engine-game-variant.json) and files (gamevariant\engine\). It is a no-op (nil)
// when the match stats name no game variant asset.
//
// A UGC game variant whose manifest request itself fails (network, decode) returns that error
// with nothing stored. One that decodes but is reported unavailable (no files, an identity or
// version mismatch) still has its raw document stored before the error is returned: a real
// ranked UGC game variant has been seen listing only images, which is not an error here (its
// Paths and Prefix are non-empty), but the shape still needs covering. Any failure fetching or
// storing the linked engine game variant (step 2) is only a warning (slog.Warn) and leaves the
// UGC game variant's own files in place.
func storeGameVariant(ctx context.Context, root *store.Root, api *haloapi.Client, matchDir string, raw []byte) error {
	id, version := gameVariantRef(raw)
	if id == "" {
		return nil
	}
	dir := filepath.Join(matchDir, "gamevariant")
	ugcManifest, err := api.GameVariantManifest(ctx, id, version)
	if len(ugcManifest.Raw) > 0 {
		if werr := root.WriteFile(filepath.Join(dir, "ugc-game-variant.json"), ugcManifest.Raw); werr != nil {
			return werr
		}
	}
	if err != nil {
		return err
	}
	files, err := api.GameVariantFilesFrom(ctx, ugcManifest)
	if err != nil {
		return err
	}
	manifest, err := writeGameVariantFiles(root, dir, files)
	if err != nil {
		return err
	}
	if engineID, engineVersion := haloapi.EngineGameVariantLink(ugcManifest.Raw); engineID != "" {
		// The link always gets an entry in the stored manifest, even on failure (Error set
		// instead of Files/Skipped), so the failure is visible without reading the log.
		entry := gameVariantManifest{AssetID: engineID, Version: engineVersion}
		engineManifest, eerr := api.EngineGameVariantManifest(ctx, engineID, engineVersion)
		if len(engineManifest.Raw) > 0 {
			if werr := root.WriteFile(filepath.Join(dir, "engine-game-variant.json"), engineManifest.Raw); werr != nil {
				slog.Warn("engine game variant document not saved", "id", engineID, "err", werr)
			}
		}
		if engineManifest.AssetID != "" {
			entry.AssetID = engineManifest.AssetID
		}
		if engineManifest.Version != "" {
			entry.Version = engineManifest.Version
		}
		entry.Prefix = engineManifest.Prefix
		switch {
		case eerr != nil:
			slog.Warn("engine game variant unavailable", "id", engineID, "err", eerr)
			entry.Error = eerr.Error()
		default:
			engineFiles, derr := api.EngineGameVariantFilesFrom(ctx, engineManifest)
			if derr != nil {
				slog.Warn("engine game variant files fetch failed", "id", engineID, "err", derr)
				entry.Error = derr.Error()
			} else if written, werr := writeGameVariantFiles(root, filepath.Join(dir, "engine"), engineFiles); werr != nil {
				slog.Warn("engine game variant files not saved", "id", engineID, "err", werr)
				entry.Error = werr.Error()
			} else {
				entry = written
			}
		}
		manifest.Engine = &entry
	}
	data, err := json.Marshal(manifest)
	if err != nil {
		return err
	}
	return root.WriteFile(filepath.Join(dir, "manifest.json"), data)
}

// saveCustomization fetches one player's customization, saves it beside the match
// (customizationPath, read by the spartans route) and caches the armor and weapon
// definitions it names. Online fetches and film imports share it.
func saveCustomization(ctx context.Context, root *store.Root, api *haloapi.Client, id, xuid string) error {
	armor, err := api.Customization(ctx, xuid)
	if err != nil {
		return err
	}
	if err = root.WriteFile(customizationPath(root, id, xuid), armor); err != nil {
		return err
	}
	fetchArmorDefinitions(ctx, root, api, armor)
	fetchWeaponDefinitions(ctx, root, api, armor)
	return nil
}

// gamecmsPath is the shared cache location of one GameCMS inventory file:
// <data>\gamecms\<lowercase inventory path>. A file's content does not change,
// so a saved file is served to every match without an expiry.
func gamecmsPath(root *store.Root, inventoryPath string) string {
	rel := strings.ToLower(strings.Trim(inventoryPath, "/"))
	return filepath.Join(root.Dir(), "gamecms", filepath.FromSlash(rel))
}

// fetchArmorDefinitions saves each definition the player's equipped armor reads
// (the theme file and every item file) once into the shared cache, skipping the
// ones already saved. A definition that cannot be read is logged, not fatal:
// the manifest route lists an unread item as unresolved rather than failing
// the match.
func fetchArmorDefinitions(ctx context.Context, root *store.Root, api *haloapi.Client, customization []byte) {
	c, err := haloapi.DecodeArmorCustomization(customization)
	if err != nil {
		return
	}
	for _, p := range append([]string{c.ThemePath}, haloapi.ArmorItemPaths(c)...) {
		cacheDefinition(ctx, root, api, "armor", p)
	}
}

// fetchWeaponDefinitions saves each definition the player's equipped weapon
// themes read (the theme file and the coating file) once into the shared
// cache, skipping the ones already saved.
func fetchWeaponDefinitions(ctx context.Context, root *store.Root, api *haloapi.Client, customization []byte) {
	cores, err := haloapi.DecodeWeaponCores(customization)
	if err != nil {
		return
	}
	for _, c := range cores {
		for _, p := range haloapi.WeaponItemPaths(&c) {
			cacheDefinition(ctx, root, api, "weapon", p)
		}
	}
}

// cacheDefinition saves one GameCMS inventory file into the shared cache,
// skipping a file already saved. A definition that cannot be read is logged,
// not fatal: the manifest route lists an unread item as unresolved rather
// than failing the match.
func cacheDefinition(ctx context.Context, root *store.Root, api *haloapi.Client, kind, inventoryPath string) {
	if inventoryPath == "" {
		return
	}
	target := gamecmsPath(root, inventoryPath)
	if _, err := os.Stat(target); err == nil {
		return
	} else if !os.IsNotExist(err) {
		slog.Warn("gamecms cache unreadable", "path", inventoryPath, "err", err)
		return
	}
	raw, err := api.ProgressionFile(ctx, inventoryPath)
	if err != nil {
		slog.Warn(kind+" definition unavailable", "path", inventoryPath, "err", err)
		return
	}
	if err := root.WriteFile(target, raw); err != nil {
		slog.Warn(kind+" definition not saved", "path", inventoryPath, "err", err)
	}
}

func inflateChunk(raw []byte) ([]byte, error) {
	reader, err := zlib.NewReader(bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	data, err := io.ReadAll(io.LimitReader(reader, 256<<20+1))
	if err != nil {
		return nil, err
	}
	if len(data) > 256<<20 {
		return nil, errors.New("film chunk too large")
	}
	return data, nil
}
