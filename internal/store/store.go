// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package store is the standalone's match storage: a plain folder on disk (no database, no
// accounts). A match lives under matches\<id>\ (chunks, the optional manifest and stats,
// the built replay document and a small match.json summary; the matches folder can sit outside
// the data directory, matchesdir.go); a map's geometry lives under maps\<moduleKey>.glb. Paths
// are validated so no match id can escape the match store or the data directory.
package store

import (
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
)

// Root is the data directory and the operations over it.
type Root struct {
	dir     string
	matches string // the match store: <dir>\matches unless configured elsewhere (matchesdir.go)
	idx     *matchIndex
	// unavailable: opened by OpenUnavailable on a match store folder that was not there; cleared
	// by Available once the folder is back. While set, no write goes into the store's path.
	unavailable atomic.Bool
	// lock is the match store's lock (storelock.go): held by this process, or by another
	// install, in which case every write under the store is refused.
	lock storeLockState
}

// OpenUnavailable opens the data directory at dir over a match store folder that is not there
// now (a saved folder on a drive that is not connected): the data directory and maps/ are
// created as usual, the match store never is. The store lists nothing and refuses every write
// under it until Available finds the folder again.
func OpenUnavailable(dir, matchesDir string) (*Root, error) {
	if dir == "" || matchesDir == "" {
		return nil, fmt.Errorf("data directory and match store are required")
	}
	for _, sub := range []string{dir, filepath.Join(dir, "maps")} {
		if err := os.MkdirAll(sub, 0o755); err != nil {
			return nil, fmt.Errorf("create data directory %s: %w", sub, err)
		}
	}
	r := &Root{dir: dir, matches: matchesDir, idx: newMatchIndex()}
	r.unavailable.Store(true)
	return r, nil
}

// Available says whether the match store folder is there. A store opened unavailable checks
// again on each call and stays available once the folder is back (Retry).
func (r *Root) Available() bool {
	if !r.unavailable.Load() {
		return true
	}
	if info, err := os.Stat(r.matches); err == nil && info.IsDir() {
		r.unavailable.Store(false)
		// The folder is back: a server takes its store lock now (or learns another install holds it).
		if r.lock.wanted.Load() {
			if _, err := r.LockStore(0); err != nil {
				slog.Warn("match store lock not taken", "matches", r.matches, "err", err)
			}
		}
		return true
	}
	return false
}

// guardWrite refuses a write under the match store while its folder is not available, so no
// write recreates a store on a drive or path that is not the user's, and while another install
// holds the store's lock (storelock.go).
func (r *Root) guardWrite(path string) error {
	if rel, err := filepath.Rel(r.matches, path); err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return nil // not under the match store
	}
	if r.unavailable.Load() && !r.Available() {
		return fmt.Errorf("%w: %s", ErrStoreUnavailable, r.matches)
	}
	if by := r.LockedBy(); by != nil {
		return &StoreLockedError{Holder: *by}
	}
	return nil
}

// GuardWrite is guardWrite for a caller that changes the store without Root's writers (a
// removal): nil when path may be changed.
func (r *Root) GuardWrite(path string) error { return r.guardWrite(path) }

// New opens the data directory at dir with the match store in its default place,
// <dir>\matches, creating dir (and the matches/ and maps/ subfolders) if absent.
func New(dir string) (*Root, error) {
	return Open(dir, DefaultMatchesDir(dir))
}

// Open opens the data directory at dir with the match store at matchesDir (resolved by
// ResolveMatchesDir; "" is the default <dir>\matches), creating dir, the match store and the
// maps/ subfolder if absent.
func Open(dir, matchesDir string) (*Root, error) {
	if dir == "" {
		return nil, fmt.Errorf("data directory is required")
	}
	if matchesDir == "" {
		matchesDir = DefaultMatchesDir(dir)
	}
	for _, sub := range []string{dir, matchesDir, filepath.Join(dir, "maps")} {
		if err := os.MkdirAll(sub, 0o755); err != nil {
			return nil, fmt.Errorf("create data directory %s: %w", sub, err)
		}
	}
	return &Root{dir: dir, matches: matchesDir, idx: newMatchIndex()}, nil
}

// Dir returns the data directory.
func (r *Root) Dir() string { return r.dir }

// MatchesDir returns the match store: <data>\matches, or the folder IT3D_MATCHES_DIR or
// --matches named.
func (r *Root) MatchesDir() string { return r.matches }

// MapsDir returns the maps/ folder.
func (r *Root) MapsDir() string { return filepath.Join(r.dir, "maps") }

// MatchIDValid says whether id is a legal match id: hex and dashes only (a uuid or its
// short8 form), non-empty. It is the guard that keeps a match id from reaching a file path.
func MatchIDValid(id string) bool {
	if id == "" || len(id) > 64 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		switch {
		case c >= '0' && c <= '9', c >= 'a' && c <= 'f', c >= 'A' && c <= 'F', c == '-':
		default:
			return false
		}
	}
	return true
}

// ModuleKeyValid says whether moduleKey names a map mesh without escaping the data
// directory: non-empty, at most 128 bytes, and free of path separators, a volume colon,
// and NUL. It is looser than a match id (module keys like "sgh_interlock" carry non-hex
// letters) but still refuses any byte that could bend a path.
func ModuleKeyValid(moduleKey string) bool {
	if moduleKey == "" || len(moduleKey) > 128 {
		return false
	}
	for i := 0; i < len(moduleKey); i++ {
		c := moduleKey[i]
		if c == '/' || c == '\\' || c == ':' || c == 0 {
			return false
		}
	}
	return true
}

// matchDir validates id and returns the match's folder (matches\<id>).
func (r *Root) matchDir(id string) (string, error) {
	if !MatchIDValid(id) {
		return "", fmt.Errorf("invalid match id %q (hex and dashes only)", id)
	}
	return filepath.Join(r.MatchesDir(), id), nil
}

// CameraScriptNameValid says whether name is a legal camera script name: lowercase
// [a-z0-9_-], 1 to 64 characters. It is the guard that keeps a script name from reaching a
// file path.
func CameraScriptNameValid(name string) bool {
	if name == "" || len(name) > 64 {
		return false
	}
	for i := 0; i < len(name); i++ {
		c := name[i]
		switch {
		case c >= '0' && c <= '9', c >= 'a' && c <= 'z', c == '_', c == '-':
		default:
			return false
		}
	}
	return true
}

// MatchChunksDir is the match's chunks/ folder.
func (r *Root) MatchChunksDir(id string) (string, error) {
	d, err := r.matchDir(id)
	if err != nil {
		return "", err
	}
	return filepath.Join(d, "chunks"), nil
}

// MatchManifestPath is the match's manifest.json (optional).
func (r *Root) MatchManifestPath(id string) (string, error) {
	d, err := r.matchDir(id)
	if err != nil {
		return "", err
	}
	return filepath.Join(d, "manifest.json"), nil
}

// MatchStatsPath is the match's stats.json (optional).
func (r *Root) MatchStatsPath(id string) (string, error) {
	d, err := r.matchDir(id)
	if err != nil {
		return "", err
	}
	return filepath.Join(d, "stats.json"), nil
}

// DocumentRevision keys a match's derived documents (the replay document, events.json,
// kill-details.json: what a build writes from the stored film) by the decoder revision that
// made them, so two builds with different decoders sharing one match store each keep their own
// file and neither overwrites or rebuilds the other's. The app sets it at startup; "" keeps the
// plain names. The raw inputs (chunks, manifest, stats, customization, game variant, mvar) are
// shared as they are.
var DocumentRevision string

// derivedName is name with the revision before its extension: replay.json.gz becomes
// replay.<rev>.json.gz, events.json becomes events.<rev>.json.
func derivedName(name, rev string) string {
	if rev == "" {
		return name
	}
	base, ext := name, ""
	if i := strings.Index(name, "."); i > 0 {
		base, ext = name[:i], name[i:]
	}
	return base + "." + rev + ext
}

// MatchDocPath is where a derived document of the match is read: this decoder revision's file
// when there is one, else the plain name an earlier build wrote (served as long as it is
// current, never overwritten: writes go to MatchDocWritePath), else, for a match with neither
// replay document, the file of the revision that wrote its newest one (OtherRevision says so of
// the path): a match whose film cannot be decoded again after an update still opens.
func (r *Root) MatchDocPath(id, name string) (string, error) {
	d, err := r.matchDir(id)
	if err != nil {
		return "", err
	}
	plain := filepath.Join(d, name)
	rev := DocumentRevision
	if rev == "" {
		return plain, nil
	}
	if p := filepath.Join(d, derivedName(name, rev)); isThere(p) {
		return p, nil
	}
	if isThere(plain) {
		return plain, nil
	}
	if other := newestOtherRevision(d); other != "" {
		if p := filepath.Join(d, derivedName(name, other)); isThere(p) {
			return p, nil
		}
	}
	return plain, nil
}

func isThere(path string) bool { _, err := os.Stat(path); return err == nil }

// OtherRevision says whether path is a derived document another decoder revision wrote.
func OtherRevision(path string) bool {
	parts := strings.Split(filepath.Base(path), ".")
	return DocumentRevision != "" && len(parts) > 2 && isRevision(parts[1]) && parts[1] != DocumentRevision
}

// isRevision says whether s has the form of a decoder revision: ten hex digits.
func isRevision(s string) bool {
	return len(s) == 10 && strings.Trim(s, "0123456789abcdef") == ""
}

// newestOtherRevision is the decoder revision that wrote the newest replay document in the match
// folder d, "" when this build's own or the plain one is there: a match's documents are read from
// one build's set, never mixed.
func newestOtherRevision(d string) string {
	if isThere(filepath.Join(d, derivedName(ReplayDocName, DocumentRevision))) || isThere(filepath.Join(d, ReplayDocName)) {
		return ""
	}
	entries, err := os.ReadDir(d)
	if err != nil {
		return ""
	}
	var newest time.Time
	found := ""
	for _, e := range entries {
		parts := strings.SplitN(e.Name(), ".", 3)
		if len(parts) != 3 || !isRevision(parts[1]) || parts[0]+"."+parts[2] != ReplayDocName {
			continue
		}
		info, err := e.Info()
		if err != nil || info.Size() == 0 || (found != "" && !info.ModTime().After(newest)) {
			continue
		}
		newest, found = info.ModTime(), parts[1]
	}
	return found
}

// MatchDocWritePath is where this decoder revision writes a derived document of the match.
func (r *Root) MatchDocWritePath(id, name string) (string, error) {
	d, err := r.matchDir(id)
	if err != nil {
		return "", err
	}
	return filepath.Join(d, derivedName(name, DocumentRevision)), nil
}

// ReplayDocName is the replay document's plain name.
const ReplayDocName = "replay.json.gz"

// MatchReplayPath is the match's built document to read (MatchDocPath of replay.json.gz).
func (r *Root) MatchReplayPath(id string) (string, error) {
	return r.MatchDocPath(id, ReplayDocName)
}

// MatchReplayWritePath is where a build writes the match's document (MatchDocWritePath).
func (r *Root) MatchReplayWritePath(id string) (string, error) {
	return r.MatchDocWritePath(id, ReplayDocName)
}

// MatchMetaPath is the match's summary, match.json.
func (r *Root) MatchMetaPath(id string) (string, error) {
	d, err := r.matchDir(id)
	if err != nil {
		return "", err
	}
	return filepath.Join(d, "match.json"), nil
}

// MatchCameraScriptsDir is the match's camera-scripts/ folder (one file per camera script,
// created on first save).
func (r *Root) MatchCameraScriptsDir(id string) (string, error) {
	d, err := r.matchDir(id)
	if err != nil {
		return "", err
	}
	return filepath.Join(d, "camera-scripts"), nil
}

// MatchCameraScriptPath is one of the match's camera scripts:
// matches\<id>\camera-scripts\<name>.json. The name is validated so it cannot escape the
// folder either.
func (r *Root) MatchCameraScriptPath(id, name string) (string, error) {
	d, err := r.MatchCameraScriptsDir(id)
	if err != nil {
		return "", err
	}
	if !CameraScriptNameValid(name) {
		return "", fmt.Errorf("invalid camera script name %q", name)
	}
	return filepath.Join(d, name+".json"), nil
}

// MapCamerasDir is the root's map-cameras/ folder (one file per map, created on first save).
func (r *Root) MapCamerasDir() string {
	return filepath.Join(r.dir, "map-cameras")
}

// MapCameraKeyValid says whether key is a legal map camera key: lowercase [a-z0-9-], 1 to 64
// characters, the same pattern the web client validates against (mapCameras.ts' KEY_RE). It
// is the guard that keeps a map key from reaching a file path.
func MapCameraKeyValid(key string) bool {
	if key == "" || len(key) > 64 {
		return false
	}
	for i := 0; i < len(key); i++ {
		c := key[i]
		switch {
		case c >= '0' && c <= '9', c >= 'a' && c <= 'z', c == '-':
		default:
			return false
		}
	}
	return true
}

// MapCameraPath is the stored camera set for one map: map-cameras\<mapKey>.json. The key is
// validated so it cannot escape the folder.
func (r *Root) MapCameraPath(key string) (string, error) {
	if !MapCameraKeyValid(key) {
		return "", fmt.Errorf("invalid map camera key %q", key)
	}
	return filepath.Join(r.MapCamerasDir(), key+".json"), nil
}

// MatchExportsDir is the match's exports/ folder (one file per exported clip, created on
// first save).
func (r *Root) MatchExportsDir(id string) (string, error) {
	d, err := r.matchDir(id)
	if err != nil {
		return "", err
	}
	return filepath.Join(d, "exports"), nil
}

// MatchExportCameraPath is the camera track of an exported clip, beside it:
// matches\<id>\exports\<name>.camera.json (one sample per file frame, written by the viewer).
func (r *Root) MatchExportCameraPath(id, name string) (string, error) {
	p, err := r.MatchExportPath(id, name)
	if err != nil {
		return "", err
	}
	return strings.TrimSuffix(p, ".mp4") + ".camera.json", nil
}

// MatchExportPath is one of the match's exported clips: matches\<id>\exports\<name>.mp4.
// The name is validated so it cannot escape the folder either.
func (r *Root) MatchExportPath(id, name string) (string, error) {
	d, err := r.MatchExportsDir(id)
	if err != nil {
		return "", err
	}
	if !CameraScriptNameValid(name) {
		return "", fmt.Errorf("invalid export name %q", name)
	}
	return filepath.Join(d, name+".mp4"), nil
}

// MeshPath is a map's geometry file for a texture quality: maps\<moduleKey>.glb for standard,
// maps\<moduleKey>.high.glb for high (a separate file, so a standard build stays valid beside a
// high one). The module key is validated so it cannot escape the data directory either.
func (r *Root) MeshPath(moduleKey string, q meshjobs.Quality) (string, error) {
	if !ModuleKeyValid(moduleKey) {
		return "", fmt.Errorf("invalid map module key %q", moduleKey)
	}
	name := moduleKey + "." + string(q) + ".glb"
	if q == meshjobs.QualityStandard {
		name = moduleKey + ".glb"
	}
	return filepath.Join(r.MapsDir(), name), nil
}

// BVHPath is a map's ray/collision index sidecar for a texture quality, alongside its mesh
// (maps\<moduleKey>.bvh for standard, maps\<moduleKey>.high.bvh for high — the same split as
// MeshPath, since each quality's mesh is a different file with its own geometry order). The
// client (three-mesh-bvh) builds and serializes it; the server only stores and serves the bytes.
func (r *Root) BVHPath(moduleKey string, q meshjobs.Quality) (string, error) {
	if !ModuleKeyValid(moduleKey) {
		return "", fmt.Errorf("invalid map module key %q", moduleKey)
	}
	name := moduleKey + "." + string(q) + ".bvh"
	if q == meshjobs.QualityStandard {
		name = moduleKey + ".bvh"
	}
	return filepath.Join(r.MapsDir(), name), nil
}

// WriteFile writes data to path atomically (a temp file in the same directory, then
// rename), creating parent directories. A crash mid-write never leaves a torn file.
func (r *Root) WriteFile(path string, data []byte) error {
	if err := r.guardWrite(path); err != nil {
		return err
	}
	return WriteFileAtomic(path, data)
}

// WriteFileAtomic is Root.WriteFile for a caller that has no Root (and must not create the
// store's folders just to write one file).
func WriteFileAtomic(path string, data []byte) error { return writeAtomic(path, data, false) }

// WriteOwn is WriteFile for what only the player can make again (WriteFileOwn).
func (r *Root) WriteOwn(path string, data []byte) error {
	if err := r.guardWrite(path); err != nil {
		return err
	}
	return WriteFileOwn(path, data)
}

// WriteFileOwn is WriteFileAtomic for what only the player can make again: favorites, settings, camera
// scripts, the sign-in. The bytes are on the disk before the new file takes the old one's name, so a power
// cut leaves the old file or the new one, never an empty one. What the app makes itself goes through
// WriteFileAtomic: a flush per file would slow a fetch or a build down.
func WriteFileOwn(path string, data []byte) error { return writeAtomic(path, data, true) }

func writeAtomic(path string, data []byte, flush bool) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-"+filepath.Base(path)+"-")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer func() { _ = os.Remove(tmpName) }() // no-op after a successful rename
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if flush {
		if err := tmp.Sync(); err != nil {
			tmp.Close()
			return err
		}
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return renameRetry(tmpName, path)
}

// WriteCopy copies srcFile to dst atomically (a streamed temp file, then rename).
func (r *Root) WriteCopy(dst, srcFile string) error {
	if err := r.guardWrite(dst); err != nil {
		return err
	}
	return WriteCopyAtomic(dst, srcFile)
}

// WriteCopyAtomic is Root.WriteCopy for a caller that has no Root at hand.
func WriteCopyAtomic(dst, srcFile string) error {
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		return err
	}
	src, err := os.Open(srcFile)
	if err != nil {
		return err
	}
	defer src.Close()
	tmp, err := os.CreateTemp(filepath.Dir(dst), ".tmp-"+filepath.Base(dst)+"-")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	defer func() { _ = os.Remove(tmpName) }()
	if _, err := io.Copy(tmp, src); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return renameRetry(tmpName, dst)
}

// WriteStream streams src to path atomically (a temp file in the same directory, then
// rename), creating parent directories. It copies with io.Copy, so a body of hundreds of
// megabytes is never held in memory. Any failure leaves no file behind: the temp is
// removed and the destination is never touched. It returns the number of bytes written.
func (r *Root) WriteStream(path string, src io.Reader) (int64, error) {
	if err := r.guardWrite(path); err != nil {
		return 0, err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return 0, err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tmp-"+filepath.Base(path)+"-")
	if err != nil {
		return 0, err
	}
	tmpName := tmp.Name()
	defer func() { _ = os.Remove(tmpName) }() // no-op after a successful rename
	n, err := io.Copy(tmp, src)
	if err != nil {
		tmp.Close()
		return n, err
	}
	if err := tmp.Close(); err != nil {
		return n, err
	}
	if err := renameRetry(tmpName, path); err != nil {
		return n, err
	}
	return n, nil
}

// ErrNotFound is a match or map absent from the store.
var ErrNotFound = errors.New("not found in store")
