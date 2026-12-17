package grammar

// vue_a_charge_activation_test.go — LOCAL-CHANGE (infinite-theater-3d): genre 30's payload reads its
// exact width, so the view-A list goes on past it, the enum 3 target included.

import "testing"

// activationTarget is how activationBits writes the enum 3 target: none (+0x20 clear), a
// category-1 handle (probe clear: 13 bits) with its R(1)[R(6)], or one with the probe set (9 bits),
// or a category-2 handle; zeroVector writes the +0x2C vector's zero bit, else 20 + 14 bits.
type activationTarget struct {
	kind       uint64 // 0 none, 1 or 2
	probe      bool
	node       bool
	zeroVector bool
}

// activationBits writes one genre 30 payload in the reader's order, then an 8-bit guard tail.
func activationBits(handle bool, mode uint64, flag16 uint64, flag20, pos bool, target ...activationTarget) []byte {
	w := &bitWriter{}
	if handle {
		w.bits(1, 1)
		w.bits(0xdeadbeef, 32)
	} else {
		w.bits(0, 1)
	}
	w.bits(0x734ac9f4, 32) // variant StringId
	w.bits(mode, 2)
	w.bits(0x3fff, 14)
	w.bits(flag16, 1)
	if flag16 == 0 {
		w.bits(5, 3)
	}
	w.bits(9, 4)
	w.bits(3, 4)
	if mode == activationModeAvecLancer {
		if flag20 {
			w.bits(1, 1)
			var tg activationTarget
			if len(target) > 0 {
				tg = target[0]
			}
			w.bits(tg.kind, 2)
			switch tg.kind {
			case 1:
				if tg.probe {
					w.bits(1, 1)
					w.bits(0x1ab, 9)
				} else {
					w.bits(0, 1)
					w.bits(0x1abc, 13)
				}
				w.bits(2, 2)
				if tg.node {
					w.bits(1, 1)
					w.bits(0x2d, 6)
				} else {
					w.bits(0, 1)
				}
			case 2:
				w.bits(0xab, int(varWidthBits(genreCibleCategorie2)))
				w.bits(1, 2)
			}
			if tg.zeroVector {
				w.bits(1, 1)
			} else {
				w.bits(0, 1)
				w.bits(0xabcde, 20)
				w.bits(0x2abc, 14)
			}
		} else {
			w.bits(0, 1)
		}
	}
	if pos {
		w.bits(1, 1)
		w.bits(0x1234, 16)
		w.bits(0x5678, 16)
		w.bits(0x9abc, 16)
	} else {
		w.bits(0, 1)
	}
	w.bits(0x2A, 8)
	return w.buf
}

func TestChargeActivationDEquipementLitSaLargeur(t *testing.T) {
	cases := []struct {
		nom                 string
		handle, flag20, pos bool
		mode, flag16        uint64
		target              activationTarget
	}{
		{"common: handle, mode 0, +0x16 clear, no position", true, false, false, 0, 0, activationTarget{}},
		{"no handle, +0x16 set (no R(3)), a position", false, false, true, 1, 1, activationTarget{}},
		{"mode 3, +0x20 clear", true, false, true, 3, 0, activationTarget{}},
		{"mode 3, kind 1 handle (13 bits), node, vector", true, true, false, 3, 0, activationTarget{kind: 1, node: true}},
		{"mode 3, kind 1 handle (probe: 9 bits), zero vector, a position", false, true, true, 3, 1, activationTarget{kind: 1, probe: true, zeroVector: true}},
		{"mode 3, kind 2 handle, vector", true, true, false, 3, 0, activationTarget{kind: 2}},
		{"mode 3, kind 0 (no handle), zero vector", true, true, false, 3, 0, activationTarget{zeroVector: true}},
	}
	for _, c := range cases {
		t.Run(c.nom, func(t *testing.T) {
			br := LecteurSur(activationBits(c.handle, c.mode, c.flag16, c.flag20, c.pos, c.target))
			if !chargeActivationDEquipement(br) {
				t.Fatal("payload refused")
			}
			if got := br.ReadBits(8); got != 0x2A {
				t.Fatalf("guard tail %#x: the payload width is off", got)
			}
		})
	}

	if chargeDuGenre(30, grammaireDeLaVueA{}) == nil {
		t.Error("genre 30 has no payload reader")
	}
}

// TestChargeActivationDEquipementGardeSesValeurs: the reader keeps every value it reads, and the
// collected message carries the message references as lives under genre 30's domains (4, 8, 7).
// Constructed bytes (activationBits), not a real film.
func TestChargeActivationDEquipementGardeSesValeurs(t *testing.T) {
	br := LecteurSur(activationBits(true, 0, 0, false, true))
	if !chargeActivationDEquipement(br) {
		t.Fatal("payload refused")
	}
	m := br.activationLue
	if !m.HasHandle || m.Handle != 0xdeadbeef || m.Variant != 0x734ac9f4 || m.Mode != 0 ||
		m.Valeur10 != 0x3fff || m.Drapeau16 || m.Valeur17 != 5 || m.Valeur0C != 9 || m.Valeur15 != 3 ||
		m.Cible || !m.HasPosition || m.Position != [3]uint16{0x1234, 0x5678, 0x9abc} {
		t.Fatalf("kept values %+v", m)
	}

	br = LecteurSur(activationBits(false, 3, 1, true, false, activationTarget{kind: 2}))
	chargeActivationDEquipement(br)
	if m := br.activationLue; m.HasHandle || m.Mode != 3 || !m.Drapeau16 || m.Valeur17 != 0xFF || !m.Cible || m.HasPosition {
		t.Fatalf("mode 3 kept values %+v", m)
	}

	br.refsDuMessage = [3]refDeMessage{{presente: true, index: 7, gen: 1}, {}, {presente: true, index: 3}}
	got := activationDuMessage(42, messageDActivation(br, 100))
	if got.TimestampUS != 42 || !got.HasRef[0] || got.HasRef[1] || !got.HasRef[2] ||
		got.Refs[0].Slot != 7+baseDuDomaine(4) || got.Refs[0].Gen != 1 || got.Refs[2].Slot != 3 || got.Mode != 3 {
		t.Fatalf("published %+v", got)
	}
}
