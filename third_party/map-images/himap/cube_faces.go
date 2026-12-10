// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, ported from The Library's
// mapextractor/internal/himap/cube_faces.go (infinite-library 85a64c2, 2026-11-22).

// Package himap — cube_faces.go: the six faces of a reflection probe's cube `bitm`.
//
// A probe's cube bitmap carries one `bitmaps` record (kind "cube"); its pixels are MIP-MAJOR: all
// six faces' mip 0, then all six faces' mip 1, and so on down to a final 1x1 level, inline after
// the tag data (`bitmap.go`'s inline-pixels case: ActualResourceSize > 0). Measured on Recharge's
// first probe (`bitm` e726faf2, 128x128 bc6h_uf16, mips field 7): the total byte count matches
// 6 x (one face's full mip chain) exactly (21,872 x 6 = 131,232, LevelSize summed 128x128 down to
// 1x1, one level past the declared count), which is the same total either a face-major or a
// mip-major layout gives — it does NOT by itself distinguish them. The layout itself was settled
// on 2026-11-21 by decoding mip 0 and mip 1 of every face under both hypotheses on three levels'
// probes and reading the PNGs: face-major (this file's original assumption) put two of the six
// faces' pixels at the wrong offset, which decodes as a strip of small repeated tiles across the
// lower third of the image (bleeding into later faces and smaller mips); mip-major decodes all six
// faces cleanly on every level checked, and a mip-major face's mip 1 is a proper half-size copy of
// its own mip 0 (a face-major face's "mip 1" is not). Only mip 0 (the top level) is read here; a
// face k's mip 0 sits at k x LevelSize(w, h) under this layout. Face order here is raw decode
// order, not any particular axis convention; cube_remap.go reorders and rotates these into
// three.js's own cube order (+X -X +Y -Y +Z -Z) before publication — see its header for the
// derivation and docs/SOLVED.md "Reflection cube maps" for the seams-check verdict.
package himap

import (
	"fmt"
	"image"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/bitmapdecode"
)

// CubeFaceCount is the number of faces of a cube bitmap.
const CubeFaceCount = 6

// bitmapKindCube is the `bitmaps` record's type enum value for a cube bitmap (census_bitmaps_
// gamefiles_test.go's bitmapTypeNames: index 2 of "2D", "3D", "cube", "array").
const bitmapKindCube = 2

// cubeBitmapOffKind: the record's type enum byte, one past bitmapOffHaut's u16 pair (bitmap.go
// reads width/height/depth/format but not this one; census_bitmaps_gamefiles_test.go's
// bitmapOffType, duplicated here as a byte constant because that file is test-only and this reader
// is production code).
const cubeBitmapOffKind = 0x06

// cubeBitmapHeader reads a `bitm` tag's first `bitmaps` record width/height/format/kind and its
// record count, the way litEnteteBitmap finds the block (bitmap.go).
func cubeBitmapHeader(tag []byte) (w, h, format, kind, count int, err error) {
	for _, ti := range tagCandidates(tag) {
		rb, rerr := ti.rootBlockIndex()
		if rerr != nil {
			continue
		}
		c := ti.subBlockTarget(rb, bitmOffBitmaps)
		if c < 0 || c >= ti.dataBlocks {
			continue
		}
		abs, size := ti.blockAbs(c)
		if abs < 0 || size < bitmapStride || abs+size > len(tag) {
			continue
		}
		return int(u16(tag, abs+bitmapOffLarg)), int(u16(tag, abs+bitmapOffHaut)), int(u16(tag, abs+bitmapOffFormat)),
			int(tag[abs+cubeBitmapOffKind]), size / bitmapStride, nil
	}
	return 0, 0, 0, 0, 0, fmt.Errorf("himap: %s illisible", GroupeBitmap)
}

// cubeFaceChainBytes is the byte size of one face's full mip chain (largest first), down to and
// including a final 1x1 level, which the record's own mip count does not include (see header). Used
// only to check the blob's total size (6x this, whichever layout); LitFacesCube's per-face offset
// does not use this — see the header for why.
func cubeFaceChainBytes(f bitmapdecode.Format, w, h int) int {
	total, cw, ch := 0, w, h
	for {
		total += f.LevelSize(max(cw, 1), max(ch, 1))
		if cw <= 1 && ch <= 1 {
			return total
		}
		cw, ch = cw/2, ch/2
	}
}

// LitFacesCube decodes the six faces of a cube `bitm` tag at its top mip, mip-major (see header).
// For a BC6H cube (every one measured so far) the six faces are tone mapped on one shared white
// point (bitmapdecode.LinearWhite/ToneMapShared), not each on its own, so the cube is radiometrically
// consistent across its own seams; any other format falls back to Decode's own per-image tone
// mapping (not measured: no non-BC6H reflection probe seen yet). Error when the tag is not a
// one-record cube, its pixels are not inline (not measured: every reflection probe seen so far
// carries inline pixels), or the blob's size does not match six times one face's own mip chain
// within tolerance.
func LitFacesCube(m *himodule.Module, id uint32) ([CubeFaceCount]*image.NRGBA, error) {
	out, _, err := LitFacesCubeLineaire(m, id)
	return out, err
}

// LitFacesCubeLineaire is LitFacesCube with each face's linear values too (LOCAL-CHANGE, onyx,
// 2026-11-29): for a BC6H cube, the decoded light before the tone map, as the game stores it; nil
// faces for any other format. The GLB publishes them (glb_reflection_hdr.go) so the viewer can
// light with the probe in the game's units instead of a tone-mapped image of it.
func LitFacesCubeLineaire(m *himodule.Module, id uint32) ([CubeFaceCount]*image.NRGBA, [CubeFaceCount]*FaceLineaire, error) {
	var out [CubeFaceCount]*image.NRGBA
	var lin [CubeFaceCount]*FaceLineaire
	f, ok := entreeParID(m, GroupeBitmap, id)
	if !ok {
		return out, lin, fmt.Errorf("himap: %s %#x absent du module", GroupeBitmap, id)
	}
	if f.ActualResourceSize <= 0 {
		return out, lin, fmt.Errorf("himap: %s %#x: pixels not inline, not read", GroupeBitmap, id)
	}
	brut, err := m.Extract(f)
	if err != nil {
		return out, lin, err
	}
	return litFacesCubeDe(brut, f, id)
}

// LitFacesCubeIdx is LitFacesCube, resolving id across every module idx indexes (moduleindex.go)
// instead of just one: a scenario's `bitm` reference does not always live in its own map module
// (docs/SOLVED.md "Reflection cube maps" — measured: every one of the 205 decode failures of the
// 2026-11-21 census was this, a probe's bitmap living in a `globals` module, not the map's own).
func LitFacesCubeIdx(idx *ModuleIndex, id uint32) ([CubeFaceCount]*image.NRGBA, error) {
	out, _, err := LitFacesCubeLineaireIdx(idx, id)
	return out, err
}

// LitFacesCubeLineaireIdx is LitFacesCubeIdx with the faces' linear values (LitFacesCubeLineaire).
func LitFacesCubeLineaireIdx(idx *ModuleIndex, id uint32) ([CubeFaceCount]*image.NRGBA, [CubeFaceCount]*FaceLineaire, error) {
	var out [CubeFaceCount]*image.NRGBA
	var lin [CubeFaceCount]*FaceLineaire
	brut, f, err := idx.ExtractEntree(GroupeBitmap, id)
	if err != nil {
		return out, lin, err
	}
	if f.ActualResourceSize <= 0 {
		return out, lin, fmt.Errorf("himap: %s %#x: pixels not inline, not read", GroupeBitmap, id)
	}
	return litFacesCubeDe(brut, f, id)
}

// litFacesCubeDe decodes a cube bitmap's six faces from its already-extracted raw tag bytes brut
// and its himodule.File descriptor f (shared by LitFacesCube and LitFacesCubeIdx, which differ only
// in how they resolve and extract id). The linear faces are set for a BC6H cube only.
func litFacesCubeDe(brut []byte, f himodule.File, id uint32) ([CubeFaceCount]*image.NRGBA, [CubeFaceCount]*FaceLineaire, error) {
	var out [CubeFaceCount]*image.NRGBA
	var lin [CubeFaceCount]*FaceLineaire
	tag := brut
	if n := f.HeaderSize + f.TagDataSize; n > 0 && n <= len(brut) {
		tag = brut[:n]
	}
	w, h, format, kind, count, err := cubeBitmapHeader(tag)
	if err != nil {
		return out, lin, fmt.Errorf("himap: %s %#x: %w", GroupeBitmap, id, err)
	}
	if count != 1 {
		return out, lin, fmt.Errorf("himap: %s %#x: %d bitmap records, expected 1 (a cube's faces are not separate records)", GroupeBitmap, id, count)
	}
	if kind != bitmapKindCube {
		return out, lin, fmt.Errorf("himap: %s %#x: type %d, not cube (%d)", GroupeBitmap, id, kind, bitmapKindCube)
	}
	fmt_, ok := bitmapdecode.Lookup(format)
	if !ok {
		return out, lin, fmt.Errorf("%w: %s %#x, format %d", ErrFormatBitmap, GroupeBitmap, id, format)
	}
	data := f.Donnees(brut)
	chain := cubeFaceChainBytes(fmt_, w, h)
	if want := chain * CubeFaceCount; len(data) < want {
		return out, lin, fmt.Errorf("himap: %s %#x: %d bytes of pixels, expected %d (6 x %d-byte face chains)", GroupeBitmap, id, len(data), want, chain)
	}
	levelSize := fmt_.LevelSize(w, h)
	if signed, ok := fmt_.BC6H(); ok {
		return litFacesCubeBC6H(data, id, w, h, levelSize, signed)
	}
	for face := 0; face < CubeFaceCount; face++ {
		off := face * levelSize
		img, err := fmt_.Decode(data[off:off+levelSize], w, h, bitmapdecode.Tight)
		if err != nil {
			return out, lin, fmt.Errorf("himap: %s %#x face %d: %w", GroupeBitmap, id, face, err)
		}
		out[face] = img
	}
	return out, lin, nil
}

// litFacesCubeBC6H decodes the six mip-major BC6H faces of data (face k's mip 0 at
// k*levelSize) to their linear values, finds one shared white point across all six, and tone maps
// every face on that single scale (bitmapdecode.LinearWhite/ToneMapShared) — a dim face and a
// brightly lit face of the same probe end up on the same exposure, instead of each independently
// stretched to its own brightest pixel (docs/SOLVED.md "Reflection cube maps").
func litFacesCubeBC6H(data []byte, id uint32, w, h, levelSize int, signed bool) ([CubeFaceCount]*image.NRGBA, [CubeFaceCount]*FaceLineaire, error) {
	var out [CubeFaceCount]*image.NRGBA
	var lin [CubeFaceCount]*FaceLineaire
	var hdrs [CubeFaceCount][]float32
	white := 1.0
	for face := 0; face < CubeFaceCount; face++ {
		off := face * levelSize
		hdr, err := bitmapdecode.DecodeLinearBC6H(data[off:off+levelSize], w, h, signed, bitmapdecode.Tight)
		if err != nil {
			return out, lin, fmt.Errorf("himap: %s %#x face %d: %w", GroupeBitmap, id, face, err)
		}
		hdrs[face] = hdr
		white = max(white, bitmapdecode.LinearWhite(hdr))
	}
	for face, hdr := range hdrs {
		out[face] = bitmapdecode.ToneMapShared(hdr, w, h, white)
		// LOCAL-CHANGE (onyx): the linear values themselves, kept beside the tone-mapped face.
		lin[face] = &FaceLineaire{W: w, H: h, Pix: hdr}
	}
	return out, lin, nil
}
