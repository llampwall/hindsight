package grammar

// vue_a_charge_translocation_test.go — LOCAL-CHANGE (infinite-theater-3d): genre 117
// (EquipmentTranslocatorTeleportEffects) no longer stops the view A list at its head; its charge
// reads an optional eqip tag id then two quantized positions, on the grammar's own position
// tables, the same way genre 116 (teleport_effects) already does.

import (
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/internal/profile"
)

// translocChargeBits writes one genre 117 charge in the reader's order (after the three
// generically-read references), then an 8-bit guard tail: gate+id if `withID`, then a default-row
// position (porte=1) for departure and arrival.
func translocChargeBits(withID bool, id uint64) []byte {
	w := &bitWriter{}
	if withID {
		w.bit(1)
		w.bits(id, 32)
	} else {
		w.bit(0)
	}
	larg := profile.LargeursAxeParDefautDuBuild(niveauPosition)
	for range 2 { // depart, arrivee
		w.bit(1) // porte=1 : table DEFAUT, pas d index
		for _, x := range larg {
			w.bits(0, int(x))
		}
	}
	w.bits(0x2A, 8) // guard tail
	return w.buf
}

func TestChargeTeleportationDuTranslocateurLitLaBorneParDefaut(t *testing.T) {
	br := LecteurSur(translocChargeBits(true, 0xa1344fc2))
	if !chargeTeleportationDuTranslocateur(br) {
		t.Fatal("payload refused")
	}
	if got := br.ReadBits(8); got != 0x2A {
		t.Fatalf("guard tail %#x: the payload width is off", got)
	}
}

func TestChargeTeleportationDuTranslocateurSansIdentifiant(t *testing.T) {
	br := LecteurSur(translocChargeBits(false, 0))
	if !chargeTeleportationDuTranslocateur(br) {
		t.Fatal("payload refused")
	}
	if got := br.ReadBits(8); got != 0x2A {
		t.Fatalf("guard tail %#x: the payload width is off", got)
	}
}

// TestChargeTeleportationDuTranslocateurIdentifiantNulEstRefuse : a present tag id of 0 is a read
// the game never writes (the id is always 0xa1344fc2 on every film seen so far) — treat it as
// unreadable, the same way an unknown genre is, rather than guess the rest of the charge.
func TestChargeTeleportationDuTranslocateurIdentifiantNulEstRefuse(t *testing.T) {
	br := LecteurSur(translocChargeBits(true, 0))
	if chargeTeleportationDuTranslocateur(br) {
		t.Fatal("a zero tag id must be refused")
	}
}

// translocCourt ecrit un message genre 117 (trois gardes de reference fermees, comme les films
// observes ou ref1/ref2 sont absentes) sans identifiant d equipement, deux positions par defaut.
func translocCourt(w *bitWriter) {
	w.ecrireEnTeteDeMessage(117)
	w.bit(0) // pas d identifiant d equipement
	larg := profile.LargeursAxeParDefautDuBuild(niveauPosition)
	for range 2 {
		w.bit(1)
		for _, x := range larg {
			w.bits(0, int(x))
		}
	}
}

// TestGenre117NEteintPlusLaLectureDeLaVueA : a tick with a genre 117 message followed by a message
// of an already-supported genre (21, unit_zoom) now reads the second message too — the hole
// `chargeDuGenre` had for genre 117 is ported, the same way genre 13's was.
func TestGenre117NEteintPlusLaLectureDeLaVueA(t *testing.T) {
	pay, _ := paquetVueA(1, func(w *bitWriter) {
		translocCourt(w)
		zoomCourt(w)
	}, vueBFermee)
	g := grammaireDeScript(vueAEgale, GenresVueA)
	cfg := cadreDeCarte()
	out := lireLaVueA(pay, 1, cfg.Profil, g)
	if !out.Porte {
		t.Fatalf("the view A must reach its terminator, got Genres=%v", out.Genres)
	}
	if len(out.Genres) != 2 || out.Genres[0] != 117 || out.Genres[1] != 21 {
		t.Fatalf("expected genres [117 21], got %v", out.Genres)
	}
}
