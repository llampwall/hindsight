package signaux

import "testing"

// statborg_entree_test.go (LOCAL-CHANGE, infinite-theater-3d): i57 is reached past i28..i56 walked at
// their real widths, and read in the sparse match-start form.

type bitsOut struct {
	b []byte
	n int
}

func (w *bitsOut) put(v uint64, width int) {
	for i := width - 1; i >= 0; i-- {
		if w.n%8 == 0 {
			w.b = append(w.b, 0)
		}
		if v>>uint(i)&1 == 1 {
			w.b[w.n/8] |= 1 << uint(7-w.n%8)
		}
		w.n++
	}
}

// putVar writes a varwidth value of 8 << sel bits.
func (w *bitsOut) putVar(sel int, v uint64) {
	w.put(uint64(sel), 2)
	w.put(v, 8<<uint(sel))
}

func (w *bitsOut) header(slot int) {
	w.put(1, 1)             // delta record
	w.put(uint64(slot), 14) // slot
	w.put(0b10, 2)          // generation 1, base-state selector 0
}

func TestStatborgEntreeDenseReachedPastFinalized(t *testing.T) {
	w := &bitsOut{}
	w.put(0, 5) // leading bits
	w.header(14)
	w.put(1, 1) // dense
	mask := uint64(1)<<0 | uint64(1)<<30 | uint64(1)<<56 | uint64(1)<<57
	w.put(mask, 64)
	// i0: round 1 in both headers, A = 3, B = 2, no flags.
	w.put(1, 5)
	w.put(1, 5)
	w.putVar(0, 3)
	w.putVar(0, 2)
	w.put(0, 2)
	// i30: finalized, mask bits 0 and 3; per bit {1} then {0, 16-bit value}.
	w.put(1<<0|1<<3, 32)
	for range 2 {
		w.put(1, 1)
		w.put(0, 1)
		w.putVar(1, 0xBEEF)
	}
	// i56: 32 x R(2).
	w.put(0xFFFF_FFFF_FFFF_FFFF, 64)
	// i57: film index 6, team 1, type 0.
	w.put(6<<16|1, 32)
	w.put(0, 8)
	w.put(0, 128) // tail

	found := false
	for _, r := range scanFrameForRecords(w.b, 5000) {
		v, ok := r.Comps[StatborgEntreeComp]
		if r.Slot != 14 || !ok {
			continue
		}
		found = true
		if v.A != 6 || v.B != 1 || r.Round != 1 || r.TimeMS != 5000 {
			t.Fatalf("entry = %+v round %d t %d, want film index 6 team 1 round 1 t 5000", v, r.Round, r.TimeMS)
		}
	}
	if !found {
		t.Fatal("no record of slot 14 carries the i57 entry")
	}
}

func TestStatborgEntreeSparseMatchStart(t *testing.T) {
	w := &bitsOut{}
	w.put(0, 3)
	w.header(20)
	w.put(0, 1)  // sparse
	w.put(1, 3)  // one component
	w.put(57, 6) // i57
	w.put(5<<16|0, 32)
	w.put(0, 8)
	w.put(0, 128)
	var got []int64
	for _, r := range scanFrameForRecords(w.b, 0) {
		if v, ok := r.Comps[StatborgEntreeComp]; ok && r.Slot == 20 {
			got = append(got, v.A, v.B)
		}
	}
	if len(got) != 2 || got[0] != 5 || got[1] != 0 {
		t.Fatalf("slot 20 entries = %v, want [5 0]", got)
	}
}

func TestStatborgEntreeRefusesOutsideLimits(t *testing.T) {
	cases := []struct {
		slot       int
		entry      uint64
		typ        uint64
		acceptable bool
	}{
		{12, 3<<16 | 1, 0, true},
		{8, 3<<16 | 1, 0, false},   // team slot
		{12, 3<<16 | 2, 0, false},  // team 2
		{12, 40<<16 | 0, 0, false}, // film index past the table
		{12, 3<<16 | 0, 1, false},  // type 1
	}
	for _, c := range cases {
		if _, ok := entreeAcceptable(c.slot, c.entry, c.typ); ok != c.acceptable {
			t.Errorf("slot %d entry %#x type %d: acceptable = %v, want %v", c.slot, c.entry, c.typ, ok, c.acceptable)
		}
	}
}
