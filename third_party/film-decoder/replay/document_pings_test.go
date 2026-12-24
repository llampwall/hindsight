package replay

// document_pings_test.go — LE CALQUE DES PINGS : ce qui est publié, ce qui est écarté, et
// l'identité de sa couverture. MEME PATRON QUE document_knockbacks_test.go.

import (
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// TestLaCouvertureDesPingsSeReferme : chaque ping lu finit dans UNE case — publié ou avant
// l'origine — et la somme rend les messages lus. Aucun seuil d'identite (contrairement aux
// poussées) : un ping sans aucune reference ni position est publie quand meme, c'est
// `coverage.pings` qui dit combien en portent une. MUTATIONS — un ping incomplet ecarte du
// resultat, ou une reference/une liste relabelisee : ROUGES.
func TestLaCouvertureDesPingsSeReferme(t *testing.T) {
	const origin, step = 1_000_000, 100_000
	x, y, z := float32(12.5), float32(-3.25), float32(0.5)
	pings := []types.PlayerCallout{
		{
			TimestampUS: 500_000, R5: 7, // avant l'origine
			HasPosition: true, X: x, Y: y, Z: z,
		},
		{
			TimestampUS: 4_000_000, R5: 3,
			HasPosition: true, X: x, Y: y, Z: z,
			HasRef0: true, Ref0: types.LifeKey{Slot: 11, Gen: 1},
			HasRef2: true, Ref2: types.LifeKey{Slot: 22, Gen: 2},
			List1: []types.CalloutRef{{Index: 9, Gen: 1}},
		},
		{TimestampUS: 5_000_000}, // aucun champ optionnel
	}
	out, cov := buildPings(pings, origin, step)
	if cov.Read != 3 || cov.Published != 2 || cov.BeforeOrigin != 1 {
		t.Fatalf("couverture %+v, attendu 3 lus, 2 publies, 1 avant l'origine", cov)
	}
	if got := cov.Published + cov.BeforeOrigin; got != cov.Read {
		t.Errorf("identite : %d cases contre %d lus (%+v)", got, cov.Read, cov)
	}
	if cov.WithPosition != 1 || cov.WithRef0 != 1 || cov.WithRef1 != 0 || cov.WithRef2 != 1 {
		t.Fatalf("compteurs par champ %+v", cov)
	}
	if len(out) != 2 {
		t.Fatalf("%d pings publies, attendu 2", len(out))
	}
	p0 := out[0]
	if p0.T != 30 || p0.R5 != 3 {
		t.Errorf("ping 0 : t=%d r5=%d, attendu t=30 r5=3", p0.T, p0.R5)
	}
	if p0.X == nil || *p0.X != x || p0.Y == nil || *p0.Y != y || p0.Z == nil || *p0.Z != z {
		t.Errorf("position publiee %+v, attendu (%v,%v,%v)", p0, x, y, z)
	}
	if p0.Ref0 == nil || *p0.Ref0 != (PingRef{Index: 11, Gen: 1}) {
		t.Errorf("ref0 = %+v, attendu present {11,1}", p0.Ref0)
	}
	if p0.Ref1 != nil {
		t.Errorf("ref1 publiee presente, attendu absente : %+v", p0)
	}
	if p0.Ref2 == nil || *p0.Ref2 != (PingRef{Index: 22, Gen: 2}) {
		t.Errorf("ref2 = %+v, attendu present {22,2}", p0.Ref2)
	}
	if len(p0.List1) != 1 || p0.List1[0] != (PingRef{Index: 9, Gen: 1}) {
		t.Errorf("liste 1 = %+v, attendu une entree {9,1}", p0.List1)
	}
	if len(p0.List2) != 0 {
		t.Errorf("liste 2 = %+v, attendu vide", p0.List2)
	}
	p1 := out[1]
	if p1.X != nil || p1.Ref0 != nil || p1.Ref1 != nil || p1.Ref2 != nil || len(p1.List1) != 0 || len(p1.List2) != 0 {
		t.Errorf("ping sans aucun champ publie avec l'un d'eux : %+v", p1)
	}
}

// TestBuildPingsSansPings : aucun ping lu ne publie rien et ne fait pas rougir le pas (step=0 d'un
// film sans origine, comme les autres calques datés).
func TestBuildPingsSansPings(t *testing.T) {
	if out, cov := buildPings(nil, 0, 0); out != nil || cov.Read != 0 {
		t.Errorf("pings=%+v cov=%+v, attendu nil et aucun lu", out, cov)
	}
	if out, cov := buildPings([]types.PlayerCallout{{TimestampUS: 1}}, 0, 0); out != nil || cov.Read != 1 {
		t.Errorf("pas nul : pings=%+v cov=%+v, attendu nil et 1 lu (non publiable sans pas)", out, cov)
	}
}

// TestBuildPingsFromEvents: a ping read from its game events publishes its pinger, location,
// text, enemy flag and kind, from which EnemyCount reads the line (LOCAL-CHANGE infinite-theater-3d).
func TestBuildPingsFromEvents(t *testing.T) {
	in := []types.PlayerCallout{
		{TimestampUS: 1_000_000 + 2*33_000, FromEvent: true, Pinger: 2, Enemy: true, Kind: 3, HasKind: true, Location: 7, HasLocation: true, Text: 0x34078605, X: 1, Y: 2, Z: 3, HasPosition: true},
		{TimestampUS: 1_000_000 + 5*33_000, FromEvent: true, Pinger: 4, Enemy: true, Text: 0xfa73402f},
		{TimestampUS: 1_000_000 + 6*33_000, FromEvent: true, Pinger: 5, Location: 9, HasLocation: true, Text: 0x5752b16e},
	}
	out, cov := buildPings(in, 1_000_000, 33_000)
	if len(out) != 3 || cov.FromEvents != 3 || cov.WithPosition != 1 {
		t.Fatalf("out %d fromEvents %d withPosition %d", len(out), cov.FromEvents, cov.WithPosition)
	}
	a, b, c := out[0], out[1], out[2]
	if !a.Event || a.T != 2 || a.Pinger == nil || *a.Pinger != 2 || !a.Enemy || a.EnemyCount() != 3 || a.Kind == nil || *a.Kind != 3 || a.Location == nil || *a.Location != 7 || a.X == nil || *a.X != 1 {
		t.Fatalf("several-enemy ping %+v", a)
	}
	if !b.Event || *b.Pinger != 4 || !b.Enemy || b.EnemyCount() != 1 || b.Kind != nil || b.Location != nil || b.X != nil || b.Text != 0xfa73402f {
		t.Fatalf("one-enemy ping %+v", b)
	}
	if c.Enemy || c.EnemyCount() != 0 || c.Location == nil || *c.Location != 9 || c.Text != 0x5752b16e {
		t.Fatalf("location ping %+v", c)
	}
}

// TestPingEnemyCountOldDocuments: a document written before 2026-12-24 reads by its text id, or
// without one by the rule its decoder applied: `enemy` set only on the several-enemy line.
func TestPingEnemyCountOldDocuments(t *testing.T) {
	two, three := uint64(2), uint64(3)
	cases := []struct {
		name string
		p    Ping
		want int
	}{
		{"several, text and kind", Ping{Event: true, Enemy: true, Kind: &three, Text: 0x34078605}, 3},
		{"one enemy, stored with enemy false", Ping{Event: true, Text: 0xfa73402f}, 1},
		{"several, no text", Ping{Event: true, Enemy: true, Kind: &two}, 2},
		{"one enemy, no text", Ping{Event: true}, 1},
		{"location text", Ping{Event: true, Text: 0x5752b16e}, 0},
	}
	for _, tc := range cases {
		if got := tc.p.EnemyCount(); got != tc.want {
			t.Errorf("%s: %d, want %d", tc.name, got, tc.want)
		}
	}
}
