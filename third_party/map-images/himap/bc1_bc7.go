// LOCAL-CHANGE (infinite-theater-3d, onyx): bc1_bc7.go — a BC1 level converted block for block to
// BC7, so the game's BC1 layer maps join the viewer's BC7 texture arrays (no array of their own).
//
// A four-color BC1 block (c0 > c1) is c0, c1 and the two colors at 1/3 and 2/3 between them. BC7
// mode 5 has 7-bit color endpoints and 2-bit indices whose weights are 0, 21/64, 43/64 and 1: the
// same four colors within a level (the endpoints' 5/6-bit values land within 1 of their 7-bit
// expansion, 21/64 is 1/3 within 0.5%), with an opaque alpha. A three-color block (c0 <= c1: the
// half point and transparent black) that uses more than its two endpoints has no mode 5 form: it is
// decoded and encoded by bcn, as are the tail levels.
package himap

import (
	"encoding/binary"
	"fmt"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/bitmapdecode"
	"github.com/woozymasta/bcn"
)

// bc1VersBC7 converts a w x h BC1 level (rows packed) to BC7, block for block.
func bc1VersBC7(src []byte, w, h int) ([]byte, error) {
	out, _, err := bc1VersBC7Compte(src, w, h)
	return out, err
}

// bc1VersBC7Compte is bc1VersBC7, with the count of blocks re-encoded.
func bc1VersBC7Compte(src []byte, w, h int) ([]byte, int, error) {
	reencodes := 0
	bx, by := max((w+3)/4, 1), max((h+3)/4, 1)
	if len(src) < bx*by*8 {
		return nil, 0, fmt.Errorf("himap: BC1 level %dx%d: %d bytes", w, h, len(src))
	}
	out := make([]byte, bx*by*16)
	var pix []byte // the level decoded, once, for the blocks mode 5 cannot hold
	for i := range bx * by {
		blk, ok := bc1Mode5(src[i*8 : i*8+8])
		if !ok {
			if pix == nil {
				fm, _ := bitmapdecode.Lookup(formatBC1)
				img, err := fm.Decode(src, w, h, bitmapdecode.Tight)
				if err != nil {
					return nil, 0, err
				}
				pix = img.Pix
			}
			var bloc [64]byte
			x0, y0 := (i%bx)*4, (i/bx)*4
			for y := range 4 {
				for x := range 4 {
					sx, sy := min(x0+x, w-1), min(y0+y, h-1)
					copy(bloc[(y*4+x)*4:], pix[(sy*w+sx)*4:(sy*w+sx)*4+4])
				}
			}
			enc, err := bcn.EncodeBC7WithOptions(bloc[:], 4, 4, &bcn.EncodeOptions{QualityLevel: 8, Workers: 1})
			if err != nil {
				return nil, 0, err
			}
			copy(blk[:], enc)
			reencodes++
		}
		copy(out[i*16:], blk[:])
	}
	return out, reencodes, nil
}

// bc1SansMode5 counts the blocks of a BC1 level that bc1Mode5 cannot hold (re-encoded by
// bc1VersBC7), without converting anything.
func bc1SansMode5(src []byte) int {
	n := 0
	for i := 0; i+8 <= len(src); i += 8 {
		c0, c1 := binary.LittleEndian.Uint16(src[i:]), binary.LittleEndian.Uint16(src[i+2:])
		// Some index is 2 or 3: some pair has its high bit set.
		if c0 <= c1 && binary.LittleEndian.Uint32(src[i+4:])&0xAAAAAAAA != 0 {
			n++
		}
	}
	return n
}

// bc1Mode5 is the BC7 mode 5 block of BC1 block `b`, false for a three-color block that uses its
// half point or its transparent black.
func bc1Mode5(b []byte) ([16]byte, bool) {
	c0, c1 := binary.LittleEndian.Uint16(b[0:]), binary.LittleEndian.Uint16(b[2:])
	sel := binary.LittleEndian.Uint32(b[4:])
	var idx [16]uint
	for p := range 16 {
		i := uint(sel>>(2*p)) & 3
		if c0 <= c1 && i >= 2 {
			return [16]byte{}, false
		}
		// BC1 order c0, c1, 1/3, 2/3; mode 5 order e0, 21/64, 43/64, e1.
		idx[p] = [4]uint{0, 3, 1, 2}[i]
	}
	e0, e1 := rgb565Vers7(c0), rgb565Vers7(c1)
	// The anchor (pixel 0) index has its top bit implied 0: swap the endpoints otherwise.
	if idx[0] >= 2 {
		e0, e1 = e1, e0
		for p := range idx {
			idx[p] = 3 - idx[p]
		}
	}
	var w bitsBC7
	w.put(1<<5, 6) // mode 5
	w.put(0, 2)    // no rotation
	for c := range 3 {
		w.put(uint64(e0[c]), 7)
		w.put(uint64(e1[c]), 7)
	}
	w.put(255, 8) // alpha endpoints: opaque
	w.put(255, 8)
	w.put(uint64(idx[0]), 1)
	for p := 1; p < 16; p++ {
		w.put(uint64(idx[p]), 2)
	}
	w.put(0, 31) // alpha indices
	return w.octets(), true
}

// rgb565Vers7 is the 7-bit endpoint whose BC7 expansion ((e << 1) | (e >> 6)) is within 1 of the
// 5:6:5 color's 8-bit expansion.
func rgb565Vers7(c uint16) [3]uint8 {
	r, g, b := uint8(c>>11)&31, uint8(c>>5)&63, uint8(c)&31
	r8, g8, b8 := r<<3|r>>2, g<<2|g>>4, b<<3|b>>2
	return [3]uint8{r8 >> 1, g8 >> 1, b8 >> 1}
}

// bitsBC7 writes a 128-bit block from its least significant bit.
type bitsBC7 struct {
	lo, hi uint64
	n      uint
}

func (w *bitsBC7) put(v uint64, n uint) {
	for i := range n {
		if v>>i&1 == 1 {
			if w.n < 64 {
				w.lo |= 1 << w.n
			} else {
				w.hi |= 1 << (w.n - 64)
			}
		}
		w.n++
	}
}

func (w *bitsBC7) octets() [16]byte {
	var out [16]byte
	binary.LittleEndian.PutUint64(out[0:], w.lo)
	binary.LittleEndian.PutUint64(out[8:], w.hi)
	return out
}
