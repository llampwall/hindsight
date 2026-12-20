// Package mapvar — mapvar.go : grammaire métier d'une variante de carte (.mvar).
//
// Grammaire ÉTABLIE sur pièces (cf. tests sur fixtures breaker/cliffhanger) :
//
//	root[1]                  en-tête de carte (root[1][0][0] = identifiant de niveau)
//	root[3]                  liste des objets placés
//	root[6]                  tables de regroupement (non exploitées ici)
//	root[10][1]              table des chaînes lisibles (paires nom d'instance / préfab)
//	root[11]                 surcharges de propriétés indexées (non exploitées ici)
//
// Par objet (root[3][i]) :
//
//	[2][0]     type_id int32  (identifiant de type d'objet Forge)
//	[3]        position  vec3 (repère monde, mètres — même repère que les positions joueur)
//	[4]        vecteur up
//	[5]        vecteur forward
//	[7]        flags uint8
//	[8]        sac de propriétés — voir gameplayBag ci-dessous
//	[10][0]    identifiant d'instance int32
//
// Sac de propriétés #8, sous-arbre gameplay ([0] → liste de 1 struct) :
//
//	[0][0]     sac de FORME (famille + dimensions) — voir shape.go
//	[1]        catégorie int
//	[8]        index d'équipe (0 / 1) — ABSENT si l'objet n'est pas d'équipe
//	[9]        liste de labels ; chaque entrée est un struct{0: hash int32}
//
// Sac de propriétés #8, hors sous-arbre gameplay :
//
//	[4][0][0]  StringId de lieu (zones nommées) — voir readLocationID
//	[23][0][0] échelle vec3 par axe local (avant, gauche, haut) — ABSENTE quand l'objet garde
//	           l'échelle de son type
//	[24][0]    [0] Forge mode int (3 telescoping), [1][0] representation hash
//	           (LOCAL-CHANGE (infinite-theater-3d): the mode is read)
//
// Le hash de label est un murmur3_x86_32(seed=0) du nom snake_case du label
// (CRAQUÉ : murmur3("stockpile_socket") == 2110778921, valeur observée telle quelle
// dans ctf_breaker.mvar). Voir objectives.go pour la table de résolution.
package mapvar

// LOCAL-CHANGE: user-visible strings translated to English.

import "fmt"

// Vec3 est une position ou une direction en repère monde.
type Vec3 struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	Z float64 `json:"z"`
}

// TeamUnset marque un objet sans index d'équipe.
const TeamUnset = -1

// ModeForgeTelescopique (LOCAL-CHANGE (infinite-theater-3d)): the Object.ModeForge of a
// telescoping object, which fits one of its type's sizes to its scale.
const ModeForgeTelescopique = 3

// Object est un objet placé par la variante de carte.
type Object struct {
	Index   int
	StyleID *int32
	// RepresentationID est le hash du nom choisi au chemin 8/24[0]/1/0, nil quand absent.
	RepresentationID *int32
	TypeID           int32
	Pos              Vec3
	Up               Vec3
	Forward          Vec3
	Flags            uint8
	Category         int
	TeamIndex        int
	Labels           []int32
	InstanceID       int32
	// ShapeRaw : les entiers du sac de forme, non convertis. nil quand l'objet
	// n'a pas de forme (cas normal des objectifs ponctuels). Voir shape.go —
	// la conversion en mètres passe par Object.Shape().
	ShapeRaw *ShapeRaw
	// LocationID : le StringId de LIEU porte au chemin `#8/4[]/0/0`. Non nul sur les seuls
	// objets « zone nommee » (TypeID `TypeIDZoneNommee`), il se resout contre le tableau du
	// tag global `locs` — le MEME vocabulaire que les callouts des cartes natives (mesure du
	// 2026-08-27 : 439 des 463 chaines connues y figurent, et 18/18 des StringId d Isolation
	// s y resolvent).
	//
	// POURQUOI PERSONNE NE L AVAIT VU : un balayage d entiers LE32 du fichier rend ZERO
	// occurrence — les entiers Bond sont des varint zigzag, il faut decoder l arbre. D ou
	// l affirmation, longtemps ecrite dans nos en-tetes, qu une carte Forge n a pas de
	// callouts. Elle est FAUSSE : le zero ne vaut que pour les CANEVAS.
	LocationID uint32
	// Scale : l'échelle de l'objet par axe local (X avant, Y gauche, Z haut), au chemin
	// `#8/23[0]/0`. nil quand l'objet n'en porte pas : il garde l'échelle unitaire de son type.
	Scale *Vec3
	// ModeForge (LOCAL-CHANGE (infinite-theater-3d)): the object's Forge mode at `#8/24[0]/0`
	// (1 dynamic, 2 static, 3 telescoping, 4 kit, as Ekur's add-on names them); 0 when absent.
	ModeForge int
	// LightRays (LOCAL-CHANGE (infinite-theater-3d)): the god-ray cone the light's bag
	// declares, light bag field #8.18[0]; nil when the light has no cone.
	LightRays *LightRays
	// ReflectionVolume (LOCAL-CHANGE (infinite-theater-3d)): a Forge Reflection Volume's
	// CubemapVolumeProperties, bag field #8.28[0] (cubemap.go); nil on every other object.
	ReflectionVolume *ReflectionVolume
	// FX (LOCAL-CHANGE (infinite-theater-3d, onyx)): an FX object's FXProperties, bag field
	// #8.25[0] (fx.go); nil on every object without one.
	FX *FXProperties
	// DeletedAtStart (LOCAL-CHANGE (infinite-theater-3d)): the variant's own Forge script deletes
	// the object at round start (script_deletes.go), so it is never drawn.
	DeletedAtStart bool
	// lightBagValue (LOCAL-CHANGE (infinite-theater-3d)): the object's per-object property bag
	// (#8.18[0]) itself, nil when the object carries none; the Light* methods read from it.
	lightBagValue *Value
}

// Variant est une variante de carte décodée.
type Variant struct {
	Objects []Object
	Styles  map[int32][]StyleLayer
	Names   []string // root[10][1] : chaînes lisibles, ordre du fichier
	LevelID int32    // root[1][0][0]

	// StyleGrimes (LOCAL-CHANGE (infinite-theater-3d)): each style's grime, by style id.
	StyleGrimes map[int32]StyleGrime

	// Lighting (LOCAL-CHANGE (infinite-theater-3d)): the variant's own "Lights & Atmosphere"
	// options, root[1][39]; nil when absent.
	Lighting *Lighting

	// SpawnTimeOverrides (LOCAL-CHANGE (infinite-theater-3d, onyx), CONFIRMED, see
	// pad_overrides.go, infinite-library 8c3831b): root[11]'s Spawn Time overrides in seconds, by
	// Object.Index. nil when the document carries none; an object absent from it keeps 343's
	// default, which is not read here.
	SpawnTimeOverrides map[int]float64

	// GrenadeItems (LOCAL-CHANGE (infinite-theater-3d, onyx), CONFIRMED, see
	// PadGrenadeItemOverrides): root[11]'s per-pad grenade item StringIDs, by Object.Index.
	// nil when the document carries none.
	GrenadeItems map[int]uint32
}

// Lighting (LOCAL-CHANGE (infinite-theater-3d)) is the part of a variant's "Lights & Atmosphere"
// options (root[1][39]) read so far. MEASURED: field 0 is the Sunlight intensity (0 to 100), the
// value the level's own sun declares when the variant keeps it (Recharge: 9 in both); Forge maps
// set their own (Fortress 25 on a canvas whose sun is 5). Field 1 is the palette index;
// field 18 selects the palette: 1 the forg object palette (root +0x10), 2 the forg lighting
// palette (root +0x24) (infinite-library 9852a07 and df488c1, SOLVED.md "Forge sky and
// atmosphere", continued 2026-11-23). Both palettes are read from the tag; INFERRED: what the
// selector means, to be confirmed by Solitude's render against its footage (lighting[74] is
// pale blue, as its sunlit surfaces are in the game).
//
// Field 2 is the Sun Direction, {0: yaw, 1: pitch} in degrees, the level's sun azimuth and
// latitude as its `dwsg` names them: native variants store their scenario's values there
// (Recharge 250/28, Live Fire 138/52, Streets 220/22, Aquarius 60/40, all equal to their `dwsg`),
// Forge maps their own (Fortress 60/30, Vacancy 50/20, Origin 0/330 over canvases at 222/40 and
// 231.8/71.6). A sub-field left out holds the default, 0 (Origin's yaw).
type Lighting struct {
	SunIntensity *float64
	// SunColorIndex is field 1 (0 when absent); SunColorSwitch is field 18 (0 when absent).
	SunColorIndex  int
	SunColorSwitch int
	// SunDirection is field 2, nil when absent (LOCAL-CHANGE (infinite-theater-3d)).
	SunDirection *SunDirection
	// LOCAL-CHANGE: Forge Light & Atmosphere, confirmed against Solitude's panel.
	// Absent atmospheric floats read 0 (confirmed for Recharge fields 16, 23, 24, 27,
	// 30, 31, 33; inferred for the others) when their override bit is set; a field whose
	// bit is clear is nil whatever is stored (OverrideBits). Absent picks and Enabled remain nil.
	BounceIntensity, SkyLightIntensity *float64
	// Wind direction (field 9, yaw and pitch in degrees) and speed (field 10);
	// its relation to volumetric noise is inferred.
	WindYaw, WindPitch, WindSpeed                                     *float64
	SkyIntensity, SkySunIntensity, SkyTintIntensity, SunTintIntensity *float64
	SkyTint, SunTint, InscatterTint                                   *ColorPick
	// BounceTint is the Light Bounce section's Bounce Tint (field 4 the index, field 19 the
	// palette, the struct's m_lightBounceTint +0x18 and m_lightBounceTintPaletteType +0x70 after
	// the sun's +0x6c field 18); nil when the variant stores no palette for it. In the game a pick
	// replaces the canvas Static Tint (DWS id 0x57, `0x142cac9c0`; Library sun-intensity-fill.md
	// round 8, CONFIRMED). Field 19 is its palette: CONFIRMED on the store, it is stored exactly
	// where field 4 is (Lattice, Vacancy, Origin; not Solitude), as field 20 is with field 6.
	BounceTint                                       *ColorPick
	Fog                                              *AtmosphericFog
	VolumetricEnabled                                *bool
	VolumetricDensity, VolumetricNear, VolumetricFar *float64
	// SkyLightTint (LOCAL-CHANGE (infinite-theater-3d, onyx, fix/look-audit)) is the Sky Light
	// section's tint: m_skyTint (field 6, +0x20) and m_skyTintPaletteType (field 20, +0x74), gated by
	// override bit 6 (exe dws -forge: thunk 0x1423906d4 sets DWS id 0x56 `Indirect Lighting\Sky
	// Tint` through the color setter 0x142cadb14, the Bounce Tint's path). nil when the bit is clear
	// or no palette is stored. CONFIRMED field ids and offsets (exe bond 0x143318f04).
	SkyLightTint *ColorPick
	// SkyDirectionalTint (LOCAL-CHANGE (infinite-theater-3d, onyx, fix/look-audit)) is the Sky
	// Light section's six directional tints: m_skyDirectionalTint (field 7, list<int32>, +0x24) and
	// m_skyDirectionalTintPaletteType (field 21, list<int32>, +0x78), gated by override bit 7, in
	// list order. The gate 0x140aca424 tests bit 7 and the thunk 0x142390a54 maps list index i to a
	// DWS id through 0x142ca9d4c: 0 -> 0x50 (+Z), 1 -> none (skipped), 2 -> 0x4e (+X), 3 -> 0x4c
	// (-X), 4 -> 0x4d (-Y), 5 -> 0x4f (+Y), CONFIRMED in the exe (2026-12-04). nil when the bit is
	// clear or the lists are absent; an entry is nil when its palette is missing.
	SkyDirectionalTint []*ColorPick
	// VolumetricColor (LOCAL-CHANGE (infinite-theater-3d, onyx, fix/look-audit)) is the volumetric
	// fog color: m_volumetricFogColor (field 15, +0x60) and its palette type (field 22, +0x98),
	// gated by override bit 22; the thunk 0x1423907e6 sets both DWS ids 0x3f `VolFog Color 1` and
	// 0x40 `VolFog Color 2` from it (exe dws -forge). nil when the bit is clear or no palette is stored.
	VolumetricColor *ColorPick
}

// ColorPick is an unresolved Forge palette selection (LOCAL-CHANGE).
type ColorPick struct{ Index, Palette int }

// AtmosphericFog holds Forge's atmospheric fog fields (LOCAL-CHANGE).
type AtmosphericFog struct {
	Offset, NearFalloff, Intensity, DepthScale      *float64
	FalloffUp, FalloffDown, SkyIntensity, Inscatter *float64
}

// SunDirection (LOCAL-CHANGE (infinite-theater-3d)) is a variant's Sun Direction: Yaw is the sun
// azimuth and Pitch its latitude, in the `dwsg` sense (himap.DirectionSoleil), in degrees.
type SunDirection struct {
	Yaw, Pitch float64
	// CanvasYaw, CanvasPitch (LOCAL-CHANGE (infinite-theater-3d, onyx, fix/forge-override-bits)):
	// the axis's override bit is clear (neither bit 2 nor its own 40 / 41), so the canvas keeps it.
	CanvasYaw, CanvasPitch bool
}

// LightRays (LOCAL-CHANGE (infinite-theater-3d), CONFIRMED against Jordan's Forge captures on
// Solitude, see infinite-library docs/research/forge-light-bag.md and
// docs/reference/forge-solitude/README.md): a light object's god-ray cone ("Cone" with Type
// "Light Rays [Static]", a `licn` pick). The bag fields are read by value on the 22 Solitude
// lights that carry the cone choice (object 1475 pins them against its panel page):
//
//	.15 = Width / 10          (3.8 for a 38-wide cone)
//	.16 = Length / 10         (25 for a 250-long cone)
//	.29 = Intensity           (0.4)
//	.14 = the cone choice     (0x9e8739fa, the `licn` entry; stored as a struct{0: int32} or a
//	                            one-element list of it; the `licn` tag's own name hash is
//	                            0xa7b63f8a)
//	.18 = the outer cone angle (90, a direct uint8, the panel's "Outer Cone Angle")
//
// The cone's camera fades (LOCAL-CHANGE (infinite-theater-3d, onyx), ported from the uncommitted
// cone decode 6a65c387, re-measured 2026-11-30 over the 52 stored match variants):
//
//	.25 = Fade Start / 10     (panel default 150; absent on rays-1/rays-2, whose panels print 150)
//	.26 = Fade End / 10       (panel default 350; absent on rays-1/rays-2, whose panels print 350)
//
// INFERRED, not pinned by a capture that changes them: Solitude's panels print only the
// defaults, and those lights carry neither field (a bag field left out holds the default). The
// stored values agree with the reading: .25 takes 10..17.5 (14.9, 16.4, 16.5 among them) and
// never 15, .26 takes 12..34.9 (34.6, 34.9) and never 35, and where both are present the start
// is below the end (10/12 on 2a6fb091's six cone lights, 10.05/27.5 on 25be4832 object 286).
// The fields also appear on lights whose Cone Type is none: the panel keeps a cone section on
// every light.
//
// NOT READ, on the same census: the WIP named .21 "Enable Parent Light" and .33/.34 "Near Fade
// End/Start". rays-1 and rays-2 (panel "Enable Parent Light Off") carry BOTH .21 and .27 as
// false, so the capture does not say which is the toggle; .27 sits almost only on cone lights
// (Solitude 20 of 23 cone lights, 0 of 83 others) while .21 is on 51 of Solitude's 83 lights
// without a cone. .33 and .34 each take 0.1 and 0.5 on some lights (9f9bf071: .34 = 0.5 on 28
// lights), which a field whose default is 0.1 or 0.5 would not store, so the panel's near fades
// (5 / 1) are not shown to be those fields. The near fades and the parent toggle stay the panel
// defaults downstream.
//
// SUPERSEDED 2026-12-04 (LOCAL-CHANGE (infinite-theater-3d, onyx)): the field names above are the
// panel's; the game's own are in the light bag constants below (m_lightConeWidth .15,
// m_lightConeHeight .16, m_lightConeFadeStart/End .25/.26, m_isActive .27,
// m_lightConeNearFadeStart/End .36/.37). The panel prints distances at 10x the stored world
// units (rays-1's stored position (-11.81, -36.14, 91.33) prints (-118.05, -361.45, 913.25)), so
// the cone's sizes and fades are kept raw, in the world units the positions are in, and an absent
// field holds its registered default (15 / 35 far, 5 / 1 near, 4 / 2 width / height).
type LightRays struct {
	// Intensity (.29), Length (.16 m_lightConeHeight, default 2), Width (.15, default 4): raw,
	// world units.
	Intensity, Length, Width float64
	// Choice is the cone's `licn` id (0x9e8739fa for "Light Rays [Static]"), 0 when absent.
	Choice uint32
	// FadeStart, FadeEnd (.25 / .26, defaults 15 / 35) and NearFadeStart, NearFadeEnd (.36 / .37,
	// defaults 5 / 1): the cone's camera fades, raw world units, the default when left out.
	FadeStart, FadeEnd, NearFadeStart, NearFadeEnd float64
}

// LightRaysChoice (LOCAL-CHANGE (infinite-theater-3d)): the `licn` entry the panel names
// "Light Rays [Static]", the only cone choice a measured variant has set so far (all 22 of
// Solitude 9531540e's cone lights pick it).
const LightRaysChoice uint32 = 0x9e8739fa

// The light object's bag fields, #8.18[0] (LOCAL-CHANGE (infinite-theater-3d, onyx)): the game's
// own property names, read from the Forge light serializer 0x14330d058 and each property's
// registration (CONFIRMED, 2026-12-04; the defaults are the registrations' own, e.g. 0x140146220
// registers m_nearAttenuation at 0.1, 0x1401461e0 m_nearAttenuationBegin and 0x140145010
// m_farAttenuationBegin at 0). A field equal to its default is not written (the bool and u8
// writers 0x140b23f90, 0x140e0f7d0), so an absent field holds the default. Distances are stored
// world units; the Forge panel prints them x10. The panel's label follows in quotes.
const (
	lightBagType                  uint16 = 0  // .0 m_lightType: default 1 Spot (0x140145dc9), 0 Point (LOCAL-CHANGE, onyx fix/placed-lights)
	lightBagColorIndex            uint16 = 1  // .1: the color index into the palette .28 names, a direct uint32
	lightBagBrightness            uint16 = 2  // .2 m_intensity: "Brightness" (0.5..1000)
	lightBagIntensityFunctionRate uint16 = 7  // .7 m_lightIntensityFunctionRate (read as "Fog Intensity" until 2026-12-04; not published)
	lightBagConeWidth             uint16 = 15 // .15 m_lightConeWidth: the ray cone's "Width", default 4
	lightBagConeHeight            uint16 = 16 // .16 m_lightConeHeight: the ray cone's "Length", default 2
	lightBagInnerCone             uint16 = 17 // .17 m_innerConeAngle: "Inner Cone Angle", degrees, default 0
	lightBagOuterCone             uint16 = 18 // .18 m_outerConeAngle: "Outer Cone Angle", degrees, default 60, a direct uint8
	lightBagNearAttenuation       uint16 = 19 // .19 m_nearAttenuation: the FAR window's start F0, record +0xBC ("Source Size" in the panel), default 0.1
	lightBagFarAttenuation        uint16 = 20 // .20 m_farAttenuation: "Light Range", the far window's end, default 10
	lightBagStaticShadows         uint16 = 21 // .21 m_staticShadows: default on
	lightBagDynamicShadows        uint16 = 22 // .22 m_dynamicShadows: default off
	lightBagShadowStart           uint16 = 23 // .23 m_shadowStart (read as "Minimum Roughness" until 2026-12-04; not published)
	lightBagConeFadeIn            uint16 = 25 // .25 m_lightConeFadeStart: the ray cone's "Fade Start", default 15
	lightBagConeFadeOut           uint16 = 26 // .26 m_lightConeFadeEnd: the ray cone's "Fade End", default 35
	lightBagIsActive              uint16 = 27 // .27 m_isActive: default on; off is the panel's "Enable Parent Light Off" (INFERRED)
	lightBagGobo                  uint16 = 11 // .11 the gobo choice, a StringId (INFERRED m_goboStringID; see LightGobo)
	lightBagPalette               uint16 = 28 // .28: the palette .1 indexes, SunColorOverrideOn (1) the object one, SunColorLightingPalette (2) the lighting one
	lightBagConeIntensity         uint16 = 29 // .29 m_lightConeIntensityFloat: the ray cone's "Intensity"
	// LOCAL-CHANGE (infinite-theater-3d, onyx, fix/forge-light-obb): the box and area-light fields,
	// paired with their names through the serializer's descriptors (mapvar.LightOBB).
	lightBagObbCenterOffset         uint16 = 30 // .30 m_obbCenterOffset, a vector
	lightBagObbSize                 uint16 = 31 // .31 m_obbSize, a vector
	lightBagObbScaleWithAttenuation uint16 = 32 // .32 m_obbScaleWithAttenuation: "Scale with Light Range", default on
	lightBagAreaLightRadius         uint16 = 33 // .33 m_areaLightRadius, default 0 (not read)
	lightBagAreaLightLength         uint16 = 34 // .34 m_areaLightLength, default 0 (not read)
	lightBagAreaLightEnabled        uint16 = 35 // .35 m_areaLightEnabled, default off (not read)
	lightBagContactShadowsFP        uint16 = 42 // .42 m_enableContactShadowsForFirstPerson, default off (not read)
	lightBagObbYawPitchRoll         uint16 = 43 // .43 m_obbYawPitchRoll, a vector
	lightBagConeNearFadeIn          uint16 = 36 // .36 m_lightConeNearFadeStart: the ray cone's "Near Fade Start", default 5
	lightBagConeNearFadeOut         uint16 = 37 // .37 m_lightConeNearFadeEnd: the ray cone's "Near Fade End", default 1
	lightBagMinRoughness            uint16 = 38 // .38 m_minRoughness: "Minimum Roughness" (not published)
	lightBagNearAttenuationBegin    uint16 = 39 // .39 m_nearAttenuationBegin: the near window's start, default 0
	lightBagFarAttenuationBegin     uint16 = 40 // .40 m_farAttenuationBegin: the BEGIN (near) window's end N1, record +0xE8, default 0
	lightBagFogIntensity            uint16 = 41 // .41 m_fogIntensity: "Fog Intensity", default 1
)

// The registered defaults of the light bag's fields (LOCAL-CHANGE (infinite-theater-3d, onyx),
// CONFIRMED, see the field list above): what an absent field holds.
const (
	LightDefaultConeWidth            = 4.0
	LightDefaultConeIntensity        = 10.0 // .29, Library forge-light-bag.md aaf54e36
	LightDefaultConeHeight           = 2.0
	LightDefaultInnerCone            = 0.0
	LightDefaultOuterCone            = 60.0
	LightDefaultNearAttenuation      = 0.1
	LightDefaultFarAttenuation       = 10.0
	LightDefaultConeFadeStart        = 15.0
	LightDefaultConeFadeEnd          = 35.0
	LightDefaultConeNearFadeStart    = 5.0
	LightDefaultConeNearFadeEnd      = 1.0
	LightDefaultFogIntensity         = 1.0
	LightDefaultNearAttenuationBegin = 0.0
	LightDefaultFarAttenuationBegin  = 0.0
)

// Sun color palette selectors (LOCAL-CHANGE (infinite-theater-3d)).
const (
	SunColorOverrideOn      = 1 // object palette
	SunColorLightingPalette = 2
)

func readLighting(root Value) *Lighting {
	hdr, ok := root.Field(1)
	if !ok {
		return nil
	}
	opts, ok := hdr.Field(39)
	if !ok || opts.Fields == nil {
		return nil
	}
	l := &Lighting{}
	// Sunlight intensity stays nil when absent, as in infinite-library 4a54423 (whether the
	// game reads it as 0 is unconfirmed), so the canvas's sun keeps its strength.
	// LOCAL-CHANGE (infinite-theater-3d, onyx, fix/forge-override-bits): a field applies only when
	// its override bit is set (OverrideBits); a clear bit leaves the field nil (0 for the sun color
	// ints), so the canvas value stays, whatever value the variant stores.
	bits := OverrideBits(opts)
	on := func(bit int) bool { return bits&(1<<uint(bit)) != 0 }
	if f, ok := opts.Field(0); ok && on(overrideSunIntensity) {
		v := f.Float
		l.SunIntensity = &v
	}
	if on(overrideSunColor) {
		if f, ok := opts.Field(1); ok {
			l.SunColorIndex = int(f.Int)
		}
		if f, ok := opts.Field(18); ok {
			l.SunColorSwitch = int(f.Int)
		}
	}
	// The runtime opens each sun axis on bit 2 or on its own bit (yaw 40, pitch 41); roll (42) has
	// no gate (Library forge-schema.md, CONFIRMED).
	yawOn := on(overrideSunDirection) || on(overrideSunYaw)
	pitchOn := on(overrideSunDirection) || on(overrideSunPitch)
	if f, ok := opts.Field(2); ok && f.Fields != nil && (yawOn || pitchOn) {
		d := &SunDirection{CanvasYaw: !yawOn, CanvasPitch: !pitchOn}
		if c, ok := f.Field(0); ok && yawOn {
			d.Yaw = c.Float
		}
		if c, ok := f.Field(1); ok && pitchOn {
			d.Pitch = c.Float
		}
		l.SunDirection = d
	}
	// LOCAL-CHANGE: an absent atmospheric float reads zero (infinite-library 4a54423), but only
	// when its bit is set; a clear bit gives nil.
	num := func(bit int, id uint16) *float64 {
		if !on(bit) {
			return nil
		}
		v := 0.0
		if f, ok := opts.Field(id); ok {
			v = f.Float
		}
		return &v
	}
	pick := func(bit int, index, palette uint16) *ColorPick {
		if !on(bit) {
			return nil
		}
		p, ok := opts.Field(palette)
		if !ok {
			return nil
		}
		c := &ColorPick{Palette: int(p.Int)}
		if i, ok := opts.Field(index); ok {
			c.Index = int(i.Int)
		}
		return c
	}
	l.BounceIntensity, l.SkyLightIntensity = num(overrideLightBounceIntensity, 3), num(overrideSkyLightIntensity, 5)
	l.BounceTint = pick(overrideLightBounceTint, 4, 19)
	l.WindSpeed = num(overrideWindSpeed, 10)
	if on(overrideWindDirection) {
		l.WindYaw, l.WindPitch = new(float64), new(float64)
		if f, ok := opts.Field(9); ok {
			if c, ok := f.Field(0); ok {
				*l.WindYaw = c.Float
			}
			if c, ok := f.Field(1); ok {
				*l.WindPitch = c.Float
			}
		}
	}
	l.SkyIntensity, l.SkySunIntensity = num(overrideRayleighScale, 23), num(overrideMieScale, 24)
	l.SkyTintIntensity, l.SunTintIntensity = num(overrideRayleighTintStrength, 27), num(overrideMieTintStrength, 30)
	l.SkyTint = pick(overrideRayleighTintColor, 25, 26)
	l.SunTint = pick(overrideMieTintColor, 28, 29)
	l.InscatterTint = pick(overrideFakeInscatteringColor, 39, 40)
	l.Fog = &AtmosphericFog{
		num(overrideFogExtinctionOffset, 31), num(overrideFogExtinctionFadeDistance, 32),
		num(overrideBrunetonFogIntensity, 33), num(overrideFogDepthScale, 34),
		num(overrideBrunetonFogFalloffEndUp, 35), num(overrideBrunetonFogFalloffEndDown, 36),
		num(overrideRayleighStrength, 37), num(overrideInscatteringStrength, 38),
	}
	if f, ok := opts.Field(13); ok && on(overrideVolumetricFogEnabled) {
		on := f.Uint != 0
		l.VolumetricEnabled = &on
	}
	l.VolumetricDensity = num(overrideVolumetricFogDensity, 14)
	l.VolumetricNear, l.VolumetricFar = num(overrideVolumetricFogNearRange, 16), num(overrideVolumetricFogFarRange, 17)
	// LOCAL-CHANGE (infinite-theater-3d, onyx, fix/look-audit): the Sky Light tints and the
	// volumetric fog color, the three picks the override-bit pass left unread.
	l.SkyLightTint = pick(overrideSkyLightTint, 6, 20)
	l.VolumetricColor = pick(overrideVolumetricFogColor, 15, 22)
	if on(overrideSkyDirectionalTint) {
		idx, okIdx := opts.Field(7)
		pal, okPal := opts.Field(21)
		if okIdx && okPal {
			l.SkyDirectionalTint = make([]*ColorPick, len(idx.Items))
			for i, it := range idx.Items {
				if i >= len(pal.Items) {
					break
				}
				l.SkyDirectionalTint[i] = &ColorPick{Index: listInt(it), Palette: listInt(pal.Items[i])}
			}
		}
	}
	return l
}

// listInt reads a list<int32> element, which the decoder may hold signed or unsigned
// (LOCAL-CHANGE (infinite-theater-3d, onyx, fix/look-audit)).
func listInt(v Value) int {
	if v.Uint != 0 {
		return int(int32(uint32(v.Uint)))
	}
	return int(v.Int)
}

// The Light & Atmosphere override bits (LOCAL-CHANGE (infinite-theater-3d, onyx,
// fix/forge-override-bits)): the values of the game's two reflected enums (registered by
// 0x140147a00, bits 0..31, and 0x140147890, bits 32..42), each gating the field named beside it.
// CONFIRMED, infinite-library docs/research/forge-schema.md "Light & Atmosphere override flags"
// and dws-registry.md; the live apply-all 0x140aca30c runs one gate per field and keeps the canvas
// value when the bit is clear (forge-sky-atmosphere.md, SOLVED 2026-12-04). Fog distance,
// thickness, intensity and tint (8..11), the exposure and ground fog bits (12, 13, 16..19) gate
// nothing in this struct. Sky Tint (6, fields 6/20), Sky Directional Tint (7, fields 7/21) and
// Volumetric Fog Color (22, fields 15/22) are read since fix/look-audit.
const (
	overrideSunIntensity              = 0  // m_sunIntensity (0)
	overrideSunColor                  = 1  // m_sunColor (1, 18)
	overrideSunDirection              = 2  // m_sunDirection (2), both axes
	overrideLightBounceIntensity      = 3  // m_lightBounceIntensity (3)
	overrideLightBounceTint           = 4  // m_lightBounceTint (4, 19)
	overrideSkyLightIntensity         = 5  // m_skyIntensity (5), the panel's Sky Light
	overrideSkyLightTint              = 6  // m_skyTint (6, 20), fix/look-audit
	overrideSkyDirectionalTint        = 7  // m_skyDirectionalTint (7, 21), fix/look-audit
	overrideVolumetricFogColor        = 22 // m_volumetricFogColor (15, 22), fix/look-audit
	overrideWindDirection             = 14 // m_windDirection (9)
	overrideWindSpeed                 = 15 // m_windSpeed (10)
	overrideVolumetricFogEnabled      = 20 // m_volumetricFogEnabled (13)
	overrideVolumetricFogDensity      = 21 // m_volumetricFogDensity (14)
	overrideVolumetricFogNearRange    = 23 // m_volumetricFogNearRange (16)
	overrideVolumetricFogFarRange     = 24 // m_volumetricFogFarRange (17)
	overrideRayleighScale             = 25 // m_rayleighScale (23)
	overrideMieScale                  = 26 // m_mieScale (24)
	overrideRayleighTintColor         = 27 // m_rayleighMultipliedTintColor (25, 26), the Sky Tint pick
	overrideRayleighTintStrength      = 28 // m_rayleighMultipliedTintStrength (27)
	overrideMieTintColor              = 29 // m_mieMultipliedTintColor (28, 29), the Sun Tint pick
	overrideMieTintStrength           = 30 // m_mieMultipliedTintStrength (30)
	overrideFogExtinctionOffset       = 31 // m_fogExtinctionOffset (31)
	overrideFogExtinctionFadeDistance = 32 // m_fogExtinctionFadeDistance (32)
	overrideBrunetonFogIntensity      = 33 // m_brunetonFogIntensity (33)
	overrideFogDepthScale             = 34 // m_fogDepthScale (34)
	overrideBrunetonFogFalloffEndUp   = 35 // m_brunetonFogFalloffEndUp (35)
	overrideBrunetonFogFalloffEndDown = 36 // m_brunetonFogFalloffEndDown (36)
	overrideRayleighStrength          = 37 // m_rayleighStrength (37)
	overrideInscatteringStrength      = 38 // m_inscatteringStrength (38)
	overrideFakeInscatteringColor     = 39 // m_fakeInscatteringColor (39, 40)
	overrideSunYaw                    = 40 // m_sunDirection (2) x
	overrideSunPitch                  = 41 // m_sunDirection (2) y
)

// OverrideBits (LOCAL-CHANGE (infinite-theater-3d, onyx, fix/forge-override-bits)) returns the
// Light & Atmosphere struct's override mask, bit n set for each override the variant sets: field
// 11 (m_overrideFlags, +0x54) is a set of bit indices 0..31 and field 12 (m_overrideFlags2, +0x58)
// a set of indices 0..10 standing for bits 32..42 (writers 0x14334d1e0 and 0x142063bc4). Both are
// omitted when empty, so a variant that stores neither overrides nothing.
func OverrideBits(opts Value) uint64 {
	var bits uint64
	add := func(id uint16, base int) {
		f, ok := opts.Field(id)
		if !ok {
			return
		}
		for _, it := range f.Items {
			n := int(it.Int)
			if it.Uint != 0 {
				n = int(it.Uint)
			}
			if n >= 0 && base+n < 64 {
				bits |= 1 << uint(base+n)
			}
		}
	}
	add(11, 0)
	add(12, 32)
	return bits
}

// Parse décode un .mvar complet.
func Parse(buf []byte) (*Variant, error) {
	root, err := DecodeRoot(buf)
	if err != nil {
		return nil, fmt.Errorf("mapvar: %w", err)
	}
	v := &Variant{Styles: readStyles(root), StyleGrimes: readStyleGrimes(root), Lighting: readLighting(root),
		SpawnTimeOverrides: PadSpawnTimeOverrides(root), GrenadeItems: PadGrenadeItemOverrides(root)}
	if hdr, ok := root.Field(1); ok {
		if sub, ok2 := hdr.Field(0); ok2 {
			if id, ok3 := sub.Field(0); ok3 {
				v.LevelID = int32(id.Int)
			}
		}
	}
	if names, ok := root.Field(10); ok {
		if lst, ok2 := names.Field(1); ok2 {
			for _, it := range lst.Items {
				v.Names = append(v.Names, it.Str)
			}
		}
	}
	objs, ok := root.Field(3)
	if !ok {
		return nil, fmt.Errorf("mapvar: root field 3 (objects) missing")
	}
	v.Objects = make([]Object, 0, len(objs.Items))
	deleted := ScriptDeletedAtStart(root) // LOCAL-CHANGE (infinite-theater-3d)
	for i, raw := range objs.Items {
		o := parseObject(i, raw)
		o.DeletedAtStart = deleted[i]
		v.Objects = append(v.Objects, o)
	}
	return v, nil
}

func parseObject(index int, raw Value) Object {
	o := Object{Index: index, TeamIndex: TeamUnset, Category: -1}
	if t, ok := raw.Field(2); ok {
		if id, ok2 := t.Field(0); ok2 {
			o.TypeID = int32(id.Int)
		}
	}
	o.Pos = readVec(raw, 3)
	o.Up = readVec(raw, 4)
	o.Forward = readVec(raw, 5)
	if f, ok := raw.Field(7); ok {
		o.Flags = uint8(f.Uint)
	}
	if inst, ok := raw.Field(10); ok {
		if v, ok2 := inst.Field(0); ok2 {
			o.InstanceID = int32(v.Int)
		}
	}
	if bag, ok := raw.Field(8); ok {
		readGameplayBag(&o, bag)
	}
	return o
}

// readGameplayBag lit le sous-arbre gameplay du sac #8 : catégorie, index d'équipe
// et labels de mode de jeu.
func readGameplayBag(o *Object, bag Value) {
	o.LightRays = readLightRays(o, bag)
	o.LocationID = readLocationID(bag)
	o.Scale = readScale(bag)
	o.ReflectionVolume = readReflectionVolume(bag) // LOCAL-CHANGE (infinite-theater-3d)
	o.FX = readFX(bag)                             // LOCAL-CHANGE (infinite-theater-3d, onyx)
	if liste, ok := bag.Field(24); ok && len(liste.Items) > 0 {
		if mode, ok := liste.Items[0].Field(0); ok { // LOCAL-CHANGE (infinite-theater-3d)
			o.ModeForge = int(mode.Int)
		}
		if ref, ok := liste.Items[0].Field(1); ok {
			if id, ok := ref.Field(0); ok {
				n := int32(id.Int)
				o.RepresentationID = &n
			}
		}
	}
	sub, ok := bag.Field(0)
	if !ok || len(sub.Items) == 0 {
		return
	}
	gp := sub.Items[0]
	if ref, ok := gp.Field(13); ok {
		if id, ok := ref.Field(0); ok {
			n := int32(id.Int)
			o.StyleID = &n
		}
	}
	o.ShapeRaw = readShape(gp)
	if c, ok := gp.Field(1); ok {
		o.Category = int(c.Int)
	}
	if t, ok := gp.Field(8); ok {
		o.TeamIndex = int(t.Int)
	}
	if lbls, ok := gp.Field(9); ok {
		for _, entry := range lbls.Items {
			if h, ok2 := entry.Field(0); ok2 {
				o.Labels = append(o.Labels, int32(h.Int))
			}
		}
	}
}

// readLocationID lit le StringId de lieu du sac #8, au chemin `4[]/0/0`.
//
// CHEMIN UNIQUE, MESURE : sur les 257 variantes du dump, `root/3[]/8/4[]/0/0` porte 4 151
// occurrences et aucun autre chemin n en porte, a une exception pres (`root/3[]/10/0`, une
// seule, sur `chasm`). La liste `#4` ne contient qu un element sur toutes les zones vues ;
// on lit le premier et on ne suppose rien des suivants.
func readLocationID(bag Value) uint32 {
	lst, ok := bag.Field(4)
	if !ok || len(lst.Items) == 0 {
		return 0
	}
	st, ok := lst.Items[0].Field(0)
	if !ok {
		return 0
	}
	sid, ok := st.Field(0)
	if !ok {
		return 0
	}
	return uint32(sid.Int)
}

// readLightRays (LOCAL-CHANGE (infinite-theater-3d)) reads a light object's god-ray cone from
// its per-object property bag, field #8.18[0]: the cone choice (field 14, a `licn` id) selects
// the cone type, and the bag's cone fields (15 width, 16 length, 29 intensity, 25/26 and 36/37 the
// fades) carry this light's values in world units, raw. nil when the object carries no bag
// or its bag names no cone. The bag itself is kept on the object (lightBagValue) for the
// light field readers (light.go).
func readLightRays(o *Object, bag Value) *LightRays {
	lst, ok := bag.Field(18)
	if !ok || len(lst.Items) == 0 {
		return nil
	}
	b := lst.Items[0]
	o.lightBagValue = &b
	r := &LightRays{}
	if f, ok := b.Field(14); ok {
		// The cone choice is a `licn` id: stored as a one-element list (the real .mvar) or a
		// bare struct. Resolve the first element either way.
		var node Value
		if len(f.Items) > 0 {
			node = f.Items[0]
		} else {
			node = f
		}
		if id, ok := node.Field(0); ok {
			r.Choice = uint32(id.Int)
		}
	}
	// LOCAL-CHANGE (onyx, fix/forge-light-decode): .29 m_lightConeIntensityFloat registers 10 as its
	// default (Library forge-light-bag.md aaf54e36): a bag without it draws its cone at 10, not 0.
	r.Intensity = bagNumber(b, lightBagConeIntensity, LightDefaultConeIntensity)
	// LOCAL-CHANGE (infinite-theater-3d, onyx): sizes and fades raw (world units), the registered
	// default when left out (the light bag constants).
	r.Width = bagNumber(b, lightBagConeWidth, LightDefaultConeWidth)
	r.Length = bagNumber(b, lightBagConeHeight, LightDefaultConeHeight)
	r.FadeStart = bagNumber(b, lightBagConeFadeIn, LightDefaultConeFadeStart)
	r.FadeEnd = bagNumber(b, lightBagConeFadeOut, LightDefaultConeFadeEnd)
	r.NearFadeStart = bagNumber(b, lightBagConeNearFadeIn, LightDefaultConeNearFadeStart)
	r.NearFadeEnd = bagNumber(b, lightBagConeNearFadeOut, LightDefaultConeNearFadeEnd)
	if r.Choice == 0 {
		return nil
	}
	return r
}

// readScale lit l'échelle par axe du sac #8, au chemin `23[0]/0` ; nil sans elle.
func readScale(bag Value) *Vec3 {
	lst, ok := bag.Field(23)
	if !ok || len(lst.Items) == 0 {
		return nil
	}
	if _, ok := lst.Items[0].Field(0); !ok {
		return nil
	}
	s := readVec(lst.Items[0], 0)
	return &s
}

func readVec(raw Value, field uint16) Vec3 {
	v, ok := raw.Field(field)
	if !ok {
		return Vec3{}
	}
	var out Vec3
	if c, ok := v.Field(0); ok {
		out.X = c.Float
	}
	if c, ok := v.Field(1); ok {
		out.Y = c.Float
	}
	if c, ok := v.Field(2); ok {
		out.Z = c.Float
	}
	return out
}

// StyleLayer décrit une couche et sa teinte facultative.
type StyleLayer struct {
	Hash   int32
	Tint   *Vec3
	Scalar float64
	// Spread (LOCAL-CHANGE (infinite-theater-3d, onyx)): the layer's color spread in degrees of
	// hue, field 8 (m_colorSpread, Bond ForgeMaterialEntryLayer, reader 0x143312638 in
	// HaloInfinite.exe); 0 when the field is absent.
	Spread float64
}

func readStyles(root Value) map[int32][]StyleLayer {
	out := map[int32][]StyleLayer{}
	styles, _ := root.Field(8)
	for _, style := range styles.Items {
		ident, ok := style.Field(1)
		if !ok {
			continue
		}
		id, ok := ident.Field(0)
		if !ok {
			continue
		}
		var layers []StyleLayer
		first, ok := style.Field(3)
		if !ok {
			out[int32(id.Int)] = layers
			continue
		}
		ref, ok := first.Field(1)
		if !ok {
			out[int32(id.Int)] = layers
			continue
		}
		if _, ok = ref.Field(0); !ok {
			out[int32(id.Int)] = layers
			continue
		}
		for n := uint16(3); n <= 6; n++ {
			l, ok := style.Field(n)
			if !ok {
				continue
			}
			h, ok := l.Field(1)
			if !ok {
				continue
			}
			h, ok = h.Field(0)
			if !ok {
				continue
			}
			layer := StyleLayer{Hash: int32(h.Int)}
			if tint, ok := l.Field(2); ok && len(tint.Fields) > 0 {
				v := readVec(l, 2)
				layer.Tint = &v
			}
			if scalar, ok := l.Field(3); ok {
				layer.Scalar = scalar.Float
			}
			if spread, ok := l.Field(8); ok { // LOCAL-CHANGE (infinite-theater-3d, onyx)
				layer.Spread = spread.Float
				if layer.Spread == 0 {
					layer.Spread = float64(spread.Int)
				}
			}
			layers = append(layers, layer)
		}
		out[int32(id.Int)] = layers
	}
	return out
}

// StyleGrime (LOCAL-CHANGE (infinite-theater-3d)) is a style's grime: the swatch it lays over the
// style's layers (Hash, 0 when absent) and how much (Amount), style fields 8 and 10 as Ekur's
// add-on reads them (forge_level_reader.py, ForgeMat.grime and grime_amount).
type StyleGrime struct {
	Hash   int32
	Amount float64
}

func readStyleGrimes(root Value) map[int32]StyleGrime {
	out := map[int32]StyleGrime{}
	styles, _ := root.Field(8)
	for _, style := range styles.Items {
		ident, ok := style.Field(1)
		if !ok {
			continue
		}
		id, ok := ident.Field(0)
		if !ok {
			continue
		}
		var g StyleGrime
		if f, ok := style.Field(8); ok {
			if h, ok := f.Field(0); ok {
				g.Hash = int32(h.Int)
			}
		}
		if f, ok := style.Field(10); ok {
			g.Amount = f.Float
		}
		out[int32(id.Int)] = g
	}
	return out
}
