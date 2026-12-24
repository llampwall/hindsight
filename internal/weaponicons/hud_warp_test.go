// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weaponicons

import (
	"encoding/binary"
	"math"
	"testing"
)

// buildWarpTag builds a `ucsh` tag by hand: a root block with the `warp params` block field at
// warpParamsField and a child block of the given entries.
func buildWarpTag(entries []struct {
	name                  uint32
	scale, center, offset [3]float32
	tess                  [2]int32
	descale               float32
	flags                 byte
}) []byte {
	const hdr = 0x50
	blockTab := hdr
	structTab := blockTab + 2*0x10
	rootAbs := structTab + 2*0x20
	rootSize := warpParamsField + 0x14
	childAbs := rootAbs + rootSize
	childSize := len(entries) * warpParamsStride
	tag := make([]byte, childAbs+childSize)
	binary.LittleEndian.PutUint32(tag[0:], tagMagicUCSH)
	binary.LittleEndian.PutUint32(tag[0x1c:], 2) // BlockCount
	binary.LittleEndian.PutUint32(tag[0x20:], 2) // StructCount
	binary.LittleEndian.PutUint32(tag[0x38:], hdr)
	binary.LittleEndian.PutUint32(tag[blockTab:], uint32(rootSize))
	binary.LittleEndian.PutUint64(tag[blockTab+8:], uint64(rootAbs))
	binary.LittleEndian.PutUint32(tag[blockTab+0x10:], uint32(childSize))
	binary.LittleEndian.PutUint64(tag[blockTab+0x10+8:], uint64(childAbs))
	// struct 0: MainStruct on block 0 (all zero); struct 1: TagBlock, target 1, owner 0.
	s := structTab + 0x20
	binary.LittleEndian.PutUint16(tag[s+0x10:], 1)
	binary.LittleEndian.PutUint32(tag[s+0x14:], 1)
	binary.LittleEndian.PutUint32(tag[s+0x18:], 0)
	binary.LittleEndian.PutUint32(tag[s+0x1C:], warpParamsField)
	binary.LittleEndian.PutUint32(tag[rootAbs+warpParamsField+0x10:], uint32(len(entries)))
	for i, e := range entries {
		x := childAbs + i*warpParamsStride
		binary.LittleEndian.PutUint32(tag[x:], e.name)
		for k := 0; k < 3; k++ {
			binary.LittleEndian.PutUint32(tag[x+0x04+4*k:], math.Float32bits(e.scale[k]))
			binary.LittleEndian.PutUint32(tag[x+0x10+4*k:], math.Float32bits(e.center[k]))
			binary.LittleEndian.PutUint32(tag[x+0x1c+4*k:], math.Float32bits(e.offset[k]))
		}
		binary.LittleEndian.PutUint32(tag[x+0x28:], uint32(e.tess[0]))
		binary.LittleEndian.PutUint32(tag[x+0x2c:], uint32(e.tess[1]))
		binary.LittleEndian.PutUint32(tag[x+0x30:], math.Float32bits(e.descale))
		tag[x+0x34] = e.flags
		tag[x+0x35] = 0xcd // pad, ignored
	}
	return tag
}

func TestReadHudWarpsSynthetic(t *testing.T) {
	tag := buildWarpTag([]struct {
		name                  uint32
		scale, center, offset [3]float32
		tess                  [2]int32
		descale               float32
		flags                 byte
	}{
		{0xfe55f816, [3]float32{0.875, 0.91, 0.71}, [3]float32{0, 0, 0.15}, [3]float32{0, 0, 0.16}, [2]int32{20, 20}, 0.0065, 1},
		{0x12345678, [3]float32{1, 2, 3}, [3]float32{4, 5, 6}, [3]float32{7, 8, 9}, [2]int32{3, 4}, 0, 0xfe},
	})
	got, err := ReadHudWarps(tag)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("got %d entries, want 2: %+v", len(got), got)
	}
	want := map[string]HudWarpParams{
		"fe55f816": {Scale: [3]float64{0.875, 0.91, 0.71}, Center: [3]float64{0, 0, 0.15}, Offset: [3]float64{0, 0, 0.16}, Tess: [2]int{20, 20}, Descale: 0.0065, Enabled: true},
		"12345678": {Scale: [3]float64{1, 2, 3}, Center: [3]float64{4, 5, 6}, Offset: [3]float64{7, 8, 9}, Tess: [2]int{3, 4}, Descale: 0, Enabled: false},
	}
	for k, w := range want {
		if got[k] != w {
			t.Errorf("%s: got %+v, want %+v", k, got[k], w)
		}
	}
}

func TestReadHudWarpsNoBlock(t *testing.T) {
	tag := buildWarpTag(nil)
	// Point the block field elsewhere: the reader must refuse rather than read another block.
	s := 0x50 + 2*0x10 + 0x20
	binary.LittleEndian.PutUint32(tag[s+0x1C:], warpParamsField+0x14)
	if _, err := ReadHudWarps(tag); err == nil {
		t.Fatal("read warps from a tag with no warp params block")
	}
}
