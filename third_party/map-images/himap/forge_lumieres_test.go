// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE (infinite-theater-3d): the Forge light objects' conversion, pinned by the
// `levelupLights` entry it produces (the gamefiles test pins the same entry against the
// stored Solitude variant).
package himap

import (
	"encoding/binary"
	"math"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// TestLumieresForge (LOCAL-CHANGE (infinite-theater-3d)) checks the conversion of a variant's
// light object to a placed light and its published `levelupLights` entry, against the bag
// object 1475 of Solitude 9531540e carries (rays-1: .2 Brightness 1000, .18 outer cone 90, .20
// m_farAttenuation 20, .1 color index 73, .27 m_isActive false, .7 m_lightIntensityFunctionRate
// 1, a "Light Rays [Static]" cone .29 = 0.4, .16 = 25, .15 = 3.8, choice 0x9e8739fa), plus a
// plain light without a cone (.2 = 50, .20 = 12, nothing else stored).
//
// Under the game's own rule (2026-12-04, mapvar.go's light bag constants): distances stay raw
// world units (range 20, not the panel's 200; cone 25 x 3.8, not 250 x 38), an absent field holds
// its registered default (fog .41 = 1, inner cone .17 = 0, begin window .39 / .40 = 0 / 0, far
// start .19 = 0.1 (the game's windows, fix/placed-lights), fades 15 / 35 / 5 / 1, the plain light's outer cone 60, static shadows on), and
// .7 is no longer the fog.
func TestLumieresForge(t *testing.T) {
	v, err := mapvar.Parse(forgeLumieresTestMvar())
	if err != nil {
		t.Fatalf("parse: %v", err)
	}
	if len(v.Objects) != 2 {
		t.Fatalf("%d objects", len(v.Objects))
	}
	// The color index 73 is the real Solitude value; the palette is 74 entries so the index
	// resolves, with entry 73 the blue the test expects.
	palette := make([][3]float64, 74)
	palette[73] = [3]float64{0, 0, 1}
	lights := LumieresForge(v.Objects, nil, palette) // no field 28: the lighting palette
	if len(lights) != 2 {
		t.Fatalf("%d lights", len(lights))
	}
	// The position and cone fields round-trip through float32, so compare with a small
	// tolerance rather than exact equality.
	almost := func(got, want float64) bool {
		d := got - want
		if d < 0 {
			d = -d
		}
		return d < 1e-3
	}
	l := lights[0]
	if l.Type != LumiereProjecteur || l.Energie != 1000 || l.Portee != 20 || l.ConeInterieur != 0 || l.ConeExterieur != 90 || l.Brouillard != 1 ||
		l.DebutProche != 0 || l.DebutLointain != 0 || !almost(l.LargeurProche, 2) ||
		!almost(l.Position[0], -11.81) || !almost(l.Position[1], -36.14) || !almost(l.Position[2], 91.33) ||
		l.Couleur != [3]float64{0, 0, 1} {
		t.Fatalf("rays-1 light: %+v", l)
	}
	if l.Forge == nil || l.Forge.Active || !l.Forge.StaticShadows || l.Forge.DynamicShadows {
		t.Fatalf("rays-1 switch and shadows: %+v", l.Forge)
	}
	if l.Rays == nil || !almost(l.Rays.Intensity, 0.4) || !almost(l.Rays.Length, 25) || !almost(l.Rays.Width, 3.8) || l.Rays.Choice != mapvar.LightRaysChoice ||
		l.Rays.FadeStart != 15 || l.Rays.FadeEnd != 35 || l.Rays.NearFadeStart != 5 || l.Rays.NearFadeEnd != 1 {
		t.Fatalf("rays-1 rays: %+v", l.Rays)
	}
	// The plain light: every field it leaves out holds its default.
	p := lights[1]
	if p.Type != LumiereOmni || p.Energie != 50 || p.Portee != 12 || p.ConeInterieur != 0 || p.ConeExterieur != 60 || p.Brouillard != 1 ||
		p.DebutProche != 0 || p.DebutLointain != 0 || !almost(p.LargeurProche, 0.1) || p.Rays != nil ||
		p.Forge == nil || !p.Forge.Active || !p.Forge.StaticShadows || p.Forge.DynamicShadows {
		t.Fatalf("plain light: %+v forge %+v", p, p.Forge)
	}

	// The published entry carries the cone under `rays`, hex-encoded; the second light (a
	// plain light, no cone) carries no `rays` field.
	out := extrasLumieres(lights, nil)
	if len(out) != 2 {
		t.Fatalf("%d entries", len(out))
	}
	rays, ok := out[0]["rays"].(map[string]any)
	// The intensity and width round-trip through float32; compare with the same tolerance.
	almostEntry := func(key string, want float64) bool {
		got, okk := rays[key].(float64)
		return okk && almost(got, want)
	}
	if !ok || !almostEntry("intensity", 0.4) || !almostEntry("length", 25) || !almostEntry("width", 3.8) || rays["choice"] != "9e8739fa" {
		t.Fatalf("rays entry: %v", out[0]["rays"])
	}
	// rays-1's bag stores no fade of its own: the registered defaults go out, raw.
	if rays["fadeStart"] != 15.0 || rays["fadeEnd"] != 35.0 || rays["nearFadeStart"] != 5.0 || rays["nearFadeEnd"] != 1.0 {
		t.Fatalf("rays-1 fades: %v", rays)
	}
	// rays-1 is switched off: its entry says so (the viewer draws no lamp for it).
	if f, _ := out[0]["forge"].(map[string]any); f["active"] != false || f["staticShadows"] != true || f["dynamicShadows"] != false {
		t.Fatalf("rays-1 forge: %v", out[0]["forge"])
	}
	if _, ok := out[1]["rays"]; ok {
		t.Fatalf("no-cone light publishes rays: %v", out[1])
	}
	if f, _ := out[1]["forge"].(map[string]any); f["active"] != true {
		t.Fatalf("plain light forge: %v", out[1]["forge"])
	}
	if out[1]["type"] != "omni" || out[1]["energy"] != 50.0 || !almost(out[1]["range"].(float64), 12) || out[1]["cone"] != [2]float64{0, 60} ||
		out[1]["near"] != [2]float64{0, 0} || !almost(out[1]["farStart"].(float64), 0.1) || out[1]["fogIntensity"] != 1.0 ||
		out[1]["minRoughness"] != 0.05 || out[1]["diffuse"] != 1.0 || out[1]["specular"] != 1.0 || out[1]["cameraFade"] != [2]float64{55, 65} {
		t.Fatalf("second light: %v", out[1])
	}
}

// TestLumieresForgeRaysFades (LOCAL-CHANGE (infinite-theater-3d, onyx)) checks that a cone's own
// camera fades (mapvar.LightRays, bag .25 / .26 / .36 / .37, raw world units) reach the published
// `rays`: 2a6fb091's cone lights store .25 / .26 = 10 / 12 (once read x10 as 100 / 120).
func TestLumieresForgeRaysFades(t *testing.T) {
	objs := []mapvar.Object{
		{LightRays: &mapvar.LightRays{Intensity: 1, Length: 4, Width: 2, Choice: mapvar.LightRaysChoice, FadeStart: 10, FadeEnd: 12, NearFadeStart: 5, NearFadeEnd: 1}},
	}
	lights := LumieresForge(objs, nil, nil)
	if len(lights) != 1 || lights[0].Rays == nil || lights[0].Rays.FadeStart != 10 || lights[0].Rays.FadeEnd != 12 {
		t.Fatalf("lights: %+v", lights)
	}
	out := extrasLumieres(lights, nil)
	r0, _ := out[0]["rays"].(map[string]any)
	if r0["fadeStart"] != 10.0 || r0["fadeEnd"] != 12.0 || r0["nearFadeStart"] != 5.0 || r0["nearFadeEnd"] != 1.0 {
		t.Fatalf("fades: %v", r0)
	}
}

// forgeLumieresTestMvar builds a Bond CompactBinary v2 variant with two objects: rays-1
// (object 1475's bag: the cone, brightness 1000, outer cone 90, .7 = 1, .27 off, range 20, color index
// 73) and a plain light (brightness 50, range 12, no cone).
//
// The layout is a root struct whose field 3 is the object list (mapvar.Parse's only required
// field), each object a struct with:
//
//	field 2 = struct{0: int32}   the object type id
//	field 3 = struct{0,1,2: f32} position
//	field 5 = struct{0,1,2: f32} forward (the beam axis)
//	field 8 = struct{18: [bag]}  the per-object property bag, one entry
//
// The bag struct carries the light fields at #8.18[0] (field 1 color, 2 brightness, 7 the intensity function rate, 27 the switch,
// 15/16/29/14 the cone, 18[0] outer angle, 20 range).
func forgeLumieresTestMvar() []byte {
	var buf []byte
	uvarint := func(b *[]byte, v uint64) {
		var t [8]byte
		n := binary.PutUvarint(t[:], v)
		*b = append(*b, t[:n]...)
	}
	f32 := func(b *[]byte, v float32) {
		var t [4]byte
		binary.LittleEndian.PutUint32(t[:], math.Float32bits(v))
		*b = append(*b, t[:]...)
	}
	i32 := func(b *[]byte, v int32) {
		var u uint64
		if v < 0 {
			u = uint64(uint32(-v))*2 - 1 // zigzag: negative n -> 2|n| - 1
		} else {
			u = uint64(v) * 2
		}
		uvarint(b, u)
	}
	// tag writes a field tag: type in the low 5 bits, field id in the top 3 bits (ids 0-5) or
	// in one (nibble 6) / two (nibble 7) little-endian extension bytes.
	tag := func(b *[]byte, typ byte, id uint16) {
		switch {
		case id < 6:
			*b = append(*b, byte(id)<<5|typ)
		case id < 256:
			*b = append(*b, 0xC0|typ, byte(id))
		default:
			*b = append(*b, 0xE0|typ, byte(id>>8), byte(id))
		}
	}
	// structOf encodes a length-prefixed struct: a varint length, the fields, a stop byte.
	// The body is written to a scratch slice first so the length varint's width is known
	// before the header is emitted; nested structs are encoded the same way, independently.
	// structOf encodes a length-prefixed struct into the shared buf. The fields are written
	// to a fresh local slice (so nested structOf calls encode independently without
	// disturbing the caller's already-committed bytes), then the length varint and body are
	// appended to the shared buf.
	structOf := func(fields func()) {
		save := buf
		buf = nil
		fields()             // appends the fields to the local buf
		buf = append(buf, 0) // the struct's stop byte
		body := buf          // the struct body (fields + stop), length-prefixed below
		buf = save           // restore the caller's buf
		var lt [8]byte
		ln := binary.PutUvarint(lt[:], uint64(len(body)))
		buf = append(buf, lt[:ln]...)
		buf = append(buf, body...)
	}
	// listHdr writes a list header for count < 7: ((count+1)<<5)|elemType.
	listHdr := func(b *[]byte, count int, elemType byte) {
		*b = append(*b, byte((count+1)<<5)|elemType)
	}
	// vec writes a field holding a 3-component position vector (a struct of three floats).
	vec := func(fieldId uint16, x, y, z float32) {
		tag(&buf, 10, fieldId) // btStruct
		structOf(func() {
			tag(&buf, 7, 0)
			f32(&buf, x)
			tag(&buf, 7, 1)
			f32(&buf, y)
			tag(&buf, 7, 2)
			f32(&buf, z)
		})
	}
	// object writes one object struct: type id, position, forward, and the light bag.
	object := func(pos [3]float32, forward [3]float32, bagFields func()) {
		structOf(func() {
			tag(&buf, 10, 2) // type
			structOf(func() {
				tag(&buf, 16, 0)
				i32(&buf, 1)
			})
			vec(3, pos[0], pos[1], pos[2])
			vec(5, forward[0], forward[1], forward[2])
			tag(&buf, 10, 8) // per-object bag
			structOf(func() {
				tag(&buf, 11, 18) // field 18: the light bag, one entry
				listHdr(&buf, 1, 10)
				structOf(bagFields)
			})
		})
	}

	// Root: field 3 = the list of the two objects, in order.
	structOf(func() {
		tag(&buf, 11, 3)     // objects
		listHdr(&buf, 2, 10) // count 2, elem struct
		// Object 0 (rays-1): the full light bag of Solitude's object 1475.
		object([3]float32{-11.81, -36.14, 91.33}, [3]float32{0, 0, -1}, func() {
			// Color index 73: a direct uint32 (btUint32) in the bag.
			tag(&buf, 5, 1)
			uvarint(&buf, 73)
			tag(&buf, 7, 2) // brightness
			f32(&buf, 1000)
			tag(&buf, 7, 7) // m_lightIntensityFunctionRate (not the fog)
			f32(&buf, 1)
			tag(&buf, 2, 27) // m_isActive false (a btBool byte): "Enable Parent Light Off"
			buf = append(buf, 0)
			tag(&buf, 7, 15) // m_lightConeWidth, raw (a direct float in the bag)
			f32(&buf, 3.8)
			tag(&buf, 7, 16) // m_lightConeHeight, raw (a direct float)
			f32(&buf, 25)
			// Outer cone angle 90: a direct uint8 (btUint8) in the bag.
			tag(&buf, 3, 18)
			buf = append(buf, 90)
			tag(&buf, 7, 19) // m_nearAttenuation: the far window's start F0 (fix/placed-lights)
			f32(&buf, 2)
			tag(&buf, 7, 20) // m_farAttenuation, raw world units (a direct float)
			f32(&buf, 20)
			tag(&buf, 7, 29) // cone intensity (a direct float)
			f32(&buf, 0.4)
			tag(&buf, 11, 14) // cone choice (list of struct{0: int32})
			listHdr(&buf, 1, 10)
			structOf(func() {
				tag(&buf, 16, 0)
				i32(&buf, -1635304966) // 0x9e8739fa as a two's-complement int
			})
		})
		// Object 1 (plain light): brightness and range only, no cone.
		object([3]float32{1, 2, 3}, [3]float32{0, 0, -1}, func() {
			tag(&buf, 16, 0) // m_lightType 0: a Point (fix/placed-lights)
			i32(&buf, 0)
			tag(&buf, 7, 2) // brightness
			f32(&buf, 50)
			tag(&buf, 7, 20) // m_farAttenuation, raw world units (a direct float)
			f32(&buf, 12)
		})
	})
	return buf
}

// TestLumieresForgeBox (LOCAL-CHANGE (onyx, fix/forge-light-obb)): a light whose object carries a
// box shape (the panel's OBB on) publishes `forge.box`, the shape around its position in world
// corners (Halo axes): S5 / S6 the full width / depth, S7 / S8 above / below (16.16 fixed point;
// light 155's 7.951 x 7.5 x 2.65 + 2.65, its panel Size 79.51 x 75 x 53 / 10). A light without a
// shape publishes none; the gobo choice goes out as hex.
func TestLumieresForgeBox(t *testing.T) {
	rays := &mapvar.LightRays{Intensity: 0.5, Length: 8, Width: 2.2, Choice: 0xc5b5c0db}
	objs := []mapvar.Object{
		{Pos: mapvar.Vec3{X: -0.68, Y: -24.93, Z: 85.79}, LightRays: rays,
			ShapeRaw: &mapvar.ShapeRaw{Family: 3, S5: 521076, S6: 491519, S7: 173670, S8: 173670}},
		{Pos: mapvar.Vec3{X: 1, Y: 2, Z: 3}, LightRays: rays},
	}
	lights := LumieresForge(objs, nil, nil)
	if len(lights) != 2 || lights[0].Forge.Box == nil || lights[1].Forge.Box != nil {
		t.Fatalf("boxes: %+v / %+v", lights[0].Forge, lights[1].Forge)
	}
	near := func(a, b float64) bool { return math.Abs(a-b) < 1e-3 }
	b := lights[0].Forge.Box
	want := [2][3]float64{{-0.68 - 3.9755, -24.93 - 3.75, 85.79 - 2.65}, {-0.68 + 3.9755, -24.93 + 3.75, 85.79 + 2.65}}
	for i := range 3 {
		if !near(b[0][i], want[0][i]) || !near(b[1][i], want[1][i]) {
			t.Fatalf("box %v, want %v", *b, want)
		}
	}
	lights[0].Forge.Gobo = 0xc55779fd
	// LOCAL-CHANGE (onyx, fix/forge-light-decode): .23 Shadow Start Distance goes out when above 0
	// (object 529 stores 1); 0 publishes none (the viewer takes range / 100).
	lights[0].Forge.ShadowStart = 1
	out := extrasLumieres(lights, nil)
	f, _ := out[0]["forge"].(map[string]any)
	if _, ok := f["box"].(map[string]any); !ok || f["gobo"] != "c55779fd" || f["shadowStart"] != 1.0 {
		t.Fatalf("forge entry %v", f)
	}
	if f1, _ := out[1]["forge"].(map[string]any); f1["box"] != nil || f1["gobo"] != nil || f1["shadowStart"] != nil {
		t.Fatalf("plain entry %v", f1)
	}
}

// TestGobosForge (LOCAL-CHANGE (onyx, fix/forge-light-obb)): a switched-on Forge spot whose .11
// choice the gobo table names gets that `GobS` in Lumiere.Gobos ("Craig" 0xc55779fd -> 486a62b8,
// forg 0x51 "forge gobo definitions" entry 17), and the GLB publishes it as the spot's `texture`.
// A switched-off light and an unknown choice get none.
func TestGobosForge(t *testing.T) {
	cat := map[uint32]uint32{0xc55779fd: 0x486a62b8, 0x89ebed4b: 0x19399536}
	ls := []Lumiere{
		{Type: LumiereProjecteur, Forge: &ForgeLampe{Active: true, Gobo: 0xc55779fd}},
		{Type: LumiereProjecteur, Forge: &ForgeLampe{Active: false, Gobo: 0xc55779fd}},
		{Type: LumiereProjecteur, Forge: &ForgeLampe{Active: true, Gobo: 0x12345678}},
		{Type: LumiereProjecteur, Forge: &ForgeLampe{Active: true}},
		{Type: LumiereProjecteur, Gobos: 0x9dea227f},
	}
	if n := GobosForge(ls, cat); n != 1 {
		t.Fatalf("set %d, want 1", n)
	}
	want := []uint32{0x486a62b8, 0, 0, 0, 0x9dea227f}
	for i, l := range ls {
		if l.Gobos != want[i] {
			t.Fatalf("light %d gobos %08x, want %08x", i, l.Gobos, want[i])
		}
	}
	for i := range ls {
		ls[i].Couleur, ls[i].Energie, ls[i].Portee = [3]float64{1, 1, 1}, 1000, 15
	}
	out := extrasLumieres(ls[:1], func(id uint32) (int, bool) { return 3, id == 0x486a62b8 })
	if len(out) != 1 || out[0]["texture"] != 3 {
		t.Fatalf("entry %v", out)
	}
}

// TestLumieresForgeBeamAxis (LOCAL-CHANGE (onyx, fix/forge-light-cones)): a Forge light shines along
// its object's -Up (#4) and carries its Forward (#5) as its own up axis (the gobo's roll). Light
// 155 (object 1026): Up (-0.6124, 0.6124, 0.5), Forward (0.7071, 0.7071, 0) give the beam (0.6124,
// -0.6124, -0.5), 16 degrees from its box's center (3.9755, -3.75, -2.65); the export carries "up".
// A light whose object stores no axes keeps the default beam and no up.
func TestLumieresForgeBeamAxis(t *testing.T) {
	rays := &mapvar.LightRays{Intensity: 0.5, Length: 8, Width: 2.2, Choice: 0xc5b5c0db}
	objs := []mapvar.Object{
		{Pos: mapvar.Vec3{X: -0.68, Y: -24.93, Z: 85.79}, LightRays: rays,
			Up: mapvar.Vec3{X: -0.6123528, Y: 0.6123986, Z: 0.4999920}, Forward: mapvar.Vec3{X: 0.7071332, Y: 0.7070803}},
		{Pos: mapvar.Vec3{X: 1, Y: 2, Z: 3}, LightRays: rays},
	}
	lights := LumieresForge(objs, nil, nil)
	near := func(a, b [3]float64) bool {
		return math.Abs(a[0]-b[0]) < 1e-4 && math.Abs(a[1]-b[1]) < 1e-4 && math.Abs(a[2]-b[2]) < 1e-4
	}
	if d := DirectionProjecteur(lights[0].Orientation); !near(d, [3]float64{0.6123528, -0.6123986, -0.4999920}) {
		t.Fatalf("beam %v", d)
	}
	if h := lights[0].Haut; h == nil || !near(*h, [3]float64{0.7071332, 0.7070803, 0}) {
		t.Fatalf("up %v", h)
	}
	if lights[1].Haut != nil {
		t.Fatalf("up without axes %v", *lights[1].Haut)
	}
	for _, d := range [][3]float64{{0, 0, -1}, {0, 0, 1}, {1, 0, 0}, {-0.3, 0.4, -0.866}} {
		u, _ := unit(d)
		if got := DirectionProjecteur(orientationDeDirection(u)); !near(got, u) {
			t.Fatalf("inverse of %v: %v", u, got)
		}
	}
	lights[0].Couleur, lights[0].Energie, lights[0].Portee = [3]float64{1, 1, 1}, 1000, 15
	out := extrasLumieres(lights[:1], nil)
	if up, ok := out[0]["up"].([3]float64); !ok || !near(up, *lights[0].Haut) {
		t.Fatalf("entry up %v", out[0]["up"])
	}
}
