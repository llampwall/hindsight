# To do

Two lists. **Migration** is the work that still stands between this app and a full port of
the reference replay page. **After migration** is the owner's queue, in order, for work that
only makes sense once the migration is done. Parity gaps that are already tracked per mode
are in [PARITY.md](PARITY.md).

## Migration (still open)

- Film export: not checked since the UI redesign (the transport bar itself is done).
- Installer: the release package builds (`tools\package.ps1`); the installer path is unchecked.

## Oddball skull port (Jordan, 2026-12-08)

Spec: Library `oddball-effect-chain.md` section 14 items G and I. NOT SEEN.

- The skull chain is on main since 695deb53 (carried from the private branch, 2026-12-09). SEEN on 0.2.2-dev.5 (Live Fire 7d798138, 44 to 52 s, first person): bone skull in hand, blue-violet shell glow, starburst with ring, blue cast on the wall, and the screen pulse's full-frame blue dip at 0:48. Third person carry and the dropped skull NOT SEEN, because of the next item.
- Against Jordan's real first-person held frame (Recharge capture, 2026-12-08; a side by side, not a matched moment): (1) the game shows tall blue and orange flames above and behind the skull's upper half, ours thin purple wisps; (2) ours flares a bright starburst at the ring 2.6 s and 4 s after pickup, the game frame has none; (3) the game's eye sockets glow blue, ours are mostly dark; (4) ours tints the whole frame blue at the pulse; his capture has none, but it is one frame of a 0.35 s dip each second at Full Screen Effects 0, so check over a few seconds of his footage before calling it wrong.
- Ball navpoint sits ON the skull: dropped, carried in third person, and even for the carrier in first person ("0.8m" over the skull in hand). In the game the marker floats above the ball with the distance under it (Library ref `ref-dropped-vod0116-close-9715s.jpg`), and the carrier sees none. "Mode objectives" off does not remove it. Fix the anchor height and hide it for the followed carrier.
- Event finder orbit on `ball/0/drop` (7d798138, 50.6 s) shows first-person arms and a rifle in frame while the view reads Orbit / Free camera.
- First person draws the skull in hand 0.2 s before the ledger's ballPickup (51.85 s against 52.07 s) while the ground marker still reads 2.3 m.

- I, screen pulse `sefc 132b7387`: color filter and exposure flash drawn on fix/oddball-pulse (`model/oddballPulse.ts`, `replayScene3d` showScreenLayers), folded with the shield flood by the game's max/min rule; look at Jordan's settings (only the blue dip shows, every 1 s for 0.35 s) on an Oddball film in first person (Vacancy f8a8d3de or Recharge bd9df979).
- I, edge vignette `mat eff4d4d6` (Full Screen Effects / 100): not drawn. Needs the weapons build to export the layer's material tint and texture `6fed7fbe` (sRGB) like `translocator_screen.go` does, then a fullscreen quad made at load (the `TranslocatorScreenPass` shape) adding tint x lin(tex.rgb) x tex.a x alpha^2; where in the chain the game adds it is INFERRED (13.5 item 2). Invisible at Jordan's FSE 0.
- I, radial blur (Blur / 100): not drawn, and the viewer has no Blur setting yet (`screenEffects.ts` has Full Screen Effects and Exposure only; the Halo settings import would seed it from `ScreenEffectsRadialBlurMultiplier`). The model computes its length (`oddballPulse.radialBlur`); the pass's step fractions and cap are INFERRED (13.5 item 3). Invisible at Jordan's Blur 0.
- Flames 029c944c/b6946b1f too big and bright on test.83 (lead's look, 7d798138 44 s). From the data: palette 0a18016c is 2D, U = flipbook value, V = paletteAnimation (0 -> 1 over life); its V = 0 row runs dark, purple, orange, white, so the orange is the palette's, not raw texture (c8fefad4 98683624 L889). Brightness: COLOR0.rgb = record +144.rgb x record +92 x overrideColor (vertex d0874e56 L1277-1284); the Library's INFERRED reading (tint x tint2 x intensity 50-100) at exposure share 0.25 is a 40-75x unexposed scene value, a blowout in the game too, which the reference contradicts. Ask the Library to settle what record +144 and +92 hold for c8fefad4 before changing intensity.
- First-person rig cut by world geometry (seen 2026-12-09, Live Fire 7d798138, the carrier in 1st person at about 46.9 s, camera low by a ledge): the floor hides the top half of the held skull. In the game the first-person rig always draws over the world; ours depth-tests against it. Find how the game keeps the FP rig in front (separate depth range or a cleared depth) and do the same.
- Oddball starburst c18204c9 too wide (Library 13.3a): no term found off in code. Texture 90c8191f is curve 5 and loads as SRGBColorSpace (`particleDraw3d.ts:119`), alpha is base.a x vertex alpha (`:735`, `:772`) blended SrcAlpha/One (`:1407`), half side = size x scale (`:1814`), vertex alpha saturate(alpha x alpha2) (`weaponIdleEffects3dModel.ts:1307`). Open: bloom spread of the stacked core, or the glow stand-in `emissionLevel` against the game's tint x intensity; needs a look.
- Oddball FP flames, Library round 2 checks: system 1 emits by the data (rate 2 x scale A with min = max, size 0.1 x scale A on input 11, scale A = 1), the fade math uses standard depth (no log or reversed buffer), and rig scale k scales the quads with the skull. Not checked: whether the flames' camera offset should take the rig scale (`uCameraOffset` is not multiplied by k), and shape 1 drawn as a ring instead of the Library's globe.
- Oddball FP flames "tiny", explained (seen 2026-12-09 on this branch): the live readout (`__it3dEffectDebug`, idle-fp rows) gives flame half sides of 3-6 cm at rig scale 1.5 against the skull's 4-5.5 cm, as the data says. What shrinks them is the 1.0 wu color depth fade against what is behind: in Live Fire 7d798138 the first skull carry at 47.9 s, over the open gap the flames rise well above the cranium; at 48.7 s, over a wall about half a meter back, they fade to a haze. Jordan's real frame has the wall a meter or more back. No size change wanted unless a same-distance reference says otherwise.
- Oddball face shell 0330b15f (items 10-12 of oddball-materials.md 7): FP size 1 vs 3P 1.1 and the alpha map at the raw mesh UV depend on the exported 1b9b5020 constants (uDistort.y/w, uScroll); not checked against the index this round.
- Starburst core at the forehead ring still blows out on test.83; not traced this round. Leads: the arcs 00407324 at the same marker 69d15ac1, and how big the bloom spreads a core the Library puts at 0.007-0.03 wu (13.3a).
- G, forehead ring: no change made. The coat's emission (color x 9) is added inside the lit color (`armorMaterial3d.ts` and `armorMerged3d.ts`, `totalEmissiveRadiance`) and the whole frame is then multiplied by the scene exposure (`postFx3d` gameExposure pass), which is the game's `pvExposure x (lighting + emission)` (13.2); the "own exposure" stand-in the audit cites (`lighting.ts:101`) is gone (`emissionLevel` passes the force as is). If the ring still blows out on the look, the cause is elsewhere (the scene exposure level in first person, or the AO multiply on the emission color, `armor.col` after `asg.r`).

## Other open work

- Aquarius Blue Utility filtration column missing (aquarius_tour 43.6 s, film 43cbb810 42.92 s), BLOCKED (2026-12-10): it is scenario effect `091b7d6f`, placed at (10.20, -13.80, 3.33) and mirrored at (-10.21, -13.80, 3.30). System 0 is a vertical billboard beam (particle 6a30cec5, scale 0.1 x scaleY 8, intensity 35, tint 0/0.445/1). System 1 is a pulse mesh (e039265c). System 2 is the turbulent mesh column (a09b8f15, model e74ee6bc, size 1.1, intensity 10, alpha 0.25). All of it is in `level_effects.json` with its files, and the layer plays it (`theater.mjs effects`: 2 plays, 10 particles, visible). Ours shows only a faint thin strip and a spot at the base. Not settled: which system draws and how bright. Read it with the instrument (fix/level-effects-debug): at film 42.92 s eval `__it3dEffectDebug('091b7d6f')`, let a frame draw, then `JSON.stringify(window.__it3dEffectDebug('091b7d6f').systems)` (each row's `level`: path, skip reason, blending, particles in Halo axes).
- Aquarius 091b7d6f beam extent, open: our sprite path ignores the prt3 centerOffset (0, 0.5) (`quadCenterOffsetOf`, CONFIRMED in the exe) and takes the emitter particleCenterOffset (0, -0.5) into the uploaded rect as y = 2cy - 1 = -2 (`uploadedSpriteRect`), so the quad spans local y in [-2, 0] x half height (0.1 x 8): below the particle. Whether the game's local +y is world up for its billboard style (vertex program) is unchecked; read system 0's `level.mode`, `half` and `halo` first.
- Aquarius 091b7d6f system 2 (mesh column a09b8f15, model e74ee6bc) and f2866d82's system 0 shader 91ba3d00 (`not laid out`): not yet read; the instrument's `level.skipped`/`material` rows answer whether either draws; f2866d82 (base disc, z 2.79) never shows in the cost rows.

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
- Published decoder v1.10.1, what the scene still lacks (nothing is invented here): the slide stance (the same button
  as the crouch, and no component separates them on builds 1.9 to 1.13; a slide component read on an older film still
  plays), the exact pose of a stuck projectile (published as raw 16-bit integers of unproven range: the scene sits it on
  its bone, offset zero, and never reads the pose), the jump press at 30 Hz (half of the presses last one tick and are
  not seen; builds 1.11 and before keep the derived jump `jumpDerived`), and about one crouch hold in fifty on 30 Hz
  films (a one-tick hold falls between two inputs). Restored by v1.10.1: the crouch (read from the held crouch command
  on every build, at the millisecond), the responsible of a posthumous damage (no damage arc is drawn for it: the
  arc needs the attacker alive at the hit, as for any attacker without a life then), the author of a reload.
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
