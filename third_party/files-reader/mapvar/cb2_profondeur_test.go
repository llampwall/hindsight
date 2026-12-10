package mapvar

// A map.mvar comes from a download: a struct inside a struct, a million deep, must not recurse
// until the Go stack overflows (a fatal error no recover can catch).

import (
	"encoding/binary"
	"errors"
	"testing"
)

// docImbrique writes a root struct whose field 3 is a struct whose field 3 is a struct, and so
// on, `niveaux` structs deep (2 bytes a level while the lengths stay short).
func docImbrique(niveaux int) []byte {
	tag := byte(3<<5 | btStruct)
	// lens[k]: the length of the body of the struct k levels deep (tag + the inner value).
	lens := make([]int, niveaux+1)
	valeur := 1 // the innermost value, an empty struct: one length byte (0)
	for k := 1; k <= niveaux; k++ {
		lens[k] = 1 + valeur
		valeur = len(binary.AppendUvarint(nil, uint64(lens[k]))) + lens[k]
	}
	doc := make([]byte, 0, valeur)
	for k := niveaux; k >= 1; k-- {
		doc = binary.AppendUvarint(doc, uint64(lens[k]))
		doc = append(doc, tag)
	}
	return append(doc, 0)
}

func TestParse_ImbricationExcessiveRendUneErreur(t *testing.T) {
	_, err := Parse(docImbrique(1_000_000))
	if !errors.Is(err, ErrCompteHorsBornes) {
		t.Fatalf("1 000 000 levels: error %v, want ErrCompteHorsBornes", err)
	}
}

func TestParse_ImbricationReelleReste(t *testing.T) {
	if _, err := Parse(docImbrique(20)); err != nil {
		t.Fatalf("20 levels (real variants reach 15): %v", err)
	}
}
