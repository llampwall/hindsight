# Look audit: the game's look parameters against the viewer (2026-12-04)

> Snapshot from 2026-12-04. Kept as a record: it is not current guidance. The described code
> (PROBE_GAIN_FORGE, forgeSun, readSkyLight, and the rest) exists; the history rewrite for the
> public cut makes the cited commit hashes unreachable from current branches.

A static data-against-code audit (branch `fix/look-audit`), no app, no renders. Game side: the
Library's `libtool look <map>` (every DWS look parameter a map's `dwsg` holds; offsets from
`internal/libtool/exe/dws_look_table.go`) and `docs/research/look-by-map.md` (all 31 maps and
canvases), plus `libtool exe dws -forge` (which Forge Light & Atmosphere field overrides which
parameter) and `libtool mvar census` on the stored Forge variants. Viewer side: the exporters under
`third_party/map-images/himap` and `internal/meshbuild/forge.go`, the readers under
`web/src/features/match-replay/scene3d`. Nothing here was seen on screen: every fix below is
unseen.

Status words: MATCH (the viewer reads the game's field from the right place and draws it as the
game does), MISMATCH (value, unit, sign or source differs: how), NOT EXPORTED, EXPORTED NOT DRAWN,
VIEWER HAS NO SOURCE (a constant or a fit where the game has data), OPEN (libtool itself has no
offset, so the audit cannot compare).

## Counts (107 DWS parameters)

| Status | Count | Notes |
|---|---|---|
| MATCH | 76 | 4 of them (Forge overrides) since fix/look-audit, see "Fixed"; the 8 CVW direct fields since feat/cvw-direct (1a9c6a7b, unseen); the fog distance bias since fix/fog-bias; the sky lighting depth scalar (4) answered by the Library (look-fog-sky.md Q5) |
| MISMATCH | 4 | the native-map exposure block; a conflict with an owner-accepted fit, not changed |
| NOT EXPORTED | 18 | the DWS color grade (11), cubemap tint (2, 1 on every Forge canvas), cubemap transition (2), terrain-probe switch, wind (2) |
| OPEN in libtool | 9 | not auditable: chromatic aberration, contact shadows, RT sun cone, clouds, waterfall |

Outside the 107: the viewer's ACES tone curve, its exposure unit (`UNIT_OFFSET`) and the probe
factor `PROBE_GAIN` 2.0 on the baked bounce (bakedLightShader.ts, measured from one shipped Live Fire
frame; no game field or constant found) are VIEWER HAS NO SOURCE, see "Conflicts". Since
fix/forge-probe-gain the 2.0 applies to native maps only; a Forge map's own probe bake is drawn at
1.0, the data's value (`PROBE_GAIN_FORGE`).

## Fixed on this branch

| Parameter | Game (data) | Viewer before | Commit | How the picture moves |
|---|---|---|---|---|
| `Indirect Lighting\Sky Tint` (0x56), Forge override (field 6/20, bit 6) | Origin and Vacancy: object color 104 (0.652, 0.465, 0.267); Fortress: object 111 | canvas Sky Tint, grey 0.847 on fo08/fo09 | 7c2b906d | Origin, Vacancy, Fortress: the sky fill in shade goes warmer and darker (blue x0.32, red x0.77 on Origin) |
| `Indirect Lighting\Sky Color +Z,+X,-X,+Y,-Y` (0x4c..0x50), Forge override (field 7/21, bit 7) | Fortress: +Y object 79; Solitude, Origin, Vacancy: bit set, all six "no color" (canvas kept) | canvas colors always | 7c2b906d | Fortress only: surfaces facing +Y take object color 79 in the sky term |
| `Fog\Volumetric Fog\VolFog Color 1/2` (0x3f, 0x40), Forge override (field 15/22, bit 22) | Fortress: object 111 | canvas fog colors | 7c2b906d | Fortress only: the haze takes object color 111 |
| `Sky Rendering\Rayleigh Scale`, `Mie Scale`, both tint strengths (0x5e, 0x5b, 0x5d, 0x5a), Forge value 0 | a stored 0 with its override bit set is applied as 0.0 (Library forge-sky-atmosphere.md, SOLVED 2026-12-04) | a published 0 was skipped and the canvas value drawn | 083b95cf | Forge maps whose panel sets a sky strength to 0 with its bit set (Outlook's Sky Intensity 0 over fo13_frost's 100, ledger; its bit INFERRED set): that sky layer goes dark |

Not a picture change but part of the first commit: `forgeNeedsLightingPalette` (meshbuild) did not
count the Bounce Tint, so a lighting-palette Bounce Tint on a variant whose sun used the object
palette and that placed no light stayed unresolved. No stored variant hits it today (Origin,
Vacancy and Lattice pick the object palette).

Cache: Forge world meshes rebuild once (`forgeMeshRevision` "fsky1", replacing "fbits1"). Native
maps do not rebuild: no native export changed.

## Parameter table

"Export" is the GLB scene extra; "Drawn" names the reader. All 107 ids; rows group parameters
that share every column.

| id | Parameter (libtool path) | Game (units) | Export | Drawn | Status |
|---|---|---|---|---|---|
| 01 | Camera FX\Bloom\Highlight Offset | 1 on all 31 (multiplier, INFERRED) | no | no | MATCH by value (identity) |
| 02, 03 | Chromatic Aberration Enabled, Weight | OPEN | no | no | OPEN |
| 04..0e | Color Grading Contrast, Contrast Midpoint, Exposure (stops), Gain (rgb), Gain Luma, Gamma (rgb), Gamma Luma, Lift (rgb), Lift Luma, Saturation, Weight | varies per map (Recharge weight 0.6, contrast 1.7, midpoint 0.7; Breaker, Catalyst, Cliffhanger weight 0; Forge canvases identity) | no | no: the viewer applies only the cfxs LUT1 (`levelGrade3d.ts`, `postFx3d`) | NOT EXPORTED (the CPU fill of `cbPostprocessDWSColorGradingParameters` from these ids is not traced: question 2) |
| 0f..11 | Contact Shadows Global Opacity, Fade Multiplier, First Person | OPEN | no | no | OPEN |
| 12 | Exposure Lock | 0 on all 31 | `levelupSky.cameraFx.lock` | `autoExposure3d.ts` `applyDwsgCameraFx` | MATCH |
| 13, 15, 16 | Exposure, Maximum, Minimum (stops) | per map (Recharge 1.75 [0, 3]) | `levelupSky.cameraFx` | Forge maps: `applyDwsgCameraFx`; native maps: the LigS cfxs instead (`readLevelExposure`) | MISMATCH on native maps (conflict with a fit, see "Conflicts"); MATCH on Forge |
| 14 | Exposure Offset (stops) | 0 on all 31 | `cameraFx.offset` | as above | MISMATCH on Bazaar only (viewer cfxs offset +1, dwsg 0); conflict, as above |
| 17, 18 | Cubemap Tint, Intensity | dwsg root +0x1e8 rgb, +0x1f4 f32 (offsets INFERRED, Library forge-reflections.md): (1, 1, 1) x 1 on all eight Forge canvases, Live Fire 0.7, Aquarius 0.8 | no | no (taken as 1) | NOT EXPORTED; MATCH by value on Forge maps, the only place the viewer draws the global cube (fix/forge-probe-gain) |
| 19, 1a | Cubemap Transition Far / Near | 180 / 150 on all 31 (INFERRED) | no | no (ledger: "camera transition not applied") | NOT EXPORTED |
| 1b, 22..28, 2b, 2c | CVW Bounce Scalar, Enabled, Enabled FP, Indirect Bounce Shaping, Indirect Far/Near Amount, Far/Near Distance, Team Override, Sky Scalar | per map (Live Fire 1.5, 1, 1, 0.98, 15, 30, 3, 5, flags 0, 1.5) | `levelupSky.cvw` (`cvw_dwsg.go`, offsets equal libtool's) | `bakedLightShader.ts` `bakedCvw`, `playerCvwFlags` | MATCH (team override: viewer reads the u16 at +0x1808 = 0; libtool's 0xbcbc0000 is that word plus the block's 0xbcbc padding) |
| 1c..21, 29, 2a | CVW Direct Far/Near Amount, Far/Near Distance, Direct Light Intensity, Intensity First Person, Light Color, Light Direction | per map (Recharge 1.5, 0.2, 30, 5, 1, 0.03, (0.775, 0.829, 0.941), (0, 0, 1); Forge canvases intensity 6, color 0) | `levelupSky.cvw` | bakedLight.ts `readCvwDirect`, the CVW direct branch in bakedLightShader.ts (feat/cvw-direct, from the deferred local-light compute 9f9792d4) | MATCH (unseen; offsets equal libtool's) |
| 2d..35 | Atmospheric Scattering Fog: Falloff End Down/Up, Bruneton Fog Intensity, Fake Inscattering Color, Fog Depth Scale, Extinction Fade Distance, Extinction Offset, Inscattering Strength, Rayleigh Strength | per map | `levelupSky.scatteringFog` (`atmosphere_dwsg.go`, offsets equal libtool's); Forge `atmosphericFog` | `atmosphere3d.ts` `atmosphereOf`, ATMO_UNIFORMS | MATCH |
| 36 | Fog Distance Bias (world units) | per map: Recharge -10, Live Fire -15, Aquarius -12, Streets -20, Bazaar -37, Breaker -45, Highpower -60, Scarr +200, every Forge canvas -60 except fo03_space -30. A hard fog start, not a path offset: when negative, no screen-space fog nearer than \|bias\| (cbAtmosphereFogShaderConstants.nearPlaneDepth); zero or positive, no cut (Library look-fog-sky.md Q4) | `levelupDepthFog.distanceBias` = dwsg +0x77C, ungated (fix/fog-bias, BuildFormat 128; the fogg's +0x10 kept as `foggDistanceBias`) | `depthFog3d.ts` DEPTH_FOG_BEGIN: no depth fog at view distance below \|bias\| when bias < 0, path not lengthened | MATCH (unseen; the cut at view distance \|bias\| stands in for the game's plane, INFERRED that its quad sits at nearPlaneDepth) |
| 37..39 | Sky Fog Color, Color Intensity, Thickness | per map | `levelupDepthFog.sky` (dwsg replaces the fogg by its mask, `brouillard_profondeur.go`, offsets equal) | `depthFog3d.ts` | MATCH |
| 3a..3c | Ground Fog Color, Color Intensity, Thickness | per map (thickness 0 on all 31) | `levelupDepthFog.ground` | `depthFog3d.ts` | MATCH |
| 3d..42 | VolFog Flags, Density, Color 1, Color 2, Near Range, Far Range | per map | `levelupFog` (`brouillard.go`, offsets equal); Forge overrides through `AppliqueForge` | `lighting.ts` `levelFogOf`, `volumetric3d.ts` | MATCH (Forge color since 7c2b906d) |
| 43 | Only Evaluate Terrain Following Probe Volumes | 0 on all 31 | no | no | NOT EXPORTED (0 everywhere: no effect) |
| 44..47 | Indirect Lighting Master Scalar Far, Far Distance, Near, Near Distance | Near 1, Far 0 on all; distances per map (Recharge 50 / 100) | `levelupSky.depthRamps.master` | `bakedLightShader.ts` `bakedRamp(uRampMaster)` | MATCH (the probe bounce fades to 0 past the far distance, as the data says) |
| 48..4b | Probe Lighting Depth Scalar Far, Far Distance, Near, Near Distance | 1 except Chasm, Illusion, Prism | `depthRamps.probe` | `bakedRamp(uRampProbe)` | MATCH |
| 4c..50 | Sky Color -X, -Y, +X, +Y, +Z (rgb) | per map | `levelupSky.skyColors` (+Z,+X,-X,+Y,-Y); Forge `skyLight.directionalRgb` | `bakedSkyAmbient`, `skyDome3d.ts` (+Z) | MATCH (Forge override since 7c2b906d) |
| 51 | Sky Intensity | per map (Recharge 2.2) | `levelupSky.skyIntensity`; Forge `skyLight.intensity` | `readSkyLight` (pvSkyTint) | MATCH |
| 52..55 | Sky Lighting Depth Scalar Far, Far Distance, Near, Near Distance | dwsg +0xC8 near, +0xCC near distance, +0xD0 far, +0xD4 far distance (Library look-fog-sky.md Q5, CONFIRMED) | `levelupSky.depthRamps.sky` (`ciel_dwsg.go` reads exactly those) | `bakedRamp(uRampSky)` | MATCH (question 5 answered) |
| 56 | Sky Tint (rgb) | per map | `levelupSky.skyTint`; Forge `skyLight.tintRgb` | `readSkyLight` | MATCH (Forge override since 7c2b906d) |
| 57, 58 | Static Tint, Static Tint Intensity | per map | `levelupSky.staticTint`, `staticIntensity`; Forge `lightBounce` | `readSkyLight` (uStaticTint) | MATCH |
| 59..5e | Mie Multiplied Tint, Strength, Mie Scale, Rayleigh Multiplied Tint, Strength, Rayleigh Scale | per map | `levelupSky.atmosphere`; Forge `skyRendering` | `atmosphere3d.ts`, `skyDome3d.ts` | MATCH (Forge 0 since 083b95cf) |
| 5f | Ray Tracing Shadow Sun Cone Angle | OPEN | no | no | OPEN |
| 60, 61, 63..66 | Suns[0] Azimuth, Intensity, Latitude, Primary Sun Color, Season, Time Of Day | per map | `levelupSun` (`soleil.go`, record offsets equal libtool's) | `probes3d.ts`, `ciel3d.ts` `sunIntensityOf`, `sunColorOf`, `lighting.ts` | MATCH |
| 62 | Suns[0] Intensity EV Scalar | 0 on all 31 | no | no (the viewer takes 2^0) | MATCH by value |
| 67..69 | Clouds Coverage Texture, Waterfall Tint, Intensity | OPEN | no | no | OPEN |
| 6a, 6b | Wind Direction, Wind Speed | per map (Streets (0.19, 0.9, 0) 0.25, Behemoth 6) | native: no; Forge: `levelupForgeLighting.wind` | no | NOT EXPORTED (native) / EXPORTED NOT DRAWN (Forge); not lighting (foliage, cloth, particles) |

## Per map: the parameters whose viewer value differs from the game's

Only the parameters that vary per map and are not MATCH. The DWS grade and the native exposure
block are the only per-map differences left (the fog distance bias is drawn since fix/fog-bias); wind is not drawn on any map, and
the probe factor is 2.0 on every native map and 1.0 on every Forge map's own bake.

Owner's maps first (map: libtool directory).

| Map | DWS grade (not drawn): weight, contrast / midpoint, saturation, gain, gamma | Exposure: game dwsg E [min, max] vs viewer cfxs E [min, max] | Fog distance bias: dwsg (drawn since fix/fog-bias) | LUT1 |
|---|---|---|---|---|
| Aquarius (`ctf_aquarius`) | 1, 1 / 1, 1.08, (1, 1, 1), (1.02, 1, 1.04) | 1.175 [0.05, 1.8] vs 0 [-2, 2] fixed | -12 | yes |
| Recharge (`sgh_blueprint`) | 0.6, 1.7 / 0.7, 0.9, (1, 1.06, 1.1), (1.05, 1.14, 1.08) | 1.75 [0, 3] vs 1 [-5, 5] fixed | -10 (fogg 0) | yes |
| Streets (`sgh_streets`) | 1, 1.04 / 0.5, 0.95, (-0.02, 0, 0), (0, 0.04, 0.04) (question 3) | 1.3 [0.3, 1.8] vs 3 [-1, 3] metered | -20 | yes |
| Live Fire (`sgh_interlock`) | 1, 1.24 / 0.91, 0.96, (1, 1.03, 1.11), (0.96, 1.02, 1) | 0.75 [-1, 2] vs 0 [0, 2] metered | -15 | yes |
| Bazaar (`ctf_bazaar`) | 0.75, 1.7 / 0.5, 1.15, (1, 1, 1.28) luma 1.03, (1.15, 1.08, 1.07) | 1.25 [-0.5, 2.5] vs 0 + offset 1 [-1, 4] | -37 | yes |
| Behemoth (`va_behemoth`) | 1, 1.2 / 1, 1, (1.27, 1.07, 0.92) luma 1.25, (0.97, 1, 0.95); exposure 0.2 | -0.25 [-1.5, 0.5] vs 0 [-2, 2] metered | -10 | yes |
| Forbidden (`ctf_forbidden`) | 1, 1 / 1, 1, (1, 1, 1), (1.1, 1.05, 1) | 0.125 [-1.25, 1] vs default 0 [0, 4] | -60 | yes |
| Solitude, Empyrean (`fo11_blank`) | identity | Forge: dwsg 0.25 [-1, 1] drawn (MATCH) | -60 | default bba3c6c3 |
| Origin (`fo08_wetland`) | identity | Forge, MATCH | -60 | default bba3c6c3 |
| Lattice (`fo13_frost`) | identity | Forge, MATCH | -60 | default bba3c6c3 |
| Fortress, Vacancy, The Pit (`fo09_academy`) | identity | Forge, MATCH (no cfxs at all) | -60 | **none** (question 6) |

The other maps (look-by-map.md has every value):

| Map | DWS grade weight (contrast) | dwsg E [min, max] | Fog bias (drawn since fix/fog-bias) | LUT1 |
|---|---|---|---|---|
| Live Fire's twin `academy_tutorial` | 1 (1.24) | 0.75 [-1, 2] | -15 | yes |
| Deadlock (`btb_drydock`) | 1 (1.3) | 1 [0, 1.5] | -35 | yes |
| Scarr (`btb_engine`) | 1 (1.3) | 1 [0, 1.5] | 200 | yes |
| Oasis (`btb_exiled`) | 1 (1.2) | -0.25 [-1.25, 0.25] | -100 | yes |
| Fragmentation (`btb_fragmentation`) | 1 (1.2) | 1 [-0.125, 1.625] | -10 | yes |
| Highpower (`btb_highpower`) | 1 (1.1) | 0.125 [-0.75, 0.5] | -60 | yes |
| Catalyst (`catalyst`) | 0 (grade off) | -0.55 [-2.05, 0.45] | -26 | yes |
| Breaker (`ctf_breaker`) | 0 (grade off) | -0.55 [-2.05, 0.45] | -45 | yes |
| Chasm (`chasm`) | 1 (1.2) | 1 [-0.25, 1.75] | -17 | yes |
| Illusion (`ctf_illusion`) | 1 (1.1) | 0.5 [-0.5, 1] | -17 | yes |
| Prism (`sgh_crystalcaves`) | 1 (1.4) | 1 [-0.25, 1.75] | -17 | yes |
| Forest (`forest`) | 1 (1.105) | -0.55 [-2.45, 0.85] | -13 | **none** |
| Cliffhanger (`ridgeline`) | 0 (grade off) | -0.1 [-1.85, 1.15] | -21 | **none** |
| Launch Site (`va_launchsite`) | 1 (1.25) | 2.5 [1.5, 3] | -15 | yes |
| House of Reckoning (`pve_house`) | 1 (1.15) | 0.25 [-1, 1] | -60 | not checked |
| Forge canvases `fo03_space`, `fo05_desert`, `fo06_deepsea`, `fo10_deadland` | identity | 0.25 [-1, 1] (fo05 -1.5 [-2.5, -1]) | -30, -60, -60, -60 | fo05 names an empty LUT2 |

Maps without a LUT1 (the viewer draws them on its ACES curve with no grade): Forest, Cliffhanger
(`forest`, `ridgeline`: their cfxs name no LUT, Library recharge-tint.md) and every map on
`fo09_academy` (Fortress, Vacancy, The Pit, High Ground, Insolence, Absolution, Obituary: the
canvas names no cfxs at all, forge-exposure.md section 1).

## The Solitude shade question (blue/red 1.2 in the viewer, 0.8 to 1.0 in the game)

Checked against the data, nothing in the viewer's sky or bounce term differs from what the game
holds for Solitude:

- Sky term: canvas `fo11_blank` Sky Tint (0.847, 0.847, 0.847) x Forge Sky Light 5 (bit 5 set,
  CONFIRMED in the stored variant); the five canvas sky colors +Z (0.191, 0.266, 0.429), +X
  (0.156, 0.223, 0.366), -X (0.847, 0.745, 0.723), +Y (0.037, 0.053, 0.087), -Y (0.003, 0.007,
  0.010). Solitude sets bits 6 and 7 but stores "no color" for the tint and all six directional
  picks, so the game keeps exactly these (fallback table 0x144e51b20 = the canvas colors,
  CONFIRMED). The fix on this branch does not change Solitude.
- Bounce term: canvas Static Tint (1, 0.947, 0.807) x Forge Light Bounce 1.
- So the sky term alone has blue/red 2.2 on a floor (+Z) and about 1.13 averaged over the four
  wall directions; the warm bounce pulls it down. A shade blue/red of 1.2 is what these inputs give
  if the sky term weighs about as much as the bounce. The game's 0.8 to 1.0 needs less sky or more
  bounce than the data the viewer draws. Question 7 is answered: the Forge bake holds no sky light,
  so the sky term is not counted twice (look-fog-sky.md); the gap stays open.
- The first-person rig samples the same probes and sky term with the CVW indirect multipliers
  (sky and bounce scalars 1.5 on `fo11_blank`, MATCH) and, since feat/cvw-direct, the CVW direct
  light (Direct Light Intensity 6 on every Forge canvas, first person 0.03, color (0, 0, 0) on
  `fo11_blank`: the direct light adds nothing there).
- Since feat/cvw-direct's sibling 9b35cdce the viewer multiplies the probe bounce (not the sky term)
  by `PROBE_GAIN` 2.0, measured from one Live Fire frame, no game source found. Since
  fix/forge-probe-gain a Forge map's own bake takes 1.0 (Library indirect-scale.md "Forge maps"
  section 5: the Forge bake already writes the run-time unit). Solitude's bounce itself is blue
  (region 1 mean blue/red 1.45 before the static tint, about 1.17 after it), so k never changed the
  indirect term's hue much: it doubled its weight against the warm direct light (lamps, emissives).
- Reflections: until fix/forge-probe-gain every Solitude surface reflected the viewer's own capture
  of the lit room (its blue bounce and blue sun), unmasked, through three's Fresnel. The game has no
  Cubemap Volume on fo11_blank. CORRECTED 2026-12-05: Solitude DOES place Reflection Volumes, 8 of
  them (Jordan read their positions, sizes and settings off the Forge panel; `mapvar/cubemap.go`
  reads them, type 43333489, CONFIRMED against his panel; the viewer captures one cube per volume,
  `levelupForgeReflections`, 931e0985, SEEN). The earlier line here saying Solitude places none was
  wrong. Outside the volumes the game reflects the canvas global cube `34256e0d` x skyvis^2 (about
  1% indoors at the region's mean sky visibility 0.098; Library forge-reflections.md); the viewer
  draws that alone only on a Forge map with no Reflection Volume (`Lighting.globalCubeOnly`,
  `uGlobalCubeMask`).
- Forge probes exist for Solitude, Origin and Lattice (each stored match carries its
  `lightprobes.blob` now; Lattice's was missing on 2026-12-02).

## Conflicts between owner-accepted fits and the data (not changed)

1. **Native-map exposure source.** The game copies the dwsg Dynamic Camera FX block into the
   per-view override cfxs unconditionally (0x14092d044); whether that override is the one in use on
   a native map is not traced (+0x4b0e writer BLOCKED at 0x140ada89c). The viewer uses the dwsg
   block on Forge maps only and keeps the LigS cfxs on native maps because "they already match"
   (`autoExposure3d.ts` readLevelAdaptation, rounds 16 to 18 against the tours, together with the
   footage-fitted `UNIT_OFFSET` = -1.282 + ln 2, owner-accepted 2026-11-25). Both numbers, per map,
   are in the table above (Recharge: dwsg 1.75 [0, 3], cfxs 1 [-5, 5]; Streets: 1.3 [0.3, 1.8] vs
   3 [-1, 3]). Switching native maps to the dwsg block would move every native map's exposure and
   invalidates the fit; it needs question 1 answered first.
2. **Probe factor.** `PROBE_GAIN` 2.0 (bakedLightShader.ts) multiplies every map's probe bounce;
   the data has no such factor (Library SOLVED.md "where k = 2-3 comes from", OPEN; the CPU fill
   copies the probe at 1). It is a measurement from one shipped Live Fire frame (indirect-scale.md
   Round 4), merged in Batch A; whether the owner accepted it is not recorded. Data: 1, viewer: 2
   on native maps; on Forge maps' own bakes the viewer draws the data's 1 (fix/forge-probe-gain).
3. **ACES under the grade.** The viewer tone-maps with ACES (owner's choice 2026-11-25, memory
   "tone-reference-aces-relative") where the game runs its pre-grade knee and PQ; on the three
   LUT-less map groups above the viewer shows ACES alone.

## Questions for the decoder

1. **Native exposure override.** On a native multiplayer map, is the per-view override cfxs (filled
   by 0x14092d044 from dwsg +0x204) the exposure block in use, i.e. is slot +0x4b0e set? Its writer
   is at 0x140ada89c. Recharge `dwsg c4e7ef16` (E 1.75 [0, 3]) against LigS cfxs `1a6b8b19` (E 1
   [-5, 5]).
2. **DWS color grade fill.** Which function fills `cbPostprocessDWSColorGradingParameters` (`libtool
   exe binds cbPostprocessDWSColorGradingParameters`), and how do DWS ids 0x04..0x0e reach its eight
   fields: is `dwsTwoToExposure` = 2^Exposure (0x06), `dwsGain` = Gain x Gain Luma, `dwsOneOverGamma`
   = 1 / (Gamma x Gamma Luma), `dwsLift` = Lift + Lift Luma? (tonemap-grade.md section 2 has the
   shader side.)
3. **Streets' grade values.** `sgh_streets`' dwsg reads Gain (-0.02, 0, 0) at root +0x3a0 and Gamma
   (0, 0.04, 0.04) at +0x390, where every other map stores values near 1. Are they deltas from 1,
   a different block layout on that tag, or a misread root?
4. **ANSWERED (look-fog-sky.md Q4, ported on fix/fog-bias).** Fog distance bias: dwsg Dynamic Fog +0x77C (Recharge -10) or the
   fogg root +0x10 (Recharge 0)? Is there a Dynamic Fog flag bit (u16 at dwsg +0x778) that gates
   the dwsg's value, as bits 3 and 4 gate the ground and sky layers?
5. **ANSWERED (look-fog-sky.md Q5: +0xC8 near, +0xCC near distance, +0xD0 far, +0xD4 far distance; the viewer already reads them).** Sky Lighting Depth Scalar: confirm DWS 0x52..0x55 at dwsg root +0xC8 (near value), +0xCC
   (near distance), +0xD0 (far value), +0xD4 (far distance): the viewer reads them there
   (`ciel_dwsg.go` `rampesDwsg`, from the cbDeferredIndirectIrradianceConstants fill), libtool
   marks them unknown.
6. **No cfxs, no LUT.** A level whose structure names no cfxs (`fo09_academy`) or whose cfxs names
   no LUT1 (`forest` `342d2e08`, `ridgeline`): does the engine fall back to the globals default
   cfxs `0000005d` (exposure block and LUT1 `bba3c6c3`), or run with LUT count 0?
7. **ANSWERED (look-fog-sky.md: the Forge bake contains no sky light; no double count).** Forge probe bake and the sky: does the Forge probe bake (`lightprobes.blob`, bake loop near
   0x142cfde3f) render the sky into its cube faces, so that its irradiance already holds the sky
   light? If so the runtime sky term (pvSkyTint x skyAmbient x skyVis) counts it twice on Forge
   maps, the lead for Solitude's blue shade.
8. **Probe factor k.** Is there any game multiplier between the stlm probe irradiance and the
   deferred indirect term (k = 2 to 3 measured, indirect-scale.md Round 4)? Candidates: the probe
   blob's texel scale at decode, cbDeferredIndirectIrradianceConstants' fill.

## Not done

- Nothing was seen: no app, no renders (owner's instruction for this phase). Every fix is unseen.
- The DWS color grade (11 parameters) is not drawn: its CPU fill is question 2.
- Fog distance bias: ported on fix/fog-bias (dwsg +0x77C, a hard start); the cut is at view distance |bias|, not the game's plane (a little nearer at the screen center).
- Native exposure: not changed (conflict 1).
- Wind is not drawn on any map (not lighting).
- House of Reckoning's LUT was not checked.
