# Forge lighting layers (per-layer ledger)

> Snapshot from 2026-12-02. Kept as a record: it is not current guidance. The per-map numeric
> table predates fix/origin-sun and does not reflect current values.

Written 2026-12-02 for the scrims on Lattice, Vacancy, Solitude and Origin. Jordan: all four
are too bright or wrong in the sun and sky, and every layer must come from the data. Two wrong
layers can cancel on one map and not on another, so this is a ledger of every layer that reaches a
Forge pixel, not a fix. No code was changed.

Marks: CONFIRMED (evidence named) or INFERRED (what would confirm it named). Status words:
MATCHES-DATA, DIFFERS, FITTED (a constant matched to footage or by eye), MISSING-IN-I08,
OPEN-IN-LIBRARY.

## Sources and how the per-map values were read

- Library docs (`P:\software\infinite-library\docs\research\*.md`, main 0c6fa26b):
  forge-sky-atmosphere.md (Forge panel fields, Sky Rendering identity), sun-intensity-fill.md,
  forward-sun-probe.md (the surface formula), sky-consumer.md, forge-exposure.md, display-scale.md
  section 8, dwsg-sky-atmosphere.md, native-fog-sky-sources.md, breaker-volumetric.md.
- The game's surface diffuse (Library forward-sun-probe.md:133, CONFIRMED from DXIL):
  `albedo (1 - metallic) ((probe x pvStaticLightingTint x depthMaster + skyAmbient x pvSkyTint x skyVis) x AO (1 - F_env) + pvSunIntensity x shadow x Burley x microAO (1 - F_sun)) x pvExposure`.
  Every layer below is a factor of this, or of the haze, sky and display chain that follows it.
- Per-map values: the scene extras of each map's served world mesh, read from the running app's
  server (`GET /api/matches/<id>/mesh.glb?quality=high`, HTTP range on the GLB JSON chunk only, no
  file under `data\maps` opened). The served meshes are buildFormat 117 from the installed build,
  so they predate fix/origin-sun. Matches: Lattice 5cdb5a55 (canvas fo13_frost), Origin 5a9cd4e8
  (fo08_wetland), Solitude eb7f2f94 (fo11_blank). CONFIRMED for those three.
- Vacancy (fo09_academy): every Vacancy match's mesh reads `missing-or-stale`, and fetching it
  would start a rebuild, so its values below come from the Library and code comments only
  (each named). Reading them needs a Vacancy mesh build (the lead's call, at the next package).

Per-map panel values (Forge Light & Atmosphere, mvar root[1][39], as exported in
`levelupForgeLighting` / `levelupSun`; CONFIRMED for L/O/S as read, Vacancy as cited):

| Field | Lattice | Origin | Solitude | Vacancy |
|---|---|---|---|---|
| 0 Sunlight intensity (`levelupSun.intensity`) | 9 | 2 | 8 | 19 (Library alt-exposure.md:181; INFERRED stored value, sun-intensity-fill.md:344) |
| 1/18 Sunlight color, as drawn | (1, 0.891, 0.75) | (1, 0.712, 0.410) = object 104 (0.652, 0.465, 0.267) rescaled to peak 1 | (0.5, 0.719, 1) lighting 74 | object 105, peak 1 (forge-sky-atmosphere.md:119) |
| 2 Sun direction, drawn elevation | 40 deg | 60 deg (yaw 0, pitch 330) | 60 deg | yaw 50, pitch 20 (mapvar.go:142) |
| 3 Light Bounce intensity | 0.7 | 1.87 | 1 | not read |
| 5 Sky Light intensity | 6 | 2.66 | 5 | not read |
| 23 Sky Intensity (Rayleigh Scale) | 69 (canvas 100) | 22 (canvas 35.68) | 1 (canvas 22) | 40 = canvas (forge-sky-atmosphere.md:94) |
| 24 Sun Intensity (Mie Scale) | 3 (canvas 1.15) | 0.43 (canvas 18) | 1 (canvas 150) | 10 = canvas |
| 27 Sky Tint Intensity | 0.5 (canvas 0.4) | 0.1 (canvas 0.5) | 1 (canvas 1) | 1.15 = canvas |
| 30 Sun Tint Intensity | 1 (canvas 1) | 2.25 (canvas 0.15) | 10 (canvas 0.06) | differs from canvas 0.75 (value not read) |
| 25/26 Sky Tint pick | lighting 7 (1, 0.797, 0.75) | lighting 70 (0.5, 0.813, 1) | lighting 66 (0.5, 0.906, 1) | not read |
| 28/29 Sun Tint pick | lighting 15 (1, 0.891, 0.75) | object 95 (unresolved in export) | lighting 82 (0.5, 0.531, 1) | not read |
| 31 Fog Offset | 0.5 | 5 | 0.5 | 5 (TODO.md:1304) |
| 32 Near Falloff | 100 | 191 | 6 | not read |
| 33 Fog Intensity | 1 | 0.39 | 1 | not read |
| 34 Depth Scale | 250 | 1350 | 1500 | not read |
| 35/36 Falloff Up/Down | 1 / 1 | 5 / 5 | 1 / 0.7 | not read |
| 37 Sky Fog Intensity | 80 | 1250 | 4 | not read |
| 38 Inscattering | 0.7 | 0.76 | 0.4 | not read |
| 39/40 Fake Inscattering Tint | none | object 125 | lighting 107 (1, 0.75, 0.984) | not read |
| 13-16 Volumetric (enabled, density, near, far) | on, 0.02, 0, 900 | -, 0, 78.5, 100 | on, 0.002, 1, 60 | not read |
| Baked probes in the mesh | **none** (no `levelupProbes`, no `forgeProbes` flag) | own (`forgeProbes: true`) | own (`forgeProbes: true`) | not read |
| Camera FX block | engine default (`source: default`): E 0, min 0, max 4, max change 0.04, blend 0.1, sky offset -2.5 | same | same | canvas names no cfxs (forge-exposure.md section 1); export not read |
| Grade LUT | LUT1 bba3c6c3, LUT2 00404fb1 | same | same | none exported (TODO.md:1234) |

Two oddities, CONFIRMED in the exports: Origin's and Solitude's `levelupSky` Dynamic Sky blocks
(static tint, five directional colors, sky tint (0.847 grey), intensity 1) are identical although
their canvases differ (fo08_wetland, fo11_blank; their Dynamic Atmosphere blocks do differ). And
Lattice's and Solitude's `levelupBakedSun` are identical ((1, 0.831, 0.578), energy 2). INFERRED:
shared canvas templates; check against each canvas dwsg with libtool before trusting either.

## The layers, in render order

### 1. Sun light: direction, color, intensity and unit

1. Game: pvSunIntensity = color x intensity x 2^ev from the active sun record R (+0x04 color,
   +0x14 intensity, +0x18 ev), CONFIRMED in the exe (sun-intensity-fill.md:346, 0x1408e5816).
   Forge panel fields 0, 1/18 and 2 (forge-sky-atmosphere.md:19). The Forge color REPLACES the
   canvas sun, CONFIRMED by hue on Empyrean and Solitude (forge-sky-atmosphere.md:30-36). OPEN in
   the Library: how the Forge slider reaches R+0x14 (1:1, scale, curve, EV, blend: "INFERRED,
   unresolved", sun-intensity-fill.md:344), and whether the color is used as stored (INFERRED,
   forge-sky-atmosphere.md:116). Direction: Forge replaces yaw and pitch; whether it also replaces
   the canvas hour and season is INFERRED unknown (sun-intensity-fill.md:336-340).
2. I08: `lighting.ts:1192` sun DirectionalLight = game intensity x pi (ev taken as 0, INFERRED,
   `lighting.ts:69`); color `ciel3d.ts:47` `sunColorOf`; direction `probes3d.ts` / mapmesh
   `targetSun`. Forge color: `internal/meshbuild/forge.go` `forgeSun` rescales the resolved
   palette color to a peak of 1 (on fix/origin-sun 671acef6 it no longer does).
3. Status: DIFFERS on color for Origin only among the four (peak rescale: 1.53x too bright a sun,
   CONFIRMED arithmetic 1/0.652; Lattice, Solitude and Vacancy already peak at 1, so unchanged).
   Intensity: OPEN-IN-LIBRARY, narrowed 2026-12-02 (sun-intensity-fill.md "2026-12-02"): the
   mvar float IS the runtime Forge struct's `m_sunIntensity` (field 0, +0x00, raw float, no
   scale/curve/EV in its serializer 0x14330c04c / 0x143311e34, CONFIRMED), so 19/9/8/2 are the
   values the game holds. Still OPEN: the step from that struct to R+0x14 (replace vs weighted
   blend with the canvas; the DWS float override takes a 0..1 weight, CONFIRMED 0x14294bacc). The
   Forge value does NOT go through the `Suns[0]\Intensity` path setter 0x1415bf2e0 (that is the
   Spartan customization scene, INFERRED). Next lead: the Override* enum at 0x140147a00.
   Direction: MATCHES-DATA for yaw/pitch, OPEN for hour/season (no effect on Origin, canvas hour 0).
4. Shared: the code path is shared with native maps; the Forge-only part is `forgeSun` (meshbuild).
   671acef6 touches only Forge meshes (forgeMeshRevision sun3).
5. Per map: table above.

### 2. Shadows (sun occlusion)

1. Game: screen-space floating shadow from cascaded PCSS sun maps, a multiplier on the sun term
   only (forward-sun-probe.md:79-84, 148, CONFIRMED).
2. I08: one 4096 PCF soft shadow map (`lighting.ts:44, 1157-1169`), bias -0.0002, a multiplier on
   the sun term only.
3. Status: DIFFERS in filtering (PCF single map vs PCSS cascades), MATCHES-DATA in what it scales.
   Moves edge softness, not a frame's brightness (INFERRED).
4. Shared with native maps.
5. No per-map values.

### 3. Baked indirect light (probes) and Light Bounce

1. Game: probe x pvStaticLightingTint x depthMaster, added 1:1 to the sun with no pi
   (forward-sun-probe.md:112-146, CONFIRMED). Forge maps carry their own probes,
   `lightprobes.blob` beside the variant (Library ec1b6d8). Light Bounce intensity (field 3):
   CONFIRMED a raw weight-1 override of the DWS parameter `Indirect Lighting\Static Tint Intensity`
   (id 0x58, the canvas's dwsg +0x78), 2026-12-02 exe read: the panel setter `0x142cac99c` stores
   Lighting struct +0x14 (enable check id 3), dirty bit 0x8 -> `0x140ac9c4c` -> thunk `0x142390884`
   (`movss xmm1,[rax+0x14]; mov ecx,0x58`) -> generic float setter `0x142ca0f80` -> `0x14294bc98`
   weight 1.0. Id 0x58 is the hash stored at `0x144ec7070` (the table `0x144ec6f10 + 4*id`; the
   init `0x1401c7850` stores each string's hash one block after its `lea`, as id 0x61 Suns[0]
   shows). The default `0x140ac9f5c` fills +0x14 from the canvas Dynamic Sky's +0x10 (dwsg +0x78)
   and keeps the canvas Static Tint (+0x04, dwsg +0x6c) at `0x144e51ae0`. So the slider REPLACES the
   intensity and the canvas Static Tint stays: pvStaticLightingTint = canvas tint x slider, which is
   what `readSkyLight` does. Bounce Tint (field 4, struct +0x18 palette byte, +0x70 type): setter
   `0x142cac9c0`: `0xfe` (none) re-sets id 0x57 `Static Tint` to the canvas tint; a palette pick
   (`0x142390694` -> `0x142cadb14`) REPLACES the canvas tint with the palette color. The bake applies
   only `ForgeBakeBounceAmplificationFactor` (tunable, default 1.0 at `0x1402c73e4`) per texel
   (`0x142cfde3f`), not the slider, so the runtime multiply is not a double count (the bake's own
   use of pvStaticLightingTint while rendering its cube faces is INFERRED absent).
2. I08: `forgeprobes.go:39` reads the Forge probes, else the canvas's; `bakedLightShader.ts:670`
   bounce = probe x uStaticTint x ramps x `BAKED_INTENSITY` (pi, cancels three's 1/pi,
   `lighting.ts:72`); uStaticTint = dwsg static tint x Forge Light Bounce (`bakedLight.ts:268-272`).
3. Status: probe term MATCHES-DATA where probes exist. **Lattice: MISSING-IN-I08**, CONFIRMED its
   served mesh has no probes at all (no `levelupProbes`, no `forgeProbes`), so it falls to the
   view's fill (layer 5). Cause INFERRED: no `lightprobes.blob` stored beside the Lattice match's
   `map.mvar` and no canvas `stlm` for fo13_frost; `hasMatchForgeProbes` (serve_mapmesh.go:86) and
   a libtool read of fo13_frost's `levl` would settle it. Light Bounce scale: MATCHES-DATA
   (CONFIRMED raw replace of Static Tint Intensity; Origin 1.87, Lattice 0.7). Bounce Tint fields 4/19: exported (mapvar `BounceTint`, `lightBounce.tintRgb`, forgeMeshRevision btint1) and it replaces the canvas Static Tint in `readSkyLight`; Origin (object 6), Vacancy (object 104) and Lattice (object 0) set it, Solitude does not.
4. Shared: the probe shader is shared; the Forge override is Forge only.
5. Lattice 0.7 (no probes to scale), Origin 1.87, Solitude 1, Vacancy not read.

### 4. Sky ambient term (Sky Light)

1. Game: skyAmbient(N) x pvSkyTint x skyVis, added 1:1 to the probe term; pvSkyColors = the five
   dwsg directional colors (+0x88..+0xB8), pvSkyTint = Sky Tint x Sky Light Intensity (+0x7C,
   +0xC4); skyVis from the probe region's r8 texture with the bias 0.6 + 0.4 N.z (sky-consumer.md
   F1, CONFIRMED in DXIL; the 0.6/0.4 literals per `bakedLightShader.ts:658-661`). Forge field 5
   Sky Light Intensity replaces +0xC4: CONFIRMED by value on Recharge and fo09_academy
   (sky-consumer.md section 5). Field 6 Sky Light Tint and field 7 directional overrides: named
   (forge-sky-atmosphere.md:19-20), not decoded.
2. I08: `bakedLightShader.ts:661-669` (bias, ramps, `bakedSkyAmbient(n) x uSkyTint x vis`),
   `bakedLight.ts:267-271` (Forge Sky Light replaces the dwsg's). masterScalar and skyDepthScalar
   are runtime values taken as 1 (INFERRED, TODO.md:1328).
3. Status: MATCHES-DATA for the formula and field 5. MISSING-IN-I08 for fields 6 and 7 (the panel
   can recolor and re-shape the sky fill; the canvas's colors draw instead). The ledger's "Sky
   Light intensity ... Drawn: no" row is stale (drawn since a9cf1b9f).
   Candidate for the shadowed-wall gap (Library display-scale.md 8.3: Live Fire wall 109 vs the
   game's 133 with the floor matching): this term and layer 3's bounce fill a shadowed wall (layer
   5's lift is deleted); Live Fire is native, so the gap sits in a SHARED layer
   (INFERRED; a per-term readout on that frame would locate it).
4. Shared: yes (native maps take +0xC4; Forge overrides it).
5. Sky Light 6 / 2.66 / 5 / not read. Lattice's 6 lands on a map with no probe regions, so skyVis
   is the bias everywhere (INFERRED from the shader: rest = 1 where no region covers).

### 5. The view's own fill (I08 only, no game layer): DELETED on grafted materials

1. Game: none. The game's diffuse is layers 3 + 4 + the sun (forward-sun-probe.md:133), and it
   samples its reflection cubes for specular only (reflection-units.md:21-28, lit-generators.md:82).
2. I08 (fix/sky-tint, 2026-12-02): on every material the baked graft covers (map, players,
   first-person rig, weapons, pickups, vehicles), `FRAGMENT_APPLY` sets `irradiance = baked` and
   `iblIrradiance = 0`: the HemisphereLight, the captured probes' and level cubes' IBL diffuse and
   `BAKED_LIFT`'s lift no longer light anything diffusely. Live with them at 0: Solitude 106.8 ->
   80.5 (matches the tour frame), Origin 126 -> 123.4, Live Fire 92.8 -> 92.0. What stays:
   - The probes' specular, at the game's scale 1 since fix/reflect (`ENV_INTENSITY` 1.5 and
     `SKY_FILL_SHARE` 0.25 deleted), and the reflection correction's ratio, which still reads
     `BAKED_LIFT` 0.3 and the view's indirect light before the graft replaces it.
   - HemisphereLight `HEMI_INTENSITY` 0.25 (0.4 with reflections off) and the IBL diffuse, on a
     material WITHOUT baked light only: the drawer's game light off, a map with neither probes
     nor lamps (`loadBakedLight` null). By eye, no source; also the level fog's fallback color.
3. Status: MATCHES-DATA on grafted materials (no fill). FITTED on the no-baked-light path.
4. Shared: yes, every map.
5. No per-map values.
### 6. CVW (character and first-person light)

1. Game: dwsg +0x17B0 CVW Light Controls, sky/bounce scalars 1.5 on characters (ledger section
   "CVW", Library probe-fill.md Round 5).
2. I08: `bakedLightShader.ts:671-675` (`bakedCvw`), indirect half only; the direct half (light
   direction, color, intensity 6) is not drawn (its program not located, ledger).
3. Status: indirect MATCHES-DATA (not seen live); direct half OPEN-IN-LIBRARY. Moves players and
   the first-person rig only, not the map.
4. Shared.
5. Same on all three read: enabled, sky/bounce 1.5, direct 6, light color (0,0,0).

### 7. Placed Forge lights

1. Game: Forge light objects, bag #8.18[0], read by the game's own properties (CONFIRMED,
   2026-12-04, the serializer 0x14330d058 and each property's registration; the field list is
   `mapvar.go`'s light bag constants and `docs/light-atmosphere-ledger.md` "Placed Forge lights").
   A field equal to its default is not stored. Distances are world units; the panel prints x10.
2. I08 (fix/forge-light-fields, forgeMeshRevision flight1): clustered lamps, all exported as spots
   (`forge_lumieres.go`), through the game's near and far windows (`clusteredLights.ts`
   `nearWindow`, `lampFalloff`): range .20 raw (default 10; was x10), near .39/.19 (0/0.1), far
   start .40 (0), cone .17/.18 (0/60), fog .41 (1; .7 is m_lightIntensityFunctionRate, read as
   the fog before). Ray cones .15/.16 raw, fades .25/.26 and .36/.37 from the bag (defaults
   15/35, 5/1; were x10 and the panel's 150/350). .27 m_isActive false: the cone stays, no lamp.
   .21/.22 shadow flags exported only. Brightness .2 unchanged.
3. Status: CONFIRMED fields; INFERRED that .27 false is the panel's "Enable Parent Light Off"
   (cone drawn, no light; two lights of evidence). OPEN: the m_intensity to light-record path (any
   Brightness scale), the game consumer that skips an inactive light, whether the Forge probe bake
   already includes these lights, lamp shadows, the inner cone curve, the light type field. Unseen
   live.
4. Forge only for the bag; the lamp loop is shared.
5. Solitude (de4e1bc4, 9531540e): 106 lights, 86 on, 20 off; all 20 off lights carry a ray cone
   (Brightness 1000 x11, 200 x1, 50 x8); 3 cone lights are on; static shadows 36, dynamic 27.
6. The light's box (OBB), fix/forge-light-obb (exported as `forge.box`, drawn as the lamp's
   bounding volume): the light object's Forge box shape (#8.0[0].0, family 3; S5 width, S6 depth, S7
   above, S8 below, 16.16) around its position + .30 m_obbCenterOffset, world axes (INFERRED; .43
   m_obbYawPitchRoll is zero on all 106). CONFIRMED against the panels of lights 155 (object 1026:
   X 0..79.51, Y -75..0, Z -53..0) and 51 (object 529: X -24.10..55.00, Y -65.20..50.61, Z
   -164.04..-33.80), each 10x the box. "Enable OBB" is the shape's presence (9 of 106 lights); .31
   m_obbSize is empty on those and tracks the range on the rest. Game use (exe): the runtime fill
   copies "Enable light OBB" to the runtime light (0x1404b37a9) and the per-frame update
   (0x1404aa25a) builds an oriented box instead of the range sphere as the bounding volume; the GPU
   record (0x1405b24a4) carries no box, so the clip is INFERRED to be the cluster cull. The viewer
   does the same in its lamp grid (`intersects`, clusteredLights.ts). .23 m_shadowStart is read
   (light 51 stores 1, panel 10). 46 active lights ask for shadows, 18 at Brightness 10 or more.
   Gobos: .11 names a forg 0x51 "forge gobo definitions" entry (`forge.gobo`); a switched-on
   spot's GobS takes the native spot gobo path (`GobosForge`, `LitGobos`, the glTF `texture`, the
   lamp atlas). 10 Solitude lights carry one, 3 are on (15 Craig, 7 and 37 Search Light).

### 8. Material response on Forge objects

1. Game: albedo (1 - metallic) times the diffuse above (forward-sun-probe.md:55, CONFIRMED);
   Forge object colors and swatches from the variant (forge_teintes.go chain).
2. I08: three MeshStandardMaterial albedo / pi (BRDF_Lambert), cancelled by the x pi on sun and
   baked (`lighting.ts:63-72`); Burley diffuse is not drawn (three uses Lambert). Map emitters on
   the compressed stand-in `EMITTER_STAND_IN = true` (`lighting.ts:91-117`, by eye) except signs
   and screens.
3. Status: albedo path MATCHES-DATA in units; Lambert vs Burley DIFFERS slightly at grazing angles
   (INFERRED small); the emitter stand-in is FITTED. No gold-accent finding exists in TODO.md or the
   Library: not judged here (needs a side-by-side on a named object).
4. Shared.
5. Not per map.

### 9. Reflections

1. Game: cfxs deferred reflections and levl Cubemap Volumes (ledger "Reflections", SOLVED rows).
2. I08: `probeAtlas3d`, `lighting.ts` `reflectionAt`; intensity 1 on all three Forge maps (read).
3. Status: MATCHES-DATA (ledger), the global cube under the volumes OPEN. Specular only.
4. Shared.
5. Reflections intensity 1 on Lattice, Origin, Solitude.

### 10. Volumetric fog (haze)

1. Game: fogg volumetric, replaced field by field by dwsg and then the Forge Volumetric fields
   (13-17); in-scatter lit by the sun, probe and sky terms; terrain gate (breaker-volumetric.md,
   SOLVED). Field 15 Volumetric Color: named, not decoded.
2. I08: `lighting.ts` `levelFogOf` (282), `volumetric3d.ts`, `fogIndirect` (/ pi),
   `hazeCoverage` (noise mean, INFERRED CPU model), `brouillard.go` `AppliqueForge`.
3. Status: MATCHES-DATA for fields read; noise coverage INFERRED; field 15 MISSING-IN-I08. Its sun
   lighting inherits layer 1's sun (a too-bright sun brightens the haze too). Lattice's density
   0.02 to 900 u is 10x Solitude's.
4. Shared (the Forge override is Forge only).
5. Lattice on, 0.02, 0-900, in-scatter scale 0.25; Origin density 0 (the haze draws nothing);
   Solitude on, 0.002, 1-60.

### 11. Bruneton atmospheric fog on surfaces (Atmospheric Fog panel + Sky Rendering)

1. Game: the composite's Bruneton term (bruneton-atmosphere.md section 3, CONFIRMED register by
   register; CPU fill 0x140A7B1BC CONFIRMED). Values: dwsg Dynamic Atmosphere, then the Forge panel:
   32 Near Falloff, 34 Depth Scale, 37 Sky Fog Intensity CONFIRMED; 31 Offset, 33 Intensity, 35/36,
   38 INFERRED (dwsg-sky-atmosphere.md). Sky Rendering 23/24/27/30 -> dwsg +0x17C/+0x180/+0x184/
   +0x1A4: CONFIRMED by value (forge-sky-atmosphere.md:80-96). Tint picks: the exe's mvar
   serializer 0x14330c04c names 25 `m_rayleighMultipliedTintColor`, 28 `m_mieMultipliedTintColor`,
   39 `m_fakeInscatteringColor`, each an int32 palette index, with its `...PaletteType` at
   26/29/40. So Sky Tint = Rayleigh multiplied tint color (dwsg +0x188, cbPerView 1188), Sun Tint
   = Mie multiplied tint color (+0x1A8, 1220), Fake Inscattering Tint = the fog's fake
   inscattering color: CONFIRMED by name (Library forge-sky-atmosphere.md "The game's own names
   for the tint picks", 0e6bfa01). Rule, INFERRED (same as the Sunlight color): resolve by
   selector (1 = `forg` +0x10 object palette, 2 = +0x24 lighting palette), and the RGB replaces
   the canvas tint with no scale. The runtime writer is still OPEN-IN-LIBRARY.
2. I08: `atmosphere3d.ts` `atmosphereOf` (dwsg, then the eight Atmospheric Fog fields, then
   `FORGE_SKY_RENDERING` and `FORGE_TINTS`); S_R uses Rayleigh mult tint x strength. fix/sky-tint
   (c9b5a05b cherry-picked) applies the four Sky Rendering scalars (0 = unset: the variant reader
   stores an absent field as 0, so the canvas value stays) and the three tint picks: Sky Tint over
   the Rayleigh multiplied tint, Sun Tint over the Mie multiplied tint, Fake Inscattering Tint over
   the fake inscattering color, each as its palette stores it (`forge.go` `forgeAtmosphere`
   resolves type 1 the object palette and type 2 the lighting palette, no rescale). A pick of 0xfe
   (no color) or one the build did not resolve keeps the canvas tint. Rule INFERRED: the Sunlight
   color is stored the same way and the probe baker skips 0xfe and otherwise copies the entry's RGB
   at weight 1 (CONFIRMED, Library sun-intensity-fill.md rounds 6-7); the game's defaults leave all
   three tints at 0xfe (CONFIRMED, round 8); the tints' own live consumer is not traced.
3. Status: Atmospheric Fog fields MATCHES-DATA (five INFERRED identities). Sky Rendering scalars
   MATCHES-DATA on fix/sky-tint. Tint colors INFERRED on fix/sky-tint (not seen live). An
   out-of-range pick keeps the canvas tint here where the game falls back to white (round 6).
   Object-palette (type 1) tint picks (Origin's Sun Tint, object palette 95) resolve from Forge
   mesh revision "tint1" on (`serve_mapmesh.go` `forgeMeshRevision`).
4. Forge only in practice: native maps read Bruneton Fog Intensity 0 and skip the term
   (`atmosphere3d.ts:26-27`). The sky layer (layer 13) shares the uniforms.
5. Table above. Sky Fog Intensity spans 4 (Solitude) to 1250 (Origin): the term's weight differs
   more between these four maps than any other layer.

### 12. Depth / height fog (fogg ground and sky fog)

1. Game: fogg ground and sky fog replaced by dwsg Dynamic Fog (Library ground-fog.md, SOLVED);
   density transform waits on Library 5A.2.
2. I08: `depthFog3d.ts:73-76, 343`: a footage-matched stand-in density 0.12 drawn only on fogg ids
   in `STAND_IN_CHECKED` (Recharge only).
3. Status: on all four Forge maps the layer is OFF (CONFIRMED: their fogg ids 1948621835,
   3342428927, 2766824866 are not in the set). OPEN-IN-LIBRARY for the transform; whether a Forge
   map runs it beside Bruneton is INFERRED.
4. Shared stand-in.
5. All three read: ground fog enabled, color (0.60, 0.90, 1.51), height 40, falloff end 100 (same
   values on each).

### 13. Sky: canvas dome and the 01d297dc sky layer

1. Game: the canvas's scenario dome; lit = (skyColor+Z + pvSkyTint) x skyIntensity +
   primarySunColor x pvSunIntensity + staticTint x staticTintIntensity (skyDome3d.ts:15 header,
   from the dome shaders); the 01d297dc layer over it reads Rayleigh Scale, Mie Scale, the tints,
   sun light color, disk size, and the cfxs sky exposure offset (sky-pixel.md, sky-radiance.md,
   CONFIRMED listings; fill 0x140a7ca74 read, TODO.md:102-106).
2. I08: `skyDome3d.ts:373-382`, fed by `replayScene3d.ts:823-825` (pvSkyTint = dwsg Sky Tint x
   Forge Sky Light; pvSunIntensity = sun color x Forge sun intensity, both INFERRED fills);
   `atmosphere3d.ts:501-504` the sky layer, with skyScaledExposure 2^-2.5 = 0.177 from the
   exposure block's sky offset.
3. Status: dome MATCHES-DATA in shape, its pvSkyTint / pvSunIntensity fills INFERRED. The sky layer
   inherits layer 11's DIFFERS (canvas Rayleigh/Mie on this branch; c9b5a05b fixes the scalars,
   OPEN on the tint color). DWSSkySunDirection vs our atmoSun not compared (TODO.md:104-106).
   Dome material functions (animated offsets) not applied. The sky's brightness also carries
   layer 1's intensity question (pvSunIntensity) and layer 4's Sky Light.
4. Forge canvases share the 59555d53/ed4c515b domes with each other; the layer code is shared with
   native maps (Breaker draws it at Bruneton 0).
5. Lattice dome ed4c515b, Origin and Solitude 59555d53; sky offset -2.5 on all three.

### 14. Sun disc and lens flare

1. Game: Sun Disk Size dwsg +0x168 (1.5 on 30 of 33 maps) in the sky layer; the sun lens flare
   source is not located in the Library (no doc names one).
2. I08: disc in the sky layer (`atmosphere3d.ts:504`, `sunDiskSize`), so the ledger's "Sun disk
   size ... Drawn: no" row is stale. Lens flares: `levelLensFlares3d.ts` draws placed level flares
   from level_effects.json, not a sun flare.
3. Status: disc MATCHES-DATA; sun flare OPEN-IN-LIBRARY (or absent). Small area of the frame.
4. Shared.
5. 1.5 on all three read.

### 15. Auto exposure

1. Game: meter on a lighting-only target, law from the level's cfxs (exposure-cpu.md,
   auto-exposure.md, CONFIRMED). Forge canvases: fo11_blank's camera is the engine default block
   (0, min 0, max 4, 0.04, 0.1, sky -2.5, CONFIRMED, forge-exposure.md section 1); fo09_academy
   (Vacancy) names no cfxs and the game's fallback is NOT established (forge-exposure.md:3).
2. I08: `autoExposure3d.ts:85` `UNIT_OFFSET = -1.282 + ln 2` (-0.589 nats, -0.85 stops), applied
   after the level's clamp (190-197). The SDR chain (layer 18) is the game's.
3. Status: law MATCHES-DATA; UNIT_OFFSET FITTED. Library 0c6fa26b (display-scale.md 8.3): keep
   -0.589, it matches Jordan's SDR theater frame on Live Fire's floor (game 82-93, ours 81-92 sRGB);
   the x0.48 refit gave 52-60 and was reverted. Nobody moves it without a new SDR anchor. The
   wall gap (109 vs 133) is shadow fill, layers 3-5, not exposure. Forge risk: the block's floor
   is 0 stops, so a scene brighter than the meter target cannot be darkened past the floor; a sun
   of 19 (Vacancy) sits 8-16x past clip there (tonemap-port.md:206). Vacancy's own fallback block
   is OPEN-IN-LIBRARY.
4. Shared: UNIT_OFFSET is one global constant; any change moves every map.
5. Lattice, Origin, Solitude: engine default block (`source: default`), compensation all 0.
   Vacancy: not read (the TODO records the same default block on maps with no camera, INFERRED).

### 16. Bloom

1. Game: cfxs bloom (look-values.md, CONFIRMED values); the default 0000005d block for a map
   without its own: highlight 0.1, threshold 1, intensity 1, layers 0.3/0.5/0.7 (forge-exposure.md
   section 2, CONFIRMED stored; the fallback itself INFERRED).
2. I08: `gameBloom3d.ts:78` `DEFAULT_GAME_BLOOM`; the three maps read export intensity 0.1
   ("level") with the rest default.
3. Status: MATCHES-DATA on the values; the fallback INFERRED. `BLOOM_THRESHOLD` 1.5 (`bloom3d.ts:41`)
   is the old view glow, FITTED, only where no cfxs bloom draws.
4. Shared.
5. All three: threshold 1, intensity 0.1 (level), layers 0.3/0.5/0.7.

### 17. Pre-grade knee and PQ

1. Game: knee(c; 10, 50), PQ at Z = 200 (composite 07f09179, CONFIRMED, display-scale.md 8.3).
2. I08: `postFx3d.ts:256-269` `GAME_GRADE_FRAGMENT`, `PAPER_WHITE_NITS` 200 (`postFx3d.ts:208`).
3. MATCHES-DATA. 4. Shared. 5. none.

### 18. Grade LUT and SDR curve

1. Game: LUT2(LUT1(p)), then (0.43 x Y)^(1/1.3) at fixed chromaticity, knee65, hue/sat matrix and
   psGamma.w, all baked into hdrColorGrade by the SDR bake 4da4b508 (display-scale.md 8.2-8.3,
   CONFIRMED). psLutLerp is not read on SDR.
2. I08: LUT1 only (`levelGrade3d.ts`), `SDR_GAMMA` 1/1.3 (`postFx3d.ts:216`). Not drawn: LUT2,
   the DWS grade term, hue/sat matrix, psGamma.w (`postFx3d.ts:265-267`, runtime only, BLOCKED).
   Without a level LUT: ACES (`lighting.ts:1154`, EXPOSURE 1.15) and no grade after it (the
   fitted `GRADE_GAIN` 0.93, 1.02, 1.07 was deleted 2026-12-02: the game's only post-curve grade
   is the LUT, and the default cube bba3c6c3 keeps grey neutral, Library recharge-tint.md).
3. Status: SDR curve MATCHES-DATA. LUT2 and the grade matrix MISSING-IN-I08 (BLOCKED on runtime
   values). The fallback chain (no LUT) still uses the ACES curve and view exposure 1.15. Vacancy has no exported LUT (TODO.md:1234), so it
   is the one scrim map on the fallback chain unless its rebuild exports one (INFERRED).
4. Shared.
5. Lattice, Origin, Solitude: LUT1 bba3c6c3, LUT2 00404fb1 (same on all three). Vacancy: none.

### 19. Present

sRGB OETF of the display-linear value (present pass 0x1404a5028, CONFIRMED). I08: OutputPass.
MATCHES-DATA. Shared.

## Prior unmerged work: branch fix/origin-sun

- **c9b5a05b** "a Forge map's Sky Rendering panel sets its atmosphere". Layer 11 and 13
  (`atmosphere3d.ts` `FORGE_SKY_RENDERING`). Fixes: the four Sky Rendering scalars now replace the
  canvas's Rayleigh Scale, Mie Scale and the two multiplied tint strengths, identity CONFIRMED by
  value. Origin's sky was seen good by Jordan. Breaks: Outlook (fo13_frost) draws almost all white
  (Rayleigh tint strength 0.4 -> 1 applied with the canvas's tint color: S_R x2.5). Lattice is on
  the same canvas and its panel moves the same field 0.4 -> 0.5 with Rayleigh 100 -> 69 and Mie
  1.15 -> 3 (INFERRED: milder than Outlook, not seen). Solitude's panel moves Rayleigh 22 -> 1,
  Mie 150 -> 1 and the Mie tint strength 0.06 -> 10 (167x) with the canvas's Mie tint color: the
  largest change of the four, not seen. Blocked on the tint color pick (Library queue item 11,
  forge-sky-atmosphere.md:98-108).
- **671acef6** "the Sunlight color as its palette stores it". Layer 1 (`forge.go` `forgeSun`,
  mesh key sun3). Fixes: the invented peak-1 rescale; Origin's (and Fortress's) object color 104
  sun drops 1.53x. Lattice, Solitude and Vacancy are unchanged (their colors already peak at 1).
  Breaks nothing seen; that the runtime uses the palette value as stored is INFERRED. The Library
  carries the same rescale (`forgeSunColor`) until I08's is seen.

## Dependency order

Each layer can only be judged once the layers before it are settled:

1. Sun intensity unit (layer 1): every surface, the haze (10), the Bruneton in-scatter (11) and the
   dome (13) scale with it. Then sun color (671acef6).
2. Indirect fill: probes present (3, Lattice), Light Bounce mapping (3), Sky Light term (4), then
   the view's own fill (5) last, since it exists only to stand in for 3 and 4.
3. Exposure (15): only meaningful once 1-5 are right; UNIT_OFFSET stays as anchored meanwhile.
4. Atmosphere: Sky Rendering scalars and tints (11), then the sky layer and dome (13), judged
   under the settled exposure and the sky offset.
5. Haze (10) and depth fog (12), which add on top of 11.
6. Grade and display (16-19): judged last, on a frame whose scene light is right.

## Layers not MATCHES-DATA, ranked by how much they move a Forge frame

Ranked by brightness and color change on the four scrim maps (INFERRED ranking from the values
above, not measured):

1. Sun intensity unit (layer 1, OPEN-IN-LIBRARY): the slider is assumed 1:1. Vacancy 19 and
   Lattice 9 against canvases of 5; a wrong unit scales the whole sunlit frame. All four maps.
   2026-12-02: the stored slider value reaches the game's Forge struct unchanged (CONFIRMED,
   no transform in serialization); only the struct-to-sun-record apply (replace or weighted
   blend) remains untraced. Direction: the runtime's sun-angle overrides are additive per field
   (hour, latitude, azimuth, season each gated, 0x140ade1bc), so hour/season stay OPEN.
2. Sky Rendering scalars and tint colors (layer 11/13, DIFFERS + OPEN-IN-LIBRARY): wrong Rayleigh/Mie
   by up to 150x on Solitude and 42x on Origin's Mie; sets the haze color over every surface and
   the sky. All four.
3. Lattice has no probes (layer 3, MISSING-IN-I08): its indirect light is the sky term with Sky Light 6
   (the by-eye view fill, layer 5, only if it has no lamps either: INFERRED). Lattice only.
4. The view's own fill (layer 5): deleted on grafted materials (fix/sky-tint); what remains is
   the probes' specular (scale 1, the game's; fix/reflect) and the hemi + IBL
   diffuse on materials without baked light. Shared with native maps.
5. Exposure floor and Vacancy's fallback block (layer 15, OPEN-IN-LIBRARY), UNIT_OFFSET FITTED
   (anchored, do not move).
6. Forge sun color peak rescale (layer 1, DIFFERS, fixed on 671acef6): Origin 1.53x.
7. Light Bounce mapping (layer 3, INFERRED): Origin x1.87, Lattice x0.7.
8. Sky Light Tint (6), directional overrides (7), Bounce Tint (4), Volumetric Color (15), Fake
   Inscattering Tint (39/40): MISSING-IN-I08; color of the fill and haze.
9. Grade: LUT2, DWS grade, hue/sat matrix MISSING (BLOCKED); Vacancy on the FITTED fallback chain.
10. Depth fog off on Forge maps (layer 12, stand-in only on Recharge).
11. Dome fills INFERRED (layer 13), sun flare not located (14), Lambert vs Burley (8), PCF vs PCSS
    (2), emitter stand-in (8): local or small.

## Decode gaps for the Library

1. Forge Sunlight Intensity slider -> the runtime sun record R+0x14: trace the callers of
   0x1405f67d0 and the writers of the active block (sun-intensity-fill.md:344-352). Also whether
   the Sunlight color is used as stored (671acef6), and whether Sun Direction replaces hour and
   season.
2. Sky Tint (25/26), Sun Tint (28/29) and Fake Inscattering Tint (39/40) (queue item 11): which
   field each pick drives is SETTLED by the exe's field names (Rayleigh multiplied tint, Mie
   multiplied tint, fake inscattering color; each an int32 palette index plus a palette type).
   Still OPEN: the runtime writer that resolves the index into the record's R+0x3C/R+0x5C, which
   would confirm "replace, no scale" and the selector numbering. Leads: readers of the mvar
   struct's +0xA4 (`exe disp 0xa4 -with 0xa8`) and the switch over the `Override*` enum
   registered in 0x140147a00.
3. Light Bounce Intensity (3) and Bounce Tint (4) -> pvStaticLightingTint (the dwsg +0x78 tie).
4. Sky Light Tint (6) and the directional Top/North/South/East/West overrides (7): their stored
   layout and their tie to dwsg +0x7C and +0x88..+0xB8.
5. Volumetric Color (15): layout and its fogg/dwsg target.
6. Forge canvas exposure: the game's fallback when a canvas names no cfxs (fo09_academy, Vacancy),
   and which camera fo08_wetland and fo13_frost actually name.
7. fo13_frost probes: whether the canvas carries `stlm` and whether Lattice's variant publishes a
   `lightprobes.blob` (the I08 side checks its store; the Library confirms the canvas).
8. Confirm the Dynamic Sky blocks per canvas (Origin's and Solitude's exports are identical; so are
   Lattice's and Solitude's baked suns).
