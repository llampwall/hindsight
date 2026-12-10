// LOCAL-CHANGE (infinite-theater-3d, onyx): blocs_bc.go — the game's own BC blocks passed through.
//
// A layer color map stored as BC7 and a layer normal map stored as BC5 (signed) go into the GLB as
// the game's blocks in a KTX2 container of the same format, not decoded and encoded again: no
// encode time, and the game's exact pixels. The files hold the levels from the base down to 128
// (one resource each, rows pitched to 256 bytes); the level the build's size rule picks and every
// level below it are taken as they are, and the small tail (64 down to 1) is encoded here from the
// smallest level the files hold.
package himap

import (
	"encoding/binary"
	"fmt"
	"image"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/bitmapdecode"
	"github.com/woozymasta/bcn"
)

// The engine formats passed through: BC7 and BC1 (converted block for block to BC7, bc1VersBC7),
// and a normal map's signed BC5.
const (
	formatBC1  = 14
	formatBC5S = 39
	formatBC7  = 49
)

// NiveauBC is one level's blocks, rows packed.
type NiveauBC struct {
	L, H   int
	Octets []byte
}

// BlocsBC is a bitmap's BC levels as the game stores them, largest first: the level the build
// keeps and every level the files hold below it. Sortie gives the levels the GLB carries.
type BlocsBC struct {
	Format  int // the game's format: formatBC7, formatBC5S or formatBC1
	Niveaux []NiveauBC
	// Reencodes: the blocks of a BC1 bitmap that have no BC7 mode 5 form (bc1Mode5), encoded from
	// their pixels by Sortie.
	Reencodes int
}

// DeBC1 says whether the game stores the bitmap as BC1 (the GLB carries it as BC7, bc1VersBC7).
func (b *BlocsBC) DeBC1() bool { return b.Format == formatBC1 }

// FormatSortie is the format the GLB carries the bitmap in: BC7 for a BC1 bitmap, its own otherwise.
func (b *BlocsBC) FormatSortie() int {
	if b.DeBC1() {
		return formatBC7
	}
	return b.Format
}

// Sortie gives the levels the GLB carries, down to 1 x 1: a BC1 bitmap's levels converted to BC7
// (bc1VersBC7), and the tail under the smallest level the files hold encoded from it. The heavy part
// of the passthrough, run in the GLB writer's parallel image encodes (ecritImagesDifferees), not in
// the serial texture read.
func (b *BlocsBC) Sortie() (*BlocsBC, error) {
	out := &BlocsBC{Format: b.FormatSortie(), Niveaux: make([]NiveauBC, 0, len(b.Niveaux)+8)}
	for _, n := range b.Niveaux {
		if b.DeBC1() {
			octets, err := bc1VersBC7(n.Octets, n.L, n.H)
			if err != nil {
				return nil, err
			}
			n = NiveauBC{L: n.L, H: n.H, Octets: octets}
		}
		out.Niveaux = append(out.Niveaux, n)
	}
	fm, _ := bitmapdecode.Lookup(out.Format)
	if err := out.completeQueue(fm); err != nil {
		return nil, err
	}
	return out, nil
}

// LitBlocsBC reads bitmap `id`'s blocks from the level `LitBitmap` reads at cap `cote` down to the
// smallest level the files hold. Nil with no error when the bitmap is not passed through: another
// format, pixels inline, a non-square base, or a level the cap would not keep as it is (the cap
// below the smallest level in the files).
func LitBlocsBC(idx *ModuleIndex, id uint32, cote int) (*BlocsBC, error) {
	b, _, err := litBlocsBC(idx, id, cote)
	return b, err
}

// litBlocsBC is LitBlocsBC, with whether the bitmap's curve is sRGB.
func litBlocsBC(idx *ModuleIndex, id uint32, cote int) (*BlocsBC, bool, error) {
	m, f, ok := idx.entree(id)
	if !ok || f.Group != GroupeBitmap || f.ActualResourceSize > 0 {
		return nil, false, nil
	}
	brut, err := m.Extract(f)
	if err != nil {
		return nil, false, err
	}
	tag := brut
	if n := f.HeaderSize + f.TagDataSize; n > 0 && n <= len(brut) {
		tag = brut[:n]
	}
	e, err := litEnteteBitmap(tag)
	if err != nil {
		return nil, false, err
	}
	// One bitmap (not an array), square, of a passed-through format.
	if (e.format != formatBC7 && e.format != formatBC5S && e.format != formatBC1) || e.larg != e.haut || e.larg < 4 || e.nombre > 1 || e.prof > 1 {
		return nil, false, nil
	}
	srgb := courbeEnSRGB(e.courbe)
	fm, ok := bitmapdecode.Lookup(e.format)
	if !ok {
		return nil, false, nil
	}
	niveaux, err := niveauxBitmap(m, f, e.nombre)
	if err != nil || len(niveaux) == 0 {
		return nil, false, err
	}
	// The level LitBitmap keeps (lisNiveaux): the largest whose side fits the cap.
	k0 := -1
	for k := range niveaux {
		if max(e.larg>>k, 1) <= cote {
			k0 = k
			break
		}
	}
	if k0 < 0 {
		return nil, false, nil // the cap is under every level in the files: LitBitmap halves the smallest
	}
	b := &BlocsBC{Format: e.format}
	for k := k0; k < len(niveaux); k++ {
		r := niveaux[len(niveaux)-1-k]
		c := max(e.larg>>k, 1)
		octets, err := m.Extract(r)
		if err != nil {
			return nil, false, err
		}
		d := r.Donnees(octets)
		t, err := fm.TightLevel(d, c, c, fm.ResourceLayout(len(d), c, c))
		if err != nil {
			return nil, false, err
		}
		if b.DeBC1() {
			b.Reencodes += bc1SansMode5(t)
		}
		b.Niveaux = append(b.Niveaux, NiveauBC{L: c, H: c, Octets: append([]byte(nil), t...)})
	}
	return b, srgb, nil
}

// LitBitmapBC is LitBitmap with the game's blocks kept (Texture.Blocs) when the bitmap passes
// through (LitBlocsBC); the image is then the first kept level decoded, the level LitBitmap
// decodes. Any other bitmap, or blocks that cannot be read, takes LitBitmap.
func LitBitmapBC(idx *ModuleIndex, id uint32, cote int) (Texture, error) {
	b, srgb, err := litBlocsBC(idx, id, cote)
	if err != nil || b == nil {
		return LitBitmap(idx, id, cote)
	}
	fm, _ := bitmapdecode.Lookup(b.Format)
	n := b.Niveaux[0]
	img, err := fm.Decode(n.Octets, n.L, n.H, bitmapdecode.Tight)
	if err != nil {
		return LitBitmap(idx, id, cote)
	}
	return Texture{Image: img, SRGB: srgb, Blocs: b}, nil
}

// completeQueue encodes the levels under the smallest one held, down to 1 x 1, from that level
// decoded and halved (demiImage), in the same format. A tail level is 64 texels or fewer: the
// fastest BC7 setting (about 2 ms per tail against 115 ms at bcn's default, measured 2026-12-01).
func (b *BlocsBC) completeQueue(fm bitmapdecode.Format) error {
	last := b.Niveaux[len(b.Niveaux)-1]
	if last.L <= 1 {
		return nil
	}
	img, err := fm.Decode(last.Octets, last.L, last.H, bitmapdecode.Tight)
	if err != nil {
		return fmt.Errorf("himap: BC tail: %w", err)
	}
	for img.Rect.Dx() > 1 {
		img = demiImage(img)
		octets, err := encodeBC(b.Format, img)
		if err != nil {
			return fmt.Errorf("himap: BC tail %dx%d: %w", img.Rect.Dx(), img.Rect.Dy(), err)
		}
		b.Niveaux = append(b.Niveaux, NiveauBC{L: img.Rect.Dx(), H: img.Rect.Dy(), Octets: octets})
	}
	return nil
}

func encodeBC(format int, img *image.NRGBA) ([]byte, error) {
	w, h := img.Rect.Dx(), img.Rect.Dy()
	if format == formatBC5S {
		return bcn.EncodeBC5S(img.Pix, w, h)
	}
	return bcn.EncodeBC7WithOptions(img.Pix, w, h, &bcn.EncodeOptions{QualityLevel: 1, Workers: 1})
}

// A KTX2 image's MIME type, and the glTF extension a texture names it through (three.js's
// GLTFLoader hands any image it names to its KTX2 loader, which the viewer extends to BC formats).
const (
	mimeKTX2  = "image/ktx2"
	extBasisu = "KHR_texture_basisu"
)

// The KTX2 vkFormats written (Vulkan's VkFormat).
const (
	vkBC5SNorm = 142
	vkBC7SRGB  = 146
	vkBC7UNorm = 145
)

// Data format descriptor values (Khronos Data Format Specification 1.3).
const (
	dfModelBC5     = 132
	dfModelBC7     = 134
	dfPrimBT709    = 1
	dfTransLinear  = 1
	dfTransSRGB    = 2
	dfSampleSigned = 0x40
)

// ktx2BC writes `b`'s levels as a KTX2 file of vkFormat `vk` (vkBC7SRGB, vkBC7UNorm or
// vkBC5SNorm): no supercompression, levels from the smallest to the largest in the file, each
// aligned on 16 bytes, a basic data format descriptor.
func ktx2BC(b *BlocsBC, vk int) []byte {
	const enTete = 80
	n := len(b.Niveaux)
	dfd := descripteurBC(vk)
	debutDFD := enTete + 24*n
	fin := debutDFD + len(dfd)
	aligne := func(x int) int { return (x + 15) &^ 15 }
	offsets := make([]int, n)
	pos := aligne(fin)
	for i := n - 1; i >= 0; i-- { // smallest first in the file
		offsets[i] = pos
		pos = aligne(pos + len(b.Niveaux[i].Octets))
	}
	out := make([]byte, pos)
	copy(out, []byte{0xAB, 0x4B, 0x54, 0x58, 0x20, 0x32, 0x30, 0xBB, 0x0D, 0x0A, 0x1A, 0x0A})
	le := binary.LittleEndian
	le.PutUint32(out[12:], uint32(vk))
	le.PutUint32(out[16:], 1) // typeSize of a block-compressed format
	le.PutUint32(out[20:], uint32(b.Niveaux[0].L))
	le.PutUint32(out[24:], uint32(b.Niveaux[0].H))
	le.PutUint32(out[28:], 0) // pixelDepth
	le.PutUint32(out[32:], 0) // layerCount
	le.PutUint32(out[36:], 1) // faceCount
	le.PutUint32(out[40:], uint32(n))
	le.PutUint32(out[44:], 0) // supercompressionScheme: none
	le.PutUint32(out[48:], uint32(debutDFD))
	le.PutUint32(out[52:], uint32(len(dfd)))
	// kvd and sgd: none (offsets and lengths 0, out[56:80]).
	for i, niv := range b.Niveaux {
		o := enTete + 24*i
		le.PutUint64(out[o:], uint64(offsets[i]))
		le.PutUint64(out[o+8:], uint64(len(niv.Octets)))
		le.PutUint64(out[o+16:], uint64(len(niv.Octets)))
		copy(out[offsets[i]:], niv.Octets)
	}
	copy(out[debutDFD:], dfd)
	return out
}

// descripteurBC is the data format descriptor of a BC7 or BC5 (signed) texture: its total size,
// then one basic descriptor block of one sample (BC7) or two (BC5: red, green).
func descripteurBC(vk int) []byte {
	type echantillon struct {
		bitOffset, bitLength, canal int
		signe                       bool
	}
	modele, transfert := dfModelBC7, dfTransLinear
	ech := []echantillon{{0, 127, 0, false}}
	switch vk {
	case vkBC7SRGB:
		transfert = dfTransSRGB
	case vkBC5SNorm:
		modele = dfModelBC5
		ech = []echantillon{{0, 63, 0, true}, {64, 63, 1, true}}
	}
	bloc := 24 + 16*len(ech)
	out := make([]byte, 4+bloc)
	le := binary.LittleEndian
	le.PutUint32(out[0:], uint32(len(out)))
	le.PutUint32(out[4:], 0)             // vendorId 0 (Khronos), descriptorType 0 (basic)
	le.PutUint16(out[8:], 2)             // versionNumber
	le.PutUint16(out[10:], uint16(bloc)) // descriptorBlockSize
	out[12], out[13], out[14], out[15] = byte(modele), dfPrimBT709, byte(transfert), 0
	out[16], out[17], out[18], out[19] = 3, 3, 0, 0 // texel block 4 x 4 (dimensions - 1)
	out[20] = 16                                    // bytesPlane0: 16 bytes per block
	for i, e := range ech {
		o := 28 + 16*i
		le.PutUint16(out[o:], uint16(e.bitOffset))
		out[o+2] = byte(e.bitLength)
		canal := byte(e.canal)
		bas, haut := uint32(0), uint32(0xFFFFFFFF)
		if e.signe {
			canal |= dfSampleSigned
			bas, haut = 0x80000000, 0x7FFFFFFF
		}
		out[o+3] = canal
		// samplePosition0..3: 0.
		le.PutUint32(out[o+8:], bas)
		le.PutUint32(out[o+12:], haut)
	}
	return out
}
