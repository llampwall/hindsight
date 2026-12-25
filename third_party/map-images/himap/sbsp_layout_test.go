// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE (infinite-theater-3d, fix/own-sbsp): ported from The Library's copy of this package
// (sbsp_layout_test.go), without its schema inventory check (that inventory is not in this repo;
// sbsp_digest_gamefiles_test.go checks the table against every installed sbsp instead).
package himap

import "testing"

// TestSbspTableRecordSizes holds the table's record sizes equal to the strides the readers use,
// every name the readers resolve present once, the offsets in order, and the world bounds inside
// the root struct, between two tag-block fields and overlapping neither.
func TestSbspTableRecordSizes(t *testing.T) {
	for _, c := range []struct {
		name string
		want int
	}{
		{instancesBlockName, instanceStride},
		{physicsBlockName, 192},
	} {
		r := sbspBlockRank(c.name)
		if r < 0 {
			t.Errorf("%q is not in the table", c.name)
			continue
		}
		if got := sbspRootBlocks[r].recordSize; got != c.want {
			t.Errorf("%q: table record %d bytes, reader %d", c.name, got, c.want)
		}
		if got := sbspBlockName(r); got != c.name {
			t.Errorf("rank %d: name %q, want %q", r, got, c.name)
		}
	}
	seen := map[string]bool{}
	prev := -1
	for i, f := range sbspRootBlocks {
		if f.off < prev+20 {
			t.Errorf("rank %d: offset %#x overlaps the field at %#x", i, f.off, prev)
		}
		prev = f.off
		if f.name != "" && seen[f.name] {
			t.Errorf("%q named twice", f.name)
		}
		seen[f.name] = true
	}
	if last := sbspRootBlocks[len(sbspRootBlocks)-1].off + 20; last > sbspRootSize {
		t.Errorf("last tag-block field ends at %#x, past the root struct (%d bytes)", last, sbspRootSize)
	}
	lo, hi := sbspWorldBoundsOff, sbspWorldBoundsOff+sbspWorldBoundsSize
	k := -1
	for i, f := range sbspRootBlocks {
		if f.off < lo {
			k = i
		}
	}
	if k < 0 || k+1 >= len(sbspRootBlocks) {
		t.Fatalf("world bounds at %#x are not between two tag-block fields", lo)
	}
	if sbspRootBlocks[k].off+20 > lo || hi > sbspRootBlocks[k+1].off {
		t.Errorf("world bounds [%#x,%#x) overlap the fields at %#x and %#x", lo, hi,
			sbspRootBlocks[k].off, sbspRootBlocks[k+1].off)
	}
}
