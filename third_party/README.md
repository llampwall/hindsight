# Upstream modules

- `map-images/himap/deploy_root.go` (`DeployRoot`, `chercheDeployRoot`), `deploy_root_local.go`, `deploy_root_local_windows.go`, `deploy_root_local_other.go`, `deploy_root_local_test.go` (new) (LOCAL-CHANGE, fix/first-run): the install search also reads Steam's own folder from the registry (`SteamPath`, `InstallPath`) with its library list, and the Xbox app's install folder of each drive from `.GamingRoot`; `StillDownloading` reads bit 4 of `StateFlags` in Steam's `appmanifest_1240440.acf`, unset until the first download has ended.
- `map-images/library/tracer.go` (`readTracer`, `tracOffBlendMode`) (LOCAL-CHANGE, fix/s7-tracer): a tracer's `Material.AlphaBlend` is the record's alpha blend mode byte +0x1bc (Z-15 trac.xml "actual material/alpha blend mode"; its postprocess definition +0x54 agrees), 3 `alpha_blend` on both tracers of trac `5bd7f9a7`; the runtime sub-block byte it read before is 0 on every tracer. `Tracer.UVTiling`/`UVScroll` are the record's +0x1c8/+0x1d0 float pairs (Z-15 "uv tiling", "uv scrolling"), and `Tracer.AppearanceFlags` its u16 +0x160.
- `map-images/library/tracer.go` (`readTracMaterial`, `TracerMaterial.ConstantWords`, `TracerMaterial.ConstantWord`, `tracConstSize`) (LOCAL-CHANGE, fix/tracer-exposure): the material block's +0x58 block read as the postprocess definition's material constants, 16-byte registers kept as raw words (the material shader's $Globals; trac `5bd7f9a7` tracer 1 register 3 = (0, 1, u1, 0): manualExposure 0, exposureAmount 1). CONFIRMED by `TestTracerLookReadBack` (internal/weapons, gamefiles) against `libtool tracer`.
- `map-images/library/tracer.go` (`readTracer`, `readTracMaterial`, `TracerTextureSlot`, `tracOffShader`) (LOCAL-CHANGE, fix/s7-streak): `TracerMaterial.Shader` is the record's material shader tagRef +0x164 (GlobalID +0x16c, group `shdv` +0x178; trac `5bd7f9a7`: f46f7843 and 372f7b60), and `TracerMaterial.Slots` every 0x38-byte texture record's bitmap with its bindless parameter register offset u16 +0x2a (the $Globals byte of the texture index it fills: 5828aa9d at 0, 82482d69 at 12).
- `map-images/himap/lumieres.go` (`FaisceauNatif`, `AxeLumiere`), `glb_lumieres.go`, `lumieres_test.go` (`TestFaisceauNatif`) (LOCAL-CHANGE, fix/spot-beam-rule): a native lamp's published `direction` is the exe's beam from its stored triple o (record +0x10/+0x14/+0x18), (sin o[1], cos o[1] sin o[2], -cos o[1] cos o[2]); o[0] only rolls the light's up axis (CONFIRMED by the Library's new-decoder-manager, 0x1404a8568, 0x140501c24, 0x1406e8ec4, 0x1405931e0, 0x1404a9ee9; Recharge #76 `6ac6b9b6`, #115 `79d83694`, #145 `37e914cb`, #63 `9db5e79f`). `DirectionProjecteur`, which read o[0] as a yaw, stays for Forge lights (whose triple its inverse builds) and the type-4 baked sun.
- `map-images/himap/lumieres.go` (`Lumiere.OmbreStatique`, `OmbreDynamique`, read in `lumiereDe`), `glb_lumieres.go`, `lumieres_test.go` (`TestLumiereOmbres`) (LOCAL-CHANGE, onyx fix/native-lamp-shadows): a native light record's shadow switches, byte +0x158 == 1 static and +0x159 == 1 dynamic (the light update `0x1404a9b48`, Library indirect-scale.md "Lamp specular and lamp shadows", dig Q-lampspec), published at a native lamp's top level as `staticShadows` / `dynamicShadows`. The light tag's quality-mask gate is not applied.

- `map-images/bitmapdecode/float3d.go` (`DecodeLinear`), `float3d_test.go` (`TestDecodeLinearRGB10A2`) (LOCAL-CHANGE, onyx/fix/hdr-output-lut): r10g10b10a2_unorm (format 29, the rasterizer globals' display-output cubes such as the HDR Output LUT `ad580ea4`) is decoded as 10-bit channels over 1023 and 2-bit alpha over 3; it was read as b8g8r8a8. Mirrors infinite-library `mapextractor/bitmapdecode/float3d.go`.

- `map-images/himap/animations.go` (`AnimationGraphe.Poids`, `animOffPoids`), `premiere_personne_rig.go` (`ActionRig.Poids`) (LOCAL-CHANGE, clip-weights, fix/fp-fire-variants): the animation record's f32 at +0x14 is the variant weight, stored as a running total over the chain `Suivante` links (SPNKr graph 09bb42c9: 0.4 then 1; BR75 6d609d45: 0.5 then 1); each rig action variant carries it, so the viewer picks among an action's variants by the game's rule (exe 0x140639c38).

- `map-images/himap/bitmap_couches.go` (`FormatBitmap`) (LOCAL-CHANGE, fix/camo-activation): exports a bitmap's pixel format code (the unexported `profondeurBitmap`), so the shield generator export can write an a8_unorm noise as the GPU samples it (red 0).
- `map-images/himap/camerafx_dwsg.go` (`champsCameraFxGrade`, read in `litCameraFxDwsg` as `grade`), `camerafx_dwsg_test.go` (`TestCameraFxDwsgReadsStreetsGrade`) (LOCAL-CHANGE, onyx/feat/color-grade): the dwsg Camera FX Color Grading fields as stored (+0x36C Weight .. +0x3AC Gain Luma; Library look-audit-exposure.md Q2/Q3, offsets CONFIRMED by `libtool look`), exported as `levelupSky.cameraFx.grade` for the game grade pass's DWS grade (`colorGrade3d.ts`).
- `map-images/himap/camerafx_dwsg.go` (`litBloomDwsg`, read in `litCameraFxDwsg` as `bloom`), `camerafx_dwsg_test.go` (`TestCameraFxDwsgReadsLiveFireBloom`) (LOCAL-CHANGE, onyx/fix/dwsg-bloom): the dwsg Camera FX Bloom fields as stored (+0x298..+0x304, each block's flags and the Highlight Offset; Library livefire-look-audit.md "Sun glare and bloom"), exported as `levelupSky.cameraFx.bloom`, the bloom native maps draw (`gameBloom3d.ts` `dwsgBloomOf`).
- `map-images/himap/lumieres.go` (`Lumiere.Intensite`, `PeriodeIntensite`, `GradateurDirect`, `FacteurEnergie`, `fonctionsLumiere`, called in `litLumieresScenario`), `glb_lumieres.go`, `glb_lumieres_test.go` (`TestExtrasLightIntensityFunction`) (LOCAL-CHANGE, onyx/nit-light): a scenario light's Intensity Function (record +0x60) and Dimmer function (+0xA4, with the words +0x94/+0x98) are read from the block's data, as the exe's per-frame light update uses them (`0x1404a933c`: color = Color x f x Energy x D; infinite-library SOLVED.md "The lamp's color"). `energy` carries the settled constant terms (a constant function with min = max, a Dimmer read as it is under 0.06 giving 0); a periodic Intensity Function is published as `intensityFunction` {fonction, period (+0x20C)}. Streets: 5 of its 465 drawn lights change (one constant 3, four periodic: one noise 0.7 to 1, three wander 2 to 1).
- `map-images/himap/effet_arme.go` (`SegmentCourbe.Start`/`Width`/`Exponent`, `courbesMultiSpline`), `effet_arme_test.go` (`TestCourbesMultiSpline`), `map-images/library/effect_functions.go` (`CurvePiece.Start`/`Width`/`Exponent`, `fnPieceLocalCubic`, `multiSplineCurves`), `effect_functions_test.go` (`TestDecodeMultiSplineLocalCubic`) (LOCAL-CHANGE, onyx/nit-shields): read a multi-spline piece of kind 10 as its seven words (four coefficients, start, width, exponent; the cubic in u = sign(t) |t|^e of t = (x - start) / width, the exe's evaluator 0x140474172; infinite-library 92cdefd5). Both readers took it for a two-word line: himap refused the emitter, the Library copy kept the line and passed the other five words as its "20-byte tail" (the shield break pop's intensity, `effe 85659616`, came out as 5 (2x - 3), never positive).

- `map-images/himap/ciel_dwsg.go` (`CielDwsg.Rampes`, `litRampesDwsg`, read in `litCielDwsg`, exported in `extrasCiel`), `ciel_dwsg_test.go` (`TestCielDwsgRampes`) (LOCAL-CHANGE, onyx/nit-light): the Dynamic Sky block's three camera-distance ramps the deferred pass applies to the indirect light (Sky Lighting Depth Scalar +0xC8, Probe Lighting Depth Scalar +0xD8, Indirect Lighting Master Scalar +0xEC; each near value, near distance, far value, far distance), published as `scenes[0].extras.levelupSky.depthRamps` {sky, probe, master} = [near, far, nearDistance, farDistance]. The CPU copies them into `cbDeferredIndirectIrradianceConstants` as they are (infinite-library probe-fill.md Round 5); Streets and Recharge carry master 1 at 50 u, 0 at 100 u.
- `map-images/himap/cui_screen.go`, `cui_screen_read.go`, `cui_screen_tree.go`, `cui_graph.go`, `cui_names.go` (new; LOCAL-CHANGE, onyx/nit-reticles): the typed CUI screen reader (`ReadCuiScreen`, `ExpandCuiScreen`, `ReadCuiResources`, `CuiOverlayFor`, `CuiName`), ported unchanged from the infinite-library's fork of this package (`mapextractor/internal/himap`, same AGPL-3.0 owner) but for the `mapvar` import path. `internal/weaponicons/reticle_screens.go` reads the weapons' hip reticle screens with it into the HUD set's `reticle-screens.json`.
- `map-images/himap/cui_layout.go`, `cui_layout_measure.go`, `cui_layout_states.go`, `cui_warp.go`, `cui_layout_test.go`, `cui_layout_instance_test.go`, `cui_warp_test.go` (new; LOCAL-CHANGE, feat/weapon-corner): the Library's CUI layout solver (`SolveCuiLayout`, `CuiLayoutStates`, `ParseCuiLayoutFont`, `CuiFontFaceName`) and HUD warp (`CuiWarp`), carried unchanged by `tools/sync-library-himap.mjs <library checkout> [commit]`, which copies them from the Library's `mapextractor/internal/himap` at a commit, rewrites the Library's `filesreader/` import prefix to `github.com/JGtm/halo-infinite-files-reader/` (none of these files imports it today), adds a one-line marker, and refuses a file that carries another LOCAL-CHANGE marker. Rerun the script to update them; never edit them by hand. `cui_layout_rev.go` (new, written by the script): `CuiLayoutSolverRevision`, the Library commit they came from; `internal/weaponicons/hud_layout.go` writes it into the weapon corner's layout record, and a served `reticle-screens.json` written by another revision is rebuilt.
- `files-reader/mapvar/script_deletes.go`, `script_deletes_test.go`, `mapvar.go` (`Object.DeletedAtStart`, set in `Parse`); `map-images/himap/maillage_variante.go` (`ecartScript`, `BilanVariante.Scriptes`), `forge_lumieres.go` (`LumieresForge` skips them) (LOCAL-CHANGE, fix/script-deletes): reads the variant's Forge node graphs (root[7], Script Brain bag #8.22, ported from infinite-library 21245ef0 `forgescript`) and marks the objects a running graph deletes at round start (On Round/Game Start, Wait, a Branch on a never-set declared bool, For Each Object over a declared list with Delete Object, or Delete Object on an Object Reference); the variant layer and the Forge lights leave them out (Serenity's center Overshield group).
- `map-images/himap/uslg.go` (`StringListTexts`, LOCAL-CHANGE, onyx/nit-reticles): exports the existing `lexiqueDUnTag` so the reticle screens can read the labels their text widgets name; no behavior change.
- `map-images/himap/glb_lumieres.go`, `glb_lumieres_test.go`, `lumieres.go` (comments) (LOCAL-CHANGE, onyx/nit-light): each lamp publishes `near` as its near window's start and end (record +0x44, +0xE8) and `farStart` (+0xBC), the far window's start (`range`, +0x40, its end), as the exe fills the GPU light record (`0x1404b3134`, `0x1405b24a4`; infinite-library SOLVED.md "Near window"). `near` was (+0x44, +0xBC), read as start and width.
- `map-images/bitmapdecode/bitmapdecode.go` (`Format.ToneMapped`, `floatFormat`), `bitmapdecode_test.go` (`TestToneMappedFormats`), `map-images/himap/effet_arme.go` (`EspaceBitmap`, `formatTonemappe`) (LOCAL-CHANGE, fix/particle-hdr-blend): a bitmap of a float or BC6H format is flagged sRGB whatever its curve, since Decode writes it tone mapped to sRGB codes (`toneMap`); the BR75 heat palette `f7a6e819` (r16g16b16a16_float, curve 3) was read as linear, its codes drawn as linear values (a pale tan for an orange).
- `map-images/himap/effet_arme.go` (`courbeEnSRGB`, `courbeSRGB1`), `bitmap.go`, `blocs_bc.go` (LOCAL-CHANGE, onyx/nit-light): a bitmap of curve 1 is marked sRGB like curve 5 (`Texture.SRGB`, `EspaceBitmap`, the KTX2 block path), from the exe's view choice (`0x1408270f0`: its three callers make curves 1 and 5 sRGB, 3 linear; infinite-library sweep-emissive.md follow-up). Curves 0, 2 and 4 stay linear (path-dependent in the exe). No BuildFormat change: none of the 23,921 indexed bitmaps carries curve 1 (infinite-library `libtool bitmap -census`).
- `map-images/himap/camera_fx_reflections.go` (new), `camera_fx_reflections_test.go` (new, synthetic), `camera_fx.go` (`ReglagesCameraFX.Reflexions`, read in `litCameraFXCfxs`, resolved in `LitCameraFX`, published by `extrasCameraFX`), `camera_fx_test.go` (`TestLitCameraFXCfxs` leaves the block to its own test), `internal/mapmesh/mapmesh.go` (`BuildFormat` 105) (LOCAL-CHANGE, onyx): the `cfxs` root's "deferred_reflections_settings" block (+0x170: block flags, deferred flags, Intensity, Intensity First Person, Fade to Cubemap, Border Fade Size, Mip Blur Distance Scale, Depth thickness, SSR Near/Far Fade Distance, SSR Roughness Threshold, SSR Tonemap Strength/Clamp, SSR Enabled per quality), "use default" resolved against the globals' default `cfxs` like the bloom, published as `scenes[0].extras.levelupCameraFX.reflections`. The game's two reflection passes take their constants from this block field for field (HaloInfinite.exe 0x1404d1b84 and 0x140690a18; docs/research/ssr-and-deferred-reflections.md).
- `map-images/himap/ciel_objet.go` (new), `glb_ciel_objet.go` (new), `ciel_objet_test.go` (new, synthetic), `ciel_objet_gamefiles_test.go` (new, gamefiles), `maillage_monde.go` (`MaillageMonde.CielObjet`, read in `CollecteMaillageMonde`), `glb.go` (`documentGLB`), `internal/mapmesh/mapmesh.go` (`BuildFormat` 88) (LOCAL-CHANGE, onyx): the scenario's sky object, the painted dome a map draws as its sky. The `levl` skies block (root +0x7F0, 0xA4-byte records: object reference +0, name +0x1C, sky name +0x20, flags +0x24) names it; it resolves through its `hlmt` to a `mode` (`modeDuObjet`), whose drawn meshes go out as one vertex soup split by material. Each part's material is read for its shader, blend byte, texture slots and constants; the two dome shaders whose $Globals were read from their DXIL (c0146c52 forward panorama and cloud cards, 35556bd9 opaque base) have their constants named at those byte offsets, any other shader goes out with geometry only. A texture whose term counts is read once: BC6H through `LitBitmapLineaire` (new, linear, no tone map) and packed as RGB9E5 with its own box-filtered mip chain, anything else as a PNG image. Published as `scenes[0].extras.levelupSkyDome` (format in `glb_ciel_objet.go`). Values and layout from infinite-library docs/research/sky-radiance.md (Live Fire: scen e64f24b8, materials 1ab64509 / 5e78b99a / 72db3b40, panorama bitm 31d02b31). Since BuildFormat 111 (onyx nit-sky) three more dome shaders are named, from the Forge canvas domes (sky-radiance.md section 6): 447c2d42 and f5009b1f (forward, with a uv offset map whose bitmap is read too) and 25774c59 (unlit, scroll rate and lightingIntensityMultiplier).
- `map-images/himap/reflection_volumes.go` (new), `reflection_volumes_test.go` (new, synthetic), `reflection_probes.go` (`ReflectionProbe.Volume`, `readReflectionVolume` in `litReflectionProbes`, `ProbeReflexion.Volume` through `ReflectionProbesOf`), `glb_reflection.go` (`ProbeReflexion.Volume`, `volumeExtra`, the `volume` entry extra), `probe_assign.go` (comment), `internal/mapmesh/mapmesh.go` (`BuildFormat` 86) (LOCAL-CHANGE, onyx): each reflection probe's `Cubemap Volumes` record (`levl` +0x650, 0x120 bytes) is read as its game volume — box/sphere shape, center and extents from the outer points and Dumpling height, blend distance, orientation, capture offset, parallax, priority, active, intensity scale, tintable — with the game's per-pixel weight (`ReflectionVolume.Fade`, `BlendReflectionVolumes`, compute 28297e68) reproduced, and published on each `scenes[0].extras.levelupReflections` entry as `volume` (Halo axes and units, like `position`); ported from infinite-library c84944d5 (docs/research/reflection-probe-volumes.md). `probe_assign.go`'s per-material nearest probe is unchanged; a renderer that wants the game's result evaluates the fade per fragment from `volume`.
- `map-images/himap/exposition_compensation.go` (new), `exposition_compensation_test.go` (new), `exposition.go` (`ReglagesExposition.Compensation`, `extrasExposition`'s `compensation` field, `LitExposition` through `cfxsOf`), `camera_fx.go` (`cfxsParDefaut` split, `cfxsParDefautBrut`) (LOCAL-CHANGE, onyx): the level's exposure compensation curve — the `cfxs` root's mapping function at +0x5C (multi-spline pieces: line, cubic, local cubic; "use default" resolved against the globals' default `cfxs`) — is read, evaluated as the exe does (first piece with end >= x, Min + (Max - Min) v, v clamped [0, 1] under function flags bit 2) and exported as `scenes[0].extras.levelupExposure.compensation` (source, cfxs, levelFlags, type, functionFlags, min, max, pieces, 33 samples in stops at x = k/32, formula); ported from infinite-library 85a64c2 (docs/research/exposure-compensation.md).
- `map-images/himap/gobo.go` (new), `lumieres.go`, `maillage_monde.go`, `glb_lumieres.go`, `glb_lumieres_test.go`, `forge_lumieres_test.go`, `glb.go` (LOCAL-CHANGE, onyx): read spot light gobo references (`GobS` at light record +0x1E4, `bitm` at `GobS` record +0x0C) and embed each distinct gobo once as a PNG in `levelupLights[].texture`; ported from infinite-library 76c8ae9.
- `map-images/himap/glb_couches.go` (`texture`, `ecritPNG`, `ajouteImageDifferee`, `ecritImagesDifferees`, `mimeDeRole`), `glb.go` (`gltfDoc.imagesDifferees`, `documentGLB`, `termineGLB`, `ecritConteneurGLB`), `glb_images_externes.go` (`ecritGLBGenerique`), `glb_images_differees_test.go` (new) (LOCAL-CHANGE, onyx): the map GLB writer encodes its layer images in parallel — `ajouteImageDifferee` posts a placeholder bufferView, image and texture plus a pending encode, `ecritImagesDifferees` runs all pending encodes on a GOMAXPROCS pool and appends the bytes in pending order, called once from `documentGLB` and again, before the JSON is serialized, in `termineGLB` (the safety net, so the written JSON carries each image's real offset and length); `ecritImagesDifferees` is a no-op for a nil document. Each image's encoded bytes are byte-identical to the serial writer's, only their place in the binary buffer may move.
- `map-images/himap/cuisson.go` (`OptionsCuisson.Progres`, an optional `func(fait, total int)` called as the collection's items finish, nil = no calls), `progres_cuisson.go` (new, the throttler: at most every ~1% or 200 ms), `progres_cuisson_test.go` (new, synthetic), `maillage_monde.go` (CollecteMaillageMonde counts each structure's instances, each terrain's tiles and the two resolution passes as items, known up front from the BSP instance lists and a terrain pre-count), `terrain_collecte.go` (`collecteTerrainsTuiles`, the pre-count; `collecteTerrains` ticks per tile) (LOCAL-CHANGE, onyx): the world-mesh build's geometry step reports sub-progress through `Progres` so the job bar moves during the long `CollecteMaillageMonde` pass (previously "Geometry 0%" for minutes on a big map).
- `map-images/himap/sondes.go`, `glb_sondes.go` (LOCAL-CHANGE, onyx): each `stlm` probe region's sky visibility is read from the probe `bitm`'s rank `debuts[i]+1` (an r8_unorm texel per texel, same dimensions and octahedral layout as the irradiance; the rank's declared size is checked against the probe grid and an absent or mismatched rank leaves the region's `SkyVis` nil without failing the map, so older or odd maps still load), and is published in `scenes[0].extras.levelupProbes.regions[].skyVis` as its own buffer view. `sondes_forge.go` (`visCielRangementStlm`, `decalageVisCielForge`, `TestLitSondesForgeVisCiel`) reads a Forge `lightprobes.blob`'s per-probe sky-view tile (the 1344-byte probe record's `+1280`, 8x8 unorm8, Library lightprobes-blob.md) through `tuilesRangementStlm` with the irradiance's per-tile row flip, so Forge regions publish `skyVis` in the same layout (until then they kept it nil and the sky ambient term was zero on every Forge map).
- `map-images/himap/ciel_dwsg.go` (new), `ciel_dwsg_test.go` (new), `ciel_dwsg_gamefiles_test.go` (new, gamefiles), `maillage_monde.go` (`CielDwsg`), `exposition.go` (`extrasEclairage`), `internal/mapmesh/mapmesh.go` (`cielDwsgOf`, wired in `readLighting`) (LOCAL-CHANGE, onyx): the level's `dwsg` dynamic sky light — Static Tint/Intensity (+0x6C..+0x78), Sky Tint (+0x7C..+0x84), the five directional Sky Colors (+0x88..+0xC0, in the order +Z,+X,-X,+Y,-Y) and Sky Intensity (+0xC4), all in the 6280-byte root block that `brouillard.go` already locates — is read, refuses any NaN/Inf/negative value, and is published as `scenes[0].extras.levelupSky` (staticTint x staticIntensity multiplies the probe light, skyTint x skyIntensity multiplies the sky term, per Library `sky-consumer.md`). Pinned on the installed Recharge (SkyIntensity 2.20, SkyTint 0.217/0.338/0.357, StaticIntensity 1.00, every region's `SkyVis` non-nil at Irradiance/4) and Streets (SkyTint 0.738/0.784/0.991, SkyIntensity 0.10).
- `map-images/himap/couches_hauteur.go`, `couches_hauteur_test.go`, `couches_noms.go`, `glb_couches.go`, `textures_monde.go`, `couches.go` (LOCAL-CHANGE, onyx): level shaders that blend their layers on a coh texture's height (167 materials on Recharge) are read: any shader declaring macro_height_scale takes the "macro" form, with or without a base layer1_heightscale, and a shader whose base layer carries no layer1_heightscale takes the "coh" form (DXC traces of programs f0399499 (7e1afa31), 72991dc4 (13dbef74) and 7ac74a0a (3ee58c8d), 2026-11-25): the reader exports the variant, the base layer's height scale and normal intensity, and the layers' height_offset, curvature/occlusion influence, invert, previous-height and occlude-macro settings, as material- and per-layer `hauteurNiveau` extras; the base texture is bound to the register of its parameter, whose name is the trace's texture-transform name minus `_transform` (check: detail_nnhg_map_texture_texture = 0xdb310134): `macro_coh_texture_texture` = 0xcdfccd37 (7e1afa31) and `layer1_coh_texture_texture` = 0x64876930 (3ee58c8d), both confirmed present in the shaders' declared parameter lists (probe, 2026-11-25).
- `map-images/himap/couches_style.go`, `emissif.go`, `emissif_test.go`, `emissif_plasma_grenade_gamefiles_test.go` (new), `glb.go`, `glb_couches.go`, `glb_surface.go`, `glb_surface_test.go`, `materiaux.go`, `surface_dure.go`, `textures_monde.go` (LOCAL-CHANGE, onyx): the Library's hard-surface coating bake and palette emissive gate (infinite-library 9fd5948, 9af52ff, 3d4b2dd): a coated material's `style_info` (mwsy -> mwpl -> mwsw) resolves its seven swatch colors, gradients, roughness, metallic, scratch and grime, which `glb_surface.go` bakes into the GLB instead of neutral grays, and its palette emissive is read only where the material's shader declares `slot_k_emissive_intensity`. `map-images/go.mod` and `go.sum` (LOCAL-CHANGE, onyx): the module replaces files-reader with the local `../files-reader` copy, whose `mapvar` style readers (StyleLayer, StyleGrime) the bake uses and v1.0.1 lacks (the root module already replaces it).
- `map-images/himap/materiaux.go`, `materiaux_melange_test.go` (LOCAL-CHANGE): an alpha-blended material counts opaque only when its layers carry a color layer; a film whose layers are a degrade alone (its control map) has no opaque content and is see-through like glass. Recharge's Whirlpool water films (shaders 1e9e7a91, 2abae03b: c780a68e, 1c0890f9, b24f0c0d, e2c2a563, 2504045d, 73646d1c) draw their water from undecoded gradient constants, so the floor's window panels read see-through with the same placeholder as the Pit's turbine window (669f626c); the layered grime and pane films that keep a color layer (Streets' wet asphalt 2bc7850d, the long hall films) are unchanged, measured map-wide on Recharge.
- `map-images/himap/eau_degrade.go` (new), `eau_degrade_test.go` (new), `materiaux.go` (LOCAL-CHANGE, onyx): the Library's water stopgap (infinite-library ff8181bf, its `eau.go`, renamed because onyx's `eau.go` decodes the forward water shader 0278b76b): the tessellated water shader af9d815d (Live Fire's 5224ce89 and 89775ef0, plus 59f0e8b1 and acf9df3b) becomes one flat degrade layer at the midpoint of its own fog_color_top (0x1af33263) and fog_color_btm (0x206fb94a), with the ripple map 2dd8bc65 the generic reader took as color moved to the normal map at its transform. The real draw (refraction, depth fog, foam) is not decoded.
- `map-images/himap/styles_forge.go` (`teinteTrio`, `hsvDe`, `rgbDeHsv`) and `files-reader/mapvar/mapvar.go` (`StyleLayer.Spread`, field 8): a tinted Forge style layer draws the game's HSV color trio (HaloInfinite.exe 0x141f204a0), not a lerp of the swatch toward the tint.
- `map-images/himap/couches_hauteur.go` (`litMatiereCouleur`, `metalBlancNoir`), `couches_noms.go`, `couches_metal_paire_test.go` (LOCAL-CHANGE, onyx): a layer's metal pair layerN_metallic_white/_black (423f2050 program f4a173c7 L1132-L1143: metal = A x white + black); a color layer with white 0 exports its roughness pair and metallic_black.
- `map-images/himap/couches_hauteur.go` (`nomsMetalRemap`, `paireMetal`, `litMatiereCouleur`, `MatiereCouche.MetalBrut`), `glb_couches.go` (`metalBrut`), `couches_metal_paire_test.go`, `couches_speculaire_test.go` (LOCAL-CHANGE, onyx): a color layer that declares layerN_roughness_white/black always exports its roughness remap (shader 3e65bef5, Live Fire's floor b8438144, declares layerN_metallic_remap_white/black instead and drew the raw red); the `_remap_` names count as the metal pair, and without a pair of white 0 the metal stays the raw control channel (`metalBrut`).
- `map-images/himap/couches_hauteur.go` (`drapeau`), `couches_hauteur_test.go` (LOCAL-CHANGE, onyx): the height-blend flags layerN_invertHeightBlend, invert_current_height and occlude_macro are shader bools stored as the integer 1; they are read as 0 or 1, not as a float (which made them 1e-45, off).
- `map-images/himap/styles_census_gamefiles_test.go` (new, gamefiles, env-gated): a variant's per-object Forge style census (StyleIDs, their resolution, layers, and the materials drawn near a point).
- `map-images/himap/sun_geometry_gamefiles_test.go` (LOCAL-CHANGE): the baked-sun probe named the sun light type `typeLumiereSoleil`, a constant that was never defined, so the `gamefiles` build of the package failed to compile; it now names `LumiereSoleil` from `lumieres.go`.
- Placed objects by one rule (LOCAL-CHANGE, onyx): `files-reader/mapvar/props.go` (new, `PropertyOverrides`: root[11] whole, every kit script property override per object) and `files-reader/mapvar/item_options.go` (new, `AllItemOverrideSets`: the engine game variant's item manager override sets for equipment, weapons and vehicles), both ported from infinite-library 15758dab; read by `internal/placed`.
- Per-placement grenade type of the recharge pads (LOCAL-CHANGE, onyx): `files-reader/mapvar/pad_overrides.go` and `pad_overrides_test.go` (root[11][object]/2 key 0x78476209, a scalar uint32 = the item StringID, confirmed on Recharge 2026-11-24 against game footage), `files-reader/mapvar/mapvar.go` (`Variant.GrenadeItems`); `map-images/himap/grenades.go` (`RangGrenadeItem`: the two confirmed item StringIDs to their `gggl` type ranks, frag 0x1d97ff3e rank 0, plasma 0x02602f9d rank 1), `maillage_variante.go` (`OptionsVariante.GrenadeItems`, resolved into ranks per object), `maillage_variante_poses.go` (`PosesVariante.GrenadeRanks`, `grenadeRang`) and `glb_props_animes.go` (`extrasProp` writes the pad's rank as a `grenadeRank` extra on the dispenser prop, absent for an unknown item).
- `map-images/himap/soleil.go` and `soleil_test.go` (LOCAL-CHANGE, onyx): the `dwsg` dynamic sun's +0x28 and +0x24 fields are read directly, as the Forge Light & Atmosphere panel shows them ("Sun Yaw", a compass bearing, and "Sun Pitch"; Library docs/reference/forge-haze): world yaw from +X toward +Y = azimut + 90, elevation = 90 - pitch. `DirectionSoleil` takes (latitude, azimut) and replaces the solar-geometry model (hour angle, latitude, declination), which put Recharge's sun near the zenith (160, 85.44) where the game's slants into the Control Room; Recharge is now (340, 62), matched against the game on 2026-11-25. The hour angle (+0x20) and season (+0x2C) then move the sun as the game's own code does (`DirectionSoleilJeu`, ported from infinite-library c7c009d, which traced the executable and emulated it; Recharge stores 0 for both and stays bit-identical, eight other maps move 10-51 degrees; the Library's `EchelleEV`/`IntensiteEffective` half of that commit is not ported: onyx does not read or export the EV exponent).
- `map-images/himap/exposition.go` and `exposition_test.go` (LOCAL-CHANGE): export the decoded exposure flags and adaptation inputs alongside the existing exposure fields.
- `map-images/himap/exposition.go` (`ReglagesExposition.Sensibilite`, `sensibiliteCfxs`, `resoutSensibilite`, `extrasExposition`'s `sensitivity`) and `exposition_test.go` (`TestSensibiliteCfxs`) (LOCAL-CHANGE, onyx fix/exp-meter): the `cfxs` auto exposure sensitivity (flags +0x38, value +0x3C; "use default" resolved against the globals' default `cfxs`), the meter's `brightnessSensitivity` (exe 0x14059702a..0x140597096 -> state+0x5b8 -> cbCalcExposureParameters +0x140 at 0x140595c54), exported as `scenes[0].extras.levelupExposure.sensitivity`.
- `map-images/himap/brouillard_profondeur.go`, `brouillard_profondeur_test.go` (new), `brouillard.go` (`Brouillard.Profondeur`, read in `litBrouillardFogg` and `remplaceParDwsg`; the fog distance bias from dwsg +0x77C, `litBiaisDwsg`, ungated, fix/fog-bias), `exposition.go` (`extrasEclairage`) (LOCAL-CHANGE, onyx): the level's depth fog, the `fogg` root's sky (+0x14), ground (+0x4C) and ceiling (+0x84) layers (flags, base height, fog height, thickness, falloff end, color, color intensity) and distance bias (+0x10), the ground and sky replaced field by field by the `dwsg` "Dynamic Fog" (bits 3/4 at +0x778, u16 masks at +0x810/+0x84C, layers at +0x814/+0x850; infinite-library ground-fog.md), written as `scenes[0].extras.levelupDepthFog` with the `fogg`'s own layers alongside. Non-finite floats go out as 0. The shader reading is `docs/research/depth-fog.md`.
- `map-images/himap/rayons_crepusculaires.go`, `rayons_crepusculaires_test.go` (new), `brouillard.go` (`Brouillard.Rayons`, read in `litBrouillardFogg`), `exposition.go` (`extrasEclairage`) (LOCAL-CHANGE, onyx, feat/god-rays): the `fogg` root's crepuscular rays block (+0x16C flags, +0x170 pitch, +0x174 yaw, +0x178 angular radius, +0x17C source position, +0x188 tint, +0x194 intensity, +0x198 saturation, +0x19C time variation, +0x1A0 decay, +0x1A4 maximum screen distance, +0x1A8 sample density, +0x1AC minimum caster distance; infinite-library ground-fog.md "Layout"), written as `scenes[0].extras.levelupLightShafts`. No dwsg override (the dwsg has no crepuscular field). Non-finite floats go out as 0.
- `map-images/himap/atmosphere_dwsg.go`, `atmosphere_dwsg_test.go` (new), `ciel_dwsg.go` (`CielDwsg.Atmosphere`, read in `litCielDwsg`, exported in `extrasCiel`) (LOCAL-CHANGE, onyx): the level's Bruneton sky and haze inputs, the `dwsg` root's Dynamic Atmosphere (+0x150..+0x1E4) and Atmospheric Scattering Fog (+0x784..+0x7E8) blocks, exported under `levelupSky` as `atmosphere` and `scatteringFog` (infinite-library dwsg-sky-atmosphere.md; onyx docs/research/bruneton-atmosphere.md).
- `map-images/himap/cvw_dwsg.go`, `cvw_dwsg_test.go` (new), `ciel_dwsg.go` (`CielDwsg.CVW`, read in `litCielDwsg`, exported in `extrasCiel`), `ciel_dwsg_gamefiles_test.go` (`TestCvwDwsgLiveFire`) (LOCAL-CHANGE, onyx): the `dwsg` root's CVW Light Controls (+0x17B4..+0x180A: enable words, direct light, sky and bounce scalars, indirect distance ramp and amounts, bounce shaping, team override), exported under `levelupSky` as `cvw`; the viewer multiplies a first-person part's probe bounce and sky term by them (infinite-library probe-fill.md Round 5 section 4, indirect-scale.md Round 3). Pinned on the installed Live Fire (enabled 1/1, sky and bounce 1.5, 5/30 u, 3/15, shaping 0.98).

- `map-images/himap/cones.go`, `glb_cones.go`, `cones_test.go` (new), `bitmap.go`, `maillage_monde.go`, `glb.go`, `maillage_variante.go` (LOCAL-CHANGE, onyx): decode scenario (`levl` +0x1C8) placed light cones and `licn` definitions/bitmaps (with `Texture.SRGB`), and publish them as `scenes[0].extras.levelupLightCones`; ported from infinite-library `release/shafts`.
- `map-images/himap/lens_scenario.go`, `lens_scenario_test.go` (new), `flocks_scenario.go`, `flocks_scenario_test.go` (new), `lens_flocks_recharge_gamefiles_test.go` (new), `glb_placements.go` (new), `maillage_monde.go`, `glb.go`, `internal/mapmesh/mapmesh.go` (LOCAL-CHANGE, onyx): decode the scenario's placed lens flares (`levl` +0x1B4, 0x88-byte records, `lens` reference at +0x58) and flocks (`levl` +0x538, 0x174-byte records, `flck` reference at +0x24, first point of the +0x74 sub-block at +0x08; the `flck` tag's own `crea`/`scen` references scanned across the deploy), and publish them as `scenes[0].extras.levelupLensFlares` / `levelupFlocks`; ported from infinite-library (`lens_scenario.go`, `flocks_scenario.go`, `glb_placements.go`). Light cones are left alone: onyx already decodes and draws them from the same levl block (commit 6a8bc579). Drawing the flares and flocks is a later step; the `lens` tag's own fields (fades, angles, occlusion offset, reflections) are not ported here (see `lens_flare.go`'s existing read of an effect's lens flare, a different source). Pinned on the installed Recharge (`TestLensFlaresFlocksRecharge`, gamefiles): 91 placed lens flares (matching infinite-library's pin), 0 flocks (Recharge is not in infinite-library's flock-bearing level list).
- `map-images/himap/emissif.go`, `glb.go`, `emissif_test.go` (LOCAL-CHANGE, 2026-12-10): the holographic sign shader (6eb5a1b6) with `enable_stereoscopic` (+148) off reads its picture's RGB only, so `Emissif.ImageRGB` makes the GLB write that picture's RGB as it is (`imageEmissionEcran`) instead of folding its alpha in (`imageEmissionAlpha`); Streets' GAUSS ad `8767c413` drew dark.
- `map-images/himap/lumieres.go`, `glb_lumieres.go`, `glb.go` (LOCAL-CHANGE, onyx): export the baked type-4 sun direction, color and energy in scene extras.
- `map-images/himap/forge_light_rays.go` (new, LOCAL-CHANGE, onyx): resolve a Forge light's god-ray cone (`Lumiere.Rays`, `onyx/forge-light-rays`) to its `licn` tag through `forg` tag 0x51's choice table, and build it a `ConeLumiere` the same renderer draws as the level's own placed cones; the Forge panel's default camera fades (150/350, 5/1), since the bag stores none of its own.
- Forge Bounce Tint (LOCAL-CHANGE, onyx, 2026-12-02): `files-reader/mapvar/mapvar.go` reads root[1][39] field 4 (index) / 19 (palette) into `Lighting.BounceTint`; `lighting_atmosphere_test.go` checks it and logs the four store variants (`TestLightingStoreBounceTint`, `IT3D_MATCH_STORE`); `map-images/himap/forge_lighting.go` publishes it as `lightBounce.tint` / `tintRgb` (Library sun-intensity-fill.md round 8).
- Forge cone camera fades (LOCAL-CHANGE, onyx, ported from the uncommitted cone decode 6a65c387 and re-measured over the stored match variants): `files-reader/mapvar/mapvar.go`, `light_rays_test.go` read bag `.25` / `.26` (Fade Start / End / 10, INFERRED) into `LightRays.FadeStart` / `FadeEnd` (display units, nil when left out); `map-images/himap/glb_lumieres.go`, `forge_lumieres.go`, `forge_lumieres_test.go` publish them on the light's `rays` as `fadeStart` / `fadeEnd` when stored; `forge_light_rays.go` comment only (the cone's `far` still takes the panel defaults). The WIP's `.21` parent-light toggle and `.33` / `.34` near fades are not read (the census does not pin them; see `LightRays`), and its second cone reader (`light_cone.go`, `cones_forge.go`) is not ported: `LightRays` and `forge_light_rays.go` already cover it.
- Forge light bag by the game's own properties (LOCAL-CHANGE, onyx, 2026-12-04; the Forge light serializer 0x14330d058 and each property's registration): `files-reader/mapvar/mapvar.go` (the light bag constants with the game's names and registered defaults, `readLightRays` raw and defaulted: `.15` width, `.16` height, `.25`/`.26` fades, `.36`/`.37` near fades, no x10), `light.go` (`LightRange` `.20` raw default 10, `LightNearAttenuation` `.39`/`.19`, `LightFarAttenuationBegin` `.40`, `LightCone` `.17`/`.18`, `LightFogIntensity` `.41` (not `.7`, which is m_lightIntensityFunctionRate), `LightActive` `.27`, `LightShadows` `.21`/`.22`, `LightColorIndex` the raw `.1`/`.28` pick for censuses), `light_rays_test.go` (`TestLightBagGameDefaults` new); `map-images/himap/forge_lumieres.go` (`ForgeLampe`, the near and far windows, inner cone, fog, switch and shadow flags), `lumieres.go` (`Lumiere.Forge`), `glb_lumieres.go` (`forge` {active, staticShadows, dynamicShadows} on a Forge lamp, the cone's four fades always published), `forge_light_rays.go` (the cone's own fades replace the panel constants 150/350/5/1), `forge_lumieres_test.go`, `forge_light_rays_test.go`. An inactive light keeps its ray cone and the viewer draws no lamp for it.
- Forge light box and shadow start (LOCAL-CHANGE, onyx, fix/forge-light-obb, 2026-12-04): `files-reader/mapvar/mapvar.go` (bag constants .30 m_obbCenterOffset, .31 m_obbSize, .32 m_obbScaleWithAttenuation, .33-.35 area light, .42 first-person contact shadows, .43 m_obbYawPitchRoll), `light.go` (`LightOBB`, `LightBox`, `LightShadowStart`, `bagVec3`), `light_rays_test.go` (`TestLightBoxAndShadowStart`, `TestLightGobo`). The box is the object's Forge box shape around position + .30 (`LightBox` returns world-axis corners); `LightGobo` reads .11. `map-images/himap/forge_lumieres.go` (`ForgeLampe.Box`, `BoxYawPitchRoll`, `Gobo`), `glb_lumieres.go` (`forge.box`, `forge.gobo`), `forge_light_rays.go` (`CatalogueGobosForge`, the shared `catalogueChoixForgeDeTag`), `forge_lumieres_test.go` (`TestLumieresForgeBox`, `TestGobosForge`); `forge_lumieres.go` `GobosForge` sets a switched-on Forge spot's `Lumiere.Gobos` from its gobo choice, so it takes the native gobo path.
- Placed lights by the game's light record (LOCAL-CHANGE, onyx, fix/placed-lights, 2026-12-05; Library forge-light-bag.md "The light record, field by field"): `files-reader/mapvar/mapvar.go` (`lightBagType` .0, the .19 / .40 comments), `light.go` (`LightIsPoint`, `LightMinRoughness`; `LightNearAttenuation` / `LightFarAttenuationBegin` documented as N0 + F0 and N1). `map-images/himap/forge_lumieres.go` (the far window F0 = .19 to F1 = .20 and the begin window N0 = .39 to N1 = .40, swapped before; .0 = 0 Points and 360 degree spots as omnis; minRoughness .38, diffuse/specular on, `FonduCameraForge`), `lumieres.go` (`Lumiere.FonduCamera` from levl +0xF8/+0xFC, a native spot with a 360 degree outer cone as an omni), `glb_lumieres.go` (`minRoughness`, `diffuse`, `specular`, `cameraFade` on every light entry), `forge_lumieres_test.go`.
- Forge light beam axis and own up (LOCAL-CHANGE, onyx, fix/forge-light-cones, 2026-12-05): `map-images/himap/forge_lumieres.go` (beam along the object's -Up via `orientationDeDirection`, `Lumiere.Haut` from its Forward; `unit`), `lumieres.go` (`Lumiere.Haut`), `glb_lumieres.go` (`up` on a light entry), `forge_lumieres_test.go` (`TestLumieresForgeBeamAxis`).
- Forge Light & Atmosphere override bits (LOCAL-CHANGE, onyx, fix/forge-override-bits, 2026-12-04): `files-reader/mapvar/mapvar.go` reads root[1][39] fields 11 (`m_overrideFlags`, bit indices 0..31) and 12 (`m_overrideFlags2`, indices 0..10 = bits 32..42) through `OverrideBits`, and `readLighting` fills each field only when its bit is set (the override constants beside it; a clear bit is nil, an absent value with its bit set is 0); `SunDirection.CanvasYaw` / `CanvasPitch` mark an axis whose bit (2, or 40 / 41) is clear. `lighting_test.go` (`TestReadLightingOverrideBits` new, `withAllOverrides` on the old fixtures) and `lighting_atmosphere_test.go` (fixtures set every bit). `map-images/himap` is unchanged: `extrasAtmosphereForge` already omits nil.
- Forge Sky Light tints and volumetric fog color (LOCAL-CHANGE, onyx, fix/look-audit, 2026-12-04): `files-reader/mapvar/mapvar.go` reads `m_skyTint` (fields 6/20, bit 6), `m_skyDirectionalTint` (fields 7/21, six picks, bit 7) and `m_volumetricFogColor` (fields 15/22, bit 22) into `Lighting.SkyLightTint`, `SkyDirectionalTint`, `VolumetricColor`; `sky_tints_test.go` new. `map-images/himap/forge_lighting.go` (`AtmosphereForge.SkyLightTint*`, `SkyDirectionalRgb`, `VolumetricColor*`; `skyLight.tint`, `tintRgb`, `directionalRgb`, `volumetric.color`, `colorRgb`), `brouillard.go` (`AppliqueForge` sets both volumetric colors from the pick), `atmosphere_forge_test.go`.
- `map-images/himap/textures_monde.go` (modified, LOCAL-CHANGE): the hard-surface side joins the
  per-build texture quality choice as `TextureCaps.Surface` (`CapsStandard` 256, `CapsHigh` 512,
  doubling like the other sides; `CapsHigh` stays at the doubling: reading Recharge's textures at
  the game's own sizes tripled the map file to 1.38 GB, and a Streets build at those sizes passed
  22 GB of RAM, measured 2026-11-25). `coteSurfaceDure` reads the arsenal's `surfaceCote` first (weapon 512, first-person
  1024), then the choice's `Surface`, then `coteSurface` (the pre-change output). Covered by
  `himap/textures_monde_test.go` (`TestTextureCapsSelection`, `TestCoteSurfaceDure`).
- `map-images/himap/couches_hauteur.go`, `couches_hauteur_test.go` (LOCAL-CHANGE): a degrade's roughness is the control's blue times roughness_white plus roughness_black (white a slope, can be negative), the metal layerN_metallic only when declared, and the base layer's constant roughness layer1_base_roughness (litMatiereBase) when it has no pair; ported from infinite-library 4aacabf.
- `map-images/himap/couches.go`, `couches_noms.go`, `couches_speculaire.go`, `glb_couches.go`, `couches_speculaire_test.go` (LOCAL-CHANGE): port and test Library layer F0 reading and the layerN_enable_ior / _roughness / _metallic switches (sansRugosite / sansMetal, which keep the layer below) and their GLB extras from infinite-library 4aacabf and 43e6164.
- `map-images/himap/couches_noms.go`, `couches_forerunner_test.go` (LOCAL-CHANGE, onyx): the Forerunner level shaders' base layer (couches_forerunner.go) reads its constant roughness and metal (layer1_base_roughness, layer1_metallic, litMatiereBase), so full-metal pieces such as Origin's door panel (mat b005f47a, shader 71c12c90) draw as metal.

- `map-images/library/generator_trail.go` and `generator_trail_test.go` (new, LOCAL-CHANGE): port the trail material reader and synthetic tests from infinite-library deffff1; resynced to 559c201d (the five unlit trail shaders 3f3024a7, f021d4cb, b206f44e, 138a1402, a95885de and their paletteMap, with its test case).
- `map-images/library/generator_particles.go` (LOCAL-CHANGE): port the shared generator field reader and trail shader detection from infinite-library deffff1, returning declared trail fields to the caller. `noiseFieldSeed` is read as an int (onyx; shdv 40495cc7 holds 16, which read as a float gave 2.2e-44; infinite-library shield-break.md). The collision response fields `collisionBehavior`, `collisionBounceLimit` and `collisionBounce` are read (onyx, infinite-library 3d93723), and `killInstanceWhenStopped`, `collisionTimeDelay`, `collisionRadius`, `collisionOffset` and `collisionBounceForward` (onyx, the d4423cf1 collision block).
- `map-images/library/generator_contrail.go` and `generator_contrail_test.go` (new, LOCAL-CHANGE, onyx): port the contrail material reader (`GeneratorContrail`, `ReadContrailMaterial`, `Game.ContrailMaterialOf`: shader c521017d, the Frag and Plasma grenade flight trails; infinite-library docs/research/contrail-generator.md) and its synthetic test from infinite-library 97dfdc3f, unchanged. `generator_particles.go` (LOCAL-CHANGE): `ShaderGeneratorKind` answers the contrail kind, as infinite-library's does.
- `map-images/library/tracer.go` (new, LOCAL-CHANGE, onyx fix/s7-trac): port of infinite-library's tracer reader (`ReadTracerSystem`, `Game.TracerSystem`, `GroupTracer`: the `trac` tag, its tracers' mapping functions and material bitmap) for the S7's smoke trail (projectile 0000a468, effe 5c5324ed, trac 5bd7f9a7).
- `map-images/himap/effet_arme.go` (LOCAL-CHANGE): permit requesting all model markers for first-person generator placement.
- `map-images/library/active_camo.go` (new, LOCAL-CHANGE, fix/camo-look-curves): reduced port of infinite-library's active camo readers (ab55a6cf): a glgo camo level's three look curves (`ReadCamoLevelCurves`), a weapon's "active camo ding" (`ReadWeaponCamoDing`, weap +0xb78) and a biped's camo level, interpolation time and minimum dinged amount (`ReadBipdCamo`, bipd +0xc18).
- `map-images/library/color_modulation.go` (new, LOCAL-CHANGE, fix/camo-hold-cmoe): port of infinite-library's `cmoe` reader (1f78f4cf) with the exe's layout: each property's input StringID (+0x00), range input StringID (+0x04) and mapping function (+0x08), flags bit 0 (children too); `internal/weapons` exports an activate effect's cmoe parts as `camoParts`.
- `map-images/library/generator_beam.go` and `generator_beam_test.go` (new, LOCAL-CHANGE, onyx): port the beam material reader (`ReadBeamMaterial`, `Game.BeamMaterialOf`: the beam shaders' $Globals fields by name, their GPU and color properties, function records, color table and textures by role) and its synthetic test from infinite-library b222e6b4, unchanged. `map-images/library/particle_effects.go` and `particle_effects_test.go` (LOCAL-CHANGE, onyx): read an effect part's secondary location (+0x04, i16 index, -1 none; `EffectPart.SecondaryLocation`), as infinite-library's own `particle_effects.go` does. Used for the Quantum Translocator's tether beams (infinite-library docs/research/translocator.md).

- `map-images/library/generator_shell_overlay.go` (new, LOCAL-CHANGE, onyx, not in infinite-library): read the body overlay generator of shader f8c345aa (`Game.ShellOverlayMaterialOf`: its $Globals fields by name, from the DXC reflection of pixel program a855ca20, through the shared `readGeneratorFields`; its three texture transforms added to `textureTransformAfter` in `init`). Used for the Quantum Translocator's carrier shell (efge e55a25f8, infinite-library docs/research/translocator.md).
- `map-images/library/particle_effects.go` and `particle_effects_test.go` (LOCAL-CHANGE): read and test light part placement and scaling fields.
- `map-images/library/particle_effects.go` and `particle_effects_test.go` (LOCAL-CHANGE, onyx): read an emitter's motion fields (`ParticleEmitter.EmitterFlags` +0x78, `InterpolantEnd` +0x188, `AccelerationStart` +0x394, `AccelerationEnd` +0x3a0), from infinite-library docs/research/particle-motion.md (46731893).
- `map-images/library/particle_effects.go` (LOCAL-CHANGE, onyx, fix/oddball-fx): read every level of detail's lod distance (+0x04) and non-rendering flag (lod flags +0x4a bit 0) and the root's global size scale (+0x3c) (`ParticleEffect.LodDistances`, `LodNonRendering`, `GlobalSizeScale`), for the idle effects' LOD cutoff (infinite-library oddball-effect-chain.md 12.3: the Oddball effects stop drawing at 30).
- `map-images/library/particle_effects.go` (LOCAL-CHANGE, onyx, fix/oddball-fx): read a part's relative orientation (+0x74, `EffectPart.Orientation`, yaw, pitch, roll; Z-15 effe.xml "relative orientation"), which turns a generator part's frame: the Oddball skull's sparks `efge 6182862e` read (0, pi/2, 0) (infinite-library oddball-effect-chain.md 3.2, 14 item F).
- `map-images/library/particle_effects.go` (LOCAL-CHANGE, onyx): read an emitter's two tint override modes (`ParticleEmitter.TintOverrideMode` +0x454, `Tint2OverrideMode` +0x47c; 0 None, 1 and 2 Color Override 1 and 2, 3 Team Color, 4 DWS Sun Color), from infinite-library particle_effects.go `emitterOffTintOverride`: the shield depleted loop's team-colored crackle.
- `map-images/library/particle_effects.go` (LOCAL-CHANGE, onyx): read the effect root flags (+0x24, `ParticleEffect.RootFlags`, `ForceLooping` bit 6) and the first level's loop start event (+0x4c, `LoopStartEvent`), from infinite-library a633ac63; `map-images/library/forge_mp_type.go` (new): an object definition's multiplayer object type (+0x2c0 block, first byte; 32 fx), `ReadMultiplayerObjectType`, from the same commit.
- `map-images/library/cheap_light.go` and `cheap_light_test.go` (new, LOCAL-CHANGE): port the synthetic-tested cheap-light tag reader from infinite-library 2cb0850.
- `map-images/himap/couches.go`, `couches_noms.go`, `couches_diffus_test.go` (LOCAL-CHANGE): port the Library's diffuse template layer 1 (control map, normal, tint on shaders 7a8173f8 and 3c7906af, infinite-library e85d30f) and its foliage normal fallback; maps and Arsenal objects share this reader.
- `map-images/library/effect_functions.go`, `effect_functions_test.go` (LOCAL-CHANGE, onyx): port the Library's 2-to-4-color mapping function gradient decode (`MappingFunction.Colors`, infinite-library 6c721e1, landed after the 85a64c2 port this tree's copy started from): its stops are read in `cheap_light.go`'s measured `ColorSlots` (2 colors slots 0 and 3, 3 colors slots 0, 1 and 3, 4 all four; its census of every light tag), where upstream reads 3 colors contiguously from slot 0, which that census contradicts. `map-images/library/particle_look.go` (LOCAL-CHANGE, onyx): port the Library's prt3 `CenterOffset` decode (`+0x18`, two f32 x/y, infinite-library particle_look.go "CENTER OFFSET"/commit 1080d16). `map-images/himap/effet_arme.go` (LOCAL-CHANGE): add `FonctionParticule.Colors` for the above to carry through `internal/weapons/lib_effects.go` `particleFunctions`; the himap-only reader (`litProprieteParticule`) still reads only the single-color case into `Color`, so a himap-read multi-color property still carries just its first color.
- `map-images/library/particle_effects.go` and `map-images/himap/effet_arme.go` (LOCAL-CHANGE, onyx): read an effect's camera distance curve (its first level's mapping function at +0x08, `ParticleEffect.CameraCurve` / `EffetParticules.CameraCurve`) and a particle system's own camera range (+0x54, when system flags bit 23 "override lod camera distance range" is set; `CameraRange`), from infinite-library docs/research/camera-distance-curve.md (7d47666f). The engine's camera distance input is that curve over the normalized range; most effects with an unset range carry a constant 1.
- `map-images/library/particle_effects.go`, `particle_effects_test.go` and `map-images/himap/effet_arme.go` (LOCAL-CHANGE, onyx): read an emitter's relative direction Euler triples A (+0x11c) and B (+0x128) (`ParticleEmitter.RelativeAngles` / `EmetteurParticules.RelativeAngles`), which the engine blends by the relativeDirection property and turns the emitter's frame by (infinite-library docs/research/levl-effect-matrix.md, 1d9b88c2; Live Fire's Grad Board 45fbed43).
- `map-images/himap/effet_arme.go` (LOCAL-CHANGE, onyx): read a particle system's near and far fades (near cutoff +0x44, near range +0x48, far range +0x4c, far cutoff +0x50; `SystemeParticules.NearFade` / `FarFade`, {cutoff, range}), the offsets the Library reader uses (`library/particle_effects.go` effeSystemOff*), so weapon, shot and grenade effects read by himap fade near and far as the game's vertex program fades them (propagation audit row 11).
- `map-images/himap/effet_arme.go` (LOCAL-CHANGE, onyx fix/pp-charge): `SystemeParticules.Index`, a system's rank among its event's systems (the Library's `ParticleSystem.Index`), so `internal/weapons` can fill the systems himap left out (no himap layout for their shader) from the Library's read of the same effect.
- `map-images/himap/lens_flare.go` (LOCAL-CHANGE, onyx): `EffectEventsOf` also collects an event's decal system parts (`decs`, `EffectEvent.Decals`), so the Frag's surface detonation 61b3e97b can stamp its scorch (decs 49b21946, event 2).
- `map-images/himap/lens_flare.go` (LOCAL-CHANGE, fix/lens-visibility): `LensFlareTag` also reads the root's falloff function (`+0x7c`, u16 enum, `LensFlare.FalloffFunction`), the curve the exe applies to a flare's smoothed visible fraction (infinite-library coverage-lens.md "Visibility rule").
- `map-images/library/particle_look.go` and `particle_effects_test.go` (LOCAL-CHANGE, onyx): port the Library's six Recharge lit layouts (`552a3653`, `32b3bcfd`, `1d7dea76`, `9d637765`, `473c296e`, `2e926792` on ProgramLit, their constant lists and comment, infinite-library particle_look.go:732-997 and :1247-1252) and `TestReadParticleLookRechargeLitFamily`, so Recharge's rain system 6a89ea98 (effect 41fb083d) and the other systems they name export instead of failing with ErrShaderNotLaidOut.
- `map-images/library/particle_look.go` and `particle_effects_test.go` (LOCAL-CHANGE, onyx, fix/equip-icon): `ParticleLook.SpriteRect`, the first record of the root's "runtime m_sprite" block (+0xc0, 0x10 per record: the 4-real runtime gpu_sprite_array, the sprite quad's offset and scale), and `TestReadParticleLookSpriteRect`; the Library's own `particle_look.go` carries the same reader.
- `map-images/library/particle_look.go` (LOCAL-CHANGE, onyx, fix/pp-shot): `fresnelCores` (c7e13323): a derived sprite-core shader whose pixel program (shbc 8df1ab91, lines 1002-1020) also applies the mesh program's fresnel opacity gets `fresnelIntensity`, `fresnelPower`, `opacityMin` and `fresnelInvert` from its declared bytes, so the Plasma Pistol's charged shot cone (prt3 9aa55d51) draws with it.
- `map-images/library/particle_look.go` and `particle_effects_test.go` (LOCAL-CHANGE, onyx, fix/oddball-fp-flame-fade): `fresnelCores` gains 9c8f6a88 (the Oddball skull shell ef15af85, pixel 189b6342 L1140-1163); `flowCores` (c8fefad4, 9c8f6a88) add `oflowmap_texture_frameCount`, `flowStrength`, `oflowLooped` and `flowAffectsAlpha` from the shader's declared bytes (pixel 98683624 L684-975, the flow warp and frame blend); `shaderLayout.has`. Source: infinite-library decode/oddball-materials 486e318b, docs/research/oddball-materials.md sections 1.2 and 2.
- `map-images/library/particle_look.go` (LOCAL-CHANGE, infinite-theater-3d, land/shield-ring): `fresnelCores` gains c047d2b0 (the shield break's ring, prt3 a5580db0): its forward pixel program d2a3172b L936-L951 multiplies the alpha by the same fresnel opacity, with NORMAL1 the mesh normal on the billboard basis (vertex 8b9fc04d %692-%698).
- `map-images/library/particle_effects.go` and `map-images/himap/effet_arme.go` (LOCAL-CHANGE, onyx, fix/oddball-fp-flame-fade): both emitter readers read the "particle center offset" at emitter +0x194 (`ParticleEmitter.CenterOffset`, `EmetteurParticules.CenterOffset`), from which the engine rebuilds a sprite rect's x, y (0x14082ffe8; infinite-library oddball-materials.md section 4).
- `map-images/library/particle_look.go` (LOCAL-CHANGE, fix/br75-heat-flash): the three heat layouts (`881b405d`, `d6b89d52`, `16d89a79`) read `useExposureOverride` (24), `exposureAmount` (28) and `HEAT_BLACK_WHITE_POINT` with `heatTextureBlackPoint/WhitePoint/MidPoint` at each shader's own offsets, which their pixel programs apply (881b405d shbc bf4bc711 lines 1061-1105 and 1218-1234).
- `map-images/library/particle_look.go` and `particle_effects_test.go` (LOCAL-CHANGE, onyx, fix/grad-board): `prt3TextureOffTransform` (+0x28 of a texture record, "transform register index"); `ReadParticleLook` reads a texture's `<name>_texture_transform` from that material constant register when the layout has none (a derived shader such as bf9d915f never declares it), 0 and 0xffff meaning none; `TestReadParticleLookTransformRegister`.
- `map-images/library/particle_effects.go` (LOCAL-CHANGE, onyx): read a particle system's Priority (+0x00), game mode (+0x01), Accessibility Type (+0x25), max bounding radius (+0x38), camera offset (+0x40) and near/far fades (+0x44 near cutoff, +0x48 near range, +0x4c far range, +0x50 far cutoff) into `ParticleSystem`, at the offsets the Z-15 effe.xml "particle systems" field order gives between the three this reader already confirms (+0x04, +0x3c, +0x54); `SystemDisableNearFade` (flags bit 21). `effect_lods_gamefiles_test.go` (new): reads every level of detail of Recharge's skylight rain 41fb083d from the game.
- `map-images/himap/effets_scenario.go` (LOCAL-CHANGE, onyx): read a scenario effect placement's flags (+0x28, u16, `EffetScenario.Drapeaux`; bit 0 "Don't create automatically", `EffetNePasCreer`) at the Z-15 levl.xml "effect placements" field order, anchored by the position, facing, scale and two references already read. `map-images/library/effect_root_flags_gamefiles_test.go` (new): Streets' and Recharge's placed effects with their placement and root flags.

- `map-images/himap/emissif.go`, `materiaux.go`, `glb.go` (LOCAL-CHANGE, onyx): `Materiau.TeinteDecal`, a shader's `decal_tint_color` (0x1c9d6a2a), multiplied into a layered decal's base color (Library decal-alpha-dxil.md). `map-images/himap/probe_assign.go` (LOCAL-CHANGE, onyx): a material group facing one way takes the nearest reflection probe in front of it (INFERRED rule).

- `map-images/himap/shroud_material.go` (new, LOCAL-CHANGE, onyx): `LitMateriauBrut`, a minimal exported door onto `materiaux.go`'s own private postprocess reader (`tagCandidates`, `(tagInfo).postprocess`) for a material whose shader this fork does not decode semantically: it returns the shader reference, the raw textures, $Globals constants and animated function parameters, with no attempt at a color-layer/emission/decal reading. Used by `internal/weapons/shroud.go` for the Shroud Screen's bubble material (`mat c3214bb8`, shader `shdv 5137930f`), decoded by hand in `the infinite-library repo's docs\research\shroud-screen.md`.

- `film-decoder/replay/map_weapon_pads.go` (LOCAL-CHANGE): publish the local scale of a directly placed Forge weapon in the served map-pad overlay.
- `film-decoder/replay/map_objectives.go` (LOCAL-CHANGE, onyx): `ObjectiveZoneDTO.UpZ`/`DownZ`, the zone shape's vertical extent above and below its center (`mapvar.Shape.UpZ`/`DownZ`), served for the hill wall (infinite-library zone-walls-and-objectives.md). `mapObjectives` is a request layer (`calquesALaRequete`): the shape golden is re-frozen with its baked fingerprint unchanged and `SchemaVersion` stays. `replay/map_objectives_heights_test.go` (new) covers it. `ObjectiveZoneDTO.TypeID` (with `replay/objectives_catalog.go` `Zone.TypeID`, copied from `mapvar.Objective.TypeID` in `ZonesOfRole`): the zone object's mvar type id, by which the viewer picks the wall the game draws (KOTH Capture Zone -1476457415, Stronghold Capture Zone 1818458590); same request layer, same re-freeze.
- `film-decoder/replay/tracks_publication.go` (LOCAL-CHANGE, growing film): `publierLesVies` returns the tracks in the lives' time order (start frame, then slot) instead of slot by slot, so a live build of a growing film appends new lives instead of moving every later track when an entity slot is reused (its notes, docs/LIVE-STREAM.md, are not on main). A slot's own lives keep their order; nothing in the document refers to a track by index.
- `film-decoder/internal/source/chunk_cache.go` (new), `source/film.go` (`ChunkKey`, `KeyOfBytes`, keys computed in `Load`), `internal/grammar/fil_des_kills.go` (`highlightsOfChunk`), `internal/grammar/signaux/statborg_film.go` (`LireLeStatborg` per-chunk reads), `internal/grammar/keyframe_datums.go` (`tableDeDatumsEntreDecodages`), `decfilm/decfilm.go` (`SetChunkCaches`) (LOCAL-CHANGE, growing film): process-wide caches of per-chunk scan results keyed by the chunk's (or keyframe payload's) content hash, so a whole-film rebuild of a growing film scans a closed chunk once. Pure functions of their input only; the statborg read falls back to the uncached walk for a chunk that could reach its record cap.
- `map-images/himap/bandit_strings_gamefiles_test.go` (LOCAL-CHANGE): checks the game's English and French Bandit names in the global localized strings.
- `files-reader/mapvar/mapvar.go` (modified, LOCAL-CHANGE): read a light object's god-ray cone from its per-object bag (#8.18[0]) into `Object.LightRays` (intensity, length, width in display units, the cone `licn` choice), keeping the bag on the object (`lightBagValue`) for the light field readers; the cone choice (field 14) resolves a struct or a one-element list. `mapvar/light.go` and `mapvar/light_rays_test.go` (new, LOCAL-CHANGE): the light field readers (brightness, range, fog, outer cone, color) and their synthetic tests, pinned against Solitude object 1475. The color index (field 1) resolves in the palette field 28 names: 1 the object palette, 2 or absent the lighting palette (infinite-library vacancy-light-flags.md); `LightColor` and `LumieresForge` take both palettes. A light bag without field 1 is white (INFERRED, infinite-library vacancy-light-default-palette.md).
- `map-images/himap/forge_lumieres.go` and `forge_lumieres_test.go` (new, LOCAL-CHANGE): convert a variant's light objects to placed lights (`LumieresForge`), each carrying its god-ray cone (`Lumiere.Rays`); `map-images/himap/lumieres.go` (modified) and `map-images/himap/glb_lumieres.go` (modified) publish the cone as a `rays` sub-object in a `levelupLights` entry.
- `map-images/himap/tournants.go` and `tournants_gamefiles_test.go` (new, LOCAL-CHANGE, onyx), with hooks in `placements_scenario.go` (modelePose.tournant, posePlacements) and `mobiles.go` (Mobile.Tour, ecritMobiles): a scenario machine whose own `Rani` clip turns bones about a fixed axis is posed as rotating mobiles, one per turning bone, its triangles split by skin influence; the node's `levelupMotion` carries path "rotation", pivot, axis and the clip's unwrapped angles. Listed: Recharge's Whirlpool Dam turbine (mach 7784cd68, clip d54739a9; infinite-library recharge-turbine.md) and Recharge's bottom-mid rotor (mach 7adcd834, "device_position" clip 00a16819, which has no Rani: `grapheDuModeleAvecClip` finds the clip in its model's graph or one it inherits, jmad 8dcd2073).
- `map-images/himap/props_position.go` and `props_position_test.go` (new, LOCAL-CHANGE, infinite-theater-3d), with hooks in `props_animes.go` (modeleAnimeDe falls back to it, litModeleAnimeAvec, ModeleAnime.VitessePosition), `glb_props_animes.go` (extrasProp `positionSpeed`), `maillage_variante.go` (modelesDesTypes, poseObjet: an identity local pose for a device prop) and `maillage_variante_representation.go`: a Forge device machine whose model graph names a "position" action in its mode tree (the CTF Flag Spawn mach f075ae6a) goes out as an animated prop of kind "device" with its one position clip and its cooked position speed (mach root +0x6dc).
- `map-images/himap/vitres_constatees.go` (LOCAL-CHANGE, onyx): shader `377bfad9` joins `shadersVitres` (all 8 of its materials are blended in their tags, both seen in game are glass: Recharge 669f626c, Aquarius's Blue Courtyard floor 8c5613ad), so its single-color-layer materials go out see-through instead of opaque.
- `map-images/himap/film_alpha.go` (LOCAL-CHANGE, onyx/pool-turbine) and `films_recharge_gamefiles_test.go` (new): the film's alpha map is looked up by slot, then by ordinal (both Whirlpool film shaders declare it as an ordinal register, 5 and 2), as the coh texture is.
- `map-images/himap/verre_couches.go` and `verre_couches_test.go` (new, LOCAL-CHANGE, onyx/fix/floor-glass), with hooks in `materiaux.go` (Materiau.VerreCouches/CouvertureVerre, Opaque, CouchesExportees, Couverture, litPostprocess), `film_alpha.go` (lisAlphaFilm split out, calculeCouverturesFilms), `textures_monde.go` and `glb.go`: the layered transparent glass shader d6e5b80a (Aquarius's floor glass) is blended with its layers kept, its `couverture` the mean of saturate(alpha_Scale x linear(alpha map red) + alpha_Bias) (forward program 45759ee3, density-0 branch) and its scalars under `extras.verreCouches`.
- `map-images/himap/verre_opacite.go` and `verre_opacite_test.go` (new, LOCAL-CHANGE, onyx/fix/aquarius-window-glass), with hooks in `materiaux.go` (Materiau.VerreOpacite, litPostprocess) and `glb.go` (materiauGLTF): the glass shader 71ea41c5's base_opacity, base_far_opacity, depth fade start/end, opacity exponent and base_color, read by name and written under `extras.verre` (alpha formula from forward program 49b7ba22 %217-%252); its surface (roughness/metal white and black, custom_FPower, base_streaks_opacity under `extras.verre.surface`) and control/streaks maps (`glb.go` verreCartes, `extras.verreCartes`, loaded by `textures_monde.go`), from Library level-glass.md.
- `map-images/himap/effets_scenario.go` and `effets_scenario_gamefiles_test.go` (new, LOCAL-CHANGE, onyx): read the effects the scenario places (levl root +0x1f0, 0xe4-byte records: position +0x0c, orientation +0x18, effe references +0x38 and +0x54; infinite-library dam-pool-film.md), pinned on Recharge's Dam pool effect 52dcca45.

- `map-images/himap/armes.go`, `vehicule_monte.go` (LOCAL-CHANGE): the arsenal memoizes each render model's decoded geometry asset (`assetForMode`, `a.assetCache`) so a build that poses the same `mode` more than once (a chassis and its variants, a chassis and the turret it mounts) decodes it once. Each slot is a `sync.Once` (`assetEntry`): the map lock (`a.assetMu`) guards only the lookup and insert, the decode runs inside the Once outside the lock, so different models decode in parallel and a model is still decoded exactly once even if two goroutines pose it at the same instant. `ResetAssetCache` drops the cache so a vehicle build frees its decoded assets when the step ends; the cache is per-arsenal, so the vehicle build (which shares one arsenal across its parallel pool) benefits without affecting any other caller.
- `map-images/himap/emissif.go`, `emissif_test.go`, `glb.go`, `glb_couches.go`, `internal/mapmesh/mapmesh.go` (LOCAL-CHANGE, onyx): the tabletop/console holo overlay (shdv 8d92ecba, alpha blend; infinite-library 96c132f, DXIL shbc fa3ea30f) is read in its own emission form: coverage from the emissive map's green channel (`Emissif.MasqueVert`), opacity clamped to [0, 1] (`Emissif.Opacite`) and the `scanline_remap_white` / `scanline_remap_black` term (required by the form's `exige`, which the sign family does not declare, so it is tried before it); `glb.go` gives every see-through self-illuminated material (an additive glow, a holo sign, an alpha-blended overlay) a black base, roughness 1 / metallic 0 and its blend flag on top level (`extras.additive` or `extras.unlit`, the latter with the opacity in the base color's alpha and its emissive texture reused as base color texture), with the overlay's picture encoded through the new `imageEmissionMasqueVert` / `imageEmissionMasque` roles (`glb_couches.go` `masqueVertAlpha`: sRGB color, alpha = linear(G); `masqueEmissionAlpha`: the picture's own alpha when it has one, the green channel otherwise); `mapmesh.go` bumps `BuildFormat` to 81 so built maps rebuild.
- `map-images/himap/emissif.go`, `emissif_test.go`, `glb.go`, `glb_couches.go` (LOCAL-CHANGE, onyx, fix/amber): diffuse_emissive (shdv 3c7906af) reads emissive_intensity at +236 and the clamped emissive_amount at +240 (the port had them swapped; DXIL shbc 71008707), and its emissive map is written as its red channel alone (`Emissif.CanalRouge`, the only channel the shader samples); `masqueCanalEmission` decodes a curve-5 (sRGB-view) bitmap's channel before writing it.

The source files below are as of 2026-11-13, with the documented changes noted per module. Each retains its own `go.mod`, license and notices. The listed h1 values are the Go module zip hashes, before the documented omissions. To compare against a future tag, download its module zip with `go mod download`, extract it outside this repository, and compare its module directory with the matching directory here, accounting for these omissions.

| Directory | Upstream | Version | Zip hash | License |
| --- | --- | --- | --- | --- |
| film-decoder | https://github.com/JGtm/halo-infinite-film-decoder | v1.3.6 | `h1:CP7zIqapzMcHHam2aKBMsXAsaNgJCzjTWk27petIpxc=` | AGPL-3.0 |
| map-images | https://github.com/JGtm/halo-infinite-map-images | v1.0.1 | `h1:Op1TrnECQKrCxOjWkI2Cb9WGf+S5nOikyap5eGZdPA=` | AGPL-3.0 |
| files-reader | https://github.com/JGtm/halo-infinite-files-reader | v1.0.1 | `h1:sqD4leKw4x9yC+JdXWAVHOio6LOqF+VzKgcWZ5SL688=` | GPL-3.0-only (the whole module, `ooz` included) |
| webview_go | https://github.com/webview/webview_go | v0.0.0-20240831120633-6173450d4dd6 | `h1:VQpB2SpK88C6B5lPHTuSZKb2Qee1QWwiFlC5CKY4AW0=` | MIT (webview.h and the Go bindings; `libs/mswebview2/include/WebView2.h` is Microsoft's own SDK header, 3-Clause BSD, see `libs/mswebview2/LICENSE`) |

`files-reader/ooz` uses cgo and requires a C/C++ toolchain.

`webview_go` uses cgo (a C++ toolchain) on every platform; the app window needs it on Windows
only. Replaced `jchv/go-webview2` (a hand-written Go COM binding to WebView2): making the app
window per-monitor DPI aware (manifest `dpiAwareness` or a runtime
`SetProcessDpiAwarenessContext` call) crashed that binding's controller-creation callback with a
nil `*ICoreWebView2Controller` despite a success HRESULT (`pkg/edge/chromium.go`'s
`CreateCoreWebView2ControllerCompleted`, 7 launches of 7); reading its vtable thunk and callback
registration found no small, provable fix, so the window now goes through this official library
instead, which declares PerMonitorV2 itself and handles `WM_DPICHANGED`/`WM_GETDPISCALEDSIZE`.

- `libs/webview/include/webview.h` (LOCAL-CHANGE): `win32_edge_engine::embed` reads
  `WEBVIEW2_USER_DATA_FOLDER` (via `GetEnvironmentVariableW`) and uses it verbatim when the host
  process set it, instead of always computing a folder from `CSIDL_APPDATA` plus the running
  exe's own file name. Upstream's computed folder is a brand-new WebView2 (Chromium) profile for
  any exe name or location this library has not been run from before, and a first-time profile on
  this project's build machine makes a Windows blank-password logon check that must never run
  against an unplanned folder (see the global operating rules). The app sets
  `WEBVIEW2_USER_DATA_FOLDER` itself (`cmd/infinite-theater-3d/window_windows.go`) to its one
  fixed folder before creating the window; this change only makes the library honor it.
- `libs/webview/include/webview.h` (LOCAL-CHANGE, fix/webview-args): `win32_edge_engine::embed`
  reads `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` (via `GetEnvironmentVariableW`) and, when it is
  set, passes it to `create_environment_with_options` in a minimal `ICoreWebView2EnvironmentOptions`
  (`it3d_env_options`: AdditionalBrowserArguments, null Language, TargetCompatibleBrowserVersion
  `1.0.1150.38`, AllowSingleSignOnUsingOSPrimaryAccount false). Microsoft's `WebView2Loader.dll`
  reads that variable itself, but the built-in loader (used when no loader DLL is on PATH, the
  normal case for users) calls `CreateWebViewEnvironmentWithOptionsInternal` with a null options
  pointer, so the browser process got none of the app's arguments (shader cache sizes, throttling
  flags, the debug port). The options go to both loader paths; with the real DLL the variable
  overrides the options value with the same string. Unset variable: null options, as upstream.
  The target compatible version is a browser version (`100.0.1150.38`); the first cut returned
  the SDK version `1.0.1150.38`. An elevated host ignores the `WEBVIEW2_*` overrides, so the
  options object is the only way the arguments arrive there.
- `libs/webview/include/webview.h` (LOCAL-CHANGE, fix/webview-args): `mswebview2::loader::m_lib`
  is an empty `native_library`, so no `WebView2Loader.dll` is ever loaded and the built-in loader
  always runs. Upstream loaded one by name from the DLL search path and preferred it (an unrelated
  SDK's copy on the developer PC). The header has no flag for this: `WEBVIEW_MSWEBVIEW2_BUILTIN_IMPL`
  requires `WEBVIEW_MSWEBVIEW2_EXPLICIT_LINK`, which is what loads the DLL.
- `libs/webview/include/webview.h` and `webview.go` (LOCAL-CHANGE, fix/webview-args): a failed
  WebView2 creation no longer crashes. The engine constructor ignored `embed()`'s result, so
  `webview_create` returned a window with a null webview, and `NewWindow` wrapped even a null
  handle in a non-nil interface, so the app's `w == nil` check never fired; the first call
  crashed the process silently. Now `embed()` prints the last failed HRESULT on stderr,
  `webview_create` returns null, and `NewWindow` returns nil. `webview.cc` carries a revision
  line bumped with every header edit (Go's build cache does not see the header).
- `libs/webview/include/webview.h` (LOCAL-CHANGE): `webview2_com_handler` also handles
  `ProcessFailed` (a constexpr `IID_ICoreWebView2ProcessFailedEventHandler`, its `QueryInterface`
  case, `add_ProcessFailed`, and the handler). When the page's render process exits (out of
  memory on a large map, 2026-11-18), the window navigates to its address without the fragment,
  the app's match list, instead of staying blank and frozen until a restart. A plain `Reload`
  would reopen the route that crashed; an unresponsive renderer is left alone.
- `libs/webview/include/webview.h` (LOCAL-CHANGE, broadcast): `webview2_com_handler` keeps its
  `ICoreWebView2Environment` and handles `NewWindowRequested` (constexpr IIDs for the handler,
  `...EventArgs2` and `WindowCloseRequested`, its `QueryInterface` case, `add_NewWindowRequested`,
  namespace `it3d_output`). A `window.open(url, 'it3d-output', 'left=..,top=..')` opens in a plain
  top-level window of class `it3d_output` (title bar, no address bar) hosting a webview made from
  the same environment and handed to the request (`put_NewWindow`), so the opener link stays and
  the page can move its live WebGL canvas into it (the broadcast output window). The host app
  styles and places it by class name (`window_output_windows.go`). Any other `window.open` keeps
  WebView2's default popup. `left`/`top` place the window's content there (its frame goes around
  that point), since the popup's `window.screenX/Y` report the content's origin, which the page
  saves as the place to reopen at.
- `libs/webview/include/webview.h` (LOCAL-CHANGE): `~win32_edge_engine` calls the controller's
  `Close()` and `webview2_com_handler::release_env()` (new, releases the environment kept for
  `it3d_output`) before releasing, so the WebView2 browser process exits when the window is
  destroyed. The app recreates its window after a GPU-process crash so that a new browser process
  (with Chromium's GPU program cache in use again) serves the reopened match
  (`cmd/infinite-theater-3d/window_gpu_relaunch_windows.go`).
- `webview.cc` (LOCAL-CHANGE): a revision comment for `webview.h`. Go's build cache hashes only
  this package's own folder, so an edit to the header alone silently reuses the stale compiled
  object: bump the revision line with every local edit of `webview.h`.
- Everything else is unmodified: `go.sum` is empty upstream (no dependencies) and is copied as
  such; `examples/`, `webview_test.go`, `CHANGELOG.md`, `README.md`, `.github/` and `.gitignore`
  are omitted (not needed to build).

`basisu/` holds Binomial's Basis Universal encoder and transcoder (https://github.com/BinomialLLC/basis_universal,
commit `99f52d63aa6799cbdaecfe977111dc5ec3b31d47` of 2026-09-01, Go proxy pseudo-version
`v0.0.0-20260901040812-99f52d63aa67`, zip hash `h1:A+TqLPfBibFIO6wxZyjb3rYlCk/Rzu+En46WIXQhExA=`,
Apache-2.0; bundled Zstandard under its BSD license, see `basisu/zstd/LICENSE` and `basisu/LICENSES/`).
It is not a Go module: `internal/basisu` compiles its translation units with cgo (one `u_*.cpp`
per upstream `.cpp`, each a single `#include`) and wraps them in a small C surface. Only these
upstream paths are kept, unmodified: `encoder/`, `transcoder/`, `zstd/zstd.c`, `zstd/zstd.h`,
`zstd/zstd_errors.h`, `zstd/LICENSE`, `LICENSE`, `NOTICE`, `LICENSES/`, `README.md`. Omitted: the
command-line tool, examples, the WebGL/WASM and Python builds, OpenCL kernels' build files, test
images and `zstd/zstddeclib.c`.

`meshoptimizer/` holds Arseny Kapoulkine's meshoptimizer (https://github.com/zeux/meshoptimizer,
tag `v1.3`, commit `9e1f07b159d3cb777f1c67ed31fc11fd117986f4` of 2026-09-25, MIT), taken from the
release's source archive `https://github.com/zeux/meshoptimizer/archive/refs/tags/v1.3.tar.gz`
(SHA-256 `ca4f47d451201593904b9e3067fa54b65db94bc34ab5173864950862b748a145`). It is not a Go
module: `internal/meshopt` compiles its translation units with cgo (one `u_*.cpp` per upstream
`.cpp`, each a single `#include`), and `internal/geocompress` uses them to write
`EXT_meshopt_compression`. Only these upstream paths are kept, unmodified: `src/meshoptimizer.h`,
`src/allocator.cpp`, `src/vertexcodec.cpp`, `src/indexcodec.cpp`, `src/vertexfilter.cpp`,
`LICENSE.md`, `README.md`. Omitted: the rest of `src/` (simplifier, clusterizer, optimizers), the
`gltf/` packer, the JavaScript decoders (the viewer uses the copy three.js ships), `js/`, `demo/`,
`tools/`, `extern/` and the build files.

`ww2ogg/` holds no code: only the license text and the notice of ww2ogg by hcs
(https://github.com/hcs64/ww2ogg, commit `14ed9b0`, BSD-3-Clause style), which
`internal/wwvorbis` ports to Go to repack the announcer's Wwise Vorbis voice lines into Ogg,
and whose aoTuV packed codebook library it embeds unmodified. See
[ww2ogg/NOTICE.md](ww2ogg/NOTICE.md).

## Changes from upstream v1.3.6 (film-decoder)

- `internal/facts/objectives/declared_mode.go`, `declared_mode_test.go`, `decfilm/declared_mode.go`
  (new, LOCAL-CHANGE, nit-hud): the mode a match declares (`DeclareMode`, `decfilm.DeclaredModeOf`),
  from its `GameVariantCategory` and the option set of its film's own game variant (chunk 0), the
  category winning unless it is a container (Fiesta 9 hosts Husky Raid CTF, None 0 is a film
  without stats). Covered by `TestDeclareModeFromRealFilms`, `TestVariantOptionSetsAreDisjoint`.
  Later (nit-hud): the canonical modes Infection, Elimination and Firefight (categories 22, 8,
  42), `ModeOfCategory`, and in `decfilm` the mode constants, `ModeOfCategory`,
  `DeclaredMatchInfo` (the film variant's score to win, time limit, overtime, loadout) and the
  `DotationDeDepart` alias, for Installation 08's map filters, context rules and weapon tiers.
- Mode gates on the declared mode (LOCAL-CHANGE, nit-hud): `replay/porteurs_entrees.go`
  (`GardesDuMode`; `EntreeDuDrapeau` takes the CTF gate, `withFlagIdentity` reads it),
  `replay/build_objectives_live.go` (`FlagInput.ModeDeclared`, the layer gate, `flagFilmSignalsOf`
  sets `FlagFilmSignals.Declared`), `replay/gardes_de_cuisson.go` (`drapeauBalayable`),
  `internal/facts/objectives/flagfilm.go` (`IsFlagFilm` is the declared mode; the three-signal
  rule stays as `SignalsAgree`, a published control), `replay/porteurs_au_sync.go` (passes its
  gate). The three signals dropped every CTF film without a capture burst (f4a81842, Oasis
  CTF:BTB). Tests: `flagfilm_test.go` (the old rule under `SignalsAgree`), `flag_carries_test.go`
  (`flagTestSignals` declares CTF), `porteurs_drapeau_identite_test.go`, `flag_invariant_test.go`,
  `objectifs_phase1_*_test.go`, `emprise_v0_porteurs_research_test.go`.
- `replay/document_schema.go`, `replay/document_chronicle.go`, `replay/structure_test.go`
  (LOCAL-CHANGE, nit-hud): `SchemaVersion` 139 -> 140 (the v140 chronicle entry), so CTF films
  without capture bursts re-decode with their carries (f4a81842 0 -> 6, 70500b45 0 -> 11,
  96809be1 0 -> 2). `replay/flag_declared_mode_test.go` (new): the gate and the carry from
  f4a81842's facts. Then 140 -> 141 (the v141 chronicle entry): Installation 08 passes the score
  to win the film's own variant declares instead of `replay.ScoreTarget`'s name table (seven
  cached matches gain a target, One Flag a6f5464f goes 3 -> 1). The two size caps of
  `internal/depottest/taille_test.go` rise to the chronicle's and `structure_test.go`'s sizes at
  schema 141 (stale since schema 131). `internal/facts/objectives/testdata/objectives_rev.golden`
  is regenerated at constant revision through its gate (`-update-objectives-rev`; the complement
  of 2026-12-01 in `rev.go`): no output of that layer reads `DeclareMode` or `IsFlagFilm`.
- `internal/grammar/score_keyframe_probe_test.go` (LOCAL-CHANGE): an opt-in probe of the score components in a local test film.
- `replay/postures_de_controle_vies.go`, `replay/build_postures.go`, `replay/postures_de_controle.go`,
  `replay/tirs_par_place.go` (LOCAL-CHANGE): a control command attaches to the roster seat of its
  index when the film carries no control place read from its shots (a fire-less film, measured on
  match 1ed01f55 where every command press was dropped as `noPlayer` and a real drop slide at
  film 72.2 s was never published). The seat fallback reuses the shots' rule
  (`nouveauxTireursParPlace`, the `repli_tireur_par_le_siege_de_la_place` fallback); it counts
  `ControlStanceCoverage.CommandsBySeat` and applies to both directions (a place's command in
  `resoudre`, a player's command in `commandeDe`). The slide rule itself is unchanged, sprint
  requirement included. Covered by
  `replay/postures_de_controle_test.go` (`TestCommandeSansTirsReplieeParLeSiege`).
- `replay/document_schema.go`, `replay/document_chronicle.go` (LOCAL-CHANGE): the replay
  `SchemaVersion` bump 130 -> 131 (the v131 chronicle entry) so stored matches on fire-less
  films re-decode with the roster-seat command fallback above; the document's shape is unchanged.

The film-decoder module carries the LevelUp `feat/replay-3d` port on upstream v1.3.6.
Document schema 125, facts schema 23. Local steps 113–122 were renumbered 116–125
after upstream schema 115; see [the rebase inventory](REBASE-v1.3.6.md). Kept capabilities:

- Full-rate tracks (`FullRateTrack`, `Track.FullRate`) with absolute-millisecond times,
  independent of the 33 ms document grid.
- Shot direction from the shooter's aim (`shots_visee.go`, `Shot.P`).
- Aim-only samples for records without a position (`VehicleScan.Aims`).
- Move stick readings from the control view.
- Control-view stances: crouch, slide, jump derived from vertical velocity.
- Shooter identification by control place.
- Drawn weapon per slot (`DrawnWeapons`).
- Damage events per slot (`Damages`).
- Kill cause attribution (`KillCauses`).
- Player gestures: reload, grenade throw, punch (`Actions` / `PlayerAction`).
- Carried ammo reads per life and weapon slot (`AmmoReads`).
- Sub-frame shot offset inside the document frame (`Shot.O`, computed against the
  actual frame interval).
- Blob codec `REPLAYINPUTS30` (upstream v1.3.6 ships `REPLAYINPUTS29`).
- `filmcache` additions for a decode tool that receives an explicit manifest path outside
  the cache layout: `ParseManifest` (renders the entries of a manifest file by its bytes,
  the same `manifestJSON` shape as `Open`) and `NewSource` (a `Source` whose chunks read
  from a caller-given folder, via a `direct` field on `Source` that `Chunk` consults before
  the cache path). These serve `infinite-theater-3d decode --manifest <file>`; `Open` and
  `OpenChunkDir` keep reconstructing the path from the cache layout and are unchanged.
- `decfilm.LoadMapQuantCatalogBytes` (new file `decfilm/catalog_bytes.go`) reads the map
  quantization catalog from its bytes, not a file path: the standalone embeds its reference
  catalog in the binary (`go:embed`, `internal/refdata`). It lives in the facade so the
  `profile` layer, whose sources are fingerprinted, stays identical to upstream.
- `replay/projectiles.go` (LOCAL-CHANGE): `Projectile.Z` publishes the height of each
  flight point (`projectiles[].z`, parallel to `p`), which the decoded sample always carried;
  the 3D viewer draws grenade arcs and bounces through it. `SchemaVersion` 125 -> 126 with its
  chronicle entry (`replay/document_chronicle.go`), the `structure_test.go` reason, the
  regenerated `replay/testdata/document_shape.golden`, and the two size caps it moves in
  `internal/depottest/taille_test.go`.
- `replay/projectiles.go` (LOCAL-CHANGE): `Projectile.FullRate` publishes the flight AT THE
  FILM'S RATE — every raw sample at its own instant, differential integer columns (the projectile
  twin of `tracks[].fullRate`, schema 118) — so the 3D viewer interpolates grenade motion at
  ~60 Hz instead of the 33 ms grid. `SchemaVersion` 126 -> 127 with its chronicle entry, the
  `structure_test.go` reason, and the regenerated `replay/testdata/document_shape.golden`.
  Covered by `replay/projectiles_plein_debit_test.go` (new).
- `replay.ScoreTarget` (new file `replay/score_target_table.go`, LOCAL-CHANGE):
  the `[score_target]` table of LevelUp's `regulation.toml`, measured per variant, ported
  verbatim. The LevelUp application injects the table into `ScoreInput.TargetScore`; the
  standalone has no config file, so the values live in this module and
  `internal/build` sets the input from the match variant. An absent variant returns no
  target (the timeline's safe fallback).
- `replay.MapWeaponPadDTO.Forward` / `.Up` (`replay/map_weapon_pads.go`, LOCAL-CHANGE): the
  spawner's own axes, optional, filled at request time by the standalone from the match's
  `map.mvar`. The viewer holds a `rack` spawner's weapon still in that orientation. The field
  sits in a request-time layer, so the baked fingerprint and `SchemaVersion` do not move; the
  shape golden (`replay/testdata/document_shape.golden`) was regenerated for the stored shape.
- Equipment pads (`replay/powerup_pads.go`, `ground_weapon_pads.go`, `build_ground_weapons.go`,
  `catalog.go`, LOCAL-CHANGE): the `ti=37` pad lane kept only `powerup_*` families, so a pad
  holding a carried equipment (Repulsor, Translocator, Drop Wall...) was never published. The
  rule now keeps every manifest family except grenades and the objects the manifest marks
  `deployed` (new `LabelCatalog.DeployedEquipment`, set by `internal/refdata`). Such a pad
  publishes its family in `weaponPads[].weapon` (`repulsor`), with presence, cycle and dated
  `padPickups` from the same machinery as power-up pads. The document shape and `SchemaVersion`
  do not change; a stored document gains its equipment pads when it is rebuilt.
- `filmshell/catalogue.go` (LOCAL-CHANGE): a second Stalker Rifle family id `0xadb78225`
  (the standard Stalker Rifle, per the owner's 2026-11-15 correction) joins the weapon
  catalogue as a second family per weapon, exactly like the Shock Rifle `0x1a22fee6`:
  its own entry (`Stalker Rifle (standard)`; the bare name stays with `0xdaf193c7`),
  the Stalker's timing (900/300), and a fusion to the base `Stalker Rifle`, so the
  FormulaA canon (`weaponv3.knownWeaponHigh32`) recognizes its high-32. The model
  library already serves `adb78225.glb` (built from the game's own `weap` tags), so
  no model-key alias is needed.
- `internal/grammar/projectile_attaches.go` (new, LOCAL-CHANGE), `recuperations.go` (one
  field) and `movement_states.go` (one channel on the shared walk): `ScanProjectileAttaches`
  returns the raw attach reads of the projectiles that stick (a ti=41 delta record whose
  `object-parent-state` i10 opens the attached gate: parent handle, node, 3 x R(16) pose,
  orientation, byte), read by the frame walk, which locates the record list after an event
  list where the projectile bit scan cannot see it. Covered by
  `internal/grammar/projectile_attaches_test.go` (the ti=41 i3 width and the i10 read on two
  captured records) and the research instruments `stick_marche_research_test.go` and
  `stick_i3_largeur_research_test.go` (`research` tag).
- Stuck projectiles published (schema 128, facts schema 24): `replay/projectiles_attache.go`
  (new) sets `Projectile.Attach` (`projectiles[].attach`: `fromFrame`, `parentSlot`, `node`,
  `pose`) from the first attach read of each published flight, the pose dequantized as Halo
  axes of the parent's node over [-2, 2] u (midpoint convention, range measured on 36 stuck
  grenades in the viewer's animated skeleton; `web/.../attachCalibration.research.test.ts`).
  The reads enter `FilmInputs`/`Options` (`ProjectileAttaches`, scanned in `film_scan_pont.go`,
  observe step `projectileAttaches`) and the facts file (`filmfacts_attaches.go`). To keep
  files under the 500-line cap, the section-1 complement codec moved unchanged to
  `filmfacts_complement.go` and the `Options` defaults to `options_defauts.go`. Chronicle
  v128, `structure_test.go` reason, regenerated `document_shape.golden`; covered by
  `replay/projectiles_attache_test.go` (new) and `projectiles_attaches_research_test.go`
  (`research` tag, also exports the cases the viewer harness reads).
- The detonation of a throw without a published flight (schema 129, facts schema 25): a
  point-blank stick replicates fewer than three positions, so no `Projectile` is published, the
  throw has no `proj`, and its explosion was lost although the film writes it.
  `internal/grammar/grenade_events.go` (LOCAL-CHANGE): `GrenadeThrow.Life`/`HasLife`, the handle
  of the projectile the throw creates, read from the header of its NEW record (where
  `scanGrenadeThrowsJusqua` already reads the slot); one more import (`types`), frozen in
  `revision/ordre_imports_test.go`, and the grammar fingerprint re-pinned at constant revision
  `grammar-2026-11-13.2` (`internal/grammar/testdata/grammar_rev.golden`). Covered by
  `internal/grammar/grenade_life_test.go` (new). `replay/grenades_detonation.go` (new) sets
  `Grenade.Deto` (`grenades[].deto`: `t`, `x`, `y`, `z`) on a throw without `proj` from the
  detonation message naming that handle (reference + 0x400 = the projectile's slot, same
  generation; measured 3,791 of 3,793 linked throws and 153 of 153 flights on 20 stored matches);
  `buildGrenades` became a wrapper of `buildGrenadesEtDetonations`. The lives enter the facts
  file in the section-1 complement (`filmfacts_lancers.go`). Chronicle v129, `structure_test.go`
  reason, regenerated `document_shape.golden`, and the two size caps of
  `internal/depottest/taille_test.go` (stale since schema 127); covered by
  `replay/grenades_detonation_test.go` (new, the 9220185c game-winning stick).
- `replay/ground_weapon_pads.go` (LOCAL-CHANGE): `ReplayDocument.PadCandidates`
  (`padCandidates`, schema 130) publishes the single-apparition clusters the "a pad is a
  recurrence" rule sets aside (`gwPadCandidates`): an item the map placed at rest that nobody took
  never reappears and was dropped (the grapple, repulsor and thruster pads of match 0ace97d0).
  They are not pads; the server promotes the ones a map pad or equipment spawn point confirms
  (`promotePadCandidates`, `cmd/infinite-theater-3d/serve_weapons_doc.go`). `buildWeaponPads` is
  unchanged and wraps `buildWeaponPadsAndCandidates`; the layer entry in `replay/layers.go`, chronicle
  v130, `structure_test.go` reason, regenerated `document_shape.golden`, and the two size caps of
  `internal/depottest/taille_test.go`; covered by `ground_weapon_pads_test.go`. Schema 135:
  `ReplayDocument.PadCandidatePicks` (`padCandidatePicks`) carries the candidates' completed
  occupations (`gwPadCandidates` kept `gwBuildPad`'s picks instead of discarding them; offset like
  the candidates in `buildWeaponPadsAndCandidates`), dated in `replay/build_calques.go` by
  `daterLesCandidats` (`replay/pad_pickup_dating.go`) after the pads, on the native pickups the pads'
  dating left free, so `padPickups` and `coverage.padDating` do not move. The server carries the
  promoted and placed candidates' rows into `padPickups` (deb8c6b1's S7 Sniper and Repulsor pads,
  taken once, kept their weapon drawn without them). Chronicle v135, `structure_test.go` reason,
  regenerated `document_shape.golden`; covered by `TestBuildWeaponPadsPorteLOccupationDuCandidat`
  and `TestLesCandidatsSeDatentApresLesSocles`.
  `gwDropPlaceholderMembers` (new, 2026-12-18) drops the PLACEHOLDER the film creates about 30 s
  before each item really appears on a pad (same tag id, same position, both spawned at rest,
  neither ever picked up — CONFIRMED by the Library's film-item-economy.md section 1b; the
  placeholder's in-game meaning, the placement script's "incoming" object, is INFERRED): within a
  pad, a creation immediately followed by another of the same tag id is the placeholder unless its
  removal is proven before the follower was created, so the pad's occupancy starts at the real
  item instead. `resetsUS` (2026-12-18, `attachWeaponPads`, `buildWeaponPadsAndCandidates`,
  `buildPadChain`, `gwBuildPad`, built by `gwRoundResetInstantsUS` from
  `objectives.RoundIdentity.ResetStartsMS` in `build_calques.go`) replaced the earlier whole-match
  `multiRound` boolean: a round reset re-creates an item on a pad while the previous round's real,
  untaken item still sits there (CONFIRMED by the Library over 12 resets in 8 films), and
  `gwDropPlaceholderMembers` now reads a creation within 1.0 s (`gwRoundResetMarginUS`, a margin
  over the Library's measured 0.17 s spread) of a reset as that reset's re-creation — per
  creation, not gated off for the whole match. A real item kept only this way (status `never`,
  no other removal proof) has its occupancy capped at the reset instead of running unbounded
  (`gwBuildPad`'s `capAtUS`). Known limit, left in `docs/TODO.md`: a placeholder that happens to
  be waiting when a round resets is read as a real item until the reset. No document field, no
  schema bump (a value correction, not a shape change). Covered by
  `ground_weapon_pads_placeholder_test.go` and the keyframe adjusted in
  `TestBuildWeaponPadsPublieLesEcartsQuIlNAPasPuPrendre`.
- The dispensers' grenades and the detonation of a shot one (schema 136, onyx):
  `replay/grenade_items.go` (new) publishes `ReplayDocument.GrenadeItems` (`grenadeItems[]`: `t0`,
  `t1`, `x`/`y`/`z`, rank `r`, `family`, the dispenser's object `holder`, and `deto` when shot) and
  `coverage.grenadeItems`, from what the scan already reads: the ti=37 grenade objects the
  carried-equipment walk reads attached to a dispenser (identity and deletion), their creation
  position (`Pads.Powerups`), and the view A `projectile_detonate` messages no throw or flight owns,
  linked by place and life (measured on Live Fire films deb8c6b1 and 41be1009: deletion and
  detonation in the same packet). Wired from `replay/build_inventaire.go`; `replay/document.go`
  (one field, and the `PadCandidatePicks` comment folded to one line to keep the file at 500),
  `replay/coverage.go`, `replay/layers.go` (`"grenadeItems": grammar.Rev`), `SchemaVersion`
  135 -> 136 with its chronicle entry and `structure_test.go` reason, regenerated
  `document_shape.golden`. Covered by
  `replay/grenade_items_test.go` (new).
- Log and error message text and slog attribute keys translated from French to English (files marked LOCAL-CHANGE); identifiers, comments and research/ unchanged. Second pass: remaining French slog attribute keys and values (coverage logging call sites the first pass missed), plus `diag.Signaler` diagnostic `Message`/`Attrs` text in `internal/grammar`, `internal/facts/fallback` and `internal/facts/objectives`. Left untranslated and documented in the pass's report: the `repli_*` fallback names (`internal/facts/fallback` registries) — they are published into `coverage.fallbacks[]`, referenced by golden test data and `FORMAT.md`, and renaming them is a wire-format change out of this pass's scope; and `Diagnostic.Code` constants (e.g. `grammar.grenade_couverture`) — structured codes compared in code, not prose. Third pass: the `repli_*` registry names still reached server.log as-is through `replay/fallbacks_publication.go`'s "fallback" attribute; `internal/facts/fallback/english_names.go` adds an English snake_case name per registry entry (checked exhaustively by `TestEveryRegistryEntryHasAnEnglishName`) and the log line, plus the "fallback triggered outside the registry" diagnostic, now use it, falling back to the raw name. `coverage.fallbacks[]` and the registry names themselves are unchanged.
- Pings published raw (schema 132, LOCAL-CHANGE, onyx): the film's `PlayerCalloutRequest` message
  (genre 120 of view A, native name recovered from the executable) was read only to stay
  bit-aligned and then discarded whole — no field of it survived anywhere in the decoder. It now
  publishes. `internal/grammar/lecture/paquet.go` (`MessagePlayerCallout`, `CalloutRef`, new):
  the message's R(5), its position dequantized at the same level as a biped's, its three optional
  message references (domains 8, 8, 7) and its two counted reference lists. `lecteur.go` (one
  field, `calloutLu`), `vue_a_charges.go` (`chargeAppelDeJoueur` now stores what it reads instead
  of only skipping bits; `GenreAppelDeJoueur` named), `vue_a_pings.go` (new: `messageAppelDeJoueur`,
  `dequantCalloutPosition`), `vue_a_lecture.go` and `distribuer_tetes.go` (the new `Pings` field
  collected and ranged like the other vue-A message lists). `pings.go` (new): `ScanPlayerCallouts`,
  the per-film channel, same pattern as `ScanProjectileDetonations` (`detonations.go`).
  `types/grammar_monde.go` (`PlayerCallout`, `PlayerCalloutStats`, `CalloutRef`, new). On the
  `replay` side: `film_scan_pont.go`, `film_inputs.go`, `options.go` wire the scan through;
  `replay/document_pings.go` (new) publishes `ReplayDocument.Pings` (`pings[]`: frame, `r5`,
  dequantized `x`/`y`/`z`, up to three raw `ref0`/`ref1`/`ref2` and two raw `list1`/`list2`, all
  `omitempty`) and `coverage.pings`, wired from `build_inventaire.go`; `replay/layers.go`
  (`"pings": grammar.Rev`). **Which of the three references is the pinging player and which, if
  any, is the marked target is NOT decided here** — all three, and both counted lists, are
  published in message order, never relabeled; a later cross-check by per-tick player position
  (the Library's decode, `docs/research/hud-pings-nameplates.md`) is meant to settle that.
  `SchemaVersion` 131 -> 132 with its chronicle entry (`document_chronicle.go`), the
  `structure_test.go` reason, and the regenerated `replay/testdata/document_shape.golden`. Covered
  by `internal/grammar/vue_a_pings_test.go` (new: the bit-level read, and the channel's
  publish-without-threshold rule) and `replay/document_pings_test.go` (new: the coverage identity
  and the raw passthrough of refs/lists).
- Event drops (LOCAL-CHANGE, infinite-theater-3d; docs/EVENT-DROPS.md): `film-decoder/replay/document_actions_joueur.go` (`EntityDamage`, `buildEntityDamages`: the `damage_aftermath` messages on an entity without a published life track, a vehicle or an object, published in `entityDamages` instead of dropped as `damagesNoTrack`, counted in `coverage.playerActions.damagesToEntities`; `keepKillCausesOfPublishedTracks` keeps every cause, since the served context reads kill victims from them), `document.go` (`ReplayDocument.EntityDamages`), `build_inventaire.go`, `layers.go` (`"entityDamages"`), `grenades.go` (`locateThrow` places a throw the two sources miss on the thrower's nearest sample, `biped_nearest`, or the birth nearest in time, `projectile_nearest`, instead of dropping it), with their tests in `document_actions_joueur_test.go` and `grenades_auteur_test.go`.
- Hit damage reporting modifier (schema 142, facts schema 26, LOCAL-CHANGE, infinite-theater-3d,
  2026-12-01): `damage_aftermath` reads the modifier (`FUN_1406d310c(10)`, the dead-state's ten-value
  enum) that `chargeDegatsApres` skipped; it is kept, values 0 to 9 only. On 20 films the same-source
  damage nearest each of 449 dead-states carries the dead-state's category 96 % of the time.
  `internal/grammar/lecture/actions.go` (`ActionModificateurLu`, `Modificateur`, `PoserModificateur`:
  the value in `Drapeaux`' high nibble, the size stays 16), `internal/grammar/vue_a_charges.go`
  (`modificateursDeDegats`), `internal/grammar/actions_du_film.go`, `types/grammar_actions.go`
  (`FilmActionMessage.Modifier`, `HasModifier`), `replay/filmfacts_actions.go` (`faHasModifier`),
  `replay/filmfacts_fichier.go` (`SchemaDesFaits` 26), `replay/document_actions_joueur.go`
  (`Damage.Category`, the engine name, absent for None), `replay/document_schema.go` (142),
  `replay/document_chronicle.go` (v142), goldens `types/testdata/shapes.golden` and
  `replay/testdata/document_shape.golden`; tests `internal/grammar/vue_a_modificateur_test.go` (new) and
  `replay/document_actions_joueur_test.go`. `grammar.Rev` -> `grammar-2026-12-01.2` (its output gains the
  value); source, killsource and objectives keep their revisions (none reads the action messages), their
  goldens regenerated with notes; the chronicle's size cap rises to its schema-142 size.
- Hit region (schema 155, facts schema 30, LOCAL-CHANGE, infinite-theater-3d, 2026-12-12): `damage_aftermath`
  keeps the R(4) `FUN_1407f1f24` that `chargeDegatsApres` skipped, the hit part: the victim model's runtime
  damage part of the hit node (the gated R(10) `FUN_1407f1e4c` before it) plus one, 0 for no node. On
  512155b9 and 7d798138 (425 damages) it is a function of that node equal to `hlmt 09ab2219` damage
  info/nodes[n] runtime damage part + 1, and all 11 Headshot hits are 3 (head). `internal/grammar/lecture/actions.go`
  (`PartieTouchee`, `PoserPartieTouchee`, `Generation`: the value in Gen[1]'s free high bits, the size
  stays 16), `internal/grammar/vue_a_charges.go`, `internal/grammar/vue_a_actions.go`,
  `internal/grammar/actions_du_film.go`, `types/grammar_actions.go` (`FilmActionMessage.HitPart`,
  `HasHitPart`), `replay/filmfacts_actions.go` (`faHasHitPart`), `replay/filmfacts_fichier.go`
  (`SchemaDesFaits` 30), `replay/document_actions_joueur.go` (`Damage.Region`, `hitRegionNames`: gut,
  chest, head, left_arm, left_leg, right_arm, right_leg on the Spartan), `replay/document_schema.go`
  (155), `replay/document_chronicle.go` (v155), `grammar.Rev` -> `grammar-2026-12-12`, killsource and
  objectives at constant revision with their goldens regenerated, goldens `types/testdata/shapes.golden`
  and `replay/testdata/document_shape.golden`; tests `internal/grammar/vue_a_partie_touchee_test.go`
  (new), `replay/document_actions_joueur_test.go`; research `internal/grammar/hit_region_research_test.go`.
- A pad weapon rests on its pad until it first moves (LOCAL-CHANGE, onyx, 2026-12-05): a `spawned` world
  object whose life track starts after its creation lay at its creation position until that track's first
  sample (`gwRestUntil`, `ground_weapon_bounds.go`; field `gwPickupObject.RestUntilUS`). The pad chain counts
  that rest as an occupancy ending there (`gwAtRestOf`, `gwBuildPad`, `gwPickupPadGaps`) and the ground weapon
  layer starts the object at its first move (`buildGroundWeaponItems`). Before, the whole life was published
  at the final resting place from creation and the pad drew empty. Test
  `replay/ground_weapon_rest_until_test.go`. `replay/document_schema.go` 142 -> 143, `replay/document_chronicle.go`
  (v143), `replay/testdata/document_shape.golden` restamped through its `-update` gate, the chronicle's size cap
  raised to its schema-143 size (`internal/depottest/taille_test.go`). Schema 144 (pad-weapon-knock): that
  occupancy's window stays open, tLow one frame before the first move (`gwRestLastOnPad`), tHigh at it; 143
  collapsed it to tLow == tHigh, which `padStateAt` reads as "never emptied". Chronicle v144, shape golden
  restamped, size cap 4521; test `TestGwBuildPadKnockedWeaponWindowStaysOpen`. Schema 145 (ground-weapon-track):
  `GroundWeapon.Flight` (`GroundWeaponFlight`: t0, p, z, fullRate), the object's life track kept on
  `gwPickupObject.Life` and published through the projectiles' `volPublie` (`gwFlightOf`); chronicle v145, shape
  golden regenerated, size cap 4533; test `TestGroundWeaponItemsPublishTheFlight`.
- Object pushes (schema 146, facts schema 27, LOCAL-CHANGE, onyx, equipment-use-effects): every
  `EquipmentObjectKnockedBack` (105) with no `EquipmentKnockbackPlayer` (104) of the same reference 0 after it is
  kept (`grammar.ScanAllKnockbacks`, `pousseeDObjet`; `ScanKnockbacks` wraps it; the event type
  `grammar.ObjectKnockback` lives in `internal/grammar`, not `types`, whose bytes the source layer hashes) and published as
  `objectKnockbacks` (t, object, gen, by, effect) with `coverage.knockbacks.objects` / `objectsBeforeOrigin`
  (`replay/document_knockbacks.go`); the facts file carries them after the player pushes
  (`filmfacts_poussees.go`). Chronicle v146, shape golden regenerated, size cap 4545; tests `TestPousseeDObjet`,
  `TestObjectKnockbacksArePublished`, `TestObjectKnockbacksFactsRoundTrip`.
- Vitality from the frame's last record (schema 147, LOCAL-CHANGE, onyx, shield-refill): `decimateTracks`
  (`replay/tracks_publication.go`) still keeps a frame's first record for position, aim and scope, but every
  later record of the same frame sets the point's `sh`/`hp` when it carries them (`vitaliteDuDernierRecord`):
  a recharge's closing q 64 i5 record is often the frame's second, and was dropped (bar stuck at 0.984).
  Chronicle v147, shape golden restamped, size cap 4558; test `TestVitaliteDuDernierRecordDeLaFrame`.
  Same schema, grammar `grammar-2026-12-05.3`, facts schema 28: the walk keeps the i4/i5 of biped records
  without position (`internal/grammar/vitales_sans_position.go`, `ScanBipedVitalsOnly`; a player standing
  still sends no i0), carried by the facts file (`replay/filmfacts_vitales.go`) and merged into the points
  (`replay/tracks_vitales_seules.go`: the frame's later record, or a held point at the life's last position
  when the next position is unchanged). killsource and objectives keep their revisions (goldens regenerated);
  killsource's chronicle rank `killsource-2026-09-27` rotated into its second archive (file at 500 lines).
  Tests `TestVitalesSansPosition*`; chronicle cap 4562.
  Schema 148, grammar `grammar-2026-12-05.4`, facts schema 29 (nothing a biped reader decodes is dropped):
  `noterLaVisee` reads an aim through any walk-ported component before i21 (`visees_lues.go`); `noterLaVitalite`
  keeps every non-position component of a record without i0 at its walk start bit (i1 incl. the raw R(96) path,
  i2 with its R(8) roll, i3, i4, i5, i21's tail, the record mask); the aim bit scan behind the walk keeps what it
  crosses (`offline_aim_only.go` `viseesDerriereLaMarche`, `matchAimOnlyRecordVit`); i1/i2/i3 readers capture
  what they skipped (`offline_aim.go`); the walk counts every record's components (`composantsAvecI0/SansI0`).
  The facts file carries every vitality field and the new direction fields for positions and position-less
  records (`replay/filmfacts_complet.go`, `filmfacts_vitales.go`); `tracks[].fullRate` gains the vitality
  columns `vitT, sq, rc, dl, hp` with every i4/i5 record of the life, seated ones included
  (`replay/tracks_vitales_seules.go` `ecrireLesVitalites`). Shape golden regenerated; chronicle cap 4576;
  killsource/objectives goldens restamped at constant revision. Test `TestRecordsSansPositionHorsDeLaMarche`
  (000d5950 mini reel counts), `TestVitalesSansPositionFactsRoundTrip` extended.
- The body's own velocity is published (schema 169, LOCAL-CHANGE, infinite-theater-3d, body-velocity):
  `replay/tracks_plein_debit.go` `ajouterLaVitesse` adds the `velT, vx, vy, vz` columns to `tracks[].fullRate` from
  each position record's i1; `document_schema.go` 166 -> 169 (167 and 168 are taken) and its chronicle entry. Test
  `TestLePleinDebitPublieLaVitesse`.
- Zone modes name their captures (schema 149, LOCAL-CHANGE, onyx, stronghold-states): `replay/document_schema.go`
  148 -> 149 and its `replay/document_chronicle.go` entry, so stored Strongholds, Total Control and Land Grab
  documents re-decode. The fix itself is first-party (`internal/build/options.go` `objectiveFamily` now names
  the zone family from the declared mode; the carrier gates have no zone, so these films named no
  zone_captures/zone_secures and published no `zoneStates`). Shape golden restamped (fingerprint unchanged);
  chronicle cap 4589 (`internal/depottest/taille_test.go`). Test `internal/build` `TestObjectiveFamilyOfDeclaredMode`.
- Charged shots are marked (schema 150, LOCAL-CHANGE, onyx, shot-charge): `replay/document_schema.go`
  149 -> 150 and its `replay/document_chronicle.go` entry, so stored documents re-decode;
  `replay/shot_charge.go` sets `shots[].charged` from the battery gauge's release jump after a held
  drain run; shape golden re-frozen (also absorbs the equipment pad fields of the placed-objects change,
  which had not re-frozen it); chronicle cap 4604 (`internal/depottest/taille_test.go`). Tests replay
  `TestMarkChargedShots`.
- Matchmaking shot dispenser grenades detonate (schema 151, LOCAL-CHANGE, shot-pad-grenades):
  `replay/grenade_items.go` `grenadeItemEndAfterUS` 66 ms -> 250 ms (a matchmaking film reads the shot
  grenade's deletion 117 to 168 ms after its detonation, 205e48d5; custom games in the same packet), and a
  shot grenade's `t1` is its detonation's frame; `replay/document_schema.go` 150 -> 151 with its chronicle
  entry so stored documents re-decode; shape golden restamped; chronicle cap 4617. Test replay
  `TestShotDispenserGrenadeDeletedPacketsLater`.
- Genre 30 payload (`biped_equipment_activation`, LOCAL-CHANGE, onyx, equipment-use-effects): ported from reader
  0x142f16ad8 with the Library's widths (film-format research) in `internal/grammar/vue_a_charge_activation.go`; the
  view-A list no longer stops at it (it still does on mode 3 with the +0x20 flag set, the cold path unread).
  `grammar.Rev` -> `grammar-2026-12-05`, `killsource.Rev` -> `killsource-2026-12-05`, `objectives.Rev` ->
  `objectives-2026-12-05`, their goldens regenerated; test `TestChargeActivationDEquipementLitSaLargeur`.
  Enum 3 with +0x20 set reads its target (`lireCibleDActivation`: kind and handle as `consume140c9e990`, the +0x2C
  vector as `consume140c9e738` with record state 1), so the list no longer stops there: `grammar-2026-12-05.2`,
  `killsource-2026-12-05.2`, `objectives-2026-12-05.2`, goldens regenerated.
- Genre 13 payload (`motor_system_interruption`, LOCAL-CHANGE, infinite-theater-3d, 2026-12-18): ported from reader
  0x142ef8f44 -> 0x142ef47c8 (descriptor 0x144724ce0, apply 0x142ef7848) with the Library's exe read (CONFIRMED
  static read; a walk over real films was still running on the Library's side at port time) in
  `internal/grammar/vue_a_charge_interruption.go`; the view-A list no longer stops at it. 1 bit `sel`: set reads a
  7-bit action key (0..99, else the message is refused like an unknown genre) and the slot is -1; clear reads a
  2-bit motor slot index and the key is -1; then 1 bit `flag`. Kept on `br.interruptionMoteurLue`
  (`lecture.MessageDInterruptionMoteur`), not yet exported to `FluxVueA` or the document; reading more of a tick
  can change document values on a film that carries genre 13, so `grammar.Rev`/goldens are left unbumped for the
  lead to sequence. Test `TestChargeInterruptionMoteurLitSaLargeur`, `TestChargeInterruptionMoteurGardeSesValeurs`,
  `TestChargeInterruptionMoteurCleHorsPlageEstRefusee`, `TestGenre13NEteintPlusLaLectureDeLaVueA`.
- Genre 117 payload (`EquipmentTranslocatorTeleportEffects`, LOCAL-CHANGE, infinite-theater-3d, 2026-12-18): ported
  from reader 0x140f04fb8 (descriptor 0x144724c48, apply 0x140998434) with the Library's exe read (CONFIRMED) in
  `internal/grammar/vue_a_charges_execution.go` (`chargeTeleportationDuTranslocateur`); the view-A list no longer
  stops at it. 1 bit gate, if set R(32) the `eqip` tag id (not an "effect id"; a present id of 0 is refused like
  an unknown genre), then two quantized positions (departure, arrival) at `niveauPosition` on the grammar's own
  position tables, the same read `chargeEffetsDeTeleportation` (genre 116) already uses. Values are not kept on
  the reader and not exported: this only keeps the list reading past the 117 head so a following message (genre
  15 Script, most often) is no longer dropped; `grammar.Rev`/goldens unbumped. 2026-12-18: the reader now
  keeps the two positions it reads (`br.translocListeLu`, `lecture.MessageDeTranslocateurListe`); a mid-tick
  message (`len(out.Genres) > 1`, the same test genre 36's fire messages already use) is collected with its
  first reference into `FluxVueA.Translocations` -> `p.VueA.Translocations` (`vue_a_lecture.go`,
  `distribuer_tetes.go`), and `canalDesTeleportations.Tete` (`transloc_events.go`) now publishes each one as a
  `types.TranslocatorTeleport` alongside the head-of-tick scan's own; the head itself is never collected
  twice (the mid-tick condition excludes it). No existing output changes for a film with no mid-tick 117
  (no Rev bump). Test `TestChargeTeleportationDuTranslocateurLitLaBorneParDefaut`,
  `TestChargeTeleportationDuTranslocateurSansIdentifiant`,
  `TestChargeTeleportationDuTranslocateurIdentifiantNulEstRefuse`, `TestGenre117NEteintPlusLaLectureDeLaVueA`,
  `TestGenre117MiTickRejointLaSortie`, `TestGenre117TeteNEstPublieeQuUneFois`.
- Genre 93 payload (`activate_spartan_ability`, LOCAL-CHANGE, infinite-theater-3d, 2026-12-18): ported from reader
  0x142ef8d94 (descriptor 0x144724c78, apply 0x142ef7510) with the Library's exe read (CONFIRMED,
  lan-film-format.md "Genre 93") in `internal/grammar/vue_a_charge_spartan.go`; the view-A list no longer stops
  at it for the deactivate form or slots -1/0/1. 15-bit sequence number, 1-bit deactivate flag (if set, nothing
  more is read), else a 2-bit slot minus 1 (-1..2); slots -1 and 1 read nothing further; slot 0 adds a 2-bit
  value (+0x18) and a 24-bit unit direction (+0x0c). Slot 2's target sub-struct has no single exact width in the
  doc ("from 20 bits up", conditional fields) and is not ported: it is refused like an unknown genre. In the
  stored films all 11 real genre 93 messages are the deactivate form. Kept on `br.activationSpartanLue`
  (`lecture.MessageDActivationSpartan`), not yet exported to `FluxVueA` or the document; `grammar.Rev`/goldens
  left unbumped. Test `TestChargeActivationSpartanDeactivate`, `TestChargeActivationSpartanSlotMoins1Et1`,
  `TestChargeActivationSpartanSlot0`, `TestChargeActivationSpartanSlot2EstRefusee`,
  `TestGenre93NEteintPlusLaLectureDeLaVueA`.
- Genre 36 old-build hit kind gate (`action_weapon_fire`, LOCAL-CHANGE, infinite-theater-3d, 2026-12-18): a fire
  message with one component (a HIT on an object) reads a 3-bit hit kind field in `lireCiblesEtComposantes`
  (`internal/grammar/vue_a_charges_tir.go`) that films of major version 37, 38 and 39 (HI_1_8_0, HI_1_9_0,
  HI_1_10_0) do not write (CONFIRMED by the Library from the exe and a walk over real films, lan-film-format.md),
  misreading every field after it for the rest of the tick. `GrammaireBalayage.HitKindAbsent`
  (`internal/grammar/profil_balayage.go`), derived per film from its major version
  (`hitKindAbsent`/`maxMajorVersionWithoutHitKind`, never from the genre's own declared version), skips the read
  and treats the hit kind as 0 (no composite block) on those majors; the current build (1.13) is unaffected. The
  boundary between 39 (field absent) and the first major that writes it is INFERRED at 40 (no major-40 film in
  the cache). Test `TestHitAncienneFormeLueSousMajeureAncienne`,
  `TestHitAncienneFormeLueSousMajeureActuelleDesaligne`, `TestHitFormeActuelleLueSansLeGate`,
  `TestTickAvecHitAncienSuiviDUnGenreDejaSupporte`.
- Genre 36 old-build position tail gate (LOCAL-CHANGE, infinite-theater-3d, 2026-12-18): major-37 films (HI_1_8_0)
  also omit the message's position tail in `lireQueueDuTir` (`internal/grammar/vue_a_charges_tir.go`): no 1-bit
  "position present" gate and no position after `consumeGateR(7)`; majors 38-39 write this tail (only the hit
  kind above is missing). CONFIRMED by the Library from the exe and a walk of the stored major-37 film
  (lan-film-format.md): with both gates it reads 20,898 of 20,962 ticks to their end marker with zero desync.
  `GrammaireBalayage.FireTailAbsent` (`fireTailAbsent`) is derived from the film's OWN PER-GENRE VERSION TABLE
  (genre 36 declared at version 2, `versionTirArmeFormeAncienne`), not its major version — unlike `HitKindAbsent`,
  which the table cannot carry (the hit kind field was added without a version bump). This replaces the earlier
  "known limit" note (hits followed by genre 30 after 17 hits, suspected build-specific genre renumbering): the
  cause was this missing tail misaligning the reader into the next message, not a renumbering.
  `lireEnteteTir36`/`lireCorpsTir36` (`internal/grammar/fire_events.go`) stop at the head's flags `i`/`j` and
  never reach this tail, so they need no gate. Test `TestHitMajeure37SuiviDUnGenreAvecLaQueueAbsente`,
  `TestFireTailAbsentVientDeLaTableDuFilm`.
- Per-genre view-A readability, replacing all-or-nothing (LOCAL-CHANGE, infinite-theater-3d, 2026-12-18): a film's
  per-genre version table no longer refuses the WHOLE view A when one entry differs from native
  (`classeDesGenres`, `internal/grammar/vue_a_versions.go`) — only a cardinal of 0 or over the native 123 does.
  A differing entry is read at its KNOWN OLD FORM when registered (`genresDeFormeAncienneConnue`: genre 36 at
  version 2, the fire-tail form above); any other differing entry becomes that film's EXCEPTION for its genre
  (`genresExceptions`), and `chargeDuGenre` (`internal/grammar/vue_a_charges.go`) reads no charge for it, so a
  message of that genre stops the tick where it is met, same as a genre the reader has no charge for at all
  (confirmed on HI_1_8_0: genre 35, `request_weapon_fire`, differs and is unregistered; genre 36 does not,
  once its old form is registered). Test `TestGenresExceptions`, `TestChargeDuGenreRefuseUnGenreException`,
  `TestLectureSArreteSurUnGenreExceptionSansLireLaSuite`, `TestLectureSArreteSurUnGenreAuDelaDuCardinal`.
  2026-12-16: the reader keeps each value it reads (`br.activationLue`, `lecture.MessageDActivation`, same bits),
  view A collects each message with its references (`VueA.Activations`), and `grammar.ScanEquipmentActivations`
  publishes them raw (`types.EquipmentActivation`, new files `internal/grammar/activations.go`,
  `internal/grammar/lecture/paquet_activations.go`, `types/equipment_activation.go`); no existing output changes,
  so no Rev bump; test `TestChargeActivationDEquipementGardeSesValeurs`.
  The replay document publishes them raw as `equipmentActivations[]` (`replay/document_equipment_activations.go`,
  FilmInputs/Options field, scan bridge, layer `equipmentActivations`), `SchemaVersion` 155 -> 156, shape golden regenerated.
- Pings read from their game events (schema 133, LOCAL-CHANGE, onyx): none of the stored films
  carries a genre-120 request; a ping is two `PlayerGameEventSmall` (genre 82) of one packet, the
  feed line (text 0xfa73402f, or 0x34078605 for "Enemy at"; pinger in text sub-type 1, location
  string id in sub-type 3) and the marker (properties 0x436d4d78 and 0x907156d5, the pinged spot),
  each sent to the pinger and to every teammate. `lecture/paquet.go` (`EvenementCourt`,
  `EntreeDEvenement`, `ProprieteDEvenement`, `VueA.Evenements`, new), `lecteur.go` (two fields),
  `vue_a_charges_sacs.go` (`lireSacDeProprietes` keeps each property's name, tag, 32-bit value or
  dequantized position, reading the same bits; `evenementCourt`), `vue_a_lecture.go` and
  `distribuer_tetes.go` (every genre-82 event collected, not only killer/victim pairs),
  `vue_a_pings.go` (`dequantPositionDeMessage` extracted from `dequantCalloutPosition`), `pings.go`
  (`pingsDesEvenements`: one ping per feed line sent to its own pinger, paired with that
  recipient's marker). `types/grammar_monde.go` (`PlayerCallout.FromEvent`, `Pinger`, `Enemy`,
  `Kind`, `Location`, `Text`; `PlayerCalloutStats.Events`), `replay/document_pings.go` (`event`,
  `pinger`, `enemy`, `kind`, `location`, `text`; `coverage.pings.fromEvents`). `SchemaVersion`
  132 -> 133 with its chronicle entry, the `structure_test.go` reason and the regenerated shape
  golden. Covered by `internal/grammar/pings_evenements_test.go` (new) and
  `replay/document_pings_test.go` (`TestBuildPingsFromEvents`). Schema 134: the marker's position
  property is read and dequantized on the played region's tables (`vueA.positions`, as the
  detonations), not the profile's (`vue_a_charges_sacs.go`; `dequantPositionDeMessageSur` in
  `vue_a_pings.go`); on the profile's, f5454b2a's pings landed 20 units above the floor.
  2026-12-24 (fix/ping-feed-lines, `grammar-2026-12-24.2`): the feed line text ids were misnamed.
  By the game's string table 0xfa73402f is "Enemy at %s" (one enemy), 0x34078605 "%i Enemies at
  %s" (sub-type 4 the count) and 0x5752b16e the location line (event type 400, pinger and place slots), now accepted. `pings.go` names
  them, sets `Enemy` on both enemy lines and exports `EnemiesOfPingLine`;
  `replay/document_pings.go` keeps its shape and reads both document shapes through
  `Ping.EnemyCount` (text id, then the older `enemy` rule). Tests `TestPingLinesByText`,
  `TestPingEnemyCountOldDocuments`, `TestLedgerPingTypes`.
- Grapple pulls of an object (schema 136, LOCAL-CHANGE, onyx, nit-grapple): when the hook aims
  at an object, the i59 tag==3 body's prefix carries the object's reference instead of a position
  and the attach is label 6, not 3. `grapple_state.go` returned on `!PosCarte` and on any label but
  2 and 3, so no such grapple was ever read (2b58d3c0, Recharge: the Shock Rifle grappled off its
  pad). `internal/grammar/components_biped_anchor.go` publishes the body's three references
  (`AbilityNonPredictedState.Ref`, `Source`, `Target`, `AbilityAnchorRef`, `readAnchorRef`, same
  bits) and names label 6 (`anchorInnerObjectAttach`) and the category base 0x200
  (`anchorRefBase`); `grapple_state.go` publishes a fire or an object attach whose prefix names an
  object (`types.GrappleRead.HasTarget`, `TargetSlot` = 0x200 + value, `TargetGen`).
  `replay/grapple_items.go` (new) builds the pull: the fire (or attach) to the carrier's native
  pickup of that object's family within 2.5 s of the attach, anchored on the object's creation
  position, and publishes `GrappleLine.Item` (`obj`, `w`, `ta` the attach) beside the pulls toward
  a point, counted in `coverage.grapple` (`itemFires`, `itemAttaches`, `itemPulls`,
  `itemUnresolved`, `itemNoPickup`); `grapple_lines.go` leaves object reads out of the point pass.
  The pass runs after the pickups and pads (`build.go`, `build_calques.go`
  `poserGrappinsSurObjet`). The facts codec carries the three fields (`filmfacts_encode.go`,
  `filmfacts_decode.go`, magic `REPLAYINPUTS31`, `golden_inputs_test.go`'s previous magic). Covered
  by `internal/grammar/i59_objet_test.go` and `replay/grapple_items_test.go` (new, the film's own
  values).
- Shots of a player standing still (schema 137, LOCAL-CHANGE, onyx, nit-shock): a biped
  replicates its position only when it changes, so a still shooter has no sample within
  `shotPosToleranceUS` (120 ms) of his shot. 2b58d3c0 (Recharge) lost all three of its Shock Rifle
  records that way (134, 150 and 133 ms from slot 512's nearest sample, `noSlot` 3, no shot in the
  ledger), though the samples on either side carry the same quanta. `replay/shots.go`
  (`slotTrack.posee`): past the tolerance, a shot takes the held position when the samples that
  bracket it are equal; used by `tirParLUnite`, the slot path of `buildShots`, and `slotFor`
  (`replay/coverage_decoder.go`). Covered by `replay/shots_tenue_test.go` (new).
- Fire records after the head of the message list (LOCAL-CHANGE, onyx, nit-shots): the fire
  channel read only the `action_weapon_fire` (genre 36) record at the HEAD of a delta packet's view
  A; a fire record anywhere else in the list was never read, although the single read of view A
  (`lireLaVueA`) crosses it in full. Measured with the decoder's own reading: 1 729 of 5 511 fire
  records on ec3a25f8, 178 of 2 455 on 0d4244de (2 560 and 252 with the film's world widths); with
  them, each shooter's consecutive fire numbers go from 2 231 to 4 488 pairs (ec3a25f8) and from
  2 035 to 2 359 (0d4244de), so they are distinct shots, not repeats. `internal/grammar/vue_a_lecture.go`
  records the first bit of each genre-36 message after the head (`FluxVueA.Tirs`),
  `distribuer_tetes.go` (`rangerLaVueA`) publishes those below `PremierPresume` in
  `lecture.VueA.Tirs` (`internal/grammar/lecture/paquet.go`), and `fire_events.go` reads each with
  the head's grammar (`lireCorpsTir36`, split out of `lireEnteteTir36Sous`; `FireEvent.Rank`). A
  head fire record whose header runs past the payload was dropped; it is kept with its instant
  (`FireEvent.Truncated`, no shooter index, its unit when the reference fits). Covered by
  `internal/grammar/fire_events_liste_test.go` (new, a real packet of 0d4244de).
- Every fire record is a shot (schema 138, LOCAL-CHANGE, onyx, nit-shots): the shots layer dropped
  a record without a shooter sample within 120 ms (`noSlot`, `outOfWindow`), with two candidate
  slots (`ambiguous`), with no published track (`unpublished`, both gates), with no slot or bridge
  at all (the early return of `buildShots`), and the vehicle gate's `noRide`, `ambiguous` and
  `unplaced`. The 120 ms window and the gate order stay (a rider has no biped sample, so the vehicle
  gate must see his shot first); what neither gate places is placed by `replay/shots_remplissage.go`
  (new, `remplirLesTirs`, called after `attachVehicleShots` in `build_calques.go`): interpolated
  between the shooter's samples of the same life, the nearest sample of the life the instant
  extends, his last known position, or none (0, 0). Never across a death or a respawn. The source
  is published per shot (`Shot.Pos`, `ps`) and counted in `coverage.shots.position`; an ambiguous
  shot takes the slot nearest in time (`slotLePlusProche`, `replay/shots.go`) and is flagged; the
  aim falls back to the slot's last known reading (`coverage.shots.aim.lastKnown`,
  `replay/shots_visee.go`). `attachVehicleShots` returns what it did not place
  (`replay/vehicle_shots.go`), `build_pistes.go` keeps the shots of unpublished tracks, and a shot
  before the origin lands on frame 0 (`poseurDeTirs.instant`). Covered by
  `replay/shots_remplissage_test.go` (new: still, slow, respawn, recycled slot, after the last
  death, no sample, before the origin; available = published in each), and the changed
  `TestBuildShots_RejectsAmbiguous` and `TestTirEnVehiculeSansTrajectoirePubliee`.
- Kill weapons with no key (LOCAL-CHANGE, nit-reticles, 2026-12-01):
  - `decfilm/film_table.go` (new; moved out of `decfilm/decfilm.go`, which sits at the 500-line
    cap of `internal/depottest`) exposes the film's own player table (`FilmPlayerTable`,
    `ScanFilmPlayerTable`, the internal `grammar.ScanFilmPlayerTable`). Installation 08 adds its
    seats to the death feed when it maps a kill feed gamertag to a xuid, because a killer who
    never died (a human against bots) had no xuid and every line credited to him was dropped.
  - `killicon/data/rules.tsv` gives GGGL entry 3 (the spike grenade, sprite 49) the weapon key
    `hinf_spike_grenade`. It adds the rule `PORTEUR 1a043c29` for the Falcon's grenade launcher
    mount (sprite 87, `hinf_falcon_gl`). Its three tags (`246b03de`, `674a7d69`, `a859230a`) name
    one carrier but two bank roots, so no BANQUE rule could reach them. The header now reads
    `regles=58`.
  - `killicon/killicon_test.go`: `TestUnEffetPartageParPlusieursChassisNObtientAucuneIcone`
    exempts a line whose single declared carrier has a PORTEUR rule (`tranchePar1Porteur`, in
    the new `killicon/killicon_porteur_test.go`, which also explains the counts; the file stays at
    its frozen 610 lines). `TestCouvertureParClasse` now expects ARME {117, 108}, MELEE {16, 16}
    and VEHICULE {91, 53}.
  - `killicon/data/rules.tsv` adds `NOM Scrap Cannon` (sprite 14, no weapon key; `regles=59`): a
    weapon's kill feed sprite is the `name` of its UI display info block (a StringID that the
    atlas naming table `bitd 8646f61a` names), checked on the MA40 AR (`assault_rifle`, sprite 2),
    and four of the six Scrap Cannon `weap` tags name `gatling_mortar`. The comment that listed
    `tur_bt_gatlingmortar` as a naming conflict records the resolution.
  - `damagetag/data/labels.tsv`: `4785ef5e` and `8cf1b446` (proj `107f91c3`, fired only by the
    Scrap Cannon) become ARME "Scrap Cannon"; `00002805` and `00002b4f` (the Spartan's boarding and
    eviction melee damage, bipd `058c3b04` +0x920 / +0x958, damage type name `melee`) become MELEE.
- Kill-feed lines the kill decoder dropped (LOCAL-CHANGE, nit-reticles, 2026-12-01; `killsource.Rev`
  `killsource-2026-11-10` -> `killsource-2026-12-01`, chronicle entry in
  `internal/facts/killsource/rev_chronique.go`, golden regenerated through its gate):
  - `internal/facts/killsource/roster_second_indice.go` (new), `roster.go`,
    `roster_table_pinning.go` (`MotifSecondIndex`): a player the film's table seats at one index
    and the replication writes at another gets the second index (27de812c, 16 lines).
  - `internal/facts/killsource/index_motif_deplace.go` (new), `index_motif.go`, `roster.go`,
    `roster_table_pinning.go` (`MotifMoved`): a xuid the replication moves from one index to
    another (one contiguous run per index) keeps its final index instead of voiding every motif
    reading of the film (ef9b4d99 becomes publishable line by line: 141 -> 183 lines).
  - `internal/facts/killsource/hybrid_autre.go` (new), `hybrid.go`, `kill.go` (`Stats.OtherSource`):
    time 3b publishes a death whose dead-state, at the feed line's own packet, names a third player
    as the source (23 lines on 18 films; all 23 are the victim's teammates), with the feed's credit
    and `Diverges`.
  - `internal/facts/killsource/match_paquet.go` (new), `hybrid.go`: a self-sourced death at the feed
    line's own packet passes with a catalogued tag under 0x10000 (2 lines).
  - `internal/facts/killsource/kill.go`, `decode.go`: `Result.FeedXUIDs`, the kill feed's
    gamertag -> xuid map (a killer who joined in progress and never died, 96809be1).
  - Tests: `source_autre_test.go`, `index_motif_deplace_test.go` (new), `index_motif_test.go`
    (`TestLeMotifDonneUnSecondIndiceAuSiegeDeLaTable` replaces the duplicate refusal).
  - `types/testdata/shapes.golden` (revisions line; it was also behind on `grammar.Rev`) and
    `replay/testdata/bots_*.json` (`killsourceRev` only): restamped to the new revision. The bots
    files were not regenerated (the gate lives in LevelUp's `internal/replaybuild`); none of these
    changes reads BOT_METADATA.
- Layer revisions decided for the pings, grapple and fire-record changes (LOCAL-CHANGE, nit-grenades2,
  2026-12-01), so `revision.TestChaqueRevisionEgaleSonGolden` holds:
  - `grammar.Rev` `grammar-2026-11-13.2` -> `grammar-2026-12-01` (entry in
    `internal/grammar/rev_chronique.go`): the pings (60f38a4d, 3d5c21b5), the grapple's object
    target (afcb512e) and the fire records after the head (56a9ed73) change what the grammar reads;
    the fingerprint had been re-pinned at the old revision. Golden regenerated through its gate.
  - `source.Rev` kept: only `film/types`, which the layer hashes by its tokens, gained types and
    fields no `source` file names (dated note in `internal/source/testdata/source_rev.golden`).
  - `killsource.Rev` and `objectives.Rev` kept (they hash grammar's value; neither reads pings, the
    grapple or fire records): notes in `internal/facts/killsource/rev_chronique.go` and
    `internal/facts/objectives/rev.go`, goldens regenerated at constant revision;
    `types/testdata/shapes.golden` revisions line restamped.
  - Size caps (`internal/depottest`, 500 lines, not raised): `internal/grammar/lecture/paquet.go`
    531 -> 435 by moving the pings and short-event types, unchanged, into
    `internal/grammar/lecture/paquet_pings.go` (new); `replay/document.go` 503 -> 493 by replacing the
    `Pings` field's long comment with a pointer to the same text at the head of
    `replay/document_pings.go`.
## Omitted upstream files

The upstream notices identify the following as game imagery or Forge assets. They are excluded under this project's no game-derived assets policy, regardless of corpus size:

- `map-images/himap/testdata/carte_validee_v1.png`
- `files-reader/mapvar/testdata/cliffhanger_map.mvar`
- `files-reader/mapvar/testdata/cliffhanger_ridgeline.mvar`
- `files-reader/mapvar/testdata/vagabond_fo08_wetland.mvar`
- `files-reader/hinavmesh/testdata/01af558d-53ab-4f05-ba68-92d805fc6260.navmesh.blob`
- `files-reader/hinavmesh/testdata/df7dbf08-b8de-4ade-9d7f-1947128c9ae4.navmesh.blob`

All module testdata totals are below 50 MiB. The decoder includes pseudonymized match recordings and derived fixtures, plus identifier and label tables and measured map bounds; its NOTICE documents their provenance, including identifiers read from installation headers. These are data and observations, not game meshes, textures, sounds or scripts. The upstream notices describe the omitted Forge files as public UGC downloads, not installation extracts; the reference image is Microsoft game imagery.

## Changes from upstream (map-images v1.0.1, files-reader v1.0.1)

- `map-images/himap/grenades.go`: export the grenade projectiles by rank (`ProjectilesDeGrenade`) so the weapons library reads the effects a thrown grenade carries (LOCAL-CHANGE).
- `map-images/himap/effet_arme.go`: add the flow-mapped billboard particle shader 0461c4a7 (the plasma grenade's flight effect) to the read layouts, from its DXIL reflection (LOCAL-CHANGE).
- `map-images/himap/armes.go`: expose the existing object-model extraction for vehicle tags to the replay model library (LOCAL-CHANGE); `objetVariante` is split from `objet` (its `VehiculeVariante` caller was replaced by `vehicule_monte.go`, onyx).
- `map-images/himap/couches.go`: read the inferred base gradient of Breaker's frigate shader; its additional atlas masks remain undecoded (LOCAL-CHANGE).
- `map-images/himap/lens_flare.go` (new, with `lens_flare_gamefiles_test.go`): read an effect's lens flares (`lens`: root fades and angles, occlusion offset, reflections with their curves) and cheap lights (`gldf`), for the equipment pad's glow (LOCAL-CHANGE).
- `files-reader/himodule/module.go`, `projection.go` (with `hd1_test.go`, new): read a `.module_hd1` companion's entries at `data_offset - hd1Delta` (header +0x38), refuse a companion any hd1 entry falls outside of, and read an entry's bytes with ReadAt instead of mapping the companion (up to 5.4 GB). The former calibration fit none of the 38 installed companions, so 6930 bitmaps drew at half size or less. Ported from The Library's 2026-11-21 fix; `himap/empreinte_himodule_gamefiles_test.go` takes its new fingerprints for the two modules whose hd1 entries now read (LOCAL-CHANGE).
- `map-images/bitmapdecode/` (new package, from The Library's `mapextractor/bitmapdecode`, 2026-11-21): one bitmap decoder with BC6H (through `bcn.DecodeBC6HFloat32`, tone mapped to 8 bits), nine more formats read from their DXGI layouts, no silent blank image from `bcn.DecodeImage`, and the 256-byte row pitch of levels stored in resource entries. `himap/bitmap.go`, `bitmap_images.go`, `bitmap_couches.go` and `banniere_equipe.go` decode through it instead of their own format table; `bitmap.go` also reads the mip levels of a header-only container resource (`niveauxBitmap`). Covered by `bitmapdecode_test.go` and `himap/census_bitmaps_gamefiles_test.go` (new, with `census_scope_gamefiles_test.go` and `census_ram_*_gamefiles_test.go`: every bitmap of the installation decoded at its top mip) (LOCAL-CHANGE).
- `map-images/himap/objets_attaches.go` (new, with `objets_attaches_test.go` and `objets_attaches_gamefiles_test.go`), `rtgo.go`, `geometry.go`, `kits_forge.go`: a `mode` with no Sections block is `ErrSansSections` instead of a block read at offset -1, and a Forge kit object whose render model has none poses the objects its model variant attaches (the BTB weapon pod mover, machine `b5683e48`, draws its two `bloc` pod halves). Ported from The Library's 2026-11-21 fix (LOCAL-CHANGE).

These two modules are modified copies. The changes come from the LevelUp 3D replay work
(three-way merge against the LevelUp fork point, no conflicts):

- `himap`: log messages, slog attribute keys, and error/panic strings translated from French
  to English (LOCAL-CHANGE, ~75 call sites across 24 files: the slog log lines in full, plus a
  smaller set of error strings in the same files). Comments and Go identifiers are unchanged.
  The bulk of `himap`'s `fmt.Errorf`-wrapped internal error strings (several hundred, spread
  across most of the package's ~100 non-test files) were NOT translated in this pass; see the
  session report for the full list of untouched files.
- `files-reader`: all user-visible error strings (`errors.New`/`fmt.Errorf` messages) in `ooz`,
  `mapvar` (`cb2.go`, `containment.go`, `mapvar.go`), `hinavmesh` (`conteneur.go`,
  `typetable.go`, `tagfile.go`, `enveloppe.go`, `navmesh.go`, `resynchronisation.go`) and
  `himodule` (`module.go`, `resources.go`, `projection*.go`) translated from French to English
  (LOCAL-CHANGE). No slog calls exist in this module. Two test assertions in
  `hinavmesh/conteneur_test.go` that matched on the old French substrings were updated to match
  the new English wording; sentinel errors compared with `errors.Is` needed no test changes.
- `files-reader`: module reader additions needed by the world mesh build (10 files).
- `files-reader/mapvar/pad_overrides.go`, `pad_overrides_test.go` (new) and `mapvar.go`
  (modified, LOCAL-CHANGE, onyx): `Variant.SpawnTimeOverrides`, root[11]'s per-object Spawn
  Time in seconds (key 0x6705C753), by object index. Ported from infinite-library 8c3831b; the
  setting's value is also accepted as a bare float, the shape this decoder reads from a real
  match's `map.mvar`.
- `map-images`: world mesh collection and GLB export for the 3D viewer: structure, decor
  and placed objects, layered materials and height blend, cut-out materials, baked light
  probes and lamps, sun and sky, terrain heightfields, weapons, armor pieces (117 new files,
  15 modified). New dependency: `github.com/woozymasta/bcn` v0.7.0.
  - `himap/couches_noms.go` (LOCAL-CHANGE): surface recognition by names now refuses to
    classify a color-map family on its secondary control map, which is shared with other
    shader families; only rohg forms (control map as primary) match on it. A shader of a
    color-map family whose color map is absent was misread as a zero-colored gradient layer
    (dark walls on Live Fire, materials of shaders `2aaf6012`/`25144b6b`). Covered by the
    synthetic test `himap/couches_noms_surface_test.go` (new).
  - `himap/couches_noms.go` (LOCAL-CHANGE, onyx): shader family `20277774` reads its color
    (`eadd04e2`) and normal (`87794a55`) maps; its materials had none (Deadlock: 48 materials).
    Ported from infinite-library 5959515; covered by `TestSurfaceDeadlock20277774`.
    Replaced (onyx, infinite-library breaker-frigate-shader.md): `eadd04e2` is an alias of the
    macro mask, so the family now reads Breaker's frigate template base, a gradient on
    `base_control_map` (`c077e7ba`) indexed by GREEN (`Couche.IndiceVert`, `nomsCouche.indiceVert`
    in `couches.go`/`couches_noms.go`; `glb_couches.go` exports it as `imageControleVert`, R = green,
    B = red roughness). The frigate shader `d2905ea3` (`couches.go`) takes the same green index.
  - `himap/decal.go` (new, LOCAL-CHANGE, onyx), `materiaux.go`, `glb.go`, `glb_couches.go`,
    `glb_poses.go`, `textures_monde.go` (modified): a decal of the decal-sheet shader family
    (`Materiau.Decal`) bakes its sheet and three print colors into a base color with its coverage
    in alpha, drawn blended (`extras.decal`); a relief-only sheet decal is left out of the export
    (`retireSansDessin`). A decal of another family that carries a color of its own (layers, a
    hard surface, an emission, a stencil color, a cut mask) keeps its drawing; one that carries
    none (the ambient-occlusion decals, the grey slabs on the weapons) is left out too, per
    infinite-library 806f8cf. Ported from infinite-library e8d3c15 without its fallback that
    left every non-sheet decal out; covered by `himap/decal_test.go`.
  - `himap/decal.go`, `materiaux.go`, `glb.go`, `glb_couches.go` (modified, onyx): a layered decal
    of the alpha-blended decal rank whose first layer is a color map (graffiti, posters:
    `decalCouches`) is drawn blended like a sheet print (`extras.decal`), its color map written as
    PNG with its own alpha (`imageCouleurAlpha`) times the layer's tint, its normal map beside it.
    It kept the opaque layered drawing before, from a JPEG color map that turned its clear texels
    black. Covered by `TestDecalCouches`.
  - `himap/glb_reflection_hdr.go` (new, LOCAL-CHANGE, onyx), `cube_faces.go`,
    `reflection_probes.go`, `glb_reflection.go` (modified): each BC6H reflection probe's six faces
    are also kept in linear light (`LitFacesCubeLineaire`, `ProbeReflexion.Lineaire`), bounded like
    the strip, and published as `levelupReflections[i].hdr` (a buffer view of RGBA half floats in
    three.js's cube order, with the cube's max). The tone-mapped PNG strip, whose white point is
    not kept, is all the viewer had: lit as radiance beside the sun and baked light in the game's
    units, the reflections came out near black. Covered by `glb_reflection_hdr_test.go`.
  - `himap/ciel.go`, `himap/moduleindex.go` (modified), `himap/ciel_cube_test.go` (new,
    LOCAL-CHANGE, onyx): the dwsg root's global-cubemap `bitm` reference (the u32 at
    dwsgOffRefCiel+8, `refCielRacine`) is read and tried through the module index
    (`LitFacesCubeLineaireIdx`, the cloud mask's own index); when it resolves, the six linear
    faces go out in the scene extras as `ciel.cubemap` (RGBA half floats in three.js's cube
    order, bounded to 512, with the cube's max). The cube lives in the map module's `ds`
    sibling, which `GeometrySearchPath` now includes: `moduleindex.go` adds `jumeauDs`, and the
    `ds` siblings of the map module and of each globals module are appended after every existing
    entry, so the dwsg sky cubemap and poster bitmaps that live only in a `ds` sibling resolve,
    without taking priority over anything found today. A failed lookup leaves the sky as it is
    today. The `ds` siblings come last in both search paths (`GeometrySearchPath` and
    `GeometrySearchPathMonde`) because the `ds` copies of shared ids are stubs. Covered by
    `ciel_cube_test.go`.
  - `himap/exposition.go` (new, LOCAL-CHANGE, onyx), `niveau.go`, `glb.go`, `maillage_monde.go`
    (modified): the played structure's `LigS` names its `cfxs` camera settings, whose exposure
    block is written as `scenes[0].extras.levelupExposure`. Ported from infinite-library 98a9915;
    covered by `himap/exposition_test.go`.
  - `himap/reflection_probes.go`, `cube_faces.go`, `cube_remap.go`, `cube_downscale.go`,
    `glb_reflection.go`, `probe_assign.go` (new, LOCAL-CHANGE, onyx), `glb.go`,
    `glb_decorateurs.go`, `maillage_monde.go`, `moduleindex.go` (`ExtractEntree`) (modified): the
    level's reflection cube maps (`levl` +0x650, one `bitm` cube each, six faces mip-major,
    tone mapped on one shared white point) are written as `scenes[0].extras.levelupReflections`,
    and each structure material group carries the index of the probe nearest its centroid
    (`extras.reflectionProbe`; one glTF material per material and probe). Ported from
    infinite-library 4959c79 and 193fac0 (main 85a64c2), with its `readTagRef` read inline;
    `bitmapdecode/` re-synced at 85a64c2 for `DecodeLinearBC6H`, `LinearWhite` and
    `ToneMapShared`. Covered by `cube_remap_test.go`, `glb_reflection_test.go` and
    `census_reflection_probes_gamefiles_test.go` (1493 probes on 23 levels, all decode).
  - `himap/couches_macrolayer.go` (new, LOCAL-CHANGE, onyx), `couches_noms.go`, `decoupe.go`
    (`postprocessLu.ordre`), `couches_test.go` (modified): the macro-layered object shaders
    (`6fc2a2a7`, `b14225bb`, `bbeb5a72` and kin) read their bitmap parameters by the texture
    record's rank, so their layer-1 color map and macro mask now read (materials `123a8f37`,
    `475c91dc`: `08577a05`, `8ecc6b03`, as the Library measured); and the Forge structure entry
    reads `base_color_map_texture`/`base_normal_map_texture` instead of the emissive detail mask.
    Ported from infinite-library 33bd403 and 23488a2.
  - `himap/couches_noms.go`, `couches_noms_surface_test.go` (LOCAL-CHANGE, onyx): six Deadlock
    Forge shader families (`b08fc105`, `8d570384`, `c9e584df`, `2299728d`, `206ffbcc`,
    `03157fae`) read their color maps by name. Ported from infinite-library 7129581.
  - `himap/taglayout.go`, `efge.go`, `shaders.go`, `materials.go`, `effects.go`, `decs.go`,
    `shaders_dxil.go` (new, LOCAL-CHANGE, onyx): The Library's tag layout framework (field
    offsets from the game's own tag definitions), unchanged but for imports; `shaders.go` reads a
    shader's parameter defaults. Ported from infinite-library 85a64c2.
  - `himap/couches_noms.go`, `couches.go`, `materiaux.go`, `glb_couches.go`, `textures_monde.go`,
    `couches_test.go` (LOCAL-CHANGE, onyx): the shader's detail block (`detail_nnhg_map` top /
    mid / bottom, normal intensity, roughness white / black) is read as `Couches.Detail` and
    written as `extras.couches.detail`; when a material binds no detail map, the shader's own
    default bitmap fills it. The Library's fallback fills every unbound register; here it fills
    only the detail map, because the full fill replaced real color maps on 246 of Recharge's
    17,284 indexed materials (the Library adopted the same restriction in a638d0a). Ported from
    infinite-library 7191aa7 (ef1eda7, 2070804).
  - `himap/camera_fx.go`, `lut.go`, `lut_test.go` (new, LOCAL-CHANGE, onyx), `exposition.go`
    (`cfxsOf`), `niveau.go` (`SourcesLumiere.ModuleCarte`), `maillage_monde.go` (`Grade`),
    `glb.go`: the level's camera settings reader and its color-grade LUT (`cfxs` +0x120, a
    32x32x32 cube), written as `scenes[0].extras.levelupGrade` (a PNG strip, kept uncompressed by
    `internal/texcompress`). The second `cfxs` bitmap (+0x218, a 1280x720 texture) is not
    exported, as in the Library. Ported from infinite-library 25e63ba (main 85a64c2).
  - `himap/camera_fx_test.go` (new, LOCAL-CHANGE, onyx), `exposition.go` (`extrasEclairage`),
    `maillage_monde.go` (`CameraFX`): the level's camera settings past the exposure block (SSAO
    radius and intensity, bloom threshold and intensity, self-illumination scale, the LUT and post
    effect references) written as `scenes[0].extras.levelupCameraFX`. Ported from
    infinite-library 0ba73ed and ba83fbb; `camera_fx.go` and its test then at 250aee0 (the bloom
    blocks at their real offsets, highlight +0x78 to tint +0xD0, a "use default" block resolved
    against the globals' `cfxs`, written under `levelupCameraFX.bloom`), the module reader's import
    path changed to this tree's.
  - `himap/brouillard.go`, `brouillard_test.go`, `brouillard_gamefiles_test.go` (new, LOCAL-CHANGE, onyx),
    `exposition.go` (`extrasEclairage`), `maillage_monde.go` (`Brouillard`): the level's
    volumetric fog, including colors, in-scatter scale, terrain density factor (flags bit 1,
    +0x44..+0x50, `terrainFog`), noise remap and distance ramps, the `fogg` its structure's `LigS` names in the reference after the camera's,
    overridden field by field by the level's `dwsg` (root 6280 bytes; "Dynamic Fog" flags at
    +0x778, the volumetric block's replace flags at +0x888 and the block at +0x88C, the fade's
    flags at +0x91C and values at +0x920), written as `scenes[0].extras.levelupFog`. A map with no
    fog settings writes no key. Ported from infinite-library 5e50f40; comments translated to
    English.
  - `himap/terrain_hauteurs.go`, `terrain_hauteurs_test.go` (new, LOCAL-CHANGE, onyx),
    `terrain_collecte.go` (`collecteTerrains` takes a `hauteurs` out-param), `maillage_monde.go`
    (`HauteursTerrain`), `exposition.go`: the scenario's first terrain's height grid over the
    tiles the mesh collection reads (at most 512 samples a side, a whole stride), written as
    `levelupFog.terrainFog.heights` when the fog's terrain gate is on. The fog injection measures
    height from it (infinite-library breaker-volumetric.md "Terrain under the fog (2026-11-30)").
  - `himap/terrain_melange_bake.go` (modified, LOCAL-CHANGE, onyx): only a vegetation-colored
    look (`estVegetation`) keeps the matte roughness floor; dirt, sand and stone keep the packed
    map's full range, so their wet and puddle areas read glossy. Ported from infinite-library
    5f33b05.
  - `himap/terrain_melange.go`, `terrain_melange_bake.go`, `couches.go`, `glb_couches.go`,
    `terrain_melange_test.go` (modified, LOCAL-CHANGE, onyx): each terrain palette entry's texture
    bombing (Material Layer Data +192 amplitude, +196 contrast, +204 flags; `BombeCouche`, read from
    the terrain composite program 66a7b3c0 of shader 30b9beec) rides on its layer and is exported as
    `extras.couches.couches[].bombe`; a height-aware one exports its packed map with the raw blue in
    alpha (`imageControleHauteur`). The viewer reads each bombed map at four hashed taps.
  - `himap/terrain_melange.go`, `terrain_melange_bake.go`, `terrain_maillage.go`, `couches.go`,
    `glb_couches.go`, `terrain_melange_test.go` (modified, LOCAL-CHANGE, onyx): the terrain
    composite's height blend between layers (66a7b3c0's layer loop): each palette entry's height
    scale (Material Layer Data +12) and blend width (+72) ride on its layer (`HauteurTerrain`,
    exported as `extras.couches.couches[].hauteurTerrain`, every layer's packed map then with its
    raw blue in alpha); the groups are drawn in their representatives' palette order and the mask
    holds each group's own mask (its entries' weights summed, clamped to 1; the first layer's in the
    red the viewer reads as alpha, `imageMacroHauteur`). The terrain's layer UV set is the game's
    layer coordinate, world x 1.25 and y -1.25 (terrain vertex program c988d14e).
  - `himap/terrain_melange_bake.go`, `terrain_melange_test.go` (modified, LOCAL-CHANGE, onyx): a
    terrain gradient layer's colors follow the terrain pass (66a7b3c0 lines 1206-1232, 1372-1389):
    packed alpha 0 / 0.5 / 1 -> Material Layer Data +112 / +96 / +160 (`degradeTerrain`).
  - `himap/props_animes.go`, `glb_props_animes.go`, `glb_props_animes_test.go` (new, LOCAL-CHANGE,
    onyx) and `glb.go`, `glb_animations.go`, `glb_poses.go`, `kits_forge.go`,
    `maillage_variante.go`, `maillage_variante_poses.go` (modified): a variant layer's weapon racks
    and power weapon pads written as skinned props (`rack@<object>`, `pad@<object>`, extras
    `levelupProp`) with one animation per clip (`<kind>:<clip>@<object>`). Ported from
    infinite-library 069e0ad (with c7ef96d). Adapted to this tree: `gltfNode.Extras` added, the
    props writer takes the one-value material rank, and the Library's light-export test is left
    out (this tree has no light export). The Library's glbmerge changes have no counterpart here
    (the view loads the variant layer as its own GLB). `props_animes.go` at 64d247e: the power-up,
    equipment, grenade and vehicle pads too; at this branch: the grenade dispenser's sockets too,
    the mode's marker instances posed on a direct child of the model root (`marqueursPrisesGrenade`),
    written as `grenadeSockets` extras (the marker, its joint and the grenade's place on it) so the
    view places a grenade on each of them. The power weapon pad's `open` and `close` keys name
    7473a39a and e3417133 (the device state machine `ansm 6ba347af` plays 7473a39a when opening,
    e3417133 when closing; infinite-library forge-objects.md "The empty power weapon pad's ring").
  - `himap/ciel.go`, `ciel_test.go` (modified, LOCAL-CHANGE, onyx): `Ciel.CouleurCiel`, the dwsg
    root's linear RGB at +0x17c8 (after an unresolved `bitm` reference at +0x1794), exported as
    `scenes[0].extras.ciel.color`; zero on Forge canvases. Its reading as the sky color is the
    Library's inference; nothing in the view reads it yet. Ported from infinite-library e8dcb1d.
  - `himap/sondes_forge.go`, `sondes_forge_test.go` (new, LOCAL-CHANGE, onyx): `LitSondesForge`,
    the reader of a Forge map's own `lightprobes.blob` (UGC envelope, zlib payload, regions of
    1344-byte probes), returning its irradiance in the `stlm` layout. Ported from
    infinite-library ec1b6d8.
  - `himap/couches_style.go`, `materiaux.go`, `maillage_variante.go`,
    `maillage_variante_palette.go`, `maillage_variante_representation.go`,
    `maillage_variante_poses.go`, `textures_monde.go`, `representation_gamefiles_test.go`
    (modified, LOCAL-CHANGE, onyx) and `style_palette_test.go` (new): a Forge object's layered
    material draws the style its `rtmp` palette names (root +0x24, `styleDePalette`) when its
    stylelist carries it, else "default", else the first; the object's own Forge style still
    repaints its zones on top (`PosesVariante.zonesPalette`). Ported from infinite-library 21ec774.
  - `library/` (new package, LOCAL-CHANGE, onyx): The Library's object model chain, ported from
    infinite-library 85a64c2 (75ec74f) and trimmed to what the vehicle library reads: `game.go`
    (without the graph, skeleton and resource readers), `tag.go`, `tag_links.go`, `objects.go`
    (the root's `hlmt` at +0x78, its render model, the drawn variant; no object enumeration, no
    render model decode), `variant_objects.go` (the record reader only), `vehicle_mounts.go`,
    `vehicle_effects.go`, `weapon_effects.go`, `effect_functions.go`, `object_types.go`,
    `bytes.go`, their tests, and small files holding the helpers they need from other Library
    files (`labels.go`, `groups.go`, `helpers.go`, `model_variants.go`). `vehicle_chain.go` (new)
    composes them into one object's chain (`VehicleChain`, `ObjectChain`). `particle_effects.go`
    (with its test), `particle_look.go`, `particle_model.go` and `geometry.go`: The Library's
    particle effect, particle look and particle mesh readers, ported for the vehicle effects (they
    read systems and shader layouts I08's `effet_arme.go` refuses); the weapon effects stay on
    `effet_arme.go` until the two are compared field by field. `particle_look.go` re-ported at
    infinite-library 0facd51 (the heat maps' own frame count, the pixel program tracer's traced
    cores, the mask, gradient and self-palette programs, the traced recipes' constants, reflection
    dropped from four shaders; gofmt applied), then at 984a617 (the lit, tint, radial and
    procedural programs), then at 795d7b6 (procedural and the 53c6b84a / 7cb69411 radial shaders
    left out again), then at 250aee0 (455c929b's recipe constants), then at 76b778d (the Shroud
    Screen deploy shell's shaders `84b96a4d`, Tex_01/Texture_02/Tex_Alpha/Tex_03 on ProgramRadial,
    and `83b64e1a`, a Fresnel-gradient sprite; `particle_effects_test.go`'s
    `TestReadParticleLookShroudShellShaders` ported with it). `particle_model.go`
    (LOCAL-CHANGE, onyx) reads a mesh's Section index buffer type byte (+0x19): 3 a list, 5 and 0
    a strip (`particleFaces`, `TestParticleFaces`), the Frag's flash sphere a16ed9b7 having drawn
    every other face read as a list. `particle_effects.go` and its
    test at 250aee0: the emitter's movement template read as a tag reference (listed, not applied).
    `effect_functions.go` and its test at 795d7b6 (curve type 2, transition, read
    as a clamp; a multi-spline's 20-byte tail read and ignored). `beam.go`,
    `generator_particles.go` and their tests (new, copied from 795d7b6): the effect generator
    (`efge`) reader and the GPU particle template's material reader (`GeneratorKind`,
    `ReadParticleGenerator`). `shield_overlay.go` (new, from 795d7b6, cut): the shield generator
    material reader and `IsShieldShader` they need; the biped `ShieldOverlay` is left out (it needs
    readers not ported). `vehicle_damage.go` (with its
    test, from infinite-library 1bf021a): a vehicle's damage sections and its destruction effect
    (`vehi` root +0xd68). `objects.go`'s `drawnVariant` follows 1bf021a: a vehicle naming no
    variant is drawn in its model's `default` variant, as a weapon is.
    The shield's events (infinite-library c8fdc47, feat/shield-2): `shield_sections.go`
    unchanged (a model's damage sections, its instant responses and overshield modifiers),
    `shield_biped.go` (the biped half of `shield_effects.go`, unchanged: the `pbfx` property
    effects, the Rez Out effect, the depleted attachment) and `shield_events.go` (new, cut from
    `shield_overlay.go`: `ShieldEvents`, and `ShieldEventGenerators` listing an event effect's
    shield generator parts by `efge` for the view's own generator reader).
  - `himap/vehicule_monte.go` (new, LOCAL-CHANGE, onyx): `Arsenal.ObjetMonte` draws a model the
    Library chain names, in its variant, with the child objects its variant mounts (a Warthog's
    turret, a Scorpion's guns) posed at their parent markers. The vehicle and grenade models are
    built through it instead of the `RefModeleVehicule` byte scan; `VehiculeVariante` and
    `MarqueursVehicule` are removed from `armes.go`.
  - `himap/arsenal_roster.go` (new, LOCAL-CHANGE): `Arsenal.RosterArmes` enumerates every
    weapon's `weap` GlobalID in the installed modules (the weapon-settings group does not
    exist in the game; the `weap` tags themselves are the roster). It reads the unexported
    geometry index through an `Arsenal` method because no external package can, mirroring the
    existing `Grenade` pattern. Serves the standalone weapon-library build
    (`cmd/infinite-theater-3d build-weapons`).
  - `himap/premiere_personne_actions.go`, `himap/premiere_personne_rig.go` (LOCAL-CHANGE): the
    first-person rig also bakes the fifth equipment set's `equipment_activate` (drop wall and
    repair field), named by its StringID form `#6132b1e2` because no dictionary has found its text
    (`JeuMurDeploye`); `ClipsDeLActionDuJeu` accepts a label in that form
    (`EtiquetteCherchee`). Covered by `himap/premiere_personne_actions_test.go` (new) and
    `himap/premiere_personne_jeux_gamefiles_test.go` (new), which reads each family A ability's
    item set field (eqip root +0x904, word +0x338).
  - `himap/premiere_personne_rig.go` (LOCAL-CHANGE): `ActionPremierePersonne.Mode` and
    `clipsDuMode` look an action up under a mode other than `any` when the `any` row lacks it;
    the rig bakes `ready_initial` (the CTF flag's draw, jmad 34bf179a, which has no `ready`) from
    `any/any/any/any/ready_initial` (clip 48), `relaxed/any/any/any/ready_initial` (72) only as
    the fallback.
  - `himap/terrain_melange.go`, `himap/terrain_melange_bake.go` (new, LOCAL-CHANGE) and
    `terrain_collecte.go`, `terrain_maillage.go`, `maillage_monde.go` (modified): an `rtrn`
    terrain now publishes its palette blend instead of one palette color. Each node's weight
    programs (a small stack machine over the node's BC1/BC3 input textures) are evaluated per
    cell, the palette is grouped by color into the four layers the viewer draws, and the
    sequential weights are baked into a mask atlas on UV set 1. Entries without a color map
    (Live Fire's grass) draw the three-color gradient of the Material Layer Data indexed by
    their packed map's alpha. Adds `tagInfo.cibleDonnees` (data reference table lookup).
    Covered by `himap/terrain_melange_test.go` (new).
  - `himap/decorateurs.go`, `himap/decorateurs_pose.go`, `himap/glb_decorateurs.go` (new,
    LOCAL-CHANGE) and `terrain_collecte.go`, `maillage_monde.go`, `glb.go` (modified): a
    terrain's scattered decorators (Live Fire's grass clumps). Reads the `dcrt` meshes (10-bit
    positions, buffers in the tag's resource section), runs each placement description's density
    program on the nodes of every quadtree level under the tiles read, scatters clumps with a
    seeded generator (thinned per kind to a budget), and writes one node per mesh with
    `EXT_mesh_gpu_instancing`. `couches_noms.go` and `decoupe.go` (modified) give the clump
    shaders (`bd7bb1c4`, `d313108e`) a gradient surface and an alpha cutout; that form applies
    only when the shader declares its gradient colors. Covered by `himap/decorateurs_test.go` (new).
  - `himap/couches.go`, `himap/couches_noms.go`, `himap/glb_couches.go` (LOCAL-CHANGE): a level
    shader may skip a template layer (Live Fire's boulder shader `804d3276` declares layers 1, 2
    and 4). Each layer keeps its template rank (`Couche.Rang`), and the GLB writes it as `rang`
    when it differs from the layer's position, so a reader takes the macro mask channel and the
    height blend index of the template layer. Before this, layer 4 read layer 3's mask channel
    (empty on those boulders) and the dirt never showed. Covered by
    `himap/couches_rang_test.go` (new).
  - `himap/materiaux.go`, `himap/glb.go` (LOCAL-CHANGE): the blend mode is the byte at +84 of the
    postprocess record. The +60 read before is the element count of its `function parameters`
    block, so a material with an animated parameter (the weapon pads' glow) read as additive and
    drew as translucent blue. The byte matches Ekur's `alpha_blend_mode` on all 47,832 materials of
    its export. Decal modes (19, 23, 68, 69) keep the opaque layered drawing they had, and the GLB
    writes `melange` 0 for them; on Aquarius only the `diffuse_emissive` glow materials change.
    Alpha-blended materials that carry layers draw with their layers like an opaque material
    unless they are glass (`Materiau.Vitre`, 2026-11-19): drawing all of them see-through
    whitened Streets' wet roads and floors, drawing all of them opaque turned Recharge's attic
    windows into solid slabs.
    Covered by `himap/materiaux_melange_test.go` (new).
    Onyx (2026-11-24, BuildFormat 38): an alpha-blended layered material whose shader declares
    `transparency` (`Materiau.Transparence`) writes `extras.couverture`, that constant times its
    first color layer's mean alpha (`Materiau.Couverture`); the viewer blends its layers at it.
    Recharge's long hall pane films (f53539df, 5cc730a5, bb959f5c) cover 0.01 and drew as solid
    walls 2 cm behind the glass. A shader's glass block (`Verre`) makes glass only with a
    see-through blend mode or the transparent pass (`Materiau.voitAuTravers`): Recharge's
    ff2a209d materials (the Whirlpool's slats) are solid, which replaces the hand-entered
    8bc0a3d0 entry of `vitresConstatees`. Covered by `himap/couverture_test.go` (new) and
    `TestVitre`.
  - `himap/emissif.go`, `himap/materiaux.go`, `himap/textures_monde.go`, `himap/glb.go`,
    `himap/glb_couches.go` (LOCAL-CHANGE): `diffuse_emissive` materials carry their
    self-illumination texture (slot 244, from Ekur) as the glTF `emissiveTexture` on the color
    map's coordinates, so the light shows only where the game masks it (the pads' thin strips).
    A texture absent from the modules (an engine default) leaves the light uniform. Covered by
    `himap/emissif_texture_test.go` (new).
  - `himap/emissif.go` (LOCAL-CHANGE): the `illum` shader (0xfb43df97, Ekur's `handle_illum`)
    joins the self-lit table: color at constant +32, intensity at +44, its color map (slot 0) as
    the `emissiveTexture`. It draws the weapons' light strips and ammo screens. Covered by
    `himap/emissif_test.go` and `himap/emissif_illum_gamefiles_test.go` (new, checks three weapon
    materials against Ekur's export).
  - `himap/emissif.go` (LOCAL-CHANGE): the energy shader (0xb202b443, the Sentinel Beam's energy
    parts) joins the self-lit table with `couleurCarte`: its light color is not a constant, it is
    the one-pixel tint map it binds at texture slot 68 (a white color, the force alone gates the
    light), and its force is the intensity at its declared `emissive_intensity` (+92). It emits in
    third and first person alike. Covered by `himap/emissif_test.go` and
    `himap/emissif_energie_gamefiles_test.go` (new, checks the Sentinel's five energy materials
    and its tint map's pixel).
  - `himap/emissif_ravager_disruptor_gamefiles_test.go` (new, gamefiles): pins the reading that
    the Ravager's and the Disruptor's materials are not self-lit. Measured on the game's own
    parameters: all twelve weapon materials (plus the six shared first-person arm materials) are
    opaque layered hard-surface materials of shaders `4dac018a`/`a12c98fe`, which declare no
    emissive parameter, carry no emissive constant (their only non-default values are shared by
    every material of the shader, glow weapons included) and which Ekur's export classifies as
    Layered/Opaque with no `illum_info`. The glow the game shows on these weapons is baked diffuse
    brightness plus engine bloom and particle effects, not a material emission; nothing is added
    to the reading.
  - `himap/emissif.go`, `himap/materiaux.go`, `himap/glb.go`, `himap/glb_couches.go`
    (LOCAL-CHANGE): shaders outside the fixed table emit when their declared parameter NAMES
    match a form of `formesEmissives` (names resolved by hashing candidate texts): holographic
    signs (color_tint x intensity x opacity on the emissive map), hologram projectors (base_tint x
    base_tint_intensity x diffuse_map_intensity on the diffuse map), screens
    (base_emissive_color_tint x intensity x amount on base_emissive_map), neon and light strips
    (the color before base_emissive_intensity, on base_emissive_detail_map) and the emissive_*
    block of other shaders. A texture's slot is the byte of the sampler entry declared before it.
    `Emissif` gains the texture transform (written as KHR_texture_transform) and `Image` (a
    picture, written as `extras.emissionImage`); a see-through emitter's texture has its alpha
    folded into its color. On Streets, 257 materials emit instead of 35. Covered by
    `himap/emissif_test.go`, `himap/emissif_noms_gamefiles_test.go` (new, eight Streets materials)
    and the probe `himap/sonde_emissifs_carte_research_test.go` (new, `gamefiles research`).
  - `himap/emissif_fonctions.go` (new), `himap/emissif.go`, `himap/decoupe.go`,
    `himap/materiaux.go`, `himap/glb.go`, `himap/sbsp.go` (LOCAL-CHANGE): a material's animated
    parameters (postprocess function block at +24, routing at +44, each function's bytes through
    the tag's data-reference table, whose count `tagInfo.dataRefs` now keeps) are read, and the
    time-driven periodic ones that move the light (its intensity, amount or opacity, the
    transform of its texture's register, its color gradient) are written as
    `extras.emissionAnim`. Object-driven inputs, constant and spline functions, and functions on
    the light's other textures (scanlines, noise) are left out. Covered by
    `himap/emissif_fonctions_test.go` and `himap/emissif_fonctions_gamefiles_test.go` (new, six
    Streets materials); the probe gains a block dump and a survey of the animated parameters.
  - `himap/bitmap_images.go` (new), `himap/emissif.go`, `himap/emissif_fonctions.go`,
    `himap/materiaux.go`, `himap/maillage_monde.go`, `himap/textures_monde.go`, `himap/glb.go`
    (LOCAL-CHANGE): a light whose frame index an object input picks (`ImagesEmissives`: the BR75's,
    Bandit's and Commando's ammo counter digits read `primary_ammunition_tens` and
    `primary_ammunition_ones`) has every image of its multi-image bitmap read into one strip
    (`LitBitmapImages`, 128 px per image), written scaled to the first image, with the input,
    range and image count as `extras.emissionImages`. Covered by `himap/bitmap_images_test.go` (new).
  - `himap/refs_typees.go` (new, LOCAL-CHANGE) and `cuisson_forge.go` (modified): a Forge object
    type's model is looked up through typed tag references only (a GlobalID followed at +0xC by
    its group's fourCC). The untyped byte scan read the integer 121 in spawner properties as the
    global `scen 00000079`, so the weapon rack, power weapon pad, equipment pad and grenade pad
    drew a 114-triangle placeholder box. Across the 4,235 Forge foods the typed rule changes
    exactly those four types.
  - `himap/kits_forge.go` (new, LOCAL-CHANGE) and `maillage_variante.go` (modified): a Forge
    type without its own model whose food names a Forge object kit (`foki`) with at least one
    machine poses the kit's objects (reference, position, yaw/pitch/roll, per-axis scale), as the
    game does for the weapon, power-up, equipment and grenade pads and the weapon rack. Kits
    without a machine (cameras, podiums, mannequins, capture-zone setups) pose nothing.
  - `himap/arsenal_equipements.go` (new, LOCAL-CHANGE): `Arsenal.Equipement` reads the model of
    an equipment object (`eqip`) the way `Arme` reads a weapon's, so the weapon library can build
    the pickup model a power-up pad holds.
  - `himap/filtres_mode.go` (new, LOCAL-CHANGE) and `maillage_variante.go` (modified): the
    variant layer keeps only the objects the match's mode creates (`<mode>_include` labels
    OR'ed, `<mode>_exclude` labels removing), replacing the Infection-only rule
    (`OptionsVariante.Filtres`, `BilanVariante.HorsMode`). Zone markers, flag stands, oddball
    spawns of other modes no longer draw. Covered by `himap/filtres_mode_test.go`,
    `himap/kits_forge_test.go` and `himap/kits_forge_gamefiles_test.go` (new).
  - `himap/filtres_mode.go`: `FiltresMode.Ecarte` exports the same test for the Forge object effects (onyx, feat/forge-fx-column: an effect of an object the match's mode does not create is not served).
  - `himap/origine_forge.go` (new, LOCAL-CHANGE) with `maillage_variante.go`,
    `maillage_variante_representation.go` and `kits_forge.go` (modified): a Forge object drawn
    from an `rtgo` is offset by its own `mode`'s box corner minus the `rtgo`'s (the `rtgo` is the
    same geometry re-centred), instead of being lifted onto its base. Rock columns and terrain
    pieces are centre-pivot, many props corner-pivot. A type whose `mode` is missing or has
    another box keeps the base rule. Covered by `himap/origine_forge_test.go` (new) and
    `himap/maillage_variante_test.go` (modified).
  - `himap/origine_forge.go`, `maillage_variante_representation.go` and `kits_forge.go`
    (LOCAL-CHANGE): the `mode` an `rtgo` representation is measured against draws that
    representation's own permutation (the sections whose permutation, else region, carries the
    representation name), the rule of Ekur's Forge map import (TheHaloArchive,
    GPL-3.0-or-later). Fortress's type -960331706 keeps a 2.29 m default and a 2.20 m "forge"
    permutation; its "forge" `rtgo` was compared with the default, failed the same-box test and
    sat 1 m off in X and Y (721 player samples inside it, 3 now). Covered by
    `himap/origine_forge_test.go` (modified).
  - `himap/origine_forge.go`, `maillage_variante.go`, `maillage_variante_representation.go` and
    `kits_forge.go` (LOCAL-CHANGE): an `rtgo` is measured against the first `mode` of its own
    size among those its definition reaches (one per `bloc`/`scen`/`mach`), not only the first
    one. Origin's rock type -1241957150 has Small, Medium and Large `bloc`s (4.3, 21.5 and
    34.5 m) and Medium-sized `rtgo`s: held against Small, it kept the base rule and sat half its
    scaled height off its centre pivot, through a base (4 308 player samples inside object
    #1221's box, 6 now). Covered by `himap/origine_forge_test.go` (modified).
  - `himap/maillage_variante_representation.go` (LOCAL-CHANGE): a Forge object's dynamic
    representation (the food's +0x34 block: the `bloc`/`scen`/`mach` it spawns as) draws the
    model variant its record names (StringID at +0x04) through its `hlmt`, not every region's
    permutation 0 (`variantesRepresentations`). On AIMBOTZ V2 the dynamic floor rectangles,
    switches and screens drew a fixed orange or a default material where the game draws the
    style material their Forge style repaints (green rectangles, colored switch frames).
    Covered by `himap/representation_variante_gamefiles_test.go` (new).
  - `files-reader/mapvar/mapvar.go` (LOCAL-CHANGE): `Object.ModeForge` reads the object's Forge
    mode at `#8/24[0]/0` (3: telescoping, `ModeForgeTelescopique`).
  - `files-reader/mapvar/socles.go` (LOCAL-CHANGE): `PadSpot.Forward` and `PadSpot.Up` carry
    the representative object's own axes, so the served `mapWeaponPads` can pose a weapon rack's
    weapon in the rack's orientation.
  - `himap/telescopage_forge.go` (new, LOCAL-CHANGE) and `maillage_variante.go` (modified): a
    telescoping Forge object leaves its scale at 1 on the axes where every size of its type
    has the same extent. Outlook's ring plates (all sizes 0.41 m thick) stored 5.09 there and
    stood 2.09 m tall through the floor; the base door frames (all 0.41 m deep) stored 15.4 and
    made a 6.2 m tunnel (10,893 player samples inside both, 0 now). Ekur does not handle
    telescoping. Covered by `himap/telescopage_forge_test.go` (new).
  - `himap/premiere_personne.go` (LOCAL-CHANGE): `SourcesArme` falls back to the one indexed
    `jmad` of the weapon's dependency table when no couple of inline references resolves and
    the inline graph's GlobalID is indexed by no module. The Vestige Carbine (weap 3e070217)
    names 78912884, which no installed map indexes; its dependency table carries d7292132, its
    real FP graph. It had no first-person rig and its gun floated without arms; no other
    weapon changes (91 to 92 rigs). Covered by
    `himap/premiere_personne_dependances_gamefiles_test.go` (new).
  - `himap/couches_style.go` (new, LOCAL-CHANGE) and `materiaux.go` (modified): a material of a
    layered shader (`0xdb8cbebb` and family) binds no color map; its look comes from the
    `style_info` block of its `mat ` tag, resolved through the game's style tables (mwsy style
    list, default style; palette mwpl; region and base intention; swatch mwsw) the way Ekur's
    `material_coating.rs` does. The base layer carries the gradient color map and the chosen
    variant's colors. Before this, those materials had no layers and no surface and drew a flat
    tint (the tan, brown and yellow walls of Forge maps). Covered by
    `himap/couches_style_test.go` (new, gamefiles).
  - `himap/telescopage_forge.go` and `maillage_variante.go` (LOCAL-CHANGE, modified): a
    telescoping object's stored scale multiplies its type's reference dimensions (`food` root
    +0xE4), not the extent of the model drawn for it, and where that reference resizes the
    model the stretch is centred on the model's box. Outlook's I-beams (type -1722685555,
    reference half their 0.4 x 0.4 x 0.8 model) were drawn twice the game's length from one
    end: an 8.4 m girder ran 5.9 m out of a base's front and a beam ran along its floor like a
    curb. Ekur scales by the stored scale too and draws them the same way. Covered by
    `himap/telescopage_forge_test.go` (modified).
  - `himap/telescopage_forge.go` (LOCAL-CHANGE, modified): a type that telescopes on every axis
    (no axis on which all its sizes agree, `telescopage.libre`) is stretched about its model's
    box centre on every axis, the reference resizing the model or not. Origin's pad cylinders
    (type 1720205523) rose 0.5 m through the pads from their foot; centred, their tops are the
    surfaces players stand on. Measured with `internal/meshbuild/solids_gamefiles_test.go`
    (players inside placed solids, 15 stored matches): Origin 948 / 150 feet / torso samples
    -> 12 / 94, Outlook 1861 / 1 -> 3 / 1, Solitude 47 / 100 -> 44 / 96, no map higher.
    Covered by `himap/telescopage_forge_test.go` (modified).
  - `himap/telescopage_forge.go` (LOCAL-CHANGE, modified): the anchor of the stretch follows the
    type's scale limit type (`food` root +0xB0, Z-15 "Scale Limit Type"): a World Size type (2,
    Outlook's door frames 690293631) keeps its model's origin on the axes the reference does not
    resize, every other type is stretched about its box centre on every stretched axis
    (`telescopage.tailleMonde`). Origin's slab ramp #2564 (type -1170643676) drawn from its
    origin rose 0.5 m above the platform players stand on at 62.33; centred, its top meets it at
    (11.03, 62.33), as the player feet and the type's telescoping asset (ftat 2c9641ea, corners
    moving about z 0.74) say. Players inside placed solids (`internal/meshbuild/solids_gamefiles_test.go`, 61 stored matches): feet on Origin's six matches 12/36/8/4/22/28 -> 8/21/6/1/6/9 (#2564 off the worst list), Disciple 42 -> 22, every other count unchanged (Outlook 3 / 1). Covered by `himap/telescopage_forge_test.go`
    (modified).
  - `himap/maillage_variante.go` (LOCAL-CHANGE, modified): `CollecteSolidesVariante` places a
    variant's objects without resolving materials or textures (shared with
    `CollecteMaillageVariante` through `poseGeometrieVariante`), for that measurement.
  - Forge style materials drawn as Ekur's HIMS shader does (`hims.py`, `layered_shader.py`,
    `infinite_masking_sorter.py`, `forge_map_operator.py`; TheHaloArchive, GPL-3.0-or-later):
    - `himap/couches_style.go` (modified), `couches.go`, `materiaux.go`: every zone of a style
      material, not only its base: zones 2 to 4 weighted by Mask0 R, G, B (zones 5 to 7 by
      Mask1), the style's grime by clamp(ASG.B + amount - 1), the material's own normal map and
      ASG occlusion on each zone (`Couche.NormaleObjet`, `Couche.ControleASG`), and a
      transparent base intention cut where the ASG alpha is low (the alpha is the opacity)
      when the ASG has an alpha (`Decoupe.AlphaSeul`). Fortress's 7705398e decals drew as a
      near-black slab. The cut was first written as 1 - ASG alpha, which drew Fortress's ivy
      and plant clumps as dark sheets with leaf-shaped holes; their ASG alpha is high on the
      leaves (`glb_couches.go` `composeMasqueStyle`).
    - `himap/styles_forge.go` (new), `files-reader/mapvar/mapvar.go` (`Variant.StyleGrimes`,
      style fields 8 and 10), `maillage_variante.go`, `maillage_variante_poses.go`,
      `maillage_monde.go`, `forge_teintes.go`: an object's own Forge material (`.mvar` root
      field 8) repaints the zones it names, from the embedded catalog of Ekur layers, and
      replaces the grime. Each (material, style) pair gets its own GLB material; before this a
      layered material dropped the object's style and drew its default colors (flat white
      walls, flat yellow sandbags). The style's color moves the swatch colors toward it by its
      intensity; Ekur reads these but never draws them, so that rule is ours.
    - `himap/glb_couches.go`, `glb.go`, `glb_masques.go`, `textures_monde.go`: Ekur's Forge
      import makes UV1 the active map, which the HIMS masks, ASG and normal read, while the
      swatches read UV0. The composed mask (`MasqueStyle`) is written on UV1, the layers flag
      the normal and control maps laid there (`normaleMacro`, `controleMacro`), and a cut lives
      in the mask's alpha (`decoupeMasque`). Read on UV0 they streaked across scaled blocks.
      Swatches only a style draws are read at 256 (`coteEchantillon`).
    - `himap/couches.go` (`Couches.EtirementObjet`), `couches_style.go`, `glb_couches.go`
      (`etirementObjet` extra): a Forge style material's layers read UV0 stretched by the placed
      object's scale, as shaders 7705398e / db8cbebb do (forge_uv_mod_method 0, pixel program
      41fe438c, vertex program c62dd74f TEXCOORD5); the viewer applies it. Vacancy's exposed
      brick (object #992 at scale 9.7 x 7.8 x 5.9) drew its brick swatch several times too large.
    - `himap/couches_style.go` (`adapte`, `couches`), `couches.go` (`Couches.NormaleBase`),
      `glb_couches.go` (`normaleBase` extra), `textures_monde.go`: a Forge style layer keeps its
      swatch's own detail normal on the layers' coordinates, stacked additively (the grime lerps
      toward flat), and the material's own normal map is written once as `normaleBase`, added in
      xy over the chain by the viewer (db8cbebb pixel program 6020912e). Before, every layer drew
      the material's normal in place of its swatch's.
    - `himap/glb_poses.go` and `himap/maillage_variante_poses.go`: optional diagnostic
      node names include the original Forge object index and type; disabled by default.
    - `himap/maillage_variante_poses.go` (`avecJeuMacro`): a Forge object's mesh without UV1
      reads its UV0 there, as Ekur keeps the active map when UV1 is missing. Foliage cards have
      no UV1; zero-filled, their cut, ASG and normal read one texel.
    - `himap/glb.go`, `glb_masques.go` (`alphaTranche`): an alpha-only cut whose alpha never
      crosses the threshold leaves the material opaque. Fortress's Forge walls carry an ASG
      alpha of 0 to 4, which the coverage reading above would otherwise cut away entirely.
    Covered by `himap/styles_forge_test.go` (new), `himap/decoupe_feuillage_test.go` (new) and
    `himap/couches_style_test.go` (modified, gamefiles).
  - Forge styles and representation palettes from the game's own tags:
    - `himap/styles_forge.go`, `forge_teintes.go`, `maillage_variante.go` (`OptionsVariante`
      `StylesMvar`, `SaletesMvar`, `CatalogueForge`), and `internal/mapmesh/variant.go`: an
      object's Forge material resolves its swatches in the game's Forge palette (mwpl
      0x4FD73754, Ekur's FORGE_PALETTE) through the material-style swatch reader
      (`echantillonBrut`), the embedded catalog only filling swatches the game does not name.
      The catalog is Ekur's export of that palette keyed by each entry's notes string, so
      entries sharing one overwrite each other (324 entries, 318 kept). Fortress's sandstone
      (-1773215225, 136 style layers) and moss (-422696516, 77) swatches were among the lost,
      and the Human Brutalist walls naming them drew their default pale concrete (visible
      triangles with a pale low-chroma base layer: 16.0% before, 2.2% after). Flat tints gain
      the styles the game resolves (`completeTeintesForge`).
    - `himap/maillage_variante_representation.go` (`palettesRepresentations`,
      `paletteDeRepresentation`), `maillage_variante_palette.go`
      (`listeMateriauxPaletteTrous`): an `rtgo` representation draws the palette its food
      record names (+0x44), not the first palette after its `rtgo`; an empty slot keeps the
      default palette's material. Eroded Terrain E's ten representations share one `rtgo` and
      name eight palettes; Fortress's choice (-437051236) drew the "Default" one.
    - `himap/couches_style.go` (`ZonesStyle.premiereZone`, `couches`): an object's Forge style
      layers start at the material's first lit zone. Forge's cloth and decal planes (shader
      0x7705398e: Fortress's team banners, moss and stain planes) have an empty base zone and
      draw their surface on Mask0 R; the style's red or blue landed on the empty base, under the
      material's own brown Mask0 R swatch.
    - `himap/styles_forge.go` (`coucheUnie`), `couches_style.go` (`ZonesStyle.unie`): a style
      layer naming the empty swatch (Forge's "Blank", -656357566) with a color draws that color
      flat on its zone, with the zone's own maps (or the first lit zone's). It used to resolve to
      nothing and leave the zone to the material: Fortress's Forerunner Platform panels in the
      blue tower name Blank in near-black brown on Mask0 R and drew the material's pale
      blue-grey there. A Blank layer without a color still leaves the zone to the material.
    - `himap/styles_forge.go` (`teinteTrio`, replacing `rgbCatalogue`): a style tint keeps its
      swatch's gradient. Each of the bottom, middle and top colors keeps its brightness relative
      to the middle and takes the tint's hue (an inference, Ekur never draws these colors).
      Moving all three onto the tint erased Design Grid's lines on AIMBOTZ V2's grey floors and
      walls (tint at intensity 1), where the game draws them lighter than the cells.
    Covered by `himap/styles_forge_test.go`, `representation_test.go` (modified),
    `styles_forge_gamefiles_test.go` (new) and `representation_gamefiles_test.go` (modified).
  - `files-reader/mapvar/mapvar.go` (LOCAL-CHANGE): `Variant.Lighting` reads the variant's
    "Lights & Atmosphere" options at root[1][39]: field 0 the Sunlight intensity (Recharge: 9,
    its scenario sun's; Fortress: 25 over its canvas's 5), field 1 the Sunlight color override
    (a Forge globals color index) and field 18 its switch (1 on, inferred from the maps that
    carry a warm sun color there). Covered by `mapvar/lighting_test.go` (new).
    `Lighting.SunDirection` (and the `SunDirection` type) reads field 2, the Sun Direction
    {0: yaw, 1: pitch}: the level `dwsg` sun's azimuth and latitude (native variants store their
    scenario's: Recharge 250/28, Live Fire 138/52, Streets 220/22, Aquarius 60/40). Covered by
    `TestReadSunDirection`.
  - Foliage atlas cuts, `himap/decoupe.go` (`decoupeAtlasFeuillage`), `materiaux.go`: a shader
    that binds a leaf atlas color map (`0xca775400`, or 669c3e5e's slot 4) is cut by that map's
    alpha, the leaves' coverage. Fortress's pine clusters, bushes, firs and root clusters drew as
    dark angular cards (the atlas's dilated padding) because their shaders are not in the cutout
    table. Covered by `himap/decoupe_feuillage_test.go` (new).
    Changed 2026-12-30: the shader must also declare a clip threshold (`ac_threshold`), as the leaf
    shaders do. The plain diffuse shaders `41bbd6ad`, `9d1387c5` and `c1505561` name their color map
    the same way and never clip; cut by its alpha, twelve weapon charms lost most of their body.
    `41bbd6ad` left `rolesDecoupe` too (its byte 196 is `tod_threshold`, not a texture slot).
  - `himap/vitres_sombres.go` (new, LOCAL-CHANGE), `maillage_monde.go` and `glb.go` (modified):
    a glass pane the game shows dark is drawn as a dark grey opaque material, keyed by the
    pane's geometry (`rtgo`) because its glass material also draws real windows. Recharge's
    roof pane over the batteries (rtgo `1a27c1cf`, glass `0x4faa9c4f`, 230 triangles) drew as
    the clear glass placeholder and showed bright sky through the girder lattice, where the
    game shows dark grey; the long hall's windows (rtgo `43ec8b62`, same glass) stay glass.
    The stand-in material carries `extras.vitreSombre` (the glass GlobalID) and `teinte`.
    Covered by `himap/vitres_sombres_test.go` (new).
  - `himap/textures_monde.go` (new, LOCAL-CHANGE) and `cuisson.go`, `maillage_monde.go`,
    `maillage_variante.go`, `terrain_collecte.go`, `terrain_melange_bake.go`,
    `decorateurs_pose.go` (modified): the four map texture side constants become a per-build
    `TextureCaps` value (`OptionsCuisson.TextureCaps` / `OptionsVariante.TextureCaps`, zero =
    `CapsStandard` 512/512/256/256, the pre-change output; `CapsHigh` doubles each side)
    threaded through the world mesh and terrain texture reads. `coteSurface` (hard-surface,
    256) is outside the choice. Covered by `himap/textures_monde_test.go` (new).
  - `himap/maillage_monde.go` (a `surfaceCote` field), `himap/textures_monde.go` (the
    `coteSurfaceDure` reader), `himap/armes.go` (an `Arsenal.surfaceCote` field and
    `Arsenal.SurfaceCote` setter, copied onto each `Arme`/`Grenade`/`Equipement` mesh in
    `objet`), `himap/premiere_personne_rig.go` (copied onto the first-person rig's
    `Maillage`) and `himap/pieces_armure.go` (copied onto each armor piece's `Maillage` in
    `Armurerie.modele`, fix/fp-arm-coat 2026-12-08: the first-person arm pieces read at 1024; the
    3P piece library's arsenal sets none and stays at 256) (all LOCAL-CHANGE): the hard-surface side a weapon-library or first-person-rig
    build reads its textures at, set per arsenal. A map build leaves it zero and reads
    `coteSurface` (256, the pre-change output); the weapon library sets 512 and the
    first-person library sets 1024, so their sharpened hard surfaces stay the map build's
    unchanged. Covered by `himap/textures_monde_test.go` (`TestCoteSurfaceDure`).
  - `himap/couches_forerunner.go` (new, LOCAL-CHANGE) and `couches_noms.go` (modified): the
    Forerunner level shaders of Forge's "MP" pieces (9e8651c8, 55e97350, 71c12c90 and five
    others on Origin) declare the template's layers 2 to 4 but name their base outside it: a
    control map (0x8fd3629f), a normal map (0xfe080e52) and three blue-grey colors (0x0a1b7f9b,
    0xaf44c1b5, 0x16855291). Without that base the next layer, a 31.6% sand dust, covered the
    whole surface: 35% of Origin's layered triangles drew as sand stone where the game shows
    Forerunner metal. The colors' order and the red index are inferred. Covered by
    `himap/couches_forerunner_test.go` (new).
  - `himap/effet_arme.go` and `himap/modele_particule.go` (new, LOCAL-CHANGE): a weapon's idle
    particle effect, read down to the values a viewer simulates (the Shock Rifle's electricity,
    effect 1e471031). `Arsenal.EffetDeParticules` reads an effect's first level of detail: its
    locations (marker names), events (flags, duration) and particle systems (particle, location,
    coordinate system, camera mode, flags), each emitter's shape, axis scale, direction, billboard
    and its 28 properties as mapping functions with their inputs (the multi-spline, type 8,
    decoded piece by piece: line or cubic pieces, the bytes consumed exactly, else refused), and
    each particle's shader, bound textures (checked against their slots), blend mode, named shader
    constants and mesh. The constants' layouts are those of the shaders' DXIL reflection
    (`dispositionsParticules`, two particle shaders), cross-checked against the shaders' declared
    parameters. A `pmdf` particle mesh reuses the render-model geometry reader at its own root
    offsets (Sections +40, bounds +80, resource groups +172), its vertex buffers read from the
    tag's own data references, drawn in order without an index buffer as its Section's index
    buffer type byte (+0x19, LOCAL-CHANGE) says: 3 a triangle list, 5 and 0 a strip (restarts
    dropped, every other face wound back; the Frag's flash sphere a16ed9b7 reads 0; census of the
    486 `pmdf` meshes in `trianglesSansIndices`'s comment; `TestTrianglesSansIndices`). `MarqueursDuModele`,
    `ModeleDeLArme`, `TagArme`, `EmplacementsDesEffets`, `BitmapParticule` and `EspaceBitmap` (a
    bitmap's curve byte at +13 of its bitmaps record, sRGB = 5, and whether its format is signed)
    serve the weapon and first-person libraries. Covered by `himap/effet_arme_test.go` (new) and
    `himap/effet_arme_gamefiles_test.go` (new: the twelve systems, the shader layouts, the three
    meshes, the markers). `DecodeMappingFunction` (LOCAL-CHANGE) exposes the same function decoder for
    a weapon object function's `default function` bytes (the Heatwave's `fx_camo_off` maps `camo`
    through 1 - x). `MarqueurArme.Model` (LOCAL-CHANGE) is the marker's model-space frame at the
    rest pose (`NodeModelTransform` of its node, then its translation and rotation): the Heatwave's
    fin markers turn a quarter about up. A particle property may be a periodic function (type 3,
    LOCAL-CHANGE): `FonctionParticule.Periodic` carries its sub-functions (one, two when ranged),
    decoded by the emissive functions' `Periodique` reader and refused when their count does not
    match the ranged flag (the Shock Rifle projectile's jittering sprite, the systems some idle
    effects had left out). Covered by `TestProprietePeriodique`.
  - `himap/animation_effect_events.go` (new, LOCAL-CHANGE), `animations.go` (modified: a member keeps
    its effect events, the graph its effect references): `GrapheAnimation.EffectEvents` gives a clip's
    effect events (frame, default effect, marker), ported from The Library's `clip_events.go`;
    `GraphesDeIndex` reads a graph chain from a module index. Covered by
    `himap/animation_effect_events_gamefiles_test.go` (translocator device jmad 2ec1ad99).
  - `himap/animation_key_events.go` (new, LOCAL-CHANGE), `animations.go` (modified: a member keeps
    its frame events, member +0x10, 4-byte type/frame records), `premiere_personne_rig.go`
    (modified: `RigPremierePersonne.Cles` holds each baked clip's frame events by clip name, and
    `ActionsPremierePersonne` bakes `throw_weapon`): `GrapheAnimation.KeyEvents` gives a clip's
    frame events (`allow_interruption`, `allow_sprint_interrupt`, `primary_keyframe`...), ported
    from The Library's `clip_keys.go`. Covered by `himap/animation_key_events_test.go`.
  - `himap/animation_functions.go` (new, LOCAL-CHANGE), `animations.go` (modified: a member keeps
    its function list): `GrapheAnimation.Functions` decodes the functions an animation sets (the
    member's list at +216, its curves in blob section 16) and `Arsenal.ReloadFunctions`
    those a weapon's own graph sets through its `reload_1` animations (the Heatwave's
    `animation_event_function_variant_switch`, 1). Covered by `himap/animation_functions_test.go`.
  - `himap/animations_modes.go`, `animations.go` (LOCAL-CHANGE): `GrapheAnimation.Surcouches`, each
    set record's overlay table (+0x1c, 12-byte records in the action layout, ported from The
    Library's `clip_refs.go`), beside the actions in `Entrees`. The equipment activations live
    there. Covered by `internal/mapmesh/equipment_activation_gamefiles_test.go`.
  - `himap/cuisson.go`, `maillage_monde.go`, `glb.go` (LOCAL-CHANGE): `OptionsCuisson.AccepteSansStructure`
    (carried as `MaillageMonde.SansStructure`) lets `CollecteMaillageMonde` and the GLB writer
    produce a world mesh with no structure or terrain triangle (only its sky and sun) instead of
    failing. A Forge map on the blank canvas (`fo11_blank`, Empyrean) has its whole world in the
    variant layer; the app sets it for Forge canvases only.
  - `himap/geometry_normales.go` (new, LOCAL-CHANGE), `geometry.go` (`Mesh.Normales`),
    `maillage_monde.go` (`GroupeMaillage.ajoute` places them, `MaillageMonde.avecNormales`),
    `placements_scenario.go` (`poseModele`), `cuisson.go` (`ParcourtInstances` takes an
    `avecNormales` flag and reads `MeshAvecNormales` for the world mesh), `mobiles.go`
    (`poseMobile`), `armes.go`, `accessoires_armure.go`, `spartan.go`
    and `premiere_personne_rig.go` (modified): the game's own vertex normals, the LOD's buffer
    slot 5 (format 15: three unsigned 10-bit fields, each v / 1023 * 2 - 1, a direction that is
    normalized; the 2-bit field is not read), are read for the Spartan, its pieces and
    attachments, the first-person rig and the objects `Arsenal.objet` reads (weapons, grenades,
    equipment, vehicles), and now for a map's own geometry too: `CollecteMaillageMonde` sets
    `avecNormales`, so its structure and scenario placements (and their mobiles) read their
    normals, and `maillage_variante_poses.go` (`geometrieLocale` reads `MeshAvecNormales`) gives
    a map variant's placed Forge objects theirs, placed by the inverse transpose of the instance,
    and written as the GLB `NORMAL` (`ajouteNormalesGLB`); animated props go through the same
    `geometrieLocale` read, so their skinned meshes carry the normals too (`props_animes.go`)
    (`ajouteNormalesGLB`). Before this those GLBs carried no normal and the view shaded them per
    face: visible triangle facets on lit close-ups, and a faceted map (Live Fire's pillar). A
    group keeps normals only while every mesh it holds has them. Measured on the Spartan's `mode`
    (2.46 M vertices) against the triangles' own normals: mean dot 0.86, 73% within 30 degrees,
    the rest authored bends. Covered by `himap/geometry_normales_test.go`
    (new) and `himap/geometry_normales_gamefiles_test.go` (new: the Spartan's default armor and
    the BR75).

Tests: `map-images` passes. `files-reader/hinavmesh` fails before and after the merge
because its game-derived fixtures are not shipped here.

- `himap/emissif_fonctions.go`, `emissif.go`, `materiaux.go`, `glb.go` (LOCAL-CHANGE): retain
  object-driven emissive color mapping bytes and their input StringID in GLB material extras.

- `library/weapon_effects.go` (LOCAL-CHANGE): port attachment variant names from infinite-library 6eba6a2.
- `library/particle_effects_test.go`, `library/vehicle_effects_test.go` (LOCAL-CHANGE): compare attachments including variant slices.
- `library/weapon_effects.go` (LOCAL-CHANGE): `ReadObjectEffectsWithVariants` reads the attachment variant names of any object (the equipment gadgets' shared bloc d2939254 gates its camo and over_charge glows by them; infinite-library equipment-use-chain.md §3).
- `himap/armes.go` (LOCAL-CHANGE): `OuvreArsenalAvec` opens the arsenal with extra modules first on its geometry index (the Forge definitions module, so a Forge `bloc` resolves to its render model and markers); `OuvreArsenal` calls it with none.
- `library/object_attachment_effects.go` (LOCAL-CHANGE, new): `PlacedObjectEffects` reads a placed object's effect attachments (the record's type +0x04 `effe`, marker, scales, variant names; never +0x90, whose use is OPEN) and functions, the attachment half of the Library's `crate_effects.go`; `EffectAttachment.DrawnIn` filters by model variant.
- `library/object_attachment_effects.go`, `library/weapon_effects.go` (LOCAL-CHANGE): `PlacedObjectEffects` also reads the attachment flags byte (+0xc5) into `EffectAttachment.Flags`; `AttachmentAlwaysCreate` (bit 0) and `AttachmentScaleFromObject` (bit 1) name its bits (infinite-library forge-objects.md "Non-looping attachments", 64413a9b).
- `library/forge_representation.go` (LOCAL-CHANGE, new): `ReadForgeRepresentation` resolves a placed object's RepresentationID to its `food` record (+0x34 block, name +0x00, Default Representation +0x94, then record 0): object tag +0x24, Crate Variant +0x04; `Game.ForgeObjectModelVariant` names the model variant and its index (Crate Variant, else the object's default +0x70). From the Library's forge-objects.md dig M-variant (main d77cf79a). The record choice is `himap.ForgeRepresentationIndex` (library imports himap; himap cannot import library, whose tests import himap).
- `himap/forge_representation.go` (LOCAL-CHANGE, new): `ForgeRepresentationIndex` (the game's record choice: named record, Default Representation +0x94, record 0, shared with `library.ReadForgeRepresentation`), `RepresentationRetenue` (a food's chosen record name) and `varianteParDefautObjet` (object root +0x70). `himap/maillage_variante_representation.go`, `maillage_variante.go` (LOCAL-CHANGE): an object whose RepresentationID names no record (or carries none) is drawn by the record the game takes when that record draws another geometry than the type's first-reference model (`selectionRepresentation`, `representationsVariante`); a representation with no Crate Variant the model carries gets the object's default model variant. `himap/representation_test.go` covers the three record cases; `himap/representation_repli_gamefiles_test.go` (`TestRepresentationRepliSolitude`) is the census on `IT3D_FORGE_MVAR`.
- `library/weapon_effects.go` (LOCAL-CHANGE): `ReadObjectEffects` reads the effect fields (attachments and functions, no root-size check, no barrels) of the shared `object` base of ANY object tag (`bloc`, `scen`, `eqip`, `weap`); `ReadWeaponEffects` and it now share the attachment/function decoding (`objectAttachments`, `objectFunctions`). `library/tag.go` (LOCAL-CHANGE): `TagDependencies` exposes a tag's dependency table (group and GlobalID). `library/tag_test.go` (new, `synthTagWithDeps`) and `library/object_effects_test.go` (new) test both.
- `library/weapon_charging_effects.go` (LOCAL-CHANGE, new): `ReadWeaponChargingEffects` reads each trigger's charging effect (record +0x30) and charging time (+0x20) from weap root +0xcc0 "new triggers" (268-byte records), the part of infinite-library's `weapon_trigger_fields.go` the held-charge glow needs (Plasma Pistol 3515e05a, Ravager f2f07715). `ReadWeaponChargeSound` reads the looping sound attached (root +0x248) with the scale `primary_charged` (Plasma Pistol 61056194, Ravager 31826b4f).
- `library/weapon_effects.go` (LOCAL-CHANGE): `objectAttachments` keeps an attachment that names a `lens` or `gldf` tag directly (not an `effe`) in `WeaponEffects.Parts` (`PartAttachment`: group, tag, marker, scales); the Active Camo and Overshield pickups' blue and gold glow (Installation 08 pad_items.go).
- `himap/lumieres.go`, `niveau.go`, `glb_lumieres.go` (LOCAL-CHANGE): scenario-indexed active lights and INFERRED near-window fields, ported from infinite-library d992cb0. The gamefiles census is in `himap/census_light_gate_gamefiles_test.go`.
- `files-reader/mapvar/mapvar.go` (LOCAL-CHANGE): `SunColorLightingPalette` identifies the Forge lighting palette selector (infinite-library 9852a07).

- `himap/lumieres.go`, `himap/glb_lumieres.go` (LOCAL-CHANGE, onyx): each placed light's "Fog
  Intensity" (stlm light record +0x108, `Lumiere.Brouillard`; the float counted back from the
  inner cone in the Z-15 stlm layout), published as `levelupLights[].fogIntensity`, omitted at 0.
  Ported from infinite-library 2f213ca; the gamefiles log is
  `himap/lumieres_brouillard_gamefiles_test.go`.

- `himap/lumieres.go` (LOCAL-CHANGE, onyx): the rest of the light record's shared parameters in
  the Z-15 stlm order (Dimmer +0x3C, Far Begin +0xE8, Minimum Roughness +0x110, Area Light Radius
  and Length +0x11C/+0x120, Attenuation flags +0x1DE, Specular and Diffuse Contribution
  +0x1DF/+0x1E0) on `Lumiere`; read only, not exported. The gamefiles log of Recharge is
  `himap/lumieres_contribution_gamefiles_test.go` (new).
- `himap/lumieres_gamefiles_test.go` (LOCAL-CHANGE, onyx, 2026-12-03): counts only the local lights
  (112 on Recharge); the 2 static type-4 suns now exported beside them no longer fail it.

- Forge lighting (LOCAL-CHANGE, infinite-library 4bb2f03): `files-reader/mapvar/mapvar.go`, `mapvar/lighting_test.go`, `mapvar/lighting_atmosphere_test.go`; `map-images/himap/forge_lighting.go`, `atmosphere_forge_test.go`, `brouillard.go`, `glb.go`, `maillage_monde.go`. Named fields, unresolved tint selections, scene metadata and volumetric overrides.

- Forge zero defaults and wind (LOCAL-CHANGE, infinite-library 4a54423): `files-reader/mapvar/mapvar.go`, `mapvar/lighting_test.go`, `mapvar/lighting_atmosphere_test.go`; `map-images/himap/forge_lighting.go`, `atmosphere_forge_test.go`. Absent atmospheric floats are zero, volumetric overrides apply them, and wind is exported; an absent sun intensity stays nil, as in the Library.
- `map-images/himap/forge_lighting.go` (LOCAL-CHANGE, onyx): the tint picks' colors resolved in the Forge lighting palette (`SkyTintRgb`, `SunTintRgb`, `InscatterTintRgb`, resolved in meshbuild's `forgeAtmosphere`), exported as `skyTintRgb` / `sunTintRgb` / `inscatterTintRgb` `[r, g, b]` floats alongside their index entries.
- Recharge's moving pillars (LOCAL-CHANGE, infinite-library 48a4c9b): `himap/mobiles.go`, `mobiles_test.go` (new), `glb.go`, `maillage_monde.go`, `placements_scenario.go` (modified): the four mach d1da6809 pillars of Recharge export as their own `mobile:d1da6809@n` nodes with their footage-measured 215 s loop in the node's `extras.levelupMotion` (offsets additive on translation.y). Loop timing is measured from footage; travel and placement are inferred. The Library's glb_leger.go line has no counterpart here: this tree has no light writer.

- Recharge pillar phase (LOCAL-CHANGE, infinite-library 4bbe8f2): `map-images/himap/mobiles.go`, `mobiles_test.go`. levelupMotion gains phase (clip time at the match start, 73 s) and phaseAt "matchStart".

- Coh texture binding (LOCAL-CHANGE, onyx; infinite-library coh-binding.md): `map-images/himap/couches_hauteur.go`, `couches_noms.go`, `glb_couches.go`, `coh_binding_gamefiles_test.go` (new, gamefiles). A height-blend material's coh bitmap is found through its parameter's ordinal register (an index into the raw texture records) when the register is no $Globals byte offset; the shader's 1x1 default no longer shadows it. A coh larger than 1x1 exports as `hauteurNiveau.texture` with its `echelle` / `decalage`, beside the mean `coh`.

- Energy Sword blade Hologram material (LOCAL-CHANGE, onyx; ported from infinite-library e3eca56d, `fix/sword-blade`, merged to its main): `map-images/himap/hologram.go` (new, with `hologram_test.go`), `materiaux.go`, `textures_monde.go`, `glb.go`, `glb_couches.go` (modified). The energy-weapon shader family's blade half (`4be4892a` / `fe07bc61`, detected structurally by its declared `base_intensity`/`edge_intensity`/`emissive_strength` bytes, not by shader ID) now carries its real Hologram textures, transforms, scalars, flags, two colors and time-animated values (`Materiau.Hologramme`) into `extras.hologram` of the GLB material, in place of the untextured tinted-glass placeholder every other non-opaque material still gets. A hilt of the same family (no shape texture bound) is not read by this pass and keeps that placeholder. `internal/weapons/index.go` `SchemaCurrent` bumped to 50. The viewer's shader port is `web/src/features/match-replay/scene3d/energyField3d.ts` (ported from infinite-library `viewer3d.js` `HOLOGRAM_FRAGMENT`), wired into `weaponModels3d.ts` and `firstPersonArms3d.ts`. The per-view exposure constant (`HologramExposure`, assumption) is carried over unchanged from the Library's own eyeballed value under its Neutral tone map; onyx tone-maps with ACES, so it is a starting point, not a verified match, pending a live look.
- Wetness layer (LOCAL-CHANGE, onyx; infinite-library wetness-dxil.md, DXIL of ad1c73c1 / program 5b53188f): `map-images/himap/couches_mouillure.go` (new, with `couches_mouillure_test.go`) reads the wetness_* block (mask, puddle normal, height/puddle offsets and contrasts, tint, panning, sediment) by name; `couches.go` gains `Couches.Mouillure`, `couches_noms.go` reads it after the detail block, `textures_monde.go` loads its two textures, `glb_couches.go` publishes `couches.mouille`.

- Forward water material (LOCAL-CHANGE, onyx; infinite-library docs/research/water-dxil.md): `map-images/himap/eau.go` (new, with `eau_test.go`), `materiaux.go`, `glb.go`, `textures_monde.go` (modified). Materials of the forward water shader `0278b76b` (`shadersEau`; Live Fire's canal) are no longer glass (`Vitre()` returns false for them): their DXIL-traced `$Globals` fields (fog colors and depth law, roughness, foam, refraction, caustics, normal layers, and the dead reflection fields by name) and bound textures are read into `Materiau.Eau` and published as `extras.eau` of an opaque GLB material whose base color is a flat stand-in of the fog color. Recharge's pool film shaders (`1e9e7a91`, `2abae03b`) are not water (water-dxil.md section 2) and are left as they were. The viewer's draw is `web/src/features/match-replay/scene3d/water3d.ts`.
- Forge water shaders (LOCAL-CHANGE, infinite-theater-3d, 2026-12-20): `map-images/himap/eau.go`, `eau_test.go`, `couches_noms.go`, `couches_noms_surface_test.go`. `shadersEau` adds shdv `8d3213b7` (Forge Water Plane, material `fb66e945`; `0278b76b` is its pixel program, not a shdv) and `fd9cd8a5` (same template without `vista_fade_distance`, later bytes 16 lower: `eauDecalageVista`, `eauOctet`). The surface table entry `{couleur: 0x03157fae}` is removed: `0x03157fae` is `waterLayer1_normal_texture_textureIndex`, so it drew the ripple normal map as albedo.
- Gradient-only see-through layers (LOCAL-CHANGE, onyx; infinite-library water-dxil.md section 4.1(a)): `map-images/himap/materiaux.go`, `materiaux_melange_test.go`. `Opaque()`'s alpha-blend gate counts a degrade layer (`CoucheDegrade`) as real content (`coucheReelle`, was `coucheCouleur`), so an alpha-blended material whose only layer is a gradient (Recharge's pool films `c780a68e`, `1c0890f9`) goes out with its layers instead of a bare BLEND; glass stays excluded through `!Vitre()`. Superseded on 2026-11-29 by the entry below: drawing those films opaque put a black disc over the Whirlpool.
- See-through films and layered see-through materials (LOCAL-CHANGE, onyx; infinite-library docs/research/sweep-blend.md mismatches A, B, C and dam-pool-film.md "The films' real alpha"; reconciles 9bda7983 and d6d3a266): `map-images/himap/film_alpha.go` (new, with `film_alpha_test.go`), `materiaux.go`, `glb.go`, `textures_monde.go`, `materiaux_melange_test.go` (modified). The film shaders `1e9e7a91` (forward entry `839da519`) and `2abae03b` (program `688ee58c`) compute their alpha as `r^2 + fade x (saturate(alpha_Scale x r + alpha_Bias) - r^2)`, `r` the alpha map's red (CONFIRMED from DXIL); `alphaFilmParNoms` reads the alpha map and the three scalars by name (`shadersAlphaFilm`), `textures_monde.go` loads the map, and `calculeCouverturesFilms` sets `Materiau.CouvertureFilm`, the mean of that alpha over the map with the depth fade left out (it needs the scene depth; INFERRED for `alpha_Density > 0`). An alpha-blended, non-glass material whose layers are degrades alone is a film (`FilmDegrade`) when that coverage is under 1: not `Opaque()`, written BLEND with its blend mode, its layers (`CouchesExportees`) and `couverture`. Without a decoded coverage, or at full cover (Streets' wet asphalt `2bc7850d` must read so; same shader and shape), it keeps `coucheReelle`'s opaque drawing. A see-through layered material of another rank that is neither glass, a decal, water, a hologram, an emitter nor a multiply rank (`couchesTransparentes`) exports its layers too. An alpha-blended emitter (blend 3 or 5) writes its picture with its own alpha (`imageCouleurAlpha`). The viewer side is `web/src/features/match-replay/scene3d/mapModel.ts` `seeThroughLayers` and `seeThroughBlending`.
- Base layer's second control map (LOCAL-CHANGE, onyx; infinite-library detail-layer-dxil.md section 6.1, DXIL of shader 24d83521): `map-images/himap/couches_hauteur.go` reads `layer1_control_map_uv2_texture` (only a bitmap the material binds itself, never the shader's placeholder default) and `layer1_height_offset` (`controleUV2ParNoms`, `exportControleUV2`); `couches.go` gains `Couche.ControleUV2`, `couches_noms.go` reads it on template layer 1 beside its primary control map, `textures_monde.go` loads it, `glb_couches.go` publishes `couches[0].controleUV2` (its image in the control's channel order with the raw blue in alpha) and exports the macro mask with its game red; `couches_controle_uv2_test.go` (new).
- Macro control map (LOCAL-CHANGE, onyx; DXIL of e0ef557f pixel 693bf529 L1585-1620, same block in 437649f6): `map-images/himap/couches_macrocontrole.go` (new, with `couches_macrocontrole_test.go`) reads `macro_control_map_texture` (a bitmap the material binds itself) and `macro_roughness/occlusion/metallic_intensity` (`macroControleParNoms`, `exportMacroControle`); `couches.go` gains `Couches.MacroControle`, `couches_noms.go` reads it in `couchesDeNiveau`, `textures_monde.go` loads it at the layer size, `glb_couches.go` publishes `extras.couches.macroControle` (image in the control order, imageControle).
- Material processing kind (LOCAL-CHANGE, onyx; infinite-library composite-dxil.md, "Follow-up: the height-blend threshold form"): `map-images/himap/couches_traitement.go` (new, with `couches_traitement_test.go` and `couches_traitement_gamefiles_test.go`) reads a shader's `k_MaterialProcessing<kind>` from its `shbc` programs' reflection metadata (`readDxilMetadata`, the first program that names one); `couches.go` gains `Couches.Traitement`, `materiaux.go` `LitMateriaux` fills it once per shader (`lecteurTraitements`), `glb_couches.go` publishes `couches.traitement`. The viewer picks the template layers' height blend by it (CompositeDefault's threshold-and-gate form).
- `map-images/himap/sondes_gamefiles_test.go` (LOCAL-CHANGE, onyx): its half-float decoder is renamed `flottantDeDemi`; `glb_reflection_hdr.go`'s encoder `demiFlottant` took the name, which broke the build of every gamefiles-tagged test of the package.
- Depth-only alpha clip read by name (LOCAL-CHANGE, onyx; infinite-library poster-clip-dxil.md, DXIL of shader 4c8f46d6): `map-images/himap/decoupe.go` (`decoupeParNoms`, names `alpha_power` / `alpha_add` / `ac_threshold` hashed with `mapvar.LabelHash`), `materiaux.go` (`Decoupe.Noms`, read for an opaque layered material without another cut), `glb.go` (`extras.decoupe` gains `puissance` / `ajout` for such a cut; the crossing gate reads `alphaTrancheDecoupe`), `glb_masques.go` (`alphaTrancheDecoupe`), `decoupe_noms_test.go` (new). Streets' torn posters (`mat_df7b57de`) go out MASK at `ac_threshold` with their first layer's color map as a PNG carrying its alpha, through the existing cut path, instead of a JPEG that drew the holes black.
- Holographic sign border mask (LOCAL-CHANGE, onyx; infinite-library docs/research/buena-wall.md section 2, DXIL of shbc 06434015): `map-images/himap/emissif.go` (`BordureEmissive`, `bordureEnseigne`), `materiaux.go`, `textures_monde.go`, `glb.go`, `emissif_test.go`. A material of shader `6eb5a1b6` clamps its opacity factor to `min(1, opacity)` and carries its `border_edge_map` (postprocess slot 108, transform register 8, the decoder's `$Globals` +108 / +128), `min_value` (+104) and `border_edge_intensity` (by name); `glb.go` publishes them as `extras.emissionBordure` (the bitmap with its channels exact, `TEXCOORD_1`, scale and offset, the bitmap's sRGB curve), which the viewer multiplies into the sign's light.
- Screens family (LOCAL-CHANGE, onyx; DXIL of shader `170fd0e8`'s pixel program `01f8ba5a`): `map-images/himap/emissif.go` (`ScanlineEmissive`, `scanlineEcran`, `ControleEcran`, `controleEcran`, `Emissif.bitmaps`), `textures_monde.go`, `glb.go`, `emissif_ecran_test.go`, `emissif_ecran_gamefiles_test.go` (new). A material of the screens and lit panels form reads `base_emissive_amount` as a blend weight clamped to [0, 1] (not a multiplier of the force), its picture on UV2, its scanline term (bitmap at slot 156, panning, remap white/black) and its control map (bitmap at slot 68, sampled on UV0 through its own transform; its blue channel masks the picture by cb^2 and the lit surface under it by 1 - cb). Every texture a light samples (`Emissif.bitmaps`: picture, sign border, scanline, control map) is read by `textures_monde.go`, so `glb.go` exports them in `extras.screenFamily` (`scanline`, `control`). Recharge's Elevator screen (`mat_ce6349de`) binds scanline `f7fb2456` and control map `b3424873` (pinned by `TestEcranRechargeGamefiles`). The control map also carries the surface's roughness remap (`ControleEcran.RugositeBlanc`/`RugositeNoir`: `base_roughness_white`/`base_roughness_black`, 01f8ba5a:198-199, roughness = red x white + black), exported as `control.roughness`; Recharge's Elevator screen reads 0.95 / 0.05. `glb.go` and `glb_couches.go` (`imageEmissionEcran`, `couleurOpaque`) write a screen's picture (170fd0e8 only) as its RGB, opaque: image/jpeg premultiplies an NRGBA by its alpha, which no 170fd0e8 pixel program reads (each samples base_emissive_map's rgb), and the Elevator screen's picture (bitmap 2a2bdabc, 98% of pixels under alpha 64) lost its line art and text to it. Every other opaque emitter keeps `imageCouleur`'s premultiplied write: the neon family (fa04e237) reads its detail map's red and green, and Streets' 4483f670 hides unrelated red and blue under its alpha (`TestEmissifImagesStreetsGamefiles`).
- Native-size layer textures on large surfaces (LOCAL-CHANGE, onyx; Jordan 2026-11-24, threshold picked 2026-11-30 from the Live Fire / Recharge / Streets census): `map-images/himap/textures_natives.go` (new, with `textures_natives_test.go`), `textures_monde.go`. On a High build (`CapsHigh`), each layer texture (color, normal, control, detail) gets its lowest density at the cap over the materials it covers (world area and layer-set UV area, tiling applied; materials under 1 m² or with collapsed layer UVs left out); one in [8, 64) texels per meter that the cap cuts is read at its native size. `resoutTextures` logs the count and the added GPU estimate. Standard builds are unchanged.
- BC passthrough (LOCAL-CHANGE, onyx): `map-images/himap/blocs_bc.go` (new), `bitmap.go` (`Texture.Blocs`), `textures_monde.go`, `glb_couches.go` (roles `imageCouleurBC`, `imageNormaleBC`), `glb_masques.go` (`gltfTexture.Extensions`), `cuisson.go` (`OptionsCuisson.PasseBC`), `maillage_monde.go`; `map-images/bitmapdecode/bitmapdecode.go` (`Format.TightLevel`). A KTX2 map build reads its layer color maps stored as BC7 and its layer normal maps stored as signed BC5 as the game's own blocks: the level the size rule keeps and every level below it, rows repacked from the 256-byte resource pitch, the 64..1 tail encoded with bcn from the smallest level. The writer puts them in the GLB as uncompressed KTX2 files of that vkFormat (BC7 sRGB or unorm by the bitmap's curve, BC5 snorm) named through `KHR_texture_basisu`, which texcompress leaves as they are. Only the layered shader reads these roles; decal and wetness normals and every rewritten image keep the old encode. Phase 2 (`bc1_bc7.go` new, `glb_couches.go` `imageBrutBC` / `textureCanaux` / `canauxDeRole`): BC1 bitmaps are converted block for block to BC7 mode 5 (within 2 levels; three-color blocks that use their half point or black are encoded from their pixels by bcn), so they share the BC7 arrays. The texture read only copies the game's levels (`BlocsBC`, source format); the BC1 conversion and the tail (fastest BC7 setting) run in `BlocsBC.Sortie`, inside the writer's parallel deferred encodes. Control-family uses (the control, a gradient's index, the second control map) of a bitmap with kept blocks name one raw linear BC7 image per bitmap, and the layer's extras carry each use's channel order (`canauxTexture`, `canauxControle`, `controleUV2.canaux`: 1 A,G,R,1; 2 A,G,R,B; 3 R,G,B,1; 4 G,1,R,1), which the viewer applies where it samples. `imageASG` and mono formats keep the encode.
- LOD fallback keeps the finest (LOCAL-CHANGE, onyx): `map-images/himap/geometry.go` (`choisitLOD`). When none of a mesh's LODs fits under `MaxTrianglesPerMesh`, `chooseLOD` keeps the finest instead of the last list entry, and every choice is made by triangle count (the list order is not guaranteed); an unreadable LOD is never picked. Live Fire's main structure (rtgo 386fcb20 mesh 1: 64,643 to 60,165 triangles) gains 7%. The same rule in `map-images/library/geometry.go` (`pickLOD`, the models read through the Library's chain: vehicles, grenades), weapons library schema 57.
- Masked decals (LOCAL-CHANGE, onyx): `map-images/himap/decal.go` (`masqueDecalDuShader`, `masqueDecal`, `shadersMasqueDecal`), `materiaux.go` (`Materiau.MasqueDecal`, `OpaciteDecal`), `textures_monde.go` (the mask's read), `glb_couches.go` (`imageMasqueDecal`), `glb.go` (`extras.decalMasque`, decal_opacity in the alpha factor). A layered decal of a traced shader (25144b6b, 47b5f7e5, e7c923fb, 6c9041ff, 9b2a48b0, c631cc1b, b0f56e14 and 177ed750, each from its entry-0 DXIL, infinite-library decal-25144b6b-dxil.md; the two-layer 1cee7bc6, 9351ed45, 98a83ad3 and f3a0d39e left out) exports its macro_mask_map_texture's linear red as its coverage mask.
- Texture read time (LOCAL-CHANGE, onyx): `map-images/himap/textures_monde.go`. A map build's `resoutTextures` (texture caps set; weapon, rig and piece reads have none) logs `textures read` with its counts and milliseconds, the share of the geometry stage that a texture cache keyed by tag identity would save.
- Layer UV streams (LOCAL-CHANGE, onyx; ported from infinite-library branch decode/layer-uv-streams, docs/research/layer-uv-streams.md, CONFIRMED in HaloInfinite.exe 0x1405bf1e4 and the DXIL): `map-images/himap/geometry_uv.go` (`emplacementUV`, `uvDepuis`, `uvs`), `geometry.go` (the `Mesh.UV` comment), `maillage_monde.go` (comment), `couches.go` (`couchesDuMateriau`), `couches_jeu_uv.go` (new, generated by the Library's gamefiles `TestLayerUVSetCensus`, copied verbatim, 241 shaders), `couches_jeu_uv_lookup.go` (new), `geometry_uv_test.go` and `couches_jeu_uv_test.go` (new, synthetic); `internal/mapmesh/mapmesh.go` (`BuildFormat` 96). Verified entry-for-entry against the Library's final layer-UV version (infinite-library 88035aff; the onyx port already carried its final table): no code difference remained to port; the per-layer (Couche-level) set stays open in the Library as well, and the viewer consumes the per-material `jeuCouches`. A LOD's empty UV slot 1 or 2 takes the previous set's stream (set 1 takes set 0's, set 2 takes set 1's or set 0's), dequantized with the missing set's own bounds, as the game binds it, instead of being zero-filled. A level shader's template layers take the UV set its own pixel program samples them on (`Couches.JeuUV`, exported as `extras.couches.jeuCouches`): set 1 or 0 for the 241 shaders in the table, set 2 otherwise. Not ported: the census test itself (game files) and the object path (`library` package), which the Library left open too.
- Per-layer UV sets (LOCAL-CHANGE, onyx; generated by infinite-library TestLayerUVSetCensus with LAYER_UV_PER_LAYER_WRITE): `map-images/himap/couches_jeu_uv_par_couche.go` (new, generated `jeuxParCoucheParShader`), `couches_jeu_uv_lookup.go` (`jeuxDesCouches`), `couches.go` (`Couche.JeuUV`, `Couche.HorsGabarit`, `couchesDuMateriau`), `couches_noms.go` (the Forerunner base is `HorsGabarit`), `glb_couches.go` (a layer's `jeu`), `glb.go` (a layered decal's first layer on its own set), test `couches_jeu_uv_test.go` (`TestJeuxDesCouches9a933a15`).
- `himap/premiere_personne_rig.go` (LOCAL-CHANGE): `RigPremierePersonne.PreparerExport` runs the GLB writer's one-time mesh preparation (retireSansDessin) on a rig's model, and `ModeleAPeau.ClonePourExport` copies a skinned model with read-only content shared and the export state (the surface flags) owned by the copy, so one rig read can be encoded in parallel.
- `himap/premiere_personne_rig.go` (LOCAL-CHANGE): `Arsenal.ModeleArmePremierePersonne` exposes the first-person weapon model resolution (the 3P render model in its default variant when the weapon tag references its own `mode`, the `mode` itself otherwise) so the first-person rig memo can key on what a rig actually draws, not just on the weapon's `Mode`/`Graphe`.
- Native probe Y frame (LOCAL-CHANGE, onyx; ported from infinite-library c0332be5, docs/research/native-probe-moments.md): `map-images/himap/sondes.go` (`retourneTranches`), `glb_sondes_test.go` (`TestRetourneTranches`). The game addresses a native `stlm` probe y at tile row block ny-1-y (`m_gridToUVWScale` = (1, -1, 1) / n) with tile rows toward -Y, so the reader flips every Z slice of the irradiance and of the sky visibility on read: probe y at block y, rows toward +Y, the frame the header always stated and the Forge blob already gives (not flipped). Every native probe read before this was mirrored about its region's Y center. The Library's data test (`TestSondesMiroirY`) needs game files and is not ported.
- Native probe moments and normal bias (LOCAL-CHANGE, onyx; ported from infinite-library c0332be5, docs/research/native-probe-moments.md): `map-images/himap/sondes.go` (`regionOffVSM` / `regionOffDecalZ` / `regionOffPasZ`, `rangsRegion`, `momentsNatifs`, `BiaisNormalSondes`, `RegionSondes.Moments` / `BiaisNormal`), `sondes_forge.go` (`momentsRangementStlm`, `tuilesRangementStlm`), `glb_sondes.go`, `glb_sondes_test.go`, `sondes_forge_test.go`, `sondes_gamefiles_test.go` (the `rangsRegion` signature). Each `stlm` region reads its moments texture by its "VSM bitmap index" at +0x38 (not start + 2: a Z-offset texture can sit between), RG16F 16x16 tiles flipped into the game's Y frame like the irradiance, and the Forge blob's +256 tile likewise; `m_normalBias` = min(1, 0.1 x the smallest cell), the Z cell replaced by the tag's Z spacing when the region has a Z-offset texture. `levelupProbes` regions carry `moments` (absent when none) and `normalBias`; the object carries `momentsTile` 16. The Library's glbmerge and bake changes have no counterpart here.
- Dropped proxy shells (LOCAL-CHANGE, onyx; ported from infinite-library a664f8e0, docs/research/livefire-wall-sharpness.md): `map-images/himap/proxy_atlas.go` (new, `shaderProxyAtlas`, `retireProxysAtlas`, `retireMateriaux`), `proxy_atlas_test.go` (new, synthetic), `maillage_monde.go` (`retireProxysAtlas` called in `CollecteMaillageMonde` after the material resolution), `internal/mapmesh/mapmesh.go` (`BuildFormat` 95). The meshes whose material is drawn by shader `2aaf6012` (Live Fire's and the Academy tutorial's baked-atlas distance proxies, lying millimetres off the real geometry and covering it) are dropped from the Structure and Decor groups at export; their vertices stay unreferenced, as for an unknown material.
- Clump vertex normals and tangents (LOCAL-CHANGE, onyx; ported from infinite-library 276b8a40, docs/research/livefire-green-building.md section 4): `map-images/himap/decorateurs.go` (`repereQuaternion`, `repereDecorateur`, `MaillageDecorateur.Normales` / `Tangentes`, `maillageDecorateur` now returns the LOD it read), `decorateurs_pose.go` (`groupeDecorateur` carries the per-vertex frame, `shadersRepereDecorateur`, `filtreReperesDecorateurs`), `maillage_monde.go` (`GroupeMaillage.Tangentes`, `filtreReperesDecorateurs` called in `CollecteMaillageMonde`), `terrain_glb.go` (`ajouteTangentesGLB`), `decorateurs_test.go` (`TestRepereQuaternion`, `TestGroupeDecorateurRepere`, `TestFiltreReperesDecorateurs`), `internal/mapmesh/mapmesh.go` (`BuildFormat` 98). Each clump vertex's own NORMAL and TANGENT (vec4, w the bitangent sign, glTF axes) is read from the dcrt LOD's packed tangent-frame quaternion (slot 5, format 16) and written to the decorator GLB in place of the placeholder up normal; the frame is kept only on carpets whose every material uses a shader that reads it. The viewer port is `web/src/features/match-replay/scene3d/` (the grass/decorator material).
- Uncompressed texture arrays (LOCAL-CHANGE, onyx/nit-grenades2, 2026-12-01): `map-images/himap/bitmap_couches.go` (`LitCoucheBitmap`) reads an uncompressed array whose rows need no pitch padding at the same level-major layer offsets as a compressed one (112e6ca9, 512x512x4 b8g8r8a8_unorm, the Skewer's, Mangler's and Spiker's firing sprites; each of its four layers decodes to a whole centered sprite at k x LevelSize). It left ten weapons out of the shot table before.
- `map-images/library/generator_lit.go` and `generator_lit_test.go` (new, LOCAL-CHANGE, onyx): port the lit particle material reader (`GeneratorLitParticles`, `ReadLitParticleMaterial`, `Game.LitParticleMaterialOf`: shader f45bd0ca, the Dynamo's blast chunks efge dd02e9b2; infinite-library docs/research/lit-generators.md) and its synthetic test from infinite-library f1205bde, unchanged. `generator_particles.go` (`ShaderGeneratorKind`) classifies the template after the contrail, and `textureTransformAfter` finds its lower-case `basemap_texture_transform` and `normalmap_texture_transform` (f45bd0ca: frame count 680, transform 688).
- Lit trails (LOCAL-CHANGE, onyx/nit-grenades2): `map-images/library/generator_trail.go` reads 544876ba (the Spike's lit trail, infinite-library docs/research/lit-generators.md section 2) as a trail at distance U (`trailUV`), with its lit fields (`trailLitFields`: inputMetallic, inputRoughness, inputNonMetalIor, constantSunShadow) and `TrailMaterial.Lit`; `generator_trail_test.go` `TestReadLitTrailMaterial`.
  Since fix/streak-trails also 8e501074 (the Frag and Spike blast carriers' child effe 187ef3ed,
  efge d0470cae), lit, at length U: its vertex 040ae66e divides the +60 high half by the +8 total
  exactly as 3f3024a7's 6b407424 does, and it binds 544876ba's pixel programs.
- Sight regions (LOCAL-CHANGE, onyx, 2026-12-02): `map-images/himap/sight_regions.go` (new: `Arsenal.ForceRegions`, `Arsenal.ExtraitTag`, `avecRegionsForcees`, `empreinteForcees`), `armes.go` (`Arsenal.regionsForcees`, `objetVariante` draws through `modeleDuPlacementForce`), `placements_scenario.go` (`modeleDuPlacementForce`, split from `modeleDuPlacement`), `premiere_personne_rig.go` (`modeleDeLArme` draws through it; `IdentiteModele.forcees` and its accessor `Forcees`, which the first-person rig memo keys on, 2026-12-03). A weapon can draw, per region, a permutation other than its variant's, where its model has it; Installation 08 sets it from the weapon's sight (`internal/weaponicons/sight_regions.go`: the Bandit Evo's `scope` region in its `scope` permutation, the coated Holopoint).
- Weapon models (LOCAL-CHANGE, infinite-theater-3d, 2026-12-20): `map-images/himap/weapon_models.go` (new, with `weapon_models_gamefiles_test.go`) ports the Library's theme reader (`weapons_custom.go`, which calls them model kits): the customization globals' (`ocgd` root +0x60) weapon records, their themes and weapon models, the game menu's "Weapon Model" item (`LitEnregistrementsArmes`, `Arsenal.EnregistrementsArmes`, `WeaponModelDeLArme` keyed by (weapon or core, weapon model), `ErrSansWeaponModel`) `Arsenal.ArmeWeaponModel` and `Arsenal.ArmeWeaponModelDe` (another weapon's record drawn on this weapon's render model, every region checked by `Arsenal.RegionsAbsentes`, `ErrRegionsAbsentes`), the weapon drawn with the weapon model's permutation on each region it lists; `armes.go` (`objetVarianteForce`, split from `objetVariante` to take the forced regions as an argument).
- Kill effects (LOCAL-CHANGE, infinite-theater-3d, 2026-12-20): `map-images/himap/kill_effects.go` (new, with `kill_effects_gamefiles_test.go`) reads the customization globals' (`ocgd` root +0x88) kill effect records, 56 bytes each, the `effe` tagRef's GlobalID at +0x24 (`LitEffetsDeMort`, `Arsenal.EffetsDeMort`).
- Foliage translucency (LOCAL-CHANGE, onyx, fix/grass-color, 2026-12-02): `map-images/himap/couches_translucidite.go` (new, with `couches_translucidite_test.go`) reads the translucency constants (translucencyColor, thicknessRemap_white/_black, translucencyFadeDistance, translucencyMultiplierFar, heightBasedTranslucencyFade, instance_height) of the 14 clump shaders whose G-buffer program writes shading model 2 and the `translucencyColor | 120` byte (DXIL 03dfe9db and the Library shader sweep); `couches.go` (`Couches.Translucidite`, set in `couchesDuMateriau`) and `glb_couches.go` export it as `extras.couches.translucidite`.
- Clump control channels (LOCAL-CHANGE, onyx, fix/grass-color, 2026-12-02): `map-images/himap/couches_touffe.go` (new: `litTouffe`, `RugositeDistance`, `canauxControleTouffe`) reads the clump shaders' control map (0x255bb2ea) as their programs do (DXIL 03dfe9db, 0675b7e2): gradient index = the alpha from the top (infinite-library livefire-green-building.md section 2.2), roughness = the red through roughnessRemap or the wsb near/far remaps (`Couche.Matiere`, `Couches.RugositeDistance`), thickness = the blue, cavity (green) out of the albedo. `couches.go` (`Couche.ControleTouffe`, `Couches.RugositeDistance`), `couches_noms.go` (the clump entry drops `indiceRouge`; `surfaceParNoms` calls `litTouffe`), `glb_couches.go` (role `imageControleTouffe`, channel order `canauxTouffe` 5, the cut copy of a clump gradient in that order, `extras.couches.rugositeDistance`); tests `TestSurfaceDecorateur`, `TestSurfaceTouffeCouleur`, `TestEcritGLBControleTouffe`, `TestTextureCanauxBrut`.
- Default-family mask red (LOCAL-CHANGE, onyx, perf/instanced-meshes, 2026-12-05): `map-images/himap/glb_couches.go` writes a Default material's macro mask as `imageMacroHauteur` (the game's red in A) even without a height setting, since its layers 2, 3, 4 read the mask's R, G, B (726131b2, aabac17b); test `couches_masque_defaut_test.go`.
- Wetness height (LOCAL-CHANGE, onyx, perf/instanced-meshes, 2026-12-05): `map-images/himap/couches_mouillure.go` reads `wetness_rohg_map_texture` and `wetness_heightScale` (`Mouillure.Rohg`, `TransfoRohg`, `EchelleHauteur`) and exports them under `mouille.rohg` / `rohgEchelle` / `rohgDecalage` / `echelleHauteur`; `glb_couches.go` writes the map as `imageCoh`, `textures_monde.go` loads it.
- Forge Cubemap bag census (LOCAL-CHANGE, onyx; infinite-library forge-cubemap-blob.md): `files-reader/mapvar/cubemap_census_test.go` (new, guarded by `MAPVAR_CUBEMAP_CENSUS_DIR`, never in CI). Counts the per-object bag fields (#8.N) over stored variants and dumps one field or one type; used to look for `m_cubemapVolumeProperties`. `MAPVAR_CUBEMAP_CENSUS_DEPTH` sets the dump depth.
- Forge Reflection Volumes (LOCAL-CHANGE, onyx; infinite-library forge-cubemap-blob.md): `files-reader/mapvar/cubemap.go`, `cubemap_test.go` (new), `mapvar.go` (`Object.ReflectionVolume`, read in `readGameplayBag`). Type 43333489 carries bag #8.28[0] (CubemapVolumeProperties; Bond omits the panel defaults); its box is the generic shape bag (`shape.go`). Pinned against Jordan's Forge panel on Solitude's 8 volumes (`MAPVAR_SOLITUDE_MVAR`).
- Forge FX properties (LOCAL-CHANGE, onyx; infinite-library forge-schema.md "MapVariant.FXProperties"): `files-reader/mapvar/fx.go`, `fx_test.go` (new), `mapvar.go` (`Object.FX`, read in `readGameplayBag`): bag #8.25[0], the FX object's override count, its two color overrides (palette type and index) and effect size scale.
- Forge Reflection Volumes export (LOCAL-CHANGE, onyx): `map-images/himap/forge_reflections.go`, `forge_reflections_test.go` (new), `maillage_monde.go` (`ReflexionsForge`), `glb.go` (`levelupForgeReflections`, volumeExtra's shape plus `blendOnTop`): each Reflection Volume as a box ReflectionVolume (center, half extents from the shape bag, blend distance panel / 10 INFERRED, parallax and active on).
- Particle exposure override (LOCAL-CHANGE, onyx, fix/shield-arcs, 2026-12-04): `map-images/library/particle_look.go` (`spriteConstants`, `flowConstants`, `meshConstants` gain `useExposureOverride` at byte 24 and `exposureAmount` at 28, so every shader derived from them exports the two at the bytes it declares) and `map-images/himap/effet_arme.go` (the same in its 9b1c511e, 0461c4a7 and 96db07b6 layouts), with `library/particle_effects_test.go` `TestReadParticleLookExposureOverride`. Offsets from each shader's $Globals reflection (9b1c511e d1b154e1, 0461c4a7 2ecd5ea5, 96db07b6 8393c3e9, e2ec040c f3b6d27e); the pixel programs end with out = c + exposureAmount x (c x pvExposure - c) when the override is set (e2ec040c f3b6d27e). The viewer applies it (`particleDraw3d.ts` `particleExposureShare`); weapons library schema 90.
- Plasma palette flags (LOCAL-CHANGE, fix/shield-depleted-arcs, 2026-12-24): `map-images/library/particle_look.go` `plasmaConstants` gains `plasmaDepthFadeAsPaletteV` (byte 196) and `plasmaDistortRandomOffset` (byte 200) of shader 7094f70e, from its $Globals reflection (pixel 172bcccb), with `TestReadParticleLookExposureOverride`. The viewer reads an export without them as both set (`particleDraw3d.ts` `uPlasmaMode`), so the weapons schema is not raised.
- `map-images/himap/forge_lumieres.go`, `glb_lumieres.go`, `forge_lumieres_test.go` (LOCAL-CHANGE, onyx, fix/forge-light-decode): a Forge light publishes its .23 Shadow Start Distance as `forge.shadowStart` when above 0 (`ForgeLampe.ShadowStart`), its spot shadow camera's near plane (Library forge-light-bag.md aaf54e36).
- `files-reader/mapvar/mapvar.go`, `light_rays_test.go`, `map-images/himap/forge_light_rays.go`, `forge_light_rays_test.go`, `forge_lumieres.go` (LOCAL-CHANGE, onyx, fix/forge-light-decode): a ray cone whose bag leaves .29 out takes the registered intensity 10; a Forge light whose palette color resolves to black draws no cone (`ForgeLampe.ColorSet`; Library forge-light-bag.md aaf54e36).
- Instanced plants (LOCAL-CHANGE, onyx, perf/instanced-plants, 2026-12-04): `map-images/himap/instances.go` (`Instance.LODOverrides`, `insOffLODOverrides` 0xB8, `flottantsDuBloc`, ported from infinite-library instances.go via perf/lod-export), `plantes_instanciees.go` and `plantes_instanciees_test.go` (new): `RuntimeGeoAsset.CategorieAsset` (rtgo root +0x18C, infinite-library lod_census.go `AssetCategory`), `ChoisitPlantes` (foliage_decorators f5d153f3, at least 16 placements per mesh) and its instance table (`matriceGLTF`, O[k], sbsp identity). Slice 2: `maillage_monde.go` (`CollecteMaillageMonde` routes table placements through `routePlante` into `MaillageMonde.Plantes`, `lisMateriaux` reads their materials), `glb.go` (`ajouteGroupeSondes`, structure/decor probes picked with the plants still counted), `glb_plantes.go` (new: one `plante*`/`decorPlante*` node per plant group, EXT_mesh_gpu_instancing TRS, `extras.levelupPlant`), `glb_decorateurs.go` (no duplicate extensionsUsed entry) (onyx docs/PERFORMANCE.md 7.2).
- Plant LOD levels (LOCAL-CHANGE, onyx, perf/plants-lod-pick, 2026-12-04): `map-images/himap/plantes_niveaux.go` and `plantes_niveaux_test.go` (new: `niveauxParRangs`, `choixCuit`, `NiveauxPlante`, `MeshDuRang` from perf/lod-export lod_niveaux.go), `geometry.go` (`meshDuLOD` split out of `MeshDequant`), `glb.go` (`meshGroupeSondes` split out of `ajouteGroupeSondes`), `glb_plantes.go` (coarser levels as node-less meshes, `levelMeshes`/`levelGeometry`), `plantes_instanciees.go` (`GroupePlante.GeoNiveau`/`Niveaux`), `maillage_monde.go` (`niveauxPlante`).
- Every repeated mesh instanced (LOCAL-CHANGE, onyx, perf/instanced-meshes, 2026-12-05): `map-images/himap/plantes_instanciees.go` (`ChoisitPlantes` takes every mesh placed 16+ times whatever its category; `TablePlantes.Feuillage`/`GroupePlante.Feuillage` keep the plants apart; `groupesPlantes`), `glb_plantes.go` (`extras.levelupPlant.foliage`), `proxy_atlas.go` and `decal.go` (`retireProxysAtlas`, `retireSansDessin` reach the instanced groups and their levels), `textures_natives.go` (`airesPlantes`: the native texture choice counts each placement at its area factor) (onyx docs/PERFORMANCE.md 7.2).
- Forge foliage weight (LOCAL-CHANGE, onyx, fix/forge-foliage, 2026-12-05): `map-images/himap/poids_feuillage.go` and `poids_feuillage_test.go` (new) read the LOD stream at slot 4 (format 5, stride 4, w = byte 3 / 255; vertex program 54ba29e6 passes it to TEXCOORD5.w, the bush 26d9cfc7's transmission weight) for the Forge variant geometry (`maillage_variante_poses.go` `geometrieLocale`), carry it through `geometry.go` (`Mesh.PoidsFeuillage`) and `maillage_monde.go` (`GroupeMaillage.PoidsFeuillage`, `ajoute`), and `glb.go` writes it as the `_POIDS` vertex attribute only on geometries a transmitting Forge foliage material draws (`gardePoidsFeuillage`).

- `map-images/library/pmov.go` (new; LOCAL-CHANGE, onyx fix/particle-speed-input): the particle movement template reader (`ReadMovementTemplate`, `Game.MovementTemplate`, `MovementTemplate.Physics`), ported from infinite-library pmov.go (same AGPL-3.0 owner), trimmed to the movements and their parameters. `internal/weapons/lib_effects.go` exports each emitter's physics gravity and drag with it (Solitude's sparks, pmov 7b6b8e9a: gravity 1, drag 2).
- `map-images/library/pmov.go`, `particle_effects.go` (LOCAL-CHANGE, fix/particle-near-fade): the movements read is split out (`readMovements`) and also reads each emitter's own inline particle movement struct (emitter +0x3cc, its movements block at +0x400, `ParticleEmitter.Movements`); `PhysicsTerms` returns gravity, drag and rotational drag (parameter 2). The export prefers the inline values (Frag 61b3e97b system 5: drag 4, rotational drag 3) over the template's.
- `map-images/library/phmo_collision.go` (new; LOCAL-CHANGE, onyx feat/weapon-charms): the physics model reader a charm swing collides with (`ReadPhysicsModel`, `Game.PhysicsModel`, `Game.ModelPhysics`, `DecodeHavokConvex`: rigid bodies, sphere and convex hull shapes from their Havok 2022 shape blobs, self-collision pairs), ported from infinite-library cmd/libtool phmo_hull.go and phmo.go (same AGPL-3.0 owner, Library 0e8f00ad). `internal/weapons/charm_collision.go` exports each charm phmo's gun proxy hull and charm sphere with it.
- Default model variant (LOCAL-CHANGE, onyx, fix/default-variant, 2026-12-05): `map-images/himap/variantes_modele.go` (`resoutVariante`, `variantePosee`, `lecteurVariantes`, `LitVarianteModeleRang0`, `varianteDuMode`, `sansPermutationsManquantes`: the game's three steps, placement name, object +0x70, hlmt variants[0], Library decode/q-variant 39fbff42; a fallback variant's permutation the mode lacks keeps the region's first, INFERRED), `placements_scenario.go` (`modeleDuPlacementResolu`; scenario placements take `variantePosee`, the Arsenal keeps `varianteDuPlacement` through `varianteNommee`), `maillage_variante_representation.go` (Forge representations), `kits_forge.go` (`modeleObjetKit`: kit objects such as the S7 pad mach fca8a400), `default_variant_census_gamefiles_test.go` (new).
- Player index of a film still being written (LOCAL-CHANGE, onyx, growing film, 2026-12-06): `film-decoder/internal/grammar/pont_identite.go` reads the player index table on the caller's roster when the film has no death feed yet (a live imported film: no highlights chunk), and `replay/film_scan_pont.go` publishes it on `IndexLu`; `internal/build/options.go` gives a film without match stats the film table's seat xuids as that roster.
- Mid-match kills of a film still being written (LOCAL-CHANGE, onyx, growing-film kills, 2026-12-06): `film-decoder/replay/document_actions_joueur.go` gives `KillCause` a `source` field (absent = kill feed), and `replay/build_score.go` exports `AttachScoreTimeline` so `internal/build/livekills.go` can lay the score curve once it has named the statborg slots after `BuildFromFilm`.
- Score layer of an FFA and of caller-named slots (LOCAL-CHANGE, onyx, growing-film kills, 2026-12-06): `film-decoder/replay/score_timeline.go` `ScoreInput.NoTeams` (no team curve; the team slots 6 and 8 read as players through `loadPlayerSeries` in `score_timeline_players.go`) and `ScoreInput.Slots` (the caller's slot -> player map replaces the totals bridge on a single-round film).

- Per-weapon explosive hits (LOCAL-CHANGE, research only, 2026-12-09): `film-decoder/internal/grammar/explo_touches_armes_research_test.go` (new, build tag `research`: M7, per weapon Disruptor and Cindershot, shots, non-biped damage in the flight window, unique shooter, damagetag source-tag cross-check, credited shots) and `explo_touches_research_test.go` (calls M7; `EXPLO_CHUNKS` raises the chunk bound for a whole film), and `explo_touches_completude_research_test.go` (new, `TestExploCompletude`: M8 direct pairing per weapon with a +3 s witness, M9 per film shooter index shots and direct hits for comparison with the match API).
- `map-images/himap/spartan.go` (modified, infinite-theater-3d, 2026-12-06): `Arsenal.ModeleAPeauObjet` reads a skinned render model without the default-armor lookup (each region's first permutation), for weapon charms (mode 1d08c5bb has no ocgd); `ModeleAPeau` is unchanged.
- Dropped flag fall and loose objective height (LOCAL-CHANGE, flag-fall, 2026-12-10): `film-decoder/replay/flag_objects.go` keeps each free-life sample's Z and `repositionFlagDrops` keeps the matched free life on the carry; `flag_carries_lives.go` `flagFallPath` publishes it as `FlagSpan.Path` on a `dropped` span; `build_objective_objects.go` / `document_objective_objects.go` publish `ObjectiveObjectPoint.Z`; SchemaVersion 151 -> 152.
- Oddball pickup dated by the ball weapon's take (LOCAL-CHANGE, card-count, 2026-12-11): `film-decoder/replay/skull_carries.go` `SkullCarryScan.Takes` (`skullTakesOf`: the held-weapon channel's takes of family 0x0017592c per carrier) and `skullTakeBefore` start a carry at the take when the film records one within one closing gap before the first tick and after the carrier's previous train, the half-tick estimate otherwise; test `skull_carries_take_test.go` (new); chronicle v153; SchemaVersion 152 -> 153.
- Oddball carry end dated by the ball weapon's drop (LOCAL-CHANGE, carry-end, 2026-12-11): `film-decoder/replay/skull_carries.go` `SkullCarryScan.Drops` (`skullDropsOf`: the held-weapon channel's drops of family 0x0017592c per carrier, a transition FROM the family) and `skullDropAfter` end a carry at the carrier's earliest drop at or after the train's start and last tick minus a closing gap and before his next carry, the half-tick estimate otherwise; tests in `skull_carries_take_test.go`; chronicle v154; SchemaVersion 153 -> 154.
- A deathless player's gap is not a life end (LOCAL-CHANGE, fix/false-death, 2026-12-16): `film-decoder/replay/lives_decoupe.go` `causeDeLaCoupure` keeps a NAMED life whole across a replication gap with no written death, no body creation and no round boundary in it when the film writes the slot's body creation before the gap (the no-death fallback cut it before; e67b8f52, a solo custom game, cut at doc 70.6 s); every gap decision of a named life is logged (`identity_registry_pont.go` `logCoupures`, `replay: life gap decision`). Tests `lives_decoupe_meme_corps_test.go` (new); `identity_registry_creation_test.go`'s two propagation tests get a written death in the gap (`filmDeuxCorpsMortDansLeTrou`). SchemaVersion 156 -> 157.
- `map-images/library/particle_effects.go` and `map-images/himap/effet_arme.go` (LOCAL-CHANGE, fix/particle-edge-fade): both emitter readers read the "angle fade range" (+0xdc) and "angle fade cutoff" (+0xe0), degrees (`ParticleEmitter.AngleFadeRange`/`AngleFadeCutoff`, `EmetteurParticules.AngleFade`), the constants of sprite vertex program 8b9fc04d's edge-on fade (infinite-library camera-distance-curve.md, 2026-12-16).
- Heavy meshes under 16 placements get the detail levels (LOCAL-CHANGE, perf/heavy-lod, 2026-12-17): `map-images/himap/plantes_instanciees.go` `ChoisitPlantes` also routes a (rtgo, mesh) placed fewer than `SeuilPlantesInstanciees` times to the instanced route when `estLourde` (finest level `SeuilTrianglesLourd` = 4000+ triangles and a coarser level); `plantes_niveaux.go` `rangsPlante`, `ResumeNiveauxPlante`, `resumeNiveaux` read the levels without decoding geometry; `maillage_monde.go` passes the summary (one open rtgo at a time). BuildFormat 157.
- The overshield episode carries its value (LOCAL-CHANGE, fix/overshield-value, 2026-12-18): `film-decoder/replay/equipment_episodes.go` `EquipmentEpisode.Q` and `episodeAccum.qPairs` (new), `sampleQuantum` (new) records the raw shield quantum i5 per overshield episode as [frame, q] pairs, one at T0 and one at every later frame where the quantum differs; sub-threshold reads close the episode and get no pair. When the episode opened before the life's first published frame the last pre-window pair is re-dated to T0 (`close`). `document_schema.go` SchemaVersion 157 -> 158; chronicle v158. Tests `equipment_episodes_test.go` (`TestOvershieldEpisodeCarriesTheQuantumOverTime`, `TestOvershieldEpisodeOpenAtDeathKeepsItsOwnPairs`, `TestOvershieldEpisodeClampedToLifeWindowRedatesT0`, `TestCamoEpisodeCarriesNoQuantum`).
- The film's own round clock, as change points (LOCAL-CHANGE, round-clock, 2026-12-18): `film-decoder/replay/document_round_clock.go` (new) `RoundClock`/`RoundClockPoint`/`RoundClockSample` and `BuildRoundClock`/`buildRoundClockSeries` republish the game engine entity's `game-engine-round-timer-component` (i5) and `game-engine-sudden-death-time-left-component` (i6), already decoded and dropped by `internal/grammar/vitality.go` `decodeGameEngineRoundTimer` and `internal/grammar/components_game_engine.go` `consumeGameEngineSuddenDeath`, as the smallest series of change points (frame, remaining seconds, limit seconds, raw R(5) rate code). No bits are newly read. `document.go` adds `ReplayDocument.RoundClock`; `document_schema.go` SchemaVersion 158 -> 159; chronicle v159. No caller in this repo's build pipeline is wired to `BuildRoundClock` yet (docs/TODO.md); every artifact still publishes `roundClock` absent. Tests `document_round_clock_test.go` (`TestBuildRoundClockRunsStopsRestarts`, `TestBuildRoundClockEmptyPublishesNothing`, `TestBuildRoundClockOvertimeSameShape`).
- The round clock's production scanner, and its wiring (LOCAL-CHANGE, round-clock, 2026-12-18): `film-decoder/internal/grammar/signaux/roundclock.go` (new) `ScanRoundClock`/`rtMatch` is the first production reader of the game engine entity's own delta record (not the full archetype walk): it anchors the same header grammar as the statborg entity record (`statIDBits`, `statGenValue`, generation CONFIRMED 1 in every stored film), decodes i5 (round timer) and i6 (overtime), and skips every other known index (i0-i4, i7, i8) to keep the cursor aligned; a census over plausible-timer votes finds the entity's own record-header slot. Ported from the Library's `cmd/libtool/filmclock.go` (`fcMatch`/`fcDequant`/`fcPlausible`, CONFIRMED record shape, `docs/research/lan-film-format.md` "The round clock in the film"). `replay/build_round_clock.go` (new) `AttachRoundClock` converts the scanner's film-ms records onto the document's frame grid (`scoreClock.frameOf`, the same conversion `AttachScoreTimeline` uses) into `RoundClockSample`s and calls `BuildRoundClock`; wired into `BuildFromFilmAvecFaits` (`build_from_film.go`) right after the document is assembled. `internal/grammar/rev.go` `Rev` grammar-2026-12-18 -> `.2` (new production coverage of the archetype's i5/i6, previously read only by `vitality.go`/the Library's own tool, never by a production walk); `facts.Rev`/`objectives.Rev` left unmoved (neither package's production imports reach the new file); `SchemaVersion` unchanged (already 159). Tests `internal/grammar/signaux/roundclock_test.go` (`TestRtMatchRunningThenStopped`, `TestRtMatchOvertime`, `TestRtMatchNoRecord`, `TestRtPlausibleRejectsOutOfRange`). NOT YET CHECKED against a real film (docs/TODO.md): the scanner has only been run on synthetic payloads.
- `map-images/library/particle_effects.go` (LOCAL-CHANGE, feat/emitter-child-effects, 2026-12-18): `readSystem` reads each emitter's effect list (+0xe4, 0x24 records, the effe reference at +0x04; `emitterOffEffects`, `effeEffectRecordSize`, `effeEffectOffRef`) into `ParticleEmitter.Effects`, ported from infinite-library `readEmitter`; a record of another group is none. Test `particle_effects_test.go` `TestReadParticleEffect` (synthEffect gains the list).
- The surface-color glow (LOCAL-CHANGE, feat/weapon-model-glow, 2026-12-20): `map-images/himap/emissif.go` adds a `formesEmissives` entry for shader c1505561 (the Inferno Bandit's lava, material 42b09267), read by name: `si_color_tint` x `surface_color_tint` (the new `formeEmissive.teinte`) x `si_intensity` x min(1, `si_amount`), masked by the surface color map (slot 20, sampler entry 0xca775400) that an opaque emitter's `imageCouleur` writes as RGB x alpha (pixel program 098691ef, lines 2773-2793); `emissif_test.go` `TestEmissifParNomsSurfaceGlow` checks it on 42b09267's constants.
- Objective stats a film records and the decode lost (LOCAL-CHANGE, fix/film-stat-records, 2026-12-22): `film-decoder/internal/facts/objectives/departures.go` (new) drops the record that clears a leaving player's counters (`withoutDepartures`, called by `rawSeriesByKey` and `rawSeriesByRound` in `named_series.go`) and reads each occupant of a recycled seat on his own (`seatRuns`, called by `NamedEventsFrom` in `named.go`); `slotidentity_seats.go` (new) names a first-round stat slot by its rank in the film's player table (`CompletedBySeats`, `OriginSeatOrder`), wired by `replay/pont_par_manche.go` (`WithSeats`, last steps of `Identite`) and `replay/identity_registry_section.go`; `rounds_opened.go` (new) admits a round the film opens for every player at one instant (`openedRounds`, called by `ResolveRounds`), which a short overtime needs. Tests: `departures_test.go`, `rounds_opened_test.go`. `objectives.Rev` objectives-2026-12-05.2 -> objectives-2026-12-22, golden regenerated; `SchemaVersion` unchanged.
- The player each stat slot holds, from the film (LOCAL-CHANGE, fix/overtime-slot-names, 2026-12-24): `film-decoder/internal/grammar/signaux/statborg_entree.go` (new) reads component i57 (`statborg-entry-index-and-type-component`: film index and team) by walking i0..i56 at their real widths, called by `scanFrameAvecReplis` in `statborg.go`, and keeps it as `Comps[57]` of the slot's record (an i57-only record is kept as an entry-only record); `internal/facts/objectives/slotidentity_entries.go` (new) names each round's slots from it with the round's deaths as the check, nothing at all in a film where any entry fails to map to the player table, and overwriting an earlier name only with a full assignment of the round (`CompletedByFilmEntries`, `OriginFilmEntry`, `FilmEntryMismatches`), wired as the last step of `replay/pont_par_manche.go` `Identite`; `slotidentity_rounds.go` and `slotidentity_elimination.go` carry the mismatch count. Tests: `statborg_entree_test.go`, `slotidentity_entries_test.go`. `grammar.Rev` -> grammar-2026-12-24 and `objectives.Rev` -> objectives-2026-12-24 with their goldens; `killsource_rev.golden` regenerated at constant revision; `SchemaVersion` unchanged.
- Contested projectile launches (LOCAL-CHANGE, projectile-links, 2026-12-24). `film-decoder/replay/projectiles_tirs.go` keeps its time and distance gates and grenade exclusion. When several weapons qualify, `projectile_launch.go` checks initial flight samples against the barrel speeds supplied by the title through `catalog.go` and checks direction before linking. Unknown or competing plausible launches stay unresolved. `document_schema.go` moves from 161 to 166 to rebuild derived documents. The game files are unnecessary at decode time.
- False flag events (LOCAL-CHANGE, fix/ghost-flag-steal, 2026-12-24): `film-decoder/internal/facts/objectives/flag_team_counter.go` (new) reads a player's flag counter (components 20 to 24) only where a team's counter of the same statistic is written in the same round at the same instant (`withTeamFlagCounters`, called by `NamedEventsFrom` in `named.go` for Capture the Flag). Tests: `flag_team_counter_test.go`. `objectives.Rev` -> objectives-2026-12-24.2 with its golden; `SchemaVersion` unchanged.
- Two facts of the control entry, as spans, `altMode` and `trigger` (LOCAL-CHANGE, control-spans, 2026-12-22): `film-decoder/types/grammar_boutons.go` (`ControlFlag3`, `ControlInputChange.Trigger`), `internal/grammar/boutons_de_controle.go` (the collector keeps flag bit 3 and the first hand's main trigger bit, both already read and dropped), `replay/filmfacts_boutons.go` (bit 6 of the button byte), `replay/control_spans.go` (new, `controlSpans[]` and `coverage.controlSpans`), wired in `replay/build.go`, `document.go`, `coverage.go`, `layers.go`. Tests: `control_spans_test.go` (new), `boutons_de_controle_test.go`. `grammar.Rev` -> grammar-2026-12-22, `SchemaDesFaits` 30 -> 31, `SchemaVersion` 159 -> 160, goldens regenerated.
- The barrel a shot left (LOCAL-CHANGE, second-barrel, 2026-12-22): `film-decoder/internal/grammar/fire_events.go` keeps the bit of the fire record (type 36) after the weapon's low word, already read and dropped, as `FireEvent.SecondBarrel`; `replay/filmfacts_encode.go`, `filmfacts_decode.go`, `filmfacts_fichier.go`, `filmfacts.go` (bit 1 of the shot's aim byte, so an older file reads as no second barrel), `replay/document_tracks.go` (`Shot.SecondBarrel`), `shots.go`, `vehicle_shots.go`. Tests: `fire_events_test.go`, `fire_aim_modal_test.go`, `shots_test.go`. `grammar.Rev`, `SchemaDesFaits` and `SchemaVersion` stay at the values the entry above set (unreleased); goldens regenerated.
- Two weapons named at pickup (LOCAL-CHANGE, ranked-heatwave, 2026-12-22): `film-decoder/replay/document_schema.go` `SchemaVersion` 160 -> 161 and its chronicle entry; `pickups[].family` comes from the caller's label table, which gained weap 5ac6cfb2 and cc7fe33f. No decoder code changes.
- The bot fixtures' revision stamp (LOCAL-CHANGE, bots-fixtures, 2026-12-22): the eight `film-decoder/replay/testdata/bots_*.json` go from killsource-2026-12-01 to killsource-2026-12-18 in `killsourceRev` only, restamped without regeneration: their writer is upstream's `internal/replaybuild`, not in this repo, and their eight films are not here either. Evidence: the readers of BOT_METADATA (`botmeta.go`, `botmeta_equipe.go`, `bot_metadata.go`, `player_table_record.go`) did not change between the two revisions, and four other films with bots (24 bots, all build HI_1_13_0; some fixtures are older builds) decode to identical bot lists at both. A true regeneration needs the eight films and the upstream writer.
- Sprint and clamber spans timed to the ms (LOCAL-CHANGE, sprint-ms, 2026-12-28): `film-decoder/replay/document_stances.go` `stancesDesCles` keeps the packet time of the movement state read that opened and closed each sprint (i57) or clamber (i54) span (`stancePacketBounds`, `stanceDatedAtPacket`, `stanceMsAtPacket`, new) and publishes it as `Stance.Ms0` / `Ms1` in ms from the grid's origin; a bound no read dates (life end, or clamped to the published life) stays nil; crouch and slide read here are unchanged (theirs come from the control view). `document_schema.go` SchemaVersion 174 -> 175; chronicle v175; shape golden header. Tests `document_stances_ms_test.go` (new).
- The player's grenade swaps (LOCAL-CHANGE, 2026-12-29): `film-decoder/replay/grenade_swaps.go` (new) publishes the selections the film sends without counters (i47 without i22) as `grenadeSwaps` (`t`, `ms`, `slot`, `gs`); `grenade_reads.go` read past them. `build_inventaire.go`, `document.go`, `layers.go` (which also names `zoomReads` now); SchemaVersion 175 -> 176; chronicle v176; shape golden. Test `grenade_swaps_test.go` (new).

- three r170 (`web/node_modules/three/build/three.module.js`, not vendored; patched at build time by `web/threeInternals.ts`, for the page's and the draw thread's bundles) (LOCAL-CHANGE, perf/flat-draw, 2026-12-24): one accessor object, `renderer.__it3dInternals` (the current render state, textures, materials, clipping, environment maps, and `forget()` of the current material and camera, and `unwind()` of the renders begun and not finished, dropped at the start of a picture), added after the WebGLRenderer constructor's first `initGLContext()`, for our own draw path (`flatDraw3d.ts`, docs/RETAINED-RENDERER.md); and (2026-12-25) fields that three or our code adds to an object later (listeners, hooks, our own marks) are declared in the constructors of `Object3D`, `SkinnedMesh`, `Material`, `BufferGeometry` and `Texture`, so all objects of a class have one layout (docs/FRAME-RATE.md section 17); and (2026-12-26) every object keeps the list of its shown children, which `projectObject`, the shadow map's `renderObject` and `traverseVisible` walk in place of all children: `visible` is a getter and a setter over the field `it3dVisible` that drops the parent's list on a change, `add`, `attach` and `remove` drop it too, and `Object3D.it3dLists` hands the lists to our own walks (`shownChildren3d.ts`); and (2026-12-26) every object also keeps the flat list of the meshes, lines, points, sprites and lights under it (`it3dDraws`), which `projectObject` and the shadow map's `renderObject` go over in place of a walk; a buffer attribute names the renderer that holds it and at which version, and a geometry whose attributes stand is not asked again (`WebGLAttributes`, `WebGLGeometries.update`, `WebGLObjects.update`); `needsUpdate`, `setAttribute` and `deleteAttribute` take those marks off; a render list entry has three fields for our opaque sort's notes, taken before the sort (`noteKeys`); and through the setter `__it3dInternals.items` our own code builds and draws the outermost render's list (`drawItems3d.ts`, `flatDraw3d.ts`). The build fails if an anchor moves; the dev server loads three unpatched: the path then stays off and every child is walked.
- The sbsp reader's own field table (LOCAL-CHANGE, fix/own-sbsp, 2026-12-24): `map-images/himap/sbsp.xml` (the embedded, unlicensed copy of Infinite Runtime Tag Viewer's `Plugins/sbsp.xml`) is removed, with its `go:embed`, the XML walker (`xnode`, `sizeTab`, `loadPlugin`, `walkPlugin`, `findPluginNode`) and `PluginInstanceStride`. `sbsp_layout.go` (new) holds what the reader needs, read from the game's own container tables: the root struct size 9496, the offsets of its 40 tag-block fields, our names and record sizes for `instanced geometry instances` (320) and `instanced physics instances` (192), and the world bounds offset 0x100. `sbsp.go` (`worldBoundsFieldOffset`, `boundsFromTagInfo`) and `instances.go` (`sbspBlockByName` replaces `blockByPluginName`; `RootBlockInfo.Name` replaces `PluginName`) use it, with the same rank match and gap check. Ported from the Library's copy of the package. Tests: `sbsp_layout_test.go` (new), `sbsp_digest_gamefiles_test.go` (new: one digest per installed sbsp of bounds, geometry and physics instances, resolved blocks and the root inventory; 61 tags identical before and after, and each tag's container tables agree with the table), and the XML parts of `filtres_reclaimer_offsets_gamefiles_test.go`, `instances_gamefiles_test.go`, `physique_sonde_gamefiles_test.go` and `sbsp_reclaimer_gamefiles_test.go` removed or moved to the table. No `BuildFormat` change: the reader's output is identical on every installed tag.


- The mode tree's IK sets (LOCAL-CHANGE, feat/left-hand-ik, 2026-12-24): `map-images/himap/animations_ik.go` (new) reads a graph's IK points (root +0x174, 40 bytes), IK sets (root +0x188, 28 bytes, points +8 of 4 bytes) and the `ik set` (i16 +6) of every mode tree record (`GrapheAnimation.NoeudsIK`, `PointsIK`, `JeuxIK`), layout from the Library's coverage-jmad-ik-sets.md; `animations_modes.go` (`litNiveau` calls `noteIK`) and `animations.go` (the fields, `litIK` in `LitGrapheAnimation`). `internal/weapons/hand_ik.go` resolves the left hand's IK per weapon with it.
- A projectile's flight loops (LOCAL-CHANGE, projectile-loops, 2026-12-25): `map-images/library/object_sound_loops.go` (new, with `object_sound_loops_test.go`): `ReadObjectSoundLoops` reads every looping sound (`lsnd`) record of the shared object base's attachments block (root +0x248, 208-byte records: sound +0x04, marker +0xc0, primary scale +0xc8), the layout `ReadWeaponChargeSound` reads. `map-images/himap/grenades.go`: `GrenadeProjectiles` is `Arsenal.ProjectilesDeGrenade` read from a geometry module index alone (the sound extraction has no Arsenal); the Arsenal method calls it.
- The painted surfaces' images stored once for a library build (LOCAL-CHANGE, perf/first-start, 2026-12-26): `map-images/himap/surface_images.go` (new, with `surface_images_test.go`): `Arsenal.SurfaceImages(store, encode)` makes every model read from the arsenal name the raw images of its painted hard surfaces (ASG, two masks, normal map) by URI. Each bitmap is read once for the build and stored as the game's own blocks where it is BC7, BC1 (as BC7) or signed BC5 (its green turned inside the blocks, `retourneVertBC5S`) and a square or two powers of two (`blocs_bc.go` `litBlocsBC`, `oblong`; `bitmap.go` `demiImage` halves an image one pixel wide or high), else decoded and encoded once; `MaillageMonde.HardSurfaceMaterials` lists a model's hard surfaces before it is written. `armes.go`, `pieces_armure.go`, `accessoires_armure.go`, `premiere_personne_rig.go` and `vehicule_monte.go` hand the store to the model, `textures_monde.go` (`resoutTextures`) then reads none of those bitmaps as pixels, `glb.go` (`appliqueImages`) writes the names and reads a baked surface's bitmaps on demand, and `glb_masques.go` (`gltfImage`) writes an image's `uri`. Without a store nothing changes.
- A bitmap's layers read in one go (LOCAL-CHANGE, perf/first-start, 2026-12-26): `map-images/himap/bitmap_couches.go`: `Arsenal.LitFeuille(id, side, layer)` hands over every layer of a bitmap in order with how a shader reads it (`EspaceBitmap`'s answer), the tag unpacked and parsed once; `BitmapParticule` per layer and `EspaceBitmap` unpacked it again each time. It reads through the same code: `litPremier` (split out of `bitmap.go`'s `LitBitmap`) and `litCouche` (out of `LitCoucheBitmap`), whose own behavior is unchanged. `internal/weapons/effect_files.go` writes the effect sheets with it.
- A map's pieces placed on every core (LOCAL-CHANGE, perf/map-build, 2026-12-26): `map-images/himap/parallele.go` (new, `enParallele`) and `placement_monde.go` (new, with `placement_monde_test.go`): `CollecteMaillageMonde` opens each geometry tag once, decodes each mesh once and works out its placements side by side, then gives the pieces to the groups in the structure's own order. `ParcourtInstances` went one placement after another, decoding the mesh again for each; it stays for the top-down render. `plantes_instanciees.go`: `ajoutePlante` and `routePlante` become `clePlante`, `placePlante`, `geometriePlante` and `TablePlantes.prend`. `maillage_monde.go` (`lisMateriaux`, `materiauxTries`) reads the materials in a fixed order, and `textures_monde.go` (`resoutTextures`) asks for every bitmap first and reads them side by side at the end (`lectures_textures.go`, new, with its test): a bitmap that materials share at different sizes, or with and without the game's blocks, kept whichever a Go map gave first, so two builds of one map differed in a few pictures; now the blocks go first, then the larger size. `cuisson.go`: `OptionsCuisson.StructureJouee` tells the played structure as soon as it is chosen.
- A piece that panics stops the build, not the process (LOCAL-CHANGE, fix/damaged-game-files, 2026-12-28): `map-images/himap/parallele.go` `enParallele` hands a worker's panic to its caller, where the build recovers it, and `glb_couches.go` `ecritImagesDifferees` encodes through it instead of a pool of its own. Test `parallele_test.go`.
- The map writer's geometry (LOCAL-CHANGE, perf/map-build, 2026-12-26): `map-images/himap/glb_tampon.go` `remplit`, `ajouteF32`, `ajouteU32` and `ajouteAxes` write vertex data and indices without `binary.Write`, on every core (`glb.go`, `terrain_glb.go`, `poids_feuillage.go`); `probe_assign.go` (`probeFor`, `facesSum`, `drawnSum`, `probesOfGroup`; tests in `probe_assign_test.go`) and `glb_plantes.go` pick each material's reflection probe from running sums, side by side; `reflection_probes.go` decodes the probes side by side, in the scenario's order.
- A map's pictures and archives (LOCAL-CHANGE, perf/map-build, 2026-12-26): `map-images/himap/glb_couches.go` (`encodeurPNG`, `ajoutePNG`) encodes every picture of the map writer beside the others: the reflections, gobos, light cones, sky, cloud mask, style masks and cut colors were encoded one after another on the writer's own core (`glb_reflection.go`, `glb_lumieres.go`, `glb_cones.go`, `glb_ciel_objet.go`, `ciel.go`, `glb_masques.go`). `MaillageMonde.ImagesRecodees`, set by a build whose texture pass decodes and encodes the pictures again, leaves those PNGs uncompressed; the pictures that stay PNG are compressed as before. `moduleindex.go`: `NewModuleIndex` opens its modules side by side and still fills the index in their order.
- The scope a hit takes (LOCAL-CHANGE, fix/descope-on-hit, 2026-12-27): a hit throws the holder of most scoped guns out of the scope and the film writes no `unit_zoom` exit for it, so a scoped span ran on to the next scope-in. `film-decoder/replay/zoom_descope.go` (new, with `zoom_descope_test.go`) implies the exit at the hit: the hits of `FilmInputs.Actions` but the Disruptor's shock over time (jpt! +0x4c bit 15), on a player whose weapon in hand has weap +0x8a8 bit 5 (`hitTakesScope`, 26 weapons, held to the game by `internal/weaponicons` `TestHitTakesScopeMatchesTheGame`); `zoom_state.go` `periodesDuSlot` closes the span there unless an exit read later says the scope was still up, and drops the echo of a scope still held. `internal/grammar`: `vue_a_charges.go` keeps the level of a `unit_zoom`, `vue_a_lecture.go`, `distribuer_tetes.go` and `lecture/paquet_zoom_liste.go` (new) carry those after the head of a list, and `zoom_events.go` publishes them (test `zoom_liste_test.go`). `grammar.Rev` -> grammar-2026-12-27 with its golden, so stored documents are decoded again; `killsource_rev.golden` and `objectives_rev.golden` regenerated at constant revision; `SchemaVersion` unchanged.
- What a hit took off (LOCAL-CHANGE, fix/descope-needs-damage, 2026-12-27): `damage_aftermath` carries two amounts, R(5) over 0 to 16 (`FUN_1424cd17c`, to +0x4c) and R(5) over 0 to 3 (`FUN_1424cd150`, to +0x48), then R(1) that makes both negative; the game takes the scope only when one is above 0 (0x140a1b5d3). `film-decoder/internal/grammar/vue_a_charges.go` keeps them instead of skipping them (`lecture/actions.go` `Montants`, the message grows from 16 to 20 bytes, `tailles_test.go`), `actions_du_film.go` and `types/grammar_actions.go` publish them (`FilmActionMessage.Amounts`, `NegativeAmounts`, `HasAmounts`, `TookNothingOff`, and `BeforeZoom`: a scope message of the same life follows in the packet, `zoomFollows`), `replay/filmfacts_actions.go` stores them (facts schema 33), `replay/zoom_descope.go` tests them, and `replay/zoom_state.go` ends a scope a hit of its own tick takes at once. The document gives them as `damages[].amt` (signed codes, absent when not read) and gives the raw scope messages as `zoomReads` (`replay/zoom_reads.go`, new). `SchemaVersion` -> 172, `grammar.Rev` -> grammar-2026-12-27.2 with its golden; `killsource_rev.golden` and `objectives_rev.golden` regenerated at constant revision. Tests: `vue_a_montants_test.go`, `filmfacts_montants_test.go`, `document_amounts_test.go` (new), `zoom_descope_test.go`.
- Where a scope ends (LOCAL-CHANGE, fix/descope-needs-damage, 2026-12-27, schema 173): a point held while the player stands still reads the scope at its own instant instead of keeping the level of the point before it (`replay/tracks_vitales_seules.go`), and a scope-in the film writes twice on one tick counts once (`replay/zoom_state.go`). Both let a scope stay up past the exit the film writes. A life runs to the slot's next birth record for these rules, not to its last position (`replay/zoom_lives.go`, schema 174): a player who stands still sends no position. A change of gun ends the scope at once, as a hit does (`replay/zoom_descope.go`, `handReads.changes`): the game clears the zoom when it puts the gun in hand away (0x1407e5548) and the film writes no exit.
- `files-reader/himodule/module.go` (`checkTables`, `Extract`), `resources.go` (`Ressources`), `truncated_test.go` (new) (LOCAL-CHANGE, audit 2026-12-10): a header whose entry, block or resource counts exceed the file, a block range outside the table, or a resource range larger than the declared resources returns an error instead of panicking on a truncated or hostile `.module`.
