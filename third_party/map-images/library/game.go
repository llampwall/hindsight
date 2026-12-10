// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, ported from The Library's game.go
// (infinite-library 85a64c2, 2026-11-22).
package library

// Opening an installed game: finding its `deploy` folder and indexing the tags of its modules
// by GlobalID.
//
// A tag's references do not all point into the module that holds it: the graphs, models and
// customization globals this package reads live across several global modules (`pc/globals`
// for geometry and graphs, `any/globals` for the tags the game shares between platforms). The
// index therefore spans every module given, first come first served.

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

// DeployRootEnv names the environment variable that overrides deploy folder detection.
const DeployRootEnv = "HALO_INFINITE_DEPLOY"

// ErrNoDeployRoot reports that no installation of Halo Infinite was found.
var ErrNoDeployRoot = fmt.Errorf("library: no Halo Infinite installation found "+
	"(set %s, or install the game in one of the known locations)", DeployRootEnv)

// Store folder names.
const (
	steamLibraryDir = "SteamLibrary"
	xboxGamesDir    = "XboxGames"
)

// deploySuffixSteam: the game's install subfolder in a Steam library, for the default library and
// for every extra library.
const deploySuffixSteam = "steamapps" + string(os.PathSeparator) + "common" +
	string(os.PathSeparator) + "Halo Infinite" + string(os.PathSeparator) + "deploy"

// deploySuffixXbox: the game's install subfolder on a drive used by the Xbox app.
const deploySuffixXbox = xboxGamesDir + string(os.PathSeparator) + "Halo Infinite" +
	string(os.PathSeparator) + "Content" + string(os.PathSeparator) + "deploy"

// defaultSteamRoots: default Steam install locations, tried in this order.
var defaultSteamRoots = []string{
	`C:/Program Files (x86)/Steam`,
	`C:/Program Files/Steam`,
}

// Paths of Steam's `libraryfolders.vdf`, relative to a Steam root.
const (
	vdfRelSteamapps = "steamapps" + string(os.PathSeparator) + "libraryfolders.vdf"
	vdfRelConfig    = "config" + string(os.PathSeparator) + "libraryfolders.vdf"
)

// FindDeployRoot returns the `deploy` folder of a Halo Infinite installation.
//
// The environment variable DeployRootEnv wins and is an error when it points at nothing. Without
// it, the first EXISTING folder wins, in this order:
//
//  1. every library declared by the `libraryfolders.vdf` of each default Steam root
//     (candidate `<library>/steamapps/common/Halo Infinite/deploy`);
//  2. every existing drive C..Z, first `<drive>/SteamLibrary/steamapps/common/...`, then
//     `<drive>/XboxGames/Halo Infinite/Content/deploy`;
//  3. the default Steam root of point 1 (same path).
//
// ErrNoDeployRoot when nothing exists.
func FindDeployRoot() (string, error) {
	return searchDeployRoot(os.Getenv, pathExists, os.ReadFile, existingDrives)
}

// searchDeployRoot is the search with its four inputs injected (environment, path existence,
// file reading, existing drives). A path absent from the disk is skipped without error, except
// the environment variable, which declares an installation.
func searchDeployRoot(env func(string) string, exists func(string) bool,
	read func(string) ([]byte, error), drives func() []string) (string, error) {
	if r := strings.TrimSpace(env(DeployRootEnv)); r != "" {
		if !exists(r) {
			return "", fmt.Errorf("library: %s points at %q, which cannot be read", DeployRootEnv, r)
		}
		return r, nil
	}
	candidates := []string{}
	for _, vdf := range vdfPaths() {
		data, _ := read(vdf) // a missing or unreadable file is skipped (no error)
		for _, r := range steamLibraryRoots(data) {
			candidates = append(candidates, filepath.Join(r, deploySuffixSteam))
		}
	}
	for _, drive := range drives() {
		candidates = append(candidates,
			filepath.Join(drive, steamLibraryDir, deploySuffixSteam),
			filepath.Join(drive, deploySuffixXbox),
		)
	}
	candidates = append(candidates, filepath.Join(defaultSteamRoots[0], deploySuffixSteam))
	for _, c := range candidates {
		if exists(c) {
			return c, nil
		}
	}
	return "", ErrNoDeployRoot
}

// vdfPaths returns every `libraryfolders.vdf` path to try, in the order of the default Steam
// roots.
func vdfPaths() []string {
	var paths []string
	for _, root := range defaultSteamRoots {
		paths = append(paths,
			filepath.Join(root, vdfRelSteamapps),
			filepath.Join(root, vdfRelConfig),
		)
	}
	return paths
}

// steamLibraryRoots returns, from a `libraryfolders.vdf`, the roots of the declared libraries,
// deduplicated in declaration order. Tolerant reading: an unreadable byte, a malformed line or an
// empty value is skipped, never an error. Each `"path"  "<value>"` line declares a library; the
// value doubles its backslashes, which are undone.
func steamLibraryRoots(data []byte) []string {
	if len(data) == 0 {
		return nil
	}
	var roots []string
	seen := map[string]bool{}
	for _, line := range strings.Split(string(data), "\n") {
		// Fields are quoted and a value may hold spaces: split on quotes, not on blanks.
		// `"path"  "E:\\My games"` gives 5 pieces.
		parts := strings.Split(strings.TrimSpace(line), `"`)
		if len(parts) != 5 || parts[1] != "path" {
			continue
		}
		root := strings.ReplaceAll(parts[3], `\\`, `\`)
		if root == "" || seen[root] {
			continue
		}
		seen[root] = true
		roots = append(roots, root)
	}
	return roots
}

// pathExists reports whether the path exists (file or folder).
func pathExists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

// existingDrives returns the roots of the existing drives C..Z (`C:\`, `D:\`, ...), in order.
func existingDrives() []string {
	var drives []string
	for c := 'C'; c <= 'Z'; c++ {
		root := string(c) + ":" + string(os.PathSeparator)
		if pathExists(root) {
			drives = append(drives, root)
		}
	}
	return drives
}

// DefaultModules returns the modules Open indexes under a deploy folder, in priority order: the
// top-level modules of `pc/globals` (sorted), then every module under `any/globals` (subfolders
// included, walk order). Map modules are not included; a map's own graphs live in its `any`
// module (`any/levels/multi/<map>/<map>-rtx-new.module`), which OpenModules can add.
func DefaultModules(deployRoot string) ([]string, error) {
	paths, err := filepath.Glob(filepath.Join(deployRoot, "pc", "globals", "*.module"))
	if err != nil {
		return nil, err
	}
	err = filepath.WalkDir(filepath.Join(deployRoot, "any", "globals"), func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() && filepath.Ext(p) == ".module" {
			paths = append(paths, p)
		}
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("library: modules of %s: %w", deployRoot, err)
	}
	if len(paths) == 0 {
		return nil, fmt.Errorf("library: no module under %s", deployRoot)
	}
	return paths, nil
}

// ForgeModules returns the modules of `pc/globals/forge` under a deploy folder, sorted; none is not
// an error. DefaultModules leaves them out. They hold the render models of the Forge objects: on
// the tested build, 3,619 of the 3,621 render models that object models name and the default
// modules lack are in `pc/globals/forge/forge_objects-rtx-new.module`.
func ForgeModules(deployRoot string) ([]string, error) {
	paths, err := filepath.Glob(filepath.Join(deployRoot, "pc", "globals", "forge", "*.module"))
	if err != nil {
		return nil, err
	}
	sort.Strings(paths)
	return paths, nil
}

// moduleIndex resolves a tag GlobalID to the module entry that holds it, over a set of open
// modules.
type moduleIndex struct {
	modules []*himodule.Module
	paths   []string
	byID    map[uint32]indexEntry
}

type indexEntry struct {
	module int
	file   himodule.File
}

// newModuleIndex opens the given modules and indexes their entries by GlobalID. An unreadable
// module is an error: a partial index would silently miss tags.
func newModuleIndex(paths ...string) (*moduleIndex, error) {
	idx := &moduleIndex{byID: map[uint32]indexEntry{}}
	for _, p := range paths {
		m, err := himodule.Open(p)
		if err != nil {
			return nil, errors.Join(fmt.Errorf("library: open %s: %w", p, err), idx.Close())
		}
		i := len(idx.modules)
		idx.modules = append(idx.modules, m)
		idx.paths = append(idx.paths, p)
		for _, f := range m.Files("") {
			// First come, first served: earlier modules take priority over a later homonym.
			if _, dup := idx.byID[f.GlobalID]; !dup {
				idx.byID[f.GlobalID] = indexEntry{module: i, file: f}
			}
		}
	}
	return idx, nil
}

// Close releases the open modules and returns the first error, after trying all of them.
func (idx *moduleIndex) Close() error {
	var first error
	for _, m := range idx.modules {
		if err := m.Close(); err != nil && first == nil {
			first = err
		}
	}
	idx.modules, idx.byID = nil, nil
	return first
}

// Lookup reports whether a GlobalID is known, its group, and the module it comes from.
func (idx *moduleIndex) Lookup(id uint32) (group, module string, ok bool) {
	e, ok := idx.byID[id]
	if !ok {
		return "", "", false
	}
	return e.file.Group, idx.paths[e.module], true
}

// Extract returns the decompressed bytes of a GlobalID's tag.
func (idx *moduleIndex) Extract(id uint32) ([]byte, error) {
	e, ok := idx.byID[id]
	if !ok {
		return nil, fmt.Errorf("library: GlobalID %#x absent from the %d indexed modules", id, len(idx.modules))
	}
	return idx.modules[e.module].Extract(e.file)
}

// extractWithResources returns the bytes of a GlobalID's tag AND its resource blob. They go
// together: the tag only holds descriptors, whose offsets designate bytes of the blob.
func (idx *moduleIndex) extractWithResources(id uint32) (tag, blob []byte, err error) {
	e, ok := idx.byID[id]
	if !ok {
		return nil, nil, fmt.Errorf("library: GlobalID %#x absent from the %d indexed modules", id, len(idx.modules))
	}
	m := idx.modules[e.module]
	if tag, err = m.Extract(e.file); err != nil {
		return nil, nil, err
	}
	if blob, err = m.ResourceBlob(e.file); err != nil {
		return nil, nil, err
	}
	return tag, blob, nil
}

// entriesOfGroup returns the GlobalIDs of every indexed tag of a group, in no guaranteed order.
func (idx *moduleIndex) entriesOfGroup(group string) []uint32 {
	var out []uint32
	for id, e := range idx.byID {
		if e.file.Group == group {
			out = append(out, id)
		}
	}
	return out
}

// Game is an open set of game modules.
type Game struct {
	idx *moduleIndex
	obj objectIndex
	typ typeWords
}

// Open indexes the default modules (DefaultModules) of the deploy folder `deployRoot`; an empty
// `deployRoot` is found with FindDeployRoot.
func Open(deployRoot string) (*Game, error) {
	if deployRoot == "" {
		r, err := FindDeployRoot()
		if err != nil {
			return nil, err
		}
		deployRoot = r
	}
	paths, err := DefaultModules(deployRoot)
	if err != nil {
		return nil, err
	}
	return OpenModules(paths...)
}

// OpenModules indexes the given module files; earlier paths take priority when two modules
// hold the same GlobalID.
func OpenModules(paths ...string) (*Game, error) {
	idx, err := newModuleIndex(paths...)
	if err != nil {
		return nil, err
	}
	return &Game{idx: idx}, nil
}

// Close releases the modules.
func (gm *Game) Close() error { return gm.idx.Close() }

// Lookup reports whether the tag `id` is indexed, its group (four characters, such as "jmad") and
// the module file that holds it.
func (gm *Game) Lookup(id uint32) (group, module string, ok bool) { return gm.idx.Lookup(id) }

// Extract returns the decompressed bytes of the tag `id`.
func (gm *Game) Extract(id uint32) ([]byte, error) { return gm.idx.Extract(id) }

// LOCAL-CHANGE (onyx): ResourceBlob and FirstResourceBlob are not ported (no resource reads here).

// Tags returns the GlobalIDs of every indexed tag of `group`, sorted.
func (gm *Game) Tags(group string) []uint32 {
	ids := gm.idx.entriesOfGroup(group)
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	return ids
}

// LOCAL-CHANGE (onyx): the graph and skeleton readers are not ported (no animation decode here).
