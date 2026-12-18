package grammar

// vue_a_charge_spartan_test.go — LOCAL-CHANGE (infinite-theater-3d): genre 93's payload reads its
// exact width for the deactivate form and the slot -1/0/1 forms; slot 2 (an exact width the doc
// does not state) is refused the same way an unknown genre is.

import "testing"

// spartanDeactivateBits writes a genre 93 deactivate payload, then an 8-bit guard tail.
func spartanDeactivateBits(seq uint64) []byte {
	w := &bitWriter{}
	w.bits(seq, 15)
	w.bits(1, 1) // deactivate
	w.bits(0x2A, 8)
	return w.buf
}

// spartanSlotBits writes a genre 93 activate payload for a given slot (-1, 0, 1 or 2), then an
// 8-bit guard tail after whatever that slot reads.
func spartanSlotBits(seq uint64, slot int, valeur18, direction uint64) []byte {
	w := &bitWriter{}
	w.bits(seq, 15)
	w.bits(0, 1)                     // not deactivate
	w.bits(uint64(slot+1), 2)        // +0x03, R(2) - 1
	if slot == 0 {
		w.bits(valeur18, 2)
		w.bits(direction, largeurDirectionSpartan)
	}
	w.bits(0x2A, 8)
	return w.buf
}

func TestChargeActivationSpartanDeactivate(t *testing.T) {
	br := LecteurSur(spartanDeactivateBits(123))
	if !chargeActivationSpartan(br) {
		t.Fatal("deactivate form refused")
	}
	if m := br.activationSpartanLue; !m.Deactivate || m.Sequence != 123 {
		t.Fatalf("deactivate form kept values %+v", m)
	}
	if got := br.ReadBits(8); got != 0x2A {
		t.Fatalf("guard tail %#x: the deactivate payload width is off", got)
	}
}

func TestChargeActivationSpartanSlotMoins1Et1(t *testing.T) {
	for _, slot := range []int{-1, 1} {
		br := LecteurSur(spartanSlotBits(7, slot, 0, 0))
		if !chargeActivationSpartan(br) {
			t.Fatalf("slot %d refused", slot)
		}
		if m := br.activationSpartanLue; m.Deactivate || int(m.Slot) != slot {
			t.Fatalf("slot %d kept values %+v", slot, m)
		}
		if got := br.ReadBits(8); got != 0x2A {
			t.Fatalf("slot %d guard tail %#x: the payload width is off", slot, got)
		}
	}
}

func TestChargeActivationSpartanSlot0(t *testing.T) {
	br := LecteurSur(spartanSlotBits(9, 0, 2, 0xABCDE1))
	if !chargeActivationSpartan(br) {
		t.Fatal("slot 0 refused")
	}
	m := br.activationSpartanLue
	if m.Deactivate || m.Slot != 0 || m.Valeur18 != 2 || m.Direction != 0xABCDE1 {
		t.Fatalf("slot 0 kept values %+v", m)
	}
	if got := br.ReadBits(8); got != 0x2A {
		t.Fatalf("slot 0 guard tail %#x: the payload width is off", got)
	}
}

// TestChargeActivationSpartanSlot2EstRefusee : slot 2's target sub-struct has no single exact
// width (lan-film-format.md: "from 20 bits up", conditional fields), so it is refused rather than
// guessed, the same way an unknown genre is.
func TestChargeActivationSpartanSlot2EstRefusee(t *testing.T) {
	br := LecteurSur(spartanSlotBits(1, 2, 0, 0))
	if chargeActivationSpartan(br) {
		t.Fatal("slot 2 must be refused: its width is not stated exactly")
	}
}

// spartanDeactivateCourt ecrit un message genre 93 (forme deactivate), trois gardes de reference
// fermees, dans l'ordre du lecteur.
func spartanDeactivateCourt(seq uint64) func(*bitWriter) {
	return func(w *bitWriter) {
		w.ecrireEnTeteDeMessage(93)
		w.bits(seq, 15)
		w.bits(1, 1)
	}
}

// TestGenre93NEteintPlusLaLectureDeLaVueA : a tick with a genre 93 deactivate message followed by a
// message of an already-supported genre (21, unit_zoom) now reads the second message too — the
// hole `chargeDuGenre` had for genre 93 is ported.
func TestGenre93NEteintPlusLaLectureDeLaVueA(t *testing.T) {
	pay, _ := paquetVueA(1, func(w *bitWriter) {
		spartanDeactivateCourt(5)(w)
		zoomCourt(w)
	}, vueBFermee)
	g := grammaireDeScript(vueAEgale, GenresVueA)
	cfg := cadreDeCarte()
	out := lireLaVueA(pay, 1, cfg.Profil, g)
	if !out.Porte {
		t.Fatalf("the view A must reach its terminator, got Genres=%v", out.Genres)
	}
	if len(out.Genres) != 2 || out.Genres[0] != 93 || out.Genres[1] != 21 {
		t.Fatalf("expected genres [93 21], got %v", out.Genres)
	}
}
