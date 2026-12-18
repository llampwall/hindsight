# Fog, haze and god rays: plan (onyx line)

> Snapshot from 2026-11-24. Kept as a record: it is not current guidance. God rays, onyx/fog-tints
> and onyx/forge-light-rays have all since shipped; the cited uncommitted/in-progress state no
> longer applies.

Lead: the fog lead session, 2026-11-24. Branch `onyx/fog-glitches` (from `onyx/atmosphere`, main
3055508b merged in). Target: Installation 08's match theater looks like the game on every map,
from the decoded data, with no eye-tuned constant and no per-map or per-light tuning.

Status words: **CONFIRMED** names its evidence (file:line, a decoded value, a disassembly line).
**INFERRED** names what would confirm it. **STAND-IN** is a model we draw because the data that
would settle it cannot be read from the files.

Ground truth used throughout:

- The game's volumetric-fog programs, disassembled by the Library (`%TEMP%\infinite-library-dxc\fogcensus\`):
  light injection `7002eaff_compute.txt`, the air-probe variant `262d576b`, integration `7c94a8b3`,
  application in every forward program and the composite `54a97903`. Summary in
  `P:\software\infinite-library\docs\SOLVED.md` 1891-1961 and `docs/research/volumetric-phase.md`.
- The height-fog table `2006a0c2` and the Forge Atmospheric Fog fields:
  `P:\software\infinite-library\docs\research\height-fog-table.md`.
- Jordan's Forge captures on Solitude: `P:\software\infinite-library\docs\reference\forge-solitude\`;
  the Solitude field table `docs/research/forge-atmosphere-fields.md` (this repo).
- The raw volumetric block of seven levels (fogg and dwsg, +0x38..+0x8C), dumped 2026-11-24 by a
  scratch gamefiles test (values below).

## 1. The pipeline, field by field

### 1a. The level's volumetric fog (`fogg` block +0xD4, overridden by the `dwsg` at +0x88C)

Decoder `third_party/map-images/himap/brouillard.go` -> GLB `scenes[0].extras.levelupFog` ->
`lighting.ts` `levelFogOf` -> two drawers: the **haze graft** (`LEVEL_FOG` chunk in every map,
Spartan and layered material, `graftLevelFog`) and the **volumetric pass** (`volumetric3d.ts`, a
half-resolution full-screen march after GTAO).

| field (block offset) | game cbuffer (`cbVolumetricFogConstants`) | I08 today | status |
|---|---|---|---|
| flags bit 0 (+0x00) | volume on | gates both drawers | CONFIRMED |
| color1, color2 (+0x04, +0x10) | `color0`, `color1` | haze: lerp by natural ramp; volumetric: color2 only | lerp CONFIRMED (7002eaff 1153-1166); volumetric sun drawn in color2 only |
| density (+0x1C) | `densityFactor` | sigma per u in both | CPU fill not read: densityFactor = density INFERRED |
| indirect (+0x20) | `indirectLightIntensity` | haze: x probe mean x bakedIntensity / pi | the probe unit is the open question (section 3) |
| lights (+0x24) | `lightIntensity` | volumetric lamps | CONFIRMED (7002eaff 669-673) |
| ambient (+0x28) | `ambientIntensity` | drawn: `hazeAmbientScale`, added 1:1 untinted in both drawers (4adf9dae) | CONFIRMED (fill `I x ambient`, 0x1406597cf; 262d576b 3831-3833) |
| sun (+0x2C) | `sunIntensity` | volumetric sun, gated by the natural ramp | CONFIRMED |
| near, far (+0x30, +0x34) | `nearRange`, `farRangeMinusNearRange` | view depth, turned into ray distance by k = ray length / view depth; ramps on ray distance, extinction by ray length (4adf9dae) | CONFIRMED (262d576b 584-672, 54a97903 490-512, 7c94a8b3 291-307; the unit forward eye vector INFERRED; Library volumetric-phase.md "Depth versus ray length") |
| range exponent (+0x38) | `rangeExp` | not used (I08 integrates in closed form; slices only matter for discretization) | fine |
| +0x3C (0.9 to 0.97) | `reprojWeight` (INFERRED by value: a temporal blend weight) | not read | not needed |
| +0x40 (1; btb_engine 0.25; menu 0.25) | **no cbuffer field** | read as `inScatterScale`, multiplies the haze and the volumetric pass | name CONFIRMED against the menu block's reading (SOLVED.md 1849: "in-scatter scale 0.25"; the dump puts the menu's 0.25 at +0x40 and 0.5 at +0x44), which refutes volumetric-phase.md's "mislabels +0x40"; how the CPU applies it is INFERRED |
| +0x44 (dwsg 1, 0.06, 0, menu 0.5; fogg 0.1) | no cbuffer field | not read | unknown |
| +0x48..+0x50, +0x54, +0x58 | `noiseWindOffset`, `noiseScale`, `noiseDelta` | not read | the noise texture is CPU-made; fine to skip |
| noise remap (+0x5C..+0x68) | `noiseInput/OutputMin/Max` | drawn as its mean: `hazeCoverage` integrates the remap over the noise texture's histogram (Breaker 0.436) | CONFIRMED histogram (decoder, fog-noise.md); the noise's spatial pattern is not drawn |
| +0x6C (1; ctf_breaker 0.35) | no cbuffer field | not read | unknown |
| natural ramp (+0x70..+0x7C) | `naturalLightIntensityNear/Far`, `naturalLightRangeNear/RcpFarMinusNear` | **fixed today**: lerp factor color1 -> color2 AND gate (term skipped where <= 0) | CONFIRMED (7002eaff 674-685, 1153-1166) |
| local ramp (+0x80..+0x8C) | `localLight...` | volumetric lamps x ramp | CONFIRMED (multiplies, 7002eaff 660-673, 1926-1934) |
| fade start, range (fogg +0x164, dwsg +0x920) | composite `startFade`, `fadeRange` | both drawers | CONFIRMED (SOLVED.md 1922) |

Raw values (scratch dump, CONFIRMED): Recharge `dwsg c4e7ef16` mask 0xffffffff: +0x3C 0.9, +0x40 1,
+0x44 1, +0x48 0.01, +0x4C 0, +0x50 3, +0x54 50, +0x58 0.1, remap 0.4/0.6/0.8/1, +0x6C 1, natural
0 -> 1 over 5..50, local 0.05 -> 1 over 1.5..12. The `fogg` defaults (every level): 0.9, 1, 0.1,
0.001/30/2, 50, 1, remap 0.45/0.55/0/1, 1, natural 1/1 over 80..100, local the same.

### 1b. Placed lights' fog (per-light "Fog Intensity")

Scenario lights -> `himap/lumieres.go` (`Brouillard`) -> `glb_lumieres.go` -> `levelupLights[].fogIntensity`
-> `placedLights.ts` -> `volumetric3d.ts` `packFogLights`: the 8 strongest lamps of the whole map
by fogIntensity x energy, no shadow, raw energy. The game: every clustered light in the froxel,
`color x two scalars x (cone x range window)^2 x windowed 1/d^2 x shadow x gobo` (SOLVED.md 1903-1907).
Gaps: lamps beyond the 8 global strongest are dropped (a room's own lamps can be missing while a
lamp across the map is drawn); no shadow, so lamp fog leaks through walls (U5).

**Forge-placed lights are not exported at all**: no `levelupLights` entry, no fog, no light. Their
bag (`#8.18[0]`) is mostly unpinned (`P:\software\infinite-library\docs\research\forge-light-bag.md`,
branch `feat/forge-lights`): only the cone fields of object 1475 are pinned (`.15` width/10, `.16`
length/10, `.29` intensity). Blocked on a Forge capture (section 6).

### 1c. Forge Light & Atmosphere (`map.mvar` `root[1][39]`)

`third_party/files-reader/mapvar/mapvar.go` `Lighting` -> `internal/meshbuild/forge.go`
`forgeAtmosphere` -> `himap/forge_lighting.go` -> GLB `levelupForgeLighting` (sections
lightBounce, skyLight, wind, skyRendering, atmosphericFog, volumetric).

| section | fields | drawn? |
|---|---|---|
| Sunlight (0, 1/18, 2) | intensity, color (palette 2 resolved), yaw/pitch | yes (sun) |
| Volumetric (13-17) | enabled, density, near, far | yes, through `Brouillard.AppliqueForge` (stored values; the panel shows near/far x10, the stored ones are in the dwsg's units: Recharge's variant stores far 40 like its dwsg) |
| Atmospheric Fog (31-40) | offset, near falloff, intensity, depth scale, falloff up/down, sky fog intensity, inscattering, fake inscattering tint | **no**: no code under `web/src` reads `levelupForgeLighting` (CONFIRMED by grep) |
| Sky Rendering (23-30) | sky/sun intensity, sky tint, sun tint, tint intensities | **no** (tints are unresolved palette indices; Qwen `onyx/fog-tints` resolves them) |
| Light Bounce, Sky Light (3, 5) | intensities | **no** |

The height-fog table's curves are CPU-filled from these fields; nothing on disk holds them
(height-fog-table.md, CONFIRMED). Field 33 is `old_height_fog_intensity` (CONFIRMED); the rest map
by name and order (INFERRED). 19 of 37 Forge variants turn it on; Recharge does not.

Native (non-Forge) levels' height fog lives in the `dwsg` "Dynamic Fog" block (+0x778 flags, the
ground and sky fog functions at +0x838 and +0x874): **not read** (U6).

### 1d. Light-ray cones (god rays)

- Level cones (`levl` +0x1C8, `licn` tags): not on main. A full port (decoder `cones.go`,
  `cones_forge.go`, GLB `glb_cones.go`, renderer `lightCones3d.ts` + model) sits **uncommitted** in
  `.worktrees\onyx-rays` (Neon "rays", stopped by quota at 5:12 PM). Its unit tests and `tsc` had
  passed; `go vet` and the screen check had not run. Finish it (U1).
- Forge cones (a light's Cone, type "Light Rays [Static]"): Qwen `onyx/forge-light-rays` reads the
  fields into `mapvar` and `himap.Lumiere.Rays` (in progress, uncommitted). Its consumer is the
  same renderer as the level cones (U1b), and needs Forge lights exported (blocked, above).

## 2. The two bugs Jordan saw, and their causes

### Bug A: a straight-edged band on a ceiling or wall, a box edge across a corridor

**Cause (CONFIRMED in code, fixed in ce43e18b):** the haze took its light from ONE baked-probe cell
at the view ray's midpoint (`lighting.ts` `levelFogProbe`, f991182d):

1. hard box membership, ignoring each region's blend ramp (`levelupProbes.regions[].blend`,
   0.5 u on Recharge) that the surfaces honor (`bakedLightShader.ts` 134-136);
2. the nearest cell, no trilinear (Recharge's cells are about 1 u);
3. a buried probe (inside a wall) dropped the pixel to the camera-cell color.

The midpoint of the ray to a surface point is the point scaled by 1/2 about the camera, so every
cell face and region face shows on the surfaces as a straight line at twice its distance: a planar
band, a box edge. The "fog volumes" with hard edges are the probe regions and cells.

**The game:** the volumetric fog reads its air probes trilinearly, 8 probes with Chebyshev
visibility, divided by the weight sum (SOLVED.md 1933); uncovered space takes the sky ambient cube
(1911-1913). No edge exists to show.

**Fix:** `bakedLight.ts` `packAtlas` appends one solid-angle mean texel per probe (alpha = active);
`levelFogAir` reads 8 per region, trilinear, buried probes left out, regions by priority with their
blend ramp; the uncovered rest takes the hemisphere sky's light, fixed (not the camera's cell).
8 fetches per region replace 36 of one cell. INFERRED: the stlm probes stand in for the game's
separate air-probe regions (`airprobeRegionBuffer`), which are not decoded.

The other "sphere" the earlier report named: f991182d's camera-cell fallback colored every pixel
whose midpoint fell outside the regions or in a buried cell with the camera's own cell, eased over
250 ms; leaving a region changed the whole screen at once. Removed with the same fix.

**Screen evidence (scratch build, Recharge match 0d4244de, 2026-11-24 5:50 PM, 1600 x 900).** Each
view is shot three ways: full, haze only (`-novol`), no fog (`-nofog`). The before shots are the
shipped haze (f991182d); the after shots are ce43e18b + 797ecec0. All under
`C:\Users\Jordan\AppData\Local\Temp\claude\d5fd62da1b1388f5\8608fa1e-c108-481a-8ba5-ac4ec70a5128\scratchpad\fog-lead\`:

- `shots-before\bridge.png`: the central tower washed beige-white, a hard vertical edge at
  x = 565 (no wash left of it), a glowing rectangle lower right.
- `shots-before\pit-big.png`: a whiteout, a tan box with a straight edge at x = 1330, a tan patch on
  the floor.
- `shots-after\bridge.png`, `shots-after\pit-big.png`: dark and contrasty like the game's footage,
  light haze in depth, no edge anywhere.
- `shots-probe\bridge-redsky.png`: the sky fallback set to red shows which pixels no region covers
  (one lower room, a strip at the tower's left, the skylight). The regions light everything else, and
  their edges fade over the blend ramp.
- `shots-after\batteries.png` against `-nofog`: still a visible grey lift on the far walls. That is
  bug B's cause 1, below.

The fog snapshot at the Bridge reports the camera cell's probe light as (0.62, 0.38, 0.22), an orange
from the room's lamps and sun bounce. Times the haze scale (bakedIntensity / pi x indirect 2 = 5),
that makes the f991182d fallback color (3.1, 1.9, 1.1): the tan in Jordan's report.

### Bug B: the tan/yellow (or grey) wash, scaling with the room

Three causes. On screen the largest was cause 2 (now fixed); cause 1 is what remains:

1. **The in-scatter's absolute scale is not the game's (OPEN, not readable from the files).** The
   haze adds `probe mean x bakedIntensity / pi x indirectIntensity x color` x (1 - transmittance).
   On Recharge (density 0.02 per u, indirect 2, both colors white) that is a white Lambertian
   surface lit by twice the local probe light, covering 18% of the view at 10 u and 55% at 40 u.
   Map surfaces have albedo about 0.2 to 0.5, so the fog is several times brighter than the walls
   it covers. The Library found the same: "with sigma = density and the air probe at I08's probe
   scale, the math reproduces I08's whiteout on Recharge" (SOLVED.md 1949-1953). The game
   multiplies by values that only exist at run time: `densityFactor` and `indirectLightIntensity`
   (CPU-filled from the block), `pvStaticLightingTint` on the air probe, the air probes' own units
   (a separate DDGI set, not the stlm I08 uses), and the global `ecInscatterScale`
   (`cbEngineConstants`, one value for every map). The dump shows no per-level word that could
   shrink Recharge's: +0x40, +0x44, +0x6C are all 1 there. **Measured from footage instead (section
   3b): the game's air light is about 1 % of I08's (`HAZE_AIR_FOOTAGE` = 0.01); this was the remaining
   grey lift with distance in the Batteries.**
2. **The tan came from the camera-cell fallback (fixed in ce43e18b).** With f991182d every midpoint
   in a buried cell or outside the regions took the camera cell's color, and at the Bridge that cell
   is orange (lamps and sun bounce): whole stretches of wall got the full tan, with hard edges where
   the fallback started. The probes' own color still varies across the map (yellow near the
   skylight, grey in dark corners), which is right; its strength is cause 1.
3. **The natural ramp was half-read, now fixed (797ecec0).** It gates the natural term (skipped
   where the ramp is 0: Recharge's first 5 u) and lerps color1 -> color2; I08 only lerped. A first
   reading that it scales the term (2602daa0) was wrong and is corrected; the DXIL lines are cited in
   `hazeScatter`.

What is NOT the cause: the highlight ceiling (it only darkens), the sun's volumetric term on
Recharge (sun intensity 0.01), the shadow frustum (fixed over the play box, not the camera).

## 3. The model the renderer should draw

Per pixel at view depth z (u), surface color C, camera-relative point p(t) along the ray:

Volumetric fog (CONFIRMED form, from the DXIL; INFERRED constants marked):

    sigma(t)   = density x saturate(outMin + (n - inMin)/(inMax - inMin) x (outMax - outMin))   [n: CPU noise; mean 0.5 INFERRED]
    r_n(t)     = naturalNear + (naturalFar - naturalNear) x saturate((t - natRangeNear) / (natRangeFar - natRangeNear))
    natural(t) = [r_n(t) > 0] x lerp(color1, color2, r_n(t)) x (ambient + indirect x air(p(t)) + sun x sunVis(p(t)) x pvSun)
    r_l(t)     = same form over the local ramp
    local(t)   = color2 x lightIntensity x r_l(t) x sum over lights of color x fogI x window^2 x 1/d^2 x shadow
    S          = integral from near to min(z, far) of (natural + local)(t) x sigma x exp(-integral sigma) dt
    T          = exp(-integral of sigma from near to min(z, far))
    fade f     = saturate((startFade - d) / fadeRange), d = (z - near) / (far - near)
    out        = C x lerp(T, 1, f) + S x (1 - f) x ecInscatterScale                  [ecInscatterScale: GPU capture]

`air(p)`: the air-probe irradiance, trilinear over 8 probes, x `pvStaticLightingTint`, no 1/pi
(CONFIRMED form; I08 uses the stlm probes x bakedIntensity / pi: STAND-IN until the capture).

### 3b. The air light's scale, measured from footage (2026-11-24)

The game's air term is `(air probes x pvStaticLightingTint + sky ambient cube along the view ray x
uncovered) x indirectLightIntensity + ambientIntensity` (262d576b 3760-3833, CONFIRMED). None of the four
fog programs (7002eaff, 262d576b, 7c94a8b3, 54a97903) holds a pi, 1/(4 pi) or SH basis constant (their
constants: 0, 1e-5, 0.001, 0.05, 1/6 (shadow PCF), 0.5, 1, 2, 7.5, 65535), so the scale is in the
air probes' data and the CPU-filled `densityFactor`, not in any shader. It is measured instead:

- **Frames**: the game, `map_reference\recharge.mp4` at t = 47.0 s (HUD clock 11:22, Batteries under
  the skylight); I08's haze-off export of the same match and camera, `levelup\recharge-map-test_compressed.mp4`
  at t = 38.0 and 38.5 s (one constant offset, 9 s, aligns the two clips; checked again in the Long Hall
  at 78 s / 69 s). The footage match is not in the scratch data, so a free camera at (9.8, -10, 4.0)
  -> (24, -4, 2.6) (Halo axes) stands in for the player's view; it gives the per-pixel radial distance
  (a float render of the same camera). The game and export frames are registered to it by a scale and
  shift fitted on edge correlation (NCC 0.33 to 0.46; parallax left).
- **Statistic**: dark-object lift. Per distance band, blocks of 6 x 6 px whose distance varies less than
  25 %, linear luminance (sRGB decode), the 5 / 10 / 20 % quantile; the fogged image's quantile minus
  the unfogged image's (exposure matched on the 0-5 u band median), in units of the 0-5 u band's 95 %
  (near white). Fog adds S(z) to every pixel at distance z, so the darkest surfaces rise by about S(z).
- **I08's lift at factor k**: from I08's haze-on and haze-off renders of the pose, `T x off + k x (on -
  T x off)` in linear light (at k = 1 it reproduces the real haze-on render's lifts, 0.058 / 0.116 /
  0.053 / 0.101 against 0.059 / 0.118 / 0.056 / 0.100 at 7.7 / 11.4 / 14.4 / 18.7 u).
- **Result**: the game's lift is -0.003 to -0.025 at 5 to 21 u (zero or below, never above); I08 at
  k = 1 lifts 0.05 to 0.14. Least squares over the four bands: k = 0 to 0.01 for every quantile and
  export frame (6 fits); k = 0.03 fits 1.75x worse, 0.0625 2.5x. **`HAZE_AIR_FOOTAGE` = 0.01**
  (`lighting.ts`), one factor on the probe air light for every map.
- **What it means**: on Recharge the game's volumetric fog in-scatters almost nothing from the air
  probes at room distances; the haze is in effect its extinction. The bright shafts under the skylight
  in the footage are the light-ray cones (`licn`, unit U1), not this term.
- **Not settled by this**: the density (sigma) itself. The fit holds sigma at the file's 0.02 per u;
  extinction alone and a lower sigma with a larger k cannot be told apart from one frame, and the
  game's far blocks read a little darker than I08's unfogged ones, which leans to keeping sigma. The
  sky term (uncovered space) keeps its own scale; the Long Hall check covers it.

Height fog (Forge Atmospheric Fog, STAND-IN: the table is CPU-filled and its constants are not on
disk; field roles by cbuffer name, height-fog-table.md):

    start    = Near Falloff (u from the camera; `fog_falloff_start`)
    k(h)     = Offset + exp(-(h - h_cam) / FalloffUp) above the camera, exp(-(h_cam - h) / FalloffDown) below   [`fog_extinction_offset`, `bruneton_falloff_start_up/down`]
    tau      = Intensity x integral over max(0, dist - start) of k(h(t)) dt / DepthScale                         [`old_height_fog_intensity`, `fog_depth_scale`]
    T_h      = exp(-tau)
    L_h      = sky ambient x tint + Inscattering x FakeInscatterTint x sunPhase(view . sun)                      [`inscattering_strenght`, `fake_inscattering_color`]
    sky      = the sky pixels take (1 - T_h at the far plane) x SkyFogIntensity                                   [`fog_sky_contribution`]
    out      = out x T_h + L_h x (1 - T_h), with T_h multiplied into the volumetric T (SOLVED.md 1928)

Every term of the height fog is STAND-IN; its first check is Solitude against
`P:\software\infinite-library\docs\reference\forge-solitude\atmosphere-*.png` and the footage frames
`C:\Users\Jordan\Videos\halo\map_reference\compare\solitude\frames\*-game.png`, and the same equation
must then hold on Empyrean (a129c58d) with no change: one mapping for every map.

Light rays (CONFIRMED from the `licn` shaders, `cones.go` header in `.worktrees\onyx-rays`): a
camera-facing quad per cone, color x intensity x distance fade (near and far) x angle fade, base map
x detail map, additive (src x src alpha), soft depth fade.

## 4. Who is doing what, and the gaps

| agent | branch / worktree | covers | state |
|---|---|---|---|
| this session | `onyx/fog-glitches` | bug A fix, ramp semantics, this plan | committed, unmerged |
| Qwen | `onyx/fog-tints`, `.worktrees\onyx-fog-tints` | sky, sun and inscatter tint picks -> RGB (Go) | in progress, uncommitted |
| Qwen | `onyx/forge-light-rays`, `.worktrees\onyx-forge-rays` | Forge lights' cone fields from the bag (Go) | in progress, uncommitted |
| Neon "rays" (stopped) | `onyx/rays`, `.worktrees\onyx-rays` | level cones decoder + renderer | uncommitted, tests passed |
| Neon "atmosphere" (stopped) | `onyx/atmosphere` | nothing beyond the field table 5a03c709 | idle |
| Neon "look" | `.worktrees\onyx-look` | gobos, holo shaders | unrelated |

Gaps no one holds: the Atmospheric Fog renderer (U4); the in-scatter scale (needs the capture);
lamp fog coverage and shadow (U5); native levels' height
fog (U6); Forge lights' export (blocked on a capture).

## 5. Remaining work, in order

| # | unit | worker | depends on | brief |
|---|---|---|---|---|
| U1 | finish the level light cones from `.worktrees\onyx-rays` | Sonnet | none | `u1-level-light-cones.md` |
| U3 | natural term completeness: ambient, noise-remap mean, view depth for the fade, ramps and window | Qwen | none | `u3-natural-term.md` |
| U4 | Forge Atmospheric Fog (height fog) stand-in | Sonnet (Neon after 9 PM) | Qwen fog-tints for the tint RGB | `u4-atmospheric-fog.md` |
| U5 | lamp fog: the lamps around the camera, not the map's 8 strongest; occlusion | Sonnet | none | `u5-lamp-fog.md` |
| U1b | Forge light cones drawn | Qwen | U1, Qwen forge-light-rays, Forge light export | `u1b-forge-light-cones.md` |
| U6 | native levels' height fog (dwsg Dynamic Fog) decode | Neon after 9 PM | U4's equation | `u6-dwsg-height-fog.md` |

The in-scatter scale (bug B cause 1) is measured from footage (section 3b, `onyx/fog-distance`); a GPU
capture would replace the measurement with the game's own values. U3 is DONE (2026-11-30): the
noise-remap mean (hazeCoverage), ambient and view depth (4adf9dae, from WIP f52c8c08, checked against
the decoder's listings). Also landed since this plan: the fill's indirect / pi (dde29aac), the
terrain density factor (fe172d46) and the terrain heightmap ground layer (94b48291).
U3, U4 and U5 touch `lighting.ts` / `volumetric3d.ts`: run them one after another (U3, then U5, then
U4), each merging the previous into its branch, or expect conflicts. U1 is independent. Briefs live in
`C:\Users\Jordan\AppData\Local\Temp\claude\d5fd62da1b1388f5\8608fa1e-c108-481a-8ba5-ac4ec70a5128\scratchpad\fog-lead\briefs\`.

## 6. What only Jordan can do

1. **One RenderDoc capture of Halo Infinite on Recharge** (a frame in the Bridge or Control Room),
   reading `cbVolumetricFogConstants` (`densityFactor`, `indirectLightIntensity`, `ambientIntensity`,
   `color0/1`), `cbEngineConstants.ecInscatterScale`, `pvStaticLightingTint` and one air-probe texel.
   That would replace the footage measurement (section 3b, `HAZE_AIR_FOOTAGE`) with the game's own
   values and split the measured product into density and air-probe scale. Optional now.
2. **One Forge edit on Solitude**: give a point light and a spot light distinct round values (range
   37, brightness 3.3, fog intensity 0.7, angles 61/13, source size 4.4), save the variant, capture
   the page with the position showing. That pins the light bag for the Forge light export.

## 7. Addendum: surface brightness, exposure and the skylight bloom (2026-11-24, `onyx/exposure`)

Jordan's report (Recharge, Batteries): in the game the room is dark and only the shaft under the
skylight is lit; the glass blows out to white and the clouds show only when the camera looks away.
Ours is evenly bright, and the skylight shows the sky plainly with weak bloom.

**Frames.** Game: `map_reference\recharge.mp4` at 47.0 s (clock 11:22, Batteries) and 78 s (10:52,
Long Hall). Ours: Jordan's onyx app (the build running before 7:00 PM, whose GLBs carried the onyx
extras; settings: level exposure, level grade, level bloom, haze, volumetric and sky light on, FOV
108) on the same match (1ed01f55), first person, film frames 1536 and 2450, read over CDP 9333 and
registered on the game frame by scale and shift (NCC 0.45 and 0.20). Luminance is display-linear
(sRGB decode), 8 x 8 px blocks, the HUD and weapon masked; no tone curve is inverted.

**Caveat.** The exe in `dist` at 7:00 PM was packaged from the public-main checkout (Go buildinfo
`vcs.revision=2b783f4a`, modified): its map exporter lacks the onyx decoders, so any GLB it exports
(light lists, `levelupFog`, `levelupCameraFX`, material flags, lightmap scales) is suspect. Nothing
below was measured on GLBs exported by it; decoded values come from the worktree's Go code
(scratch probe `zz_exposure_gamefiles_test.go`, not committed).

### 7a. Surface brightness

| quantile of block luminance | ours | game | ours / game |
|---|---|---|---|
| Batteries p10 / p25 / p50 | 0.020 / 0.040 / 0.105 | 0.006 / 0.016 / 0.044 | 3.4 / 2.5 / 2.4 |
| Batteries p75 / p90 / p97 | 0.26 / 0.54 / 0.86 | 0.23 / 0.48 / 0.76 | 1.1 / 1.1 / 1.1 |

Matched blocks binned by our luminance: the game is 0.38 to 0.57 of ours over the darker six eighths,
0.67 to 0.82 over the brightest two. **Measured: our shadowed and mid surfaces are 1.8 to 2.6 times
the game's (about 1.2 stops); the sunlit and sky pixels are within 1.1 to 1.5 times.** The range
from the median to p97 is 8 x in ours and 17 x in the game. Long Hall (registration poor, NCC 0.20,
and its windows draw opaque, see 7d): mids 2 to 8 times the game's, the darkest blocks darker.

Where it comes from (CONFIRMED in code unless marked):

1. **Two light scales tuned for a different tone map.** `BAKED_INTENSITY = 2.5 pi`, `SUN_INTENSITY =
   3.2` and `EXPOSURE = 1.15` (`lighting.ts` 46-57) were tuned so that the frame's median matched the
   game's captures under three's ACES at 1.15 ("0.23 against 0.21"). With the level exposure and
   grade on (Jordan's settings), `applyExposure` (`lighting.ts` 789-793) sets the exposure to
   2^stops = 2 (Recharge's `cfxs` exposure is +1) and the game grade replaces ACES with the game's
   knee tone map, linear up to 4 (`gameTonemap3d.ts` `DEFAULT_PRE_GRADE`), and the LUT. The same
   view-unit light then goes through 1.74 times the exposure and no ACES toe: the mids rise by about
   the measured factor. The median match it was tuned on held only under ACES 1.15.
2. **The sun-to-indirect balance is not the game's** (INFERRED; the units need one check). The game
   declares Recharge's sun at 9 (`levelupSun.intensity`); the view draws it at 3.2 (`ciel3d.ts`
   `intensiteSoleil` normalizes every daylight map to full strength), while the probes stay in game
   units times 2.5 pi. If the game's sun and its static light enter the same Lambert term, the game's
   sun is 9 per unit of baked irradiance and ours about 0.4 (3.2 against 2.5 pi), so the indirect
   stands about 20 times too strong against the sun. That is the shape measured: shadows too bright,
   the sun pool barely above them. The check is the forward shader's sun and static-lighting terms
   (`pvSunIntensity`, `pvStaticLightingTint`) in one DXC listing: whether both carry 1/pi.
3. Not decoded and unused (no value we ignore was found in the stack for the surfaces themselves):
   `pvStaticLightingTint` (per-view, CPU-filled: not on disk); the `cfxs` self-illumination scale
   (+0x178, 1 on Recharge, exported, matches).

### 7b. Auto exposure

Recharge's `cfxs` 1a6b8b19 exposure block (decoded by `exposition.go`, CONFIRMED by the probe):
flags 0x50 (bit 4 "fixed" and bit 6; "auto-adjust target", bit 2, clear), exposure +1, maximum change
0.005, blend speed 0.05, minimum -5, maximum +5, auto-exposure screen luminance 0.1, offset 0, sky
offset 0. The auto-exposure block at +0x38 has flags 0x0003, "use default": its values come from the
globals' default `cfxs` (0000005d). The GLB exports only exposure, offset, min, max and the auto
target bit (`extrasExposition`); max change, blend speed, screen luminance and sky offset are decoded
and dropped.

- Does the game adapt? INFERRED yes: Jordan sees the clouds only when not looking at the glass, and
  the block carries a target luminance, bounds of +-5 stops and a blend speed. Against it, all 33
  `cfxs` set "fixed" (census), whose meaning is not decoded. Settling it: measure a fixed surface's
  luminance across footage frames as the skylight enters and leaves the view (the 44 to 49 s pan).
- Do we adapt? No (CONFIRMED): `toneMappingExposure` is fixed per map (`applyExposure`); the
  metered highlight ceiling (`highlightCeiling3d`) only darkens, and is off under the game grade
  (`postFx3d.ts` 303).

### 7c. The skylight bloom

The game's bloom (`gameBloom3d.ts`, from the `cfxs` blocks; Recharge: highlight 0.1, threshold 1
"stored", intensity 1, layers 0.3 / 0.5 / 0.7, tint white) extracts `0.1 x (m - 1) / m x c` from
every pixel whose brightest channel m passes 1 in **game units after exposure**. The port says so:
"NOT CALIBRATED HERE: the view's light is its own ... not the game's exposed radiance". Our sky is
compressed to the scene's scale on purpose (`ciel3d.ts` `SKY_EXPOSURE = 0.3`, `CLOUD_GLOW = 0.95`),
so through the glass it reaches about 2 after exposure and the extraction keeps about 5 % of it; a
sky of tens of game units keeps nearly 10 % of a value 10 to 50 times larger, spread by layers that
sum to 1.5: the white-out. CONFIRMED: the threshold arithmetic and the sky compression; INFERRED:
the game's sky radiance in its own units (the sky's own intensity, not read). Exposure adaptation
adds to it in the game (7b). Whether the skylight is glass at all is the seeThrough question (7d).

### 7d. Ranked fixes

| # | fix | files and fields | owner |
|---|---|---|---|
| 1 | One light scale in game units when the level exposure and grade are on: the sun at `levelupSun.intensity` in the game's convention, the probes and lamps without the 2.5 pi tuning, the sky at its own radiance (no `SKY_EXPOSURE` compression), so exposure 2^stops, the knee tone map, the LUT and the bloom threshold all see the game's numbers | `lighting.ts` `BAKED_INTENSITY`, `SUN_INTENSITY`, `applyExposure`; `ciel3d.ts` `intensiteSoleil`, `bakedLightScale`, `SKY_EXPOSURE`, `CLOUD_GLOW`; `gameBloom3d.ts` | needs one decode first (the 1/pi convention of the sun and static terms in a forward shader listing: Sonnet or Neon), then a bounded unit (Sonnet), checked on these two matched frames |
| 2 | Export the dropped exposure fields (max change, blend speed, screen luminance, sky offset) and resolve the "use default" auto-exposure block against `cfxs` 0000005d | `himap/exposition.go` `extrasExposition`, `ReglagesExposition`; BuildFormat bump (ask for a number) | bounded (Qwen) |
| 3 | Auto exposure: meter the frame and blend toward the target within the bounds | new pass beside `highlightMeter3d.ts`; `lighting.ts` `applyExposure` | needs decoding (the game's exposure compute pass and the "fixed" bit) and a footage measurement (7b) before code |
| 4 | Skylight glass and Long Hall windows drawn as glass | the seeThrough decision (next task) | after #1; it changes what the bloom sees |
| stopgap | A measured exposure trim under the game grade, about -1.2 stops from 7a | `lighting.ts` `applyExposure` | not recommended: the data has the values (#1); it would only move the median, not the sun-to-shadow balance |

No fix here is both small and clearly correct, so none is implemented on this branch: #1 changes
every map's light and needs the convention check, and #2 needs a BuildFormat number.
