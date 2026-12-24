//go:build gamefiles

package himap

import (
	"fmt"
	"sort"
	"testing"
)

// OU SONT LES DRAPEAUX DE FILTRE, ET COMMENT ON LE SAIT.
//
// Ce fichier ne compte rien : il ETABLIT, sur les OCTETS du jeu installe, les offsets sur lesquels
// repose filtres_reclaimer.go, par la distribution des valeurs lues. Une lecture qui « donne des
// chiffres » ne prouve rien tant qu'un offset voisin en donne d'aussi plausibles.

// ---------------------------------------------------------------------------
// 2. TEMOIN D'OFFSETS : ce que disent les octets du jeu
// ---------------------------------------------------------------------------

// TestTemoinOffsetsLOD departage l'offset de `lod render flags` sur les octets du jeu.
//
// LE TEMOIN QUI SEPARE : un champ a UN SEUL drapeau declare ne peut valoir que 0 ou 1. On lit
// donc le meme enregistrement a plusieurs offsets concurrents et on regarde lequel respecte
// cette contrainte. Une lecture qui « donne des chiffres » ne prouve rien ; une lecture qui
// donne exactement la distribution attendue la ou les voisines l'etalent, si.
func TestTemoinOffsetsLOD(t *testing.T) {
	assets := assetsNatifs(t, "ctf_forbidden", 80)
	if len(assets) == 0 {
		t.Skip("aucun tag rtgo lisible")
	}
	offsets := []int{0x84, 0x86, 0x88, 0x8A, 0x8C, 0x8E, 0x90, 0x92}
	hist := map[int]map[uint16]int{}
	for _, o := range offsets {
		hist[o] = map[uint16]int{}
	}
	nLods := 0
	for _, a := range assets {
		for mi := 0; mi < a.MeshCount(); mi++ {
			for k := 0; k < a.NbLODsDuMaillage(mi); k++ {
				nLods++
				for _, o := range offsets {
					if v, ok := a.U16DuLOD(mi, k, o); ok {
						hist[o][v]++
					}
				}
			}
		}
	}
	if nLods == 0 {
		t.Skip("aucun enregistrement de LOD")
	}
	t.Logf("%d enregistrements de LOD sur %d tags rtgo", nLods, len(assets))
	for _, o := range offsets {
		t.Logf("  u16 @%#04x : %2d valeurs distinctes | %s", o, len(hist[o]), sommetsHist(hist[o], 6))
	}
	binaire := func(o int) bool {
		for v := range hist[o] {
			if v > 1 {
				return false
			}
		}
		return true
	}
	if !binaire(lodOffLodRenderFlags) {
		t.Fatalf("`lod render flags` @%#x prend des valeurs > 1 : l'offset est faux", lodOffLodRenderFlags)
	}
	for _, o := range []int{0x8A, 0x8C, 0x90} {
		if binaire(o) {
			t.Fatalf("@%#x est binaire aussi : le temoin ne separe plus, l'offset n'est pas etabli", o)
		}
	}
}

func sommetsHist(h map[uint16]int, n int) string {
	type vc struct {
		v uint16
		n int
	}
	vs := make([]vc, 0, len(h))
	for v, c := range h {
		vs = append(vs, vc{v, c})
	}
	sort.Slice(vs, func(i, j int) bool { return vs[i].n > vs[j].n })
	s := ""
	for i, e := range vs {
		if i >= n {
			break
		}
		s += fmt.Sprintf("%#x:%d  ", e.v, e.n)
	}
	return s
}
