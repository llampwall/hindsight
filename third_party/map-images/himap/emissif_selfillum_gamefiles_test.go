//go:build gamefiles

package himap

// LOCAL-CHANGE (infinite-theater-3d): measure, on the real shaders that carry self-illumination
// (0x6e92ea13, 0x3942d91f), the hashes the formeEmissives entry in emissif.go reads by name. The
// entry's constants were computed from guessed texts, not measured: this test dumps each shader's
// declared parameter records (hash, type, byte) so the real values can be read off and the
// constants fixed. It also logs what emissifParNoms already returns for each matching material.
// Measured on sgh_streets (2026-11-29): 0x3942d91f declares self_illum_map 0xbd0c1c74, its sampler
// entry 0xd3e21fd6 (slot 64), self_illum_tint 0x7b9317bd and self_illum_intensity 0x68f01478;
// 0xd73fe4c0 is not declared. 0x6e92ea13 declares si_color 0x687e0d19 and si_intensity 0x652e3d19,
// and no self-illum mask record.

import (
	"fmt"
	"path/filepath"
	"sort"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// selfIllumCibles are the two self-illumination shader families (the "color + self-illumination"
// shaders, emissif.go).
var selfIllumCibles = map[uint32]bool{0x6e92ea13: true, 0x3942d91f: true}

// selfIllumDico: the candidate texts that may resolve the self-illumination parameter hashes.
func selfIllumDico() map[uint32]string {
	candidats := []string{
		"self_illum_map_texture", "self_illum_map", "self_illum_tint", "self_illum_intensity",
		"self_illum_color", "self_illum_amount", "self_illum_mask", "self_illum", "self_illumination",
		"si_map_texture", "si_map", "si_tint", "si_intensity", "si_color", "si_amount", "si",
	}
	out := map[uint32]string{}
	for _, s := range candidats {
		out[uint32(mapvar.LabelHash(s))] = s
	}
	return out
}

// paramBrut: one declared parameter record of a `shdv`, in declaration order.
type paramBrut struct {
	nom   uint32
	sorte uint32
	octet int
}

// selfIllumParamsBruts: the shader's declared parameter records, raw and in order (name hash at
// +0, type at +4, register offset / byte at shdvParamOffOctet), as sondeParamsBruts reads them.
func selfIllumParamsBruts(tag []byte) []paramBrut {
	for _, ti := range tagCandidates(tag) {
		offs, targets, err := ti.rootBlockRefs()
		if err != nil {
			continue
		}
		for i, o := range offs {
			if o != shdvChampParametres || targets[i] < 0 || targets[i] >= ti.dataBlocks {
				continue
			}
			abs, size := ti.blockAbs(targets[i])
			if abs < 0 || abs+size > len(tag) || size%shdvStrideParametre != 0 {
				return nil
			}
			var out []paramBrut
			for k := 0; k < size; k += shdvStrideParametre {
				out = append(out, paramBrut{
					nom:   uint32(u32(tag, abs+k+shdvParamOffNom)),
					sorte: uint32(u32(tag, abs+k+4)),
					octet: int(u16(tag, abs+k+shdvParamOffOctet)),
				})
			}
			return out
		}
	}
	return nil
}

// shaderDeMat: the `shdv` GlobalID a `mat ` tag draws with (the shader reference's GlobalID).
func shaderDeMat(tag []byte) uint32 {
	for _, ti := range tagCandidates(tag) {
		rb, err := ti.rootBlockIndex()
		if err != nil {
			continue
		}
		rAbs, rSize := ti.blockAbs(rb)
		if rAbs < 0 || matOffShader+refOffGlobalID+4 > rSize || rAbs+rSize > len(tag) {
			continue
		}
		return uint32(u32(tag, rAbs+matOffShader+refOffGlobalID))
	}
	return 0
}

func TestSelfIllumNomsStreets(t *testing.T) {
	racine, err := DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	mod := filepath.Join(racine, "pc", "levels", "multi", "sgh_streets", "sgh_streets-rtx-new.module")
	mats, err := CheminsMateriaux(racine, mod)
	if err != nil {
		t.Skip(err)
	}
	idxMat, err := NewModuleIndex(mats...)
	if err != nil {
		t.Skip(err)
	}
	defer idxMat.Close()
	geo, err := GeometrySearchPathMonde(racine, mod)
	if err != nil {
		t.Skip(err)
	}
	idxGeo, err := NewModuleIndex(geo...)
	if err != nil {
		t.Skip(err)
	}
	defer idxGeo.Close()

	// Every material in the index, kept if its shader is one of the two self-illumination families.
	t.Logf("index materiaux : %d entrees", idxMat.Taille())
	var ids []uint32
	compte := map[uint32]int{}
	for id := range idxMat.parID {
		if g, _, ok := idxMat.Lookup(id); !ok || g != GroupeMateriau {
			continue
		}
		tag, err := idxMat.Extract(id)
		if err != nil {
			continue
		}
		if sh := shaderDeMat(tag); selfIllumCibles[sh] {
			ids = append(ids, id)
			compte[sh]++
		}
	}
	for sh, n := range compte {
		t.Logf("shader %08x : %d materiaux", sh, n)
	}
	if len(ids) == 0 {
		t.Skip("aucun materiau 0x6e92ea13 / 0x3942d91f dans l'index ; essayer sgh_interlock")
	}

	// The shaders' declared parameters, in order. For each family this settles which of the
	// target hashes are real and what the type-2 sampler entry just before the self-illum
	// texture is (its hash is the formeEmissives `carte`).
	dico := selfIllumDico()
	for _, sh := range []uint32{0x6e92ea13, 0x3942d91f} {
		if compte[sh] == 0 {
			continue
		}
		tag, err := idxGeo.Extract(sh)
		if err != nil {
			t.Logf("shader %08x : shdv %v", sh, err)
			continue
		}
		bruts := selfIllumParamsBruts(tag)
		t.Logf("shader %08x : %d params declares :", sh, len(bruts))
		present := map[uint32]bool{}
		for i, p := range bruts {
			present[p.nom] = true
			marque := ""
			switch p.nom {
			case 0xd73fe4c0:
				marque = "  [CIBLE self_illum_map_texture]"
			case 0x68f01478:
				marque = "  [CIBLE self_illum_intensity]"
			case 0x7b9317bd:
				marque = "  [CIBLE self_illum_tint]"
			}
			t.Logf("    #%02d %08x %-22q type=%d octet=%d%s", i, p.nom, dico[p.nom], p.sorte, p.octet, marque)
		}
		t.Logf("    0xd73fe4c0 present : %v ; 0x68f01478 present : %v ; 0x7b9317bd present : %v",
			present[0xd73fe4c0], present[0x68f01478], present[0x7b9317bd])
		// The self-illum texture parameter (0xd73fe4c0, else the resolved self_illum_map_texture)
		// and the record declared just before it: a type-2 sampler entry is the real `carte`.
		for i, p := range bruts {
			if p.nom != 0xd73fe4c0 && dico[p.nom] != "self_illum_map_texture" {
				continue
			}
			t.Logf("    self-illum texture : #%02d %08x %q", i, p.nom, dico[p.nom])
			if i > 0 {
				prev := bruts[i-1]
				carte := "AUCUNE (le precedent n'est pas type 2)"
				if prev.sorte == 2 {
					carte = fmt.Sprintf("%08x octet %d", prev.nom, prev.octet)
				}
				t.Logf("    entree precedante : #%02d %08x %-22q type=%d octet=%d ; carte reelle : %s",
					i-1, prev.nom, dico[prev.nom], prev.sorte, prev.octet, carte)
			}
		}
	}

	// What emissifParNoms already returns for each matching material (Couleur, Force, Bitmap,
	// emplacement): the Bitmap and emplacement are only right if the `carte` hash is right.
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	table, illisibles := LitMateriaux(idxMat, idxGeo, ids)
	t.Logf("lis %d materiaux, %d illisibles", len(table), illisibles)
	avecLumiere, sansLumiere := 0, 0
	for _, id := range ids {
		m, ok := table[id]
		if !ok {
			continue
		}
		e := m.Emissif
		if e == nil {
			sansLumiere++
			continue
		}
		avecLumiere++
		t.Logf("mat %08x shader %08x : couleur %v force %g bitmap %08x emplacement %d image %v",
			id, m.Shader, e.Couleur, e.Force, e.Bitmap, e.octets.emplacement, e.Image)
	}
	t.Logf("emetteurs : %d avec lumiere, %d sans", avecLumiere, sansLumiere)
}
