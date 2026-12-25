// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// LOCAL-CHANGE (infinite-theater-3d): the pings read from their game events (pings.go).
package grammar

import (
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/internal/grammar/lecture"
	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// masqueDe is the recipients mask sending to participant `i` alone.
func masqueDe(i int) uint32 { return 1 << uint(ParticipantsDuFil-1-i) }

// lignePing is a feed line from `pinger` sent to `a`; `compte` > 0 writes the sub-type 4 slot.
func lignePing(texte uint32, pinger int, lieu, compte uint64, a int) lecture.EvenementCourt {
	en := []lecture.EntreeDEvenement{{SousType: pingSlotJoueur, Valeur: uint64(pinger), AValeur: true}}
	if compte > 0 {
		en = append(en, lecture.EntreeDEvenement{SousType: pingSlotGenre, Valeur: compte, AValeur: true})
	}
	en = append(en, lecture.EntreeDEvenement{SousType: pingSlotLieu, Valeur: lieu, AValeur: true})
	return lecture.EvenementCourt{Type: 372, Texte: texte, TextePresent: true, Entrees: en, Destinataires: masqueDe(a)}
}

// locationLigne is a location line as f5454b2a writes it: event type 400, pinger and place only.
func locationLigne(pinger int, lieu uint64) lecture.EvenementCourt {
	e := lignePing(pingTexteLieu, pinger, lieu, 0, pinger)
	e.Type = 400
	return e
}

func marqueurPing(a int, x float32) lecture.EvenementCourt {
	return lecture.EvenementCourt{Type: 385, Destinataires: masqueDe(a), Proprietes: []lecture.ProprieteDEvenement{
		{Nom: pingProprieteProprietaire, Tag: 6, Valeur: 0x40000201},
		{Nom: pingProprietePosition, Tag: 7, X: x, Y: 2, Z: 3, Position: true},
	}}
}

// TestPingsDesEvenements: one ping per feed line sent to its own pinger, with that recipient's
// marker; the teammates' copies, other texts and a feed line without its pinger are not pings.
func TestPingsDesEvenements(t *testing.T) {
	p := &lecture.Paquet{TS: 42}
	p.VueA.Evenements = []lecture.EvenementCourt{
		lignePing(pingTexteEnnemis, 3, 0xad65f45c, 2, 3), // the pinger's own line
		marqueurPing(3, 10), // its marker
		lignePing(pingTexteEnnemis, 3, 0xad65f45c, 2, 5), // a teammate's copy
		marqueurPing(5, 10),                                                    // the teammate's marker
		lignePing(0x12345678, 1, 7, 0, 1),                                      // another text
		lignePing(pingTexteEnnemi, 6, 0x5117c8ef, 0, 6),                          // a one-enemy ping, no marker
		locationLigne(7, 0x1a8f95f6),                                             // a location line (type 400), no marker
		{Texte: pingTexteEnnemi, TextePresent: true, Destinataires: masqueDe(2)}, // no pinger slot
	}
	c := &canalDesPings{}
	c.pingsDesEvenements(p)
	if len(c.out) != 3 || c.st.Events != 3 || c.st.WithPosition != 1 {
		t.Fatalf("pings %d events %d withPosition %d, want 3 3 1: %+v", len(c.out), c.st.Events, c.st.WithPosition, c.out)
	}
	if g := c.out[2]; g.Pinger != 7 || g.Enemy || g.HasKind || g.HasPosition || !g.HasLocation || g.Location != 0x1a8f95f6 || g.Text != pingTexteLieu || EnemiesOfPingLine(g) != 0 {
		t.Fatalf("location ping %+v", g)
	}
	e := c.out[0]
	if !e.FromEvent || e.Pinger != 3 || !e.Enemy || !e.HasKind || e.Kind != 2 || e.Location != 0xad65f45c || !e.HasPosition || e.X != 10 || e.TimestampUS != 42 {
		t.Fatalf("enemy ping %+v", e)
	}
	l := c.out[1]
	if l.Pinger != 6 || !l.Enemy || l.HasKind || l.HasPosition || l.Location != 0x5117c8ef || l.Text != pingTexteEnnemi || EnemiesOfPingLine(l) != 1 {
		t.Fatalf("one-enemy ping %+v", l)
	}
}

// TestPingLinesByText: each feed line's text id says what it is, by the game's string table:
// "Enemy at %s" one enemy, "%i Enemies at %s" with its count in sub-type 4, the location line;
// the no-place variants and any other id are refused.
func TestPingLinesByText(t *testing.T) {
	cases := []struct {
		name    string
		texte   uint32
		compte  uint64
		ok      bool
		enemy   bool
		enemies int
	}{
		{"one enemy", pingTexteEnnemi, 0, true, true, 1},
		{"three enemies", pingTexteEnnemis, 3, true, true, 3},
		{"several, count unread", pingTexteEnnemis, 0, true, true, 2},
		{"location", pingTexteLieu, 0, true, false, 0},
		{"one enemy, no place", 0x8c756e20, 0, false, false, 0},
		{"several, no place", 0x52c8978a, 2, false, false, 0},
		{"unknown", 0x12345678, 0, false, false, 0},
	}
	for _, tc := range cases {
		ping, ok := ligneDePing(lignePing(tc.texte, 4, 0x5117c8ef, tc.compte, 4))
		if ok != tc.ok {
			t.Errorf("%s: accepted %v, want %v", tc.name, ok, tc.ok)
			continue
		}
		if !ok {
			continue
		}
		if ping.Enemy != tc.enemy || EnemiesOfPingLine(ping) != tc.enemies || ping.Text != tc.texte || ping.Location != 0x5117c8ef || ping.Pinger != 4 {
			t.Errorf("%s: %+v enemies %d, want enemy %v enemies %d", tc.name, ping, EnemiesOfPingLine(ping), tc.enemy, tc.enemies)
		}
	}
	if n := EnemiesOfPingLine(types.PlayerCallout{Text: pingTexteEnnemis, Kind: 99, HasKind: true}); n != 2 {
		t.Errorf("an out-of-range count reads %d, want 2", n)
	}
}
