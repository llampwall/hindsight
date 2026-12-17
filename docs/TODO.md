# To do

The living list of open work on Hindsight. New agents read it first.
One entry per open item, filed by topic.
A finished item is deleted in the same commit that finishes it, and the commit message names it.
Check every entry against `git log --all` before reporting it as open.
Parity gaps per game mode live in [PARITY.md](PARITY.md); known user-facing defects live in [KNOWN-ISSUES.md](KNOWN-ISSUES.md).

Last full audit: 2026-12-16, against main at 0a04345d (0.2.11).

## Who is on what

Nobody is assigned as of 2026-12-16. Add a line here when you take an item, remove it when you finish.

## First person

- Death in first person has no clear moment (outside feedback 2026-12-12). Likely cause: the followed player's body goes at the page's `deathHoldFrames` (1.4 s, `MatchViewScreen.tsx`) while the game's death camera takes 2 s to arrive (`deathCamera3d.ts`), so ours orbits an empty floor. Plan on branch `fix/death-view` (dd248276): give bodies their own lifetime in `deaths3d.ts` until at least the victim's next life, the cross and label keeping 1.4 s; the game's corpse lifetime is not in the tags (trace the exe's `GARBAGE_CATEGORY` timer).
- Weapon kill effects are not drawn. Chain (branch `fix/death-view`): customization `WeaponCores[].Themes[equipped].DeathFxPath`, then GameCMS `Inventory/Weapon/FXDeath/*.json` `FxIds[0]`, then an `effe` (for example 80fa893c at `fx_root`). Read it in `internal/haloapi/weapon.go` beside `CharmPath`, export the effects as `shield_depleted.go` does, make the pools in `Equipment3dLayer.prepareEffects`, and play at the victim's `fx_root`; the customization is today's loadout, not the match's.
- The first-person death HUD is not drawn: KILLED BY with the killer's nameplate, a RESPAWN countdown and a SPECTATING tag (`death_cam_quick.mp4`, reference `hud.death-cam`). First fix that reference's `ours` moment in `docs/references.json`, which lands on a live player on another map.
- Depth readers after the first-person depth squish (`fpDepth3d.ts`) are unchecked: GTAO should still leave out the rig, particle soft fade over the rig should be 0, and depth fog, volumetrics, god rays and atmosphere should change nothing on the rig.
- Depth of field may blur the first-person weapon as near field (`dof3d.ts:92` reads the rig at about 5 cm), and TAA may ghost it while turning (`taa3d.ts:149`, `taaMovers3d.ts`). Look at both in first person.
- `scopeLens3d.ts` and `activeCamo3d.ts` read scene depth on the rig; check the S7 hip lens and active camo on the arms in first person. Override-material passes (`shadowDepth3d.ts`) draw the rig unsquished, which matters only if a depth reader turns up wrong.
- Not squished yet: the shot effects' first-person systems such as the muzzle flash (`gameShotEffects3d.ts` pools pass no `firstPersonSquish`), and camera-mode-0 or 3 systems on first-person instances, which share the third-person pool. Give them their own squished first-person pools made at load, as `particleDraw3d` `firstPersonPool` does for the idle layer.
- First-person `relaxed` stance, low priority (`docs/research/relaxed-stance.md`): it is a script-set weapon style, and playing `any` stays right unless a matchmade mode script calls `PlayersSetWeaponRelaxed` / `unit_set_weapon_style` or the film carries `biped+0x8bc` bit 0. Check those; export the relaxed set only if one does.

## Game modes

### Oddball

Spec: Library `oddball-effect-chain.md` section 14, items G and I. Test films: Recharge 512155b9 (carrier in first person 456.3 to 462.4 s) and Live Fire 7d798138 (44 to 52 s).

- The forehead starburst `c18204c9` is far too bright in first person and hides the rest of the skull (Jordan, 2026-12-11; Oddball work was parked that day and resumes here). On Recharge 512155b9 at 461.3 to 463.3 s the view exposure reads 4.44 on every frame of the carry, and emission, size, gates and blend match the tag (audits bc2952f5, 9f58ff08). Leads: whether 4.44 is the right first-person exposure there (read `renderer.toneMappingExposure` around a carry, in and out of first person), and the core's view depth against the skull face, since its center sits on the shell's front face (`__it3dEffectDebug`, 457.0 to 462.4 s).
- First-person flames (effect `029c944c`): two readings disagree. On 2026-12-09 the live readout gave sizes as the data says and blamed the 1.0 wu color depth fade against a near wall (Live Fire 47.9 s against 48.7 s), so no size change was wanted; the lead's 2026-12-11 look still found wisps where the game's flames stand one skull tall (Library `oddball-ref/ref-fp-held-batteries-2026-12-08.jpg`). Flames and skull scale together (trace on branch `fix/oddball-fp-flame-fade`, 74576107); open is whether `uCameraOffset` in `particleDraw3d.ts` should take the rig scale. A game frame with the wall at a known distance, against ours at the same distance, settles it.
- The eye sockets do not glow blue as in the game. The source is the face shell `0330b15f` (effe bfcde6cd event 0 system 3, camera mode 1). Read through `__it3dEffectDebug` idle-fp rows whether that pool draws at all, then its alpha (`particleDraw3d.ts:1428`) and color against items 10 to 12 of Library `oddball-materials.md` 7.
- The skull reads pale in first person. The coat matches the data (bone albedo about 0.36, fae52edf), so read on the app the rig's incident light at the skull (`uLightingOnly`), the drawn albedo and the scene exposure (0.4189), and whether the additive effects or effect lights (`gldf 428fffac/4d23d43f/fdb1b0ab`) wash the bone.
- Check whether the game tints the whole frame blue on the 0.35 s pulse each second at Full Screen Effects 0, as ours does: watch several seconds of Jordan's Recharge Oddball first-person footage, not one still.
- The edge vignette (`mat eff4d4d6`, scaled by Full Screen Effects) is not drawn (`oddballPulse.ts:16-31` holds only constants). Export its tint and texture `6fed7fbe` (sRGB) in the weapons build the way `translocator_screen.go` does, then add a fullscreen quad made at load (the `TranslocatorScreenPass` shape) that adds tint times lin(tex.rgb) times tex.a times alpha squared.
- The radial blur is not drawn: `oddballPulse.ts:88` computes `radialBlur`, but `screenEffects.ts` has no Blur setting and no pass uses it. Add the setting (seeded from `ScreenEffectsRadialBlurMultiplier` by the Halo settings import) and a radial blur pass; its step fractions and cap are INFERRED (Library 13.5 item 3).
- The Oddball marker floats above the ball in the game (`ref-dropped-vod0116-close-9715s.jpg`), but the data anchor puts it on the ball (0.018 u, Library `objective-navpoint.md` 6). Find the raise: a CUI screen-space icon offset (the same open question as the pad's `ICON_OFFSET_UI` 44) or the Oddball mode script's `objectNavpointZOffset`.
- The third-person carry and the dropped skull have never been looked at (only first person has). Look at both on Live Fire 7d798138 or Recharge 512155b9 side by side with a real reference.

### Capture the Flag

Test match: 491c8ccc (Forge CTF).

- Flag Spawn home effect (`effe 8e0fadad` on `mach f075ae6a`): the 0.2.9 changelog says it plays while the flag is home, but main has it off since 2335dde3 (`levelEffects3d.ts`, `gatedFlagEffectPlays`) because the state its gate function `bd8059b5` reads is not decoded. A look at a home stand on the current build settles what ships; then make the changelog or the code match. Before turning it back on: decode that state, tint its GPU-pool systems, cover native CTF maps, and place systems 3 and 4, which drew on the floor beside the pole where the data puts them up it (branch `fix/flag-stand-glow`, c4933543).
- The flag's remaining effect layers are untraced: the white sparkle cluster at the pole and the perpendicular dot rectangle (candidates e40c5d9f on shader a884766b and 5653df7d on e2ec040c, texture fx-932de821, centered on the pole), plus any grid, lens or light layer. The cloth glows are drawn since 0.2.9.
- The banner is static: it is missing on the first-person rig (no marker read for it), has no flutter (flipbook rate unread), and the dropped flag stands upright (the film has no rotation for it).
- The flag's red and blue skull eyes have no source in its decoded chain (no system on the `fx_eye` markers `a4b518fe`). Find what attaches to `fx_eye` for the flag (`libtool where`, `exe strings`, the CTF scripts) or a runtime team color before drawing anything.
- The PICK UP FLAG prompt uses the item reach 0.75 wu (`pickupPrompt.ts:54`), but on 491c8ccc takes from the stand happen up to 0.856 wu away, so the first take never prompts. Decode the game's special-priority flag interaction reach and use it.
- Flag waypoint: the Contested and ContestedRefilling states are not read (`objectiveNavpointModel3d.ts`). Settle the inner return radius and the enemy-presence rule in `hsc*` d5752b8c, then show CONTESTED and the backward refill.
- Flag carrier navpoint label (ESCORT CARRIER c8c8e5ac, KILL f3da8575) is not drawn; read the label group offset of `nvpt 6ec0695c` first. Also unsettled: whether the game hides the flag's waypoint while it is carried (ours draws DEFEND or CAPTURE).
- Without a film return gauge the return ring uses flagResetSeconds 15; read slot 13 of the flag mode's init args, which can override it.

## Effects, weapons and map look

- `particleAt` puts the emitter aspect ratio on Y (`weaponIdleEffects3dModel.ts:1336`, `o.scaleY = scaleY * aspect`), where the game puts it on X (R = scaleX / scaleY times aspect, Library 15.2). Move it and check the sprites whose aspect is not 1.
- Billboard style 2 (parallel) has its axes swapped against the game's vertex program 8b9fc04d. The fix is baba4baf on branch `fix/parallel-billboard-axis`, not merged: look at the Shock Rifle plume, Disruptor and Gravity Hammer with it before merging.
- Muzzle flashes look incomplete (outside feedback 2026-12-12). Branch `fix/shot-distance` (3c9a37cc, weapons schema 121, not on main) asks the model for the markers of every firing system (the BR75/MA40 effect 54e44bf4 drew 2 of 4 third-person systems, the Sidekick's b45389a1 none of 3): merge it and look at a BR75, MA40 and Sidekick shot in third person against a game reference. The S7 firing effect cf6e9c21 exports no particle system, only its two lights: check `libtool effect cf6e9c21` for systems the export drops.
- Aquarius filtration column (effect `091b7d6f`, film 43cbb810 at 42.92 s) draws as a faint strip. System 0 is rising bubbles whose program matches the game's term by term (branch `fix/aquarius-beam`, 0d42083e). System 2 (mesh e74ee6bc, shader e2ec040c) exports right, so the factor left is the levl placement scale (+0x24, +0x30, +0x34) that `effets_scenario.go` does not read (branch `fix/mesh-particle-basis`, 0122e377): read it, and read `level.mesh.bounds` of system 2 in the effect instrument to see whether the mesh lies flat.
- Aquarius effect f2866d82 system 0 (the base disc at z 2.79): lay out shader 91ba3d00 and draw it.
- Dispenser grenades draw near black since 2026-11-30. Measure which of 5c4c9036 (environment 1.5 to 1) or ac3ef76b (`copyPerProbe`, `BakedLight.apply`) darkens them. The plasma grenade has no self-glow in the game data (branch `fix/plasma-grenade-glow`, 89306936): its blue is the resting effect plus reflection, so check which probe or SSR reaches the pad copy and never add emission.
- Check the dispenser grenade resting effect `e633fce7` / `efge 7405a301` (Library `livefire-look-audit.md` 3): spawn on the 0.03 sphere surface, overallInstanceScale input 6 (1 to 5), intensity 50, exposure override 0.5.
- The dispenser pad differs from `recharge_tour.mp4` 0:09: the center disc is dim, the cone casts no floor reflection, the cone reads bluer than the game's cyan, and the shell body is darker.
- Weapon pads lack the incoming-weapon hologram and the glow color per state (kit properties `previewAsHologramFull`, `itemShouldRotateFull`).
- Passive ping range: `sptp 4dd3ada2` gives 6 u for every priority. Trace whether the sweep `0x140711d60` drops objects beyond it before limiting pad outlines to that range.
- Six `weap` tags (10ffb3d4, 4d39877f, 9e3f1931, 9f7aa5a5, a0623d35, f5ad4e95) override their outline with `ostd 229d13f3` (3 to 4 u fade to 0). Name them; if any is a pad or rack item, give it that outline style.
- The native spot beam rule (89c9e321) has been seen only at the Recharge grenade pad. Look at Recharge's floor uplights (#63 `9db5e79f`) and tilted spots on other maps against references.
- The type-4 baked sun (`glb_lumieres.go` `extrasSoleilStatique`) still uses the old yaw/pitch formula (about 78 degrees off on Recharge; nothing drawn reads it). Switch it to `FaisceauNatif` in the next batch that needs a map rebuild, with `TestBakedSunDirection`, `TestBakedSunGLB` and `lighting.test.ts`.
- The map builder draws some shaders' zero-color gradient layers (47b5f7e5, 2aaf6012, 377bfad9, ff2a209d) as a plain color. Fixing it also lets the glass workaround go.
- Streets Main Street against the tour at 96 to 99 s: the game's street is wet and reflective, its night sky has clouds and a tower where ours is a flat gradient, the ODD STREET FOOD strip draws blown to white, and the ramen sign reads smaller.
- Live Fire's sky clouds read much weaker than the game's. Find the cause in the sky and cloud data.
- Map fidelity gaps, each needing a cause from the game data: terrain material-layer blending and its hole mask, cut-out materials drawn alpha-cut whatever their blend field says, the Aquarius table side color, and stronger light and shadow contrast. Live Fire grass and palms were parked on 2026-11-17 and have no commit since.
- Equipment: thruster and drop wall are built but never seen; the shroud screen has no ground band, no deploy or retract animation, and an opaque inside view.

## HUD and viewer UI

- HUD wires (`hudWires.ts`): the double line sits about 17 view px above the shield bar where the game wraps the bar's slot (Recharge 1af6fa99, first person at 4:17.5). Compare the two screens' layout boxes under 1a714eb8 from the data.
- HUD wires, still to do: check the bottom group (canvas y 1890 to 2402) against a real frame; draw the ghosts' `prop_offset_z` 90 and 180 as parallax once the CUI offset_z projection is traced; play the boot wipe #972ac2f6, zoom push #bc144244 and glitch loop #5772fef9.
- The shield bar and slot backdrop paths (`shieldLightGpu` QUAD_FRAGMENT, `shieldLightPaint`, `slotBackdrop.slotBackdropAt`) still use hi times lo; switch them to the traced `min(1 - hi, lo)` and `sat(0.999 s(...))` (Library `hud-wires.md`) with a test, and report which expectations move.
- Commando sight (`cusc 0cebbdc9`): two readings disagree on the housings #1b5b20fe/#a3f89e01. The 2026-12-09 look on `fix/scope-stretch` called them about 1.4 times too wide against `commando-scoped-game.jpg`; the later `fix/commando-sight` note says they match the game within about 4 percent. A side-by-side of the scoped view on main against that reference settles it. Separately, the four MAG/AMMO text widgets end 540 units out where the game shows about 405: trace the remaining ~135 units in the CUI text widget code.
- Sight quads drawn at bitmap size: compare the Bandit Evo sight (#593a7486) and the SPNKr hip screen (#0264833a/#533a7976) side by side with real frames. BR75 and Skewer are seen right.
- The weapon corner's place, count lift, icon offset, font sizes and `weaponGap` are still measured (`HUD_CORNER_BOX`). Decode the CUI layout solver (margins in centered and stacked containers) so they come from 26dfe4da / bd9fbb75.
- Grenade slot silhouette: check the alt-sprite export against `libtool bitmap baf9c258 -png -record N`, and settle whether equipment `eqip 10bea582`'s 0.3 alt quad doubles its glyph (its alt is its own line art, c6b7ad41 index 15).
- Grenade slot: the icon and count ink should lerp hud_wires toward bd9fbb75 #e6a7160c's tint at 0.35 (ours is the neutral ink), and the count's place in the slot should come from data. The two-box grenade popup on a pickup or switch is BLOCKED until its CUI screen is found.
- Trace in the exe widget update whether the shield screen's `prop_position_y` (row #5274dfaf 42, bar #cd9666b3 -120) is used by the layout.
- Re-derive `SHIELD_BURST_TOP_ABOVE_CENTER` (`shieldAlert.ts:99`, the no-data path) for the bar middle 112; the data puts burst quad #a06468e2's top at 120.
- The red reticle's zoomed range is INFERRED as unscoped range times magnification; confirm it from the weapon tags or the exe with libtool.
- The HUD's bottom strip (score, kill feed, ammo) and the 2D map's framing sit under the control bar while it shows. Make them read `--bc-chrome-bottom` / `--bc-chrome-top` (published by `usePlayerChromeInsets.ts`), as the shield does.
- "Back to my view" after an event click made from Orbit leaves the orbit riding the event: only `placeAround` clears `orbitObject` (`replayScene3d.ts:2221`). If wanted, give the scene host a call to drop it so the orbit returns where it was.
- Fullscreen has only unit tests (a synthetic click is refused). Check it once in the real app (F11 or a trusted input over CDP), including the button label and the in-player layout.
- The home screen lacks Settings and Quit rows, gamepad input and live 3D backdrops.

## Sound

- Other players' shots and grenades "sound close" (outside feedback 2026-12-12). Audited on branch `fix/shot-distance` (6241a334): every distance curve matches the game's attenuation; the by-ear parts are the peak anchoring of third-person shot layers and `OTHER_SHOOTER_GAIN_DB` -4 (`fireBurstSound.ts`), which 8d71ad47 (on main since 2026-12-16) drops for other players' shots (not heard; it makes them louder, so it does not explain "close"). The game's obstruction and occlusion curves (init bank ENVS) are applied to nothing.
- Reload sounds are not heard in a match yet (the level target is a guess); shell loaders (Cindershot, Heatwave, Hydra) play one step per reload whatever the shell count, and battery weapons' vent is silent.
- First-person reload: six weapons (0bf807fe, 1e180a74, 61ecbf82, 7ef26779, 851a37ac, 91e5dd74) have no first-person reload clip and keep the third-person one; heat weapons' vents play third-person events for the followed player; the swing clips exclude 8042fd3c and 42c713a2. Not heard yet.
- Footsteps play at INFERRED plant phases (left at the clip sync, right half a cycle later, `footstepPhase.ts`). Decode the locomotion loops' foot-event frames (set 000033ce, audit UNRESOLVED 4) and listen.
- Footstep scheduling in the page's sound player has not been audited for latency, seek and playback-rate changes.
- Footstep world-layer gates (manifest 27) assume team_allegiance 1 and Occlusion 0. Find what sets team_allegiance per object (libtool exe search) and whether occlusion must be computed.
- Overshield start and end events (09eec642, 40d46c8f, bank sb_007_abl_overshield) have no world twin; the bank's mono events 07eba275 and e97750be are the candidates.
- Weapon pickup plays a stand-in (event 168832f6 is a landing foley; no `weap` field names a pickup sound). Test whether the first-person ready clip is the real pickup sound (fp-sound-audit row 14).
- The melee kill confirm posts the BR75's lethal event 78a1363d as a stand-in. Read the melee damage's own desd (bipd melee `jpt!` to desd "dealt lethal hit").
- Held auto-fire tails (`lsnd` stai, for example MA40 e2b02758 to bb352ae3) are not exported; export them and check each looping weapon's player stop event.
- Plain event stems (sensor_activate, the equipment `_world` twins) play at file level. Establish their chain totals (Threat Sensor world -12 dB, player +3 dB) and carry `gainDb` in events.json.
- The VK78 first-person layer 0 (container 18a45de8) plays every shot where the game plays it once per firing episode, which needs the fire period in the manifest (same for any looping weapon's Start-once layer). Also play the looping weapons' first-person release takes (Needler 247cb1be, MA40/MA5K) and check the Fuel Rod's third-person media.
- The announcer's objective calls (flag, bomb, hill) have not been checked in real CTF, bomb and King of the Hill recordings.

## Frame rate, memory and load

- Recharge at 60 fps (Jordan, 2026-12-12: "it should be 60fps on recharge"). 0.2.11 shipped the draw-count work: about 450 to about 310 draws a frame at Recharge's fight (match 512155b9, 33 to 39 s, third person, default look settings), mostly by merging the pickup outline hulls (c177b272). The busiest fights can still drop under 60 fps; the open lead is about 3 ms of main-thread time per frame outside the scene step, to be profiled with `node tools/theater.mjs profile` on a quiet PC with the app at AboveNormal priority. Map effects cost about 4 to 5 ms; the map is 35 to 40 draws, near its floor, and a spatial cell split is ruled out (`docs/research/recharge-visibility-scope.md`).
- First play still stalls 0.3 to 1.5 s when a HUD marker kind first appears mid-play (on Live Fire 7d798138, the King of the Hill navpoint at 0:22.7 and the first enemy pings at 0:32). Warming one sample of each look (`hudWarmStage3d.ts`, on main since 2026-12-16) showed no gain when it was written; on Recharge 512155b9 with it in, the freezes in the first 35 s named canvas and scrub-mark paints, no marker element (one load, INFERRED). Next: a Chrome trace started before the open and kept under about 30 s that catches the 1.5 s GPU-idle kind.
- Switching shadows on mid-match links the shadow-depth programs of weapon charms and grenade pedestals inside a draw (556 ms and 143 ms on Live Fire). Compile their shadow-depth variants at load even when shadows start off (`shadowDepth3d.ts`, `warmup3d.ts`).
- Switching the followed player still freezes about 100 ms: `buildTracks3d` inside the footstep rebuild (`footstepSound.ts:547`) plus a followed-slot sound pass of about 90 ms.
- The footstep build costs about 660 ms on Streets 5d148965 (every life's phase clock at full rate, `footstepDrift.research.test.ts`). If it shows as a freeze when sound turns on, move it to a worker or share the body's phases.
- Revisits still redo per-match work, mostly KTX2 transcodes of the match's armor textures (322 on Streets). Cache decoded armor textures across matches, as weapon coatings already are (7921ff97).
- Try serving the viewer's files to the window through WebView2 resource interception instead of local HTTP, and compare load time from the app's load reports.
- Map files are 600 to 900 MB, mostly textures. Cut them with compressed textures (KTX2/Basis) and add a lower-detail build option for weak machines.
- Check whether Live Fire's three extra scenario structures (266 MB) are ever visible to a player; drop or thin them by a general rule if not. They may be the snowy mountains on the game's horizon.
- Surface caster cube trees reach 250 to 300 MB per match on Live Fire. A size cap thrashed and was reverted (3af1374f, fc5224cd); a cap must evict only cubes idle for many seconds.
- Hidden weapon prototypes keep 184 MB of CPU geometry after a reopen because rig and piece merges, charm copies and prepared paints read their arrays after ready. Audit those readers as was done for the map, then release the arrays.
- Reopening a match peaks at 10.5 to 11.5 GB working set and the renderer sits at 7.0 GB before collection settles. Find what survives the close.
- With another GPU app open the viewer can stall and lose its WebGL context, then reload into the same stall. Seen 2026-12-16 on released 0.2.11 and on the left-behind batch alike (Recharge 512155b9, three loads): the warm-up sat 50 to 70 s on one main-thread task, and 7 to 30 s after ready a task of 51 to 151 s ended in "WebGL context LOST", with the app at about 1% CPU and 0% GPU throughout (load reports `mxqj1fkl-5op1ts`, `mxqjdutm-r0dl7b`, `mxqjmr16-jc6fof`). Other apps held 7.7 of the card's 16 GB (a video upscaler 4.4 GB, the desktop compositor 2 GB); the viewer peaked the card at 12.3 GB. INFERRED, not shown: the other app is the cause. Next: repeat one load with that app closed; if it is the cause, the viewer should say what is wrong and stop reloading after a lost context instead of loading again.
- Released map textures (`texelRelease3d.ts`): a clone first uploaded after its image's levels left gets them back only at the next release run (ready and ready + 30 s). One uploaded later than that draws without its picture and nothing brings it back. Nothing is known to do this; `window.__it3dTexelRestores` stays 0 on Recharge.
- GPU memory candidates (rc.8/rc.9 numbers): dropping the sun shadow's `combined` 4096 map (`shadowSplit3d`) saves 128 MB but draws the 14 resting racks every frame, so measure the frame cost first; the post chain's 14 view-size targets (about 21 MB each) may be shared or narrowed; about 12 RGBA8 weapon-library flipbook strips (about 190 MB) should be BC-compressed; two 1024x3018 RGBA float data textures (47 MB each) have no known owner.

## Export and camera scripts

- Film export has not been run end to end since the UI redesign. Run a `.film` export once in the redesigned viewer and file anything broken.
- A whole-match export with sound sits in "Preparing" for minutes while the offline mix renders the whole range, and Cancel waits for the mix (`ReplayExportDialog.tsx` shows only an indeterminate pulse). Add mix progress and make the mix interruptible.
- Camera scripts (`docs/design/camera-scripts-audit.md`) still need: "Raise path" and "Add cutaway" fixes for a flagged move, "Look at" centering the subject (6), keys and range on the timeline (7), retiming a key in place (8), the export panel (9), undo (10), shot presets (11), and folding the panel while a script plays.
- Map intro flythrough (`web/src/features/match-replay/intro/`): fade lengths are not decoded, so `fade` is read but nothing fades; pending from the Library's new-decoder-manager.
- Map intro flythrough: the game's rotation noise (OSN) on the intro cameras is not decoded; no wobble is added.
- Map intro flythrough: not looked at yet on Jordan's app (Recharge: Start cut, End 5 s blend, three times, 15 s); the corner minimap stays shown during it, and players stand drawn at their spawns (the film frozen at the playback start); whether the game draws them during its flyby is OPEN with the Library.

## Decoder and match data

- Hit location is decoded (`damages[].region`, schema 155) but nothing draws it. Also settle how the engine applies the shielded headshot multiplier `jpt!` +0x84 (nonzero on 9 tags, for example Shock Rifle 7ff0849c 2.5); today it is INFERRED from its name.
- The zoom ledger names a span's weapon from the life's shots only (`serve_ledger_zooms.go:19-26`), so 32 of 251 spans on 05dfe4e9 have no type. Port `weaponInHand` to Go.
- End-of-film world weapons: the viewer hides them, but `film-decoder` still publishes a weapon held at the last keyframe as a ground item (Recharge 205e48d5 publishes 5, flight from frame 14342). Decide whether it should be published at all.
- Grenades dropped on the ground (not on a dispenser) are not tracked, so their detonations are not published (`grenade_items.go` header). Shot pad grenades have no actor because the film names no shooter.
- On Recharge 205e48d5 the `adeee6d8` Grenade row at (3.10, 5.20, 2.20) has no `SpawnKindGrenade` point in `mapvar.SpawnPoints(variant)`; the film's grenades cover it today. Find why.
- Shot doubling: match 205e48d5 has one Bandit Evo pair 34 ms apart at 283.07 s (two distinct fire records, far under the gun's 368 ms floor). Settle whether the game fired twice, and check the Purging Shock Rifle (burst 5) against `WHOLE_BURST_RECORDINGS`' cap of 3.
- Sticky blast height, low priority: in `flights3d.ts` `buildBlasts`, a Plasma or Spike with under two flight points and no published height still takes the floor cast; 0 of 156 in a sample, so unproven it happens.

## App, installer, tools and release

- On a real `hindsight-setup.exe` install (0.2.10 or later), click the uninstall form through with both the keep-films and keep-sign-in answers, and check what stays under `%LOCALAPPDATA%\infinite-theater-3d`. Its silent paths are already walked (7626a24a).
- `web/src/features/match-replay/ui/shieldBarPixels.test.ts` fails at collection when `RETICLE_SCREENS_JSON` is unset: it calls `shieldBarQuads` on a null part (about line 66). Guard it.
- A forced `WEBGL_lose_context` loss never restores and ends on the Ctrl+R message, so the host relaunch path is tested only by a real GPU-process restart. Find a way to test it.
- Last of all: translate the remaining French comments, identifiers, log lines, test names and strings in our code and changed `third_party/` code (upstream text stays; 34 files still have accented letters), then confirm a repo-wide search for French words and accents is empty outside upstream files.

## Unmerged branches

Work that never reached main, as of 2026-12-16. Each has a worktree under `.worktrees\` (or `.claude\worktrees\`) and needs a ruling: finish and merge, or delete. Counts are commits not on main.

- `feat/test-mode` (25, last commit 2026-12-08): the playable test mode, version 1 (a test session as a live match fed by input, its screen and controls). Built on the private downstream branch's history, so it needs a port to main, not a merge.
- `feat/pro-films` (20, 2026-12-09): `fetch-player` and `pro-index`, tools that download a player's matches into an archive and index it. Also built on the downstream history.
- `batch/feedback-1212` (13, 2026-12-12): the fixes from the 2026-12-12 outside feedback. On main since 2026-12-16: other players' shot level (8d71ad47, not heard) and the kept dead body with its frozen pose (f17c0fb4, 080f576d, 755e411b; seen beside the game's Theater frame `GOD RUN recharge.mp4` 338.5 s, where the body also stays; the game's Theater outline on the body is not drawn). Also on main since 2026-12-16, after a look against Jordan's Theater free-camera clip `Videos\halo\levelup\br75_camo_plasma_freecam.mp4` (match b89a996c, Recharge; doc time is video time plus about 19.6 s up to video 52 s and plus about 17.2 s after 66 s): muzzle markers (3c9a37cc), billboard style 2, the game's particle chain order, the camera-distance input and the export listener sweep. What the look showed: the BR75 flash sits at the muzzle in both (video 80.63 s, doc 97.78 s). A Plasma grenade at rest (video 14.4 s, doc 34.0 s) is a bright blue-white ball with bloom and small arcing sparks in the game; ours is a small faint glint, so the core glow is still missing. The Plasma blast (video 14.9 s, doc 34.5 s) has the same splash, tendrils and flakes; the game opens with a white flash that fills the frame, ours does not. Held on `batch/left-behind-merge`: the camo ramp (below), the damage arc (no damage taken in the clip) and the export blur subframe camera (cd1555f8, never looked at).
- `feat/labels` (4, 2026-12-10): match labels in the kept-matches list, with a filter by label.
- `fix/export-blur-pov` (2, 2026-12-12): each export blur subframe takes the camera script's camera at its own time, and the listener sweep puts the scene's mode and point of view back.
- `feat/video-capture-tools` (1, 2026-12-09): `theater.mjs autoexport`, which renders a camera script from the shell.
- `fix/parallel-billboard-axis` (1, 2026-12-10): the billboard style 2 fix named under Effects.
- `fix/rc8-null-texture-audio` (7, 2026-12-08): `theater.mjs retainers --three` and `retained --rays`, and CPU-backed reticle image caches (03e11636). Its other fixes are on main.
- `feat/skull-to-main` (5, 2026-12-08): four of the five are on main under the same subjects. Check f4c22613 (the Oddball flow and fresnel constants export) before deleting.
- Tests only: `worktree-agent-a365aec8f16773823` (two film-decoder hit measures for explosive weapons), `fix/flag-stand-fx` (48fc3594, where the Flag Spawn glows sit), `fix/oddball-fp-flame-fade` (e0a083e7, first-person flame quads).
- Findings only, already folded into this file, safe to delete: `fix/aquarius-beam`, `fix/mesh-particle-basis`, `fix/plasma-grenade-glow`, `fix/headshot-tick`, `fix/flag-stand-glow`.
- `.worktrees\onyx` (`onyx-main`): the line from before the public release, fully contained downstream. It holds three uncommitted edits (`internal/mapmesh/mapmesh.go`, `internal/weapons/index.go`, `flagBanner3d.ts`) and 66 untracked files that nobody has claimed.

The 125 local branches with commits not on main and no worktree were reviewed on 2026-12-16. 69 hold nothing main lacks. These hold work or findings that exist nowhere else on main:

- `fix/camo-ramp` (64a47882, held): a 2.0 s fade from the camo-on switch is later than the game. In Jordan's clip (match b89a996c) the ability is used at doc 84.15 s, the body turns solid cyan-white at about 84.95 s, the camo-on switch is at 85.31 s and the player is fully cloaked by about 85.95 s; with the 2.0 s ramp ours is still partly red at 86.6 s. A 2.0 s ramp that starts at the ability use would end at 86.15 s (INFERRED, timing good to about 0.2 s). Also missing against the game: the solid cyan-white flash over the whole body, the uncloak while firing (the game shows the full armor during a BR75 burst at doc 97.7 s, ours stays cloaked), and the cloaked look itself (the game is a dark see-through tint, ours a bright mirror-like warp).
- Camo activation, from Jordan's read of the game against ours on 2026-12-16 (clip `Videos\halo\levelup\br75_camo_plasma_freecam.mp4`, match b89a996c, ability use at doc 84.15 s; in his order of importance). Branch `fix/camo-activation`.
  - The game plays a white shield effect on activation: the shield outline gets much thicker and turns white, white floods the shield and covers the body, then recedes and ends at the chest about 1.6 s after the ability use. Ours has none of it and leaves a blue glow on the chest.
  - White flood and chest glow: built on `fix/camo-activation` (9925809e shield event `camo` from `effe b6c254ee` event 3; b9db1de7 keyed on the `powerup_camo` ability family; 80938ed4 hit centered at the part's `fx_root`, schema 123; the render-order fix draws the event pass after the camo overlay; 61b5154b the camo module's glows fed the wearer's `fx_camo`, off at a full cloak, seen working). The flood is `efge cae7b355`'s hit term (intensity 0 -> 50 -> 0, radius 2 -> 0 over the event, impact color `colors[3]`) plus its plasma edge (0 -> 15 -> 0); edge, flat and plasma center are 0 in the tag. cf5f83d2: its second noise (bitm `00003b45`, 1x1 a8_unorm at 1.0) was exported white where the GPU reads 0 in component 0, so the plasma term was about 0 and the pass added nothing; now (0, 0, 0, a), plasma (1 - p1)^(4..8). Flood not seen yet; `window.__it3dCamoShield` reads it. Other generators with an a8 noise changed with it (schema 124); the break, recharge and overshield looks need a look.
  - Flood timing open: the event plays at its own 1.1 s delay from the film's camo use frame (the particles' clock); the clip shows the flood at about +0.8 s from the ledger's ability use (INFERRED: the activate effect starts before the ledger's use).
  - Camo flood stand-ins: the event shell feeds shield vitality 1 and effect scales 1 (the other events' stand-ins), and its noise textures load at its first play as the other events' do.
  - `cmoe fa9b5489` (camo activate effect event 4, 1.1 s, 2 s, camo controls on input `c14aac55`) is not played: the viewer plays no `cmoe` anywhere yet; what it drives on the biped is unread.
  - Cloaked look (Jordan): ours is purely transparent with distortion, the game the same; the bright patches were the white wall behind. The slight tint is not a camo effect: see the outline line below.
  - Player outline against the game (Theater free camera, same clip, b89a996c at doc 84.6 s and 86.3 s): the game shows a team-color fill over the body and a wider line, before the camo and kept under it; ours is a thin line with no fill. Decoded and not drawn (`outline3d.ts` header, Library SOLVED.md "Player outlines"): `ostd 32f668d4` inline weight 0.1, intensity 2 (we add the line at x1), additiveness 0.5, fill occlusion +0x8c. Theater has a "Change Outlines" option, so which outline mode the clip used is not established.
  - Player fill (Jordan, CONFIRMED in Theater): the player always has a fill inside the outline, a live scanline (CRT-like) effect in the shield/team color, fine horizontal lines with bands travelling up and down, dimming and flattening the armor a little; every shield effect layers on top. Reference `P:\software\infinite-library\references\jordan\inbox\shield_fill_scanlines_theater_closeup_2026-12-16.jpg` (his outline opacity 1, thickness 0.9; defaults 1 and 1). The viewer had a fill early on, far too strong, removed. INFERRED (lead): the biped's always-on shield generator pass on shdv `a1a016e3`, its noise/plasma the scanlines, not the outline post effect. Candidates from the biped's attachments: the health pass efge `89f05d91` (effe `e38f201a`, scale A `#4cdfc14a` of shield_effects_vitality, off at a full shield in our read, so not always on) and effe `661d5f3e` (scale A `#0fe33d37`, no import), which `shield_health.go` leaves out as "not scaled by the shield": the likelier always-on one, unread.
  - Paused frames draw the cloak black: shooting paused frames one by one (`theater.mjs seek` then `shot`) drew the cloaked body solid black on 92e08cd6, while frames recorded during playback drew it correctly; a paused seek should redraw the cloak's scene copy (`activeCamo3d.ts` `CamoGrab`).
  - Ramp start: held `64a47882` (2.0 s, bipd ce809021 interpolation time 0xc28) rises from the camo-on switch; b89a996c has the switch 1.16 s after the ability use, and the game ends at about +1.6 to 1.75 s. Where the ramp starts is runtime, not in the tags (BLOCKED on an exe read of the camo amount's writer, `libtool exe xrefs`).
  - The blue swirl shows about 0.4 s later in ours than in the game (game about 0.8 s after the ability use), and reads as two tilted rings where the game is one mixed fluid volume; a missing force on the particles is a guess. Least important of the set.
  - Third-person equipment animations are not played (the hand raise on activation), so a clip cannot be lined up on the animation. The 2026-12-16 side-by-side was lined up on one BR75 burst (doc 97.68 s, video 80.45 to 80.6 s), good to about 0.2 s.
- Side-by-sides must match the game camera: `compare` takes `ours.camera` (position and target) in `docs/references.json`; the 2026-12-16 camo and plasma looks used unmatched cameras. Add the clip's moments to `docs/references.json` with solved cameras.
- `fix/damage-arc`: the damage arc placed and shaded from the game's own indicator screen, with tests. Finished, never seen.
- `fix/grenade-resting-sparks`: on main since 2026-12-16 (9a5b477c); the resting Plasma grenade is still far dimmer than the game, see the `batch/feedback-1212` line.
- `perf/gpu-step0` (also copied on `perf/gpu-check1` to `perf/gpu-check3`): the game's random order for sprite particles and a fixed 1/60 s update grid. `particleRandom3d.ts` on main says it uses a stand-in until this lands.
- `perf/lod-export`: names each LOD instance by its game identity; `docs/PERFORMANCE.md` 7.2 points at this branch as the source of the level columns for the distance-LOD plan.
- `onyx/load-grind`: two ideas from upstream pull requests that are still open: an awaited build should stop a running library build, and the GLB build buffer could spill to a temp file to cut peak memory.
- `backup/handoff-skill`: the only copy of the handoff skill in git.
- Map-look findings from before the public release (Lattice, Overlook, the Streets bar floor, shadow softness, rig light and others) are on the downstream branch's list only. Nine branches hold findings recorded on neither line: `fix/albedo-tint`, `fix/lamp-color`, `fix/lamp-budget`, `fix/blue-film`, `fix/fog-start-edge`, `fix/reticle-evo`, `fix/breaker-atlas-masks`, `onyx/exposure`, `feat/levelup-host`. Bring each still-true finding into this file before its branch is deleted.

## Ideas and parked

- Map geometry on the GPU (vertex and index buffers about 1.2 to 1.4 GB) and map material arrays at High (about 1.26 GB: BC7 1024 arrays 669 MB, BC5 245 MB, single BC7 347 MB) are the largest memory holders. Shrinking them is a quality-tier decision, not a fix; Standard already exists.

## On main, look not recorded

- Oddball carry end at the ball weapon's drop (91865563): Recharge 512155b9 at 448.3 s and 457.8 s.
- Dropped flag and loose Oddball falling through the air (96b2a4cd): a drop and a throw on a CTF and an Oddball arena match.
- CTF first-person flag pickup playing `ready_initial` (7618e6ad): a CTF film in first person.
- CTF dropped-flag ring (4cecbdc5): against the ranked CTF reference.
- CTF flag stand clamps (3d9eb557): on 491c8ccc they close at home and open while away (the closed clip end is the data's), and other Forge machines stay at rest.
- Event follow chip (2ab07d18): its place over the scene, and Marks plus Event follow fitting a 760 px transport.
- Shield bar in the visor notch (eb041fc1): a shield break against game frames.
- Pad item outline from the passive ping (90bdbac9): a grenade dispenser near and far against `game-pad.png`, and a gold power pad.
- Recharge bottom-mid rotor (2823c5b0): it and the roof fan against footage, with Map effects on; the 1x rate is INFERRED.
- Threat Sensor on the backpack between uses (dae7cb78): the place is INFERRED (`bloc 6193bc83` unread).

## Unsettled

- Served-screen tests (glow contour, track tint and opacity, fill cmask tint, shieldBarPixels middle column) were reported failing on main with `RETICLE_SCREENS_JSON` set. Run those named tests with it set to settle it.
- Decoder upstreaming: the shot aim fix was open upstream and a control-view reader (crouch, slide, jump) was next. Check the upstream film-decoder repository's pull requests.
- The first-launch Streets load in the window took 39.5 s on 2026-11-17, about twice Chrome's cold load. That predates the warm-up and load-gate rework; settle with `theater.mjs loads` on a first-launch Streets load of the current build.
- Ambience bed loops froze the view about 750 ms each after ready late in a heavy Aquarius session (0.2.0-rc.7, noted only on branch `fix/rc8-null-texture-audio`, f0c87776). Check `theater.mjs freezes` on a second-open Aquarius.
- Bandit Evo hit tick (branch `fix/headshot-tick`, 1c679d55): against the Lattice footage the game's ring was 40 units, ours 33.5 (an aim cone about 1.2 times ours). Whether main still differs is unchecked: check the capture's field of view and `reticleCones`.
