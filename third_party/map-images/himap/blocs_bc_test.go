// LOCAL-CHANGE (infinite-theater-3d, onyx): blocs_bc.go's tail, KTX2 container and level repack.
package himap

import (
	"encoding/binary"
	"image"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/bitmapdecode"
	"github.com/woozymasta/bcn"
)

func gradient(cote int) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, cote, cote))
	for y := range cote {
		for x := range cote {
			i := img.PixOffset(x, y)
			img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = uint8(x*255/cote), uint8(y*255/cote), 128, 255
		}
	}
	return img
}

// TestBlocsBCKTX2 checks the tail (16 -> 8, 4, 2, 1) and the KTX2 header, level index and
// descriptor of a BC7 and a BC5 signed file.
func TestBlocsBCKTX2(t *testing.T) {
	for _, c := range []struct {
		format, vk, samples int
	}{{formatBC7, vkBC7SRGB, 1}, {formatBC5S, vkBC5SNorm, 2}} {
		top, err := encodeBC(c.format, gradient(16))
		if err != nil {
			t.Fatal(err)
		}
		b := &BlocsBC{Format: c.format, Niveaux: []NiveauBC{{L: 16, H: 16, Octets: top}}}
		fm, _ := bitmapdecode.Lookup(c.format)
		if err := b.completeQueue(fm); err != nil {
			t.Fatal(err)
		}
		if len(b.Niveaux) != 5 {
			t.Fatalf("format %d: %d levels, want 5 (16 to 1)", c.format, len(b.Niveaux))
		}
		for i, n := range b.Niveaux {
			blocks := max((n.L+3)/4, 1) * max((n.H+3)/4, 1)
			if n.L != 16>>i || len(n.Octets) != blocks*16 {
				t.Errorf("format %d level %d: %dx%d, %d bytes", c.format, i, n.L, n.H, len(n.Octets))
			}
		}
		f := ktx2BC(b, c.vk)
		le := binary.LittleEndian
		if string(f[1:4]) != "KTX" || int(le.Uint32(f[12:])) != c.vk || le.Uint32(f[20:]) != 16 || le.Uint32(f[40:]) != 5 || le.Uint32(f[44:]) != 0 {
			t.Fatalf("format %d: header %x", c.format, f[:56])
		}
		dfdOff, dfdLen := int(le.Uint32(f[48:])), int(le.Uint32(f[52:]))
		if dfdLen != 4+24+16*c.samples || int(le.Uint32(f[dfdOff:])) != dfdLen {
			t.Errorf("format %d: descriptor %d bytes", c.format, dfdLen)
		}
		prev := len(f) + 1
		for i, n := range b.Niveaux {
			off, size := int(le.Uint64(f[80+24*i:])), int(le.Uint64(f[88+24*i:]))
			if size != len(n.Octets) || off%16 != 0 || off >= prev || string(f[off:off+size]) != string(n.Octets) {
				t.Errorf("format %d level %d: offset %d size %d", c.format, i, off, size)
			}
			prev = off // smaller levels sit earlier in the file
		}
	}
}

// TestTightLevelPitched: a 32 x 32 BC7 level's 128-byte rows of blocks, pitched to 256 bytes in a
// resource, come back packed.
func TestTightLevelPitched(t *testing.T) {
	tight, err := bcn.EncodeBC7(gradient(32).Pix, 32, 32)
	if err != nil {
		t.Fatal(err)
	}
	pitched := make([]byte, 256*8)
	for y := range 8 {
		copy(pitched[y*256:], tight[y*128:(y+1)*128])
	}
	fm, _ := bitmapdecode.Lookup(formatBC7)
	got, err := fm.TightLevel(pitched, 32, 32, fm.ResourceLayout(len(pitched), 32, 32))
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(tight) {
		t.Fatal("pitched level not repacked")
	}
}

// TestTextureCanauxBrut (LOCAL-CHANGE (infinite-theater-3d, onyx)): a control-family map whose
// blocks were kept is one raw image (imageBrutBC) whatever its role, each use carrying the role's
// channel order; a map without blocks, or a role that always rewrites its image, keeps its own.
func TestTextureCanauxBrut(t *testing.T) {
	img := image.NewNRGBA(image.Rect(0, 0, 4, 4))
	blocs := &BlocsBC{Format: formatBC7, Niveaux: []NiveauBC{{L: 4, H: 4, Octets: make([]byte, 16)}}}
	textures := map[uint32]Texture{1: {Image: img, Blocs: blocs}, 2: {Image: img}}
	doc, bin, cg := &gltfDoc{}, &tamponGLB{}, &couchesGLB{}
	type use struct {
		bitmap uint32
		role   roleImage
	}
	got := map[use][2]int{}
	for _, u := range []use{{1, imageControle}, {1, imageControleHauteur}, {1, imageControleRouge}, {1, imageControleVert}, {1, imageControleTouffe}, {1, imageASG}, {2, imageControle}} {
		tex, canaux, err := cg.textureCanaux(doc, bin, u.bitmap, u.role, textures)
		if err != nil {
			t.Fatal(err)
		}
		got[use{u.bitmap, u.role}] = [2]int{tex, canaux}
	}
	brut := got[use{1, imageControle}][0]
	for role, want := range map[roleImage]int{imageControle: canauxAGR1, imageControleHauteur: canauxAGRB, imageControleRouge: canauxRGB1, imageControleVert: canauxG1R1, imageControleTouffe: canauxTouffe} {
		if g := got[use{1, role}]; g != [2]int{brut, want} {
			t.Errorf("role %d: texture %d channels %d, want %d %d", role, g[0], g[1], brut, want)
		}
	}
	if g := got[use{1, imageASG}]; g[0] == brut || g[1] != 0 {
		t.Errorf("ASG: %v, want its own image", g)
	}
	if g := got[use{2, imageControle}]; g[0] == brut || g[1] != 0 {
		t.Errorf("no blocks: %v, want its own image", g)
	}
	if ext := doc.Textures[brut].Extensions[extBasisu]; ext == nil || doc.Images[doc.Textures[brut].Source].MimeType != mimeKTX2 {
		t.Errorf("raw texture: %+v", doc.Textures[brut])
	}
}

// TestCourbeEnSRGB: the exe's view choice (0x1408270f0's three callers): curves 1 and 5 sRGB, 3
// linear; 0, 2 and 4 path-dependent, kept linear.
func TestCourbeEnSRGB(t *testing.T) {
	for c, want := range map[int]bool{0: false, 1: true, 2: false, 3: false, 4: false, 5: true} {
		if got := courbeEnSRGB(c); got != want {
			t.Errorf("courbeEnSRGB(%d) = %v, want %v", c, got, want)
		}
	}
}