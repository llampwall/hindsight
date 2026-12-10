// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package hostserver

// host_remove.go - what the host removes from its data folder to make room. A removal runs while
// no build can start (meshjobs.Runner.Exclusive) and while no other process holds the build lock
// of a key it needs, refuses when a build that reads the files is running, takes the queued
// builds of what it removes out of the queue, deletes only plain files and folders under the data
// folder (a link anywhere on the way refuses the removal), and leaves the registered data a
// rebuild needs unless it is the match itself that is removed. Written by hand: tools/genhostserver
// never touches it.

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/llampwall/infinite-theater-3d/internal/buildlock"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/safefs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// ErrBuilding is a removal's refusal: a build that reads the files to remove is running, in this
// process or in another one that shares the data folder. Nothing was removed.
var ErrBuilding = errors.New("a build that reads these files is running")

// variantJobKeys are the runner keys of a match's variant layer, every quality.
func variantJobKeys(id string) []string {
	var keys []string
	for _, q := range qualities {
		keys = append(keys, variantJobKey(id, q))
	}
	return keys
}

// mapJobKeys are the runner keys of a map's mesh, every quality.
func mapJobKeys(key string) []string {
	if key == "" {
		return nil
	}
	var keys []string
	for _, q := range qualities {
		keys = append(keys, meshjobs.JobKey(key, q))
	}
	return keys
}

// keySet makes a set of keys.
func keySet(lists ...[]string) map[string]bool {
	set := map[string]bool{}
	for _, l := range lists {
		for _, k := range l {
			set[k] = true
		}
	}
	return set
}

// holdKeys takes, without waiting, the cross-process build lock of each key (the lock every
// build runs under, serve_jobs_lock.go) and keeps them until release. ok is false, with nothing
// held, when another holder (a build of this process or another one) has one of them.
func (x *Host) holdKeys(keys map[string]bool) (release func(), ok bool, err error) {
	dir := buildLocksDir(x.h.root)
	sorted := make([]string, 0, len(keys))
	for k := range keys {
		sorted = append(sorted, k)
	}
	sort.Strings(sorted)
	// A context that is already over makes Acquire try once and give up if the lock is held.
	over, cancel := context.WithCancel(context.Background())
	cancel()
	var releases []func()
	releaseAll := func() {
		for _, r := range releases {
			r()
		}
	}
	for _, k := range sorted {
		r, _, err := buildlock.Acquire(over, dir, k)
		if errors.Is(err, context.Canceled) {
			releaseAll()
			return nil, false, nil
		}
		if err != nil {
			releaseAll()
			return nil, false, err
		}
		releases = append(releases, r)
	}
	return releaseAll, true, nil
}

// exclusive runs fn with no build able to start, after taking the queued builds drop selects out
// of the queue; it returns ErrBuilding without doing anything when the running build is one busy
// selects, or when another process holds the build lock of one of them. Those locks are held
// until fn returns, so no process starts one of those builds meanwhile. Without a runner there is
// no build of this process to wait for.
func (x *Host) exclusive(drop, busy map[string]bool, fn func()) error {
	release, ok, err := x.holdKeys(busy)
	if err != nil {
		return err
	}
	if !ok {
		return ErrBuilding
	}
	defer release()
	if x.jobs == nil {
		fn()
		return nil
	}
	if !x.jobs.Exclusive(
		func(queued string) bool { return drop[queued] },
		func(active string) bool { return busy[active] },
		func(string) { fn() }) {
		return ErrBuilding
	}
	return nil
}

// RemoveMatch removes a match: its folder (the registered data and the layer copies in it) and
// the shared cache files of its layers that no other match of the map shares. The map stays. A
// match that is not there frees 0 and is no error. ErrBuilding when a build of the match's layer
// or of its map is running (the map build of a Forge map reads the registered data of one of its
// matches); the match's queued builds leave the queue.
func (x *Host) RemoveMatch(id string) (int64, error) {
	if !store.MatchIDValid(id) {
		return 0, fmt.Errorf("remove match: invalid match id %q", id)
	}
	x.refused.Delete(id)
	root := x.h.root
	meta, err := root.MatchMeta(id)
	if err != nil && !errors.Is(err, store.ErrNotFound) {
		slog.Warn("remove match: summary unreadable, removing the folder anyway", "id", id, "err", err)
	}
	mapKey := ""
	if err == nil {
		mapKey = meshKeyOf(meta)
	}
	siblings, err := x.siblingsOf(id, mapKey)
	if err != nil {
		return 0, err
	}
	layers, maps := variantJobKeys(id), mapJobKeys(mapKey)
	drop := keySet(layers)
	if len(siblings) == 0 {
		// Nothing else of this map is registered: no one wants its queued build.
		drop = keySet(layers, maps)
	}
	var freed int64
	var removeErr error
	if err := x.exclusive(drop, keySet(layers, maps), func() {
		freed, removeErr = x.removeMatchFiles(id, siblings)
	}); err != nil {
		return 0, err
	}
	return freed, removeErr
}

// siblingsOf is the registered matches other than id that are on map key (none when key is "").
func (x *Host) siblingsOf(id, key string) ([]string, error) {
	if key == "" {
		return nil, nil
	}
	all, err := x.registeredMatches()
	if err != nil {
		return nil, err
	}
	var out []string
	for other, meta := range all {
		if other != id && meshKeyOf(meta) == key {
			out = append(out, other)
		}
	}
	return out, nil
}

func (x *Host) removeMatchFiles(id string, siblings []string) (int64, error) {
	root := x.h.root
	dir := filepath.Dir(variantPath(root, id, "match.json"))
	c := confined{dir: root.Dir()}
	if _, err := os.Lstat(dir); errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	if err := c.checkTree(dir, "match folder"); err != nil {
		return 0, err
	}
	// The shared cache files of this match's layers that a sibling's layers are the same as.
	shared := map[string]bool{}
	for _, sid := range siblings {
		for _, file := range x.sharedLayerFiles(sid) {
			shared[filepath.Clean(file)] = true
		}
	}
	var caches []string
	for _, file := range x.sharedLayerFiles(id) {
		if !shared[filepath.Clean(file)] {
			caches = append(caches, file)
		}
	}
	size := treeSize(dir)
	// The summary goes first: whatever else fails, the match no longer reads registered.
	if _, err := c.file(variantPath(root, id, "match.json")); err != nil {
		return 0, err
	}
	if err := safefs.RemoveTree(dir, "match folder"); err != nil {
		return 0, err
	}
	freed := size
	var errs []error
	for _, p := range caches {
		n, err := c.file(p)
		freed += n
		errs = append(errs, err)
	}
	return freed, errors.Join(errs...)
}

// RemoveMap removes a map's built files, every quality, and the layers built for its registered
// matches (the shared cache files and the copies in the match folders). The matches stay
// registered, so the map builds again when asked. A map that is not there frees 0 and is no
// error. ErrBuilding when a build of the map or of one of its matches' layers is running.
func (x *Host) RemoveMap(key string) (int64, error) {
	if !store.ModuleKeyValid(key) {
		return 0, fmt.Errorf("remove map: invalid map key %q", key)
	}
	all, err := x.registeredMatches()
	if err != nil {
		return 0, err
	}
	var ids []string
	jobs := mapJobKeys(key)
	for id, meta := range all {
		if meshKeyOf(meta) == key {
			ids = append(ids, id)
			jobs = append(jobs, variantJobKeys(id)...)
		}
	}
	var freed int64
	var removeErr error
	set := keySet(jobs)
	if err := x.exclusive(set, set, func() { freed, removeErr = x.removeMapFiles(key, ids) }); err != nil {
		return 0, err
	}
	return freed, removeErr
}

func (x *Host) removeMapFiles(key string, ids []string) (int64, error) {
	root := x.h.root
	c := confined{dir: root.Dir()}
	var paths []string
	for _, q := range qualities {
		mesh, err := root.MeshPath(key, q)
		if err != nil {
			return 0, err
		}
		bvh, err := root.BVHPath(key, q)
		if err != nil {
			return 0, err
		}
		paths = append(paths, mesh, bvh)
	}
	for _, id := range ids {
		for _, name := range legacyLayerNames() {
			paths = append(paths, variantPath(root, id, name))
		}
		paths = append(paths, x.sharedLayerFiles(id)...)
	}
	var freed int64
	var errs []error
	done := map[string]bool{}
	for _, p := range paths {
		if p = filepath.Clean(p); done[p] {
			continue // a cache file the map's matches share
		}
		done[p] = true
		n, err := c.file(p)
		freed += n
		errs = append(errs, err)
	}
	return freed, errors.Join(errs...)
}

// treeSize is the bytes of the regular files under dir.
func treeSize(dir string) int64 {
	var total int64
	_ = forEachFile(dir, func(_ string, size int64) { total += size })
	return total
}

// confined deletes plain files under dir and nothing else.
type confined struct{ dir string }

// chain checks that every folder from dir down to path's parent is a plain folder (no symlink,
// no junction), so that path is under dir and not somewhere a link leads.
func (c confined) chain(path string) error {
	rel, err := filepath.Rel(c.dir, filepath.Dir(path))
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
		return fmt.Errorf("refusing to remove %s: outside the data folder", filepath.Base(path))
	}
	cur := c.dir
	if rel == "." {
		return nil
	}
	for _, part := range strings.Split(rel, string(filepath.Separator)) {
		cur = filepath.Join(cur, part)
		info, err := os.Lstat(cur)
		if err != nil {
			return err
		}
		if info.Mode()&(fs.ModeSymlink|fs.ModeIrregular) != 0 || !info.IsDir() {
			return fmt.Errorf("refusing to remove under %s: it is a link", part)
		}
	}
	return nil
}

// file deletes the plain file at path and returns its size. A file that is not there frees 0 and
// is no error; a link or a folder is refused.
func (c confined) file(path string) (int64, error) {
	if err := c.chain(path); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return 0, nil
		}
		return 0, err
	}
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	if !info.Mode().IsRegular() {
		return 0, fmt.Errorf("refusing to remove %s: not a plain file", filepath.Base(path))
	}
	if err := os.Remove(path); err != nil {
		return 0, err
	}
	return info.Size(), nil
}

// checkTree refuses a folder that is, or holds, a link, or whose way from the data folder has one.
func (c confined) checkTree(dir, what string) error {
	if err := c.chain(dir); err != nil {
		return err
	}
	return safefs.CheckTree(dir, what)
}
