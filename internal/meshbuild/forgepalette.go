// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package meshbuild

import (
	"context"
	"fmt"
	"log/slog"
	"path/filepath"
	"sync"

	"github.com/llampwall/infinite-theater-3d/internal/ekurport"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

var forgePaletteCache struct {
	once   sync.Once
	colors [][3]float64
	err    error
}

func cachedForgeLightingPalette(root string) ([][3]float64, error) {
	forgePaletteCache.once.Do(func() { forgePaletteCache.colors, forgePaletteCache.err = readForgeLightingPalette(root) })
	return forgePaletteCache.colors, forgePaletteCache.err
}

var forgeGoboCache struct {
	once sync.Once
	cat  map[uint32]uint32
	err  error
}

// forgeGobos points the switched-on Forge lights' gobo choices at their `GobS` (himap.GobosForge,
// through forg 00000051's "forge gobo definitions", read once per process), so the world build's
// LitGobos decodes them with the native spot gobos. A variant without a gobo reads nothing; an
// unreadable table leaves the lights without gobos and is never a build error.
func forgeGobos(ctx context.Context, key string, lights []himap.Lumiere, root string) {
	want := false
	for _, l := range lights {
		if l.Forge != nil && l.Forge.Gobo != 0 {
			want = true
			break
		}
	}
	if !want {
		return
	}
	forgeGoboCache.once.Do(func() { forgeGoboCache.cat, forgeGoboCache.err = himap.CatalogueGobosForge(root) })
	if forgeGoboCache.err != nil {
		slog.WarnContext(ctx, "Forge gobo table unreadable, Forge lights drawn without gobos", "map", key, "err", forgeGoboCache.err)
		return
	}
	himap.GobosForge(lights, forgeGoboCache.cat)
}

// readForgeLightingPalette reads forg 00000051, per infinite-library 9852a07,
// SOLVED.md, "Forge sky and atmosphere", continued 2026-11-23.
// INFERRED: lighting palette RGB is linear, like the object palette.
func readForgeLightingPalette(root string) ([][3]float64, error) {
	m, err := himodule.Open(filepath.Join(root, "any", "globals", "globals-rtx-new.module"))
	if err != nil {
		return nil, err
	}
	defer func() { _ = m.Close() }()
	for _, f := range m.Files("forg") {
		if f.GlobalID != 0x51 {
			continue
		}
		raw, err := m.Extract(f)
		if err != nil {
			return nil, err
		}
		tag, err := ekurport.ParseTag(raw)
		if err != nil {
			return nil, err
		}
		r, err := tag.Root()
		if err != nil {
			return nil, err
		}
		count, err := r.U32(0x24 + 0x10)
		if err != nil {
			return nil, err
		}
		block, err := r.Block(0x24, 0x10)
		if err != nil {
			return nil, err
		}
		if uint64(count) != uint64(block.Len()) {
			return nil, fmt.Errorf("lighting palette count %d, block has %d records", count, block.Len())
		}
		colors := make([][3]float64, int(count))
		for i := range colors {
			for j := range colors[i] {
				v, err := block.At(i).F32(4 + j*4)
				if err != nil {
					return nil, err
				}
				colors[i][j] = float64(v)
			}
		}
		return colors, nil
	}
	return nil, fmt.Errorf("forg tag 00000051 not found")
}
