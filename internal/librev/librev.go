// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package librev is where a built library lives in the data folder. Two builds of the app share one
// data folder, so a library is kept under its own builder's revision, <data>\<name>\r<revision>:
// a build with another number neither reads it nor writes over it.
//
// Libraries built before this lie in <data>\<name> itself, their number in index.json. That old
// folder is read while its number equals the build's own, until the build has made its own; it is
// never written.
package librev

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// IndexFile is every library's index, written last: its presence says the build finished.
const IndexFile = "index.json"

// BuildDir is the folder revision rev of library name is built into: the only one it is written to.
func BuildDir(dataDir, name string, rev int) string {
	return filepath.Join(dataDir, name, fmt.Sprintf("r%d", rev))
}

// Dir is the folder revision rev of library name is read from: its own once built, else the old
// folder when its number is rev exactly, else its own (nothing built yet).
func Dir(dataDir, name string, rev int) string {
	own := BuildDir(dataDir, name, rev)
	if _, err := os.Stat(filepath.Join(own, IndexFile)); err == nil {
		return own
	}
	old := filepath.Join(dataDir, name)
	if n, ok := Number(filepath.Join(old, IndexFile), "schema"); ok && n == rev {
		return old
	}
	return own
}

// File is where file is read from, for a library whose file names name their content: the revision's
// own folder when it is there (files are added to it before, and beside, a full build), else Dir's.
func File(dataDir, name string, rev int, file string) string {
	own := filepath.Join(BuildDir(dataDir, name, rev), file)
	if _, err := os.Stat(own); err == nil {
		return own
	}
	return filepath.Join(Dir(dataDir, name, rev), file)
}

type numberRead struct {
	mod  time.Time
	size int64
	n    int
	ok   bool
}

// numbers keeps each file's number by its path and field, checked against its time and size: Dir runs
// on every file request, and an index is megabytes of JSON.
var numbers sync.Map

// Number is the top-level whole number ield of the JSON file at path, false when the file or the
// field is not there.
func Number(path, field string) (int, bool) {
	info, err := os.Stat(path)
	if err != nil {
		return 0, false
	}
	key := path + "|" + field
	if v, hit := numbers.Load(key); hit {
		if r := v.(numberRead); r.size == info.Size() && r.mod.Equal(info.ModTime()) {
			return r.n, r.ok
		}
	}
	r := numberRead{mod: info.ModTime(), size: info.Size()}
	raw, err := os.ReadFile(path)
	if err != nil {
		return 0, false
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) == nil && fields[field] != nil {
		r.ok = json.Unmarshal(fields[field], &r.n) == nil
	}
	numbers.Store(key, r)
	return r.n, r.ok
}
