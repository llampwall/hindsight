package himap

import (
	"encoding/binary"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
	"testing"
)

func TestSelectionRepresentation(t *testing.T) {
	a, b := &modeleVariante{}, &modeleVariante{}
	// LOCAL-CHANGE (infinite-theater-3d, onyx): type 9's unmatched objects resolve to record 789,
	// which draws another geometry than the type's model; type 7's to record 123, b.
	c := &modeleVariante{modelePose: modelePose{asset: &RuntimeGeoAsset{}}}
	n, absent, defaut := int32(123), int32(456), int32(789)
	reps := &representationsVariante{
		modeles: map[cleRepresentation]*modeleVariante{{7, n}: b, {9, defaut}: c},
		retenues: map[cleObjetRepresentation]int32{
			{9, int64(absent)}: defaut, {9, sansID}: defaut,
		},
	}
	for _, tc := range []struct {
		name  string
		o     mapvar.Object
		want  *modeleVariante
		repli bool
	}{
		{"trouvee", mapvar.Object{TypeID: 7, RepresentationID: &n}, b, false},
		{"autre type", mapvar.Object{TypeID: 8, RepresentationID: &n}, a, true},
		{"inconnue", mapvar.Object{TypeID: 7, RepresentationID: &absent}, a, true},
		{"absente", mapvar.Object{TypeID: 7}, a, true},
		{"inconnue, record du jeu", mapvar.Object{TypeID: 9, RepresentationID: &absent}, c, true},
		{"absente, record du jeu", mapvar.Object{TypeID: 9}, c, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, repli := selectionRepresentation(tc.o, a, reps)
			if got != tc.want || repli != tc.repli {
				t.Fatalf("selection %p repli %v", got, repli)
			}
		})
	}
}

// TestCombleTrous (LOCAL-CHANGE (infinite-theater-3d)): a representation palette's empty slot
// keeps the type's default material at that rank.
func TestCombleTrous(t *testing.T) {
	got := combleTrous([]uint32{0xffffffff, 0x20, 0x30, 0xffffffff}, []uint32{0x1, 0x2, 0x3})
	want := []uint32{0x1, 0x20, 0x30, 0}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("combleTrous = %x, want %x", got, want)
		}
	}
	if combleTrous(nil, []uint32{1}) != nil {
		t.Fatal("nil list filled")
	}
	if len(palettesRepresentations(make([]byte, 16))) != 0 {
		t.Fatal("invalid tag read")
	}
}

// TestForgeRepresentationIndex (LOCAL-CHANGE (infinite-theater-3d, onyx)): the game's record
// choice: the named record, else the Default Representation, else record 0.
func TestForgeRepresentationIndex(t *testing.T) {
	noms := []uint32{0xa, 0xb, 0xc}
	for _, tc := range []struct {
		name     string
		rep, def uint32
		want     int
	}{
		{"named record", 0xc, 0xb, 2},
		{"default representation", 0xd, 0xb, 1},
		{"no id, default representation", 0, 0xb, 1},
		{"record 0", 0xd, 0xe, 0},
		{"record 0, no default", 0xffffffff, 0, 0},
	} {
		if got := ForgeRepresentationIndex(noms, tc.rep, tc.def); got != tc.want {
			t.Errorf("%s: %d, want %d", tc.name, got, tc.want)
		}
	}
	if got := ForgeRepresentationIndex(nil, 0xa, 0xa); got != -1 {
		t.Errorf("no record: %d, want -1", got)
	}
}

func TestRefsRepresentationsInvalides(t *testing.T) {
	tag := make([]byte, 128)
	binary.LittleEndian.PutUint32(tag[0x28:], 128)
	if len(refsRepresentations(tag)) != 0 {
		t.Fatal("tag invalide accepte")
	}
}
