// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package soundtags

import (
	"encoding/binary"
	"math"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
)

// TestLoopMaxRadiusReadsItsOwnOffset: a looping sound's radius is read at +0x58, not at the
// one-shot's +0x1c; a tag too short for it reads none.
func TestLoopMaxRadiusReadsItsOwnOffset(t *testing.T) {
	b := make([]byte, fixedHeader+LoopMaxRadiusOff+4)
	binary.LittleEndian.PutUint32(b, tagMagic)
	binary.LittleEndian.PutUint32(b[0x38:], fixedHeader)
	binary.LittleEndian.PutUint32(b[fixedHeader+MaxRadiusOff:], math.Float32bits(7))
	binary.LittleEndian.PutUint32(b[fixedHeader+LoopMaxRadiusOff:], math.Float32bits(20))
	tag, err := announcer.ParseTag(b)
	if err != nil {
		t.Fatalf("ParseTag: %v", err)
	}
	if v, ok := LoopMaxRadius(tag); !ok || v != 20 {
		t.Fatalf("LoopMaxRadius = %v, %v; want 20, true", v, ok)
	}
	short := make([]byte, fixedHeader+0x20)
	binary.LittleEndian.PutUint32(short, tagMagic)
	binary.LittleEndian.PutUint32(short[0x38:], fixedHeader)
	tag, err = announcer.ParseTag(short)
	if err != nil {
		t.Fatalf("ParseTag: %v", err)
	}
	if v, ok := LoopMaxRadius(tag); ok {
		t.Fatalf("LoopMaxRadius on a short tag = %v, true; want false", v)
	}
}
