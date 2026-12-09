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

- Per-weapon accuracy, Disruptor and Cindershot (TestExploTouches M7, 2026-12-09): Disruptor hits are in damage_aftermath (source tag names it, ref1 = projectile, one shooter in the 2 s window) but the damage stream is incomplete (M9: 1142 and 534 damage_aftermath against API ShotsHit 1867 and 1796 on Outlook 05dfe4e9 and Megapolis 311499cf; direct pairing finds 274 and 396), so film accuracy cannot match the API for any weapon yet. Open: where the missing hits live (another event, or only on the recording client). M9's Disruptor projectile column reads 0 because it tests "non-player" by shooter index instead of world resolution.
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
