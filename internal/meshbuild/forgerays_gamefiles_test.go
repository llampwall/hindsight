// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package meshbuild

import (
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/mapref"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestForgeRaysSolitude reads the stored Solitude variant (match 9531540e) and pins the god-ray
// cones its light objects carry against their Forge panel pages (infinite-library
// docs/research/forge-light-bag.md, docs/reference/forge-solitude/): rays-1 (object 1475, the
// "PHASED LIGHT 141" spot light, the panel's X -118.05 Y -361.45 Z 913.25) at cone intensity 0.40,
// length 25, width 3.8, choice 0x9e8739fa, brightness 1000, outer cone 90, range 20, fog 1,
// switched off; rays-2 at cone intensity 0.10, length 25, width 2. The panel prints distances at
// 10x the stored world units (length 250, width 38, range 200 on the panel); since 2026-12-04 the
// export keeps them raw, as the positions are (mapvar.go's light bag constants). The cone is identified by its width and
// intensity (the panel's values), the one combination no other light in the map carries. The
// conversion (himap.LumieresForge) is the one the world build runs, so this also pins the
// published `levelupLights` entry a Forge map's lights carry.
func TestForgeRaysSolitude(t *testing.T) {
	data := os.Getenv("IT3D_DATA_DIR")
	if data == "" {
		t.Skip("IT3D_DATA_DIR unset")
	}
	blob, err := os.ReadFile(filepath.Join(storedMatchesDir(t, data), "9531540e-87d2-415e-83fe-fb3e1f1b4d23", "map.mvar"))
	if err != nil {
		t.Skip(err)
	}
	v, err := mapvar.Parse(blob)
	if err != nil {
		t.Fatal(err)
	}
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	palette, err := readForgeLightingPalette(root)
	if err != nil {
		t.Fatal(err)
	}
	catalog, err := mapref.DefaultForgeMaterials()
	if err != nil {
		t.Fatal(err)
	}
	lights, err := forgeLights(v, catalog, palette)
	if err != nil {
		t.Fatal(err)
	}

	almost := func(got, want float64) bool {
		d := got - want
		if d < 0 {
			d = -d
		}
		return d < 1e-3
	}
	// rays-1 is the only light whose cone is width 3.8; rays-2 is a width-2, intensity-0.1 cone.
	var rays1, rays2 *himap.Lumiere
	for i := range lights {
		l := lights[i]
		if l.Rays == nil {
			continue
		}
		if almost(l.Rays.Width, 3.8) {
			rays1 = &l
		}
		if almost(l.Rays.Width, 2) && almost(l.Rays.Intensity, 0.1) {
			if rays2 == nil {
				rays2 = &l
			}
		}
	}
	if rays1 == nil {
		t.Fatalf("rays-1 (width 3.8 cone) not found among %d lights", len(lights))
	}
	if !almost(rays1.Rays.Intensity, 0.4) || !almost(rays1.Rays.Length, 25) || !almost(rays1.Rays.Width, 3.8) || rays1.Rays.Choice != mapvar.LightRaysChoice {
		t.Fatalf("rays-1 cone: %+v", rays1.Rays)
	}
	if rays1.Energie != 1000 || rays1.ConeExterieur != 90 || !almost(rays1.Portee, 20) || rays1.Brouillard != 1 || rays1.Forge == nil || rays1.Forge.Active {
		t.Fatalf("rays-1 light: energy %v cone %v range %v fog %v forge %+v", rays1.Energie, rays1.ConeExterieur, rays1.Portee, rays1.Brouillard, rays1.Forge)
	}
	if rays2 == nil {
		t.Fatalf("rays-2 (width 2, intensity 0.1 cone) not found among %d lights", len(lights))
	}
	if !almost(rays2.Rays.Intensity, 0.1) || !almost(rays2.Rays.Length, 25) || !almost(rays2.Rays.Width, 2) || rays2.Rays.Choice != mapvar.LightRaysChoice {
		t.Fatalf("rays-2 cone: %+v", rays2.Rays)
	}
	// Colors, against the panel swatches: rays-1 blue (blue over green over red); spot-1 ("PHASED
	// LIGHT 202", Brightness 32, Outer Cone 70, Light Range 62 on the panel, 6.2 stored) light blue. The object palette
	// drew both green.
	blue := func(name string, c [3]float64) {
		t.Helper()
		if !(c[2] > c[1] && c[1] > c[0]) {
			t.Errorf("%s color %v is not blue", name, c)
		}
	}
	blue("rays-1", rays1.Couleur)
	var spot1 *himap.Lumiere
	for i := range lights {
		if l := lights[i]; l.Energie == 32 && almost(l.Portee, 6.2) && l.ConeExterieur == 70 {
			spot1 = &lights[i]
		}
	}
	if spot1 == nil {
		t.Fatalf("spot-1 (brightness 32, range 6.2, cone 70) not found among %d lights", len(lights))
	}
	blue("spot-1", spot1.Couleur)
	t.Logf("spot-1 color %v", spot1.Couleur)
	// The object's field-3 position is the build's world position (decimeters); the panel prints
	// it 10x (rays-1: the panel's -118.05/-361.45/913.25 is this light's -11.8/-36.1/91.3).
	t.Logf("rays-1 at world %v (panel -118.05/-361.45/913.25): %+v color %v", rays1.Position, rays1.Rays, rays1.Couleur)
	t.Logf("rays-2 at world %v: %+v color %v", rays2.Position, rays2.Rays, rays2.Couleur)
}

// TestForgeLightCensusSolitude (LOCAL-CHANGE (infinite-theater-3d, onyx), 2026-12-04) prints the
// light census of a stored Solitude variant (IT3D_FORGE_CENSUS_MATCH, default match de4e1bc4)
// under the game's own light properties (himap.LumieresForge, mapvar.go's light bag constants):
// one line per light, then the totals (switched on and off by .27 m_isActive, ray cones, shadow
// flags .21 / .22, the off lights by Brightness).
//
// Per light: its index among the lights, the variant object's index and instance id, on/off, the
// stored position in Halo axes (x, y, z; z up), the same point in the viewer's scene frame, the
// beam direction (scene frame), the color pick (.1 index, .28 palette: 1 the object palette, 2 or
// 0 the lighting palette) and its RGB with a rough family (warm: red above blue; blue: blue above
// red), Brightness (.2), range (.20), the near window (.39 / .19), the cone (.17 / .18), the
// shadow flags and whether it carries a ray cone; then its box (.30 center offset, .31 size, .43
// yaw/pitch/roll, .32 scale with range; mapvar.LightOBB) and .23 m_shadowStart.
//
// THE SCENE FRAME: three's (x, y, z) = Halo (x, z, -y), y up (web placedLights.ts:55 `halo`, the
// conversion the lamps are placed with); no scale (both in Halo world units, replayScene3d.ts:11)
// and no offset (mapModel.ts:605 reads the lamps into the world grid; the map root carries no
// transform). The colors need the game's Forge lighting palette (DeployRoot); without it they
// print the pick only. Run it alone, inside the gamefiles slot; it prints with -v.
func TestForgeLightCensusSolitude(t *testing.T) {
	data := os.Getenv("IT3D_DATA_DIR")
	if data == "" {
		t.Skip("IT3D_DATA_DIR unset")
	}
	match := os.Getenv("IT3D_FORGE_CENSUS_MATCH")
	if match == "" {
		match = "de4e1bc4-4dd8-4e0d-ac06-65c90c32663f"
	}
	blob, err := os.ReadFile(filepath.Join(data, "matches", match, "map.mvar"))
	if err != nil {
		t.Skip(err)
	}
	v, err := mapvar.Parse(blob)
	if err != nil {
		t.Fatal(err)
	}
	var palette [][3]float64
	var coneCat, goboCat map[uint32]uint32
	if root, err := himap.DeployRoot(); err == nil {
		if palette, err = readForgeLightingPalette(root); err != nil {
			t.Logf("lighting palette unreadable, colors print as picks only: %v", err)
		}
		if coneCat, err = himap.CatalogueRaysForge(root); err != nil {
			t.Logf("cone catalog unreadable: %v", err)
		}
		if goboCat, err = himap.CatalogueGobosForge(root); err != nil {
			t.Logf("gobo catalog unreadable: %v", err)
		}
		t.Logf("catalogs: %d cone choices %v, %d gobo choices", len(coneCat), coneCat, len(goboCat))
	} else {
		t.Logf("no game install, colors print as picks only: %v", err)
	}
	catalog, err := mapref.DefaultForgeMaterials()
	if err != nil {
		t.Fatal(err)
	}
	lights, err := forgeLights(v, catalog, palette)
	if err != nil {
		t.Fatal(err)
	}
	// The gobos the world build projects: switched-on lights' choices resolved to their GobS
	// (forgeGobos), then decoded through the canvas's module index as the build does (LitGobos).
	if root, err := himap.DeployRoot(); err == nil {
		forgeGobos(t.Context(), match, lights, root)
		projected := map[uint32]int{}
		for _, l := range lights {
			if l.Gobos != 0 {
				projected[l.Gobos]++
			}
		}
		if target, err := ResolveForgeTarget(match, nil, v, filepath.Join(root, "pc", "levels", "multi")); err == nil {
			imgs, failed, err := himap.LitGobos(target.MapModule, lights, 512)
			// IT3D_FORGE_CENSUS_GOBO_DIR: write each decoded gobo as PNG there (outside the repo) and
			// print its luminance by region (center disk, rings, corners).
			if dir := os.Getenv("IT3D_FORGE_CENSUS_GOBO_DIR"); dir != "" {
				for id, img := range imgs {
					f, err := os.Create(filepath.Join(dir, fmt.Sprintf("gobo-%08x.png", id)))
					if err == nil {
						_ = png.Encode(f, img)
						_ = f.Close()
					}
					t.Logf("gobo %08x %dx%d: %s", id, img.Rect.Dx(), img.Rect.Dy(), goboRegions(img))
				}
			}
			t.Logf("gobos projected: %d lights %v; decoded %d, failed %d, err %v", len(lights)-countZeroGobos(lights), projected, len(imgs), failed, err)
			logForgeConeExport(t, target.MapModule, lights, coneCat)
		} else {
			t.Logf("gobos projected: %v (canvas unresolved: %v)", projected, err)
		}
	}
	// The variant objects the lights come from, in the same order (LumieresForge keeps every
	// object with a light bag, in object order).
	var objs []int
	for i, o := range v.Objects {
		if o.HasLightBag() {
			objs = append(objs, i)
		}
	}
	if len(lights) == 0 || len(objs) != len(lights) {
		t.Fatalf("%d lights for %d light objects in %s", len(lights), len(objs), match)
	}
	scene := func(h [3]float64) [3]float64 { return [3]float64{h[0], h[2], -h[1]} }
	names := forgeObjectNames(t)
	// pose: the object's type name, forward and up (Halo axes), and the yaw / pitch / roll they
	// give in degrees (yaw about Z from +X, pitch up from the XY plane, roll about forward; one
	// convention, not checked against the Forge panel's Rotation fields).
	pose := func(o mapvar.Object) string {
		f, u := o.Forward, o.Up
		yaw := math.Atan2(f.Y, f.X) * 180 / math.Pi
		pitch := math.Asin(math.Max(-1, math.Min(1, f.Z))) * 180 / math.Pi
		// The up vector with no roll: the world Z made perpendicular to forward.
		ux, uy, uz := -f.X*f.Z, -f.Y*f.Z, 1-f.Z*f.Z
		n := math.Sqrt(ux*ux + uy*uy + uz*uz)
		roll := 0.0
		if n > 1e-9 {
			ux, uy, uz = ux/n, uy/n, uz/n
			cosr := ux*u.X + uy*u.Y + uz*u.Z
			// sign from forward . (up0 x up)
			cx, cy, cz := uy*u.Z-uz*u.Y, uz*u.X-ux*u.Z, ux*u.Y-uy*u.X
			roll = math.Atan2(f.X*cx+f.Y*cy+f.Z*cz, cosr) * 180 / math.Pi
		}
		scale := "none"
		if o.Scale != nil {
			scale = fmt.Sprintf("(%.3f, %.3f, %.3f)", o.Scale.X, o.Scale.Y, o.Scale.Z)
		}
		return fmt.Sprintf("type %d %q forward (%.3f, %.3f, %.3f) up (%.3f, %.3f, %.3f) ypr (%.2f, %.2f, %.2f) scale %s",
			o.TypeID, names[o.TypeID], f.X, f.Y, f.Z, u.X, u.Y, u.Z, yaw, pitch, roll, scale)
	}
	// The StringId fields beside the gobo (.11) and cone (.14): how many light bags store each value.
	if root, err := mapvar.DecodeRoot(blob); err == nil {
		list, _ := root.Field(3)
		ids := map[string]int{}
		for _, obj := range list.Items {
			props, _ := obj.Field(8)
			bags, _ := props.Field(18)
			if len(bags.Items) == 0 {
				continue
			}
			for _, id := range []uint16{11, 12, 13, 14, 44} {
				if f, ok := bags.Items[0].Field(id); ok {
					if v, ok := f.Field(0); ok && v.Int != 0 {
						ids[fmt.Sprintf(".%d=%08x", id, uint32(v.Int))]++
					}
				}
			}
		}
		t.Logf("stringid fields: %v", ids)
	}
	// IT3D_FORGE_CENSUS_DUMP="i,j,...": the raw variant object structs (every field but the light
	// bag #8.18), for decoding which field carries what.
	if dump := os.Getenv("IT3D_FORGE_CENSUS_DUMP"); dump != "" {
		root, err := mapvar.DecodeRoot(blob)
		if err != nil {
			t.Fatal(err)
		}
		list, _ := root.Field(3)
		for _, part := range strings.Split(dump, ",") {
			var i int
			if _, err := fmt.Sscanf(part, "%d", &i); err != nil || i < 0 || i >= len(list.Items) {
				t.Fatalf("IT3D_FORGE_CENSUS_DUMP %q", part)
			}
			obj := list.Items[i]
			for _, id := range sortedFields(obj) {
				f := obj.Fields[id]
				if id == 8 {
					for _, bid := range sortedFields(f) {
						if bid != 18 {
							t.Logf("dump: obj %d #8.%d %s", i, bid, compactValue(f.Fields[bid]))
						}
					}
					continue
				}
				t.Logf("dump: obj %d #%d %s", i, id, compactValue(f))
			}
		}
	}
	// IT3D_FORGE_CENSUS_NEAR="x,y,z" (Halo world units): every variant object within 1.5 units of
	// the point, light or not, nearest first.
	if near := os.Getenv("IT3D_FORGE_CENSUS_NEAR"); near != "" {
		var px, py, pz float64
		if _, err := fmt.Sscanf(near, "%g,%g,%g", &px, &py, &pz); err != nil {
			t.Fatalf("IT3D_FORGE_CENSUS_NEAR %q: %v", near, err)
		}
		root, err := mapvar.DecodeRoot(blob)
		if err != nil {
			t.Fatal(err)
		}
		list, _ := root.Field(3)
		for i, o := range v.Objects {
			dx, dy, dz := o.Pos.X-px, o.Pos.Y-py, o.Pos.Z-pz
			if d := math.Sqrt(dx*dx + dy*dy + dz*dz); d <= 1.5 {
				t.Logf("near: obj %4d at %.3f light bag %v halo (%.3f, %.3f, %.3f) %s", i, d, o.HasLightBag(), o.Pos.X, o.Pos.Y, o.Pos.Z, pose(o))
				// The object's per-object bag (#8): which fields it carries, and the light list #8.18.
				if i < len(list.Items) {
					if bag, ok := list.Items[i].Field(8); ok {
						var ids []int
						for id := range bag.Fields {
							ids = append(ids, int(id))
						}
						sort.Ints(ids)
						l18, has18 := bag.Fields[18]
						t.Logf("      #8 fields %v; #8.18 present %v with %d entries", ids, has18, len(l18.Items))
					}
				}
			}
		}
	}
	var active, inactive, cones, inactiveCones, static, dynamic, boxes, activeBoxes, gobos, activeShadowed int
	coneTypes := map[string]int{}
	brightness := map[float64]int{}
	for i, l := range lights {
		if l.Forge == nil {
			t.Fatalf("light %d carries no Forge flags", i)
		}
		o := v.Objects[objs[i]]
		state := "on "
		if !l.Forge.Active {
			state = "off"
		}
		pick := "none"
		if idx, pal, ok := o.LightColorIndex(); ok {
			pick = fmt.Sprintf("%d/pal%d", idx, pal)
		}
		family := "neutral"
		if c := l.Couleur; c[0] > c[2]+0.05 {
			family = "warm"
		} else if c[2] > c[0]+0.05 {
			family = "blue"
		}
		p, sp, d := l.Position, scene(l.Position), scene(himap.DirectionProjecteur(l.Orientation))
		t.Logf("light %3d obj %4d inst %6d %s halo (%.2f, %.2f, %.2f) scene (%.2f, %.2f, %.2f) dir (%.2f, %.2f, %.2f) color %s rgb (%.3f, %.3f, %.3f) %s brightness %g range %.2f near %.2f/%.2f cone %g/%g shadows %v/%v rays %s",
			i, objs[i], o.InstanceID, state, p[0], p[1], p[2], sp[0], sp[1], sp[2], d[0], d[1], d[2], pick,
			l.Couleur[0], l.Couleur[1], l.Couleur[2], family, l.Energie, l.Portee, l.DebutProche, l.DebutLointain,
			l.ConeInterieur, l.ConeExterieur, l.Forge.StaticShadows, l.Forge.DynamicShadows, raysOf(l.Rays))
		box, hasBox := o.LightBox()
		if hasBox {
			boxes++
			if l.Forge.Active {
				activeBoxes++
			}
		}
		gobo := o.LightGobo()
		if gobo != 0 {
			gobos++
		}
		if l.Rays != nil {
			_, drawn := coneCat[l.Rays.Choice]
			coneTypes[fmt.Sprintf("%08x drawn=%v", l.Rays.Choice, drawn)]++
		}
		if l.Forge.Active && (l.Forge.StaticShadows || l.Forge.DynamicShadows) {
			activeShadowed++
		}
		t.Logf("    %s", pose(o))
		boxText := "off"
		if hasBox {
			boxText = fmt.Sprintf("min %.3f max %.3f (light-relative) ypr %.1f scale-with-range %v", box.Min, box.Max, box.YawPitchRoll, box.ScaleWithAttenuation)
		}
		coneText := "none"
		if l.Rays != nil {
			_, drawn := coneCat[l.Rays.Choice]
			coneText = fmt.Sprintf("%08x drawn %v", l.Rays.Choice, drawn)
		}
		t.Logf("    box %s; gobo %08x -> GobS %08x; cone %s; shadow start %g", boxText, gobo, goboCat[gobo], coneText, o.LightShadowStart())
		if l.Rays != nil {
			cones++
		}
		if l.Forge.StaticShadows {
			static++
		}
		if l.Forge.DynamicShadows {
			dynamic++
		}
		if l.Forge.Active {
			active++
			continue
		}
		inactive++
		brightness[l.Energie]++
		if l.Rays != nil {
			inactiveCones++
		}
	}
	t.Logf("match %s: %d lights, %d on, %d off; %d carry a ray cone, %d of them off; off lights by brightness %v; static shadows %d, dynamic shadows %d",
		match, len(lights), active, inactive, cones, inactiveCones, brightness, static, dynamic)
	// Static shadow candidates (the viewer's lampShadows3d): switched-on Forge spots with Cast Static
	// Shadows on, at the viewer's Brightness cut (1000) and at the wider cuts the owner may pick.
	var shadow1000, shadow10, shadowAll int
	for _, l := range lights {
		if l.Forge == nil || !l.Forge.Active || !l.Forge.StaticShadows || l.Type != himap.LumiereProjecteur {
			continue
		}
		shadowAll++
		if l.Energie >= 10 {
			shadow10++
		}
		if l.Energie >= 1000 {
			shadow1000++
		}
	}
	t.Logf("static shadow candidates: %d at Brightness 1000 (the viewer's cut), %d at 10 or more, %d in all", shadow1000, shadow10, shadowAll)
	t.Logf("boxes (OBB on): %d, %d of them on; gobos: %d; cone types %v; %d active lights ask for shadows",
		boxes, activeBoxes, gobos, coneTypes, activeShadowed)
}

// forgeObjectNames maps a Forge object type id to its name (mapref forge_objects.json).
func forgeObjectNames(t *testing.T) map[int32]string {
	t.Helper()
	blob, err := mapref.DefaultForgeObjects()
	if err != nil {
		t.Fatal(err)
	}
	type category struct {
		Sub     []category `json:"sub_categories"`
		Objects []struct {
			ID   int32  `json:"id"`
			Name string `json:"name"`
		} `json:"objects"`
	}
	var doc struct {
		Root []category `json:"root_categories"`
	}
	if err := json.Unmarshal(blob, &doc); err != nil {
		t.Fatal(err)
	}
	out := map[int32]string{}
	var walk func([]category)
	walk = func(cs []category) {
		for _, c := range cs {
			for _, o := range c.Objects {
				out[o.ID] = o.Name
			}
			walk(c.Sub)
		}
	}
	walk(doc.Root)
	return out
}

// raysOf prints a light's ray cone: intensity, length and width (world units), or "none".
func raysOf(r *himap.RaysLumiere) string {
	if r == nil {
		return "none"
	}
	return fmt.Sprintf("i%.2f/l%.2f/w%.2f", r.Intensity, r.Length, r.Width)
}

// compactValue prints a decoded Bond value without its empty members.
func compactValue(v mapvar.Value) string {
	switch {
	case len(v.Fields) > 0:
		var b strings.Builder
		b.WriteString("{")
		for k, id := range sortedFields(v) {
			if k > 0 {
				b.WriteString(" ")
			}
			fmt.Fprintf(&b, "%d:%s", id, compactValue(v.Fields[id]))
		}
		b.WriteString("}")
		return b.String()
	case len(v.Items) > 0:
		var parts []string
		for _, it := range v.Items {
			parts = append(parts, compactValue(it))
		}
		return "[" + strings.Join(parts, " ") + "]"
	case v.Float != 0:
		return fmt.Sprintf("%g", v.Float)
	case v.Int != 0:
		return fmt.Sprintf("%d", v.Int)
	case v.Uint != 0:
		return fmt.Sprintf("%d", v.Uint)
	case v.Str != "":
		return fmt.Sprintf("%q", v.Str)
	}
	return "0"
}

// countZeroGobos counts the lights that project no gobo.
func countZeroGobos(ls []himap.Lumiere) int {
	n := 0
	for _, l := range ls {
		if l.Gobos == 0 {
			n++
		}
	}
	return n
}

// logForgeConeExport runs the world build's cone export for the Forge lights (ConesDesLumieresForge,
// LitDefinitionsCones) and prints what reaches the GLB: each kind's material inputs and its base
// and detail bitmaps' mean color and alpha, and each switched-on light's cone placement.
func logForgeConeExport(t *testing.T, module string, lights []himap.Lumiere, cat map[uint32]uint32) {
	cones := himap.ConesDesLumieresForge(lights, cat)
	dec, failed, err := himap.LitDefinitionsCones(module, cones, 256)
	t.Logf("cones: %d placements, %d kinds decoded, %d failed, err %v", len(cones), len(dec.Definitions), failed, err)
	stats := func(id uint32) string {
		img := dec.Images[id]
		if img == nil {
			return fmt.Sprintf("%08x missing", id)
		}
		var s [4]float64
		n := 0
		for i := 0; i+3 < len(img.Pix); i += 4 {
			for k := range 4 {
				s[k] += float64(img.Pix[i+k]) / 255
			}
			n++
		}
		return fmt.Sprintf("%08x %dx%d srgb %v mean rgba %.3f %.3f %.3f %.3f", id, img.Rect.Dx(), img.Rect.Dy(), dec.SRGB[id], s[0]/float64(n), s[1]/float64(n), s[2]/float64(n), s[3]/float64(n))
	}
	for licn, d := range dec.Definitions {
		t.Logf("cone kind %08x: base %s; detail %s; black %.3f white %.3f depthFade %.3f inv %v angleFade %.3f/%.3f rad writeLI %v manualExp %v amount %.3f anims %d baseT %v",
			licn, stats(d.Base), stats(d.Detail), d.Noir, d.Blanc, d.FonduProfondeur, d.FonduInverse, d.AngleFondu[0], d.AngleFondu[1], d.EcritIntensite, d.ExpositionManuelle, d.Exposition, len(d.Animations), d.TransformBase)
	}
	// The levels' own placed cones (levl +0x1C8): their intensity and color, per level, to compare.
	if root, err := himap.DeployRoot(); err == nil {
		mods, _ := filepath.Glob(filepath.Join(root, "pc", "levels", "multi", "*", "*-rtx-new.module"))
		for _, m := range mods {
			raw, err := himap.LitConesLumiere(m)
			if err != nil || len(raw) == 0 {
				continue
			}
			var is []float64
			byLicn := map[uint32]int{}
			for _, c := range raw {
				is = append(is, c.Intensite)
				byLicn[c.Licn]++
			}
			sort.Float64s(is)
			t.Logf("native cones %s: %d, intensity min %.3f median %.3f max %.3f; a7b63f8a %d e023e9a3 %d; first color %.3f size %.2fx%.2f far %v",
				filepath.Base(m), len(raw), is[0], is[len(is)/2], is[len(is)-1], byLicn[0xa7b63f8a], byLicn[0xe023e9a3], raw[0].Couleur, raw[0].Largeur, raw[0].Longueur, raw[0].Loin)
		}
	}
	for _, c := range cones {
		t.Logf("cone at %.2f licn %08x color %.3f intensity %.3f size %.2f x %.2f near %v far %v", c.Position, c.Licn, c.Couleur, c.Intensite, c.Largeur, c.Longueur, c.Proche, c.Loin)
	}
}

// goboRegions prints a gobo's mean luminance (0-1, the image's own 8-bit values) in rings by
// distance from the image center (r as a fraction of the half side) and in the four quadrants.
func goboRegions(img *image.NRGBA) string {
	w, h := img.Rect.Dx(), img.Rect.Dy()
	var ring [6]float64
	var ringN [6]int
	var quad [4]float64
	var quadN [4]int
	for y := range h {
		for x := range w {
			p := img.PixOffset(x, y)
			l := (0.2126*float64(img.Pix[p]) + 0.7152*float64(img.Pix[p+1]) + 0.0722*float64(img.Pix[p+2])) / 255
			dx, dy := (float64(x)+0.5)/float64(w)*2-1, (float64(y)+0.5)/float64(h)*2-1
			r := math.Hypot(dx, dy)
			k := min(int(r/0.25), 5)
			ring[k] += l
			ringN[k]++
			q := 0
			if dx >= 0 {
				q++
			}
			if dy >= 0 {
				q += 2
			}
			quad[q] += l
			quadN[q]++
		}
	}
	var b strings.Builder
	b.WriteString("rings r<0.25,0.5,0.75,1,1.25,more:")
	for k := range ring {
		if ringN[k] > 0 {
			fmt.Fprintf(&b, " %.3f", ring[k]/float64(ringN[k]))
		}
	}
	b.WriteString("; quadrants TL TR BL BR:")
	for k := range quad {
		fmt.Fprintf(&b, " %.3f", quad[k]/float64(quadN[k]))
	}
	return b.String()
}
