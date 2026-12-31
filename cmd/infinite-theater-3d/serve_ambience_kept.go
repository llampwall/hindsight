// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_ambience_kept.go — the parsed ambience manifest and the last match's layout, kept between
// requests. A match asks for its map's ambient sounds one file at a time right after it opens (Live
// Fire: over a hundred), and each request looks its file up in the layout: read anew every time, the
// 5.8 MB manifest cost each small file about 64 ms of a processor thread.

import (
	"log/slog"
	"os"
	"path/filepath"
	"sync"

	"github.com/llampwall/infinite-theater-3d/internal/ambience"
)

// fileStamp says which writing of a file was read; the zero value is a file that is not there.
type fileStamp struct {
	path  string
	size  int64
	mtime int64
}

func stampOf(path string) fileStamp {
	info, err := os.Stat(path)
	if err != nil {
		return fileStamp{}
	}
	return fileStamp{path: path, size: info.Size(), mtime: info.ModTime().UnixNano()}
}

// ambienceKept holds one manifest and one layout, each read again when its file changed (the sound
// library was rebuilt, the match's variant replaced). Both are shared by every request that asks:
// nothing may write into them. A request that finds nothing kept reads under the lock, so the others
// wait for that one reading instead of each doing their own.
type ambienceKept struct {
	mu       sync.Mutex
	from     fileStamp
	manifest *ambience.Manifest

	of       ambienceLayoutOf
	layout   ambience.Layout
	layoutOK bool
}

// ambienceLayoutOf is what a kept layout was made from.
type ambienceLayoutOf struct {
	manifest *ambience.Manifest
	module   string
	variant  fileStamp
}

var keptAmbience ambienceKept

// read is ambience.ReadManifest(dir), kept. The stamp is taken before the file is read, so a manifest
// written meanwhile is read again by the next request; a manifest that does not parse is not kept.
func (k *ambienceKept) read(dir string) (*ambience.Manifest, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	from := stampOf(filepath.Join(dir, ambience.ManifestName))
	if k.manifest != nil && from != (fileStamp{}) && from == k.from {
		return k.manifest, nil
	}
	m, err := ambience.ReadManifest(dir)
	if err != nil {
		k.manifest, k.from = nil, fileStamp{}
		return nil, err
	}
	k.manifest, k.from = m, from
	return m, nil
}

// layoutFor is m.VariantLayout(module, the map variant stored at variant), kept. A variant that is not
// there, or that does not decode (logged), gives the map's own layout.
func (k *ambienceKept) layoutFor(m *ambience.Manifest, module, variant, id string) (ambience.Layout, bool) {
	k.mu.Lock()
	defer k.mu.Unlock()
	of := ambienceLayoutOf{manifest: m, module: module, variant: stampOf(variant)}
	if k.of == of {
		return k.layout, k.layoutOK
	}
	mv, readErr := os.ReadFile(variant)
	if readErr != nil {
		mv = nil
	}
	lay, ok, err := m.VariantLayout(module, mv)
	if err != nil {
		slog.Warn("ambience: map variant unreadable, canvas bed", "id", id, "err", err)
	}
	if readErr != nil && of.variant != (fileStamp{}) {
		return lay, ok // there, and not readable just now: the next request tries again
	}
	k.of, k.layout, k.layoutOK = of, lay, ok
	return lay, ok
}
