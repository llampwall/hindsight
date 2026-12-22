package replay

import (
	"encoding/json"
	"math"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/internal/grammar"
)

// grilleDeTest est la grille des tests de tirs : origine a 1 s, frames de 100 ms.
var grilleDeTest = replayClock{origin: 1_000_000, step: 100_000}

// posAt fabrique un échantillon de position portant un cap de visée i21.
func posAt(slot uint32, tUS uint64, x, y float32, headingDeg float64) grammar.BipedPosition {
	p := grammar.BipedPosition{Slot: slot, TimestampUS: tUS, X: x, Y: y, HasWorld: true}
	p.HasYaw = true
	// AimHeadingDeg = 360*(q+0.5)/4096 : on inverse pour poser le cap voulu.
	p.YawRaw = uint32(headingDeg/360*4096 - 0.5)
	return p
}

func fireAt(tUS uint64, playerIdx int, headingDeg float64) grammar.FireEvent {
	e := grammar.FireEvent{TimestampUS: tUS, FilmIndex: playerIdx, WeaponID: 0x6ACDC44D42C9679F}
	code, ok := grammar.EncodeAimVector(unitFromHeading(headingDeg), grammar.FireAimBits)
	if !ok {
		panic("largeur de visée refusée")
	}
	v, ok := grammar.DecodeAimVectorChecked(code, grammar.FireAimBits)
	if !ok {
		panic("visée non décodable")
	}
	e.HasAim, e.Aim = true, v
	return e
}

func unitFromHeading(deg float64) [3]float32 {
	r := deg * math.Pi / 180
	return [3]float32{float32(math.Cos(r)), float32(math.Sin(r)), 0}
}

// TestBuildShots_PlacesShotOnItsOwnerSlot : le tir est posé à la position du slot que le pont
// désigne pour son auteur.
//
// LE PONT EST FOURNI EXPLICITEMENT, et c'est plus honnête qu'avant : ce test portait sur
// `voteSlotOwners`, qui construisait le pont en faisant élire un propriétaire par la visée.
// Cette fonction est supprimée. La construction du pont est testée là où elle vit désormais
// (lives_test.go, à partir du fil des morts) ; ici on teste ce que buildShots en fait.
func TestBuildShots_PlacesShotOnItsOwnerSlot(t *testing.T) {
	var pos []grammar.BipedPosition
	for i := range uint64(20) {
		ts := 1_000_000 + i*50_000
		pos = append(pos, posAt(10, ts, 1, 1, 90))  // slot 10 regarde vers +Y
		pos = append(pos, posAt(11, ts, 5, 5, 270)) // slot 11 regarde vers -Y
	}
	events := []grammar.FireEvent{
		fireAt(1_200_000, 3, 90),
		fireAt(1_300_000, 3, 90),
		{TimestampUS: 1_400_000, FilmIndex: 3, WeaponID: 1}, // sans visée lue dans le record
	}
	shots, _, cov := buildShots(pos, events, grilleDeTest, occupantsPlats(map[uint32]int{10: 3}), nouveauViseur(pos, nil, nil))
	// L'invariant de couverture vaut AUSSI sur le cas nominal : tout ce qui existait est
	// soit rattache, soit rejete sous une cause nommee.
	if !cov.Balanced() {
		t.Errorf("fuite dans la couverture : %+v", cov)
	}
	if len(shots) != 3 {
		t.Fatalf("tirs publiés = %d, attendu 3 : %+v", len(shots), shots)
	}
	for _, s := range shots {
		if s.Slot != 10 {
			t.Errorf("tir rattaché au slot %d, attendu 10", s.Slot)
		}
		if s.X != 1 || s.Y != 1 {
			t.Errorf("origine = (%v, %v), attendu la position du tireur (1, 1)", s.X, s.Y)
		}
	}
	if shots[0].Weapon != "0x6ACDC44D42C9679F" {
		t.Errorf("arme = %q, attendu l'identifiant 64 bits en hexadécimal", shots[0].Weapon)
	}
	// La direction est la visée i21 du tireur, que le record porte la sienne ou non.
	for i, s := range shots {
		if s.H != 90 {
			t.Errorf("tir %d : cap %v, attendu 90 (la visée i21 du slot 10)", i, s.H)
		}
	}
}

// TestBuildShots_PublishesSecondBarrel: the fire record's second barrel flag is the published shot's.
func TestBuildShots_PublishesSecondBarrel(t *testing.T) {
	pos := []grammar.BipedPosition{posAt(10, 1_200_000, 1, 1, 90), posAt(10, 1_300_000, 1, 1, 90)}
	first, second := fireAt(1_200_000, 3, 90), fireAt(1_300_000, 3, 90)
	second.SecondBarrel = true
	shots, _, _ := buildShots(pos, []grammar.FireEvent{first, second}, grilleDeTest, occupantsPlats(map[uint32]int{10: 3}), nouveauViseur(pos, nil, nil))
	if len(shots) != 2 || shots[0].SecondBarrel || !shots[1].SecondBarrel {
		t.Fatalf("shots = %+v, want the second alone on the second barrel", shots)
	}
}

// TestBuildShots_PublishesOffsetInsideFrame : les tirs d une meme frame portent chacun leur decale
// `o` en millisecondes (le reste du partage de leur horodatage par le pas de la grille), sur la
// meme frame `T`, dans l ordre de leurs horodatages ; le tir qui tombe juste sur la borne de sa
// frame a `o` egal a 0 et le champ est omis du JSON.
func TestBuildShots_PublishesOffsetInsideFrame(t *testing.T) {
	var pos []grammar.BipedPosition
	for i := range uint64(20) {
		pos = append(pos, posAt(10, 1_000_000+i*20_000, 1, 1, 90))
	}
	// HORODATAGES DONNES HORS ORDRE : le tri publie doit les ranger par leur decale reel.
	events := []grammar.FireEvent{
		fireAt(1_260_000, 3, 90),
		fireAt(1_200_000, 3, 90), // sur la borne de sa frame
		fireAt(1_290_000, 3, 90),
		fireAt(1_230_000, 3, 90),
	}
	shots, _, cov := buildShots(pos, events, grilleDeTest, occupantsPlats(map[uint32]int{10: 3}), nouveauViseur(pos, nil, nil))
	if !cov.Balanced() {
		t.Errorf("fuite dans la couverture : %+v", cov)
	}
	if len(shots) != 4 {
		t.Fatalf("tirs publiés = %d, attendu 4 : %+v", len(shots), shots)
	}
	decoulesAttendus := []int{0, 30, 60, 90}
	for i, s := range shots {
		if s.T != 2 {
			t.Errorf("tir %d : frame %d, attendu 2 (les quatre tombent dans la meme frame)", i, s.T)
		}
		if s.O != decoulesAttendus[i] {
			t.Errorf("tir %d : decale %d ms, attendu %d ms (ordre des horodatages)", i, s.O, decoulesAttendus[i])
		}
	}
	// LE CHAMP EST OPTIONNEL : un decale nul est omis du JSON, un decale non nul est publie.
	pour, err := json.Marshal(shots[0])
	if err != nil {
		t.Fatalf("sérialisation du tir de borne : %v", err)
	}
	if strings.Contains(string(pour), `"o"`) {
		t.Errorf("JSON du tir de borne porte %q, attendu l omission du champ nul : %s", "o", pour)
	}
	pour, err = json.Marshal(shots[1])
	if err != nil {
		t.Fatalf("sérialisation du tir decale : %v", err)
	}
	if !strings.Contains(string(pour), `"o":30`) {
		t.Errorf("JSON du tir decale n porte pas %q : %s", `"o":30`, pour)
	}
}

// TestBuildShots_RejectsAmbiguous : deux slots du même joueur à l'instant -> le tir est publié sur
// le slot dont l'échantillon est le plus proche (à égalité, le plus petit), et MARQUÉ ambigu.
// LOCAL-CHANGE (infinite-theater-3d, nit-shots) : il n'était pas publié ; tout record de tir est un
// tir (shots_remplissage.go).
func TestBuildShots_RejectsAmbiguous(t *testing.T) {
	var pos []grammar.BipedPosition
	for i := range uint64(20) {
		ts := 1_000_000 + i*50_000
		pos = append(pos, posAt(10, ts, 1, 1, 90))
		pos = append(pos, posAt(11, ts, 5, 5, 90)) // même cap : ambigu
	}
	events := []grammar.FireEvent{fireAt(1_200_000, 3, 90), fireAt(1_300_000, 3, 90)}
	// DEUX slots pour le MEME joueur au meme instant : le rattachement est ambigu. Les deux slots
	// echantillonnent a l'instant meme : le plus petit porte le tir.
	shots, _, cov := buildShots(pos, events, grilleDeTest, occupantsPlats(map[uint32]int{10: 3, 11: 3}), nouveauViseur(pos, nil, nil))
	if len(shots) != len(events) {
		t.Fatalf("tirs publiés = %d, attendu %d : %+v", len(shots), len(events), shots)
	}
	for _, s := range shots {
		if s.Slot != 10 || s.X != 1 || s.Y != 1 {
			t.Errorf("tir = %+v, attendu sur le slot 10 en (1, 1)", s)
		}
	}
	if cov.Ambiguous != 0 || cov.Position == nil || cov.Position.Ambiguous != len(events) {
		t.Errorf("attendu %d tirs marques ambigus et aucun rejet, obtenu %+v / %+v", len(events), cov, cov.Position)
	}
	if !cov.Balanced() {
		t.Errorf("fuite dans la couverture : %+v", cov)
	}
}
