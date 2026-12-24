package library

// LOCAL-CHANGE (infinite-theater-3d, onyx fix/s7-trac): ported from infinite-library tracer.go (2026-12-03)
// for the S7's smoke trail (projectile 0000a468, effe 5c5324ed, trac 5bd7f9a7).

// The tracer system (`trac`) an effect part uses to draw the visible streak behind a bullet
// (the tracer: the bright ribbon a round's flight leaves in the air, the part its firing effect
// names beside its particle systems and beams).
//
// LAYOUT (this build; Z-15's trac.xml, Tag_Structures/trac.xml of
// Z-15/Halo-Infinite-Tag-Editor, is the community reference, cited not vendored, and is off on
// this build: its root is 0x54 bytes, the installed tags carry 0x30; its tracer stride is 0x5a4,
// the installed tags carry 0x308. Its root's "tracer system flags" (5 named bits) and "camera
// distance range override" fields have no place at these smaller offsets, and its tracer head
// carries five "profile shape" bits and an n-gon sides count where the installed data holds a
// small float (0..20) and zero, so the head below is re-derived on the installed tags: the first
// 0x24 bytes of the ten most-referenced tracers (TestTracerCensus logs them), checked against
// every `trac` of the whole installation by the same test).
//
//	root (0x30)          +0x08 tag id (u32, = the tag's own GlobalID), +0x1c tracers block
//	                     (TagBlock: an array of tracers), +0x2c tracer count (u32)
//	tracer (0x308)       +0x00 name StringID (PROVEN: a hash the Library's string tables and hash
//	                     dictionary resolve), +0x04 flags u32 (PROVEN as a flag word: the top
//	                     byte is 0 in every tracer of the installation, the second holds 0..12,
//	                     the rest 0; which bits name what is not yet read), +0x08 unk_0x08 f32
//	                     (UNPROVEN: exact small floats, 0 most often and up to 20 across the
//	                     census, meaning unproven; Z-15 has no float at this place on its wider
//	                     layout), +0x0c unk_0x0c u32 (UNPROVEN: 0 in every tracer of the
//	                     installation), +0x10 origin fade range f32 (0..20 in the census),
//	                     +0x14 origin fade cutoff f32 (0..10 in the census), +0x18 edge fade
//	                     range f32 (0..10 in the census), +0x1c profile lifespan function (data
//	                     ref, 0x24 in record), +0x40 profile self acceleration function (data
//	                     ref, 0x3c in record), +0x7c length function (data ref, 0x24), +0xa0
//	                     offset function (data ref, 0x24), +0xc4 profile size function (data
//	                     ref, 0x24), +0xe8 profile density function (data ref, 0x24), +0x10c
//	                     profile offset function (data ref, 0x34), +0x140 profile rotation
//	                     function (data ref, 0x24), +0x180 material parameters (TagBlock, empty
//	                     in most tags), +0x194 material (TagBlock, 0xa0 bytes), +0x1e0 profile
//	                     color function (data ref, 0x24), +0x204 profile alpha function (data
//	                     ref, 0x24), +0x228 profile alpha2 function (data ref, 0x24), +0x24c
//	                     profile black point function (data ref, 0x24), +0x270 profile palette
//	                     function (data ref, 0x24), +0x294 profile intensity function (data ref,
//	                     0x24), +0x2c0 runtime constants (TagBlock, 0xa0 bytes), +0x2d4 runtime
//	                     keyframe data (TagBlock, 0x200 bytes), +0x2e8 uv tiling and color
//	                     (TagBlock, 0x60 bytes)
//	mapping function     the engine's function (the shape effect_functions.go walks for an
//	(0x24 in record)    emitter's properties): +0x00 the four variable bytes (input, range,
//	                     modifier, modifier input), the rest of the 0x24 is the function's
//	                     inline structure; the function's data bytes live in the block the tag's
//	                     data reference table names for the field, decoded with
//	                     DecodeMappingFunction. profileSelfAcceleration is 0x3c in record (extra
//	                     start/end interpolants), profileOffset is 0x34 (extra).
//	material (0xa0)      +0x00 texture block (TagBlock, 0x38/0x70/0xe0 bytes across the
//	                     installation: the primary bitmap is the standard tagRef at its base
//	                     0x00 (GlobalID at +0x08, group "bitm" at +0x14), proven by the census's
//	                     id scan (a real `bitm` in 137 of 139, 32 distinct ids); the larger
//	                     blocks carry further bitmap GlobalIDs at +0x0c, +0x40, +0x44, +0x78,
//	                     +0x7c and +0xb0, proven by the same scan but not decoded), +0x58
//	                     runtime block (TagBlock, 0x30/0x40/0x50/0xa0 bytes: sort offset, alpha
//	                     blend, sort layer, flags)
//
// The shape and timing a renderer needs are the tracer's own mapping functions: length (the
// streak's length in world units), profile size (its width), profile lifespan (its life),
// profile alpha (its fade), profile intensity (its HDR brightness). Each is the engine's
// function shape (the 4 variable bytes in the record, the data block named by the data
// reference table, decoded with DecodeMappingFunction), the way particle_effects.go reads an
// emitter's properties.
//
// The material's texture block carries the bitmap the streak is drawn with (the census's id
// scan over all 139 tracers: the primary reference at the block's base 0x00 is a real `bitm` in
// 137 of 139, 32 distinct ids; the larger blocks carry further bitmap GlobalIDs at the offsets
// above, proven by the same scan but not decoded). The material's shader (`shdv`) reference was
// not located: no offset of the material record or of either sub-block holds a `shdv` id in any
// of the 139 tracers, so there is no Shader field and the shader reference is unproven.
//
// A tracer tag holds one or more tracers: the firing effect names the tag, the tag's root
// carries the count and the tracers block.

import "fmt"

// Group of a tracer system.
const groupTracer = "trac"

// GroupTracer is the group of a tracer system, exported for effect-part dispatch (an effect's
// `effe -> trac` part, the same shape as GroupLensFlare/GroupLight/GroupCheapLight).
const GroupTracer = groupTracer

// Layout of a tracer system (see the header).
const (
	tracRootSize   = 0x30
	tracOffTagID   = 0x08
	tracOffTracers = 0x1c
	tracOffCount   = 0x2c

	tracSize           = 0x308
	tracOffName        = 0x00
	tracOffTFlags      = 0x04
	tracOffShape       = 0x08
	tracOffSides       = 0x0c
	tracOffOrigRange   = 0x10
	tracOffOrigCutoff  = 0x14
	tracOffEdgeRange   = 0x18
	tracOffLifespan    = 0x1c
	tracOffAccel       = 0x40
	tracOffLength      = 0x7c
	tracOffOffset      = 0xa0
	tracOffSize        = 0xc4
	tracOffDensity     = 0xe8
	tracOffPOffset     = 0x10c
	tracOffRotation    = 0x140
	tracOffMatParams   = 0x180
	tracOffMaterial    = 0x194
	tracOffColor       = 0x1e0
	tracOffAlpha       = 0x204
	tracOffAlpha2      = 0x228
	tracOffBlackPoint  = 0x24c
	tracOffPalette     = 0x270
	tracOffIntensity   = 0x294
	tracOffRTConst     = 0x2c0
	tracOffRTKeyframes = 0x2d4
	tracOffUVColor     = 0x2e8

	// The mapping function's record part (the data bytes are in the block the data reference
	// table names, decoded with DecodeMappingFunction).
	tracFnSizeStd   = 0x24
	tracFnSizeAccel = 0x3c
	tracFnSizePOff  = 0x34

	tracMatSize   = 0xa0
	tracMatOffTex = 0x00
	tracMatOffRT  = 0x58

	tracRTSize = 0x40
	// tracConstSize: one material constant register (LOCAL-CHANGE fix/tracer-exposure).
	tracConstSize = 0x10
	// tracOffShader: the record's material shader reference (LOCAL-CHANGE fix/s7-streak): a tagRef at
	// +0x164 (GlobalID +0x16c, group "shdv" +0x178), the efge "actual material" layout (shader +0xc,
	// blend +0x64) on the record's material at +0x158, whose blend byte is +0x1bc. 5bd7f9a7 reads
	// f46f7843 (tracer 0) and 372f7b60 (tracer 1), the shaders whose $Globals match each material's
	// constant registers and texture slots.
	tracOffShader = 0x164
	// tracTexRecSize, tracTexOffSlot: a texture record of the material's texture block (Z-15 trac.xml
	// "postprocess definition/textures": bitmap tagRef +0x00, bindless parameter register offset u16
	// +0x2a, sampler state view +0x30..+0x37); the slot is the byte offset in the shader's $Globals of
	// the `<name>_textureIndex` the bitmap fills (LOCAL-CHANGE fix/s7-streak).
	tracTexRecSize = 0x38
	tracTexOffSlot = 0x2a
	// tracOffBlendMode: the record's alpha blend mode byte (LOCAL-CHANGE fix/s7-tracer).
	tracOffBlendMode = 0x1bc
	// tracOffUVTiling, tracOffUVScroll: the record's uv tiling and scrolling pairs (LOCAL-CHANGE fix/s7-tracer).
	tracOffUVTiling = 0x1c8
	tracOffUVScroll = 0x1d0
	// tracOffAppearance: the record's appearance flags (LOCAL-CHANGE fix/s7-tracer).
	tracOffAppearance = 0x160
)

// The texture block's bitmap references. The block's first reference is a standard tagRef at
// base 0x00: its target's GlobalID at +0x08 and its group fourCC at +0x14. The census's id scan
// over all 139 tracers proved the word at +0x08 is a real `bitm` in 137 of 139 (32 distinct ids)
// and the word at +0x14 is the group "bitm" in those same tracers, so the reference at base 0x00
// is the primary bitmap. The larger blocks (0x70, 0xe0) carry further bitmap GlobalIDs at
// +0x0c, +0x40, +0x44, +0x78, +0x7c and +0xb0 (proven by the same scan), but their group words
// are not at the standard +0x14 position, so the reader decodes only the primary reference; the
// secondaries are present in the data but not decoded (see the header).
const tracTexOffPrimary = 0x00

// tracFns are the tracer's mapping functions in record order (the Z-15 names), with their
// record size (the standard 0x24 unless noted).
var tracFns = []struct {
	Name   string
	Offset int
	Size   int
}{
	{"profileLifespan", tracOffLifespan, tracFnSizeStd},
	{"profileSelfAcceleration", tracOffAccel, tracFnSizeAccel},
	{"length", tracOffLength, tracFnSizeStd},
	{"offset", tracOffOffset, tracFnSizeStd},
	{"profileSize", tracOffSize, tracFnSizeStd},
	{"profileDensity", tracOffDensity, tracFnSizeStd},
	{"profileOffset", tracOffPOffset, tracFnSizePOff},
	{"profileRotation", tracOffRotation, tracFnSizeStd},
	{"profileColor", tracOffColor, tracFnSizeStd},
	{"profileAlpha", tracOffAlpha, tracFnSizeStd},
	{"profileAlpha2", tracOffAlpha2, tracFnSizeStd},
	{"profileBlackPoint", tracOffBlackPoint, tracFnSizeStd},
	{"profilePalette", tracOffPalette, tracFnSizeStd},
	{"profileIntensity", tracOffIntensity, tracFnSizeStd},
}

// TracerMaterial is a tracer's material: the bitmaps its texture block references and its
// runtime parameters. It carries no Shader field: the census's id scan found no offset of the
// material record or of either sub-block that holds a `shdv` id in any of the 139 tracers, so
// the shader reference is unproven (a field that reads no real id would only ship a constant).
type TracerMaterial struct {
	// Textures are the material's bitmap references (the `bitm` GlobalIDs its texture block
	// names, in first-seen order over the proven offsets).
	Textures []uint32 `json:"textures,omitempty"`
	// Shader is the record's material shader (+0x164; LOCAL-CHANGE fix/s7-streak), 0 when unset.
	Shader uint32 `json:"shader,omitempty"`
	// Slots are every texture record's bitmap with the $Globals byte offset of the texture index it
	// fills (+0x2a; LOCAL-CHANGE fix/s7-streak): 5bd7f9a7 tracer 1 binds 5828aa9d at 0
	// (basemap_textureIndex) and 82482d69 at 12 (372f7b60's palette_textureIndex).
	Slots []TracerTextureSlot `json:"slots,omitempty"`
	// ConstantWords are the material constants' registers as 32-bit words, register by register
	// (LOCAL-CHANGE fix/tracer-exposure): 5bd7f9a7 tracer 1's register 3 is (0, 1, u1, 0), so
	// manualExposure (byte 48) 0, exposureAmount (52) 1.
	ConstantWords []uint32 `json:"constantWords,omitempty"`
	SortOffset    float32  `json:"sortOffset"`
	AlphaBlend    int      `json:"alphaBlend"`
	SortLayer     int      `json:"sortLayer"`
	Flags         int      `json:"flags"`
}

// TracerTextureSlot is one texture record of a tracer material: its bitmap and the byte offset in
// the shader's $Globals of the texture index it fills (LOCAL-CHANGE fix/s7-streak).
type TracerTextureSlot struct {
	Bitmap uint32 `json:"bitmap"`
	Offset int    `json:"offset"`
}

// Tracer is one tracer of a tracer system: the streak a round leaves.
type Tracer struct {
	Name uint32 `json:"name"`
	// Flags is the +0x04 word (the top byte is 0 in every tracer of the installation, the second
	// 0..12; which bits name what is not yet read).
	Flags int `json:"flags"`
	// Shape is the +0x08 f32 (UNPROVEN: exact small floats, 0 most often and up to 20 across the
	// census, meaning unproven; Z-15's "profile shape" is a 5-bit enum at a different place on
	// its wider layout and does not fit these values).
	Shape float32 `json:"shape"`
	// Sides is the +0x0c u32 (UNPROVEN: 0 in every tracer of the installation; Z-15's "number of
	// n-gon sides" does not fit a field that never leaves zero).
	Sides            int     `json:"sides"`
	OriginFadeRange  float32 `json:"originFadeRange"`
	OriginFadeCutoff float32 `json:"originFadeCutoff"`
	EdgeFadeRange    float32 `json:"edgeFadeRange"`
	EdgeFadeCutoff   float32 `json:"edgeFadeCutoff"`
	// UVTiling and UVScroll are the record's +0x1c8 and +0x1d0 float pairs (Z-15 "uv tiling",
	// "uv scrolling"; LOCAL-CHANGE fix/s7-tracer). The vertex program f46f7843/05aeb4fa writes
	// u = tiling.x x profile record +0x50 + scroll.x x game time (+ uvOffset).
	UVTiling [2]float32 `json:"uvTiling"`
	UVScroll [2]float32 `json:"uvScroll"`
	// AppearanceFlags is the record's u16 +0x160 (Z-15 "appearance flags"; LOCAL-CHANGE
	// fix/s7-tracer). The vertex program applies the origin fade on bit 6 and the edge fade on bit
	// 7; the spawn fill 0x1429a312c takes the spawn alpha from the effect on bit 2 (else 1).
	AppearanceFlags uint16 `json:"appearanceFlags"`
	// Properties are the tracer's mapping functions, by the Z-15 names (see tracFns): the
	// shape and timing a renderer needs (length, profile size, profile lifespan, profile
	// alpha, profile intensity, ...).
	Properties map[string]MappingFunction `json:"properties"`
	Material   *TracerMaterial            `json:"material,omitempty"`
}

// TracerSystem is a tracer tag: its flags and its tracers.
type TracerSystem struct {
	ID      uint32   `json:"-"`
	Count   int      `json:"count"`
	Tracers []Tracer `json:"tracers"`
}

// ReadTracerSystem reads the decompressed `trac` tag `tag` (GlobalID id). A block whose size
// does not fit its record layout is an error (the layout would be wrong for this build).
func ReadTracerSystem(id uint32, tag []byte) (*TracerSystem, error) {
	n, err := newTagNavigator(tag)
	if err != nil {
		return nil, fmt.Errorf("library: tracer %08x: %w", id, err)
	}
	root, err := n.root()
	if err != nil {
		return nil, fmt.Errorf("library: tracer %08x: %w", id, err)
	}
	rb := n.bytes(root)
	if len(rb) != tracRootSize {
		return nil, fmt.Errorf("library: tracer %08x: root of %d bytes, %d measured", id, len(rb), tracRootSize)
	}
	count := u32(rb, tracOffCount)
	tbs, nt, err := n.records(root, tracOffTracers, tracSize)
	if err != nil {
		return nil, fmt.Errorf("library: tracer %08x tracers: %w", id, err)
	}
	if count != 0 && nt != int(count) {
		return nil, fmt.Errorf("library: tracer %08x: root says %d tracers, block has %d", id, count, nt)
	}
	out := &TracerSystem{ID: id, Count: nt}
	tBlock := n.tagBlock(root, tracOffTracers)
	for k := 0; k < nt; k++ {
		t := tbs[k*tracSize : (k+1)*tracSize]
		tr, err := readTracer(n, tBlock, k, t, id)
		if err != nil {
			return nil, err
		}
		out.Tracers = append(out.Tracers, tr)
	}
	return out, nil
}

// readTracer reads one tracer from the record at index k.
func readTracer(n *tagNavigator, tBlock, k int, t []byte, id uint32) (Tracer, error) {
	tr := Tracer{
		Name:             uint32(u32(t, tracOffName)),
		Flags:            u32(t, tracOffTFlags),
		Shape:            finite(f32At(t, tracOffShape)),
		Sides:            u32(t, tracOffSides),
		OriginFadeRange:  finite(f32At(t, tracOffOrigRange)),
		OriginFadeCutoff: finite(f32At(t, tracOffOrigCutoff)),
		EdgeFadeRange:    finite(f32At(t, tracOffEdgeRange)),
		EdgeFadeCutoff:   finite(f32At(t, tracOffEdgeRange+4)),
		Properties:       map[string]MappingFunction{},
	}
	for _, p := range tracFns {
		base := k*tracSize + p.Offset
		vars := t[p.Offset : p.Offset+fnVariablesBytes]
		b, ok := dataField(n, tBlock, base)
		if !ok {
			return Tracer{}, fmt.Errorf("library: tracer %08x tracer %d %s: no data field at +%#x",
				id, k, p.Name, base)
		}
		f, err := DecodeMappingFunction(vars, b)
		if err != nil {
			return Tracer{}, fmt.Errorf("library: tracer %08x tracer %d %s: %w", id, k, p.Name, err)
		}
		tr.Properties[p.Name] = f
	}
	if mat := n.tagBlock(tBlock, k*tracSize+tracOffMaterial); mat >= 0 {
		m, err := readTracMaterial(n, mat, id, k)
		if err != nil {
			return Tracer{}, err
		}
		tr.Material = m
	}
	// LOCAL-CHANGE (fix/s7-tracer): the material's alpha blend mode is the record's own byte +0x1bc
	// (Z-15 trac.xml "actual material/alpha blend mode", the same value its postprocess definition
	// carries at +0x54, the prt3 convention). trac 5bd7f9a7 reads 3 (alpha_blend) on both tracers;
	// the runtime block's byte above reads 0.
	if tr.Material != nil && len(t) > tracOffBlendMode {
		tr.Material.AlphaBlend = int(t[tracOffBlendMode])
	}
	if tr.Material != nil && len(t) >= tracOffShader+0x18 {
		if sh, g := tagRef(t, tracOffShader); g == "shdv" {
			tr.Material.Shader = sh
		}
	}
	if len(t) >= tracOffUVScroll+8 {
		tr.UVTiling = [2]float32{finite(f32At(t, tracOffUVTiling)), finite(f32At(t, tracOffUVTiling+4))}
		tr.UVScroll = [2]float32{finite(f32At(t, tracOffUVScroll)), finite(f32At(t, tracOffUVScroll+4))}
	}
	if len(t) >= tracOffAppearance+2 {
		tr.AppearanceFlags = uint16(t[tracOffAppearance]) | uint16(t[tracOffAppearance+1])<<8
	}
	return tr, nil
}

// dataField answers the bytes of the data field the tag's data reference table names for the
// field offset `field` in the record block `owner`.
func dataField(n *tagNavigator, owner, field int) ([]byte, bool) {
	for _, l := range n.data[owner] {
		if l.field == field {
			b := n.bytes(l.target)
			if len(b) < fnHeaderSize {
				return nil, false
			}
			return b, true
		}
	}
	return nil, false
}

// readTracMaterial reads the tracer's material block: the bitmap its texture block references
// and its runtime parameters. The material's sub-blocks vary in size and presence across tags;
// the reader is lenient: it reads a field only when its sub-block is present and large enough.
// The texture block's primary bitmap is the standard tagRef at its base 0x00 (GlobalID at
// +0x08, group fourCC at +0x14); it is kept only when the group is "bitm" and the id is not the
// empty sentinel. The larger blocks carry further bitmap GlobalIDs (see the comment on
// tracTexOffPrimary) that are present in the data but not decoded. The census's check asserts
// every kept id is a real `bitm` tag of the installation.
func readTracMaterial(n *tagNavigator, mat int, id uint32, k int) (*TracerMaterial, error) {
	b := n.bytes(mat)
	if len(b) != tracMatSize {
		return nil, fmt.Errorf("library: tracer %08x tracer %d material: %d bytes, %d measured",
			id, k, len(b), tracMatSize)
	}
	m := &TracerMaterial{}
	if tex := n.tagBlock(mat, tracMatOffTex); tex >= 0 {
		tb := n.bytes(tex)
		if len(tb) == 0 {
			return nil, fmt.Errorf("library: tracer %08x tracer %d material texture: empty block", id, k)
		}
		if bitm, g := tagRef(tb, tracTexOffPrimary); g == groupBitmap && bitm != 0 && bitm != tagRefNone {
			m.Textures = append(m.Textures, bitm)
		}
		// Every texture record with its slot (LOCAL-CHANGE fix/s7-streak), when the block is whole records.
		if len(tb)%tracTexRecSize == 0 {
			for o := 0; o+tracTexRecSize <= len(tb); o += tracTexRecSize {
				if bitm, g := tagRef(tb, o); g == groupBitmap && bitm != 0 && bitm != tagRefNone {
					m.Slots = append(m.Slots, TracerTextureSlot{Bitmap: bitm, Offset: int(u16(tb, o+tracTexOffSlot))})
				}
			}
		}
	}
	if rt := n.tagBlock(mat, tracMatOffRT); rt >= 0 {
		rb := n.bytes(rt)
		if len(rb) >= tracRTSize {
			m.SortOffset = finite(f32At(rb, 0x00))
			m.AlphaBlend = int(rb[0x1c])
			m.SortLayer = int(rb[0x20])
			m.Flags = u32(rb, 0x38)
		}
	}
	// LOCAL-CHANGE (fix/tracer-exposure): the same block read as the postprocess definition's material
	// constants (16-byte registers, the material shader's $Globals in order; beam.go's postprocess
	// layout, Z-15 "postprocess definition/material constants"), kept as raw words so a uint field
	// (manualExposure, u32 1) keeps its bits. CONFIRMED by read-back: TestTracerLookReadBack
	// (internal/weapons, gamefiles) matches `libtool tracer`'s registers word for word on 10 tracers
	// of 5 tags and 7 shaders.
	if cb, nc, err := n.records(mat, tracMatOffRT, tracConstSize); err == nil {
		for w := 0; w < nc*4; w++ {
			m.ConstantWords = append(m.ConstantWords, uint32(u32(cb, 4*w)))
		}
	}
	return m, nil
}

// ConstantWord is the 32-bit word at $Globals byte `off` of the material constants (LOCAL-CHANGE
// fix/tracer-exposure); false outside them or off a word boundary.
func (m *TracerMaterial) ConstantWord(off int) (uint32, bool) {
	if m == nil || off < 0 || off%4 != 0 || off/4 >= len(m.ConstantWords) {
		return 0, false
	}
	return m.ConstantWords[off/4], true
}

// TracerSystem reads the tracer system `id`.
func (gm *Game) TracerSystem(id uint32) (*TracerSystem, error) {
	if grp, _, ok := gm.idx.Lookup(id); !ok || grp != groupTracer {
		return nil, fmt.Errorf("library: %08x is not an %q tag of the modules", id, groupTracer)
	}
	tag, err := gm.idx.Extract(id)
	if err != nil {
		return nil, fmt.Errorf("library: tracer %08x: %v", id, err)
	}
	return ReadTracerSystem(id, tag)
}
