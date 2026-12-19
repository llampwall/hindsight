// Package himap — forge_lumieres.go : les lumieres posees d'une variante Forge, converties
// en lumieres publiees.
//
// LOCAL-CHANGE (infinite-theater-3d): new file. A Forge map's lights are objects the match's
// own map variant places (mapvar.Object, bag #8.18[0]); the map's own module carries only its
// canvas's lights. LumieresForge converts the variant's light objects into placed lights:
// position and beam axis from the object transform, brightness as energy, the cone angles
// (degrees), the near and far attenuation windows, Fog Intensity, the switch and shadow flags,
// and the light-ray cone the bag declares (LightRays, published as a `rays` field).
//
// THE BAG (LOCAL-CHANGE (infinite-theater-3d, onyx), 2026-12-04): the game's own property names,
// read from the Forge light serializer 0x14330d058 and each property's registration (CONFIRMED;
// the field list and defaults are mapvar.go's light bag constants). A field equal to its default
// is not stored, so an absent field holds the default. Distances are world units, raw: the Forge
// panel prints them x10 (rays-1, object 1475 of Solitude 9531540e, is stored at (-11.81, -36.14,
// 91.33) and printed (-118.05, -361.45, 913.25)); until 2026-12-04 the range and the ray cone's
// sizes were multiplied by 10 to match the panel (a40558c7, a9a4c8f9).
//
//	.1 / .28  the color index and the palette it indexes (mapvar.LightColor)
//	.2        m_intensity "Brightness"                -> energy (no scale: the path from
//	                                                     m_intensity to the light record is open)
//	.17 / .18 m_innerConeAngle / m_outerConeAngle      -> cone, defaults 0 / 60
//	.39 / .19 m_nearAttenuationBegin / m_nearAttenuation -> near [start, end], defaults 0 / 0.1
//	.40 / .20 m_farAttenuationBegin / m_farAttenuation   -> farStart / range, defaults 0 / 10
//	.41       m_fogIntensity                          -> fogIntensity, default 1 (.7, read as the
//	                                                     fog until 2026-12-04, is m_lightIntensityFunctionRate)
//	.27       m_isActive                              -> forge.active, default on
//	.21 / .22 m_staticShadows / m_dynamicShadows       -> forge.staticShadows / dynamicShadows
//	.23       m_shadowStart                           -> forge.shadowStart (when above 0)
//	                                                     (exported only; lamps cast no shadow here)
//	box shape #8.0[0].0 + .30 m_obbCenterOffset         -> forge.box {min, max} (world, Halo
//	                                                     axes; the OBB, mapvar.LightBox)
//	.11 gobo choice                                     -> forge.gobo; Gobos (the GobS, GobosForge)
//	.14 .15 .16 .25 .26 .29 .36 .37 the ray cone (mapvar.LightRays)
//
// AN INACTIVE LIGHT (.27 stored false) keeps its ray cone (ConesDesLumieresForge) and publishes
// no lamp: its `levelupLights` entry carries `forge.active` false and the viewer skips it
// (readPlacedLights). INFERRED from two lights (rays-1, rays-2): the panel's "Enable Parent Light
// Off" is m_isActive false, and the game draws the cone while the light emits nothing. Which
// consumer skips an inactive light in the game is not traced.
package himap

// LOCAL-CHANGE (infinite-theater-3d): new file, the Forge light objects' conversion; the color
// resolves in the object or lighting palette by the bag's field 28.

import (
	"github.com/JGtm/halo-infinite-files-reader/mapvar"
	"math"
)

// ForgeLampe (LOCAL-CHANGE (infinite-theater-3d, onyx)) is what a Forge light carries beyond the
// game record's fields: its switch (.27 m_isActive) and its shadow flags (.21 m_staticShadows,
// .22 m_dynamicShadows), published as `forge` on its `levelupLights` entry.
type ForgeLampe struct {
	Active                        bool
	StaticShadows, DynamicShadows bool
	// ShadowStart (LOCAL-CHANGE (onyx, fix/forge-light-decode)): .23 m_shadowStart, stored world
	// units, the spot shadow camera's near plane (0: range / 100; Library forge-light-bag.md).
	ShadowStart float64
	// ColorSet (LOCAL-CHANGE (onyx, fix/forge-light-decode)): the bag's palette color resolved (a
	// black one draws no ray cone in the game, 0x1422b8996).
	ColorSet bool
	// Box (LOCAL-CHANGE (onyx, fix/forge-light-obb)): the light's OBB as world-space corners,
	// Halo axes (mapvar.LightBox: the object's box shape around position + .30), nil when the OBB
	// is off. BoxYawPitchRoll is .43 (zero on Solitude); a non-zero one leaves the box unclipped
	// in the viewer, its frame not being established.
	Box             *[2][3]float64
	BoxYawPitchRoll [3]float64
	// Gobo (LOCAL-CHANGE (onyx, fix/forge-light-obb)): the bag's gobo choice (.11, a StringId
	// naming a forg 0x51 "forge gobo definitions" entry, CatalogueGobosForge), 0 for none.
	// GobosForge turns it into Lumiere.Gobos (the `GobS`) on a switched-on light, which then
	// takes the native spot gobo path (LitGobos, the glTF `texture`).
	Gobo uint32
}

// LumieresForge converts the variant's light objects (`objs`, the ones whose bag the variant
// gives the light fields, mapvar.LightRays nil for the rest) into placed lights, in object
// order. Each bag's color index resolves in the palette its field 28 names (mapvar.LightColor):
// `objects`, the object palette (forge_materials.json "colors"), or `lighting`, Forge's lighting
// palette (forg 00000051); a nil or short palette publishes no color. Inactive lights are kept
// (their ray cones draw); Lumiere.Forge.Active says which.
func LumieresForge(objs []mapvar.Object, objects, lighting [][3]float64) []Lumiere {
	var out []Lumiere
	for _, o := range objs {
		if o.DeletedAtStart { // LOCAL-CHANGE (infinite-theater-3d): its script deletes it at start
			continue
		}
		l := forgeLumiere(o, objects, lighting)
		if l != nil {
			out = append(out, *l)
		}
	}
	return out
}

// forgeLumiere converts one variant object, nil when its bag carries no light fields.
func forgeLumiere(o mapvar.Object, objects, lighting [][3]float64) *Lumiere {
	bag := o.LightRays // the bag's cone, when the light has one
	if !o.HasLightBag() {
		return nil
	}
	l := &Lumiere{
		Position: [3]float64{o.Pos.X, o.Pos.Y, o.Pos.Z},
		Type:     LumiereProjecteur,
	}
	// LOCAL-CHANGE (onyx, fix/forge-light-cones): the beam runs along the object's -Up (#4) and the
	// light's own up is its Forward (#5); until 2026-12-05 the Forward unit vector was passed as
	// yaw / pitch / roll radians (a type error). INFERRED from the two boxes the owner's panels
	// gave: light 51's (object 529) box center lies 4 degrees from -Up (40 from the old direction),
	// light 155's (object 1026) 16 degrees (29 from the old one; its Forward is 89 degrees off).
	// The game's mapping of the object axes to the light's runtime forward (+0x2C) and up (+0x38)
	// is not traced (0x1404a9ed1 copies them from the instance's +0xC4 / +0xD0).
	if beam, ok := unit([3]float64{-o.Up.X, -o.Up.Y, -o.Up.Z}); ok {
		l.Orientation = orientationDeDirection(beam)
		if up, ok := unit([3]float64{o.Forward.X, o.Forward.Y, o.Forward.Z}); ok {
			l.Haut = &up
		}
	}
	colorSet := false
	if c, ok := o.LightColor(objects, lighting); ok {
		l.Couleur = c
		colorSet = true
	}
	if e := o.LightBrightness(); e != nil {
		l.Energie = *e
	}
	// The record's windows (Lumiere: DebutProche +0x44 the begin window's start N0, DebutLointain
	// +0xE8 its end N1, LargeurProche +0xBC the far window's start F0, Portee +0x40 its end F1).
	// LOCAL-CHANGE (onyx fix/placed-lights, 2026-12-05): F0 is .19 and N1 is .40 (CONFIRMED,
	// Library forge-light-bag.md "The light record, field by field"); until then the two were
	// swapped, so a Forge light's far falloff started at .40 (0 on most lights: 1/d^2 from the
	// lamp) and its begin window ran to .19 (0.1 by default). F0 is capped at F1 (0x1404b35ef).
	l.Portee = o.LightRange()
	l.DebutProche, l.LargeurProche = o.LightNearAttenuation()
	l.LargeurProche = min(l.LargeurProche, l.Portee)
	l.DebutLointain = o.LightFarAttenuationBegin()
	l.ConeInterieur, l.ConeExterieur = o.LightCone()
	// LOCAL-CHANGE (onyx fix/placed-lights): .0 m_lightType 0 is a Point, which the game runs as an
	// omni with no cone terms (its stored cone unused); an absent .0 is a Spot, and a Spot whose
	// outer cone is 360 degrees or more stays an omni (CONFIRMED, 0x1422b9167, 0x1422b9176).
	if o.LightIsPoint() || l.ConeExterieur >= 360 {
		l.Type = LumiereOmni
	}
	// LOCAL-CHANGE (onyx fix/placed-lights): the Forge light's record terms the bag does not carry
	// (CONFIRMED, mapextractor.ForgeLightSource): .38 minimum roughness, the `ligh 8650bc28`
	// switches (Diffuse and Specular Contribution 1) and its Camera Distance Fade.
	l.RugositeMin = o.LightMinRoughness()
	l.Speculaire, l.Diffuse = true, true
	l.FonduCamera = FonduCameraForge
	l.Brouillard = o.LightFogIntensity()
	static, dynamic := o.LightShadows()
	l.Forge = &ForgeLampe{Active: o.LightActive(), StaticShadows: static, DynamicShadows: dynamic, ShadowStart: o.LightShadowStart(), ColorSet: colorSet, Gobo: o.LightGobo()}
	if b, ok := o.LightBox(); ok {
		box := [2][3]float64{}
		for i := range 3 {
			box[0][i] = l.Position[i] + b.Min[i]
			box[1][i] = l.Position[i] + b.Max[i]
		}
		l.Forge.Box, l.Forge.BoxYawPitchRoll = &box, b.YawPitchRoll
	}
	if bag != nil {
		l.Rays = &RaysLumiere{Intensity: bag.Intensity, Length: bag.Length, Width: bag.Width, Choice: bag.Choice,
			FadeStart: bag.FadeStart, FadeEnd: bag.FadeEnd, NearFadeStart: bag.NearFadeStart, NearFadeEnd: bag.NearFadeEnd}
	}
	return l
}

// GobosForge (LOCAL-CHANGE (onyx, fix/forge-light-obb)) points each switched-on Forge spot light's
// gobo choice (ForgeLampe.Gobo) at the `GobS` the choice table `cat` (CatalogueGobosForge) names,
// in Lumiere.Gobos, the field a native light's +0x1E4 reference fills: from there LitGobos decodes
// it and the GLB publishes it as the light's `texture`, as for a native spot. A light switched off
// draws no lamp, so it gets none; a choice the table does not name is left without. Returns the
// count set.
func GobosForge(ls []Lumiere, cat map[uint32]uint32) int {
	n := 0
	for i := range ls {
		f := ls[i].Forge
		if f == nil || !f.Active || f.Gobo == 0 || ls[i].Type != LumiereProjecteur {
			continue
		}
		if g, ok := cat[f.Gobo]; ok {
			ls[i].Gobos = g
			n++
		}
	}
	return n
}

// unit normalizes v; ok=false for a zero vector.
func unit(v [3]float64) ([3]float64, bool) {
	n := math.Sqrt(v[0]*v[0] + v[1]*v[1] + v[2]*v[2])
	if n < 1e-9 {
		return v, false
	}
	return [3]float64{v[0] / n, v[1] / n, v[2] / n}, true
}

// orientationDeDirection is DirectionProjecteur's inverse: the (yaw, pitch, 0) whose beam is the
// unit vector d, so every consumer of Lumiere.Orientation (the lamp, its ray cone) sees d.
func orientationDeDirection(d [3]float64) [3]float64 {
	tangage := math.Acos(max(-1, min(1, -d[2])))
	lacet := 0.0
	if math.Sin(tangage) > 1e-9 {
		lacet = math.Atan2(-d[0], d[1])
	}
	return [3]float64{lacet, -tangage, 0}
}
