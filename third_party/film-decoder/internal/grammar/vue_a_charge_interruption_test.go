package grammar

// vue_a_charge_interruption_test.go — LOCAL-CHANGE (infinite-theater-3d): genre 13's payload reads
// its exact width (sel's two shapes), and an out-of-range action key is treated as unreadable, the
// same way an unknown genre is.

import "testing"

// interruptionBits writes one genre 13 payload in the reader's order, then an 8-bit guard tail.
func interruptionBits(sel bool, keyOrSlot uint64, flag uint64) []byte {
	w := &bitWriter{}
	if sel {
		w.bits(1, 1)
		w.bits(keyOrSlot, 7)
	} else {
		w.bits(0, 1)
		w.bits(keyOrSlot, 2)
	}
	w.bits(flag, 1)
	w.bits(0x2A, 8) // guard tail
	return w.buf
}

func TestChargeInterruptionMoteurLitSaLargeur(t *testing.T) {
	cases := []struct {
		nom       string
		sel       bool
		keyOrSlot uint64
		flag      uint64
	}{
		{"sel 1 : la cle", true, 42, 1},
		{"sel 0 : le slot", false, 2, 0},
	}
	for _, c := range cases {
		t.Run(c.nom, func(t *testing.T) {
			br := LecteurSur(interruptionBits(c.sel, c.keyOrSlot, c.flag))
			if !chargeInterruptionMoteur(br) {
				t.Fatal("payload refused")
			}
			if got := br.ReadBits(8); got != 0x2A {
				t.Fatalf("guard tail %#x: the payload width is off", got)
			}
		})
	}
}

func TestChargeInterruptionMoteurGardeSesValeurs(t *testing.T) {
	br := LecteurSur(interruptionBits(true, 42, 1))
	if !chargeInterruptionMoteur(br) {
		t.Fatal("payload refused")
	}
	if m := br.interruptionMoteurLue; !m.Sel || m.Key != 42 || m.Slot != -1 || !m.Flag {
		t.Fatalf("key path kept values %+v", m)
	}

	br = LecteurSur(interruptionBits(false, 2, 0))
	if !chargeInterruptionMoteur(br) {
		t.Fatal("payload refused")
	}
	if m := br.interruptionMoteurLue; m.Sel || m.Slot != 2 || m.Key != -1 || m.Flag {
		t.Fatalf("slot path kept values %+v", m)
	}
}

// TestChargeInterruptionMoteurCleHorsPlageEstRefusee : a sel=1 action key at or above 100 is a read
// the game never writes (+0x144724ce0's reader, R(7), 0..99 only) — the message is unreadable, the
// same way [lireLaVueA] treats an unknown genre.
func TestChargeInterruptionMoteurCleHorsPlageEstRefusee(t *testing.T) {
	br := LecteurSur(interruptionBits(true, 100, 0))
	if chargeInterruptionMoteur(br) {
		t.Fatal("an out-of-range key must be refused")
	}
}

// interruptionCourte ecrit un message genre 13 (trois gardes de reference fermees) aux parametres
// donnes, dans l ordre du lecteur.
func interruptionCourte(sel bool, keyOrSlot, flag uint64) func(*bitWriter) {
	return func(w *bitWriter) {
		w.ecrireEnTeteDeMessage(13)
		if sel {
			w.bits(1, 1)
			w.bits(keyOrSlot, 7)
		} else {
			w.bits(0, 1)
			w.bits(keyOrSlot, 2)
		}
		w.bits(flag, 1)
	}
}

// TestGenre13NEteintPlusLaLectureDeLaVueA : a tick with a genre 13 message followed by a message of
// an already-supported genre (21, unit_zoom) now reads the second message too — the hole
// `chargeDuGenre` had for genre 13 is ported.
func TestGenre13NEteintPlusLaLectureDeLaVueA(t *testing.T) {
	pay, _ := paquetVueA(1, func(w *bitWriter) {
		interruptionCourte(true, 5, 0)(w)
		zoomCourt(w)
	}, vueBFermee)
	g := grammaireDeScript(vueAEgale, GenresVueA)
	cfg := cadreDeCarte()
	out := lireLaVueA(pay, 1, cfg.Profil, g)
	if !out.Porte {
		t.Fatalf("the view A must reach its terminator, got Genres=%v", out.Genres)
	}
	if len(out.Genres) != 2 || out.Genres[0] != 13 || out.Genres[1] != 21 {
		t.Fatalf("expected genres [13 21], got %v", out.Genres)
	}
}
