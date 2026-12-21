// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package emblems draws a Halo Infinite player's square emblem and nameplate (the wide card,
// about 5.33:1, behind the gamertag) from the game files: the `embl` tag's emblem records and
// palettes, each record's `vart` vector art, and the palettes' `mwsw` swatch colors.
//
// Ported from the Library (the infinite-library repo's emblem.go, emblem_raster.go,
// emblem_nameplate.go, internal\viewer\server_armor_nameplate_game.go), whose renders matched
// Waypoint's own images (its TestNameplateSpade).
package emblems

import (
	"bytes"
	"errors"
	"fmt"
	"image/png"
	"math"
	"sync"
)

// ErrNotFound is returned when the game knows no such emblem, the table pairs no nameplate with a
// square emblem, or the palette is unknown.
var ErrNotFound = errors.New("emblems: not found")

// TagSource reads the installed game's tags; weaponicons.TagReader is one.
type TagSource interface {
	// IDs returns the ids of the tags of a group.
	IDs(group string) []uint32
	// Group returns the group of a tag id, "" when absent.
	Group(id uint32) string
	// Tag returns the decompressed bytes of a tag.
	Tag(id uint32) ([]byte, error)
}

// Drawer draws emblems and nameplates. The `embl` tag and the table are read once, on first use;
// it is safe for concurrent use.
type Drawer struct {
	src TagSource

	once    sync.Once
	list    *emblemList
	table   map[uint32]uint32
	loadErr error

	mu      sync.Mutex // serializes tag reads and guards the caches below
	arts    map[uint32]*vectorArt
	swatchC map[[2]uint32][3]float32
}

// NewDrawer returns a Drawer over the game's tags. Nothing is read until the first draw.
func NewDrawer(src TagSource) *Drawer {
	return &Drawer{src: src, arts: map[uint32]*vectorArt{}, swatchC: map[[2]uint32][3]float32{}}
}

// load reads the `embl` tag and the nameplate table once.
func (d *Drawer) load() error {
	d.once.Do(func() {
		d.table, d.loadErr = parseNameplateTable(nameplateTableText)
		if d.loadErr != nil {
			return
		}
		ids := d.src.IDs(GroupEmblemList)
		if len(ids) == 0 {
			d.loadErr = fmt.Errorf("emblems: no %q tag in the game files", GroupEmblemList)
			return
		}
		d.mu.Lock()
		tag, err := d.src.Tag(ids[0])
		d.mu.Unlock()
		if err != nil {
			d.loadErr = fmt.Errorf("emblems: embl %08x: %w", ids[0], err)
			return
		}
		d.list, d.loadErr = readEmblemList(tag)
	})
	return d.loadErr
}

// NameplateKey returns the nameplate record paired with a square emblem key.
func (d *Drawer) NameplateKey(theme uint32) (uint32, bool) {
	if d.load() != nil {
		return 0, false
	}
	k, ok := d.table[theme]
	return k, ok
}

// NameplateInfo says whether the game files can draw the nameplate of the square emblem theme in
// the palette (a paired nameplate record whose vector art decodes, and a palette whose swatches
// read), with the palette's gamertag color as "#rrggbb". It decodes the art (cached for the draw)
// but rasterizes nothing, so a list of players can ask it for each one, and a true answer means
// Nameplate draws it.
func (d *Drawer) NameplateInfo(theme, palette uint32) (textColor string, ok bool) {
	if d.load() != nil {
		return "", false
	}
	key, ok := d.table[theme]
	if !ok {
		return "", false
	}
	_, p, _, err := d.artAndColors(key, palette)
	if err != nil {
		return "", false
	}
	return hexSRGB(p.text), true
}

// Nameplate draws the nameplate of the square emblem theme (an emblem item's ThemeName) in the
// palette (its ConfigurationId), height pixels high and round(height x the art's aspect) wide,
// with a transparent background. textColor is the palette's gamertag color as "#rrggbb".
func (d *Drawer) Nameplate(theme, palette uint32, height int) (pngBytes []byte, textColor string, err error) {
	if height <= 0 || height > 4096 {
		return nil, "", fmt.Errorf("emblems: nameplate height %d", height)
	}
	if err := d.load(); err != nil {
		return nil, "", err
	}
	key, ok := d.table[theme]
	if !ok {
		return nil, "", fmt.Errorf("%w: no nameplate paired with emblem %08x", ErrNotFound, theme)
	}
	art, p, colors, err := d.artAndColors(key, palette)
	if err != nil {
		return nil, "", err
	}
	if !(art.width > 0) || math.IsInf(float64(art.width), 0) || art.width > 64 {
		return nil, "", fmt.Errorf("emblems: nameplate %08x width %v", key, art.width)
	}
	w := int(math.Round(float64(height) * float64(art.width)))
	img, err := renderRect(art, colors, w, height)
	if err != nil {
		return nil, "", err
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		return nil, "", err
	}
	return buf.Bytes(), hexSRGB(p.text), nil
}

// Emblem draws the square emblem theme in the palette, size x size pixels, transparent background.
func (d *Drawer) Emblem(theme, palette uint32, size int) ([]byte, error) {
	if size <= 0 || size > 4096 {
		return nil, fmt.Errorf("emblems: emblem size %d", size)
	}
	if err := d.load(); err != nil {
		return nil, err
	}
	art, _, colors, err := d.artAndColors(theme, palette)
	if err != nil {
		return nil, err
	}
	img, err := renderRect(art, colors, size, size)
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// artAndColors reads the vector art of the record key and the linear colors of the palette.
func (d *Drawer) artAndColors(key, paletteID uint32) (*vectorArt, palette, [][3]float32, error) {
	e, ok := d.list.emblems[key]
	if !ok || e.vectorArt == 0 {
		return nil, palette{}, nil, fmt.Errorf("%w: no emblem record %08x with vector art", ErrNotFound, key)
	}
	p, ok := d.list.palettes[paletteID]
	if !ok {
		return nil, palette{}, nil, fmt.Errorf("%w: no emblem palette %08x", ErrNotFound, paletteID)
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	art, err := d.vectorArtLocked(e.vectorArt)
	if err != nil {
		return nil, palette{}, nil, err
	}
	colors := make([][3]float32, len(p.slots))
	for i, s := range p.slots {
		if s.swatch == 0 {
			colors[i] = noColor
			continue
		}
		c, err := d.swatchTopLocked(s.swatch, s.variant)
		if err != nil {
			return nil, palette{}, nil, fmt.Errorf("emblems: palette %08x slot %d: %w", paletteID, i, err)
		}
		colors[i] = c
	}
	return art, p, colors, nil
}

// vectorArtLocked reads (once) the `vart` tag id. d.mu is held.
func (d *Drawer) vectorArtLocked(id uint32) (*vectorArt, error) {
	if a, ok := d.arts[id]; ok {
		return a, nil
	}
	if g := d.src.Group(id); g != GroupVectorArt {
		return nil, fmt.Errorf("%w: %08x is not a %q tag (%q)", ErrNotFound, id, GroupVectorArt, g)
	}
	tag, err := d.src.Tag(id)
	if err != nil {
		return nil, fmt.Errorf("emblems: vart %08x: %w", id, err)
	}
	a, err := readVectorArt(tag)
	if err != nil {
		return nil, err
	}
	d.arts[id] = a
	return a, nil
}

// swatchTopLocked reads (once) the top color of a swatch's color variant. d.mu is held.
func (d *Drawer) swatchTopLocked(swatch, variant uint32) ([3]float32, error) {
	k := [2]uint32{swatch, variant}
	if c, ok := d.swatchC[k]; ok {
		return c, nil
	}
	if g := d.src.Group(swatch); g != GroupMaterialSwatch {
		return [3]float32{}, fmt.Errorf("swatch %08x is not a %q tag (%q)", swatch, GroupMaterialSwatch, g)
	}
	tag, err := d.src.Tag(swatch)
	if err != nil {
		return [3]float32{}, fmt.Errorf("swatch %08x: %w", swatch, err)
	}
	c, err := readSwatchVariantTop(tag, variant)
	if err != nil {
		return [3]float32{}, fmt.Errorf("swatch %08x: %w", swatch, err)
	}
	d.swatchC[k] = c
	return c, nil
}
