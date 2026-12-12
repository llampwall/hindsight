// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
package grammar

// LOCAL-CHANGE (infinite-theater-3d, 2026-12-12): `damage_aftermath` keeps its hit part
// (`FUN_1407f1f24`, R(4)), the victim's runtime damage part of the hit node plus one.

import (
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/internal/grammar/lecture"
)

// degatsAvecPartie writes a `damage_aftermath` charge whose hit part is `p` and returns it with the
// bit where its reading ends.
func degatsAvecPartie(p uint64) (*Lecteur, int) {
	var w bitWriter
	w.bit(0)                 // FUN_14080d69c : porte fermee
	w.bit(1)                 // FUN_1407f2058 : sentinelle
	w.bits(0, 0x13)          // FUN_14076dc04
	w.bit(0)                 // [+0x20]
	w.bits(0, 5+5+6)         // trois FUN_1406d84b4
	w.bit(0)                 // R(1) du bloc froid
	w.bits(0, 15)            // quinze R(1), le dernier a 0
	w.bits(0, 1+3+5+5+1)     // bit 19, R(3), deux scalaires, echelle
	w.bits(p, 4)             // FUN_1407f1f24 : la partie touchee
	w.bit(0)                 // FUN_1407f1e4c : porte a 0, le noeud suit
	w.bits(61, 10)           // le noeud touche
	w.bits(0, 4)             // [+0x58] = 0
	w.bit(0)                 // FUN_141015740 absent
	w.bits(1, 4)             // FUN_1406d310c(10) : Headshot
	w.bit(0)                 // victime absente
	fin := w.n
	w.bits(0x7f, 7)
	return LecteurSur(w.buf), fin
}

// TestLesDegatsGardentLeurPartieTouchee : the hit part is kept on the read message, survives the
// reference generations messageDAction writes over Gen, and is published with the generation intact.
func TestLesDegatsGardentLeurPartieTouchee(t *testing.T) {
	for _, p := range []uint8{0, 3, 11, 15} {
		br, fin := degatsAvecPartie(uint64(p))
		if !chargeDegatsApres(br) || br.BitPos() != fin {
			t.Fatalf("p=%d : fin %d, attendu %d", p, br.BitPos(), fin)
		}
		if got, lue := br.actionLue.PartieTouchee(); got != p || !lue {
			t.Fatalf("p=%d : partie (%d, %v)", p, got, lue)
		}
		if mod, _ := br.actionLue.Modificateur(); mod != 1 {
			t.Fatalf("p=%d : modificateur %d, attendu 1", p, mod)
		}
		br.refsDuMessage[0] = refDeMessage{presente: true, index: 4, gen: 1}
		br.refsDuMessage[1] = refDeMessage{presente: true, index: 5, gen: 3}
		m := messageDAction(br, GenreDegatsApres, 0)
		if got, lue := m.PartieTouchee(); got != p || !lue || m.Generation(1) != 3 || m.Generation(0) != 1 {
			t.Fatalf("p=%d : message partie (%d, %v), generations %d %d", p, got, lue, m.Generation(0), m.Generation(1))
		}
		a := actionDuMessage(7, m)
		if !a.HasHitPart || a.HitPart != p || a.Other.Gen != 3 || a.Actor.Gen != 1 {
			t.Errorf("p=%d : action %+v", p, a)
		}
	}
}

// TestUnGeneDeDegatSansPartie : a message without a read part publishes none.
func TestUnGeneDeDegatSansPartie(t *testing.T) {
	var m lecture.MessageDAction
	m.Genre = uint8(GenreDegatsApres)
	if a := actionDuMessage(7, m); a.HasHitPart {
		t.Errorf("action %+v : aucune partie attendue", a)
	}
}
