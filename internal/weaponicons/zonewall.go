// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// zonewall.go — the zone walls' bitmaps, for the 3D viewer's walls: the King of the Hill wall's
// four and the Strongholds wall's three.
//
// Source: infinite-library docs/research/zone-walls-and-objectives.md (CONFIRMED there):
//   - "The King of the Hill wall": the KOTH Capture Zone object (bloc 01a46de6) draws its boundary
//     with `mat ddf152c1` (cylinder, shader 386fc1fb) and `mat 1fecdb71` (box, shader e6e56090);
//     both bind pattern_tex = bitm 05a50b05 (the diamond-and-stem shapes), dissolvetex = 3020a36b,
//     scan_t = f7a9bdee and band_tex = 84efa9e8 (reflection_map is unused by the color pass).
//   - "The Strongholds wall": the Stronghold Capture Zone object (bloc f95a2c76) draws with
//     `mat 40970501` (cylinder, shader 4b0b3c94) and `mat 03abdcd4` (box, shader 70d62c7e); both
//     bind boundrymask = bitm 9faaa92b (B8G8R8A8), dissolvetex = 48db3689 and worldpatterntex =
//     b527d70c (`libtool material 40970501 -json`: Textures at $Globals bytes 32, 76 and 160;
//     03abdcd4: the same three at 20, 60 and 144). reflection_map (bb8c77a7) is unused by the
//     color pass.
// The tag ids are pinned here as the HUD's are.
//
// Each bitmap is written as decoded (every channel kept), and the set's index says, per texture,
// its file and whether the tag's `curve` is sRGB (5: the game samples it through an sRGB view, so
// the viewer uploads it as sRGB and reads linear values; any other curve is uploaded as plain
// data). The material constants are not read here (the viewer carries them, citing the
// materials).

package weaponicons

import (
	"context"
	"encoding/json"
	"fmt"
	"image"
	"os"
	"path/filepath"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/bitmapdecode"
)

// zoneWallIndexFile is the hill wall's index in the HUD set's folder; it is written last, so its
// presence says the four bitmaps are there (HudSetReady).
const zoneWallIndexFile = "zone-wall.json"

// strongholdWallIndexFile is the Strongholds wall's index, written after its three bitmaps.
const strongholdWallIndexFile = "stronghold-wall.json"

// zoneWallTexture is one texture slot of a wall's materials and the bitmap bound to it.
type zoneWallTexture struct {
	Role string // the material's parameter name
	Stem string // the file written, without .png
	Tag  uint32
}

// zoneWallSet is one wall: its index file, its two materials and the slots its color pass reads.
type zoneWallSet struct {
	Name      string
	IndexFile string
	Materials map[string]string
	Textures  []zoneWallTexture
}

// hillWallSet: the KOTH Capture Zone's wall (zone-walls-and-objectives.md, "The King of the Hill wall").
var hillWallSet = zoneWallSet{
	Name:      "hill wall",
	IndexFile: zoneWallIndexFile,
	Materials: map[string]string{"cylinder": "ddf152c1", "box": "1fecdb71"},
	Textures: []zoneWallTexture{
		{Role: "pattern_tex", Stem: "ZoneWall-pattern", Tag: 0x05a50b05},
		{Role: "dissolvetex", Stem: "ZoneWall-dissolve", Tag: 0x3020a36b},
		{Role: "scan_t", Stem: "ZoneWall-scan", Tag: 0xf7a9bdee},
		{Role: "band_tex", Stem: "ZoneWall-band", Tag: 0x84efa9e8},
	},
}

// strongholdWallSet: the Stronghold Capture Zone's wall (zone-walls-and-objectives.md, "The
// Strongholds wall").
var strongholdWallSet = zoneWallSet{
	Name:      "stronghold wall",
	IndexFile: strongholdWallIndexFile,
	Materials: map[string]string{"cylinder": "40970501", "box": "03abdcd4"},
	Textures: []zoneWallTexture{
		{Role: "boundrymask", Stem: "StrongholdWall-boundary", Tag: 0x9faaa92b},
		{Role: "dissolvetex", Stem: "StrongholdWall-dissolve", Tag: 0x48db3689},
		{Role: "worldpatterntex", Stem: "StrongholdWall-pattern", Tag: 0xb527d70c},
	},
}

// zoneWallSets are the walls the HUD build writes.
var zoneWallSets = []zoneWallSet{hillWallSet, strongholdWallSet}

// zoneWallStems are the PNG stems the walls write (HudFileNames serves them).
func zoneWallStems() []string {
	var out []string
	for _, s := range zoneWallSets {
		for _, t := range s.Textures {
			out = append(out, t.Stem)
		}
	}
	return out
}

// ZoneWallTexture is one entry of a wall's index.
type ZoneWallTexture struct {
	File string `json:"file"`
	// Tag is the bitmap's tag id (hex).
	Tag string `json:"tag"`
	// SRGB: the bitmap's curve is sRGB (5): the viewer uploads it as sRGB, as the game samples it.
	SRGB   bool   `json:"srgb"`
	Curve  int    `json:"curve"`
	Width  int    `json:"width"`
	Height int    `json:"height"`
	Format string `json:"format"`
}

// ZoneWallIndex is a wall's index (zone-wall.json, stronghold-wall.json): the textures by the
// materials' parameter names, and the two materials they come from.
type ZoneWallIndex struct {
	Materials map[string]string          `json:"materials"`
	Textures  map[string]ZoneWallTexture `json:"textures"`
}

// zoneWallBitmap is one decoded bitmap and what its header says.
type zoneWallBitmap struct {
	img    *image.NRGBA
	curve  int
	format string
}

// writeZoneWall writes each decoded bitmap of `got` (by role, every role of the set required) as
// its PNG into out, then the set's index. It returns the files written and their bytes.
func writeZoneWall(out string, set zoneWallSet, got map[string]zoneWallBitmap) (written, bytes int, err error) {
	ix := ZoneWallIndex{Materials: set.Materials, Textures: map[string]ZoneWallTexture{}}
	for _, t := range set.Textures {
		b, ok := got[t.Role]
		if !ok || b.img == nil {
			return written, bytes, fmt.Errorf("%s: %s (bitm %08x) not decoded", set.Name, t.Role, t.Tag)
		}
		n, sz, err := writeHudFile(out, t.Stem+".png", b.img)
		if err != nil {
			return written, bytes, err
		}
		written += n
		bytes += sz
		r := b.img.Bounds()
		ix.Textures[t.Role] = ZoneWallTexture{
			File: t.Stem + ".png", Tag: fmt.Sprintf("%08x", t.Tag), SRGB: b.curve == bitmCurveSRGB, Curve: b.curve,
			Width: r.Dx(), Height: r.Dy(), Format: b.format,
		}
	}
	raw, err := json.MarshalIndent(ix, "", "  ")
	if err != nil {
		return written, bytes, err
	}
	raw = append(raw, '\n')
	if err := os.WriteFile(filepath.Join(out, set.IndexFile), raw, 0o600); err != nil {
		return written, bytes, fmt.Errorf("write %s: %w", set.IndexFile, err)
	}
	return written + 1, bytes + len(raw), nil
}

// buildZoneWall decodes every wall's bitmaps from the install (the format and curve their own
// headers declare) and writes them with each wall's index into out.
func buildZoneWall(ctx context.Context, ix *tagIndex, out string) (written, bytes int, err error) {
	for _, set := range zoneWallSets {
		n, sz, err := buildZoneWallSet(ctx, ix, out, set)
		written += n
		bytes += sz
		if err != nil {
			return written, bytes, err
		}
	}
	return written, bytes, nil
}

// buildZoneWallSet decodes one wall's bitmaps and writes them with its index.
func buildZoneWallSet(ctx context.Context, ix *tagIndex, out string, set zoneWallSet) (written, bytes int, err error) {
	got := map[string]zoneWallBitmap{}
	for _, t := range set.Textures {
		if err := ctx.Err(); err != nil {
			return 0, 0, err
		}
		b, err := decodeZoneWallBitmap(ix, t.Tag)
		if err != nil {
			return 0, 0, fmt.Errorf("%s %s (bitm %08x): %w", set.Name, t.Role, t.Tag, err)
		}
		got[t.Role] = b
	}
	return writeZoneWall(out, set, got)
}

// decodeZoneWallBitmap decodes bitmap `id` (decodeBitmapTag: mip 0 of its first image) and reads
// its header's curve and format.
func decodeZoneWallBitmap(ix *tagIndex, id uint32) (zoneWallBitmap, error) {
	ref, err := ownedBitmapEntry(ix, id)
	if err != nil {
		return zoneWallBitmap{}, err
	}
	m, err := ix.open(ref.Module)
	if err != nil {
		return zoneWallBitmap{}, err
	}
	f, ok := ix.byEntry[ref.Module][ref.Entry]
	if !ok {
		return zoneWallBitmap{}, fmt.Errorf("entry %d out of range", ref.Entry)
	}
	data, err := m.Extract(f)
	if err != nil {
		return zoneWallBitmap{}, err
	}
	body := data
	if n := f.HeaderSize + f.TagDataSize; n > 0 && n <= len(data) {
		body = data[:n]
	}
	hdr, err := readBitmHdr(body)
	if err != nil {
		return zoneWallBitmap{}, err
	}
	fm, ok := bitmapdecode.Lookup(hdr.format)
	if !ok {
		return zoneWallBitmap{}, fmt.Errorf("unsupported bitmap format %d", hdr.format)
	}
	img, err := decodeBitmapTag(m, f)
	if err != nil {
		return zoneWallBitmap{}, err
	}
	return zoneWallBitmap{img: img, curve: hdr.curve, format: fm.Name}, nil
}
