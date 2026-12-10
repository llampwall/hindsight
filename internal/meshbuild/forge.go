// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package meshbuild

// forge.go resolves the world mesh of a map built in Forge from the match's own map variant.
//
// THE RULE. A Forge map is a variant (`.mvar`) placed on one of the eight installed Forge canvases;
// the variant's level_id names the canvas (canvasByLevelID). Its world is two layers that never
// draw the same thing:
//   - the world mesh: the CANVAS's own geometry (its structure instances, terrain and scenario
//     placements, its sun), the same build as a native map's (mapmesh.Build), on the canvas module;
//   - the variant layer: every object the variant places (BuildVariant), which on a Forge map is
//     the whole built map.
// Both come from the match's own variant, so a playlist copy of a map (its "- Ranked" republish,
// under a new asset id) needs no table entry. The canvas carries distant scenery far beyond any
// map built on it, so the mesh is kept to a frame around where the map is played: the variant's
// objective anchors, widened by himap.MargeCadreAncres (the margin himap keeps around anchors
// used as a frame), the same anchors choosing the played bsp. Two maps on one canvas frame it
// differently, so the mesh is keyed by the map's asset id, never by the canvas module (which stays
// the module key of the builds that only need an installed module: weapons, first person, pieces).

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/llampwall/infinite-theater-3d/internal/mapmesh"
	"github.com/llampwall/infinite-theater-3d/internal/mapref"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/texcompress"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// IsForgeCanvas reports whether `module` is one of the installed Forge canvases.
func IsForgeCanvas(module string) bool {
	for _, c := range canvasByLevelID {
		if c == module {
			return true
		}
	}
	return false
}

// ForgeMapOptions names a Forge map world-mesh build's inputs.
type ForgeMapOptions struct {
	// Key is the mesh's key, published in the GLB: the map's asset id.
	Key string
	// Names are the map's displayed names, published in the GLB.
	Names []string
	// Mvar is the path to the match's map variant file.
	Mvar string
	// GameRoot is the game's deploy root; empty resolves it as BuildMap does.
	GameRoot string
	// Quality is the texture quality to read at (meshjobs.Quality); standard is the default
	// (today's output).
	Quality meshjobs.Quality
	// Textures is the GLB's image format; empty is texcompress.DefaultFormat.
	Textures texcompress.Format
}

// BuildForgeMap builds a Forge map's world mesh (see the file comment) and writes it to `out`.
func BuildForgeMap(ctx context.Context, opts ForgeMapOptions, out string, announce func(mapmesh.Step)) (mapmesh.Summary, error) {
	gameRoot := opts.GameRoot
	if gameRoot == "" {
		root, err := himap.DeployRoot()
		if err != nil {
			return mapmesh.Summary{}, fmt.Errorf("game install: %w", err)
		}
		gameRoot = root
	}
	blob, err := os.ReadFile(opts.Mvar) //nolint:gosec // store path, set by the caller
	if err != nil {
		return mapmesh.Summary{}, fmt.Errorf("variant file: %w", err)
	}
	v, err := mapvar.Parse(blob)
	if err != nil {
		return mapmesh.Summary{}, fmt.Errorf("variant %s: %w", opts.Key, err)
	}
	target, err := ResolveForgeTarget(opts.Key, opts.Names, v, filepath.Join(gameRoot, "pc", "levels", "multi"))
	if err != nil {
		return mapmesh.Summary{}, err
	}
	catalog, err := mapref.DefaultForgeMaterials()
	if err != nil {
		return mapmesh.Summary{}, err
	}
	var palette [][3]float64
	if forgeNeedsLightingPalette(v.Lighting) || forgeHasLights(v) || forgeFXPicksLightingPalette(v) {
		var paletteErr error
		palette, paletteErr = cachedForgeLightingPalette(gameRoot)
		if paletteErr != nil {
			logForgePaletteOnce(paletteErr)
		}
	}
	if target.SunIntensity, target.SunColor, err = forgeSun(v.Lighting, catalog, palette); err != nil {
		return mapmesh.Summary{}, err
	}
	target.SunAzimuth, target.SunLatitude = forgeSunDirection(v.Lighting)
	target.AtmosphereForge = forgeAtmosphere(v.Lighting, catalog, palette)
	target.TextureCaps = capsOfQuality(opts.Quality)
	target.Textures = texturesOf(opts.Textures)
	target.Probes = forgeProbes(ctx, opts.Key, opts.Mvar)
	target.ForgeReflections = himap.VolumesReflexionForge(v.Objects)
	if target.ForgeLights, err = forgeLights(v, catalog, palette); err != nil {
		return mapmesh.Summary{}, err
	}
	forgeGobos(ctx, opts.Key, target.ForgeLights, gameRoot)
	summary, err := mapmesh.Build(ctx, gameRoot, target, out, generatorTagForge, announce)
	if err != nil {
		return summary, err
	}
	if err := writeForgeObjectEffects(ctx, gameRoot, target.MapModule, v.Objects, out, catalog, palette); err != nil {
		slog.WarnContext(ctx, "Forge object effects unavailable", "err", err)
	}
	return summary, nil
}

// writeForgeObjectEffects writes the effects the variant's placed objects carry as their own
// attachments (weapons.WriteForgeObjectEffects) beside the GLB, in its `.fx` sidecar directory, as
// forge_object_effects.json. They are always drawn: the Map effects switch gates only the
// canvas's placed level effects (level_effects.json), never these. Each placement's FX color
// overrides are resolved here (forgeFXColors), where the palettes are.
func writeForgeObjectEffects(ctx context.Context, gameRoot, module string, objs []mapvar.Object, glb string, catalog []byte, palette [][3]float64) error {
	dir := strings.TrimSuffix(glb, filepath.Ext(glb)) + ".fx"
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	effects, err := weapons.WriteForgeObjectEffects(ctx, gameRoot, module, dir, objs)
	if err != nil {
		return err
	}
	for i := range effects.Placements {
		p := &effects.Placements[i]
		if p.ColorOverrides, err = forgeFXColors(p.FX, catalog, palette); err != nil {
			return err
		}
		if p.Object >= 0 && p.Object < len(objs) {
			p.AbsentIn = mapmesh.ModesWithout(objs[p.Object])
		}
	}
	b, err := json.Marshal(effects)
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "forge_object_effects.json"), b, 0o644)
}

// forgeSun returns the sun strength a Forge map's own lighting options set over its canvas's: the
// Sunlight intensity, and the Sunlight color resolved in the palette its selector names
// (mapvar.Lighting: 1 the object palette, `catalog` forge_materials.json "colors"; 2 the forg
// lighting palette, `palette`), as the palette stores it. nil for what the variant does not set
// or cannot resolve, so the canvas's sun stays.
//
// The color is not rescaled to a peak of 1 (until 2026-12-02 it was, as "the scenario suns'
// convention"): the game's sun is color x intensity x 2^ev with the color as stored
// (sun-intensity-fill.md), and the dwsg suns do not share a peak of 1 (fo11_blank's canvas
// (0.815, 0.597, 0.418), Catalyst (0.880, 0.216, 0.032), Streets peak 0.988). Rescaling made
// Origin's and Fortress's object color 104 (0.652, 0.465, 0.267) a 1.53x brighter sun, and would
// make a near-black pick (object color 9, 0.0066 grey) a full white one. A black pick is a black
// sun (the declared intensity still stands).
func forgeSun(l *mapvar.Lighting, catalog []byte, palette [][3]float64) (*float64, *[3]float64, error) {
	if l == nil {
		return nil, nil, nil
	}
	color, err := forgePaletteColor(l.SunColorIndex, l.SunColorSwitch, catalog, palette)
	if err != nil {
		return nil, nil, err
	}
	return l.SunIntensity, color, nil
}

// forgeLights converts the variant's light objects to placed lights (himap.LumieresForge),
// resolving each bag's color index in the palette its field 28 names, the sun color's scheme:
// 1 the object palette (`catalog` forge_materials.json "colors"), 2 Forge's lighting palette
// (`palette`, forg 00000051). CONFIRMED (infinite-library docs/research/vacancy-light-flags.md):
// Solitude's rays-1 is 2 and stores 73, the blue its panel shows; Vacancy's lights we drew
// magenta through the lighting palette are 1, warm through the object one, as the live footage
// shows them. A light without a resolvable color publishes no color; a missing lighting palette
// is never a build error (a light is still its position, energy, cone and range).
func forgeLights(v *mapvar.Variant, catalog []byte, palette [][3]float64) ([]himap.Lumiere, error) {
	var doc struct {
		Colors [][3]float64 `json:"colors"`
	}
	if err := json.Unmarshal(catalog, &doc); err != nil {
		return nil, fmt.Errorf("forge colors: %w", err)
	}
	return himap.LumieresForge(v.Objects, doc.Colors, palette), nil
}

// forgeFXColors resolves an FX object's two color overrides (mapvar.FXProperties, bag 25: .3/.4 and
// .5/.6) to RGB in the palette each one's type names, the light bag's selector scheme
// (forgePaletteColor: 1 the object palette, 2 the lighting palette; CONFIRMED, infinite-library
// forge-objects.md N-forgefx). An override with an index applies; .0 m_numOfColorOverrides is the
// panel's count, not a gate, and the RGB fields .1/.2 are never read by the game (both CONFIRMED
// there). nil when none applies.
func forgeFXColors(fx *mapvar.FXProperties, catalog []byte, palette [][3]float64) ([]*[3]float64, error) {
	if fx == nil {
		return nil, nil
	}
	out := make([]*[3]float64, 2)
	applied := false
	for k, o := range fx.ColorOverrides {
		if !o.Set {
			continue
		}
		c, err := forgePaletteColor(o.Index, o.PaletteType, catalog, palette)
		if err != nil {
			return nil, err
		}
		out[k] = c
		applied = applied || c != nil
	}
	if !applied {
		return nil, nil
	}
	return out, nil
}

// forgeFXPicksLightingPalette reports whether any FX object picks a color override in the lighting
// palette (palette type 2), which forgeFXColors then needs.
func forgeFXPicksLightingPalette(v *mapvar.Variant) bool {
	for _, o := range v.Objects {
		if o.FX == nil {
			continue
		}
		for _, c := range o.FX.ColorOverrides {
			if c.Set && c.PaletteType == mapvar.SunColorLightingPalette {
				return true
			}
		}
	}
	return false
}

// forgeHasLights reports whether the variant places any light object (one with a light bag).
func forgeHasLights(v *mapvar.Variant) bool {
	for _, o := range v.Objects {
		if o.HasLightBag() {
			return true
		}
	}
	return false
}

func forgePaletteColor(index, selector int, catalog []byte, palette [][3]float64) (*[3]float64, error) {
	var colors [][3]float64
	switch selector {
	case mapvar.SunColorOverrideOn:
		var doc struct {
			Colors [][3]float64 `json:"colors"`
		}
		if err := json.Unmarshal(catalog, &doc); err != nil {
			return nil, fmt.Errorf("forge colors: %w", err)
		}
		colors = doc.Colors
	case mapvar.SunColorLightingPalette:
		colors = palette
		if index < 0 || index >= len(colors) {
			logForgePaletteOnce(fmt.Errorf("lighting palette index %d unavailable", index))
		}
	}
	if index >= 0 && index < len(colors) {
		return &colors[index], nil
	}
	return nil, nil
}

var forgePaletteLogOnce sync.Once

func logForgePaletteOnce(err error) {
	forgePaletteLogOnce.Do(func() { slog.Warn("Forge lighting palette unavailable, canvas sun kept", "err", err) })
}

// forgeSunDirection returns the azimuth and latitude a Forge map's Sun Direction sets over its
// canvas's sun (mapvar.SunDirection: yaw and pitch); nil, nil when the variant sets none. Under
// himap.DirectionSoleil's convention (elevation 90 - pitch, world yaw = yaw + 90; the exe's own
// formula, Library sun-intensity-fill.md section 6), Origin (yaw 0, pitch 330) on fo08_wetland
// (hour and season 0) puts its sun 60 degrees up toward world -Y: (0, -0.5, 0.866).
func forgeSunDirection(l *mapvar.Lighting) (azimuth, latitude *float64) {
	if l == nil || l.SunDirection == nil {
		return nil, nil
	}
	// An axis whose override bit is clear keeps the canvas's (mapvar.SunDirection.CanvasYaw/Pitch).
	if d := l.SunDirection; !d.CanvasYaw {
		yaw := d.Yaw
		azimuth = &yaw
	}
	if d := l.SunDirection; !d.CanvasPitch {
		pitch := d.Pitch
		latitude = &pitch
	}
	return azimuth, latitude
}

// forgeNeedsLightingPalette reports whether the variant's lighting resolves a color in the forg
// lighting palette: its sun color selector, or one of the tints' palette selections.
func forgeNeedsLightingPalette(l *mapvar.Lighting) bool {
	if l == nil {
		return false
	}
	if l.SunColorSwitch == mapvar.SunColorLightingPalette {
		return true
	}
	// LOCAL-CHANGE (fix/look-audit): every pick forgeAtmosphere resolves, the Bounce Tint included
	// (it was missing: a lighting-palette Bounce Tint on a map whose sun took the object palette
	// stayed unresolved).
	picks := []*mapvar.ColorPick{l.SkyTint, l.SunTint, l.InscatterTint, l.BounceTint, l.SkyLightTint, l.VolumetricColor}
	picks = append(picks, l.SkyDirectionalTint...)
	for _, p := range picks {
		if p != nil && p.Palette == mapvar.SunColorLightingPalette {
			return true
		}
	}
	return false
}

// forgeNoColor is the pick index the game stores for "no color": the Forge Sunlight color's
// default (m_sunColor 0xfe), which the probe baker skips (Library sun-intensity-fill.md round 6,
// CONFIRMED); the game's defaults leave all three tint picks at it (round 8, CONFIRMED).
const forgeNoColor = 0xfe

// forgeAtmosphere preserves Forge lighting values, resolving each tint pick to its palette color
// as the sun color is resolved (forgePaletteColor: type 1 the object palette, `catalog`
// forge_materials.json "colors"; type 2 the lighting palette, `palette`), as stored, no rescale.
// A pick of 0xfe (no color), of another type, or out of range stays unresolved, and the view keeps
// the canvas's tint. INFERRED: that the tints take a palette entry the way the sun color does (the
// tints' own consumer is not traced; Library sun-intensity-fill.md rounds 6-8).
func forgeAtmosphere(l *mapvar.Lighting, catalog []byte, palette [][3]float64) *himap.AtmosphereForge {
	if l == nil {
		return nil
	}
	pick := func(c *mapvar.ColorPick) *himap.ForgeColorPick {
		if c == nil {
			return nil
		}
		return &himap.ForgeColorPick{Index: c.Index, Palette: c.Palette}
	}
	rgb := func(c *mapvar.ColorPick) *[3]float64 {
		if c == nil || c.Index == forgeNoColor {
			return nil
		}
		switch c.Palette {
		case mapvar.SunColorOverrideOn:
			if len(catalog) == 0 {
				return nil
			}
		case mapvar.SunColorLightingPalette:
		default:
			return nil
		}
		got, _ := forgePaletteColor(c.Index, c.Palette, catalog, palette)
		return got
	}
	a := himap.AtmosphereForge{
		BounceIntensity: l.BounceIntensity, SkyLightIntensity: l.SkyLightIntensity,
		WindYaw: l.WindYaw, WindPitch: l.WindPitch, WindSpeed: l.WindSpeed,
		SkyIntensity: l.SkyIntensity, SkySunIntensity: l.SkySunIntensity,
		SkyTintIntensity: l.SkyTintIntensity, SunTintIntensity: l.SunTintIntensity,
		SkyTint: pick(l.SkyTint), SunTint: pick(l.SunTint), InscatterTint: pick(l.InscatterTint),
		SkyTintRgb: rgb(l.SkyTint), SunTintRgb: rgb(l.SunTint), InscatterTintRgb: rgb(l.InscatterTint),
		BounceTint: pick(l.BounceTint), BounceTintRgb: rgb(l.BounceTint),
		VolumetricEnabled: l.VolumetricEnabled, VolumetricDensity: l.VolumetricDensity,
		VolumetricNear: l.VolumetricNear, VolumetricFar: l.VolumetricFar,
		SkyLightTint: pick(l.SkyLightTint), SkyLightTintRgb: rgb(l.SkyLightTint),
		SkyDirectionalRgb: forgeSkyDirectional(l.SkyDirectionalTint, rgb),
		VolumetricColor:   pick(l.VolumetricColor), VolumetricColorRgb: rgb(l.VolumetricColor),
	}
	if f := l.Fog; f != nil {
		a.FogOffset, a.FogNearFalloff, a.FogIntensity, a.FogDepthScale = f.Offset, f.NearFalloff, f.Intensity, f.DepthScale
		a.FogFalloffUp, a.FogFalloffDown, a.SkyFogIntensity, a.FogInscatter = f.FalloffUp, f.FalloffDown, f.SkyIntensity, f.Inscatter
	}
	if a == (himap.AtmosphereForge{}) {
		return nil
	}
	return &a
}

// forgeSkyDirectionalAxis maps the Sky Light's six directional tint picks (list order) to the
// export's five sky colors (himap axes "+Z,+X,-X,+Y,-Y"): the game's 0x142ca9d4c sends list index 0
// to DWS 0x50 (+Z), 2 to 0x4e (+X), 3 to 0x4c (-X), 4 to 0x4d (-Y), 5 to 0x4f (+Y) and index 1 (-Z)
// to none, and the fallback table 0x144e51b20 holds the canvas colors in that same order (filled by
// 0x140ac9f5c from dwsg +0x88, zero, +0x94, +0xA0, +0xB8, +0xAC). CONFIRMED in the exe, 2026-12-04.
// -1: no sky color.
var forgeSkyDirectionalAxis = [6]int{0, -1, 1, 2, 4, 3}

// forgeSkyDirectional resolves the directional tint picks into the export's five sky colors; nil
// when the variant overrides none of them (bit 7 clear) or none resolves.
func forgeSkyDirectional(picks []*mapvar.ColorPick, rgb func(*mapvar.ColorPick) *[3]float64) *[5]*[3]float64 {
	var out [5]*[3]float64
	found := false
	for i, p := range picks {
		if i >= len(forgeSkyDirectionalAxis) || forgeSkyDirectionalAxis[i] < 0 {
			continue
		}
		if c := rgb(p); c != nil {
			out[forgeSkyDirectionalAxis[i]], found = c, true
		}
	}
	if !found {
		return nil
	}
	return &out
}

// ResolveForgeTarget resolves the world-mesh target of the Forge map whose variant is `v`: its
// canvas module, its objective anchors and the frame around them.
func ResolveForgeTarget(key string, names []string, v *mapvar.Variant, levelsDir string) (mapmesh.Target, error) {
	canvas, ok := canvasByLevelID[v.LevelID]
	if !ok {
		return mapmesh.Target{}, notBuildable("variant %s: level_id %d names no Forge canvas", key, v.LevelID)
	}
	module := modulePathIn(levelsDir, canvas)
	if module == "" {
		return mapmesh.Target{}, notBuildable("Forge canvas %s not installed", canvas)
	}
	anchors := variantAnchors(v)
	if len(anchors) == 0 {
		// A variant with no objective (free-for-all Slayer, an aim trainer): its placed objects
		// are the map, so their positions frame the canvas and choose its played bsp.
		anchors = objectPositions(v)
	}
	frame, ok := himap.BoiteDesAncres(anchors, himap.MargeCadreAncres)
	if !ok {
		return mapmesh.Target{}, notBuildable("variant %s places no objective and no object: nothing to frame its canvas", key)
	}
	return mapmesh.Target{Key: key, Module: module, MapModule: module, Names: names, Anchors: anchors, Frame: frame, MayBeEmpty: true}, nil
}

// variantAnchors returns the world positions of the variant's objectives, deduplicated (an object
// that carries several roles yields one objective per role at one position).
func variantAnchors(v *mapvar.Variant) [][3]float64 {
	seen := map[[3]float64]bool{}
	var out [][3]float64
	for _, o := range v.Objectives() {
		a := [3]float64{o.Pos.X, o.Pos.Y, o.Pos.Z}
		if !seen[a] {
			seen[a] = true
			out = append(out, a)
		}
	}
	return out
}

// objectPositions returns the world positions of every object the variant places, deduplicated.
func objectPositions(v *mapvar.Variant) [][3]float64 {
	seen := map[[3]float64]bool{}
	var out [][3]float64
	for _, o := range v.Objects {
		a := [3]float64{o.Pos.X, o.Pos.Y, o.Pos.Z}
		if !seen[a] {
			seen[a] = true
			out = append(out, a)
		}
	}
	return out
}

// generatorTagForge is written into every built Forge world GLB's extras.
const generatorTagForge = "cmd/infinite-theater-3d build-mesh --mvar (halo-infinite-map-images, Forge canvas render mesh triangles)"
