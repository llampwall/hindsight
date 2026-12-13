# To do

Two lists. **Migration** is the work that still stands between this app and a full port of
the reference replay page. **After migration** is the owner's queue, in order, for work that
only makes sense once the migration is done. Parity gaps that are already tracked per mode
are in [PARITY.md](PARITY.md).

## Migration (still open)

- Film export: not checked since the UI redesign (the transport bar itself is done).
- Installer: click the uninstall form through once on a real install (its silent paths are walked).

## Oddball skull port (Jordan, 2026-12-08)

Spec: Library `oddball-effect-chain.md` section 14 items G and I. NOT SEEN.

- Lead's look, 2026-12-11 (build of 563a6369; Recharge 512155b9 carrier in first person 456.3 to 462.4 s, Live Fire 7d798138 46.5 to 47.9 s). SEEN, so the NOT SEEN marks below on these are settled: the timeline card counts K / D / A with the playhead; ballPickup sits on the take (456489 ms); the carrier's ball waypoint is gone in first person (`__it3dObjectiveNavpoints` drawn 0); the orbit while paused mid-carry shows no first-person arms; the held skull draws whole over the ledge at 46.9 s on Live Fire (depth squish). Jordan: an empty hand for a moment at the pickup is expected (the weapon is put away), not a defect.
- PARKED 2026-12-11 (Jordan: the forehead star is "FAR too bright" and hides everything else; start here). Measured on the app with `__it3dEffectDebug` (Recharge 512155b9, carrier in first person, 461.3 to 463.3 s): the view exposure read back through the flame rows (`uExposure` 0.4189 at share 0.25, so view = 0.75 / (0.4189 - 0.25)) is 4.44 on every frame of the carry, on and off the screen pulse. The starburst c18204c9 (share 1) is multiplied by all of it: 4 alive, peak rgbWritten blue 172, half side up to 0.277 at 0.21 from the eye; emission, size, gates and blend match the tag (audits bc2952f5, 9f58ff08). Not settled: whether 4.44 is the right first-person exposure for that spot (auto exposure on a dark interior, or the Oddball pulse's x4 flash held on), which would also explain the pale bone (albedo 0.36 by the data). Read `renderer.toneMappingExposure` before, during and after a carry, in and out of first person. No motion reference exists: the only real frame is one still; five seconds of the held skull recorded in the game would settle the star's rhythm.
- STILL WRONG against Library `oddball-ref/ref-fp-held-batteries-2026-12-08.jpg` after the first-person flame pools took the squish: the game's flames stand about one skull tall above and behind the skull, blue with orange; ours are wisps a fraction of that. The audit found U, alpha, palette V and the quad rect matching the data, so the cause is not in those four; next is a measured read on the app of the drawn flame systems (particle count, half sides, fade, rig scale) against 15.5's worked sizes. Also in that frame: blue glow in the eye sockets (ours none), and our starburst covers the forehead ring on most frames where the reference shows the bare ring.

- The skull chain is on main since 695deb53 (carried from the private branch, 2026-12-09). SEEN on 0.2.2-dev.5 (Live Fire 7d798138, 44 to 52 s, first person): bone skull in hand, blue-violet shell glow, starburst with ring, blue cast on the wall, and the screen pulse's full-frame blue dip at 0:48. Third person carry and the dropped skull NOT SEEN, because of the next item.
- Against Jordan's real first-person held frame (Recharge capture, 2026-12-08; a side by side, not a matched moment): (1) the game shows tall blue and orange flames above and behind the skull's upper half, ours thin purple wisps; (2) ours flares a bright starburst at the ring 2.6 s and 4 s after pickup, the game frame has none; (3) the game's eye sockets glow blue, ours are mostly dark; (4) ours tints the whole frame blue at the pulse; his capture has none, but it is one frame of a 0.35 s dip each second at Full Screen Effects 0, so check over a few seconds of his footage before calling it wrong.
- Ball navpoint hidden for the carrier in first person (`objectiveNavpoints3d.ts` update, `ballHiddenForViewer`), NOT SEEN; round 2 compares the viewer and the carrier by player, not by the first track's biped slot (slots are per life).- Ball navpoint height, OPEN: the data puts it on the ball (Library `objective-navpoint.md` section 6, CONFIRMED: anchor = the ball's `chud_nav_point` at node 0's origin of ccc69bd0, + -0.25 x 0.328084 + script 0.1 = 0.018 u; the icon group of `mp_deliver_object` has no offset, only the distance group at (0, +80)), which is what we draw, yet the game's marker floats above the ball (`ref-dropped-vod0116-close-9715s.jpg`). Not found in the tags: a screen-space icon raise (the pad navpoint's `ICON_OFFSET_UI = 44` is the same open question, `pad-navpoint.md`) or the Oddball mode script's own `objectNavpointZOffset` (not indexed). "Mode objectives" off does not remove it either.
- Event finder orbit showing first-person arms (`ball/0/drop`, 7d798138, 50.6 s), fix NOT SEEN: `placeAround` and `applyMode('orbit')` (`replayScene3d.ts`) now force a film tick when the mode leaves 1st/3rd person; INFERRED cause: the arms are hidden only by a tick's `placeAvatars` (`arms.hide()`), and the orbit switch forced none, so a paused film kept the last first-person rig. Check the event's orbit while paused.
- NOT SEEN (fix/card-count, schema 153): a skull carry now starts at the ball weapon's take on the held-weapon channel (`skull_carries.go` skullTakeBefore), so the ledger's ballPickup, the ground marker, `carriedObjectAt` and the skull in hand move together. Look on 512155b9 at 456.49 s (no empty hand before the skull) and on 7d798138 at 51.85 s (no skull in hand while the ground marker still shows).
- NOT SEEN (fix/carry-end, schema 154): the carry END now lands at the ball weapon's drop on the held-weapon channel (`skull_carries.go` skullDropAfter), the half-tick estimate only where the film records none, so the carry ends as the ball leaves the hand instead of 66 to 231 ms late. Look on 512155b9 at 448.3 s and 457.8 s (the carry and ballDrop end at the `dropped` change: 448305 and 457842 ms, against the 448536 and 457908 ms ballDrop used to trail).
- Superseded by the line above, kept until seen: same seam, other direction (512155b9 Recharge Oddball, 456.49 to 456.92 s): first-person weapon, arms and the HUD primary box go empty between the ball weapon's `weaponChange taken` (w 0017592c, k 1) and ballPickup. Cause (INFERRED, code read): two clocks for one pickup. The hand (`weaponInHand.ts:275` handOn, HUD and `heldWeapon3d.ts:65`) follows the weapon channel, so from the change emplacement 1 names the ball weapon; but the carry (`carriedObjectAt`, `weaponInHand.ts:581`, which gates `handObject`, `weaponClassAt`, the ground marker and the screen layers) starts at `skullCarries.t0`, which `skull_carries.go:52-113` dates from the first possession tick minus a half-tick window, an estimate. Until t0 the ball is read as a plain weapon (rifle class, no HUD entry), so nothing draws. Open: does the ball weapon's `taken` change (exact, weapon channel) date the pickup, so the carry should start there (every reader of `carriedObjectAt`, and ballPickup in `serve_ledger_places.go:168`)? Confirm on the doc that `weaponInHand` returns 0x0017592C in that window, and that the change precedes t0 on every Oddball pickup, before moving the rule.

- I, screen pulse `sefc 132b7387`: color filter and exposure flash drawn on fix/oddball-pulse (`model/oddballPulse.ts`, `replayScene3d` showScreenLayers), folded with the shield flood by the game's max/min rule; look at Jordan's settings (only the blue dip shows, every 1 s for 0.35 s) on an Oddball film in first person (Vacancy f8a8d3de or Recharge bd9df979).
- I, edge vignette `mat eff4d4d6` (Full Screen Effects / 100): not drawn. Needs the weapons build to export the layer's material tint and texture `6fed7fbe` (sRGB) like `translocator_screen.go` does, then a fullscreen quad made at load (the `TranslocatorScreenPass` shape) adding tint x lin(tex.rgb) x tex.a x alpha^2; where in the chain the game adds it is INFERRED (13.5 item 2). Invisible at Jordan's FSE 0.
- I, radial blur (Blur / 100): not drawn, and the viewer has no Blur setting yet (`screenEffects.ts` has Full Screen Effects and Exposure only; the Halo settings import would seed it from `ScreenEffectsRadialBlurMultiplier`). The model computes its length (`oddballPulse.radialBlur`); the pass's step fractions and cap are INFERRED (13.5 item 3). Invisible at Jordan's Blur 0.
- First-person rig depth squish ported, NOT SEEN (look: Live Fire 7d798138, the carrier in 1st person at about 46.9 s, camera low by a ledge; the floor must no longer cut the held skull). The game's rule (Library `oddball-fp-depth.md` 1.1, reversed Z `d' = 0.85 d + 0.15`) in this viewer's standard depth (plain `WebGLRenderer`, `sessionRenderer3d.ts:47`) is `z' = 0.85 z - 0.15 w` (window depth x 0.85: near stays, the last 15% is the world's). `fpDepth3d.ts`: a `FIRST_PERSON_SQUISH` define appended to three's `project_vertex` (installed with the emission marks, before any program), set on every material under the FP holder or a rig root (`FP_SQUISH_MARK`, `firstPersonArms3d`) by every compile door (warm-up, `compileLate`, `compileIfCached`, so `compileCloaked` and `linkThenShow` too): paint, baked, energy, charm, gadget and sight copies get it before their program is built. Third-person weapons and the dropped skull have their own materials, never under the holder: untouched.
- FP depth readers, after the squish (INFERRED, check on the look): rig pixels now linearize nearer than near/0.15. GTAO (`postFx3d.ts:1054` `graftRigExclusion`): still excluded (nearer than the reach). Particle soft fade (`particleDraw3d.ts:433`): fade 0 over rig pixels, which is the game's own behavior (doc 1.1, unsquished `pvDepthConstants`). Depth fog, volumetrics, god rays, atmosphere (`depthFog3d.ts`, `volumetric3d.ts`, `godRays3d.ts`, `atmosphere3d.ts`): rig at ~5 cm instead of ~20 cm, no visible change expected.
- FP depth reader open: depth of field (`dof3d.ts:92` CoC from `tDepth`) sees the rig at ~5 cm; check the weapon is not blurred as near field when DOF is on.
- FP depth reader open: TAA (`taa3d.ts:149`) and `taaMovers3d.ts` reproject rig pixels from the squished depth; check for ghosting on the weapon while turning.
- FP depth reader open: `scopeLens3d.ts` (L117-125) and `activeCamo3d.ts` (L146-190) read scene depth for pieces drawn on the rig; check the S7 hip lens and camo on the arms.
- FP depth open: override-material passes (a GTAO normal pass, `shadowDepth3d.ts`) draw the rig unsquished; the rig casts no shadow, so only a pass that writes depth for a reader matters.
- First-person-only effect systems (camera mode 1: the skull flames 029c944c, the shell ef15af85, the face shell 0330b15f, the camo hand sprite) now draw squished on the held weapons' idle layer (`particleDraw3d` `firstPersonPool`, made at load in `prepareEffects`), and the flame fade reads their unsquished depth (`particleWindowDepth`), so over the rig the fade is 0 by the game's rule (Library `oddball-fp-depth.md` 1.4-1.5). NOT SEEN: Recharge Oddball 512155b9, the carrier in first person, 456.7 to 457.9 s and 461.2 s on: flames only outside the skull, glove and forearm, rising from the skull's top, none over its face.
- Still not squished: a camera-mode-0 or 3 system on a first-person instance (the game sends it to the same First-person Transparents Pass, doc 1.3) shares its pool with third person here, and the shot effects' first-person systems (muzzle flash) are not squished (`gameShotEffects3d` pools pass no `firstPersonSquish`); both need first-person pools made at load.
- FP flames audited against Library `oddball-effect-chain.md` 15.6 causes 2-4 (2026-12-11), no change needed: U and alpha are the linear flipbook red (curve 5 is sRGB, `effet_arme.go` courbeEnSRGB, loaded as SRGBColorSpace `particleDraw3d.ts` texture(), U `base4.r`, alpha `a4.r` with useAlphaMapRed); palette V is the saturated palette animation (`weaponIdleEffects3dModel.ts` particleAt `o.palette`, `particleDraw3d.ts` write `params.x`); the quad is the drawn rect (-0.7, -0.4, 1.4, 2) (`uploadedSpriteRect`, 0x14082ffe8 CONFIRMED in `oddball-fp-depth.md`, which supersedes 15.5's bottom-on-particle reading), and first person passes camera distance 0 while b6946b1f (camera mode 2) never draws there. Open, general: particleAt puts aspect on Y (`o.scaleY = scaleY x aspect`), the game on X (15.2, R = scaleX / scaleY x aspect); no effect on the flames (aspect constant 1, `libtool tag bfcde6cd`), but every sprite with aspect not 1 is wrong.
- Oddball starburst c18204c9 covering the forehead ring (lead's look 2026-12-11), audited term by term against Library 13.3a/15.5 and `libtool effect 1bd5f740` / `tag 1bd5f740` (fix/skull-burst), no term off, no code changed. Data against viewer: event 1 s replayed, rate 5/s on scale A, lifespan 0.5-1 s, flags 0x00400102 (not killed with the event) so 3-4 alive at once (`simulateSystem`, `weaponIdleEffects3dModel.ts:878-984`, births at (n + 0.5)/5); alpha curve 0/0.914/0.916/0.460/0 and alpha2 0.8 (the doc's "0.8") -> saturate(alpha x alpha2) (`:1310`); intensity curves A/B peak 244/160 -> tint x tint2 x intensity (`:1339-1341`, `emissionLevel` passes the force as is; tint stops <= 1 and tint2 white, so the missing saturate changes nothing here); size 0.1-0.2 x scale 0.3->1 (`:1334`) x anchor scale k (`particleDraw3d.ts:1931-1936`, k = the holder's viewmodel x/y scale, the same factor the skull gets, so on-screen consistent); rect (-1, -1, 2, 2); camera offset 0, near fade off, camera mode 1 (squished pool since d8b3c6e0, `particleDraw3d.ts:1831`); color base.rgb x vColor, weight base.a x vColor.a (`:795`, `:803`), blend SrcAlpha/One (`:1507-1508`), texture sRGB (`:130`), exposure share 1 = full pvExposure (`:1514`). Spawn: translational offset (0.007, 0, 0.025) from marker 69d15ac1 puts the center at Halo (0.036, 0, 0.012), on the shell's front face (shell 2b6a1a75 x max 0.0371), so the skull's own depth decides how much of the core shows. Bloom (`gameBloom3d.ts:174-215`, not changed): a core of the doc's (18, 45, 225) wider than a few pixels passes the 1/(luma + 10) firefly unweakened, its blurred off-center taps cap at 64, extraction keeps 0.1 x (m - 1)/m of it (about 9 blue at the core), then x layers (0.3/0.5/0.7, Live Fire 0.3/0.5/0.4 x 0.2): a round blue halo of a few units, not rays. INFERRED leads, in order: (1) the scene exposure in first person on Recharge/Live Fire against the game's pvExposure (the rays stay under 1 only out to uv 0.05 at pvExposure 1, 0.07 at 4); (2) the core's depth against the skull face (center on the shell surface); read on the app with `__it3dEffectDebug` the starburst's view depth against the skull's at 512155b9 457.0-462.4 s and the exposure.
- Oddball FP flames, Library round 2 checks: system 1 emits by the data (rate 2 x scale A with min = max, size 0.1 x scale A on input 11, scale A = 1), the fade math uses standard depth (no log or reversed buffer), and rig scale k scales the quads with the skull. Not checked: whether the flames' camera offset should take the rig scale (`uCameraOffset` is not multiplied by k), and shape 1 drawn as a ring instead of the Library's globe.
- Shape 1 CONFIRMED already drawn as a globe, not a ring (`weaponIdleEffects3dModel.ts` `SHAPE_GLOBE = 1`, `shapeSpawn`'s globe branch): the line 40 question above is stale for `029c944c`, both its systems being shape 1.
- Fixed (fix/skull-flames, this session): `029c944c` system 1's camera offset (-0.025, Library `oddball-fp-depth.md` section 4, "camera offset (system +0x40)") never reached the exported idle effect. `internal/weapons/idle_effects.go`'s `emitterFlagsMatcher`, built for weapon/object-attached effects (unlike a shot effect's `libSystems`, which already copies `ParticleSystem.CameraOffset`), matched himap's systems to the Library's only to hand across `EmitterFlags`; `CameraOffset` was dropped. `flags()` now also returns the matched Library system's `CameraOffset`, applied to `sys.CameraOffset` at the call site. CONFIRMED (data: oddball-fp-depth.md; code: `idle_effects.go`, `lib_effects.go:148`). NOT SEEN (no app look taken, per the builder brief). Open: whether `cameraOffsetOf` (`particleDraw3d.ts`) should also take the first-person rig scale (it only takes the system's own `sizeScale`, which is 1 for both flame systems) — the data gives no rig-scale term for this field, so left alone pending a reader who can check it live.
- Translational offset (system 0 spawns 1 cm up the skull's +z in a 1.5 cm globe; system 1 at center in a 1 cm globe, Library `oddball-fp-depth.md` section 4) and emission radii (0.015 / 0.01) were checked against `weaponIdleEffects3dModel.ts` `particleAt`/`shapeSpawn`/`spawnOffset`: CONFIRMED already correct, no change.
- Extending `window.__it3dEffectDebug` for `029c944c` (brief's "also" item): NOT DONE this round (time-boxed; the camera-offset data gap above was the higher-value finding and took the full window).
- Oddball FP flames "tiny", explained (seen 2026-12-09 on this branch): the live readout (`__it3dEffectDebug`, idle-fp rows) gives flame half sides of 3-6 cm at rig scale 1.5 against the skull's 4-5.5 cm, as the data says. What shrinks them is the 1.0 wu color depth fade against what is behind: in Live Fire 7d798138 the first skull carry at 47.9 s, over the open gap the flames rise well above the cranium; at 48.7 s, over a wall about half a meter back, they fade to a haze. Jordan's real frame has the wall a meter or more back. No size change wanted unless a same-distance reference says otherwise.
- Oddball eye-socket glow, OPEN (fix/skull-burst audit, not traced to the draw): the data element is the face shell `0330b15f` (shader 1b9b5020, mesh bf3fba6d), effe bfcde6cd event 0 system 3, camera mode 1 (first person): size 1, intensity 25, tint (0.434, 0.533, 0.687), lifespan 20 s, base 84399ba9 as palette U into 0a18016c, alpha map dddce12b red at the raw mesh UV (the socket mask, INFERRED from the map's role; `libtool bitmap dddce12b` to confirm), exposure 0.75 + 0.25 pvExposure (`libtool effect bfcde6cd`). Third person: event 1 system 2, size 1.1, intensity 250, alpha 0.5, white, plus b6946b1f at `fx_eye` (camera mode 2). Next: on the app, read whether the idle-fp layer draws pool 0330b15f at all (`__it3dEffectDebug`), then its alpha (uDistort.w = alphaMapUseScrollingUV 0, `particleDraw3d.ts:1428`) and color against items 10-12 of oddball-materials.md 7. The pale skull surface is the separate coat/material question (G).
- G, forehead ring: no change made. The coat's emission (color x 9) is added inside the lit color (`armorMaterial3d.ts` and `armorMerged3d.ts`, `totalEmissiveRadiance`) and the whole frame is then multiplied by the scene exposure (`postFx3d` gameExposure pass), which is the game's `pvExposure x (lighting + emission)` (13.2); the "own exposure" stand-in the audit cites (`lighting.ts:101`) is gone (`emissionLevel` passes the force as is). If the ring still blows out on the look, the cause is elsewhere (the scene exposure level in first person, or the AO multiply on the emission color, `armor.col` after `asg.r`).
- G, pale skull surface, traced through the whole coat chain (2026-12-11): NO DIVERGENCE — the viewer matches the data and the pale bone is not the coat/material. The painted bone albedo is dark by measurement: the ASG map `2f5b13bf`'s G (scratch, mean 0.235, p90 0.600) and B (grime, mean 0.235, p90 0.608) are correlated and cancel through `armorMaterial3d.ts:146-167` (scratch toward white at amount 0.98, grime toward the near-black swatch at amount 1, then `s.col *= asg.r`), giving a bone albedo of ~0.36 across the whole stored distribution (0.26-0.37), the game's dark bone (`libtool bitmap 2f5b13bf -stats`; the Library bake `textures/bake.go:144-158` is the shader term for term; `oddball-model.md:103,197-211`). Mask/ASG are linear end to end (`texcompress/classify.go:108-112` ClassData, viewer NoColorSpace, game curve 3); the bc5 normal map survives `cloneMaterial3d`; AO/roughness present; emission is zone 3 x 9 x maskB only, the forehead ring (`armorMaterial3d.ts:219`). So the paleness is downstream of the surface: the first-person rig's lighting/exposure — the rig takes the scene's light, no fixed rig light (scene sun at the map's published value x pi, `lighting.ts:88-94`; baked bounce x PROBE_GAIN 2.0 x cvw + sky x cvw, `bakedLightShader.ts:851-901`; CVW direct at first-person intensity, `:925-961`; paint+graft+`setCvwFlags(CVW_FIRST_PERSON)`, `rigPaint3d.ts:386-391`; the single scene exposure is the game's `pvExposure` for everything incl. emission, `lighting.ts:102-111`) — or the skull's additive effects (exposure share 0.25, plus the effect lights `gldf 428fffac/4d23d43f/fdb1b0ab` that cast on the hand and scene, `oddball-model.md:162`). Both INFERRED, the data does not settle them, so no code changed. Numbers the lead should read on the running app: (1) the rig's incident light at the skull (the lighting-only meter, `uLightingOnly`) against the game's `pvExposure` — is the rig over-lit and clipping (teeth 0.50 and bone 0.36 both to white, shading flattened)? (2) the skull's painted albedo as drawn (expect ~0.36, not white); (3) the scene exposure (0.4189 measured) and whether the additive effects at share 0.25 or the effect lights wash the bone. NOT SEEN.

## Other open work

- Death in first person (outside feedback 2026-12-12, "no clear moment when you die"). Two known gaps, either may be it: weapon kill effects (the cosmetic that plays an effect on a kill with that gun) are not drawn; and the game leaves the corpse lying and orbits the camera around it until respawn, where ours ragdolls the body and removes it after a couple of seconds (the Library has decoded the game's ragdoll physics; not used yet).
- Death screen HUD, not drawn: the game's first-person death shows a "KILLED BY" banner with the killer's nameplate, a RESPAWN countdown and a SPECTATING tag (Jordan's capture `death_cam_quick.mp4`, reference `hud.death-cam`). Ours shows none, a likely part of "no clear moment when you die". Its `ours` moment in `docs/references.json` is marked unsure and lands on a live player on another map (compare run 2026-12-12): fix the moment first.
- Hit location: decoded (fix/hit-region, schema 155): `damages[].region` and the ledger's damage `facts.region` (gut, chest, head, left_arm, left_leg, right_arm, right_leg). Nothing draws it yet. Shielded headshot bonus: `jpt!` +0x84 (headshot shielded damage multiplier) is nonzero on 9 of 459 jpt! tags, not only the Shock Rifle (`7ff0849c` 2.5, with +0x80 = 0): CQS48 Bulldog `1de9fc10` 1.25, Spike Grenade `c941a12e` 2.75, Scrap Cannon, Chopper, Gauss turret too; how the engine applies +0x84 is INFERRED from its Z-15 name.
- Outside feedback, not reproduced on Jordan's PC (2026-12-12): muzzle flashes "incomplete", other players' shots and grenades "sound close". Nobody has checked either against the game; first-person muzzle systems are also unsquished (Oddball list).

- Streets Main Street against the tour (96-99 s), after the unlit-glow fix (fdc74454; GAUSS, FREE, ramen, LAUNDRY and MMTA draw, seen 2026-12-10): the game's street is wet and reflective where ours is nearly dry, its night sky has clouds and a tower where ours is a flat gradient, the ODD STREET FOOD strip above the red lanterns draws blown out to white, and the ramen sign reads smaller.
- HUD wires (`hudWires.ts`, seen 2026-12-10 on Recharge 1af6fa99, first person at 4:17.5, against Jordan's frames in Library `docs/research/img/hud-visor-frame-ref/`): the long arc, the side brackets with ticks and the double line draw in the game's shapes through the shield bar's warp, but the double line sits about 17 view px (of 1100) above the shield bar's top where the game's wraps the bar's slot. INFERRED: the wires and the bar take the same warp but not the same layout box; compare the two screens' boxes under 1a714eb8 from the data.
- HUD wires: the bottom group is not checked against a real frame (its box lands at canvas y 1890..2402, mostly below 2160 by the confirmed unset v-align 0).
- HUD wires: the ghosts' `prop_offset_z` 90 and 180 under scale_z 0.5 are drawn at offset 0 (no CUI depth projection in our code); add the parallax once the CUI's offset_z projection is traced.
- HUD wires: not played: the boot wipe #972ac2f6, the zoom push #bc144244 (weaponzoomdc, offset_z 0 -> -50), the glitch loop #5772fef9.
- shieldBarPixels.test.ts fails at collection without RETICLE_SCREENS_JSON (line 66 calls shieldBarQuads on a null part inside a skipped describe); fails on main before the wires too.
- Two-tone mask: the shield bar and slot backdrop paths (`shieldLightGpu` QUAD_FRAGMENT, `shieldLightPaint`, `slotBackdrop.slotBackdropAt`) still use hi x lo and no 0.999; the traced program is min(1 - hi, lo) and sat(0.999 s(...)) (Library hud-wires.md). Switch them with a test and report which expectations move.
- Sticky blast height (fix/blast-height-never-floor): a Plasma or Spike whose projectile has fewer than two grid points AND no published height (no `fullRate.z`, no `z`) still takes the floor cast from the map's ceiling in `flights3d.ts` `buildBlasts`; 0 of 156 in a 7-match arena sample, so unproven it ever happens. The other kinds keep the cast when no flight ends within 1.5 u (0 of 900 frags in the same sample).
- Event follow (fix/timeline-grenade-follow): checkbox, "Following" chip and "Back to my view" NOT SEEN; check the chip's place over the scene and that Marks plus Event follow fit the tools row in a narrow transport (760 px container).
- Event follow: "Back to my view" after a click made from Orbit leaves the orbit riding the event (the mode is already Orbit); the scene host has no call to drop `orbitObject`, add one if Jordan wants the orbit back where it was.
- Flag waypoint (feat/flag-nav): the Contested and ContestedRefilling states (label CONTESTED, the gauge refilling backward at flagContestRefillRate 1.0) are not read from the film; settle the inner return radius and the enemy-presence rule in `hsc*` d5752b8c, then switch the label.
- Flag waypoint (feat/flag-nav): the carrier navpoint label (ESCORT CARRIER c8c8e5ac for friendly, KILL f3da8575 for hostile, CONFIRMED words) is not drawn; read the carrier template (nvpt 6ec0695c) label group offset first.
- Flag waypoint (feat/flag-nav): whether the game hides the flag object waypoint while the flag is carried is unsettled; it draws the default word (DEFEND or CAPTURE) meanwhile.
- Flag waypoint (feat/flag-nav): without a film return gauge the ring uses CONFIG flagResetSeconds 15 at rate 1; the mode init args can override the seconds (slot 13 of the flag init), unread.
- Dropped flag and loose Oddball fall in the air (fix/flag-fall, 2026-12-10), BUILT, NOT SEEN: schema 152 publishes `flagCarries[].spans[].path` and `objectiveObjects[].pts[].z`; the viewer draws them through `looseObjectAt` (`objectives3dModel.ts`, used by `flagPlaceAt3d` and `skullPlaceAt`; height `z + (floorY(rest) - zRest)`, upright pose, no tumble: the film has no rotation). Needs a CTF and an Oddball arena match rebuilt at 152 and a look at a drop and a throw; the dropped-flag boundary rides the falling flag (keyed on its drawn origin).
- Aquarius Blue Utility filtration column missing (aquarius_tour 43.6 s, film 43cbb810 42.92 s), BLOCKED (2026-12-10): it is scenario effect `091b7d6f`, placed at (10.20, -13.80, 3.33) and mirrored at (-10.21, -13.80, 3.30). System 0 is a vertical billboard beam (particle 6a30cec5, scale 0.1 x scaleY 8, intensity 35, tint 0/0.445/1). System 1 is a pulse mesh (e039265c). System 2 is the turbulent mesh column (a09b8f15, model e74ee6bc, size 1.1, intensity 10, alpha 0.25). All of it is in `level_effects.json` with its files, and the layer plays it (`theater.mjs effects`: 2 plays, 10 particles, visible). Ours shows only a faint thin strip and a spot at the base. Not settled: which system draws and how bright. Read it with the instrument (fix/level-effects-debug): at film 42.92 s eval `__it3dEffectDebug('091b7d6f')`, let a frame draw, then `JSON.stringify(window.__it3dEffectDebug('091b7d6f').systems)` (each row's `level`: path, skip reason, blending, particles in Halo axes).
- Aquarius 091b7d6f, round 2 (2026-12-10): system 0 is not the glow column. Its base and alpha map fx-734fcb54 is a bubbles sheet (sparse soft dots, mean alpha 0.04, 4.8% of texels over 0.25), base tiled u x 20, alpha on half the sheet (v x 0.5) remapped black 0.25 / mid 0.7: rising bubbles, drawing near nothing as a solid quad by data. Alphas 0.4 and 0.125 are alpha x alpha2 (0.8 x 0.5, 0.25 x 0.5), by data. The far fade (15, 10) is cutoff 15, range 10: 0.78 at 7.3 u, 0 past 15 u (the mirrored tank at 21 u draws nothing), by data.
- Aquarius 091b7d6f system 2 (column mesh e74ee6bc, shader e2ec040c, style 10): STYLE_TEN_YZ (CONFIRMED rule) puts the mesh's Halo x on the emitter's Y, y on world up, z on the emitter's X. Its alpha map fx-09e5e1ca is drips hanging from v = 0 (u x 3, v scroll 0.05), so the mesh must stand with v along its long axis. Read `level.mesh.bounds` of system 2 on the app: long along Halo y = stands upright as drawn, long along x or z = lies flat (then the basis or the emitter frame is wrong for this system). Also check exposureAmount 0 (useExposureOverride 0) and singleChannelColor 1 on e2ec040c in the mesh program.
- Aquarius f2866d82 (base disc, z 2.79): system 0 shader 91ba3d00 is not laid out; not started.
- CTF flag first-person pickup (feat/fp-flag-pickup, 2026-12-10), NOT SEEN, NOT type-checked (worktree has no `node_modules`): run `tsc` and `vitest related` on `firstPersonEvents3d.ts`, `firstPersonActions3d.ts`. The flag's FP graph jmad 34bf179a has no `ready`, only `relaxed/any/any/any/ready_initial` (67 frames, 2.23 s at 30 fps); the rig now bakes it (FP schema 21, the whole FP library rebuilds) and the flag carry's span start is a weapon change, so the rifle's `put_away` then the flag's `ready_initial` play (`weaponSwitchPhase`). Open: the flag's `ready initial playback speed scale` (weap root +0xdb8) is 1.3 and `weapon ready-for-use time` (+0xd94) 0.7 s; whether the scale divides the clip is OPEN in the Library, so it plays unscaled like every other draw. That the game plays `ready_initial` at the take is INFERRED from the name; check on a CTF film in first person.
- CTF Flag Spawn home effect dots (fix/flag-stand-fx, 2026-12-10), NOT SEEN, NOT type-checked (no `node_modules`): run `tsc` and `vitest related` on `particleDraw3d.ts`. Particle base and alpha maps now read through generated mips (`EffectFiles.texture` mips, `layerAt` textureGrad); effe 8e0fadad tiles base 3ef499ba 80x8 / 35x50 / 45x50 and it aliased into dot grids. The flag's own idle dots should go with it; check both on the app.
- CTF Flag Spawn detached cone (effe 8e0fadad), OPEN: by the data, systems 3 and 4 (camera-facing glows, shaders e2ec040c / e49f1516) spawn at Halo (0, -0.45, 0) to (0, -0.3, 0) on the emitter's left axis after the relative turn (0, pi/2, 0) (infinite-library particle-motion.md section 2), 0.3 to 0.45 m beside marker b26cbdd4; system 1's location e5627476 is its own marker of mach f075ae6a, which the level path ignores (every system is drawn at the placement marker). Identify which system is the cone with the effect debug, then check the marker frame and the location rule. Not the mesh program's facing path (fix/flag-stand-glow2, 2026-12-10): systems 3 and 4 (prt3 52510171 and 696b90c5, e2ec040c, billboard 1, no model) are drawn centered on their instance translation, the debug's `halo` 0.45 up (`PARTICLE_VERTEX` facing branch; MODEL_SHADER touches only the fragment; no sprite shift or center offset; pinned in `particleDraw3d.test.ts`), so a glow drawn at marker height beside the pole is another system: next suspects are systems 1 and 2 (prt3 bb6f97ba, sprite e478aa64, billboard 2 `parallel`, laid along the frame's Halo -X at the marker); hide pools one at a time on the app to name it.
- CTF Flag Spawn smoke, BLOCKED: effe 8e0fadad has no smoke system. System 0 is the ring mesh fx-e35ade71.bin (radius 0.25, 0.05 tall, shader 0c6d98c9, alpha 0.5), the "bright ring", and mach f075ae6a carries no other effect; the home haze comes from elsewhere (the flag's idle_effects['2a392328'] or a mode-script effect), not found yet.
- CTF flag glow slab (Jordan's Aquarius carrier shot, 2026-12-10), cause CONFIRMED from the index, fix OPEN: the flag effect's cloth-glow systems cb2f5c51, c4546903, a4cf0716, a1c9add8 (each the cloth's size 0.375 x 0.28, pivot (-0.475, -0.05), alphaMap ce45c9ba x30, additive, intensity 100 to 300, tinted with the side ink) are mesh-program, no-mesh, billboard 10 systems, so `modeOf` draws them `'local'` (uFacing 3: side on GLB Z, up on GLB X, the Halo X/Y plane); at marker 6bcc95e3 (a turn about up only) with relative angles (-pi/2, 0, 0) (a yaw) that plane is horizontal, the slab. The shader-confirmed style-10 basis (emitter Y/Z, `STYLE_TEN_YZ`, infinite-library style10-basis-reconcile.md section 1) puts them vertical with the cloth. Fix on branch fix/style10-basis, NOT SEEN: the mesh program's vertex (e2ec040c/71bb3008) takes a no-mesh quad's corner from the bound vertex buffer through the same style-10 phi as a mesh (CONFIRMED), so `localFacingOf` puts every no-mesh style-10 mesh-program sprite on one basis in every pool (uFacing 4 since fix/flag-planes, below).
- CTF flag yaw (fix/flag-yaw, 2026-12-10), NOT SEEN, NOT type-checked (no `node_modules`): run `tsc` and `vitest related` on `particleDraw3d.ts`, `flagBanner3dModel.ts`. Every no-mesh style-10 quad (mesh or sprite program) now takes the emitter's Y/Z (uFacing 5, registers 1 and 2, CONFIRMED in the shader) and the banner cloth and emblem take their across/offset from the cloth system's marker rotation times its relative yaw. Expect the cloth group to extend along model GLB -X (toward the bracket), and the no-yaw pole strips (d723563f, 2378843f, 7eb309ad) to lie a quarter turn from it, in the model's Y/Z plane: d723563f shares the cloth's program and shader and differs only by the yaw, so the game has them perpendicular too (CONFIRMED from the data). If the look shows the cloth now off the bracket, the alternative is the mesh program's quad on the emitter X/Z (uFacing 4 for `noMeshStyleTenQuad` only), which puts the cloth on GLB -Z and the yawed sprite glow 4864c20f across it. Energy Sword plasma 85a397f3 moves from its emitter X/Z to Y/Z with this rule. Task B (the dot field) not investigated: candidates e40c5d9f (shader a884766b) and 5653df7d (e2ec040c), both fx-932de821 at offset (0, 0), so centered on the pole and spanning both sides of it in the yawed plane; recheck after this build before decoding further.
- CTF flag glows on the cloth (fix/flag-planes, 2026-12-10), NOT SEEN, NOT type-checked (no `node_modules` in the worktree): run `tsc` and `vitest related` on `particleDraw3d.ts`, `flagBanner3dModel.ts`. The cloth 89299b6f is itself a no-mesh, mesh-program, style-10 system with the four glows' exact location (6bcc95e3, rotation 180 about up), relative yaw -pi/2 and center offset (-0.475, -0.05) (CONFIRMED, index). Through that chain (net +90 about up) emitter +X lands on the cloth's across (Halo +Y) and emitter Z on up, so these quads now take uFacing 4 (emitter X/Z) and the center offset via the square rect (one-sided along the cloth); uFacing 5 had put them on the model X/Z plane centered on the pole, uFacing 3 flat. The quad's local plane is INFERRED from the cloth (the owner's reference), not read from the vertex program. Also moved: d723563f and the Energy Sword plasma 85a397f3 (same rule; look at both), and the cloth now sits 0.05 of its height below its anchor (the exe rect rule, 0.028 u lower). Still open: 4864c20f (sprite program e478aa64, style 10, 0.7 x 0.7, offset (0, -0.45)) keeps uFacing 3, flat; next step is to drive the cloth through the particle chain itself (`emitterTurn` + marker rotation) instead of `haloAcross`.
- CTF flag sprite-program layers (fix/flag-flat-glow, 2026-12-10), NOT SEEN, NOT type-checked: run `tsc` and `vitest related` on `particleDraw3d.ts`. Style 10 on the sprite program (glow 4864c20f, pole lines 2378843f and 7eb309ad) now stands on the cloth basis (uFacing 4) in weapon pools, and 4864c20f's (0, -0.45) center offset now moves its square rect along the cloth; still open: the white sparkle cluster at the pole and the perpendicular dot rectangle (candidates e40c5d9f on a884766b and 5653df7d, texture fx-932de821, no offset, centered on the pole; d723563f has no relative yaw, so it stands across the cloth), not traced in this round.
- CTF dropped-flag ring, round 3 (2026-12-10, feat/flag-drop-zone): drawn by `FlagBoundaries` (`flagBoundary3d.ts`) from `objectives3d.ts` `paintFlags` while a flag's span is `dropped`; NOT type-checked or tested after the material and draw commits (the worktree has no `node_modules`, so tsc and vitest could not resolve `three` or the `@/` alias): run `tsc` and `vitest related` on `flagBoundary3d.ts`, `objectives3d.ts`, `objectives3dModel.ts` from a checkout with dependencies before merging, then the live look against the ranked CTF reference.
- CTF dropped-flag ring, round 2 (2026-12-10): the pixel law of shader 5be1a3b3 (program 7389a5e2) is decoded and ported as a CPU reference with tests in `scene3d/flagBoundary3d.ts`; drawn in matchmade CTF is CONFIRMED by the owner's observation. Still to do, nothing settled by eye: (1) export `bitm f7f4407e` (pTex, G read) beside the hill wall's bitmaps in Go `internal/weaponicons/zonewall.go` and its `zone-wall.json` index (a HUD-set change: name the cache it rebuilds); (2) a ShaderMaterial on the `zoneWallMaterial` pattern (water snapshot for scene depth, `CustomBlending` One/One with rgb = team x A, A unclamped, blend 9 = add_src_times_srcalpha), a `WallBatch`-style cylinder pool made at load and in `warmDrawn` for CTF films; (3) in `objectives3d.ts` `paintFlags`, for `place.on === 'floor'`, add the cylinder at the flag's floor point, r 1.3 u, 0.8 u down to 1.0 u up, colored by `zoneDisplayInkAt`'s rule for the flag's team (the hill wall's owned path). Below, round 1's findings:
- CTF dropped-flag ring, round 1, BLOCKED (2026-12-10): it is an MP object boundary, not an effect. `parcel_deliver_object.lua` (`hsc*` 748242e3), when CONFIG `drawBoundaryOnDrop` is true, makes an inner and an outer boundary object from `GameModeTagReferences.Universal.InvisibleCrate` (`bloc 9a4998e1`), `Object_SetBoundary(obj, Cylinder, radius, height x cylinderPositiveHeightScalar, height x cylinderNegativeHeightScalar)`, `Object_SetMultiplayerTeam(obj, owningTeam)`, `objects_attach` to the flag. The flag parcel (d5752b8c, disassembled with hksc-disassembler) sets both radii 1.3, cylinderHeight 2.0, scalars +0.5 / -0.4 (so 1.0 up, 0.8 down), and `drawBoundaryOnDrop` defaults to FALSE, copied from the flag CONFIG; nothing found in the 412 indexed `hsc*` sets it true for matchmade CTF (the CTF mode script is not indexed, like the Oddball's). The crate's `boundary standard shader` is `mat a7e56b0f` (shader `5be1a3b3`, blend 9, texture f7f4407e 344x356 bc7 at scale 64x32, bb8c77a7 1x1 bc6h; constants c1 20/0.1/12, c3 64/32, c4 4/0.5/0.2/1, c5 20/8/0.33/0.75, c7 0/2/1), a different shader from the hill wall's 386fc1fb, not lifted. To draw it: lift 5be1a3b3's pixel math (as `zoneWall3d.ts` did for 386fc1fb), build a cylinder r 1.3 from -0.8 to +1.0 around the dropped flag (`objectives3d.ts` `paintFlags`, `place.on === 'floor'`), team color from the boundary color table (runtime), and confirm what turns `drawBoundaryOnDrop` on in matchmade CTF.
- CTF flag stand home effect (fix/flag-stand, 2026-12-10), NOT SEEN, NOT type-checked (no `node_modules`): run `tsc` and `vitest related` on `levelEffects3d.ts` (new `levelEffectsFlagGate3d.test.ts`); Forge maps rebuild once (revision `fgate1`). The Flag Spawn `mach f075ae6a`'s attachment `effe 8e0fadad` (marker `b26cbdd4`, gated by function `bd8059b5`) plays while its flag is home, tinted by the team ink on CPU-drawn systems only: a GPU-drawn (`prt3GpuPool3d`) system of it is not tinted. Native (non-Forge) CTF maps are not covered (they write no `forge_object_effects.json`).
- CTF flag stand clamps (fix/flag-stand-clamps, 2026-12-10), NOT SEEN, NOT type-checked (no `node_modules`): run `tsc` and `vitest related` on `forgeProps3d.ts`, `levelEffects3d.ts`, `actionScene3d.ts`, `replayScene3d.ts` (new `forgeDeviceProps3d.test.ts`); Forge variant layers rebuild once (VariantRevision 17). A Forge `mach` whose model graph names the action `any:any:any:any:position` now goes out as a skinned prop of kind `device` with clip `position` and `positionSpeed` (mach root +0x6dc; himap `props_position.go`); the view poses it at position x clip length, the position moving toward 0 while its flag is home and 1 while away at that speed (`devicePositionAt`, joined by object index through `flagSpawnTargets`). Lead checks: (1) the build log names `dispositif Forge pose par sa position` for mach f075ae6a on Empyrean and the layer has `device@<object>` with `positionSpeed` near 0.15 (INFERRED: +0x6dc read as positions/s, from the Recharge rotor note); (2) ForgeObjectEffect.Object and the prop's `object` are the same mvar index (INFERRED, both loop the variant's objects); (3) the clamps close at home and open while away in the CTF match 491c8ccc against a real reference: which clip end is closed is the data's, never flip it by eye; (4) other Forge machines the new rule animates stay at rest (unjoined device props settle), so no other map changes look.
- CTF first-person flag pickup animation (Task 2 of the drop-zone brief): not scoped, out of time.
- CTF flag skull eye glow (fix/flag-skull-prompt, 2026-12-10), BLOCKED: no glow source in the flag's decoded chain. `weap 2a392328` -> `mode bbb5a945` draws one part (section 0, `mat 4dfd11f4`, shader a12c98fe, coated); its default coat (list 45ba2635, style 42c9679f) has emissive 0 on all four live zones, `emissive_amount` 0 and every `forge_color_intensity` 0; materials [1] `58c9bf17` (self-illum, tint 1,1,1, si_intensity 1) and [2] `00002690` are listed but no section draws them; the ten attachments are the nine team-variant effects at marker `6bcc95e3` (banner, 0.407 wu up) plus `lsnd 05f3e4b7`, and no system sits on the model's two `fx_eye` markers (`a4b518fe`, 0.539 wu, where the Oddball's eye effect `bfcde6cd` attaches). So our paint drops nothing; the in-game red/blue eyes come from outside this chain (INFERRED: a game-script or gametype attachment on `fx_eye`, or a runtime team color into the coat). Next: find what references `fx_eye` for the flag (`libtool where`/`exe strings`, the CTF scripts) before drawing anything.
- CTF flag pickup prompt (fix/flag-skull-prompt, 2026-12-10), NOT SEEN, NOT type-checked (no `node_modules`): run `tsc` and `vitest related` on `pickupPrompt.ts`, `hud3d_logic.ts`, `ReplayHud3d.tsx`. The name no longer needs a `weaponLabels` entry (the document labels no flag, CONFIRMED on 491c8ccc). Open, and it blocks the prompt in practice: the reach is the general item reach 0.75 wu, but on 491c8ccc the 15 takes from the stand happen with the taker up to 0.856 wu from the published home point the frame before (median 0.594; 88 takes of a dropped flag up to 1.989), so the first take (frame 1352) never prompts; the game's flag reach is not decoded (the flag `weap` has no pickup radius; it sets secondary flag bit 27 "hide pickup prompt unless special pickup priority", so the game's flag prompt is a special-priority interaction whose reach is not decoded); the verb "PICK UP" is our i18n text as for weapons (no StringID found: `item/Pickup` 0x6e0 = 616869bc has no text, the prompt screen d6f43a04's text ids 4e1c2f5c/85fe3c07/eed503df have none); own-team dropped flags do not prompt (INFERRED, touch return); the flag icon is the flag `weaponLabels` art tinted `team-enemy`, not yet checked against the game's own flag glyph.
- First-person `relaxed` stance (2026-12-10, `docs/research/relaxed-stance.md`): it is the unit's script-set weapon style (raised/lowered/relaxed/precision), not a combat timer; nothing found sets it for players in matchmade play, so playing `any` stays right. Open: whether any matchmade mode script calls `PlayersSetWeaponRelaxed` / `unit_set_weapon_style`, and whether the film carries the biped flag (`biped+0x8bc` bit 0); export the relaxed set only if one does.

- Zoom ledger (feat/ledger-zooms, 2026-12-09): the ledger's span weapon comes from the life's shots, not `weaponInHand` (32 of 251 spans on 05dfe4e9 have no type): a Go port of the hand would name them all.

- Threat Sensor only in the hand during its use (fix/held-sensor-sentinel, 2026-12-09): held_equipment reads the sofa attached object's visibility behavior (+0xa9); the sensor (sofa a0ed8dfc, 1 = shown by its animation) is now carried on the backpack (its carried eqip's marker) and drawn at left_grip only during its use clip; weapons index schema 119 (one rebuild); NOT SEEN. The backpack look is INFERRED: the sofa's second attached object (bloc 6193bc83 on bf1cdc66, unnamed marker) is not read.
- End-of-film world weapons (fix/end-own-weapon, 2026-12-09): the 3D layer no longer draws a ground weapon first published on the film's last frame (`pickups3d.leavesHandAfterFilm`; Recharge 205e48d5 frame 14341 of 14342 put TasteThePainbow's Bandit lying at the camera); seen clean in the app 2026-12-09. The decoder still publishes them (5 on that film: `spawned`/`dropped`, end `open`, flight from 14342): settle in `film-decoder` whether a weapon still held at the last keyframe should be a ground item at all.

- Sight quads at their bitmap's size (fix/scope-stretch, 2026-12-09): `prop_scale_to_bounds` 0 quads in the sight and hip screens now draw at the bitmap's own size (BR75 range numbers 32 x 160 were drawn 800 x 800); NOT SEEN. The same rule resizes the Commando sight's housings #1b5b20fe/#a3f89e01 (410 x 722 to 820 x 1444), the Skewer sight's three 1892 x 1144 quads (to 212 x 520, 408 x 928, 214 x 512), the BR75 side posts, the Bandit Evo sight's #593a7486 (30 x 240 to 28 x 224) and the SPNKr hip screen's #0264833a/#533a7976 (22 x 22 to 20 x 12). Seen 2026-12-09: BR75 numbers (Jordan) and Skewer match the game; Commando housing ~1.4x too wide vs commando-scoped-game.jpg (fix/commando-sight); Bandit Evo and SPNKr not compared.
- Sight quads at their bitmap's size (fix/scope-stretch, 2026-12-09): `prop_scale_to_bounds` 0 quads in the sight and hip screens now draw at the bitmap's own size (BR75 range numbers 32 x 160 were drawn 800 x 800); NOT SEEN. The same rule resizes the Commando sight's housings #1b5b20fe/#a3f89e01 (410 x 722 to 820 x 1444), the Skewer sight's three 1892 x 1144 quads (to 212 x 520, 408 x 928, 214 x 512), the BR75 side posts, the Bandit Evo sight's #593a7486 (30 x 240 to 28 x 224) and the SPNKr hip screen's #0264833a/#533a7976 (22 x 22 to 20 x 12): each wants a side-by-side. BR75 numbers and Skewer seen right (2026-12-09).
- Commando sight MAG/AMMO labels too far out (fix/commando-sight, 2026-12-09): the four text widgets (#40da362a, #c64078c0, #5657df80, #4f76b026, `cusc 0cebbdc9`) set no width; drawn at width 0 their edges sit 660 units out (margins 1320, halved), the text widget's constructor (0x141526af0) keeps the base 240 x 160 and leaves resize-to-text off, so they now end 540 out (x 278 / 522 on an 800 x 450 frame), NOT SEEN; the game shows about 405 (x 309 / 489). OPEN: the remaining ~135 units; nothing traced so far (text-box alignment, offsets) moves them there. The same default moves the 1.4x sight's (148ef8dc) unsized texts 120 inward too. The housing (820 x 1444) and the c34f2c93 plates already match the game within about 4 %.
- Shield bar in the visor notch (fix/shield-visor-align, 2026-12-09): the bar now sits where the screen's layout puts group #cd9666b3 (canvas 80..144, middle 112, was 79), 16 units under the glow notch's edge (64); NOT SEEN. Look at a shield break against 173-style game frames (bar inside the notch, a thin dark band between the red and the outline).
- Away weapon icon (fix/secondary-weapon-icon, 2026-12-09): now 0.6 of the in-hand box (slot f79ae875 icon box #71692ff2 scale 0.48 away vs 0.8 in hand) with its right edge 300 units (3.76 em) left of the corner's right edge (away offset_x -300); NOT SEEN. Both slots now draw each atlas icon at its own size (`weaponArtSize`: crop px x 0.8 or 0.48 Res4k units, the served PNG's natural size; Sidekick 136 x 106 against BR75 329 x 111); NOT SEEN. The units-per-em it converts with (79.8, from the ability slot's height) is INFERRED: the slot widths give 72.
- Weapon corner layout from data (fix/secondary-weapon-icon, 2026-12-09): slot boxes (135 x 84.6 units), the -20 gutter and the grenade/equipment icon boxes (75 / 90 at 0.9) now come from 26dfe4da / bd9fbb75; NOT SEEN. Still measured (INFERRED), because the CUI layout solver (margins inside centered and stacked containers, `prop_position_*` against alignment) is not decoded: the corner's place (`HUD_CORNER_BOX` right 0.03, bottom 0.06, rowGap, ammo pads), the count's placement and lift (`countLift`, gap 0.15 em; data: count group margin_left 70, text 50 x 50 margin_bottom 27), the icon's offset in the slot (data: icon box margin_right 32), font sizes (`magEm`, `reserveEm`, `countEm`; data fonts 70, 35, 40) and `weaponGap`.
- Slot glyph size (fix/secondary-weapon-icon, 2026-12-09): the slot icon quads fit the WHOLE atlas image (grenades 128 x 128, equipment 100 x 100) to 75 / 90 units, so the glyph draws at crop / image of the box (`slotGlyphFit`, crop boxes now in the HUD set's index.json; the set rebuilds once); NOT SEEN, and the new glyph heights need the rebuilt set to read. INFERRED: the sprite frame is the atlas image of LevelUp's pinned index.
- Grenade slot silhouette (2026-12-10): the HUD set now exports each grenade's alt sprite (bitm baf9c258, same record, `<Name>-alt.png`, `alt` crop in index.json; the set rebuilds once), drawn under the line art at 0.4 with the ink at brightness 0.639 (live and export), replacing the derived `glyphFill` body; NOT SEEN, the export not checked against `libtool bitmap baf9c258 -png -record N`. Equipment draws no alt: eqip 10bea582's alt sprite is its own line art (c6b7ad41 index 15), so whether its slot's 0.3 alt quad doubles the glyph is open. `web/src/features/match-replay/model/glyphFill.ts` and its test are now unused (left in place: builders may not delete files).
- Grenade slot markers (fix/secondary-weapon-icon, 2026-12-09): one bar per type carried under the grenade box (bd9fbb75 list @d2ecc0, item 30 x 4 bar, selected opacity 1.5 white / other 0.5 at 0.631), from the film's counts `g` and selector `gs`; NOT SEEN. Since the lead's look: each bar is the polygon inscribed in its 30 x 4 box (no `expandtobounds`: 21.2 x 2.8, gap 8.8), and an empty slot draws in its state 0 (root tint 0.255/0.29/0.333 at 0.7, under the other slot). INFERRED: the item pitch (no spacing read), the inscribed-polygon rule, state 0 = empty, and that the list's items are the carried types. Open: the slot icon and count ink (bd9fbb75 #e6a7160c lerps hud_wires toward its own tint at 0.35; ours draw the neutral HUD ink), and the count's place in the slot (still measured). BLOCKED: the two-box grenade popup shown on a pickup or switch (Jordan's frame 181): its CUI screen is not found (not 26dfe4da / af8a25b4 / bd9fbb75; the slot's `state` 3 plays only the #3a2fe736 flash), so no size, place or timing to draw it from.
- Shield screen `prop_position_y` (row #5274dfaf 42, bar #cd9666b3 -120): INFERRED unused by the layout; trace its use in the exe widget update to settle it.
- Shield fallback burst (`SHIELD_BURST_TOP_ABOVE_CENTER` 20, no-data path only): not re-derived for the new bar middle 112; the data puts the burst quad #a06468e2's top at 120 (8 below the bar's middle).
- Served-screen tests already failing on main with RETICLE_SCREENS_JSON set (glow contour, track tint/opacity, fill cmask tint, shieldBarPixels middle column); shieldBarPixels.test.ts also fails to load without it (null part).

- Pad glow starburst (fix/pad-glow-shape, 2026-12-09): the Forge pads (grenade dispenser, blue equipment pad, `effe` 1c491e84) no longer draw their lens flares (`PAD_FLARES`), as the weapon pad since 2026-12-06; NOT SEEN. The lens source is the pad's base; drawing it needs the pad's own model in the flare sight test.
- Dispenser grenades near black since Nov 30: two candidates, 5c4c9036 (2026-12-02, probe and scene environment 1.5 to 1) and ac3ef76b (2026-12-05, copies moved from the source's materials under `scene.environment` to `copyPerProbe` + `BakedLight.apply` + the reflection at the dispenser); which one darkens them is not measured, nor whether the live envMapIntensity 1.5 comes from the probe volume's Intensity Scale.
- Dispenser grenade resting effect `e633fce7` / `efge 7405a301` (Library livefire-look-audit.md 3): check the draw spawns on the 0.03 sphere surface (emitInsideShape 0), applies overallInstanceScale input 6 (1 to 5), intensity 50 and exposure override 0.5; not checked yet.
- Recharge bottom-mid rotor turns (fix/recharge-turbine, 2026-12-10, BuildFormat 154: every native map rebuilds once): mach 7adcd834, the rotor behind the window frame at (14.85, -5.40, 0.60), now goes out as three rotating mobiles from its model graph's "device_position" clip (jmad 8dcd2073, 45 s, 208 deg/s about Halo y, one part the other way). NOT SEEN: look at it with Map effects on (the A2c shot's camera frames it); the 1x rate is INFERRED from the device's position speed (mach +0x6dc 0.0222/s = the clip's 45 s), not from a game recording, and the roof fan plays its clip at 1/20 by eye (EXCEPTIONS.md), so compare the two against footage.
- Matchmaking Recharge 205e48d5: the `adeee6d8` Grenade row at (3.10, 5.20, 2.20) is reached by no `SpawnKindGrenade` point of `mapvar.SpawnPoints(variant)` (its three sibling rows are), so `spawnPositionsOf` missed it; the film's grenades now confirm it (`filmGrenadePositions`), but why the variant's point is absent or of another kind there is not read yet.
- Pad item outline, blue tier now the passive ping's `ostd 35126fa3` (fix/pad-item-outline, 2026-12-09), round 2: color now linear x intensity (was sRGB-decoded, intensity dropped), gold brightens too. NOT SEEN; look at a grenade dispenser near and far against `game-pad.png`, and at a gold power pad.
- Passive ping range: `sptp 4dd3ada2` default range 6 u for every priority (a grenade's type 1 entry has range 0); not drawn. Trace whether the sweep `0x140711d60` drops objects past that range before outlining one only that far.
- Six `weap` tags (10ffb3d4, 4d39877f, 9e3f1931, 9f7aa5a5, a0623d35, f5ad4e95, unnamed) override their outline with `ostd 229d13f3` (3 to 4 u fade to 0); the viewer has no tier for it. Name them and give them that style if any is a pad or rack item.
- Native spot beam rule (89c9e321, BuildFormat 153): seen only at the Recharge grenade pad (lamp #76). Still to look at against references: Recharge floor uplights (#63 `9db5e79f`, o[2] = pi, now aimed up) and tilted spots on other maps. Forge lights keep the old formula (their triple is built by its inverse).
- The type-4 baked sun (`levelupBakedSun`, `glb_lumieres.go`) still uses the old yaw/pitch formula, about 78 degrees of yaw off the dwsg sun on Recharge; nothing drawn reads it (`selectSun(null, ...)`). Switch it to `FaisceauNatif` with the next batch that already needs a map rebuild (tests `TestBakedSunDirection`, `TestBakedSunGLB`, `lighting.test.ts` pin the old vector).
- Dispenser pad against the game (`recharge_tour.mp4` 0:09), still different: center disc dim, no cone reflection on the floor, cone bluer than the game's cyan, shell body darker.
- Shot pad grenades (`detonation/item/<i>`, schema 151): the ledger event has no actor because the film's detonation names no shooter; a grenade dropped on the ground (not on a dispenser) is still not tracked, so its detonation is not published (`grenade_items.go` header).
- Camera scripts (`docs/design/camera-scripts-audit.md` plan): items 1 to 5 are on
  `feat/camera-script-polish` and the path check flags blocked moves; still open: "Raise path" and
  "Add cutaway" fixes for a flagged move, "Look at" centering the subject (6), keys and range on
  the timeline (7), retiming a key in place (8), the export panel for a script (9), undo (10),
  shot presets (11), and folding the panel while a script plays.

- Map file weight: compressed textures (for example KTX2/Basis; files are 600 to 900 MB
  today, mostly texture data) and a lower-detail build option for weaker machines.
- Live Fire: check whether the three extra structures its scenario names are ever visible
  (they add 266 MB); drop or thin them by a general rule if not. They may be the distant
  vista: the game shows snowy mountains on Live Fire's horizon and the viewer shows none.
- Live Fire sky: the clouds barely read compared with the game (after the map materials).
- Map fidelity: terrain material-layer blending and its hole mask; cut-out materials drawn
  alpha-cut whatever their blend field says; the Aquarius table side color; stronger light
  and shadow contrast.
- Decoder upstreaming: the shot aim fix is open upstream; the control-view reader (crouch,
  slide, jump) is next.
- Oddball carry end: `skullCarries` ends at the ballDrop mode event, about 13 frames after the
  film's own swap (a Live Fire film, the carrier: weaponChange "dropped" k=1 and drawnWeapons d=0
  at 1470, carry to 1483, zoom from 1478), so the skull stays in hand and the Bandit's scope is
  held back for 0.4 s; decide whether a carry ends at the object's drop from the hand.
- Memory, 0.2.1 state (Live Fire 7d798138, High, defaults, 2026-12-08). rc.9 (95c7a8fa) at the
  first ready: renderer 4.4 GB private (rc.6 5.0, rc.7 5.1), GPU process 8.0 GB private, 5.73 GB
  dedicated GPU memory (rc.8 5.94); first-open working-set peak 11.5 GB (rc.7 12.1). High
  reopen: 5.84 GB dedicated. Standard reopen: 4.76 GB dedicated, so an 8 GB card is fine on the
  default (Standard); High needs about 6 GB. In 0.2.1: GLB body off the map model's closures,
  rolling audio decode window, ambience player ref dropped, drawn-only indexes released after
  upload (d67ec6a2; `__it3dIndexReuploads` 0 across play and reopen), texture arrays sized to
  their layers plus a quarter (584c427a), TAA's idle view-size targets released (95c7a8fa).
  Tried and reverted: map texture levels dropped after upload (no measurable saving); SMAA in 8
  bits (a paused-frame diff against half float: 3,358 pixels off by more than 8 levels, up to
  60, over a noise floor of 225); the caster cube-tree cap (thrashed at 128 MB and at 320 MB:
  about 5,600 worker rebuilds in 3 min of play, trees 250 to 300 MB). The GPU process's private
  bytes are Windows commit for its GPU allocations ("GPU Process Memory\Total Committed" 7.7 GB of
  8.7 private, `theater.mjs memdump`): only less GPU memory lowers it.
- First-play freezes: 0.5 to 3 s the first time a stretch plays after an open, around the first
  frag detonations, gone on a replay of the same stretch on the same page. In the freeze log on
  every build from 0.1.2-test.79 through 0.2.0 and 0.2.1-rc.12 (Live Fire 7d798138 at 0:20 to
  0:32: 2 to 9 per build, worst 1.1 to 5.6 s). rc.12 on 335fae24 (Recharge, first frag
  detonation at 1:07.3): 2.9 s at 1:09, programs 330 to 330, no late link, no first draws; a
  1,920 ms long animation frame with 3.3 ms blocking and the GPU at 0% for about 3 s, so the GPU
  process is busy while the page waits (rc.11 showed the same wait as 800 ms inside the rAF loop,
  in a sync GL call). INFERRED: ANGLE building a D3D executable at a draw the warm-up did not
  make with the same state (the explosion pools drawn at one instance, or other targets or
  inputs). 0.2.1 on 335fae24, app freshly launched (2026-12-09, profile plus `trace --deep`):
  first play froze at 0:21 (0.3 to 1.6 s) and 0:23 (1.1 to 2.1 s). A reopen in the same app
  froze only for 0.7 s at the start of play, so whatever pays for it lasts for the app session. One part is
  fixed: `compileShadowDepth` compiled the shadow twins under the scene's fog, while three's
  shadow pass draws with no scene (no fog), so on a fogged map (Recharge's FogExp2) no twin was
  the shadow pass's program. CONFIRMED: depth programs in the app's cache came in fogged/unfogged
  pairs, and the dispenser grenade's unfogged mapped one linked in its first shadow draw at 0:23
  (688 ms, `GetProgramiv` in the trace). On 0.2.2-dev.1 (the fix, three fresh launches): no late
  link while shown in any of them, and late links during the load went from 33 (503 ms) to 25 (127 to
  138 ms). Still open: two of the three launches froze at 0:21, film frame 648, the first frame drawn
  after ready (0.6 to 0.7 s, then 1.7 to 2.4 s); the traced one did not. The third launch's trace
  (60 s from before the open) has the cause: at ready the GPU process's main thread spent
  1,353 ms in `RasterDecoderImpl::DoEndRasterCHROMIUM::Flush`, waiting on a Dawn worker task
  (`DawnPlatformImpl::RunWorkerTask` 1,344 ms): a DOM raster building its pipeline. The page's WebGL
  calls queue behind it: the 0.6 s rAF script blocked with the GPU idle, then the 2.4 s frame with
  0 ms blocking. The freeze records 2 new elements (an svg and a div) at that moment: the HUD shown
  when play starts. INFERRED that this is the 1:09/1:10 canvas and svg freezes too. Deep trace on
  dev.2 (started at the warm-up's end): the stall is Skia Graphite's `TaskList::addCommands`
  (801 ms on the GPU main thread) behind a Dawn worker's pipeline build (378 ms), rastering cc layer
  58, the HUD overlay (`LayoutBlockFlow (positioned) DIV`, 2150x1209 over the view), invalidated over
  its lower two thirds. Not a WebGL program. Two single-paint-kind warm-ups were tried live on fresh
  launches (a 24 px element at 0.03 opacity painted during the load): a CSS `mask-image` sprite did
  not help (2.3 s at 0:21); a sprite under a linearRGB `feColorMatrix` filter (the pad navpoints'
  `tintFilter`, whose `<svg>` is the "new svg" in most records) left 0.37 s at 0:21 and 0.95 s at
  0:23 on a new div (one sample). The paint kinds in that region: the pad navpoints (sprites under
  the tint filter, masks), the weapon and grenade panel (`mask-image` PNGs, text shadows), the score
  bar, the location name. The cause of the 0:21 one: the pre-game page over the loading viewer was
  opaque, so the compositor culled the viewer's HUD and never rastered it during the load. Fixed:
  the page is drawn at 0.998 opacity over the viewer (`.bc-over-viewer`). 0.2.2-dev.3, 3 fresh
  launches: no freeze at 0:21 in any (was 0.8 to 2.4 s in 4 of 5 before), no late links while shown.
  Still open, the same kind of first raster for HUD markers made mid-play, so not on the page under
  the curtain: the King of the Hill objective navpoint at 0:22.7 (0.31 and 0.49 s in 2 of 3 launches,
  `ObjectiveOutline/Fill-neutral.png` fetched at that moment, `ObjectiveNavpoints3dLayer`), and the
  first enemy pings at 0:32 (1.5 s, `PingEnemy-fill/inner.png`, `PingMarkers3dLayer`; also 0.6 to
  1.1 s at 0:31 to 0:37 on new divs and spans). Tried and not merged (local branch
  `wip/hud-marker-warm`, 0855dca4): the objective and ping layers hand the warm-up one sample of
  every look (`hudWarmSamples`), laid on a stage just under the pre-game page until ready
  (`hudWarmStage3d`). 0.2.2-dev.4, 4 fresh launches: 0:23 froze 0.28, 1.5, none and 0.28 s (dev.3:
  0.31, 0.49, none), 0:32/0:33 0.68, 0.28, none; no gain shown, and one launch froze 1.0 s at 0:21
  again (3 new spans, the rAF blocked, GPU 8%; dev.3 had none at 0:21 in 3). Traced, the 0:23 one
  (283 ms) is a 277 ms `SkiaOutputSurfaceImplOnGpu::SwapBuffers` with the GPU at 97%: real GPU work
  finishing a frame, not a page pipeline being built, so a look sample does not reach it. These
  remaining freezes are 0.3 to 1.5 s and vary launch to launch; the next step needs a trace that
  catches the 1.5 s, GPU-idle kind (it started too late in each run here: begin it before the open
  and keep it under about 30 s, or the file passes 600 MB).
- The player shells draw per armor piece even when the body is merged (Recharge 60 fps, 2026-12-12
  census: the afterAo `Group/ShaderMaterial/SkinnedMesh` row, 118 draws). The shells are the energy
  one (`bodyShell3d.makeShell`:263), the events' and the health pass (`shieldEventShell3d`
  `makeEventShell`:179, `makeHealthShell`:343) and the translocator (`translocatorShell3d`:270),
  each doubling every skinned piece with a per-player ShaderMaterial; the Spartan merge moved the
  pieces to `MERGED_PIECE_LAYER` but the shells' doubles stayed on layer 0 and draw per piece.
  DONE 2026-12-13 (0c90a580, step 1): a shell whose uniforms output nothing is no longer drawn —
  `showShell` hides the energy shell when `uOvershield`, `uCamo` and `uGen` are all 0 after the
  uniforms are written (the overshield lit while its own event plays stands aside to 0, and hits
  the curves light can meet no front of the body), `showEventShell`/`showHealthShell` hide when all
  five color terms are zero (camo colors the health pass's terms black at B = 0), and
  `showTranslocatorShell` hides when a brightness term of its fragment's product is zero. Tests in
  `shieldGenerator3d.test.ts` and `translocatorShell3d.test.ts`.
  Plan (step 2, not started; worked out 2026-12-13): a second shell mesh set per merged group — the
  merged mesh's geometry and skeleton, the same per-player material, hidden — as parallel sets
  beside the per-piece ones (do NOT swap `shell.meshes`: `buildSamples` caches indices into it and
  the samples must stay valid across the switch). One tracker per avatar, built in `wearSpartan`
  after `makeShell`, synced at the END of `showBodyFx` (after `syncSpartanMerge`, so it reads the
  same frame's engaged state; `showShell` runs before and leaves the per-piece visibility the
  tracker copies): per frame, if `copy.merge` is not the merge the tracker built, rebuild the
  doubles for the new merge (`syncSpartanCvw` releases it, `syncSpartanMerge` builds and rebuilds
  it; the doubles reference the merge's refcounted geometry, so they must go before the merge's
  release disposes it — the end-of-`showBodyFx` sync is the same frame, before any render); while
  engaged, hide the per-piece sets and show the merged ones at the per-piece sets' visibility (each
  show function sets one boolean across a set, so `meshes[0].visible` is the set's lit state);
  otherwise hide the merged sets. `refreshBody(root)` after building (the doubles are culled like
  the pieces); `noOutline` on them. No new program variant: the program is per material, and the
  merged geometry's `armorRow`/`armorUv` attributes are not active in the shell shaders, so the
  merged doubles share the per-piece material's already-linked program (warm-up's `withShellsLit`
  draws the energy set; the event and health materials share one program, the translocator its
  own). `buildCamo`'s `overlayParts` filters by the copy's own materials, so it ignores the
  doubles. Residual: the merged set's first real draw still builds its ANGLE draw state on the
  merged geometry (`linkThenShow`'s note); `drawShellOnce` covers the per-piece set only. Pixel-
  identical: the merged draw is the pieces' draw (verified 2026-11-28), so a shell over the merged
  geometry and bind skins exactly as the per-piece ones. The census now names these rows (object
  and material name in the group key, 2026-12-13).

### Memory after 0.2.1 (numbers from rc.8 and rc.9, `theater.mjs heap gpu` / `heap geometry`)

- Map geometry on the GPU: vertex and index buffers about 1.2 to 1.4 GB (census 1.6 GB, which
  counts geometries never uploaded).
- Map material arrays at High: BC7 1024 arrays 669 MB, BC5 arrays 245 MB, single BC7 1024
  textures 347 MB. A size change is a quality-tier decision (Standard already exists).
- Sun shadow: three 4096 maps by design (per-frame, static `kept`, resting-rack `combined`,
  `shadowSplit3d`), 128 MB each. Dropping `combined` draws the 14 resting racks in every frame's
  shadow pass instead (a frame-time trade to measure).
- View-size chain: 14 targets at 2150x1209, mostly RGBA half float (about 21 MB each).
- Weapon-library sprite flipbook strips: about 12 RGBA8 images, 512x7680 to 512x10240, about
  190 MB uncompressed: candidates for BC compression.
- Two 1024x3018 RGBA float data textures, 47 MB each (owner not pinned: baked light or clustered
  lights by shape); five view-size canvases, 10 MB each; probe atlas 4032x4111 half float 126 MB
  (its data rows use alpha: no 11-11-10).
- Surface caster cube trees: 250 to 300 MB within a match on Live Fire, freed at close. A cap
  must evict only cubes idle for many seconds (a size cap thrashed).
- Hidden weapon prototypes: 184 MB of CPU geometry after a reopen; rig and piece merges, charm
  copies and prepared paints read their arrays after ready (needs the same reader audit as the
  map).
- Caster-cap churn, reopen working-set peak (10.5 to 11.5 GB), renderer right after a reopen
  (7.0 GB before collection settles).
- A forced context loss through WEBGL_lose_context never restores, so its cover ends on the
  Ctrl+R message; only a real GPU-process restart tests the host relaunch path.
- Shadows switched on mid-match: the shadow-depth programs of weapon charms and grenade
  pedestals link inside a draw (rc.3, Live Fire: 556 ms and 143 ms). Compile their shadow-depth
  variant at load. A fresh open with shadows on has none.
- Follow switch freeze: about 100 ms left (`buildTracks3d` inside the footstep rebuild, and a
  followed-slot sound pass of about 90 ms).
- Footsteps now sound at the body's foot plants (`lifePhase3d`, `footstepPhase`, fix/footstep-timing):
  the plant phases (left at the clips' sync, right half a cycle later) are INFERRED until the
  locomotion loops' foot-event frames (set 000033ce, audit UNRESOLVED 4) are decoded; not heard yet.
- Footstep whole build costs about 660 ms on a 4 MB arena film (Streets 5d148965, research test
  `footstepDrift.research.test.ts`): every life's phase clock at the full rate. Move it off the
  main thread or share the body's phases if it shows as a freeze when the sound turns on.
- Footstep live scheduling (latency, seek, rate change in the page's sound player) not audited.
- Step world-layer gates (manifest 27) read team_allegiance at its default 1 and Occlusion at 0: who
  sets team_allegiance per object is unknown (no exe akids name), and the viewer computes no occlusion.
- First-person reload (fix/fp-reload-melee, reloads.json v12): the followed player's plain reload,
  staged reload and sword/hammer swing play the first-person rig's clips from the player events;
  not heard yet. Open: six weapons with a reload have no `reload_full`/`reload_empty` in their FP
  rig and keep the 3P reload (0bf807fe, 1e180a74, 61ecbf82, 7ef26779, 851a37ac, 91e5dd74); the heat
  weapons' vents still play the 3P world events for him; the swings' FP clips still exclude
  8042fd3c and 42c713a2, which the rig posts for the player (8042fd3c -8 dB, player-only).
- Overshield start/end (09eec642, 40d46c8f, bank sb_007_abl_overshield) have no world twin: neither
  hashes to a `_player` name tried; the bank's mono events 07eba275 and e97750be are candidates (unnamed).
- Weapon pickup sound BLOCKED: `weapon_pickup` (event 168832f6) is snd! 909f4b80's player event, a
  landing foley; no weap field names a pickup sound (only "Ammo Pickup Sound"), the FP ready clip is the
  likely real one (fp-sound-audit row 14). Nothing changed.
- The melee damage's own desd (bipd melee jpt! -> desd "dealt lethal hit") is unread: the melee kill
  confirm posts the BR75's lethal event 78a1363d (same global media 3a70f021) as a stand-in.
- Held auto-fire tails (lsnd stai, MA40 e2b02758 -> bb352ae3) are not exported, so their player stop
  event is unchecked.
- Plain event stems (sensor_activate, the equipment `_world` twins) play at file level: their chain
  totals (Threat Sensor world -12 dB, player +3 dB) are not applied (events.json plain entries carry no
  gainDb; the chain levels are not established for the equipment twins).
- Shot doubling: match 205e48d5 still has ONE same-shooter pair, a Bandit Evo at 283.07 s (slot 566,
  f8577 o28 and f8578 o29, 34 ms apart, headings 190/193.8): two distinct film fire records (type 105,
  own aim and position each, so not a decoder double), far under the Bandit Evo's 368 ms floor (Library
  film-rpm.md; 0.6% of its film intervals sit under it). Kept by the zero-drop rule, both sound; whether
  the game fired twice is unanswered (`shotDouble.research.test.ts` lists it). The Purging Shock Rifle (burst 5)
  would sound twice per pull if it shares the `hinf_shock_rifle` key (WHOLE_BURST_RECORDINGS caps at 3).
- Shared media across one shot's layers is the game's own data for the VK78 1P (`libtool sound 5749d94b
  -tree`: nodes 206967ab in the once-per-start container 18a45de8 and 290bd37a in the loop pool 34514cf2
  both play media 39689bac). Open: our VK78 1P layer 0 (18a45de8, 3 s takes, once per Start in the game)
  posts on every shot; playing it once per firing episode needs the episode from the records, i.e. the
  weapon's decoded fire period in the manifest (no such field yet), and the same holds for any looping
  weapon's Start-once layer. The looping weapons' FIRST-PERSON release takes (the single-play step the
  Stop event's break leads to: Needler 247cb1be, MA40/MA5K 20 takes of 0.3 to 0.9 s) are left out of the
  per-shot pool since manifest 29 and not yet played at a release. Fuel Rod 3P (16f85c68/151ac623/
  252755f7 shared across layers) not checked.

## After migration (owner's queue, in this order)

1. Reload sounds are inconsistent between weapons. DONE: every weapon's reload is extracted
   from the installed game, timed by its reload animation, cancelled with the reload, and
   brought to one level. Not yet heard in a match; the level target is a measured guess.
   Shell-loading weapons (Cindershot, Heatwave, Hydra) play one loading step per reload
   action, whatever the number of shells; the battery weapons' vent is silent.
2. Announcer (the in-game voice calls). DONE: lines repacked from the installed game in
   pure Go. Objective calls (flag, bomb, hill) not yet checked in a match.
3. Equipment animations and effects. DONE for grapple, repulsor and shroud screen. Thruster
   and drop wall are built but not yet seen on screen (no stored match has a drop wall);
   the shroud has no ground band, no animation, and an opaque inside view.
4. Weapon pads (new): the pads the game places should render as pads. DONE: the variant
   layer draws each pad's Forge kit (weapon, power-up, equipment and grenade pads, wall
   rack); the viewer's stand-in disc is gone. Pad state stays the film's (full, uncertain,
   empty weapon). Not done: the pad's hologram while a weapon is incoming and the glow color
   per state (kit properties `previewAsHologramFull`, `itemShouldRotateFull`).
5. Red reticle (new): the hit reticle should turn red on a valid target. DONE: fixed red,
   per-weapon range from the weapon tags. The zoomed range (unscoped times magnification)
   is inferred.
6. Two ground pads that should not render: object #214, type -877512201, materials
   `mat_b3dcd79c`, shader `6eb5a1b6`. DONE: they are mode zone markers (Land Grab here);
   the variant layer now keeps only objects the match's mode includes. Stored variants need
   a rebuild to pick it up.
7. Map builder: zero-color gradient layers (shaders `47b5f7e5`, `2aaf6012`, `377bfad9`,
   `ff2a209d`). Fixing these also lets the glass workaround go.
8. CTF flags are a primitive pole and triangle (same as in the reference); they should use
   the game's flag model and stand. DONE for the model (weap `2a392328`): on its stand at
   home, in hand in third and first person, upright where it was dropped. DONE for the team
   banner: the per-team effects the flag attaches (one per team permutation) are single
   long-lived particle quads; the viewer draws their cloth (first image of the waving sheet)
   and the team's emblem layer, statically. The effects' color is a white constant and the game
   applies the team color at runtime, so the cloth takes the viewer's side ink for the flag's
   team (the emblem stays white). Not done: the banner
   on the first-person rig (the rig is a separate model with no marker read for it), the
   cloth flutter (flipbook rate not read), the remaining effect layers (glow strips, grids,
   lens and light), and the dropped flag's tilt (the film carries no rotation for it).

## Viewer UI (open)

- Nameplates (`FollowedNameplate3d`, `model/nameplates.ts`, `serve_nameplates.go`, `internal/emblems`): unseen on screen until the lead's look (bottom-left place, text sizes vs the game card); the routes have not run against a real stored match end to end.
- 2D view: floors above the followed player are cut away entirely (players there float over
  black; draw other floors faintly), skylight patches are overexposed, the map sits under
  the header and the control bar, and there is no corner minimap yet.
- The HUD's bottom strip (score, kill feed, ammo) sits under the control bar while the bar
  shows. The player publishes its safe insets (`--bc-chrome-top`, `--bc-chrome-bottom`);
  only the HUD's shield reads them so far, the bottom strip and the 2D map's framing do not.
- Film export of a whole match with sound stayed in "Preparing" for over six minutes on
  2026-11-14 (a 52 s range without sound encodes at once). The offline mix renders the
  whole range, likely once per sound family; Cancel takes effect only once the mix ends.
  Missing: progress for the mix, or a mix that can be interrupted.
- Fullscreen could not be checked by browser automation (Chrome refused the request from
  a synthetic click); the button label and the layout inside the player are tested only
  in unit tests and by code reading.
- Home screen: Settings and Quit rows, gamepad input, live 3D backdrops.

## App window and load speed (owner's queue, 2026-11-17)

- Window shell: DONE for the menu bar, version resource, remembered placement, F11, Ctrl+R,
  the export close guard, and per-monitor DPI awareness (fix/window-dpi, 2026-11-17: go-webview2
  crashed WebView2 controller creation under any DPI-aware state with no small fix found in its
  vtable/callback code; switched the window to webview/webview_go, vendored in
  third_party/webview_go with one local change to honor the app's fixed WEBVIEW2_USER_DATA_FOLDER;
  app.manifest now declares dpiAwareness PerMonitorV2, embedded into packaged builds by
  tools/package.ps1). The switch exposed a pre-existing bug, present since the menu bar's first
  commit under either binding: `gwlWndProc` was `^uintptr(23)` (-24, not a real GWL/GWLP index),
  so the menu/close-save subclass was never actually installed — every menu click did nothing,
  and the placement was never saved on close. Fixed to `^uintptr(3)` (-4, the real
  GWL_WNDPROC/GWLP_WNDPROC), with the previously-ignored SetWindowLongPtrW/GetWindowLongPtrW
  failures now logged. Also DONE: the default window size (no remembered placement) is now the
  client area at exactly 16:9 (1600x900 DIPs scaled to the monitor's DPI, outer size via
  AdjustWindowRectExForDpi including the menu, shrunk keeping 16:9 and centered if it would not
  fit the work area), and a remembered placement now carries the DPI it was captured at, rescaled
  on restore if the target monitor's DPI differs. DONE 2026-11-17: the display name is
  Installation 08 with its icon (exe, title bar, taskbar, favicon); the exe is installation-08.exe; the repo, Go module and data folder keep the old name.
- Serve the viewer's files to the window in-process (WebView2 resource interception) instead
  of over HTTP, measured against HTTP.
- Compiled shaders: they persist across launches in the window's fixed profile with the
  webview_go window (measured 2026-11-17: `Default\GPUCache` grew 544 KB to 7.8 MB in one
  session and kept growing over two real restarts; Streets loaded in 39.5 s on the first
  launch, about 20 s on each later one). The earlier 544 KB reading came from the go-webview2
  builds and did not reproduce. Open: the first-launch Streets load in the window (39.5 s) is
  about twice Chrome's cold load; not yet explained.
- DONE: one renderer and a capped session cache (3 GB) keep the map, variant layer and
  model libraries between matches. Measured 2026-11-17: a revisited Outlook loads in 5.6 to
  7.2 s (11 s cold), a revisited Streets in 7.1 to 8.4 s (18 to 20 s cold). Open: what remains
  is per-match work, mostly transcoding this match's armor and weapon textures (322 KTX2
  transcodes on Streets) and the warmup for its players; caching decoded armor and weapon
  textures across matches is the next gain. The armor and weapon library entries count 0
  bytes against the cap.
- DONE: each map's and variant's collision index is saved beside its build on first open
  (`.bvh` sidecar) and loaded after that: Streets 71 ms instead of about 1.9 s. Still open:
  merging a map's small static pieces at build time (Streets has about 2,000).
- Update checker (GitHub releases), once the repo is public.

## Ideas for later

- Programmed camera for film export: a timeline with automation lanes for the camera, so a
  user can direct a clip the game's theater never allowed. Lanes for camera keyframes with
  easing, built-in acrobatic moves (orbits, fly-bys, whip pans), target lock and switching
  between players, overlay and filter toggles, and kill effects. The export renders that
  directed camera view. Builds on the film export and the transport bar.

## Parked until the migration is done

Visual work that waits for the migration to finish (do not restart before it): Live Fire
grass, palms, Aquarius table sides, lighting. Also parked: compressed textures and a
lower-detail map build (the map GLBs are 600 to 900 MB today, mostly texture data), and
checking whether Live Fire's three extra structures are ever visible (they add 266 MB).

## Final pass (do last, after everything above)

- English translation of every French comment, identifier, log line, test name and
  user-facing string, across `cmd/`, `internal/`, `web/` and the vendored `third_party/`
  code we changed (the upstream text itself stays as shipped). Do it last: agents keep
  adding French while they work in lifted code, so an earlier pass would not hold. Finish
  with a repo-wide search for French words and accented letters that comes back empty
  outside upstream files.
- Billboard style 2 (parallel) axes are swapped against the game's vertex program 8b9fc04d: fix is commit baba4baf on branch fix/parallel-billboard-axis, NOT merged. Needs a look at the Shock Rifle plume, Disruptor, Gravity Hammer and the Flag Spawn effect 8e0fadad (now off, gatedFlagEffectPlays) before merging. Flag items parked 2026-12-10: home haze source, skull eye glow, cloth wind, the flag's pickup reach, carrier labels, Oddball loose flight not yet seen (ledger has no ball-drop event).
