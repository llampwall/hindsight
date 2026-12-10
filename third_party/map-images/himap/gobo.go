// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, ported from infinite-library 76c8ae9.
//
// Package himap — gobo.go : the gobo of a placed spot light, the texture its beam projects.
//
// SOURCE: the scenario and `stlm` light record (lumieres.go, 0x2A8 bytes) is the `ligh`
// definition shifted by 0x10; its "Gobos" reference (`ligh` +0x1d4) sits at +0x1E4, a `GobS` tag.
// Measured in The Library (2026-11-24, all 33 levels): 897 of 8,213 active scenario lights name a
// `GobS` (873 spots, 24 omni).
//
// THE `GobS` TAG (117 tags measured): 0x28-byte root, +0x10 tag-block of 0x64-byte records, +0x20
// mode word (1 or 2), +0x24 resolution (0x100 or 0x200). Each record holds a `bitm` tag reference
// at +0x04 (GlobalID at +0x0C, reversed group fourCC at +0x18). 116 of 117 tags hold one record;
// multi-record sequences are refused rather than reduced to the first.
package himap

import (
	"fmt"
	"image"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

// GroupeGobos is the tag group of a light's gobo definition.
const GroupeGobos = "GobS"

const (
	// lumOffGobos: the "Gobos" tag reference on a scenario/stlm light record (`ligh` +0x1d4, +0x10).
	lumOffGobos = 0x1E4
	// gobsOffBitmaps: the `GobS` bitmaps block; gobsStride: record stride; gobsOffRef: base of the
	// bitmap tag reference (GlobalID at +refOffGlobalID).
	gobsOffBitmaps = 0x10
	gobsStride     = 0x64
	gobsOffRef     = 0x04
)

// BitmapDuGobo returns the bitmap GlobalID projected by the `GobS` tag `raw` (its single bitmap
// record). Returns an error if the tag is unreadable, has other than one record, or does not
// reference a `bitm`.
func BitmapDuGobo(raw []byte) (uint32, error) {
	ti, err := meilleurTagInfo(raw)
	if err != nil {
		return 0, err
	}
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return 0, err
	}
	rabs, rtaille := ti.blockAbs(racine)
	if gobsOffBitmaps+compteTagBlock+4 > rtaille {
		return 0, fmt.Errorf("himap: %s: root of %#x bytes", GroupeGobos, rtaille)
	}
	n := u32(raw, rabs+gobsOffBitmaps+compteTagBlock)
	if n != 1 {
		return 0, fmt.Errorf("himap: %s: %d bitmaps, only single-bitmap gobos are read", GroupeGobos, n)
	}
	cible := ti.subBlockTarget(racine, gobsOffBitmaps)
	if cible < 0 {
		return 0, fmt.Errorf("himap: %s: bitmaps block absent", GroupeGobos)
	}
	abs, taille := ti.blockAbs(cible)
	if taille != gobsStride || abs+taille > len(raw) {
		return 0, fmt.Errorf("himap: %s: bitmap record of %#x bytes, want %#x", GroupeGobos, taille, gobsStride)
	}
	g := abs + gobsOffRef + refOffGlobalID
	if grp := groupeInverse(raw[g+refOffGroupe : g+refOffGroupe+4]); grp != GroupeBitmap {
		return 0, fmt.Errorf("himap: %s: reference group %q, want %s", GroupeGobos, grp, GroupeBitmap)
	}
	id := uint32(u32(raw, g))
	if id == 0 || id == nullGlobalID {
		return 0, fmt.Errorf("himap: %s: null bitmap", GroupeGobos)
	}
	return id, nil
}

// LitGobos decodes the gobos of spot lights in `ls` (`Lumiere.Gobos`), once per distinct `GobS`,
// at the largest mip side <= `cote`: GobS -> image. Tags and bitmaps are resolved through
// `reflectionProbeIndex` (map module first, then globals). Unreadable gobos are counted in
// `echecs` and omitted so their lights keep a plain beam.
func LitGobos(cheminModuleCarte string, ls []Lumiere, cote int) (map[uint32]*image.NRGBA, int, error) {
	voulus := map[uint32]bool{}
	for _, l := range ls {
		if l.Gobos != 0 && l.Type == LumiereProjecteur {
			voulus[l.Gobos] = true
		}
	}
	if len(voulus) == 0 {
		return nil, 0, nil
	}
	idx, err := reflectionProbeIndex(cheminModuleCarte)
	if err != nil {
		return nil, 0, err
	}
	defer func() { _ = idx.Close() }()
	out := map[uint32]*image.NRGBA{}
	echecs := 0
	for id := range voulus {
		img, err := litGobo(idx, id, cote)
		if err != nil {
			echecs++
			continue
		}
		out[id] = img
	}
	return out, echecs, nil
}

// litGobo decodes the bitmap of `GobS` id.
func litGobo(idx *ModuleIndex, id uint32, cote int) (*image.NRGBA, error) {
	m, f, ok := idx.entree(id)
	if !ok || f.Group != GroupeGobos {
		return nil, fmt.Errorf("himap: %s %#x absent from indexed modules", GroupeGobos, id)
	}
	raw, err := extraitTag(m, f)
	if err != nil {
		return nil, err
	}
	b, err := BitmapDuGobo(raw)
	if err != nil {
		return nil, err
	}
	t, err := LitBitmap(idx, b, cote)
	if err != nil {
		return nil, err
	}
	return t.Image, nil
}

// extraitTag returns the tag bytes of entry `f` in `m`, excluding inline resource bytes.
func extraitTag(m *himodule.Module, f himodule.File) ([]byte, error) {
	brut, err := m.Extract(f)
	if err != nil {
		return nil, err
	}
	if n := f.HeaderSize + f.TagDataSize; n > 0 && n <= len(brut) {
		return brut[:n], nil
	}
	return brut, nil
}
