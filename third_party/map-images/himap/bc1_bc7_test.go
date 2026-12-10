// LOCAL-CHANGE (infinite-theater-3d, onyx): bc1_bc7.go's BC1 -> BC7 conversion, decoded both ways.
package himap

import (
	"encoding/binary"
	"math/rand"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/bitmapdecode"
)

// TestBC1VersBC7 converts random BC1 blocks (four-color, three-color on its endpoints, three-color
// with its half point, three-color with transparent black) and compares the decoded pixels: within 2
// levels per channel for the mode 5 blocks, 12 for the half-point blocks (BC7 has no 1/2 weight).
func TestBC1VersBC7(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	const w, h = 64, 16 // 64 blocks
	src := make([]byte, (w/4)*(h/4)*8)
	mode5 := make([]bool, (w/4)*(h/4))
	half := make([]bool, (w/4)*(h/4))
	for i := range mode5 {
		b := src[i*8 : i*8+8]
		c0, c1 := uint16(rng.Intn(65536)), uint16(rng.Intn(65536))
		sel := rng.Uint32()
		switch i % 4 {
		case 0: // four-color
			if c0 <= c1 {
				c0, c1 = c1+1, c0
				if c0 == 0 {
					c0, c1 = 1, 0
				}
			}
			mode5[i] = true
		case 1: // three-color, endpoints only
			if c0 > c1 {
				c0, c1 = c1, c0
			}
			sel &= 0x55555555
			mode5[i] = true
		case 2: // three-color with its half point, no black: re-encoded
			if c0 > c1 {
				c0, c1 = c1, c0
			}
			for p := range 16 { // index 3 (black) becomes 2 (half)
				if sel>>(2*p)&3 == 3 {
					sel &^= 1 << (2 * p)
				}
			}
			sel = sel&^3 | 2 // pixel 0 on the half point
			half[i] = true
		default: // three-color with half point and transparent black: re-encoded
			if c0 > c1 {
				c0, c1 = c1, c0
			}
			sel |= 0x3 // pixel 0 transparent black
		}
		binary.LittleEndian.PutUint16(b[0:], c0)
		binary.LittleEndian.PutUint16(b[2:], c1)
		binary.LittleEndian.PutUint32(b[4:], sel)
	}
	bc7, err := bc1VersBC7(src, w, h)
	if err != nil {
		t.Fatal(err)
	}
	f1, _ := bitmapdecode.Lookup(formatBC1)
	f7, _ := bitmapdecode.Lookup(formatBC7)
	want, err := f1.Decode(src, w, h, bitmapdecode.Tight)
	if err != nil {
		t.Fatal(err)
	}
	got, err := f7.Decode(bc7, w, h, bitmapdecode.Tight)
	if err != nil {
		t.Fatal(err)
	}
	worst5, worstHalf, worstBlack := 0, 0, 0
	for y := range h {
		for x := range w {
			blk := (y/4)*(w/4) + x/4
			for c := range 3 {
				i := (y*w+x)*4 + c
				d := int(got.Pix[i]) - int(want.Pix[i])
				d = max(d, -d)
				switch {
				case mode5[blk]:
					worst5 = max(worst5, d)
				case half[blk]:
					worstHalf = max(worstHalf, d)
				default:
					worstBlack = max(worstBlack, d)
				}
			}
			if i := (y*w + x) * 4; mode5[blk] && got.Pix[i+3] != 255 {
				t.Fatalf("pixel (%d, %d): alpha %d", x, y, got.Pix[i+3])
			}
		}
	}
	// The black case (black off the endpoints' line, transparent) is measured, not bounded: one
	// BC7 subset cannot hold it, and how often the game's BC1 maps use it is counted on the files.
	t.Logf("worst channel error: mode 5 %d, half point %d, transparent black %d", worst5, worstHalf, worstBlack)
	if worst5 > 2 {
		t.Errorf("mode 5 blocks off by %d levels", worst5)
	}
	if worstHalf > 12 {
		t.Errorf("half-point blocks off by %d levels", worstHalf)
	}
}

// TestBC1Sortie: the read-time scan counts the blocks the conversion re-encodes, and Sortie turns a
// BC1 bitmap's levels into BC7 down to 1 x 1.
func TestBC1Sortie(t *testing.T) {
	rng := rand.New(rand.NewSource(5))
	src := make([]byte, (16/4)*(16/4)*8)
	rng.Read(src)
	_, n, err := bc1VersBC7Compte(src, 16, 16)
	if err != nil {
		t.Fatal(err)
	}
	if got := bc1SansMode5(src); got != n || n == 0 {
		t.Fatalf("scan %d, conversion re-encoded %d (want equal, nonzero on random blocks)", got, n)
	}
	s, err := (&BlocsBC{Format: formatBC1, Niveaux: []NiveauBC{{L: 16, H: 16, Octets: src}}}).Sortie()
	if err != nil {
		t.Fatal(err)
	}
	if s.Format != formatBC7 || len(s.Niveaux) != 5 || len(s.Niveaux[0].Octets) != 16*16 {
		t.Fatalf("Sortie: format %d, %d levels, %d bytes at 16", s.Format, len(s.Niveaux), len(s.Niveaux[0].Octets))
	}
}
