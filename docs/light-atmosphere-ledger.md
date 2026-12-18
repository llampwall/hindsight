# Light & Atmosphere ledger (onyx)

One row per field of Forge's Light & Atmosphere panel and the native level data behind it: where
the game keeps it, whether onyx decodes it, exports it to the map GLB, and draws it. Started
2026-11-29 after Jordan found that the Forge fields decoded since 2026-11-23/25 were never drawn and
no list said so. Keep it current: a field moves to SOLVED only when the viewer draws it from the
data (file:line) and it was seen live.

Sources:
- Forge override: `third_party/files-reader/mapvar/mapvar.go` (Light & Atmosphere, root[1][39];
  CONFIRMED against Forge's panel on Solitude, test `lighting_atmosphere_test.go`), exported by
  `third_party/map-images/himap/forge_lighting.go` `extrasAtmosphereForge` as GLB extras
  `levelupForgeLighting` (test `atmosphere_forge_test.go`).
- Override bits (branch fix/forge-override-bits, unmerged and unseen): every "Forge override"
  column below applies only when the variant sets that field's override bit (fields 11/12,
  `mapvar.OverrideBits`; Library `forge-schema.md` bit table, CONFIRMED). A clear bit publishes
  nothing and the canvas value stays; an absent value reads 0 only when its bit is set.
- Native level: dwsg (Dynamic World State) and fogg tags. Offsets and per-map values live in the
  Library (read-only here): `docs/research/dwsg-sky-atmosphere.md`, `look-misfit-layouts.md`,
  `sun-direction-per-map.md`, `sun-intensity-fill.md`, `cfxs-exposure-per-map.md`. onyx decodes
  dwsg Dynamic Suns (`himap/soleil.go`) and the volumetric fog (`himap/brouillard.go`) only.
- "Drawn": a non-test file under `web/src` reads the value and the renderer uses it.

Status words: SOLVED (drawn from data), OPEN (with what closes it).

## Sun

| Field | Native source | Forge override | Decoded | Exported | Drawn | Status |
|---|---|---|---|---|---|---|
| Sun yaw / pitch | dwsg Dynamic Suns (soleil.go) | mvar root[1][39] sun (mapmesh `targetSun`, mapmesh.go:756) | yes | `levelupSun`, `levelupBakedSun` | probes3d.ts:143 `sunAngles`, :157 `bakedSunOf` | SOLVED (de2c64b0, cc828e15 / 3c4a4af3; TODO "Sun direction") |
| Hour angle, season | dwsg +0x20, +0x2C | none | yes | folded into the direction | as above | SOLVED |
| Sun intensity | dwsg Dynamic Suns | mvar sun intensity | yes | `levelupSun` | ciel3d.ts:28 `sunIntensityOf` | SOLVED in game units (6bc4a85c). Data gap: values not yet read for Highpower, Breaker, Forest, Ridgeline (closes: run the Library probe) |
| Sun color | dwsg Dynamic Suns | mvar sun color (forg palette) | yes | `levelupSun` | ciel3d.ts:47 `sunColorOf` | SOLVED |
| Sun Light Color (Dynamic Atmosphere) | dwsg +0x150..+0x158 | none | no | no | no | ANSWERED (Library forge-sky-atmosphere.md section 1, sky-source.md): feeds only the sky pass's disc/aureole programs (`01d297dc`, `f0570faf`); no lit-surface program (forward opaque, deferred sun, probe pass, deferred lights) reads any Dynamic Atmosphere field. The surface sun term is the separate Dynamic Suns record (dwsg +0x54) x intensity x 2^EV, already decoded and drawn above. OPEN: decode and export +0x150 for the sky disc/aureole draw itself (not yet in `atmosphere3d.ts`) |

## Light bounce and sky light (surface ambient)

| Field | Native source | Forge override | Decoded | Exported | Drawn | Status |
|---|---|---|---|---|---|---|
| Light Bounce intensity | dwsg +0x78 "Static Tint Intensity" | `BounceIntensity` | Forge only | `levelupForgeLighting.lightBounce.intensity` | yes: `bakedLight.ts:133` `pvStaticLightingTint`, `bakedLightShader.ts:852-853` `uStaticTint` multiplies the baked-probe bounce term | ANSWERED, CONFIRMED (Library indirect-scale.md line 229-230, 2168, 2324-2335): `pvStaticLightingTint` = canvas Static Tint x Light Bounce Intensity, multiplied into the baked-probe bounce after the trilinear probe blend, min(macroAO, cav) and (1-F_env)/albedo. Code already matches this on native/Forge alike; still OPEN: decode +0x78/+0x6C natively (native maps still take Forge-only values) |
| Light Bounce tint | dwsg +0x6C..+0x74 "Static Tint" | none in mapvar | no | no | yes (same code as above, folded into `uStaticTint`) | ANSWERED, same tie as above (indirect-scale.md); OPEN: native decode of +0x6C..+0x74 |
| Sky Light intensity | dwsg +0xC4 (CONFIRMED: Recharge 2.20 = Forge panel). Term (DXIL, Library sky-consumer.md): skyAmbient(N) x skyTint x skyIntensity x skyVis; skyVis = lerp(0.3 + 0.2 N.z, raw^2 x skyDepthScalar, masterScalar), raw = the probe region's r8 texture (stlm rank debuts[i]+1), masterScalar a runtime distance fade (1 INFERRED) | `SkyLightIntensity` | Forge only | `skyLight.intensity` | yes: `bakedLightShader.ts:852` `sky = bakedSkyAmbient(n) * uSkyTint * vis * uTermSky` draws the sky term from decoded sky colors and tint, replacing the old fitted `SKY_FILL_SHARE` constant | ANSWERED, CONFIRMED (Library indirect-scale.md line 2351-2356): sky term = skyAmbient(N) [5 Dynamic Sky band colors] x pvSkyTint (+0x7C..+0x84 tint x +0xC4 intensity scalar) x skyVis (probe sky visibility), added 1:1 to the probe bounce output with no gain k. Code already matches this formula exactly. OPEN: decode +0xC4 natively (native maps still take Forge-only values) |
| Directional sky light | dwsg +0x88..+0xC0 (five RGB, +Z,+X,-X,+Y,-Y; CONFIRMED tag to cbuffer; -Z = 0.5 x +Z, CONFIRMED in DXIL; Recharge all (1,1,1), CONFIRMED) | `m_skyDirectionalTint` fields 7/21 (six picks, bit 7; list index 0 +Z, 1 -Z unused, 2 +X, 3 -X, 4 -Y, 5 +Y, exe 0x142ca9d4c, CONFIRMED 2026-12-04) | yes (native `himap/ciel_dwsg.go`; Forge picks fix/look-audit) | `levelupSky.skyColors`; Forge `levelupForgeLighting.skyLight.directionalRgb` (fsky1) | bakedLight.ts `readSkyLight`, bakedLightShader.ts `bakedSkyAmbient` | Drawn from data (fix/look-audit, unseen). Solitude, Origin, Vacancy set bit 7 with all six picks "no color" (canvas kept); Fortress (0d1c9255) sets +Y to object color 79 |
| Sky Light tint | dwsg +0x7C..+0x84 "Sky Tint" (DWS 0x56; Recharge 0.217, 0.338, 0.357) | `m_skyTint` fields 6/20 (bit 6, thunk 0x1423906d4) | yes (Forge pick fix/look-audit) | `levelupSky.skyTint`; Forge `skyLight.tintRgb` (fsky1) | bakedLight.ts `readSkyLight` (pvSkyTint = tint x Sky Light intensity) | Drawn from data (fix/look-audit, unseen). Origin and Vacancy pick object color 104 (0.652, 0.465, 0.267) over the canvas grey 0.847; Fortress object 111; Solitude none |
| Probe factor k (gain on the stlm probe bounce) | none found: no CPU fill or shader constant multiplies the probe by more than 1 (Library SOLVED.md "where k = 2-3 comes from", OPEN). MEASURED-FROM-IMAGE: k = 2.0 (1.5 to 2.5) on the decoded SDR chain (200 nits, psSdrGamma 1/1.3), 3.0 at 100 nits gamma 1 (Library indirect-scale.md Round 4, one shipped Live Fire frame) | none | n/a (a measurement, not a field) | n/a | bakedLightShader.ts `PROBE_GAIN` (2.0, the decoded SDR chain this view's game grade runs, postFx3d.ts `PAPER_WHITE_NITS`/`SDR_GAMMA`), uniform `uProbeGain` on the probe bounce only (not the sky term, not the haze's air probes), map and characters alike, before the CVW multipliers (feat/cvw-direct). Native maps only since fix/forge-probe-gain: a Forge map whose probes are its own lightprobes.blob (GLB `asset.extras.forgeProbes`) takes `PROBE_GAIN_FORGE` 1.0 (the Forge bake writes texels at exposure 1 as irradiance / pi, the run-time unit; Library indirect-scale.md "Forge maps" section 5, CONFIRMED for the bake chain, blob loader INFERRED) | DECODED 2026-12-18, contradicts the drawn 2.0 (Library indirect-scale.md "The game's probe gain, every factor, per map", SOLVED.md k item): the game's gain on the baked-probe bounce is 1 x pvStaticLightingTint, which is 1.0 on Live Fire and Recharge. Chain: texel x pvStaticLightingTint x masterScalar x probeDepthScalar x bounceScalar, then AO, (1 - F_env), albedo and pvExposure; within 50 u of the camera every factor before AO reads 1 on both maps. The fitted 2.0 was measured through a cfxs LUT the game never samples; through the game's own display chain the same frames give 1.16 (Live Fire) and 0.9 (Recharge). Firmness: CONFIRMED in all 8 programs (Library probe-scale.md 8, indirect-scale.md item 1, `libtool dxslice`: a def-use slice from the irradiance sample to the output stores; five are the half-res first pass, one the composite, which applies no tint because the texel already carries it). NOT CHANGED in code: `PROBE_GAIN` stays 2.0 until a before/after against a real reference; if 1.0 looks too dark, the cause is elsewhere in the chain (exposure, the display curve), not this gain. Recharge's surface-dependent shade gap is separate and does not move with k: at k = 1 three surfaces read low (Batteries upper wall 0.84, overhang wall 0.87, cylinder panel 0.87) and four read 0.98 to 1.09; the probe chain, a hidden AO term, the ramps, the blend, CVW and the texture format are ruled out, and the missing term is unnamed (Library indirect-scale.md item 5). Forge: data value 1 drawn (unseen) |
| First-person rig base light (Forge) | the variant's lightprobes.blob through the same probe pass at about the eye; Solitude 0.05 to 0.08 luminance near South Alley; static tint (1, 0.947, 0.807); sky x 0.847 x 5 x depth 0.5; CVW x1.5; CVW direct 0 (color 0) (Library indirect-scale.md "Forge maps" section 1, CONFIRMED tag values; blob loader INFERRED) | Light Bounce, Sky Light | yes | lightprobes.blob regions, `levelupSky` | painted rig copies via `BakedLight.apply` (`rigPaint3d.ts:216-221`), true world position, shared static tint, sky tint and ramps, k, CVW x1.5 (fix/cvw-forge) | OPEN: not seen; unpainted rig materials get no baked graft (TODO) |
| Forge sky color (`ciel.forge.color`) | n/a (Forge variant) | Forge sky color pick | yes | `ciel.forge` | ciel3d.ts:53, replayScene3d.ts:981 (only with the drawer's "Level sky light", off by default) | OPEN: decide its role once the sky term is wired (a sky color, not the Sky Light intensity) |
| GTAO radius | engine setting `OuterWorldRadius` 0.177 u, inner 0 (registration `0x140196d60`, cbGroundTruthAOConstants @208; not cfxs: the cfxs +0x034/+0x03C rows were wrong). Library indirect-scale.md "What darkens shade", CONFIRMED | none | n/a (engine constant) | n/a | postFx3d.ts `GTAO_OUTER_WORLD_RADIUS`, `updateGtaoMaterial` (fix/ao-indirect-only) | Drawn from data (unseen) |
| GTAO intensity | `finalIntensity` (cbGTAOTemporalFilterConstants @80) = 3 / layers x 0.75 x `gtaoqN_intensityMultiplier`; layers = clamp(hierarchyDepth - skipLayers, 1, hierarchyDepth) = 3 at every quality; multiplier 1.35 / 1.35 / 1.0 / 0.9 for AO Low / Medium / High / Ultra (gfpd db7eb270 presets, `0x1408d9db8`), so 1.0125 / 1.0125 / 0.75 / 0.675; applied as pow(ao, finalIntensity) by the temporal filter (08675a6a 397-401). Engine default gtao_quality 2 (High). Library indirect-scale.md "GTAO intensity and the sun's AO", CONFIRMED | none | n/a (engine constants) | n/a | indirectAo3d.ts `GTAO_FINAL_INTENSITY` (High 0.75: the viewer has no AO quality tiers), WRITE_FRAGMENT pow(ao, uExponent), postFx3d.ts store call (fix/ao-indirect-only) | Drawn from data (unseen). Jordan's own PC runs AO Low (1.0125); Low's skipped final blur is not modeled |
| AO placement (material AO with GTAO) | e3685f08: ao = min(Target2.y layer occlusion x macro, SSAO, cavityAO) on the indirect light only (6424-6435, 6636), CONFIRMED | none | layer occlusion yes (control G); macro occlusion and cavity no | layer occlusion only | layeredMaterial.ts LAYER_INJECTIONS (`MATERIAL_AO`, albedo no longer occluded), indirectAo3d.ts AO_APPLY / `indirectOcclusion` (fix/ao-indirect-only) | Drawn from data (unseen). OPEN: macro_occlusion_intensity and the macro cavity term are not exported |
| AO on the direct lights | each light x lerp(cav, min(macroAO, GTAO, cav), pvAoParams w) x micro-shadow sat(2 cav^2 - 1 + N.L), on diffuse and specular; w sun 0.15, spot 0.5, omni 1.0 (constructor `0x14092a868`; 7ef7bccd sun 4165, 4244-4263, spot 2714-2716, omni 1945-1947; forward f4a173c7 sun 3394-3479, 3500, 3533), CONFIRMED | none | weights yes (constants); cavity no | n/a | indirectAo3d.ts DIRECT_AO_HEAD (sun: getDirectionalLightInfo wrapped, `aoLightWeight`), clusteredLightShader.ts LAMP_APPLY `lampAo` (fix/ao-indirect-only); cav = 1, so the micro-shadow is 1 where the light reaches | Drawn from data (unseen). OPEN: cavity not exported; foliage class remap 0.5 + 0.5 ao (7ef7bccd 4247-4250) not drawn |
| Specular occlusion | sat(ao - 1 + pow(sat(N.V) + ao, exp2(-1 - 16 r))) on the reflections (e3685f08 6637-6648; 28297e68 L788-L870), CONFIRMED | none | n/a (formula) | n/a | indirectAo3d.ts `indirectOcclusion` on `radiance` (fix/ao-indirect-only) | Drawn from data (unseen) |

## CVW Light Controls (character and first-person light)

dwsg root +0x17B0 (Z-15 "CVW Light Controls"; the exe's fill of cbCVWLightingControls, Library
probe-fill.md Round 5 section 4). Read by `himap/cvw_dwsg.go`, exported as `levelupSky.cvw`
(BuildFormat 99), offsets CONFIRMED on Live Fire's raw bytes (`TestCvwDwsgLiveFire`).

| Field | Native source | Forge override | Decoded | Exported | Drawn | Status |
|---|---|---|---|---|---|---|
| CVW Enabled, Enabled For First Person Objects | +0x17B4, +0x17B8 (Live Fire 1, 1) | none | yes | `cvw.enabled`, `cvw.firstPerson` | bakedLightShader.ts `bakedCvw` (the gBufferMask, `uCvwAmount.w`) | OPEN: drawn on the first-person rig (`rigPaint3d`, bits 0 and 1, INFERRED) and on third-person players and corpses (bit 0, INFERRED, `spartan3d.copySpartan`, nit-shields); not yet seen live. Not flagged: third-person held weapons (also on the mask path, Library indirect-scale.md Round 3 section 4) |
| Sky scalar, bounce scalar, indirect near/far distance, near/far amount, bounce shaping | +0x17EC..+0x1804 (Live Fire 1.5, 1.5, 5, 30, 3, 15, 0.98) | none | yes | `cvw.skyScalar` .. `cvw.bounceShaping` | bakedLightShader.ts `bakedCvw` (e3685f08 DXIL 6491-6536); equal near/far distances give the far amount (`cvwRcp`, `CVW_RCP_EQUAL`: the fill's unguarded 1 / (far - near) at 0x1408e4d91 is +inf, CONFIRMED; saturate(+inf) = 1 INFERRED), so every Forge canvas (fo*, 0 / 0, amounts 0 / 1, scalars 1.5, shaping 0) draws x1.5 on bounce and sky (fix/cvw-forge; was x1.0, the near amount) | OPEN: as above |
| Light direction, light color, direct intensity (and first person), direct near/far distance and amount | +0x17BC..+0x17E8 (Live Fire (0,0,1), (0.39, 0.49, 0.70), 1, FP 0.03, 5/30, 0.2/1.5) | none | yes | `cvw.lightDirection` .. `cvw.directFarAmount` | bakedLight.ts `readCvwDirect` (amounts = Direct Light Intensity x Near/Far Amount, the CPU fill 0x1408e4c64), bakedLightShader.ts `CVW_DIRECT_APPLY` / `bakedCvwDirectStrength` (uniforms `uCvwDirectDir/Color/Ramp`): the ordinary-material branch of 9f9792d4:2504-2665 (N.L Burley diffuse x (1 - r/3) x (1 - F.a), the game lobe specular, material occlusion Q, no shadow) on parts whose bits pass the indirect half's mask; FP 0.03 flat on the rig, the 5..30 u ramp on players (feat/cvw-direct) | OPEN: not seen live. INFERRED: the ordinary branch for every flagged material (which of 9f9792d4 / 78ba01f6 / 0149ffc2 / 502318c2 / 09667375 an armor or weapon dispatches is not pinned), the tag-to-CPU-mirror mapping through the 0x48 shift, q = three's aoMap or 1, pvShaderDebugValues.y = 0. Third-person held weapons carry no bits, so get neither half |
| Multiplayer team override | +0x1808 u16 (Only Friends / Only Foes; Live Fire 0) | none | yes | `cvw.teamOverride` | `bakedLightShader.playerCvwFlags`, `spartan3d.syncSpartanCvw` (nit-shields) | OPEN: drawn with the page's allegiance as the viewer's team (`pvTeamIndex`, INFERRED); a corpse under an override keeps bit 0 cleared |
| Who on the first-person rig takes the baked light and CVW | the game lights every first-person pixel in the deferred probe pass (Library indirect-scale.md Round 3 section 4, "Forge maps" section 1) | none | n/a | n/a | `rigPaint3d.ts` RigPaint3d.apply: painted parts (`armorMaterial` copy) and, since fix/rig-unpainted-light, every unpainted lit standard part (`needsBakedCopy`: textured parts, every part without an outfit; `bakedRigCopy` = `copyPerProbe` + `BakedLight.apply` + bits 3), linked by `compileLate` (and the camo and level-reflection variants) before the swap | OPEN: not seen; energy fields and non-standard materials (lenses, basic glows, counters) stay unbaked by design |

## Sky rendering (the drawn sky, not surface light)

| Field | Native source | Forge override | Decoded | Exported | Drawn | Status |
|---|---|---|---|---|---|---|
| Sky intensity | dwsg Dynamic Atmosphere Rayleigh Scale +0x17C (identity CONFIRMED by value 2026-12-02: Fortress's panel 40 = fo09_academy's +0x17C 40, with the three fields below) | `SkyIntensity` | yes | `levelupSky.atmosphere.rayleighScale`, `skyRendering.skyIntensity` | atmosphere3d.ts `FORGE_SKY_RENDERING` over `atmosphereOf` (fix/origin-sun) | OPEN: not yet seen live (Origin 22 over fo08_wetland 35.68; Outlook 0 over fo13_frost 100 turns its sky layer off). A published 0 is applied since fix/look-audit 083b95cf (it was skipped; with fbits1 it means its bit is set) |
| Sun intensity (sky) | dwsg Mie Scale +0x180 (as above; Fortress 10 = 10) | `SkySunIntensity` | yes | `atmosphere.mieScale`, `skyRendering.sunIntensity` | as above | OPEN: as above (Origin 0.43 over 18) |
| Sky tint, sky tint intensity | dwsg Rayleigh Tint +0x188..+0x190, Rayleigh Tint Strength +0x184 (strength CONFIRMED as above, Fortress 1.15 = 1.15) | `SkyTint` (resolved `skyTintRgb`), `SkyTintIntensity` | yes | `atmosphere.rayleighMultTint*`, `skyRendering.skyTint*` | strength: as above; the tint color draws the dwsg's | OPEN: the pick's color against the dwsg tint is not tied (Fortress's pick, object palette 55 (0.426, 0.694, 0.797), is not its canvas's (0.223, 0.392, 0.716) though its strengths are) |
| Sun tint, sun tint intensity | dwsg Mie Tint +0x1A8..+0x1B0, Mie Tint Strength +0x1A4 (strength CONFIRMED as above, Fortress 0.75 = 0.75) | `SunTint` (resolved `sunTintRgb`), `SunTintIntensity` | yes | `atmosphere.mieMultTint*`, `skyRendering.sunTint*` | strength: as above; the tint color draws the dwsg's | OPEN: as the sky tint (Origin 2.25 over 0.15; its pick, object palette 95, is not resolved for tints) |
| Sun disk size | dwsg +0x168 | none | no | no | no | OPEN (minor): 1.5 on 30 of 33 maps |

## Atmospheric fog (height fog table and fake in-scattering)

| Field | Native source | Forge override | Decoded | Exported | Drawn | Status |
|---|---|---|---|---|---|---|
| Offset | NO native tag (CONFIRMED negative, Library native-fog-sky-sources.md): engine defaults on native maps = Recharge's panel (offset 0, near falloff 100, intensity 0, depth scale 120, falloff up/down 1/1, sky fog 10, inscattering 1); Forge maps override | `FogOffset` | Forge only | `atmosphericFog.offset` | no | OPEN: draw the game's height-fog table (Library height-fog-table.md) from the engine defaults, the Forge override on Forge maps |
| Near falloff | as above | `FogNearFalloff` | Forge only | `atmosphericFog.nearFalloff` | no | OPEN: as above |
| Intensity | as above | `FogIntensity` | Forge only | `atmosphericFog.intensity` | no | OPEN: as above |
| Depth scale | as above | `FogDepthScale` | Forge only | `atmosphericFog.depthScale` | no | OPEN: as above |
| Falloff up, falloff down | as above | `FogFalloffUp`, `FogFalloffDown` | Forge only | `atmosphericFog.falloffUp/Down` | no | OPEN: as above |
| Sky fog intensity | as above | `SkyFogIntensity` | Forge only | `atmosphericFog.skyFogIntensity` | no | OPEN: as above |
| Inscattering, inscatter tint | as above | `FogInscatter`, `InscatterTint` (resolved `inscatterTintRgb`) | Forge only | `atmosphericFog.inscattering`, `inscatterTint*` | no | OPEN: as above |
| Atmosphere density, ozone, aerosol, Rayleigh/Mie scale, Rayleigh tint and strength | dwsg Dynamic Atmosphere +0x16C..+0x190 | none in mapvar | no | no | no | OPEN: needs its consumer (sky dome scattering or the fog), then decode |

## Volumetric fog (haze)

| Field | Native source | Forge override | Decoded | Exported | Drawn | Status |
|---|---|---|---|---|---|---|
| Enabled, density, near, far | fogg volumetric, replaced field by field by dwsg (brouillard.go) | `Volumetric*` (`Brouillard.AppliqueForge`, brouillard.go:99) | yes | `levelupFog` | lighting.ts:145 `levelFogOf`, volumetric3d.ts (with the drawer's "Level haze") | SOLVED (drawn from data); the look is still being judged (TODO "Haze") |
| Colors, ramps, near fade, in-scatter scale (dwsg +0x40) | fogg / dwsg volumetric | colors: `m_volumetricFogColor` fields 15/22 (bit 22; one pick sets both, thunk 0x1423907e6) | yes (Forge color fix/look-audit) | `levelupFog` (Forge color through `Brouillard.AppliqueForge`, fsky1) | lighting.ts:160-169 | SOLVED (in-scatter scale 0.25 on 7 BTB/large maps, 1 elsewhere); Forge color drawn from data, unseen (Fortress object 111) |
| Indirect intensity (+0x20) | fogg / dwsg volumetric | none | yes | `levelupFog.indirectIntensity` | lighting.ts `fogIndirect` (/ pi, the fill 0x1406597aa) | SOLVED (dde29aac) |
| Ambient intensity (+0x28) | fogg / dwsg volumetric | none | yes | `levelupFog.ambientIntensity` | lighting.ts `hazeAmbientScale`, both drawers (1:1, untinted) | SOLVED (4adf9dae; Breaker 0) |
| Noise remap (+0x5C..+0x68) | fogg / dwsg volumetric | none | yes | `levelupFog.noiseRemap` | lighting.ts `hazeCoverage` (the remap's mean over the noise histogram) | SOLVED as a mean; the noise pattern is not drawn |
| Terrain density (flags bit 1, +0x44..+0x50) and the terrain under it | fogg / dwsg volumetric; the scenario's first `rtrn` | none | yes (`brouillard.go`, `terrain_hauteurs.go`) | `levelupFog.terrainFog` (+ `.heights`) | lighting.ts `terrainFogFactor`, volumetric3d.ts `terrainFactor` per sample | SOLVED (fe172d46, 94b48291); seen on Breaker; Frigate Base under the heightmap takes 1 (TODO) |
| Window and fade geometry | cbVolumetricFogConstants near/far, composite fade | none | n/a | n/a | view depth for the window and fade, ray distance for the ramps, ray length for extinction | SOLVED (4adf9dae) |
| Ground fog, sky fog (enabled, camera-relative, base, height, thickness, falloff end, color, intensity) | fogg +0x14 / +0x4C, replaced field by field by dwsg Dynamic Fog +0x810..+0x874 (Library ground-fog.md) | none | yes (`himap/brouillard_profondeur.go`) | `levelupDepthFog` | `depthFog3d.ts` in the level haze graft (`lighting.ts graftLevelFog`), live `window.__it3dDepthFog` | OPEN: drawn from data, not yet seen live; the table weight and the tag-to-slot mapping are INFERRED (`docs/research/depth-fog.md`) |
| Fog distance bias (a hard fog start) | dwsg Dynamic Fog +0x77C (DWS 0x36; Recharge -10, Scarr +200, Forge canvases -60), copied unconditionally into the runtime fog record (0x14092d4ac); NOT the fogg's +0x10 (Library look-fog-sky.md Q4, CONFIRMED). Negative: no screen-space fog nearer than \|bias\| (nearPlaneDepth, depth-tested composite); zero or positive: no cut | none | yes (`brouillard_profondeur.go` `litBiaisDwsg`, fix/fog-bias) | `levelupDepthFog.distanceBias` (BuildFormat 128; the fogg's as `foggDistanceBias`) | `depthFog3d.ts` `fogStartOf` / `fogStartDepth`, `depthFogCut`: only when bias < 0 AND Bruneton Fog Intensity (+0x794) is 0, no depth fog (DEPTH_FOG_BEGIN), level haze (lighting.ts) or volumetric march (volumetric3d.ts) where view depth < \|bias\| / sqrt(1 + tx^2 + ty^2), no blend; past it the full path (fix/fog-start-plane) | Drawn from data, unseen. The game's depth-tested quad (exsh 623e47d9, shdv 43b7977a vertex 76bc8eaf L109-114) and the gate CONFIRMED (Library look-fog-sky.md); the tx/ty divisor INFERRED |
| Ceiling fog | fogg +0x84 | none | yes | `levelupDepthFog.ceiling` | no | OPEN: neither fog program has a third layer (depth-fog.md); its consumer is not located |
| Crepuscular rays (flags, tint, intensity gate, saturation, decay, max screen distance, sample density, min caster distance; pitch, yaw, angular radius, source position exported, unused) | fogg +0x16C..+0x1AF (a6a053d4: flags 3, tint 0.315/0.376/0.4, sat 2, decay 0.2, dist 200, density 0.1, caster 50) | none (a Forge map takes its canvas fogg, the same `fogOf` path) | yes (`himap/rayons_crepusculaires.go`, feat/god-rays) | `levelupLightShafts` (BuildFormat 137, Forge "fcrep1") | `godRays3d.ts` `lightShaftFrame` + `gameBloom3d.ts` `drawShafts` (S3 of the combine) | OPEN: unseen; time variation not drawn (mask scroll rate OPEN in the Library) |
| Fog light | fogg +0xA8 | none | Library only | no | no | OPEN: `FogLUTLightConstants` is read by neither d538346b nor 2006a0c2; consumer not located |

## Bloom (dwsg Camera FX Bloom on every map)

Source: Library livefire-look-audit.md "Sun glare and bloom" item 1 (CONFIRMED): the copier
0x14092d044 moves the dwsg Bloom struct over the swapped-in cfxs and the blender in 0x140596ca8
reads that copy; the LigS cfxs bloom is never read. The Enable DWS bit is set on all 31 maps and
canvases (Library SOLVED.md, CONFIRMED), so Forge maps take their canvas dwsg's bloom
(forgeMeshRevision "fbloom1"); that a Forge variant changes no bloom on top is INFERRED (no bloom
field in the Light & Atmosphere schema). Each block's flags bit 0 takes cfxs 0000005d's block.
Offsets as `libtool look` (lookBloomFor).

| Field | Native source | Forge override | Decoded | Exported | Drawn | Status |
|---|---|---|---|---|---|---|
| Highlight x Highlight Offset | dwsg +0x29C x +0x2A8 (Live Fire 0.1 x 1) | none (canvas dwsg) | yes | `levelupSky.cameraFx.bloom.highlight`, `.highlightOffset` (BuildFormat 135) | gameBloom3d `dwsgBloomOf`, extraction gain | fix/dwsg-bloom, unseen |
| Threshold, Ambient | dwsg +0x2B0, +0x2C0 (1, 0) | as above | yes | `bloom.threshold`, `bloom.ambient` | extraction on max channel after exposure | fix/dwsg-bloom, unseen |
| Intensity, Layers | dwsg +0x2D0, +0x2E0..+0x2E8 (0.2; 0.3/0.5/0.4) | as above | yes | `bloom.intensity`, `bloom.layers` | combine weights layers x intensity | fix/dwsg-bloom, unseen; layer order INFERRED (TODO) |
| Tint | dwsg +0x2F8..+0x300 (0.333, 0.568, 1) | as above | yes | `bloom.tint` | combine tint | fix/dwsg-bloom, unseen |
| Block flags | dwsg +0x298/+0x2AC/+0x2BC/+0x2CC/+0x2DC/+0x2F4 (0x0010 on Live Fire) | as above | yes | `bloom.blockFlags` | bit 0 takes `DEFAULT_GAME_BLOOM` (cfxs 0000005d) | fix/dwsg-bloom |

## Reflections (cfxs deferred reflections, Cubemap Volumes)

Sources and offsets: docs/research/ssr-and-deferred-reflections.md. The cfxs block is root +0x170;
a level whose block flags carry 0x01 takes the globals' default (`0000005d`), the bloom rule.

| Field | Native source | Forge override | Decoded | Exported | Drawn | Status |
|---|---|---|---|---|---|---|
| Intensity | cfxs +0x178 (all four tags 1; copied to 28297e68 @52, 0x140690a18) | none | yes | `levelupCameraFX.reflections.intensity` | probeAtlas3d `uDeferredReflection.x` (atlas programs), lighting.ts `reflectionAt` (players, rig) | SOLVED |
| Intensity First Person | cfxs +0x17C (all four 0; @56) | none | yes | `reflections.intensityFirstPerson` | lighting.ts `firstPersonReflectionAt` (the rig's probe at 0) | SOLVED on the data; that flags bit 1 marks first person is INFERRED from the field name |
| Fade to Cubemap | cfxs +0x180 (0.5; @64) | none | yes | `reflections.fadeToCubemap` | no | OPEN: an SSR-to-cube fade; SSR is off in the data, so it has nothing to fade |
| Border fade, mip blur, depth thickness | cfxs +0x184, +0x1B4, +0x1B8 | none | yes | `reflections.*` | no | n/a: SSR inputs |
| SSR near/far fade, roughness threshold, tonemap strength/clamp, SSR Enabled per quality | cfxs +0x1BC..+0x1CC, +0x1FC | none | yes | `reflections.ssr*` | no | SOLVED as off: far fade 0 fails the trace gate (c8b517bc) and SSR Enabled is false at every quality |
| Volume shape, center, extents, blend distance, priority, Intensity Scale, active | levl Cubemap Volumes (Library reflection-probe-volumes.md) | none | yes | `levelupReflections[].volume` | probeAtlas3d ATLAS_VOLUME_FUNCTIONS: per pixel, fade, smoothstep, priority layering, W > 1 normalization | SOLVED |
| Cubemap Origin, Enable Parallax Correction | levl +0x78, +0x74 | none | yes | `volume.captureOffset`, `volume.parallax` | same, box parallax (28297e68 L1412-L1463) | SOLVED for boxes; sphere parallax INFERRED (ray-sphere exit) |
| Runtime score (+0x5c), camera transition near/far | runtime state | none | n/a | n/a | taken as 1 / not applied | INFERRED defaults |
| Global cube under the volumes (1 - W) | the dwsg Global Cubemap (root +0x1794, GlobalID +0x179c; fo11_blank `bitm 34256e0d`) x ccApplySkyvis (RenderCubemapSkyvisFactor, 1.0) x skyvis^2 x ccGlobalTint (Library forge-reflections.md, exe chain CONFIRMED, tag offsets INFERRED) | none | yes (`ciel.cubemap`, himap ciel.go) | `ciel.cubemap` | Forge maps with no Reflection Volume (fix/forge-probe-gain): the global cube is the only probe (`Lighting.globalCubeOnly`), undimmed, times skyvis^2 (`uGlobalCubeMask`, skyvis the probes' sky visibility before the camera ramps, INFERRED the same buffer). Native maps and Forge maps with volumes: the material's own captured probe still stands in for the fill | DRAWN on Forge maps without volumes (unseen); OPEN elsewhere |
| Cubemap Tint, Tint Intensity (ccGlobalTint, pvCubemapTint) | dwsg root +0x1e8 (rgb), +0x1f4 (f32), offsets INFERRED (Library forge-reflections.md item 4): (1, 1, 1) x 1 on all eight Forge canvases (`libtool look <fo*> -words 0x1e8:0x1f8`), Live Fire x 0.7, Aquarius x 0.8 | none | no | no | no (taken as 1) | NOT EXPORTED; exact by value where the viewer draws the global cube (Forge); native Tintable volumes need it and their flag (TODO) |

## Color grade (dwsg Camera FX Color Grading, the LUT bake's DWS grade)

Sources: Library look-audit-exposure.md Q2/Q3 (the fill 0x1406935f0, CONFIRMED), tonemap-grade.md
section 2 (shader order, CONFIRMED). Offsets CONFIRMED by `libtool look`. Drawn on the game grade
path, which runs on every map with a dwsg grade while Level color grade is on (default on;
fix/exposure-comp-lut, unseen): uniforms on GAME_GRADE_FRAGMENT, no LUT stage after it (look-audit-exposure.md
"Dig M-exposure": the dwsg grade flags are "use default" on all 31 maps and the default's HDR slot is
empty, CONFIRMED; that a LUT count of 0 skips the stage is INFERRED). Streets used: W 1, sat 0.95, contrast 1.04 about 0.5, 1/gamma (1.0274, 0.9868, 0.9868),
gain (0.9867, 1.0067, 1.0067). Recharge: W 0.6, sat 0.9, contrast 1.7 about 0.7, 1/gamma (1.0417,
0.9524, 1.0101), gain (0.9467, 1.0067, 1.0467).

| Field | Native source | Forge override | Decoded | Exported | Drawn | Status |
|---|---|---|---|---|---|---|
| Weight | dwsg +0x36C | none found (canvas dwsg) | yes | `levelupSky.cameraFx.grade.weight` | colorGrade3d `dwsLutCoord` (PQ lerp from the ungraded code; no LUT after it) | feat/color-grade, ungated from the LUT by fix/exposure-comp-lut, unseen |
| Exposure (2^E) | dwsg +0x370 | none found | yes | `grade.exposure` | `uDwsTwoToExposure` | feat/color-grade, unseen |
| Saturation | dwsg +0x374 | none found | yes | `grade.saturation` | `uDwsSaturation`, about (0.25, 0.5, 0.25) | feat/color-grade, unseen |
| Contrast, Contrast Midpoint | dwsg +0x378, +0x37C | none found | yes | `grade.contrast`, `grade.contrastMidpoint` | `uDwsContrast`, `uDwsContrastMidpoint` = ln(mid + 1e-4) | feat/color-grade, unseen |
| Lift, Lift Luma | dwsg +0x380, +0x38C | none found | yes | `grade.lift`, `grade.liftLuma` | `uDwsLift` = Lift - mean + Luma | feat/color-grade, unseen |
| Gamma, Gamma Luma | dwsg +0x390, +0x39C | none found | yes | `grade.gamma`, `grade.gammaLuma` | `uDwsOneOverGamma` = 1 / (Gamma - mean + Luma + brightness 0) | feat/color-grade, unseen |
| Gain, Gain Luma | dwsg +0x3A0, +0x3AC | none found | yes | `grade.gain`, `grade.gainLuma` | `uDwsGain` = Gain - mean + Luma | feat/color-grade, unseen |
| LUT1 | level cfxs LUT (bba3c6c3 on Live Fire, LDR) | n/a | yes | GLB `levelupGrade.lut1` (still exported, not read) | no: the game runs no cfxs LUT on any map (Dig M-exposure, CONFIRMED). The LUT stage and its loading were dropped (fix/exposure-comp-lut) | DONE (dropped), unseen |
| Exposure compensation | dwsg curve at root +0x25C/+0x260 (constant 0 on all 31 maps); the LigS cfxs curve is never evaluated | n/a | yes | LigS curve as `levelupExposure.compensation` (still exported, not read) | 0 stops: `autoExposure3d` adds none (the LigS curve, -0.67 to -1.87 stops on Live Fire, deleted in fix/exposure-comp-lut) | DONE, unseen; UNIT_OFFSET (Jordan's 2026-11-25 fit) untouched |
| LUT2, hue/saturation matrix | runtime (LUT bake) | n/a | no | no | identity | OPEN (Library Q6: the view +0x680 LUT writer) |

## Wind

| Field | Native source | Forge override | Decoded | Exported | Drawn | Status |
|---|---|---|---|---|---|---|
| Wind yaw, pitch, speed | not located | `WindYaw`, `WindPitch`, `WindSpeed` | Forge only | `wind.*` | no | OPEN, not lighting (foliage, cloth, particles in the game); parked |

## Placed Forge lights (light bag #8.18[0])

Field ids and defaults CONFIRMED from the Forge light serializer 0x14330d058 and each property's
registration (2026-12-04; .39/.40/.19 defaults read with libtool: 0x1401461e0, 0x140145010,
0x140146220). A field equal to its default is not stored (bool and u8 writers 0x140b23f90,
0x140e0f7d0). Distances raw in world units: the panel prints them x10. Reader `mapvar/light.go`,
conversion `himap/forge_lumieres.go`, published in `levelupLights` (fix/forge-light-fields
8771670d). "Drawn" for lamps means `placedLights.ts` reads it into `clusteredLights.ts`. Unseen live.

| Field | Game property (default) | Decoded | Exported | Drawn | Status |
|---|---|---|---|---|---|
| .2 Brightness | m_intensity | yes | `energy` | yes, raw (x pi in `LAMP_SCALE`) | CLOSED raw: 0x143460be4 copies it, the Forge branch writes color = palette x m_intensity x f(t), the tag's Energy and Dimmer are not applied; instance bit 0x800 skips the tag's range and cone multiplies (exe, relayed 2026-12-05) |
| beam axis / own up | object #4 Up, #5 Forward | yes | `direction` = -Up, `up` = Forward | lamp, ray cone, gobo roll (record texel 5) | INFERRED from two panel boxes (4 and 16 deg); was the Forward vector read as yaw/pitch radians until "fdir1" |
| .7 | m_lightIntensityFunctionRate | yes | no | no | was read as Fog Intensity until 2026-12-04; OPEN: what it rates |
| .41 Fog Intensity | m_fogIntensity (1) | yes | `fogIntensity` | volumetric march (`volumetric3d`): the eight strongest lamps, color x energy x .41 x the fog's local ramp, lightIntensity and density, with the light record's falloff (lampFar, near begin^3, spot sat-linear^2) and the spot's static shadow tile (fix/forge-light-decode) | CONFIRMED: raw into the GPU record's fogIntensity, a plain per-light multiplier on its in-scatter (262d576b L4401-4430; Library forge-light-bag.md section 2, aaf54e36); diffuseScalar INFERRED 1, the fog's shadow filter INFERRED one bilinear tap, its gobo not sampled |
| .17 / .18 Inner / Outer Cone Angle | m_innerConeAngle (0) / m_outerConeAngle (60) | yes | `cone` | `coneCosines` | stored as a FULL angle (halved before the cosine; the shadow camera uses it full, 0x1405dcb9f); cone scale 1/(cos(inner/2) - cos(outer/2)) CONFIRMED, onyx's 90 degree half-angle clamp removed (fix/placed-lights); inner = outer on Forge lights INFERRED (0x1404a9e21 / 0x1404a9e46), not ported; panels show Inner 5 where .17 is absent (OPEN, INFERRED an editor floor) |
| .39 / .40 begin window | m_nearAttenuationBegin (0) / m_farAttenuationBegin (0) | yes | `near` [N0, N1] | `nearWindow` | CONFIRMED (Library forge-light-bag.md "The light record, field by field"): N0 .39 -> record +0x44, N1 .40 -> +0xE8, span floored 0.0001; .19 and .40 were swapped until flamp1 (fix/placed-lights); unseen |
| .19 / .20 far window | m_nearAttenuation (0.1; panel "Source Size") / m_farAttenuation (10; "Light Range") | yes | `farStart` / `range` | `lampFalloff` | CONFIRMED: F0 .19 -> +0xBC (capped at F1), F1 .20 raw -> +0x40 (the x10 went 2026-12-04, 8771670d); F0 from .19 since flamp1 (was .40); unseen |
| .0 light type | m_lightType (1 Spot; 0 Point) | yes (`LightIsPoint`) | `type` omni for a Point or a 360 degree spot (flamp1) | point lamp (no cone) | CONFIRMED 0x140145dc9, 0x1422b9167; Solitude 15 active Points drew as spots before |
| camera fade | `ligh 8650bc28` Camera Distance Fade Start / End +0xE8/+0xEC (55 / 65) | yes (`FonduCameraForge`) | `cameraFade` | color x (1 - sat((d - 55) / 10)), skipped past 65 (LAMP_APPLY) | CONFIRMED fade (0x1404a9b48); d camera-to-light INFERRED; the light group fadeoff multiplier taken as 1 |
| .27 switch | m_isActive (on) | yes | `forge.active` | an off light draws no lamp (`readPlacedLights`) | INFERRED: off = panel "Enable Parent Light Off", cone drawn, no light (two lights of evidence); the game consumer that skips it is not traced |
| .21 / .22 shadows | m_staticShadows (on) / m_dynamicShadows (off) | yes | `forge.staticShadows` / `dynamicShadows` | static: a shadow tile at load for spots at Brightness >= 1000 (lampShadows3d, the cut is the owner's); dynamic: no | camera and tile size from the exe trace and ligh 8650bc28; filter the game's (036dcaa0: 6 taps on a rotated disc, radius Shadow Filter Width 3 texels, bias the tag's 0; each tap bilinear INFERRED, frame rotation term left out); static shadow + gobo fade sat((d - 35) / 10) (tag +0x15C/+0x160, d INFERRED camera-to-light), Library forge-light-bag.md aaf54e36 |
| .23 Shadow Start Distance | m_shadowStart (0, registration 0x140146a80) | yes (`LightShadowStart`, fix/forge-light-obb) | `forge.shadowStart` when above 0 (fshs1) | the lamp shadow camera's near (`shadowNearFar`), range / 100 when 0 | CONFIRMED: replaces the shadow near clip (0x1422b90cd, 0x1405dc744; Library forge-light-bag.md aaf54e36); light 51 stores 1, panel 10 |
| OBB box | Forge box shape #8.0[0].0 (S5/S6 width/depth, S7/S8 above/below, 16.16) + .30 | yes (`LightBox`) | `forge.box` {min, max} world, Halo axes | lamp grid lists the lamp only in cells the box touches (`intersects`) | CONFIRMED against lights 155 (object 1026) and 51 (529), panel = 10x; "Enable OBB" = the shape present (9 of 106); frame INFERRED world (.43 zero); clip INFERRED cluster cull |
| .30 OBB center | m_obbCenterOffset (vector) | yes (`LightBox`) | in `forge.box` | yes | CONFIRMED: light 51's .30 = its panel box center / 10 |
| .31 OBB size | m_obbSize (vector) | constant only | no | no | not the box: empty on the 9 boxed lights, range-tracking on the 97 without a shape (INFERRED the editor's size while the box is off) |
| .43 OBB yaw/pitch/roll | m_obbYawPitchRoll (vector) | yes | `forge.box.yawPitchRoll` when not zero | a rotated box is left unclipped | zero on all 106 Solitude lights; frame OPEN |
| .32 Scale with Light Range | m_obbScaleWithAttenuation (on, 0x1401462f0) | yes | no | no | on for all 106; switching it off left light 155's panel bounds unchanged; runtime effect OPEN |
| Beam axis (the object's orientation) | the light marker's forward = the object's -Up, its up = the object's +Forward, CONFIRMED (Library `markers 780800ee`, 2026-12-04) | yes (object transform) | `direction`, and the gobo's up | spot direction and gobo roll; box test 8 of 8 pools inside their box on Solitude (pkg100) | merged to broadcast (fix/forge-light-cones) |
| .11 Gobo Type | INFERRED m_goboStringID (StringId) | yes (`LightGobo`) | `forge.gobo` (hex); the GobS image as the spot's `texture` (switched-on lights, `GobosForge`) | the native spot gobo path (lamp atlas); the game samples it through the spot's shadow camera (0x1405dd814: light forward, its own up, fov = outer cone full angle, aspect 1), ported: roll from the light's up | choice -> forg 0x51 "forge gobo definitions" (+0x164) -> GobS -> bitm CONFIRMED; 10 Solitude lights carry one, 3 on (15 Craig, 7 and 37 Search Light); projection INFERRED (Library 76c8ae9); unseen |
| .14 Cone type | m_lightConeStringID (StringId) | yes | `rays.choice` | cone renderer with the licn's textures | Light Rays [Static] a7b63f8a x22, Cloudy Wide e023e9a3 x1 |
| .44 Light Group | INFERRED m_lightGroupStringID (StringId) | no | no | no | no Solitude light stores it (all <none>); controls shadow resolution and render distance per the editor |
| .12 / .13 | lens flare / intensity function StringIds (order OPEN) | no | no | no | stored by no Solitude light |
| .33 / .34 / .35 area light | m_areaLightRadius / Length (0) / m_areaLightEnabled (off) | constants only | no | no | OPEN (light 155's panel: Area Light off) |
| .42 first-person contact shadows | m_enableContactShadowsForFirstPerson (off) | constant only | no | no | OPEN |
| .38 Minimum Roughness | m_minRoughness (0) | yes (`LightMinRoughness`) | `minRoughness` clamped [0.05, 1] (flamp1; also native levl +0x110) | lamp specular roughness max(r, minRoughness) | clamp CONFIRMED 0x1407095de; its use as a floor on the pixel roughness INFERRED |
| .15 / .16 ray cone width / length | m_lightConeWidth (4) / m_lightConeHeight (2) | yes | `rays.width` / `length`, `levelupLightCones` | cone renderer | raw since 2026-12-04 (was x10) |
| .25 / .26 ray cone fades | m_lightConeFadeStart (15) / End (35) | yes | `rays.fadeStart` / `fadeEnd`, cone `far` | cone renderer | raw since 2026-12-04 (was the panel's 150 / 350) |
| .36 / .37 ray cone near fades | m_lightConeNearFadeStart (5) / End (1) | yes | `rays.nearFadeStart` / `nearFadeEnd`, cone `near` | cone renderer | from the bag since 2026-12-04; OPEN: light 155's panel prints 5/1 with the bag at default, not 10x |
| .29 ray cone intensity | m_lightConeIntensityFloat (10) | yes | `rays.intensity` (10 when absent, fcone1) | cone renderer: lcColor = color x intensity, alpha 1 (`coneLcColor`) | CONFIRMED: lcColor = palette x .29 x f(t), the parent's Brightness cancels, a black palette draws no cone (0x1422b8960, 0x1422b8996; Library forge-light-bag.md aaf54e36); f(t) not applied |

Solitude census (`TestForgeLightCensusSolitude`, de4e1bc4 and 9531540e alike): 106 lights, 86 on,
20 off; 23 carry a ray cone, 20 of them off (Brightness 1000 x11, 200 x1, 50 x8); static shadows
36, dynamic 27. Open: whether the Forge probe bake already includes these lights (a double count).

## Counts (2026-11-29)

- Forge fields decoded and exported but not drawn: **20** (light bounce 1, sky light 1, wind 3,
  sky rendering 6, atmospheric fog 9). The resolved `*Rgb` colors are the same three tints and are
  not counted again. Of the 20, 17 are lighting (wind excluded).
- Native fields located (Library) but not decoded in onyx: dwsg sky light intensity, directional
  sky colors, sky tint, static tint and intensity, Sun Light Color, sun disk, the Dynamic
  Atmosphere block; fogg ground fog, crepuscular rays, sky and ceiling fog, fog light.
- Drawn from data: sun direction, hour and season, intensity and color; the volumetric fog with its
  colors, ramps and in-scatter scale.
