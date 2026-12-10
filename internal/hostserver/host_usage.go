// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package hostserver

// host_usage.go - how much room the host's data folder takes, told apart by what holds it: the
// built maps, the variant layers (the shared cache and the copies the oldest layout kept in each
// match folder), the one-time libraries, and the rest. Reads only; nothing here changes a file.
// Written by hand: tools/genhostserver never touches it.

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// Usage is the room the host's data folder takes, in bytes.
type Usage struct {
	// Libraries is the one-time libraries (weapons, first-person view, armor pieces, coatings
	// export), which the host never removes.
	Libraries int64
	// Maps has one entry per map that has a built file or a registered match, by map key.
	Maps []MapUsage
	// Other is everything else under the folder: shared definitions the registrations fetched,
	// files no registered match or built map owns, temporary files, the lock files.
	Other int64
}

// MapUsage is one map's share.
type MapUsage struct {
	// MapKey is the map's key in the scene's folder (meshKeyOf of its matches).
	MapKey string
	// Bytes is MapBytes plus everything the registered matches of the map take, their layers'
	// shared cache files included.
	Bytes int64
	// MapBytes is the map's own files: its mesh and ray index, every quality.
	MapBytes int64
	// LayerBytes is the variant layers of the map's matches (every quality, ray indexes
	// included): the shared cache files they read and the copies in the match folders. It is
	// part of Bytes.
	LayerBytes int64
	// MatchIDs are the registered matches of the map, sorted.
	MatchIDs []string
}

// libraryFolders are the folders of the data folder the one-time libraries fill. A library moved
// aside for its rebuild keeps its name with staleSuffix.
var libraryFolders = map[string]bool{
	"weapons": true, "first-person": true, "spartan-pieces": true, "assets": true, "ekur": true, "tools": true,
}

// qualities are the two texture qualities a build can be asked in.
var qualities = []meshjobs.Quality{meshjobs.QualityStandard, meshjobs.QualityHigh}

// legacyLayerNames are the names, in a match folder, of the files a variant layer's builds wrote
// there before the shared cache (variantLayerFiles).
func legacyLayerNames() []string {
	var names []string
	for _, q := range qualities {
		names = append(names, variantGLBName(q), variantBVHName(q))
	}
	return names
}

// mapFileKey is the map key a file of maps/ belongs to: its name without the quality and the
// extension. ok is false for a name that is not a map's mesh or ray index.
func mapFileKey(name string) (key string, ok bool) {
	for _, suffix := range []string{".high.glb", ".high.bvh", ".glb", ".bvh"} {
		if key, found := strings.CutSuffix(name, suffix); found {
			return key, store.ModuleKeyValid(key)
		}
	}
	return "", false
}

// registeredMatches is the matches the host knows (those with a summary), by id.
func (x *Host) registeredMatches() (map[string]store.Match, error) {
	ms, err := x.h.root.ListMatches()
	if err != nil {
		return nil, err
	}
	out := make(map[string]store.Match, len(ms))
	for _, m := range ms {
		out[m.MatchID] = m
	}
	return out, nil
}

// sharedLayerFiles are the files of the shared cache a match's layers have: for each quality
// whose cache key can be formed, the layer and its ray index.
func (x *Host) sharedLayerFiles(id string) []string {
	var files []string
	for _, q := range qualities {
		if glb := variantSharedGLB(x.h.root, id, q); glb != "" {
			files = append(files, glb, strings.TrimSuffix(glb, ".glb")+".bvh")
		}
	}
	return files
}

// Usage measures the data folder. A file is counted once, under the first of: a built map, a
// registered match (its whole folder, the layer copies apart), a shared cache file of a
// registered match's layer, a library folder; the rest is Other.
func (x *Host) Usage() (Usage, error) {
	root := x.h.root
	matches, err := x.registeredMatches()
	if err != nil {
		return Usage{}, err
	}
	var u Usage
	byKey := map[string]*MapUsage{}
	mapOf := func(key string) *MapUsage {
		if byKey[key] == nil {
			byKey[key] = &MapUsage{MapKey: key}
		}
		return byKey[key]
	}
	cacheOwner := map[string]string{}
	for id, meta := range matches {
		key := meshKeyOf(meta)
		if key == "" {
			continue
		}
		m := mapOf(key)
		m.MatchIDs = append(m.MatchIDs, id)
		for _, file := range x.sharedLayerFiles(id) {
			cacheOwner[filepath.Clean(file)] = key
		}
	}
	entries, err := os.ReadDir(root.Dir())
	if err != nil {
		return Usage{}, err
	}
	for _, e := range entries {
		path := filepath.Join(root.Dir(), e.Name())
		switch name := e.Name(); {
		case !e.IsDir():
			u.Other += sizeOfEntry(e)
		case name == "maps":
			err = forEachFile(path, func(file string, size int64) {
				if key, ok := mapFileKey(filepath.Base(file)); ok {
					m := mapOf(key)
					m.MapBytes += size
					m.Bytes += size
					return
				}
				u.Other += size
			})
		case name == "matches":
			err = usageOfMatches(path, matches, &u, mapOf)
		case name == "variant-cache":
			err = forEachFile(path, func(file string, size int64) {
				if key, ok := cacheOwner[filepath.Clean(file)]; ok {
					m := mapOf(key)
					m.LayerBytes += size
					m.Bytes += size
					return
				}
				u.Other += size
			})
		case libraryFolders[strings.TrimSuffix(name, staleSuffix)]:
			err = forEachFile(path, func(_ string, size int64) { u.Libraries += size })
		default:
			err = forEachFile(path, func(_ string, size int64) { u.Other += size })
		}
		if err != nil {
			return Usage{}, err
		}
	}
	for _, m := range byKey {
		sort.Strings(m.MatchIDs)
		u.Maps = append(u.Maps, *m)
	}
	sort.Slice(u.Maps, func(i, j int) bool { return u.Maps[i].MapKey < u.Maps[j].MapKey })
	return u, nil
}

// usageOfMatches adds each match folder of dir: to its map when the match is registered, to Other
// when not.
func usageOfMatches(dir string, matches map[string]store.Match, u *Usage, mapOf func(string) *MapUsage) error {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	layerNames := map[string]bool{}
	for _, n := range legacyLayerNames() {
		layerNames[n] = true
	}
	for _, e := range entries {
		if !e.IsDir() {
			u.Other += sizeOfEntry(e)
			continue
		}
		var total, layers int64
		folder := filepath.Join(dir, e.Name())
		err := forEachFile(folder, func(file string, size int64) {
			total += size
			if filepath.Dir(file) == folder && layerNames[filepath.Base(file)] {
				layers += size
			}
		})
		if err != nil {
			return err
		}
		key := ""
		if meta, registered := matches[e.Name()]; registered {
			key = meshKeyOf(meta)
		}
		if key == "" {
			u.Other += total
			continue
		}
		m := mapOf(key)
		m.Bytes += total
		m.LayerBytes += layers
	}
	return nil
}

// sizeOfEntry is the size of a directory entry that is a regular file, 0 for any other kind
// (a link is never followed).
func sizeOfEntry(e fs.DirEntry) int64 {
	if !e.Type().IsRegular() {
		return 0
	}
	info, err := e.Info()
	if err != nil {
		return 0
	}
	return info.Size()
}

// forEachFile calls fn with each regular file under dir and its size. A link is neither followed
// nor counted; a file that goes away during the walk (a build renaming a temporary file) is
// skipped; any other error stops the walk.
func forEachFile(dir string, fn func(path string, size int64)) error {
	return filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				return nil
			}
			return err
		}
		if d.Type().IsRegular() {
			if info, err := d.Info(); err == nil {
				fn(path, info.Size())
			}
		}
		return nil
	})
}
