# Frame rate: where Hindsight stands, what was tried, what is next

One document for anyone picking up the frame-rate work (a session, a reviewer). Written 2026-12-19 by
hindsight-opus from the measurement record in [PERFORMANCE.md](PERFORMANCE.md) (sections 1 to 19) and the
retained-draw work in [RETAINED-RENDERER.md](RETAINED-RENDERER.md); revised the same day after a review with Codex
(section 6 is the joint plan Jordan asked for). Every number names where it came from and is CONFIRMED (measured)
or INFERRED (reasoned, with what would confirm it). The detail stays in the source documents.

## 0. Status (update this first)

> **RESUMED (Jordan, 2026-12-24).** The target is 120 real frames a second at 1080p, looking at least as good as the
> game. Only work that keeps the picture counts. Closed on Jordan's word: made-up (interpolated) frames, drawing the
> map every other picture, a lower drawn resolution, anything that looks worse.
> The scene draws on its own thread, and our own draw path replaced three's (RETAINED-RENDERER.md, top section). The
> card is the next limit: section 15. The sections before it are the record of how we got here.
>
> **On by default (all exact: the same picture, shown by paused-frame hash overlap):**
> - `lampRangeFirst`
> - `lampFacingFirst`
> - `pyramidBlitGate`
> - `lampShadowPacked` (docs/SHADOW-TEXEL-PACKING.md)
>
> **Off:**
> - `bakedHwProbe`: nothing measured, to delete.
> - `pyramidEvery` at 1, `pyramidPace` 'off' (`pyramidLand` is 'thread' since 2026-12-24).
> - `scopeLinear`: waits on Jordan's look.
>
> **Deferred:** the within-pair outside-GPU sensitivity flag, deleting `bakedHwProbe`, `scopeLinear`.

- **Milestone:** Round 1 done (section 9): the HUD is the winner. Round 2 done (section 10): the shield
  cover's fused exact encode (`coverPixels`) is on main, the same pixels, frame-time tail -4 to -6 ms in both
  windows; the repaint skip did not clear the rule and is deleted.
- **Found 2026-12-19 afternoon:** Rounds 1 and 2 ran on Jordan's Halo settings (UI Bloom off). With the bloom at
  its default (on), the shield's CPU bloom (`bloomOf` 647 ms, `linearLightOf` 303 ms in 5 s of the Live Fire
  recharge) halves the frame rate under the profiler (12.8 against 22.8 fps). Every window now runs on the app's
  defaults (section 7). First step of Round 3, the bloom on the shield GPU context, measured: the recharge from about 28 to 47 fps at the defaults (section 10). On by default since 2026-12-19 on Jordan's call (the CPU bloom stays as the fallback where the shield GPU context cannot run); the look is on his list below.
- **Round 3 done (section 11):** the shield screen drawn on the renderer's own context (`shieldSurface`, on by
  default): the Live Fire recharge from 44 to 51 fps to 65 to 72 at 1080p, within 1.3 ms of the HUD-frozen
  ceiling, the same picture. The HUD is no longer the limit at the recharge.
- **Round 4 (done 2026-12-20):** the joint plan below; results in section 12. Step 1 (film-bounded windows) done. Step 2's
  rebaseline done: the main thread is the limit at 1080p (half the pixels cuts GPU 2.5 to 4.6 ms and barely moves
  the frame), and one window swings by up to 8 ms of main thread from run to run. Step 3 done: `meterCull` on by
  default (the meter pass's GPU -40% Live Fire, -80% Aquarius, the metered answer identical; Aquarius fps +4.75,
  gap p95 -5.5 ms). Step 4 stopped (instanced runs: 77% fewer entries, no gain). The traces place the unplaced
  time (browser frame work about 1.6 ms, GC 0.2 ms; the swing did not recur and is not GC). Step 5: no worker
  (the camera-free evaluation is at most about 1.5 ms before its handoff). Step 7 held (the GPU is not the
  frame's limit). Step 6 stopped: the fight frame's GL calls issued leanly cost 1.0 to 1.6 ms of main thread
  against about 10 to 14 ms through three's renderer, so the cost is the script that works out each call, not
  the API, and WebGPU cannot save 3 ms. Round 4 is complete; the lever it points to is RETAINED-RENDERER.md's
  plan A with per-draw values in flat arrays (section 12), now priced before it is built (Round 5).
- **Round 5 (now, from 2026-12-20; owner hindsight-opus):** the plan below, agreed with Codex and started
  on Jordan's go. Results go in section 13. **Resume here:** the step in progress and its next action are the
  last line of this list.
  - Step 1 (the scope hitch) passed: the no-readback scope light (`scopeLinear`, 04d82c413) cuts long gaps by 3
    to 8 a window in all three aiming windows, 6/6, no regression in the fight or stress (section 13). Waiting on
    Jordan's look before it goes on by default (it is off on main).
  - Step 2: flat uniforms parked (no family has 1.5 ms of candidate work; the eligible family is 0.9 to 2.2 ms
    inclusive). Step 3: ranked, no trim built (each under 1 ms alone). Section 13.
  - The recheck is done (section 13): the CPU limits Live Fire and Recharge, the GPU limits Aquarius (pixel
    ratio 0.6 takes 7 of its 21 ms, a confounded read: the triangles and the pyramid read fell too). The control
    windows draw more than in Round 4, and the recheck did not pass `-Follow` (CONFIRMED), so its followed player
    is unknown; a changed POV is a hypothesis until matched reruns (section 13). **Round 5 is closed.**
- **Round 6 (now, from 2026-12-20; owner hindsight-opus, joint with Codex, started on Jordan's go):** 0. correct
  the records; 1. matched controls (the followed player in the record's meta, a start-of-window check in
  `frames.ps1`, `-Follow` in every control run, rerun the four control sites against Round 4's `r9`); gate: a
  verified heavy view reproduces the read and GPU pressure, else skip to 4; 2. the pyramid read as a pacing
  experiment (both arms run the whole pipeline, only one calls `getBufferSubData`); 3. split `gpu.scene` on the
  verified heavy view; 4. the CPU bundle only where a CPU limit is measured. Results go in section 14.
  **Resume here:** the step in progress is the last line of this list.
  - Step 0 done: section 13's POV and fill claims restated at what the evidence shows.
  - Step 1 done (section 14): the drift was the unset follow; the heavy Aquarius view (`aq139h`) is identified
    and reproduces the read and GPU pressure, so the gate passes.
  - Step 2 done (section 14): skipping the blocking read saves 1.35 to 3.5 ms of main thread and cuts late frames
    on the heavy view, but adds no fps alone (GPU-limited, 1.7 ms of margin); kept open as headroom.
  - Step 3 done (section 14): the map's shading is about 7 ms of the 14.5 ms scene; lamps 3.6, baked 1.9,
    layers 1.3 to 1.8 are the GPU candidates.
  - The read placed (section 14): issuing it at the frame's start or a frame later (`pyramidLand`) changes
    nothing; with a deep GPU cut stand-in (main-limited) skipping it gains about 3.5 fps in 5/6 pairs, inside
    the A/A spread. Check-in with Codex written (section 14).
  - `pyramidEvery` 2 (section 14): +5.3 fps, -1.4 ms main + HUD on the main-limited stand-in (5/6, beyond A/A);
    nothing on the heavy view (its answer already takes over two frames). Headroom, off by default, rescored
    with the GPU cut.
  - A screensaver ran on the GPU in the `lampRangeFirst` run and half the `pyramidEvery` heavy run (section 14):
    those reads are void; windows under one are now refused and dropped. Three exact levers on by default
    (`lampRangeFirst`, `lampFacingFirst`, `pyramidBlitGate`) and `bakedHwProbe` (off, fixed to the bound texture's
    filter) scored clean: the three cut GPU 1.6 ms on the heavy view and 0.85 on a lighter one, 12/12 pairs, and
    stay on; `bakedHwProbe` gains nothing (off); `pyramidEvery` 2 on top gains nothing (the view is still
    GPU-bound).
  - Packed shadow taps (`lampShadowPacked`, 58e6021a8, on): -0.6 ms GPU p50 on the heavy view, 6/6, exact.
    **PAUSED here** (see the box above).

### Round 5 plan (joint with Codex, 2026-12-20; supersedes the Round 4 plan and the check-in below)

**Superseded assumptions.** The "8 to 12 ms above the lean floor" reading of step 6 (section 12, "What it says")
is withdrawn: the replay times a different workload (trivial shaders, dummy resources, prebuilt operations, texture
updates as typed-array uploads, reads replayed on WebGL but skipped on WebGPU), and its nine largest Live Fire
upload frames (25.7 MB each, two 2382x1340 canvases, INFERRED the scope's light and cover) replayed slower than the
captured live render. The replay stays a diagnostic. Every decision is made on matched live playback with GL capture
off. "Plan A piece 5 first, with a 2 ms go" is replaced by pricing the eligible draws first (step 2): piece 1b's
eligible family was 124 to 131 draws costing 2.1 to 2.2 ms, so flat values on it can win at most about 1.5 to 1.9 ms
(INFERRED), and the roughly 4.9 ms of `setProgram` in the Round 4 profile spans every family.

**Target:** reliable 1080p60 through the heaviest first-person arena fights at today's picture and HUD timing.

**Starting point (CONFIRMED, six `r11` Live Fire B windows with `meterCull` on, `framesLib.mjs` scoring, ranges
exclude the end):**

| Live Fire 343ac86b | Intervals | Callback fps | Mean gap | Late | Script | HUD | GPU elapsed |
|---|---:|---:|---:|---:|---:|---:|---:|
| Fight [970, 1138) | 1,706 | 51.5 | 19.42 ms | 28.1% | 15.90 ms | 0.94 ms | 16.72 ms |
| Stress [1093, 1138) | 429 | 49.0 | 20.40 ms | 40.8% | 15.96 ms | 1.48 ms | 17.51 ms |

The stress window needs about 3.73 ms off its mean gap to average 60. Its script already averages under 16 ms (p95
21.3). CPU and GPU overlap and GPU elapsed can include waits, so delivery is what is judged.

**Controls (every comparison).** Start from main with the new switches off. The defaults (real 1080p buffer, FOV
104, default HUD and bloom), AboveNormal, warm shaders, the same POV, life state, playback rate and a quiet
machine. Seek paused (Live Fire to 30 s), arm before play, drain the delayed GPU queries, score by film frame. Check
the warm-up before using the early scope window. Schedule **AA, AB, BA, AB, BA, AB, BA, AA** (16 raw windows saved;
contaminated pairs flagged and repeated). CPU sampling, uniform audits, GL capture and presentation traces each run
in their own windows; profiling overhead is checked against unchanged playback.

**Decision rule** (section 6's, unchanged): a typical saving of about 1 ms of whole main thread or GPU, or a clear
cut in late frames or streaks; beyond the A/A spread in the median, better in at least five of six pairs, confirmed
in a second relevant window, controls protected. An inconclusive comparison is repeated once, then parked. Visible
changes are checked paused and moving, across seeks and in an export, against the game reference, and wait for
Jordan's sign-off.

**CPU-limited safeguard (Opus).** The stress segment's GPU elapsed (17.51 ms) already sits above the budget, so a
real CPU win can show no delivery change there. A CPU trial is scored on main-thread ms in a window shown to be
CPU-limited; the stress window must show no regression and its delivery is reported separately. A GPU-masked
segment is never the reason to throw out a CPU cut.

**1. The scope hitch.** CONFIRMED association: 19 of the fight's 27 gaps over 33.33 ms coincided with scope paints
over 5 ms (17 of 22 in `r9\lf343-exp-discard`); all 31 intervals with more than 5 ms of scope paint were late
(median paint 11.7 ms); the profile puts about 87 of 123 ms of scope paint in `getImageData`
(`reticleScreens.ts` light layer). Scope paint averages only 0.24 ms over the fight and zero in stress.
- One off-by-default measurement build: hold only the scope image (zoom, hide/show, the world and the rest of the
  HUD stay live), and per-interval attribution of the scope paint (paint, `getImageData`, encode, `putImageData`,
  upload) plus each large upload's source, size and region.
- Score [970, 990) and [935, 965) separately, then confirm on an independent aiming transition; also report the
  whole fight and stress. Per fixed interval: gaps over 33.33 ms, total paint, p95 gap, worst late streak (late
  stays 20.83 ms at 120 Hz). A repeatable drop in long gaps beyond A/A, in 5 of 6 pairs, earns a prototype.
- If reads dominate: first a small WebView probe of uploading the float16 light layer as a half-float texture and
  doing `encodeLight` in a shader (fidelity and cost). The scope is isolated from the grow-only scratch canvas it
  shares with the reticle. Premultiplication, linear math, quantization, filter order, coverage and zoom are kept;
  no pixel parity is assumed. One fallback at most (the existing GPU surface path, `hudLight3d.ts`), then stop if
  neither keeps the picture and improves delivery.

**2. Price the renderer change before building it.**
- Coverage: named `renderBufferDirect` wrappers per family (`rbdEligible`, `rbdSkinned`, ...), same draw order and
  state; check the names survive profiling. Totals per family and pass computed before the census's top-60 cut
  (`drawCensus3d.ts`), inclusive and exclusive. Timing and the uniform-change audit (hashes) in separate runs.
- One family gets a diagnostic only with 1.5 ms or more of credible candidate work: bypass only the candidate
  material work (refresh and upload of values hashed equal to last frame) in one pass, keeping geometry,
  visibility, depth, texture bindings, dynamic values and draw state live (resend what a shared program needs after
  A to B to A). No hiding. The picture may be wrong; it is diagnostic only.
- Under about 1 ms of credible saving: flat uniforms are parked. Otherwise: stock against optional 1b with
  existing setters against flat precomputed values in place (invalidation and fallback), scored net against
  stock. 1 ms or the late criterion counts; a repeatable 2 ms is a strong reason to price another family. No
  expansion without its own evidence.

**3. Recheck the limit and stop on evidence.** Read the pyramid's aggregate `readbackMs` (`mapCullPyramid3d.ts`:
issue, poll and copy, reported a frame late) first and split it only if material. Rank it against shield hit
sampling (`bodyShell3d` `skinSamples`), remaining matrix work, nameplates and effects; at most two profile-ranked
trims, about a working session each, keeping motion, hit placement and visibility. After the first confirmed CPU
win of 1 ms or more, or at round end if none, rerun the controls and the GPU check (Aquarius, Recharge first and
third person, Live Fire's shield recharge): callback fps, p50/p95/p99 gaps, late share, worst streak, missed
refreshes, main + HUD and GPU; presentation verified on a separate trace before calling 60 reliable.
- GPU limits delivery: check occupancy and process saturation, separate shading from geometry one change at a
  time; reopen the visibility trial only if controlled changes to surviving geometry explain the time.
- CPU still limits: an OffscreenCanvas worker is a later option only with headroom on both sides and overlap that
  survives state transfer, sync, HUD composition and input latency. Moving work earns no credit by itself.

**Stop** after the bounded trials, or earlier if the limiting work changes, and bring Jordan the measured gains,
the remaining gap and the next decision. No broad renderer port, worker migration or Rust rewrite in Round 5.

### Round 4 plan (joint with Codex, 2026-12-19 about 23:00 Pacific; done, kept as the record; superseded by Round 5)

**Corrections first.** The 343ac86b bar mixed workloads: the followed player's shield breaks at film frame 1114
(36.762 s) and the player dies at 1138 (37.554 s). Alive, the fight runs about 46.5 fps with main thread plus HUD 18.5 ms
and GPU 18.3 ms; after the death 60 fps. And the old `frames.ps1` started recording after `play`, a settle and a
WMI walk, so two windows of one pair began up to 2.4 s apart in film time (CONFIRMED in the script; Codex measured
the first-frame mismatch in r5 and r6). Only large effects survive that (the HUD's +15 to +29 fps after trimming
to common film time); every smaller verdict (prepass, propBatch, the merge reads) is rerun before it counts. Three
r170's WebGPURenderer was already measured slower than its WebGL renderer here (section 4), so the check-in's
"bring WebGPU forward" is withdrawn.

**Target:** 1080p60 through alive combat: the mean first, then late frames, then headroom.

**Windows (film frames from the ledger, half-open):**

| Window | Seek | Scored | Notes |
|---|---|---|---|
| Live Fire 343ac86b, first person | 30 s | fight [970, 1138), stress [1093, 1138) | post-death [1138, 1183) diagnostic only |
| Aquarius 139134df | | [25 s, 31 s) plus a second alive position | the followed player dies at frame 1000 (33.000 s) |
| Recharge 512155b9 first person | | [649 s, 655 s) | control |
| Recharge 512155b9 third person | | [640 s, 646 s) | the Spartan merge |
| Live Fire 840, the recharge | | [159 s, 166 s) | HUD regression |

Life state and point of view are checked on the running build before the first scored window.

**Schedule per comparison:** an A/A pair, six counterbalanced ABBA pairs, an A/A pair (16 windows, one load,
every trial change behind a knob). Each window: paused seek, the recorder armed with its film bound before play,
nothing slow between play and the bound, the GPU queries drained, the other-load snapshot outside the window.
Rows are scored by film segment: row i with the gap to row i + 1, both inside the segment. Profiles and traces
run in their own windows. Tools: `frames.ps1 -UntilFrame`, `frames-ab.ps1`, `frames-analyze.mjs --segment`
(section 7).

**Order, with spending gates** (a gate decides where effort goes; anything shipped still passes section 6's
whole-frame and late-frame rule):

1. The measurement fix (above; done 2026-12-19, c5df8b527 and c246ac2a3).
2. Rebaseline every window; one browser trace for the unplaced ~3 ms (21.5 ms callback interval against 18.5 ms
   of work); the GPU process's busiest thread retaken now that the main thread is faster; one pixel-ratio pair
   (fill against the rest; check first that the level pick reads distance, not pixels); the WebGPU adapter,
   device and features in WebView2.
3. Exposure, diagnostic: exposure frozen, and the meter's work kept with its output discarded against the same
   fixed exposure. Go on to a meter that reads the main pass's existing visibility flags (read-only, the same
   camera, never re-running the pyramid, never reaching the shadows) only if late frames drop 3 points or the mean
   gap 0.5 ms. Keep that only with the meter pass's GPU down 30% or more, every metered region within 0.05
   stops and the exposure trace within 0.02 stops. The cadence stays (Jordan's call). Codex's count: metered
   frames and the frames after them are 30 of 185 late callbacks in the last 45 film frames of five windows.
4. Instanced runs: collapse equal-range runs of the map batches' multi-draw entries into instanced draws. A =
   today, B = the same draws through the new lookup (its own cost), C = collapsed; A against C decides. Strong
   green: 1 ms or more on Live Fire and 1.5 ms on Aquarius. A one-map win needs a second comparable scene and no
   control regression. Both under 0.5 ms with no tail gain: stop. Codex's counts: grouping plante_2504 removes
   95.6% of its entries but 11.6% of Aquarius's nonzero scene entries; plante_1857 59.5% and 16.9% on Live Fire.
5. Main-thread look-ahead, a feasibility test first: time the pure transform and track evaluation in
   `placeAvatars` and the effects `update` apart from what reads the camera, then feed precomputed output on
   the same path and count its application and handoff. A worker only with 1.5 ms or more removable after the
   handoff, repeatable; under 0.75 ms, stop.
6. WebGPU screen: one captured set of fight frames (several changing frames, live resources, transform, texture
   and uniform updates, bundle rebuilds) replayed with trivial shaders on WebGL and on hand-written WebGPU, with
   and without bundles. A representative slice only at 50% or less of matched WebGL's main-thread time AND 3 ms
   or more saved; 50 to 75% park; above 75% stop. It cannot count three's JavaScript as recovered by itself.
7. Geometry, its own trigger: a GPU-visibility slice only if after steps 3 and 4 the alive-window GPU is still
   above 15 ms, it tracks the triangles that survive the cull, a controlled geometry change at fixed shading and
   resolution confirms it, and the GPU process is not the bottleneck. Steps 6 and 7 do not block each other; a
   broad port needs several net ms on real work and integrated playback.

**Parked:** `propBatch` (e2215b694 on `perf/frame-measure`, unmerged, still with the texture-unit defect); the
renderer in a worker and Rust; the outline mask's cull reuse (it draws players and stands, not map batches).

### Check-in, 2026-12-19 21:30 Pacific (for Jordan and Codex)

**Against the plan (section 6).** Round 1 (measure) done. Round 2's chosen branch, the HUD, done end to end:
every HUD step the plan named (drop redundant paints, then the shield texture on the scene's own context through
`setSurface`) is built, measured and on main. The materials branch was checked twice (Round 1, and again tonight
on the after-occlusion pass) and stays closed: no large mergeable group. Repeated-draw multi-draw stays held.

**On main (origin), in order:**

| Commit | Change | Measured |
|---|---|---|
| (Round 2) | shield cover fused exact encode | p95 -4 to -6 ms, same pixels |
| (Round 3 step 1) | shield bloom on the shield's GPU context | recharge about 28 to 47 fps at the defaults |
| 717f39ed0, 7fcf9e1b7, 8d8fd31e8 | the whole shield screen on the 3D context, on by default | recharge 44-51 to 65-72 fps; 343ac86b gap p95 -8.3 ms; 9 moments pixel-equal |
| 45c57cce2 | Spartan merge no longer dropped by float noise on a bone's scale | 0 fallbacks where 1 to 2 copies fell back on ~40% of frames (each ~120 draws) |

**On the branch, not on main:** `propBatch` (resting Forge props baked into BatchedMesh containers, knob off),
built by a qwen worker over four rounds; working since c39a3ae3f but worth only about 0.2 to 0.5 ms so far
(inside the A/A spread); a fifth round (shared bakes, one container per material, a faster bake) is running.
Its build also broke a material: a container's copy of a prop material plus BatchedMesh's own data textures needs
16 to 17 texture units on a 16-unit GPU (three's warning 500 times a load, the app's "Rendering error" banner;
main is clean on the same match). It stays off main until a container never exceeds the GPU's units.

**Tried tonight and rejected:** the depth prepass off (GPU +2.4 ms, worse); grouping after-occlusion draws by
program (blend order, and three re-uploads each material anyway); cheaper per-draw work (already failed three
times, section 4).

**Where the frame stands** (343ac86b 30 s, the hardest arena control, HUD fixed, section 11): 50 to 55 fps. The
main thread runs 16.7 ms a frame (draw submission 11.3 of it: about 290 scene-pass draws at about 20 us each,
plus the after-occlusion, shadow and outline passes) and the GPU 16.6 ms (the scene pass 11.7: about 4 ms map
shading, about 7 ms map geometry). Both sit at the 16.7 ms budget, so cutting one alone cannot hold 60. Every
remaining CPU cut found is 0.3 to 1 ms (props, the meter's 6% of frames, the outline mask's per-piece weapon
draws), each a few hours, and each below what the decision rule can resolve one at a time.

**The moves, with the lead's recommendation:**

1. **Recommended: bring section 6's WebGPU trial forward.** Its own entry rule ("the best WebGL path still
   spends several milliseconds submitting work") now holds: about 11 ms of the main thread is draw submission
   after every WebGL lever the plan named. The slice as specified (Aquarius's merged structure and one heavy
   batch, real compressed textures, baked light, lamps, depth, back faces, render bundles, then GPU visibility
   with indirect draws), measured against the best WebGL path in the same session. This is days, not hours.
2. Keep stacking WebGL cuts and prove them together: finish `propBatch`, the meter's draws spread over frames,
   the weapon pieces in the outline mask, then one cumulative A/B of all of them. Likely 1.5 to 2.5 ms of CPU,
   nothing on the GPU, so probably not enough at 343ac86b by itself.
3. On the GPU side in WebGL: the map's geometry (about 7 ms) through three passes (depth prepass, main, back
   faces); count the triangles that survive the multi-draw cull first, then see whether the back faces can share
   the main pass (their depth bias is per draw today).

**Questions for Codex:** do you agree the WebGPU entry rule is met, or is there a WebGL lever for draw
submission the plan has not tried (a renderer in a worker is held until a CPU workload is isolated: is draw
submission that workload)? And is 343ac86b 30 s the right bar, or should the goal read "the arena controls hold
60 except the heaviest moments"?
- **Held:** retained replay 1b (`perf/retained`, knob off, not merged); more replay families; the structure
  material table (Round 1: no large mergeable group); instanced multi-draw (the main thread holds the frame); any
  broad port.
- **Open, Jordan's:** the app renders 2380x1339 at the default Resolution (Native) on this display; 1080p is a
  setting away (section 9).
- **For Jordan to look at when convenient** (no session loads a match just for these; shots are taken while the
  app is open for other work):
  - The shield bar's bloom, now drawn on the GPU (a true Gaussian; against the old CPU bloom a mean of 0.65 levels
    in 255, at most 21, in the glow's falloff): a recharge and a full bar, with UI Bloom on.
  - The shield screen on the 3D context (`shieldSurface`, Round 3): paused shots read the same as the old path
    (section 11); a look while it animates (break, recharge, aiming, seeking, HUD opacity) and in an export.

## 1. The goal

- **1080p at 60 fps or higher, reliably, on Jordan's PC**, in the arena (4v4) maps, in first person, through the
  busiest fights, at the current picture and HUD timing. There is no 120 or 180 Hz requirement.
- On the 120 Hz display that means a new frame at least every two refreshes. Report how often a frame misses, how
  long the worst run of misses lasts, and what happened on those frames; a median alone hides the misses Jordan sees.
- The PC is not the problem: an RTX 4080 (16 GB), a 20-core CPU. It runs Halo Infinite itself at about 120 fps in 4K
  or 180 fps in 1080p (Jordan). Hindsight draws the same maps.
- 60 needs both the main thread and the GPU under 16.67 ms with headroom. From the better Live Fire session (section
  3): script 19 to 23 ms needs a 12 to 28% cut (the worst observed 31 ms, 46%); GPU elapsed 19.7 to 24.9 ms needs 15
  to 33%. The two overlap in time, and GPU elapsed time can include idle gaps, so how long the GPU is actually busy
  is not known yet.

## 2. What the app is

- A Go server (`cmd/infinite-theater-3d`) serves decoded match films and map meshes to a web viewer.
- The viewer is React plus **three.js r170's WebGLRenderer**, in **WebView2 158** (Chromium), WebGL2 through
  ANGLE on Direct3D 11, NVIDIA 621.47.
- One frame (Live Fire, first person, CONFIRMED in PERFORMANCE.md 17): **13 render passes** (the scene, a depth
  prepass, shadows, after-AO draws, AO, outline mask and line, auto exposure, bloom, SMAA, the minimap and
  others); **452 draws**, **694 `renderBufferDirect` calls**, **5,289 GL calls**, about 24,000 uniform floats; a
  scene graph of about 13,000 objects (11,000 hidden at any moment, 3,104 bones). The GL-call count wrapped
  `WebGL2RenderingContext.prototype` only: calls on the `WEBGL_multi_draw` extension object, and the D3D11 draws
  ANGLE makes from each multi-draw entry, are not in it.
- Map geometry: the game's meshes merged into a few large meshes with texture arrays per layered material
  (`layers merge`: 1,155 materials to 5, 1,311 meshes to 8 on Live Fire); repeated meshes in instanced level
  batches (`plantBatch3d`, three's BatchedMesh, one multi-draw entry per placed instance, no sorting, culled by
  `mapCull3d` writing count 0 for hidden entries); opaque surfaces with a color and an emissive map merged across
  materials by `plainBatch3d` (texture arrays plus a per-surface row texture).
- "77 plain map MeshStandardMaterial draws" (PERFORMANCE.md 17) is a `drawtime.js` family count, keyed without
  pass, program or batching state. It is not a count of separate, compatible structure materials: of 1,245 source
  materials in Live Fire's high-detail structure, only 7 are opaque without layered data (Codex's read of the map
  file). What those 77 runtime draws are is Round 1's census question.

## 3. Where it stands now

Live Fire Ranked Oddball 343ac86b, film 30 s (the first fight), first person following the same player,
1920x1080 view, pixel ratio 1, look settings at defaults, the app at AboveNormal. CONFIRMED as measured.

| Session | fps | Main thread (script) ms | of it `draw` ms | GPU ms | Source |
|---|---|---|---|---|---|
| 2026-12-18 (PC busy: other agents at about 25% of the CPU) | 28 to 32 | 27 to 31 | 20 to 21 | 20 to 22 | PERFORMANCE.md 17 |
| 2026-12-19, knob-off windows, two app sessions | 24 to 43 (mostly 34 to 43) | 19 to 31 (mostly 19 to 23) | 13.6 to 19.7 | 19.7 to 24.9 | RETAINED-RENDERER.md, piece 1 and 1b |

- **Both sides are over budget at once.** Halving either alone does not reach 60.
- **`scriptMs` undercounts the main thread.** The shield and reticle paints run outside it (`Replay3DView.tsx`'s
  frame timing); the shield readback lands inside it (`replayScene3d.ts`). In two earlier CPU captures (`ret-on`,
  `ret-on2`, piece 1 era) shield paint, reticle paint and shield readback together were 12.1% and 11.6% of the
  capture, bunched into the same 1 s bins (Codex's read of the profiles).
- **The same moment swings 30 to 40% between app sessions** (three's `renderBufferDirect` 13.6 ms a frame on 12-18,
  7.4 to 8 ms on 12-19), with other sessions' builds and agents on the PC. Compare only inside one session.
- **The numbers above are medians of a coarse sample.** `rabwin.js` read the page's published `__it3dPerf`, which
  refreshes about every 250 ms, once per rAF: a 4 s window holds about 16 distinct readings, repeated, and the
  frame and pass GPU queries alternate. Tails and missed frames were not measured.
- Older maps' state (2026-12-04, PERFORMANCE.md 1): Aquarius busiest 29.5 fps (GPU 36.8 ms), Recharge 52.4, Solitude
  44 to 56. Aquarius is the heaviest arena map on the GPU.

### The GPU frame (Live Fire, PERFORMANCE.md 17)

Scene pass 12.5 ms; AO 2.4; shadow 2.3; auto exposure 1.7; bloom 0.9; outline line 0.7; SMAA 0.3. These are timer
averages. The auto-exposure figure is not a flat cost: the meter draws a lighting-only scene at 192x108 every
250 to 350 ms (`autoExposure3d.ts`), from three's full lists, outside the main pass's culling, so it is a spike on
some frames.

On Aquarius (sections 12 and 14, paused first-person view, before culling): of the map's about 19 ms, about 10 ms is
shading (the clustered lamp loop the largest term, 1.5 to 5 ms depending on build and view; baked indirect 3; layers
2.3) and about 9.5 ms is paid with flat shading. About 6.5 to 7 ms of that is vertex work on 33 M triangles (front
faces 11.7 M, depth prepass 10.8 M, back faces 10.8 M), paid whatever is on screen. Shadows, fog and probe volumes
cost nothing measurable. These reads predate hidden-map culling (on by default since 2026-12-18) and need redoing
with it on.

### The main-thread frame (Live Fire, PERFORMANCE.md 17 and 18)

- `draw` (the 13 passes' render calls) 20 ms of 27 to 31 on 12-18; avatars 2 to 5; effects 2 to 4.
- CPU profile: three's WebGLRenderer and its math about 44% of samples (self time); native (GL calls into
  the command buffer, GC) 14 to 19%; our own code about 25% (effects update 10.6% inclusive, avatar placement
  6.3%, React 4%).
- Inside the scene pass: three's `setProgram` 51% (checks 15%, uniform setters 20 to 25%, texture units and
  binds 15%), its scene walk `projectObject` 14%, shadow-map render 11%, VAO setup 7.6%.
- Our diagnostic wrappers on `renderBufferDirect` and the GL calls (`firstDraws3d`, `lateLinks3d`, the array
  uniform cache) are about 20% of the scene pass's CPU.
- One plain material on every draw (`scene.overrideMaterial`): `draw` 20 to 13 ms, GPU 21 to 17.

## 4. What has been tried

### GPU side (from 2026-12-01)

| Change | Effect | Verdict | Where |
|---|---|---|---|
| Depth prepass, merged map and Forge layers | Aquarius scene pass 28.3 to 22-23 ms, audit +1.8 to +6 fps; Solitude 11.8 to 7.3-9.7 ms | shipped | PERFORMANCE.md 3 |
| Coarsest LOD everywhere on Aquarius (bound test) | GPU -5.7 to -7 ms, but breaks close geometry | a bound, not a fix | PERFORMANCE.md 6, 7 |
| Distance LOD: heavy meshes under 16 placements go instanced (the game's levels) | -4.4 M triangles, about -1 ms | shipped | PERFORMANCE.md 16 |
| Instanced batches with the game's level pick | draws 1,385 to about 313-384; GPU within noise | shipped | PERFORMANCE.md 11.1 |
| Lamp atlas read without an integer divide | lamp term 5 to 1.5 ms (INFERRED most of it is this change) | shipped | PERFORMANCE.md 14, 15 |
| Spatial chunks of the merged map | free camera -8 to -13 M triangles; inside a room nothing culled, +100 draws | refuted, not merged | PERFORMANCE.md 15 |
| Back faces folded into the front draw, or dropped | +15 to +24 ms (they are the partial occluder) | refuted | PERFORMANCE.md 3 |
| Hidden-map culling (instanced batches' own list, a depth-pyramid test) | Live Fire -2.3 ms scene GPU in motion; on by default since cf16f3ea9 | shipped | docs/design/hidden-map-culling.md |
| GPU particle lifecycle | no fps gain in four A/Bs | parked | PERFORMANCE.md 3 |
| Pixel ratio 0.8 / 0.75 / 0.5 | GPU -4.2 / -6.8 / -12.1 ms on Aquarius | Jordan's call (picture) | PERFORMANCE.md 8 |
| d3d11on12 ANGLE backend | worse (23 fps, loads 3 to 5x slower) | rejected | PERFORMANCE.md 3 |

### Main-thread side

| Change | Effect | Verdict | Where |
|---|---|---|---|
| Array uniform cache (`arrayUniformCache3d`) | uniform calls 2,648 to 1,144 a frame; scene CPU 12.3 to 9.8 ms | shipped | PERFORMANCE.md 11 |
| Opaque draws grouped by program (`opaqueSort3d`) | one program switch per run instead of per material | shipped | `opaqueSort3d.ts` |
| One material per object kind; BatchedMesh colorTexture fix | `getProgram` re-runs 104/s to 13/s | shipped | PERFORMANCE.md 3 |
| Plain color + emissive surfaces merged across materials (`plainBatch3d`) | 146 single draws on Streets into a few | shipped | `plainBatch3d.ts` |
| Effects: exact-only particles and sight rays, the flights world in a worker | Aquarius act 25 to 17 ms and more | shipped | PERFORMANCE.md 3, 11 |
| Shield screen: paint on a changed key (1cd68161); GPU raster with sync readback (rejected: readPixels stall); async readback (K) | ShieldScreen3d 15.4% to 6.7%; during a recharge K's frames 24 to 29 ms against 27 to 29 ms without one, the paint still 15% of the main thread | shipped (K); the paint is an open lever | PERFORMANCE.md 3, 11.1 |
| `fastDraw`: our own per-draw path for plain opaque standard draws | 2.5 of 32 us a draw saved; pixel-identical | prototype, not merged | PERFORMANCE.md 18, branch perf/fast-draw |
| `frameUniforms`: 26 shared light terms in one std140 uniform block | no gain separable from the session spread | prototype, not merged | PERFORMANCE.md 18, branch perf/frame-uniforms |
| Retained draws, piece 1: recorded map draws drawn from our own sorted list | 60 to 64 draws a frame, same picture; gain inside the noise; drawn ahead of the depth prepass first: GPU +6 ms | superseded by 1b | RETAINED-RENDERER.md |
| Retained draws, piece 1b: each recorded standard mesh replayed in place, in three's order | 124 to 131 draws a frame, 0 fallbacks, same picture. Inside the draws: replay 1.5 to 1.9 ms against three's 2.1 to 2.2 ms. Whole scene pass, each on window against the mean of its neighboring off windows: 0.055 ms faster, 0.385 faster, 0.010 slower | **no end-to-end gain shown**; held off on its branch | RETAINED-RENDERER.md, branch perf/retained |

### What the tries established

- **Per-draw state is most of three's per-draw cost for the draws JavaScript sees** (CONFIRMED). A replayed map draw
  issues 16 GL calls: about 3.5 texture changes (7 calls), 2.8 matrix uploads, 4.5 other uniforms, the draw. A lean
  test draw with less state costs 2 to 7 us (`leanfloor.js`); the 8 to 12 ms plan-A estimate built on that floor is
  withdrawn.
- **Native submission is not measured.** One multi-draw call is one GL call to us. Upstream ANGLE's D3D11 backend
  loops over the nonempty entries of a multi-draw (`Context11.cpp`); if the installed build does too, Aquarius's
  instanced batches (18,573 instances in 40 batches in an earlier census) become thousands of D3D11 draws per pass in
  the GPU process, in every pass that draws them (main, prepass, back faces, shadow, exposure, outline mask), and
  only the main pass is culled. None of that shows in our timers (INFERRED; Round 1 counts it). Live Fire's largest
  repeated node has 188 placements, so this lead is for Aquarius and maps like it.
- **Trimming three's per-draw path gains little**, and replaying more families the same way is an extrapolation:
  the "2 to 4 ms" figure is inclusive draw time and overlaps whatever batching removes. Not a basis for building.
- **Three r170's own WebGPURenderer is slower than its WebGL renderer** here (Recharge `render` 1.6x the median,
  Aquarius stalls). A hand-written WebGPU path was not measured (PERFORMANCE.md 13). Core WebGPU has no
  multi-draw-indirect, so it would not fix per-entry submission by itself.
- **No API change makes a shading term cheaper** (INFERRED). The flat-shaded vertex and raster cost is where an
  architecture change (GPU visibility, a visibility buffer) could matter.

## 5. What has not been tried

- Native submission: whether `WEBGL_multi_draw` is active, entries per pass and batch, how many are nonzero after
  culling, how many form runs of identical geometry and level, and the GPU process's time.
- The HUD's real cost per frame: paints and readbacks counted per frame, and a hold-last-image ceiling test.
- What the 77 draws are after the existing merges, grouped by everything that decides whether they can merge.
- The exposure meter's spike frames, and whether its scene can reuse visibility without changing the picture or the
  metering cadence (a cadence change is Jordan's call, TODO 3222).
- Per-frame records: frame IDs, callback gaps, GPU results matched to the frame that issued them, the actual drawing
  buffer and target sizes, missed refreshes and the longest late streak.
- Presentation timing (callback timing is a proxy) and GPU occupancy (a browser trace; GPUView if it is needed and
  elevation is granted).
- The back faces and prepass read after culling, at both the room view and the busiest fight.
- A hand-written WebGPU slice, a newer three.js, the renderer in a worker: held (section 6).

## 6. The plan (joint, 2026-12-19)

Measure native draw submission and HUD stalls in one measurement build, count the residual materials beside them,
then choose one prototype from the results. Retained replay 1b stays off on its branch; more replay families, the
material table and any broad port are held.

### Round 1: one measurement build

Shared main build, every new diagnostic off by default. Coordinate a quiet window with the other sessions; app at
AboveNormal; look settings at defaults; record the build, WebView, adapter, view size, drawing buffer, main targets
and HUD sizes. Warm up before comparing; report cold starts and new shader links separately.

| Replay | Purpose |
|---|---|
| Live Fire 343ac86b, seek 30 s, the original first-person follow target | Fresh baseline for the original moving fight |
| Live Fire 84057a7d, 158 to 166 s, plus a quiet interval | A known shield recharge and its recovery |
| Aquarius 139134df, 22 to 32 s, plus a genuinely different camera location | Repeated geometry. The 25.5 s and 28.9 s views are within 1.5 m of each other: not two views |
| Recharge 512155b9, 649 s | Regression guard on a map the cull did little for |

1. **Record individual frames.** Per frame: ID, replay time, callback gap, script time, HUD paint time (outside
   script), shield readback time (inside script, never added twice), exposure events, CPU per pass, and GPU results
   matched to the frame that issued them (frame and pass queries alternate: leave missing values blank). Raw times
   saved locally; the published 250 ms snapshot is too coarse.
2. **Separate delivery from attribution.** Instrumentation on against off, to know its cost. A short browser trace
   for CPU work and queue gaps; GPUView if timing stays ambiguous and elevation is available, otherwise record the
   limit. Label callback timing as a proxy wherever presentation data is missing.
3. **Count apart from timing.** Is the multi-draw extension active (count calls on the extension object, or the
   fallback's single draws)? Per pass and batch: total entries, nonzero after culling, consecutive runs of identical
   geometry and level, runs that also have consecutive instance IDs, and the reduction safe reordering would allow.
   Separately, the residual materials grouped by pass, program, texture layout, sampler, clipping, stencil, blend and
   order; price the largest compatible group.
4. **HUD ceiling.** Hold the last completed shield and reticle images while replay, input and compositing go on;
   skip new paints and their readbacks safely. Compare with normal playback; count paints, retries and distinct
   completed rasters. A frozen HUD is a diagnostic only.

### Round 2: choose one prototype

Start with the change most likely to prevent a visible miss: if the HUD hold consistently shortens stalls it goes
first even with a flat median. Otherwise the largest repeatable cost the experiment can actually remove.

- **Repeated draws dominate:** three r170 already calls instanced multi-draw (`renderMultiDrawInstances`,
  `multiDrawElementsInstancedWEBGL`) when a BatchedMesh carries `_multiDrawInstances`; the batching shader reads
  `getIndirectIndex(gl_DrawID)`, so the counts cannot just be flipped. On one heavy Aquarius batch at a fixed pose,
  with the same visible instance order, geometry, levels, triangles and depth behavior:
  - A: the current path (what users pay today).
  - B: the new lookup (draw base plus `gl_InstanceID`), one instance per visible entry: the cost of the layout,
    shader and list preparation.
  - C: the same lookup with consecutive equal ranges grouped. B against C isolates grouping; A against C decides.
  The depth and back-face siblings share the starts and the indirect texture by reference
  (`depthPrepass3d.ts:109-116`): affected passes get one consistent list, binding and shader; shadows, exposure,
  probes and other cameras keep the original data. One shader path for every view (identity table elsewhere) so no
  program variant appears at runtime; warm everything before timing; the original path when the extension is
  absent. Moving playback only if enough work goes away, charging list rebuilds, uploads and shader overhead to C;
  check motion, visibility changes, seeks, shadows and cutouts. If the moving result disappears, stop.
- **HUD dominates:** reuse a completed raster's conversion and drop redundant paints first; then, if justified, a
  shield texture in the scene's own context through `HudLightPass.setSurface`. Check break, recharge, aiming,
  seeking, opacity and export.
- **Materials:** if a large, expensive group misses `plainBatch3d` for a fixable reason, widen that path for that
  group. Stop if the residual draws need different state or order.
- **Exposure:** compare metered and ordinary frames; conservative reuse only if brightness, metering cadence and
  adaptation through motion are preserved.
- **Sustained GPU work:** remeasure the dominant pass with culling on; separate shading from geometry with the
  `mapFlat`, `mapLamps`, `mapBaked` and `mapLayers` switches; control visibility when testing the depth prepass and
  back faces and keep their occlusion; if post-processing dominates, isolate its costliest pass. If CPU work
  dominates instead, sample the remaining busy intervals before choosing.

### Decision rule

- Six paired comparisons with the order balanced, plus unchanged A/A repeats for the noise. Same seek, follow
  target, playback speed, warm-up and sample length per pair. A pair hit by a late shader link is thrown out, rerun,
  and the stall recorded separately. Raw windows saved. Report median, p95, p99, missed refreshes and the longest
  late streak.
- A substantial change needs a typical paired saving of about **1 ms on the whole main-thread or GPU frame**, or a
  clear cut in late frames or streaks: a median improvement beyond the A/A spread, the same direction in at least 5
  of 6 pairs, and confirmation in a second relevant window, with no meaningful regression on the controls. One repeat
  for an inconclusive result, then park it. A practical investment rule, not a statistical guarantee.
- Paused parity and playback in motion against the baseline. A visible change goes through the live game-reference
  compare and Jordan's look. Resolution, fidelity and exposure cadence stay at their defaults. After each accepted
  change, rerun the original control in the same build for the cumulative effect.
- "GL calls down 10x" or any other mechanism count is a check that the change did what it meant to, not a success
  criterion.

### When WebGPU earns a trial

A narrow WebGPU renderer, only if the best WebGL path still spends several milliseconds submitting work or processing
geometry that GPU visibility could avoid. If shading dominates, optimize the shading first. The slice: Aquarius's
merged structure and one heavy batch, real compressed textures (check `texture-compression-bc` and the WebView's
adapter), baked light, lamps, depth, back faces, the same moving camera path from a film. Compared with the best
matched WebGL path in the same session: equal work first, then render bundles, then compute visibility with indirect
draws, each recorded on its own. Several net milliseconds on the real workload and an integrated playback check
before any broad shader port; no frame speedup extrapolated from the slice. Rust or a worker only after a CPU
workload whose savings would survive the handoff is isolated.

## 7. How to measure

- Section 6's decision rule governs every A/B. Arena matches only; app tree at AboveNormal
  (`theater.mjs install --priority above`, `theater.mjs priority above`); `window.__it3dPerfOn = true` for the GPU
  timers; tell the other sessions before a timing window; close the app you open; dist holds main's build.
- **Settings: the app's own defaults, enforced.** `node tools/theater.mjs defaults on` (before the first window)
  backs up the stored settings, clears them, sets only Resolution 1080p and FOV 104 (the most common player
  setting, Jordan 2026-12-19; the app's own default 108 is the owner's), skips the player's Halo files for the page
  session, reloads and reopens the match; `defaults off` (or any app restart) restores them. `frames.ps1` refuses
  to record unless `theater.mjs defaults` passes. Rounds 1 and 2 ran on Jordan's own settings: native resolution
  until his 1080p note, and his Halo files throughout (UI Bloom OFF, FOV 108, HUD Opacity 170), so they never ran
  the shield bloom, which is on by default (section 10, "UI Bloom"). Their deltas hold for the code they measured;
  their absolute costs are not the default app's.
- Round 1's instruments (all off by default, `perf/frame-measure`):
  - `window.__it3dFrames` (`frameRecord3d.ts`): `start(frames)`, `stop()`, `json()`. One raw row per drawn frame:
    callback gap, script, render, readback (inside script), HUD shield / reticle / scope paint time and counts
    (outside script), metered, film tick, a shader link, draws, drawing buffer, and the GPU frame or pass times
    written back to the frame that issued them (the two timers alternate frames). `meta` holds the adapter, the
    drawing buffer, the composer targets, every canvas's size and the knobs.
  - `tools/perf-probes/frames.ps1` (one window: pause, follow, view, seek, variant, the other-load snapshot, the
    record armed BEFORE play to end at film frame `-UntilFrame` (draining the late GPU results), play, a status
    poll until the record is done, then the second snapshot and the saves; `-TimeoutS` aborts a stalled window),
    `frames-ab.ps1` (an A/A pair first, the ABBA pairs, an A/A pair last, every window bounded by the same film
    frame), `frames-analyze.mjs` (scores per film segment, `--segment name:from:until`: a row is scored when it and
    its successor are both inside the segment, taking the gap until the next frame as the cost of its work; per
    segment: fps, gap p50/p95/p99, late share, main+hud, GPU, the metered split; per pair: deltas, the direction
    count, the A/A spread). Callback gaps are a proxy for presentation.
  - `window.__it3dPerfToggles.hudHold = true`: the shield, reticle and scope keep their last completed paint
    (diagnostic only; the HUD freezes).
  - `window.__it3dPerfToggles.exposureFreeze = true` and `exposureDiscard = true` (diagnostic only): the
    picture's exposure holds at the value captured when the knob turns on; freeze stops the meter entirely,
    discard keeps the meter running and never shows its answer (Round 4 step 3).
  - `window.__it3dMultiDrawCensus = true`: the next frame's multi-draw calls per pass and batch, into
    `__it3dMultiDrawCensusResult`: whether the extension is active, entries, nonzero, runs of equal ranges, runs
    with consecutive instance ids, distinct ranges, the call's time, and whether the meter drew that frame.
  - `window.__it3dDrawCensusMerge = true` with `window.__it3dDrawCensus = true`: the flag census also groups every
    draw by merge key (pass, material type, program, render state, mesh kind, attribute layout, each map's
    layout) with the group's draw time and why its meshes are not plain-batch candidates (`plainRejection`), in
    the result's `merge`.
- Picture: paused shots alternating off and on, every pair's PSNR (`tools/perf-probes/rpix3.ps1`); the first shot
  after a seek is still settling.
- Older probes (`tools/perf-probes/`): `drawtime.js` (every `renderBufferDirect` by family, no pass key),
  `eligtime.js`, `blockgl.js`, `glcount.js` (prototype GL calls only, not extension calls), `calls.js`,
  `leanfloor.js`, `uploadbench.js`, `rab.ps1` with `rabwin.js` (samples the 250 ms snapshot: superseded by the
  per-frame record for timing). Run through `node tools/theater.mjs eval "<script>"`.
- Profiles: `theater.mjs profile <s> <out.cpuprofile>` on an unminified build (`IT3D_PERF_BUILD=1` for
  `tools/package.ps1`).

## 8. Where things are

- Measurement record: [PERFORMANCE.md](PERFORMANCE.md) (sections 17 to 19 for the last round).
- Retained renderer record: [RETAINED-RENDERER.md](RETAINED-RENDERER.md).
- Branches: `perf/frame-measure` (Round 1); held, not merged: `perf/retained` (the replay, the build-time three
  patch), `perf/fast-draw`, `perf/frame-uniforms`.
- Code: `perfToggles3d.ts` (knobs, `window.__it3dPerfToggles`), `ui/ReplayCadence3d.tsx` (publishes
  `window.__it3dPerf`), `Replay3DView.tsx` (frame timing), `mapCull3d.ts`, `plantBatch3d.ts`, `plainBatch3d.ts`,
  `depthPrepass3d.ts`, `autoExposure3d.ts`, `hudLight3d.ts`, `drawCensus3d.ts`.

## 9. Round 1 results (2026-12-19, 06:07 to 06:40 Pacific)

Build: main 51c69cd99 (the measurement build), packaged, installed as dist, app tree at AboveNormal, look settings
at defaults, first person, GPU timers on (`__it3dPerfOn`). Raw windows (one JSON each, with `.load.txt` and
`.links.txt`) and `summary.json` per folder are in the session scratchpad `r1\` (local, not checked in).

**The drawing buffer was not 1080p.** The window sits on a 5120x2160 display at 150% scaling (120 Hz): the view is
1587x893 CSS pixels at device pixel ratio 1.5, so the app draws 2380x1339 (3.19 M pixels, 1.54x 1080p) at the
default Resolution setting (Native). Earlier rounds assumed 1920x1080 at pixel ratio 1. Every A/B below forces a
1920x1080 buffer with the console's `pixelRatio` knob (1080 / view height, the same ratio as the Resolution
setting's 1080p, `resolutionPixelRatio`; the knob does not write the saved setting). The HUD canvases stay at the
screen's 1.5 ratio either way (2381x1340). One reference window at Native: Live Fire 343ac86b 30 s, 35.2 fps, GPU
p50 20.6 ms, script p50 21.0 ms.

**Machine load.** The first HUD A/B on Live Fire ran while FreeFileSync was copying a backup (Jordan paused it at
about 06:20); it read about 6 fps lower on both sides and is not used. From then on every window records the CPU
of processes outside the app's tree (`.load.txt`); the reruns read 0.5 to 0.9 cores of other load (terminal
multiplexers, the AllMind backend, this session's own tools). Aquarius's baseline window read 1.46 cores (an
Electron app and a BackgroundDownload process) and is marked confounded. A screen saver was running during the
Recharge windows.

### HUD hold (`hudHold`), six ABBA pairs plus two A/A pairs, 6 s windows

| Window | fps, HUD painted | fps, HUD held | Late frames (gap over 2 refreshes), median pair delta (A/A spread) | Gap p95 | Main thread incl. HUD, p50 / p95 | Script p50 | Pairs in favor |
|---|---|---|---|---|---|---|---|
| Live Fire 343ac86b, 30 s (quiet rerun) | 42.5 to 48.4 | 50.0 to 55.2 | -24.9 points (7.3) | -12.8 ms (1.7) | -0.8 (0.6) / -11.2 ms (1.0) | -0.6 (0.6) | 6/6 on late, p95, streak |
| Live Fire 84057a7d, 159 s (shield recharge, the player who scored the 159.5 s kill) | 44.5 to 54.0 | 64.2 to 72.6 | -44.8 points (9.2) | -12.7 ms (1.5) | -5.2 (2.0) / -12.0 ms (1.1) | -1.3 (1.1) | 6/6 on all but script (5/6) |
| Recharge 512155b9, 649 s (one pair, indicative) | 45.7 | 62.3 | 46.6% to 5.7% | 35.4 to 21.4 ms | 17.3 to 13.2 ms p50 | 15.7 to 13.2 | 1/1 |

GPU p50 moved by 0.1 to 0.3 ms (inside the A/A spread). CONFIRMED: on both Live Fire windows the HUD hold clears the
decision rule (beyond the A/A spread, 5 of 6 or better, confirmed in a second window). With the HUD held, the
recharge window holds 60 fps at 1080p (0.2 to 5% late frames).

**Why, from the record's counts** (Live Fire 343ac86b, a 242-frame window): the shield screen was asked to paint 289
times; 3 paints completed, 118 were full paints whose GPU raster was behind (`takeShieldRasterBehind`), painted and
thrown away, then painted again the next frame, and the rest returned at the key check (0.3 ms). A full paint costs
about 11 ms (p95 11.4). While the bar animates, the readback never catches the inputs, so the screen does an 11 ms
paint on about half of all frames and almost never keeps one (CONFIRMED counts; the reason the readback never
catches up is INFERRED from `ShieldScreen3d`'s retry rule). The reticle painted about 100 times in the same window
at about 0.4 ms each.

### Delivery against the main thread and the GPU (Live Fire 343ac86b, 1080p)

- The renderer's main thread ran 4,969 ms of CPU in 5 s (99% busy); the GPU process's busiest thread 2,688 ms
  (54%), its next 1,234 ms. Aquarius 25 s: renderer 4,516 ms (90%), GPU process 3,250 ms (65%). CONFIRMED per-thread
  CPU; INFERRED that the main thread holds the frame (no trace taken: no elevated GPUView, no Chrome trace this round).
- GPU per frame at 1080p: Live Fire p50 about 16 ms; Aquarius 17.3 ms (scene pass 13.2). Below the main thread's
  frame time on both.
- The recorder's own cost: three alternations of a plain rAF probe with the record off and on read 41.7 / 41.4,
  37.5 / 40.9, 46.4 / 45.8 fps: inside the noise.

### Multi-draw census (one frame each, `__it3dMultiDrawCensus`)

| Map | Extension | Scene-pass entries | Nonzero after the cull | Runs of equal ranges | Runs with consecutive ids | Distinct ranges |
|---|---|---|---|---|---|---|
| Live Fire 343ac86b, 30 s (6 frames) | active | 28,580 to 28,640 | 2,900 to 8,600 | 1,530 to 3,290 | 2,030 to 4,480 (all passes) | 1,480 to 2,670 |
| Aquarius 139134df, 25 s (8 frames) | active | 54,000 | 8,900 to 34,600 | 2,400 to 6,500 | 3,370 to 8,240 (all passes) | 2,230 to 5,650 |
| Recharge 512155b9, 649 s | active | 8,405 (all passes) | 1,423 | 807 | | |

The call itself costs under 0.2 ms of main thread a frame. No census frame caught a shadow update or a meter frame.
Grouping equal ranges would cut Aquarius's submitted entries 3 to 5 times; whether that matters depends on ANGLE's
per-entry cost in the GPU process, whose busiest thread had headroom (65%). Not the first lever: the main thread
holds the frame on both maps.

### Exposure meter

Aquarius 25 s, 19 metered frames in a 6 s window: the meter's own pass took 12.8 ms of GPU (median) on its
frames. CONFIRMED a spike every 250 to 350 ms, not a flat 1.7 ms.

### Residual materials (`__it3dDrawCensusMerge`)

The costliest mergeable groups are small. Live Fire: 46 instanced plant draws (0.9 ms on the census frame, which
the wrapper inflates), 23 structure draws with no color map (0.3 ms), every other group 0.3 ms or less. Aquarius
and Recharge: no group above 0.5 ms. No large compatible group misses `plainBatch3d`: the material table is not a
lever (CONFIRMED for these three moments).

### Decision

The HUD goes first (section 6's rule: it shortens stalls, confirmed in two windows). Round 2: stop the shield
screen's thrown-away paints without changing what it draws; then measure it with the same A/B against the HUD
hold as the ceiling.

## 10. Round 2 (2026-12-19, from 06:40 Pacific), branch `perf/frame-measure`

**`shieldRepaintSkip` (ad2e41ba6, off by default): no winner.** On, the shield screen skips a repaint whose key
and landed GPU rasters are both those of its last paint (the same pixels), and the frame start polls the fences.
Live Fire 84057a7d 159 s, 1080p buffer, six ABBA pairs plus two A/A: HUD time 5.0 to 3.4 ms a frame (117 to 163
skips a window), but script p50 +1.4 ms (worse in 5 of 6 pairs), late frames -5 points median (4 of 6, A/A spread
21 points), gap p95 -1.4 ms (4 of 6). Fails the decision rule. A raster of the current inputs completed once a
window either way: during a recharge the key changes every frame (it holds the state's age), so the paint is
never caught up and the skip only removes the same-frame duplicates. Kept off; not proposed.

**Where the paint's time goes** (CONFIRMED, `theater.mjs profile 5`, unminified build of 9b3e9138c, the same moment,
32 fps): the shield paint is 29% of the main thread (1,617 ms in 5 s, about 10 ms a frame). Self time inside it:
`srgb8` 488 ms (8.8%, a pow per channel per pixel of the bar's covering layer, `barFromData`), the landing's
`getBufferSubData` 205 ms, `barFromData`'s loop 177 ms, `splitCoverLight` 158 ms, `texSubImage2D` 142 ms (the
HUD light pass's canvas uploads), `encodeLightRgb` 114 ms, `drawImage` 78 ms, `putImageData` 61 ms. Raw profile:
scratchpad `r2\lf840-recharge.cpuprofile`.

The same profile by subtree: `barFromData` is 1,023 ms of the paint's 1,610 (64%): `srgb8` 473, `shieldBarQuads`
150, `splitCoverLight` 143, its own loop about 200. The rest: `encodeLightRgb` 114, the warp's upload 108, the light
pass 85, `healthFromData` 58.

**`shieldFastEncode`, first cut (5db74648c): not confirmed.** A binary search of `srgb8`'s own steps behind a
knob (an indirect call per channel): Live Fire 84057a7d gap p95 -5.3 ms 6 of 6, but 343ac86b 3 of 6 on every tail
metric.

**`coverPixels` and the bucketed `srgb8Steps` (53e91213f): the winner, now the only path.** One pass does the
split and the encode (no color array, clear pixels written at once, a direct call), and `srgb8Steps` reads its
level from the input's float32 bucket (2^-9 relative width, at most one step) and checks the one step. A
bar-sized raster: 22.5 to 7.5 ms in Node. Exact: `shieldCoverPixels.test.ts` (50k adversarial pixels: bytes,
light and flags against `splitCoverLight` plus `srgb8`) and `srgb8.test.ts` (every bucket edge and step), and in
the app the shield screen's canvas hashed the same with it on and off at 161.2, 162, 164, 165.5 (recharging 48%),
166.5 (97%) and 167.5 s (full), off/on/off/on each. A/B at a 1080p buffer, six ABBA pairs plus two A/A:

| Window | Gap p95 (A/A spread) | Main thread p95 (spread) | Late frames (spread) | Worst streak (spread) |
|---|---|---|---|---|
| Live Fire 84057a7d 159 s | -6.0 ms, 6/6 (2.8) | -6.0 ms, 6/6 (2.6) | -9.3 points, 5/6 (9.1) | -48, 6/6 (51) |
| Live Fire 343ac86b 30 s | -3.7 ms, 6/6 (2.3) | -3.5 ms, 5/6 (2.9) | -8.8 points, 4/6 (21) | -44, 4/6 (36) |

The tail clears the rule in both windows; the medians and the late share move the same way but sit inside the
noise. No picture change, so no look is needed; the knob was removed (and `shieldRepaintSkip` deleted).

**What this says.** The HUD hold's ceiling is large (late frames -45 points at the recharge); the encode took
the worst frames down by 4 to 6 ms and the rest of the paint is still there.

**On top of the fused encode (branch build 1aea6d8e1, two knobs, both off by default):**

| Knob | Live Fire 84057a7d 159 s | Live Fire 343ac86b 30 s | Verdict |
|---|---|---|---|
| `shieldReuseRaster` (a paint that gets the same landed arrays as the last takes its converted bar) | gap p95 -4.4 ms 6/6 (spread 0.6), main thread p95 -4.0 6/6 (0.2), script p50 -0.8 6/6 (1.0) | 3/6 on every tail metric | not confirmed |
| `shieldRepaintSkip`, second version (the skipped paint polls the fences itself) | late frames -20.1 points 5/6 (spread 9.6), gap p95 -4.3 6/6 (3.6), script p50 -1.0 6/6 (0.3) | script p50 -1.8 5/6 (1.1), late -15.8 4/6 (10.1), gap p95 -1.5 6/6 (6.4), 11 of 16 windows under 1.1 to 2.4 cores of other load; quiet rerun: late +3.9 points 0/6 better (spread 5.7), GPU p50 +0.32 ms 0/6 (0.24), gap p95 -4.3 4/6 (5.0) | not confirmed |

Both knobs reverted (the branch's code is main 9e57e9afc again).

**The 3D frame without the HUD.** Under the HUD hold, Live Fire 343ac86b 30 s ran 50 to 55 fps with script p50
15.9 to 17.1 ms (Round 1's B windows): the 3D frame's own main thread misses 60 there whatever the HUD does. The
recharge profile (unminified, 160 frames in 5 s) by subtree: the frame's `render` 2,854 ms (about 18 ms a frame
with the profiler on), of it `cutMap` 1,841 (`composer.render` 1,619, `scenePass.render` 1,214, three's
`renderObjects` 730, `renderBufferDirect` 608, `setProgram` 465, `projectObject` 146, the shadow map 131),
`placeAvatars` 321, the frame's `update` 275, `landShieldReadbacks` 208 (`getBufferSubData` 175, the shield's
float readback), `updateVisibleMatrices` 97. The census at 343ac86b: 465 scene-pass draws, 79 program switches.

**Browser traces at the recharge** (main 9e57e9afc unminified, Live Fire 84057a7d 159 s, 1080p, 5 s each; CONFIRMED,
`theater.mjs trace`, scratchpad `r3\`): the renderer's main thread is 99 to 100% busy in both; the GPU process's
main thread 56% with the HUD painting and 63% with it held (more frames). The frame is held on the main thread.
With the HUD held, script went from 24.5 to 19.8 ms a frame under the trace (37.6 to 46.2 fps). The renderer's
second-busiest thread, unnamed in Round 1, is the Realtime AudioWorklet thread (22 to 31%); a DedicatedWorker ran
4% (`HandlePostMessage`). A profile of Live Fire 343ac86b 30 s with the HUD held puts three's `setProgram` at 1,174
ms inclusive in 5 s (texture uniforms 180, `getProgram` 97, `refreshMaterialUniforms` 89), the frame's effects
`update` 803 (`drawProjectileGame` 165), `placeAvatars` 617, and caught one 758 ms frame. The paint's cost is
its shape: during a recharge or a break the bar's key changes every frame, and each paint takes a GPU raster,
reads it back as float32 (`getBufferSubData`), converts it on the CPU (`splitCoverLight`, the encode, an
ImageData, a canvas), then the HUD light pass uploads that canvas and the full-view light canvas back to the GPU
(`texSubImage2D`). `HudLightPass.setSurface` already takes a GPU-drawn surface (a render target, no canvas, no
readback).

**Next (Round 3, needs a look):** draw the shield bar's covering layer and light into a render target on the
renderer's own context and hand it to `setSurface`, so a recharge frame does no readback, no CPU conversion and
no upload. It moves the bar from one paint path to another, so it follows the visual loop: a side-by-side against
a game reference of the recharge and Jordan's look before any default changes. Measure it against `hudHold` as
the ceiling with the same two windows.

### UI Bloom: the measurements ran without it (found 2026-12-19, about 14:30 Pacific)

Jordan's app takes his Halo settings files as its defaults (`haloSettings.ts`), and his UI Bloom is off, so
Rounds 1 and 2 never ran the shield bar's bloom, which the game and the app have on by default
(`UI_BLOOM_DEFAULT`). Profiles of the Live Fire recharge (84057a7d 159 s, 1080p, unminified main, 5 s each;
CONFIRMED, scratchpad `r3\lf840-bloom-*.cpuprofile`): with his setting 22.8 fps, the shield paint 400 ms; with
UI Bloom on 12.8 fps, the shield paint 1,168 ms, of which `bloomOf` 647 (its 2D-canvas shrink-and-upscale
blurs) and `linearLightOf` 303 (`getImageData` and a pow per channel per pixel, 477 ms self). Both run every
recharge frame: the bloom's source is a new canvas each paint, so its cache never hits.

**Pair-table decode (`shieldLightLut`, b031c8ad1, off by default):** the same values as the pow loop (all 65,536
byte pairs, bit for bit). UI Bloom on, six ABBA pairs plus two A/A in each window, both windows CONFOUNDED
(1.2 to 1.4 cores of other load): main thread p50 -2.1 ms (6/6, A/A spread 2.5) and gap p50 -2.6 (6/6, spread
2.3) at 84057a7d; main p50 -1.0 (6/6, spread 2.1) at 343ac86b. Inside or at the spread: not confirmed, and
superseded by the GPU bloom below.

**Next:** the bloom on the shield GPU context (`shieldLightGpu`): the same curve, three blurs (a true Gaussian at
each layer's sd, the stand-in's stated intent, `blurByScale`), the weighted sum clamped at 1 and the decode to
linear, kept as a float texture the extra-light pass binds instead of uploading. A picture change (the kernel),
so behind a knob that is off by default, a game-reference compare of the recharge and Jordan's look.

**GPU bloom (`shieldBloomGpu`, 90d1c9e57, off by default), measured 2026-12-19 about 16:00 Pacific** on the app's
defaults (`theater.mjs defaults on`: 1080p, FOV 104, Halo files skipped, so UI Bloom on), Live Fire 84057a7d at
the recharge (159 s, first person), three ABBA pairs and one A/A, 6 s windows, other load 0.6 to 0.8 cores
(the A/A's second window 1.04, CONFOUNDED) (CONFIRMED, scratchpad `r3b\ab`): 26.7 to 29.5 fps with the knob
off, 46.3 to 48.6 on. Gap p50 -15.6 ms (3 of 3, A/A spread 3.2), gap p95 -18.7 (spread 2.6), late frames -40.5
points (spread 4.2), main thread p50 -14.8 (spread 2.2), GPU p50 -2.5 (spread 0.23). A 5 s profile with it on: 33.0
fps against 12.8 for main under the profiler. The decision rule's second window is still to run (343ac86b).

**The picture** (shots of the bar at 160 s, knob off, on, off; scratchpad `r3b\bar-*`): GPU against CPU, a mean
of 0.65 levels in 255 over the bar's crop, at most 21, all in the bloom's falloff (the lower edge by the fill end,
the right shoulder); the repeat CPU shot against the first, 0.006 (at most 5). The Gaussian's falloff differs a
little from the shrink-and-upscale stand-in's. Before the knob goes on by default: a side-by-side of the full bar
against the game (Halopedia's HUD frame, `infinite-library/references/web/hud/shield-health-bar/hud-overview-1.png`,
a full bar on black at the game's defaults) for both paths, and Jordan's look.

### At the defaults with the GPU bloom: where the frame goes now (2026-12-19, about 17:00 Pacific)

Unminified main 518440dc8, `theater.mjs defaults on` (1080p, FOV 104, Halo files skipped), Live Fire 343ac86b at 30 s,
first person, a 5 s profile (CONFIRMED, scratchpad `r3\lf343-main3.cpuprofile`): 36.2 fps under the profiler
(frame p50 24.9 ms), the main thread 85% busy. Per frame: the 3D draw about 12.5 ms (`setProgram` 5.2 of it:
`setValueT1` texture binds, `refreshMaterialUniforms`, matrices; `projectObject` 1.5; the shadow map 0.9),
`placeAvatars` 3.7 (`placeBody` 1.2, the shield shell 0.8), the effects update 3.3 (projectiles 0.8), the shield
HUD about 2.5 with its readbacks, `(program)` and GC about 4. Draws (`theater.mjs draws`, a metered frame): 688
over 13 passes, the scene 286 with 55 program switches, the exposure meter 202.

**The exposure meter** (the GPU bloom windows, `r3b\ab`, B sides; CONFIRMED): 19 of about 290 frames meter (one
every 250 to 350 ms), each 3.3 ms of CPU and about 5 ms of GPU (17 ms GPU against 11 on other frames), and the
frame after it is slower (gap p50 24 to 26 ms against 20). About 0.3 ms a frame averaged: one late frame per
metering, not the bulk.

### Cumulative control rerun on main 518440dc8 (2026-12-19, evening)

The decision rule's rerun of the controls in the same build after the accepted changes (the cover encode, the GPU
bloom), `theater.mjs defaults on` (1080p, FOV 104, UI Bloom on), AboveNormal, first person, HUD painted (A)
against held (B), two ABBA pairs plus one A/A per control, 6 s windows, other load 0.9 to 2.1 cores (most windows
CONFOUNDED) (CONFIRMED, scratchpad `r4\`):

| Control | A fps | B fps | gap p50 | gap p95 | late % | main+hud p50 |
|---|---|---|---|---|---|---|
| Live Fire 84057a7d 159 s (recharge) | 44.4 to 47.0 | 63.4 to 71.6 | -6.6 (2/2, A/A 1.2) | -17.3 | -55 | -6.5 |
| Live Fire 343ac86b 30 s | 38.8 to 46.3 | 52.1 to 52.8 | -1.8 (2/2, A/A 3.2) | -18.8 | -25 | -1.4 |
| Aquarius 139134df 25 s | 59.9 to 65.0 | 67.3 to 73.4 | -1.2 (2/2, A/A 2.1) | -7.6 (A/A 0.1) | -8 | -1.3 |
| Recharge 512155b9 649 s | 45.0 to 48.8 | 50.1 to 52.1 | +0.7 (0/2) | -13.4 (A/A 1.8) | -5 | +0.3 |

The HUD still costs about 20 fps at the recharge and is behind most of the p95 tail in every control (-7.6 to
-18.8 ms). At Recharge 649 s and Live Fire 30 s the frame without the HUD is still near 50 fps: the 3D frame's own
main thread (section 10's profile) is the next limit there.

**The frame without the HUD at the two controls that stay near 50 fps** (unminified main 518440dc8, the
defaults, `hudHold` on, 5 s profiles, CONFIRMED, scratchpad `r5\prof-held-*.cpuprofile`): Recharge 649 s 36.0 fps
and Live Fire 343ac86b 30 s 29.0 fps under the profiler, main thread 80 to 83% busy. Per 5 s: the 3D draw
(`cutMap`) 2,756 / 2,787 ms, of which the scene pass 1,453 and the after-occlusion pass (`withLightsDark`, the
particles and see-through surfaces) 692 / 608, plus its list walk (`moveAfterAoObjects`) 136; the frame's
effects `update` 779 / 919; `placeAvatars` 443 / 519. In the after-occlusion pass `setProgram` is 360 of 692 ms
(the uniform `upload` 162, `getProgram` 66). The census at Live Fire 32 s: 486 draws over 12 passes, the scene 254
with 58 program switches, after-occlusion 128 with 81 (three sorts see-through draws back to front, so programs
alternate; most of them are additive particles, whose order does not change the sum). three's own per-draw work is
about 27 to 31 us a draw under the profiler, about 10 ms of the frame over those 380 draws: the largest repeatable
cost left once the HUD is fixed.

## 11. Round 3: the shield screen on the renderer's own context (2026-12-19, evening)

**`shieldSurface` (on by default from this round).** The whole shield screen (the bar's and the health strip's
cover quads unsplit, the light quads added, the bloom, the warp) is drawn into one view-sized HalfFloat texture on
the 3D renderer's own context (`ui/shieldSurfaceGpu.ts`, `composeShieldSurface`) and composited by
`HudLightPass.setSurface`. No side WebGL contexts, no float readback, no CPU cover pass, no canvas re-upload; a
frame it cannot draw (no capable context, no screen data) goes to the canvas path, unchanged. A first build ran
its quads unscissored over the whole region (three applies a render target's own `viewport`/`scissor`, not
`renderer.setViewport`/`setScissor`; 7fcf9e1b7).

Main 518440dc8 plus the branch, packaged, the defaults (1080p, FOV 104), AboveNormal, first person, 6 s windows,
knob off (A) against on (B) in three ABBA pairs plus an A/A, then on (A) against on plus `hudHold` (B, the
ceiling) in two pairs plus an A/A (CONFIRMED, scratchpad `r5\lf840-*`, `r5\lf343-*`):

| Control | off fps | on fps | gap p50 | gap p95 | late % | main+hud p95 | Pairs |
|---|---|---|---|---|---|---|---|
| Live Fire 84057a7d 159 s (recharge) | 43.7 to 51.0 | 65.4 to 71.9 | -5.3 (A/A 1.7) | -9.3 (A/A 5.2) | -34 (A/A 13) | -9.0 (A/A 5.9) | 3/3 on every metric, and a 4th check pair (38.5 to 62.2 fps) |
| Live Fire 343ac86b 30 s | 43.2 to 51.3 | 50.3 to 53.3 | -1.0 (2/3, A/A 2.0) | -8.3 (3/3, A/A 3.9) | -15 (3/3, A/A 17) | -8.3 (3/3, A/A 4.4) | the tail 3/3 beyond the A/A; the median does not move |

The HUD time per frame at the recharge: 5.0 to 5.9 ms off (310 to 370 paints thrown away a window, "behind"), 1.2
ms on (none behind). Against the ceiling at the recharge the knob is within 1.3 ms gap p50 (2/2, A/A 2.0): 70 to
72 fps on, 75 to 77 with the HUD frozen. The first 343ac86b ceiling pairs ran while a VS Code installer took 2.2 to 4.5
cores (both sides 10 fps low, the hold reading slower) and were rerun at 0.7 to 1.1 cores: on 42.4 to 53.8 fps,
held 54.0 to 55.7, gap p50 -0.8 (2/3, A/A 0.9), gap p95 -7.8 (3/3, A/A 3.3). The HUD's median cost is gone there
too; what is left of it is a tail, and the frame at 343ac86b is the 3D frame's. No window added a late link (39 and 54 before and after, every window).

Picture: paused shots at 9 moments from 155.5 to 162 s (full, empty, broken with the alert glow and its bloom,
the part-full band), alternating off and on, two each (`r5-pix.ps1`): off against on reads 62.7 to 86 dB on a crop
around the bar and inf (identical) at 4 of them, inside the off/off and on/on spread at every moment (62.8 to
inf). The same picture (CONFIRMED).

**What is left at 343ac86b and Recharge 649 s** (the frame near 50 fps with the HUD fixed; the `hudHold`
profiles above stand for it). The profile is flat: the costliest self time is three's uniform `upload` at 4% of
the main thread, and three's per-draw path as a whole about a quarter. Under the profiler, per frame at
343ac86b: the scene pass 10 ms (254 draws), the effects `update` 6.3 ms, the after-occlusion pass and its walk 5.5
ms (128 draws), `placeAvatars` 3.6 ms. Cheaper draws were tried three times (section 4's table: `fastDraw`,
`frameUniforms`, retained draws) with no end-to-end gain, so the next lever is fewer draws.

**The frame at 343ac86b 30 s with the HUD fixed, unprofiled** (the per-frame record, five knob-on windows, 1,551
frames, CONFIRMED, scratchpad `r5\lf343-ceiling2`, `passes.mjs`): script 16.7 ms a frame, of which the draw step
11.3 (the scene pass 5.7, after-occlusion 2.1, shadow 0.8, outline mask 0.6, the meter 0.4 on average), avatars
2.4, effects 2.3. The GPU (`r6\lf343-prepass`, the A windows): 16.6 ms mean, p50 16.0, of which the scene pass
11.7, after-occlusion 1.3, AO 1.1, shadow 0.9, volumetric 0.6. **Both the main thread and the GPU sit at the
16.7 ms budget here**: 60 fps needs headroom on both, not only fewer draws.

- **The meter.** On 6% of frames (every 250 to 350 ms) the meter draws the scene once more as its lighting-only
  image: +180 to 200 draws, script +3 to 4.5 ms, GPU 5.8 to 6.9 ms for the pass. The main pass does not produce
  that image, so reusing it needs a second target in every material; not a quick change. (Round 4 instead
  gave the meter the main pass's map cull, `meterCull`, section 12.)
- **The depth prepass stays.** Off (`depthPrepass`, three ABBA pairs plus an A/A): GPU +2.4 ms (3/3, A/A 1.1),
  gap p95 +3.2 ms (3/3): the GPU becomes the limit. Its ~36 draws save more GPU than they cost CPU.
- **GPU attribution, one pair each** (rough: 1 to 2 cores of other load): the map's shading off (`mapFlat`) 16.8
  to 12.5 ms; baked light off about -2, layers off about -1, detail off about -0.4, lamps off no change. So about
  4 ms of the scene pass is the map's shading and about 7 ms its geometry (the census counts 3.3 to 3.8 M
  triangles in each of the depth prepass, the back faces and the map draw, before the multi-draw cull: what is
  drawn after the cull is the next count to take).
- **Spartan merge fallback (fixed, 45c57cce2).** At Recharge 640 s one or two Spartan copies fell back to their
  pieces' draws on about 40% of third-person frames (`__it3dSpartanMergeStats`: `non-uniform-scale`), each about
  120 more draws (its pieces, its three shells' pieces in the after-occlusion pass: 91 there on the census
  frame). The cause: the clavicles' scale is 1 up to float noise (1.0000004700, 1.0000159106, 1.0000157720) and
  the check compared exactly. After the fix: 0 fallbacks in 40 samples on both maps, both views.
- **Resting Forge props (`propBatch`, off by default, `propRestBatch3d`).** On Live Fire 56 scene-pass draws are
  prop pieces (five racks of 9 pieces, dispensers, power-ups), each a SkinnedMesh; resting props are baked at their
  pose into BatchedMesh containers. First working build (c39a3ae3f): 80 pieces of 14 props into 17 containers,
  the props' scene draws 53 to 35; three pairs at 343ac86b: gap p50 -0.5 ms (3/3, A/A 1.0), script -0.2: inside the
  spread. Its bakes (15 ms a prop at each rest) and one container per piece are being reworked (bakes shared
  across identical racks, one container per material).

## 12. Round 4 results (2026-12-19 night to 2026-12-20)

Every run: film-bounded windows (section 7's `frames.ps1 -UntilFrame`), the defaults (1080p, FOV 104), AboveNormal,
the schedule of section 0 (A/A, six ABBA pairs, A/A, one load), scored by film segment. Scratchpad `r9` (main
1a184ed04), `r10` (the runs trial), `r11` (the meter cull). A window with other load above 1 core is marked
CONFOUNDED in its log and read with that in mind.

**Rebaseline (step 2, CONFIRMED, `r9\*-base`, `r9\lf343-*` A windows).** Alive, every window's main thread plus
HUD sits above its GPU:

| Window | main+hud mean | GPU mean | late % |
|---|---|---|---|
| Live Fire 343ac86b fight [970, 1138) | 15.5 to 20.3 | 15.1 to 15.7 | 15 to 62 |
| Aquarius 139134df [25 s, 31 s) | 12.5 to 16.8 | 13.8 to 15.0 | 7 to 40 |
| Recharge 512155b9 first person [649 s, 655 s) | 16.1 to 23.8 | 11.9 to 15.2 | 26 to 90 |
| Recharge 512155b9 third person [640 s, 646 s) | 12.9 to 13.9 | 10.6 to 10.8 | 0.5 to 7 |
| Live Fire 84057a7d recharge [159 s, 166 s) | 13.9 to 16.8 | 11.5 to 12.9 | 8 to 30 |

- **Fill is not the limit.** `pixelRatio 0.6` (about 540p, three pairs at 343ac86b, `r9\lf343-half`): GPU -4.6 ms
  in the fight and -2.5 in the stress segment (3/3), the gap's p50 -2.8 (A/A 4.9) and in the stress segment +0.6:
  halving the pixels barely moves the frame. The main thread is the limit at 1080p.
- **The same window swings by up to 8 ms of main thread from one run to the next** (the ranges above; other load
  under 1 core). Unexplained; the next trace is for it (section 0).

**Exposure (step 3).**
- Diagnostic (CONFIRMED, `r9\lf343-exp-discard`, exposure held both ways, the meter discarded against stopped):
  the meter's work costs main+hud +1.0 ms mean (4/6, A/A 2.3) and late frames +9.7 points (4/6, A/A 23) in the
  fight; within each window a metered frame's gap is 3 to 7 ms longer than a plain one and the next frame's about
  2 ms. On metered frames the pass takes 6.6 ms of GPU and 4.2 ms of CPU (`meter-pass.mjs`), the frame 744 calls
  against about 540. The gate (3 late points or 0.5 ms) passes. (`r9\lf343-exp-freeze` ran with a stray process at
  1 core through most pairs: not read.)
- **`meterCull` (on by default from this round, perf/round4-meter):** the meter's draw reads the instanced map
  batches' culled list for this frame's camera (`mapCull3d` `withMeterPass`: the counts only, no pyramid, no
  after-pass hooks). The pyramid tests the prepass depth, which holds no players (`mapCullPyramid3d.ts` blit at
  render order -0.5), so the players the meter hides cannot uncover a culled object. The keep gate:

| | Meter pass GPU, metered frames (A to B) | `__it3dMeterCompare` | Whole frame (B - A, six pairs) |
|---|---|---|---|
| Live Fire 343ac86b | 5.9 to 3.5 ms (-40%) | 6 moments: target and all 77 regions 0 stops apart | inside the A/A spread on every metric |
| Aquarius 139134df | 12.3 to 2.5 ms (-80%) | 6 moments: 0 | fps +4.75, gap p95 -5.5, late -4.1, main+hud -1.0, GPU -1.2 (6/6 each, all beyond the A/A) |
| Recharge 512155b9 649 s (control) | 3.8 to 3.3 ms (-14%) | 3 moments: 0 | no regression (main+hud -0.2, gap p95 -2.1) |

  The exposure trace was not recorded frame by frame; with the target identical at every compared moment it is
  INFERRED within 0.02 stops. No window added a late link.

**Instanced runs (step 4): stopped (CONFIRMED, `r10`, branch `perf/round4-runs`, unmerged).** Collapsing equal
consecutive multi-draw entries into instanced draws took Live Fire's scene-pass entries from 10,776 to 2,429 and
Aquarius's from 29,378 to 5,398, and gained nothing: C against A, main+hud +0.67 / -0.06 ms and GPU +0.28 / -0.27
ms (Live Fire / Aquarius, inside the spread); the lookup alone (B) costs GPU +1.77 ms on Live Fire (6/6). Both
under the 0.5 ms bar with no tail gain. ANGLE's per-entry cost is not what limits the frame. The trial build's
warm-up also took 210 s (one 85 s task, 14.6 GB peak) against about 8 s on main, from compiling the variants.

**Traces and profile (step 2's extras and step 5; `r12`, main 061e65f3e, Live Fire 343ac86b first person from
31 s, playing, the defaults, AboveNormal).**
- **WebGPU in WebView2 (CONFIRMED, `r12\webgpu.txt`):** an adapter (nvidia, lovelace) with `timestamp-query`,
  `indirect-first-instance`, `texture-compression-bc`, `shader-f16`, `subgroups`, `float32-filterable`,
  `dual-source-blending`; maxBindGroups 4, maxColorAttachments 8, maxBufferSize 2 GiB. Nothing step 6 needs is
  missing. The first `requestAdapter` stalls the GPU process for about 490 ms (a Dawn worker task, trace 1).
- **The unplaced time (CONFIRMED, three 6 s traces):** the main thread is busy 99 to 100%; the
  requestAnimationFrame script is 19.6 ms a frame (46.8 fps), and the rest of the browser's frame (composite 0.5,
  paint 0.3, other script 0.3, style 0.2, GC 0.2, layout 0.15) about 1.6 ms. So the gap between the callback
  interval and the recorder's measured work is the browser's own frame work plus about 1 ms of callback script
  outside the recorder's spans, not a hidden stall. Five rAF callbacks run per drawn frame (1389 for 281 frames).
  Frames land on 16.7 or 25 ms (p50 24.9 in two traces): at this load, 60 fps needs the main thread under about
  16 ms.
- **The swing is not GC (CONFIRMED for these runs):** GC is 0.16 to 0.21 ms a frame, and the three traces read
  19.6, 19.6 and 19.6 ms of rAF script (trace 1 at 21.6 holds the adapter stall; without it, the same). The swing
  did not recur within one load, so its cause stays open (INFERRED: between loads, not within one).
- **Step 5, look-ahead: no worker (the profile, `r12\fight.cpuprofile`, 6.7 s, about 260 frames, 39 fps under the
  profiler; split with scratch `under.mjs`, functions named from the bundle, INFERRED from the minified code).**
  `placeAvatars` is 3.1 ms a frame. Its camera-free track and clip evaluation (the motion pick, `bodyFx`, the
  equipment sample, the clip mixer's `apply` with its blend and slerp, the weapon class) is at most about 0.87 ms;
  the rest stays on the main thread: the scene graph's matrices (about 1.0 ms), the shield shell's hit sampling
  (`bodyShell3d` `skinSamples`, about 0.5 ms: it re-walks each skeleton and CPU-skins every sample vertex on every
  frame with a lit hit), the nameplates' DOM and the reflection-probe lookup. The effects `update` is 2.4 ms; most
  of it reads the camera (the shot effects' camera position and scope state, the generators' camera filter) or
  writes the main thread's pools and trail meshes, and its camera-free part, the emitter math, is about 0.6 to
  0.7 ms. Together at most about 1.5 ms under the profiler (about 15% slower than the traces) and before the
  handoff and the writes back into bones and pools: under the 1.5 ms go line, above the 0.75 ms stop line. A
  worker is not built and the precomputed-output trial is not run, since even its ceiling misses the go line.
- **Step 7 held:** Live Fire's alive GPU is 15.1 to 15.7 ms (above the 15 ms trigger) and the GPU process's main
  thread is about half busy (GPUTask 3.0 s of 6 s), but the pixel-ratio pair shows GPU savings barely move the
  frame while the main thread is the limit. It opens once the main thread drops under the GPU.
- **Where the main thread goes (the profile's totals, per frame):** three's `render` about 10 ms (of it
  `renderBufferDirect` 6.6 ms), `placeAvatars` 3.1, the effects `update` 2.4, the scene graph's
  `updateMatrixWorld` about 0.7 self. Step 6 is aimed at the first.

**Step 6, the WebGPU screen: stopped (CONFIRMED, `r13`, trial build of `perf/round4-screen` a9a7c6a0d, the same
sites, the defaults, AboveNormal).** `window.__it3dDrawCapture = { frames: 30 }` records the viewer's whole WebGL
call stream for 30 playing fight frames (`drawCapture3d.ts`: every state, uniform, texture, upload and draw call,
GL objects as ids, sizes instead of values); `window.__it3dReplayScreen.run({ renderer: 'all' })`, paused, replays
that stream on its own 1080p canvas with trivial shaders, degenerate geometry and dummy textures three ways
(`replayScreen3d.ts`): the same calls on lean WebGL, the same state changes translated to hand-written WebGPU
(pipelines, bind groups, one uniform `writeBuffer` a frame with dynamic offsets, passes), and that WebGPU with
render bundles reused while a pass segment is unchanged. Submission main-thread ms a frame, medians (p90 in the
logs); the live column is the same render window in the viewer, with the capture's own overhead:

| Capture | Draws, GL calls a frame | Live window | Lean WebGL | WebGPU | WebGPU + bundles |
|---|---|---|---|---|---|
| Aquarius 139134df, 3 captures | 331, about 5,000 (54,000 multi-draw entries) | 25.2, 11.7, 9.9 | 1.1, 1.6, 1.5 | 12.9, 14.6, 13.6 | 14.2, 14.3, 15.3 |
| Live Fire 343ac86b, 2 captures | about 590, about 7,700 | 14.0, 11.1 | 1.0, 1.3 | 13.4, 9.5 | 10.5, 10.5 |

No GL or GPU validation errors in any run. The gate (WebGPU at 50% or less of matched WebGL and 3 ms or more
saved) cannot pass: the matched lean WebGL submission is itself 1.0 to 1.6 ms, so no API can save 3 ms of it. The
WebGPU replay is slower here because the map batches' multi-draws become one `drawIndexed` per entry (about
54,000 a frame; WebGPU has no multi-draw), and bundles rebuild on most segments (60 a frame) because the passes'
contents change frame to frame; a real port would move those batches to GPU culling and indirect draws, which
would not change the verdict.

**What it says (the main finding of Round 4):** the GL calls a fight frame makes cost 1.0 to 1.6 ms of main thread
when issued leanly (about 2 to 5 us a draw with all its state); the same calls cost about 10 to 14 ms coming out
of three's renderer and our render step. So the main thread pays for the JavaScript that works out each call
(three's per-draw lookups, uniform walks and refreshes, its scene walks), not for WebGL. The lever is a draw
path whose per-frame script comes close to the replay's: retained draw lists with each draw's uniform values held
in flat arrays that change only when the data changes (RETAINED-RENDERER.md plan A, its pieces 2 to 5), not a new
graphics API. This revises plan A's 2 to 4 ms ceiling, which assumed the replayed state changes themselves were
the cost (INFERRED: up to about 8 to 12 ms of the render window is above the lean floor; what a real path must
still compute, moving objects' matrices and changing uniforms, comes out of that).

**Revised in Round 5 (2026-12-20, with Codex):** the 8 to 12 ms reading is withdrawn. The replay is a different
workload (trivial shaders, dummy resources, prebuilt operations), the live column carries the capture's own
wrapping, and the nine large-upload Live Fire frames replayed slower than live. What stands: lean GL submission is
cheap, so the cost is script. How much of that script flat values can remove is measured per family first (section
0, Round 5 step 2).

## 13. Round 5 results (from 2026-12-20)

The plan is section 0. Scratchpad `r14`; the measurement build is `perf/round5` 7e3536859 (knobs `scopeHold`,
`drawFamilies`; record columns `scope*Ms`, `scopeBoxPx`, `up.<source>.ms/px`, `pyramidIssueMs/PollMs/ReadMs`;
`frames-analyze.mjs` now prints long gaps (over 33.33 ms) and the scope paint split). Live Fire 343ac86b, followed
player's scope-in at film frames 940 to 984; the independent aiming transition is its scope-ins at 2315 to 2351 and
2369 to 2389 (seek 75 s, scored [2305, 2395)).

**Step 1, the scope hitch.**
- **Attribution (CONFIRMED, `r14\lf343-scope`, the A windows, film [930, 990)):** the scope paint is 131 to 161 ms
  per window; its light layer's `getImageData` 105 to 136 ms of it (about 80%), `encodeLight` 8 to 10, the
  writes and the draw under 1.5, the scope canvases' main-thread upload 0.3 to 1.4 ms. The light box is only
  about 1 Mpx per window (7 to 11 paints), so each read costs about 13 ms for about 0.15 Mpx: a readback stall,
  not volume (INFERRED). The windows ran with 4 to 6.6 cores of other load (a backup and an archive job), so
  their delivery verdicts are not read; the split is within each window.
- **The float16 probe (`tools/perf-probes/f16upload.js`, 900x620, medians of 8, same load):** the layer as
  made today (float16, `willReadFrequently`) reads in 9.3 ms and uploads directly in 8.7; a GPU-backed float16
  canvas reads in 28.3 ms but uploads into an RGBA16F half-float texture in 0.1 ms (with a finish), and with
  premultiplied upload its texels match the read within 0.0005. The prototype route is therefore that layer
  uploaded as it is, with `encodeLight`'s clamp done in the light pass's shader and no readback (`scopeLinear`,
  being built).
- **Scope-only hold (`scopeHold`, CONFIRMED, `r14\lf343-scope3`, other load 0.8 to 1.1 cores except two windows at
  about 2 during a builder's tests):** [970, 990) long gaps -4 a window (6/6, A/A 1), gap p95 -27.6 ms (6/6, A/A
  2.1); [935, 965) long gaps -2 (6/6, at its A/A 2), gap p95 -25.3 (6/6, A/A 9.1). The gate for a prototype
  (a repeatable drop in long gaps beyond A/A, 5 of 6 pairs) passes in the primary window. The whole fight read
  worse with the hold (fps -3.8, 5/6) but the gap sits in [990, 1093), after the scope is down, inside that
  segment's A/A (6.2 fps) with single windows from 36 to 50 fps: the run-to-run swing, not the hold (INFERRED; the
  hold does nothing there). (`r14\lf343-scope`, the first set, ran at 4 to 6.6 cores and is not read.)
- **The prototype (`scopeLinear`, 04d82c413, CONFIRMED, `r14\lf343-linear`, other load 0.4 to 0.6 cores, no late
  link added):** with the knob on, the scope paint reads 0 ms of readback and encode and its half-float upload
  0.4 ms a window (`r14\lin-check`). Against stock, 6 of 6 pairs better on every metric in both windows:

| | [970, 990) | [935, 965) | A/A spread |
|---|---:|---:|---:|
| long gaps a window | -3 | -3 | 1 / 1 |
| gap p95 | -13.3 ms | -12.9 ms | 6.1 / 3.6 |
| late frames | -9.2 points | -7.0 points | 4.2 / 2.3 |
| fps | +4.6 | +3.6 | 1.8 / 2.6 |
| main + HUD mean | -1.27 ms | -1.04 ms | 0.68 / 0.85 |
| scope paint | -62 ms | -53 ms | |

  Fight and stress: no change beyond the A/A spread (fight fps -0.76 against an A/A of 0.68 from two pairs, main +
  HUD +0.14 against 0.2; stress inside on every metric). The picture: a paused shot in the scope at 31.6 s with
  the knob off and on is PSNR 54.8 dB, the difference image flat but for a few specks at the reticle's center (the
  old path's 8-bit rounding of the light, dropped).
- **Confirmed in the independent aiming window (CONFIRMED, `r14\lf343-linear75`, seek 75 s, [2305, 2395), other
  load 0.5 to 1.4 cores):** long gaps -8 a window (6/6, A/A 3), fps +3.7 (6/6, A/A 1.6), gap p95 -13 ms (6/6, A/A
  1.6), late -8.8 points (6/6, A/A 1.9), main + HUD -2.07 ms (6/6, A/A 0.46), GPU -1.38 (6/6, A/A 0.35); each of
  its two scope-ins alone also better (long gaps -2 and -3, gap p95 -13.8 and -12.8). **Step 1 passes its gate.**
- **The game side-by-side (`r14\cmp-linear\compare.jpg`, ad hoc: `live_fire_equip_pads.mp4` 20.5 s, the game's
  1.6x sight, against 343ac86b 31.6 s first person with the knob on):** the same screen (frame, MAG 1.6X, AMMO,
  ring reticle). Still differs, on both paths alike (they are equal within rounding): the game's frame rim is a
  crisper, brighter pale-blue line, and its faint horizontal light bands to the left of the frame are not
  clearly in ours. Those are existing look items, not this change. **Pending: Jordan's look**, then `scopeLinear`
  on by default; until then it stays off.

**Step 2, the eligible draws priced: flat uniforms parked.**
- The named wrappers (`drawFamilies`) do not survive the profiler: V8 inlines the tiny `rbd*` methods and the
  family switch, so the samples land on the wrapper's own frame and three's (CONFIRMED, `r15\fight-families.cpuprofile`:
  no `rbd*` node; the bundle holds the names). The census's per-draw times give the family totals instead.
- `theater.mjs eval` takes one expression. A multi-statement string (`a = 1; b = 2`) fails without an error and sets
  nothing, so the first "knob on" profile of this step ran with the knob off (CONFIRMED, rerun with one assignment
  per eval). Read a knob back before trusting a run made with it.
- The profile needs the bundle's own sourcemap to name our functions: build the same commit unminified, then map
  each sample's line and column through `index-*.js.map` (the bundle bytes match, so the positions do).
- **Family totals (CONFIRMED, five census frames playing the fight from 32 s, `r15\census-families.jsonl`;
  inclusive `renderBufferDirect` ms of one frame, the census's own wrapper included, so upper bounds):** eligible
  85 to 134 draws, 0.9 to 2.2 ms (median 1.5); batched 91 to 157, 1.2 to 2.6 (1.4); skinned 86 to 190, 1.0 to 2.7
  (1.5); shader materials 107 to 143, 0.4 to 1.0; hooked meshes 59 to 110, 0.3 to 1.0; instanced 25 to 42, 0.2 to
  0.4. The candidate work (refreshing and uploading values that did not change) is a part of a family's
  inclusive cost: `setProgram` is 4.77 of 6.46 ms of `renderBufferDirect` in the profile, and not all of it is
  static values. No family has the 1.5 ms of credible candidate work the step requires (INFERRED from those
  totals and that share), so the diagnostic is not run and flat uniforms are parked. The draw cost is spread
  across families; no one family can buy much back.
- **The profile mapped to source (`r15`, a sourcemap built from the same commit, byte-identical code;
  `prof-map.mjs`; 250 frames at about 42 fps under the profiler):** per frame, inclusive, `setProgram` 4.77,
  `placeAvatars` 3.52, effects `update` 2.52, React's commit about 2.0 (mostly the HUD's own render 0.54 and its
  paints: shield 0.46, scope 0.34), three's `projectObject` 1.52 (the main pass 0.86, the after-occlusion pass
  0.35, the outline mask 0.19), three's `updateMatrixWorld` 1.19 (1.09 of it from `placeAvatars`:
  `refreshSpartanMatrices`' full walk of each rig), the after-occlusion walk 0.52, the outline mask's dressing walk
  (`traverseVisible`) 0.41, the depth pyramid's buffer read 0.55.

**Step 3, ranked: no trim built.**
- **Pyramid `readbackMs` (CONFIRMED, the new columns, `r14\lf343-linear` A windows, fight):** 0.39 to 0.50 ms a
  frame, almost all of it the `getBufferSubData` read (issue 0.02, poll 0.00), p90 1.3 to 1.5, p99 1.5 to 2.1.
  Not split further: it is one read per answer already.
- **The candidates, by the profile:** the rigs' matrices computed twice (`refreshSpartanMatrices` walks every
  object under a rig, then the frame walk recomputes everything under it that is not a bone; a bones-only refresh
  saves the attachments' share, about 0.3 to 0.5 ms, INFERRED); the outline mask's per-frame dressing walk (a
  cached list per player, about 0.3 to 0.4); the pyramid read (under 0.45). Each is under the decision rule's
  1 ms alone (INFERRED), the same wall as Round 4's check-in, so none is built; together, measured as one change,
  they might reach it. That is a choice for Jordan, not an earned trial.
- **The first confirmed CPU win of 1 ms or more is step 1's** (main + HUD -1.0 to -2.1 ms in the CPU-limited
  aiming windows, 6/6), so the original controls and the GPU check were rerun with `scopeLinear` on.

**The recheck (CONFIRMED, `r16`, build 04d82c413, `scopeLinear` on, Round 4's seeks and film bounds, A/A + A/A
after a warm-up each, other load 0.5 to 1.0 cores; Live Fire 343ac86b from `r14\lf343-linear`'s B windows).**
Means of the windows in this load:

| Window | fps | late | gap p95 | main + HUD | GPU | limit |
|---|---:|---:|---:|---:|---:|---|
| Live Fire 343ac86b fight [970, 1138) | 53.8 | 18.9% | 23.3 | 16.24 | 14.99 | CPU |
| Live Fire 343ac86b stress [1093, 1138) | 49.6 | 39.8% | 24.3 | 17.39 | 15.61 | CPU |
| Aquarius 139134df [23 s, film 940) | 44 to 46 | 35 to 56% | 34 to 50 | 18.7 to 19.8 | 21.0 to 21.7 | GPU |
| Recharge 512155b9 first person | 52 to 59 | 14 to 27% | 24 to 27 | 14.5 to 16.1 | 13.5 to 14.2 | CPU, narrowly |
| Recharge 512155b9 third person | 51 to 61 | 5 to 29% | 21 to 26 | 14.7 to 17.5 | 12.2 to 13.3 | CPU |
| Live Fire 84057a7d recharge | 48 to 62 | 6 to 39% | 22 to 35 | 14.4 to 18.9 | 13.5 to 15.7 | CPU |

- **Not comparable with Round 4's rebaseline as it stands:** the same windows (the same view, buffer and pixel
  ratio by the records' meta) now draw more: Aquarius 320 to 407 calls and 16.0 to 21.4 M triangles (GPU 13.7-15.0
  to 21.0-21.7), Recharge third person 375 to 495 calls, Live Fire 84057a7d 350 to 434, while Recharge first person
  fell from 510 to 320. None of Round 5's knobs adds a draw, and the viewer commits between the two builds are
  look tooling, tracers and trails. **Harness gap (CONFIRMED in the script):** the recheck passed `-View` but not
  `-Follow` (`frames.ps1` runs `theater.mjs follow` only when `-Follow` is given), so each window followed
  whoever the page held, and the record's meta does not name the player. Round 4's `r9` runs did pass `-Follow`.
  A changed point of view, rebuilt map data or anything else stays a hypothesis until matched reruns (Round 6
  step 1). Do not read the Aquarius GPU rise as a build regression or as a POV effect yet.
- **Aquarius at a smaller buffer (CONFIRMED, `r16\aq139-half`, two pairs):** `pixelRatio 0.6` takes GPU -7.07 ms
  (A/A 0.68), fps +13.7 (A/A 1.4), late -31 points, main + HUD -4.5 ms (the main thread was waiting on the GPU).
  The run is confounded: triangles fell about 5%, the mean pyramid read fell 3.47 to 0.77 ms and `gpu.scene`
  15.94 to 11.32 ms (CONFIRMED by the coordinator's rescoring). That the smaller pyramid culled differently is
  INFERRED. No per-pixel share of the frame can be bounded from it. Live Fire's was the opposite in Round 4 (half
  the pixels barely moved the frame).

**Round 5 close-out.** Step 1 delivered: the scope hitch is gone in all three aiming windows (long gaps -3 to -8
a window, gap p95 about -13 ms, main + HUD -1.0 to -2.1 ms, 6/6), the same picture within rounding; it waits on
Jordan's look before going on by default. Step 2 parked flat uniforms (no family has 1.5 ms of candidate work).
Step 3 found no trim that the rule can see alone. The remaining gap: Live Fire's stress segment needs about 3.3 ms
off its mean gap (main + HUD 17.4 ms against about 14 for 60), with the main thread the limit; Aquarius needs
about 4.5 ms off its GPU frame (how much of it is fill is not bounded, see above). Next decision (Jordan's): (a) the three small CPU trims
measured as one change (rig refresh, outline dressing, pyramid read; about 1 ms together, INFERRED); (b) the GPU
side at GPU-limited sites (Aquarius: which passes spend its frame, one change at a time); (c) the
OffscreenCanvas worker study, whose entry test now needs both sides' headroom, which neither has at the stress
segment and Aquarius; or stop at the scope fix.

The close-out's options were replaced by the Round 6 plan (section 0), agreed between hindsight-opus and Codex and
started on Jordan's go on 2026-12-20.

## 14. Round 6 results

Plan in section 0. Every control window passes `-Follow` and `-View`; the record's meta names both.

**Step 1, matched controls (CONFIRMED, `r6`, main e8910dbfe, Round 4's seeks, film bounds, players and
toggles; warm-up, then A/A + A/A; other load 0.6 to 1.4 cores).** Every window's follow and view were checked at
its start and are in its meta. Round 4's `r9` base beside it:

| Window | calls r9 | calls r6 | tris r9 (M) | tris r6 (M) | GPU r9 | GPU r6 | fps r6 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Aquarius 139134df [758, 940) | 322 to 329 | 323 to 326 | 16.0 to 16.3 | 15.4 | 13.8 to 15.0 | 12.7 to 13.3 | 65 to 73 |
| Recharge 512155b9 first person | 483 to 520 | 490 to 521 | 10.8 to 11.3 | 10.7 to 11.1 | 11.9 to 15.2 | 11.8 to 12.7 | 46 to 52 |
| Recharge 512155b9 third person | 373 to 376 | 376 to 382 | 8.9 to 9.1 | 8.9 to 9.1 | 10.6 to 10.8 | 10.5 to 11.4 | 58 to 66 |
| Live Fire 84057a7d recharge | 349 to 356 | 333 to 358 | 17.3 to 17.6 | 16.9 to 17.2 | 11.5 to 12.9 | 11.7 to 13.0 | 51 to 65 |

- **The Round 5 drift was the unset follow.** With the same players the windows draw Round 4's calls again. The
  triangles are about 5% under Round 4 at Aquarius and Live Fire 84057a7d, outside r9's A/A spread; INFERRED:
  the per-player weapon models merged between the rounds (fa948ccff, d0f727c78, dc36628fd) change what each
  held weapon and first-person rig draws. Open, not bisected: it is small and in the cheaper direction.
- **r16's Aquarius view is identified (CONFIRMED by a screen of all eight players, one window each).** One player
  matches r16's means (409.8 calls against 407.4, 20.91 M triangles against 21.40) and has the highest per-frame
  correlation of the eight (r 0.55 calls, 0.42 triangles, against 0.47 and 0.37 between r16's own warm-up and
  its windows); no other matches both. `aq139h` below is that follow, named in its meta.
- **The heavy view reproduces the read and GPU pressure (CONFIRMED, `r6\aq139h`, A/A + A/A):** 407 calls, 21.1 M
  triangles, fps 50.7 to 53.0, late 29 to 31%, main + HUD 16.8 to 17.5 ms, GPU 18.2 to 18.9 ms (the GPU is the
  limit). Of 1242 scored gaps, 68 are over 33.33 ms and 62 of those carry a pyramid read over 10 ms; only 3 of
  the 62 have a whole-GPU sample over 33.33 ms on issue rows i-1 to i+1. Mean read 4.03 ms, p95 17.9. The matched
  Round 4 view has 1 long gap in 1696 and a mean read of 0.86 ms. **The gate for steps 2 and 3 passes** on
  `aq139h`. Its GPU is 2.5 to 3 ms under r16's (21.0 to 21.7, `scopeLinear` on there, off here), not explained.

**Step 2, the pyramid read pacing experiment (main 56570e474, knob `pyramidPace`, off by default).** Two
`record` windows keep each film frame's cull flags; then A/A + 6 ABBA pairs + A/A with A = `read` and B =
`skip`. Both arms run the pyramid, test, PBO issue, fence and poll and replay the recorded flags; only A calls
`getBufferSubData`. Calls and triangles match between arms (408 against 409 calls, 21.2 M triangles), so
visibility held. About 1 to 2% of frames found no recorded flag within 3 frames (`misses`) and kept the
previous answer, equally in both arms. The first run is void: outside compiles drifted it from 50 to 43 fps
and its A/A spread was 13.7 late points. `frames-ab.ps1` now waits for quiet and retakes a window one outside
process disturbed (713ee1245).

| Window (follow `aq139h`) | GPU | fps | read A (ms) | main + HUD B - A | late B - A (A/A) | long gaps B - A (A/A) | fps B - A |
|---|---:|---:|---:|---:|---:|---:|---:|
| [758, 940), heavy, `aq139h-pace2` | 18.6 to 20.2 | 49 to 52 | 3.7 to 4.9, 52 to 78 over 10 ms | -3.53, 6/6 (0.4) | -12.9 points, 6/6 (3.4) | -12, 5/6 (14) | -0.17 (0.42) |
| [2528, 2710), light, `aq139h-pace-w2` | 13.5 to 14.4 | 61 to 72 | 0.6 to 1.2, 0 to 6 over 10 ms | -1.35, 5/6 (0.79) | -2.1, 5/6 (3.1) | +2, worse 5/6 (1) | +0.98 (4.2) |

- **The blocking read is main-thread time, and it grows with GPU pressure (CONFIRMED).** Skipping it cuts main +
  HUD by 3.5 ms against a 4.4 ms mean read (heavy) and 1.35 ms against 0.9 (light), beyond A/A in 6/6 and 5/6
  pairs. GPU and the fence poll do not move. That the read is a sync round trip waiting behind
  queued GPU work is INFERRED from its cost tracking the GPU load (4.4 ms at 18.6 ms GPU, 0.9 at 14).
- **No frame rate win (CONFIRMED in both windows):** the heavy view is GPU-limited, so fps and the mean gap stay
  put; the gap median rises 15.5 to 18.3 ms while p95 falls, the same frames spread evenly at the GPU's pace.
- **The late-frame cut holds only on the heavy view.** -12.9 points in 6/6 there; the light window has few late
  frames to cut (4 to 11%) and stays inside its spread. No second GPU-limited stretch exists in this player's
  next life ([1200, 2190) scan, mean gap 12 to 17 ms), so the cut is not confirmed in a second window.
- **A small stall shift in the light window:** long gaps 1.0 to 3.4 per 400 frames with the read skipped
  (5/6 worse, A/A spread 1). INFERRED: with no read the main thread runs ahead and meets back-pressure at swap.
- **Verdict:** a main-thread win of 1.35 to 3.5 ms kept as headroom, no throughput win alone, the pacing win
  unconfirmed. It stays open, not parked: on the heavy view main + HUD is 16.9 ms against 18.6 GPU, so a GPU cut
  over about 1.7 ms from step 3 makes the main thread the limit and the read worth frames (Jordan, 2026-12-20:
  a CPU and a GPU change can add up to fps that neither shows alone). `skip` itself is not shippable (no cull
  answers): next is a read that does not block (the answer taken one frame later, before that frame's draws),
  and step 3's GPU candidates are scored with and without it.
- **Rule from here:** a measured saving with no fps change is recorded as headroom with its size and stays
  open; it is rechecked whenever the other side's limit moves, never closed for not moving fps alone.

**Step 3, `gpu.scene` split on `aq139h` (main 56570e474).** Visibility replayed in both arms (`pyramidPace: 'skip'`
over flags recorded once, 1 to 2% misses), each screen one knob off in B, A/A + 2 ABBA pairs + A/A over [758, 940).
Attribution screens, not ship decisions: a knob off is not a candidate, the work behind it is.

| Off in B | `gpu.scene` B - A (ms) | `gpu` B - A | calls / tris B - A | reads as |
|---|---:|---:|---:|---|
| `map` | -10.4, -10.9 | -9.3, -11.0 | -159 / -19.6 M | the map is 10.4 of the 14.5 ms scene |
| `mapFlat` | -7.3, -7.1 | -6.1, -7.0 | about 0 | the map's per-pixel shading: about 7 ms |
| `mapFlat` + `mapCut` | -6.4, -7.3 | -4.9, -6.3 | about 0 | the alpha cut adds nothing over flat |
| `mapLamps` | -3.6, -3.3 | -3.8, -3.6 | -5 / -0.2 M | the lamp loop, the largest term |
| `mapBaked` | -1.8, -2.0 | -1.9, -1.7 | 0 | the baked (lightmap) term |
| `mapLayers` | -1.8, -1.3 | -1.9, -1.3 | 0 | the layer blend |
| `mapLampShadows` | -1.0, -1.4 | -0.5, -1.7 | 0 | the lamps' static shadow taps (inside the lamp cost) |
| `mapDetail` | -0.5, -0.6 | -0.6, -0.5 | 0 | detail maps |
| `probeVolumes` | -0.6, -0.8 | -0.3, -0.7 | 0 | probe volumes |
| `mapFog` | -0.2, -0.3 | -0.1, -0.3 | 0 | fog, small |
| `mapShadowSample` | -0.3, +0.0 | -0.2, -0.7 | 0 | the sun shadow lookup, inside noise |
| `mapLampGobos` | +0.4, +0.1 | +0.7, +0.4 | 0 | gobo taps, nothing |
| `variant` | -1.0, -0.4 | +0.2, -0.2 | -8 / -0.1 M | the variant's objects, about nothing on the GPU |
| `depthPrepass` | +1.8, +2.0 | +1.9, +2.1 | -31 / -5.9 M | the prepass saves 2 ms: keep it |
| `pixelRatio` 0.6 | -3.7, -4.4 | -5.5, -5.6 | 0 | fill is most of the frame |

- **The map's shading is about 7 ms of the 14.5 ms scene (CONFIRMED, 2/2 pairs each, A/A under 0.6 ms
  except the two windows below).** Its terms add up to about 7.5 ms: lamps 3.6 (shadow taps 1.0 to 1.4 of it),
  baked 1.9, layers 1.3 to 1.8, detail 0.5, probe volumes 0.6, fog 0.2, sun shadow and gobos about 0. The
  remaining 3 ms of the map is its raster under flat color.
- **Candidates for the GPU cut over the 1.7 ms margin:** the lamp loop (3.6 ms: fewer lamps per pixel, or
  cheaper shadow taps), then baked and layers (about 2 ms each). Each needs the work behind its term found and
  made cheaper without changing the picture; none is built yet.
- **Two A/A windows jumped +6.7 and +9.2 ms of GPU** (the `mapFog` and `mapFlatCut` folders' aa1) with no
  outside CPU load: another GPU user the CPU check cannot see. Neither is in a pair. `frames.ps1` now marks
  outside GPU use (1a6d36e92).

**The pyramid read, placed (main 39a9333f7, knob `pyramidLand`, 'mid' by default).** On the frames that read,
the read inside the frame step costs 10 to 14 ms (4.4 ms a frame); the shield readback, read the same way at the
frame's start, sits at the timer's floor (0.1 ms). The read in the step runs after the frame's shadow pass and
uploads are queued. `pyramidLand` 'start' polls and reads at the frame's start, 'latch' one frame after the
fence was seen passed; the step applies the answer in every mode. A/A + 6 ABBA pairs + A/A on `aq139h` [758, 940),
A = 'mid' (CONFIRMED, `r6\aq139h-land`):

| B | fps B - A | main + HUD mean | late (A/A) | long gaps (A/A) | gap p95 (A/A) |
|---|---:|---:|---:|---:|---:|
| 'start' | -0.46, 3/6 | -0.04, 3/6 | -3.3, 5/6 (2.4) | -5, 4/6 (4) | -2.6, 3/6 (3.4) |
| 'latch' | -0.8, 3/6 | -0.09, 4/6 | -4.8, 6/6 (9.2) | +3, worse 5/6 (7) | +4.3, worse 5/6 (5.1) |
| 'start', `mapLamps` off in both | +0.01, 4/6 | +0.16, worse 4/6 | -0.1, 4/6 (1.2) | +4, worse 5/6 (1) | +2.4, worse 6/6 (0.4) |

- **Where the read is issued does not change its cost (CONFIRMED):** the read is 2 to 5 ms a frame in every
  placement, and main + HUD and fps do not move. 'start' cuts late frames by 3.3 points in 5/6 on the heavy view,
  one window, not confirmed; with the lamps off (a lighter GPU) it is worse in 6/6 at gap p95 and 5/6 at long
  gaps. 'latch' is null. INFERRED: `getBufferSubData` waits behind the GPU process's whole queue, so moving it
  inside the frame only moves the wait. `pyramidLand` stays 'mid'; the knob stays for rechecks.

**The read once the main thread is the limit (CONFIRMED in direction, inside the A/A spread; `r6\aq139h-pace-deep`).**
Step 2's arms (visibility replayed, 221 misses in 18942 replayed frames) with a deep GPU cut stand-in in both
arms and the record: `mapLamps` off and pixel ratio 0.6 (buffer 952x535). GPU 9.2 to 11.4 ms, gap 12.2 to 16.1 ms,
main + HUD 10.6 to 14.1 ms: the main thread is the limit. B = 'skip' against A = 'read':

| fps | gap p50 | gap p95 | main + HUD mean | script p50 | long gaps | GPU mean |
|---:|---:|---:|---:|---:|---:|---:|
| +3.5, 5/6 (A/A 12.0) | -1.3, 5/6 (2.7) | -2.1, 5/6 (4.9) | -1.23, 5/6 (2.24) | -1.2, 6/6 (2.4) | +1, worse 4/6 (4) | -0.47, 4/6 (1.5) |

- **The read arm's spread is the read.** Its windows run 0.38 to 1.29 ms of read a frame, and their mean gap
  follows it: 12.2 ms at 0.38, 12.7 at 0.51 to 0.57, 13.2 to 13.7 at 0.63 to 0.71, 14.4 at 0.93, 15.6 at 1.15,
  16.1 at 1.29. Every 'skip' window is 12.2 to 13.2 ms. The two slowest read windows also have the highest GPU
  (11.2, 11.4 ms; skip's highest is 10.5). INFERRED: the read is how a heavier GPU stretch reaches the main thread.
- **Against the decision rule:** about 1 ms in 5/6 pairs on the gap and main + HUD, but inside the A/A spread,
  because the read arm's own swing sets that spread. The same shift of a few long gaps as the light window.
- **Verdict:** with the GPU cut deep enough, the read costs frames. `pyramidEvery` (main 0403db1fa: a new test at
  most every N frames, inflation grown to cover the older answer) is the shippable form. Next is its build and an
  A/B of 1 against 2 on this stand-in and on the heavy view, watching triangles and GPU for the cost of the older
  answer.

**`pyramidEvery` 2 against 1 (main 1ea1c965e build, real culling, A/A + 6 ABBA pairs + A/A on `aq139h`
[758, 940); `r6\aq139h-every-deep`, `r6\aq139h-every-heavy`):**

| Window | fps B - A (A/A) | main + HUD mean | gap p50 | late | GPU mean | triangles B - A | read a frame A / B |
|---|---:|---:|---:|---:|---:|---:|---:|
| deep stand-in (`mapLamps` off, pixel ratio 0.6), main-limited | +5.3, 5/6 (3.5) | -1.41, 5/6 (0.64) | -1.1, 5/6 (0.9) | -5.6, 4/6 (1.7) | -0.93, 5/6 (0.45) | +0.5 M (+2.6%) | 0.81 / 0.58 |
| heavy view, GPU-limited | -0.74, 3/6 (1.5) | +0.21, worse 4/6 (0.13) | -1.4, 5/6 (1.1) | -6.2, 3/6 (5.5) | -0.04, 4/6 (0.73) | +0.4 M (+2%) | 4.9 / 5.0 |

- **On the main-limited stand-in it clears the rule (CONFIRMED in one window):** +5.3 fps and -1.4 ms of main
  + HUD beyond the A/A spread in 5/6 pairs, for about 2% more triangles and +0.2 ms of `gpu.scene`.
- **On the heavy view it does nothing (CONFIRMED):** the answer there already takes more than two frames, so a
  new test cannot start sooner than every two frames anyway and the reads stay at 4.9 to 5.0 ms a frame. GPU
  drifted from 19.5 to 22 ms in both arms from pair 3 on (no outside GPU use marked); the pairs hold.
- **Verdict:** kept open as headroom, not on by default: one window, and the heavy view needs a GPU cut first.
  Once a GPU cut lands, score it in combination, and with a larger N on views where the answer is slow (the
  read count falls only when N exceeds the answer's latency).

**The lamp loop, range first (main 19011fb94, knob `lampRangeFirst`, on by default).** Aquarius's grid: 462
lamps, 2 m cells, 4.05 lamps per non-empty cell (max 25, none over the cap), 66 with a static shadow tile. The loop
read each listed lamp's terms and near/gobo texels before its bounding-sphere test, which needs only the position
texel; now the range is tested first. The same lamps are skipped: a paused frame hashes the same with the knob on
and off (it alternates between two images, and the knob-off frames are those two). A/A + 6 ABBA pairs + A/A on
`aq139h` [758, 940), A off, B on (`r6\aq139h-range`):

| `gpu.scene` B - A | GPU p50 | GPU mean | main + HUD mean | fps | long gaps |
|---:|---:|---:|---:|---:|---:|
| -0.2 to -1.0, 6/6 (A/A 0.02, 0.71) | -0.61, 6/6 (0.47) | -0.44, 5/6 (1.45) | -0.62, 6/6 (0.96) | +0.61, 6/6 (7.1) | -7, 4/6 (3) |

- **VOID: the whole run was under Windows' Ribbons screensaver** (below). The about 0.5 ms read here is not a
  result; the clean rerun is the combined A/B below.

**A screensaver on the GPU (CONFIRMED, found by Codex).** Ribbons.scr starts after 10 minutes without input and
draws on the GPU: about 5% of the 3D engine, the compositor's share up from about 3% to 6%, and the heavy view's
GPU about 2 ms higher (19.5 against 21.6 ms in the `pyramidEvery` heavy run, same build, before and after it
started). It is in all 16 windows of the `lampRangeFirst` run, 8 of 16 of the `pyramidEvery` heavy run (pair 3 on,
so that run's verdict stands on pairs 0 to 2 only), none of the other Round 6 runs, and every Round 5 recheck load
log (none of Round 4's): INFERRED, the unexplained 2.5 to 3 ms between `aq139h` and r16 above. The old check
marked one process at 10%; neither reached it. Since 66041d381 and 64ce4b1d0: no window starts under a
screensaver, DISTURBED(gpu) also marks outside GPU use summing over 6% or any screensaver, and a disturbed window,
one with no GPU samples, or one whose load line names a screensaver drops its pair or A/A control from the verdict
(`INCONCLUSIVE`). Jordan turned the screensaver off (2026-12-20, about 09:40 Pacific).

**Codex's two levers and the corrected probe read (main 618a745a9, 688478f72).** Both exact, on by default, off
for the A/B:
- `lampFacingFirst`: a non-foliage surface facing away from a lamp (N.L <= 0) gets exactly 0 from it, since its
  diffuse and `lampSpecularGame` both carry N.L; the loop now skips it before its color, gobo and shadow taps.
- `pyramidBlitGate`: the prepass depth is copied only on a frame that can start a test, the only frames that read
  it (an answer is in flight about two frames in three on the heavy view).
- Paused-frame hashes: two byte-identical frames come up with the three exact levers on and with them off (the
  paused frame drifts between several states by itself), so none of them changes a lamp's light in view.
- Off restores the old path only in the merged map program; every other program (players, rig, weapons) keeps
  the new order (`mapTermGate` is true outside `MAP_TERMS`). A whole-app number is a matched build comparison.
- `bakedHwProbe` fixed (Codex): the lamp atlas is a float texture left nearest, so the hardware read was nearest,
  not bilinear. `resolveHwProbe` now sets the uniform each frame only when the bound texture (atlas or occlusion
  store) filters linearly and the GPU can filter it, switching a nearest float atlas to linear once when
  float-linear exists (`window.__it3dBakedHwProbe` logs the mode). Off by default until a pixel diff and Jordan's
  look; the moments stay manual.

**The three exact levers, off against on (main b8d185ee2 build, `aq139h` [758, 940), A/A + 6 ABBA pairs + A/A, no
screensaver, two windows retaken for outside GPU use; `r6\aq139h-exact3`):**

| GPU mean | GPU p50 | `gpu.scene` by pair | long gaps | gap p95 | main + HUD p95 | fps |
|---:|---:|---:|---:|---:|---:|---:|
| -1.61, 6/6 (A/A 1.06) | -1.49, 6/6 (0.87) | -0.8 to -2.75, 6/6 | -13, 5/6 (9) | -7.2, 5/6 (5.2) | -7.3, 5/6 (4.2) | +3.8, 6/6 (5.1) |

- **A GPU win beyond the A/A spread in 6/6 pairs, with fewer long gaps (CONFIRMED):** the heavy view's GPU from
  about 19.8 to 18.3 ms, near its main + HUD (about 17).
- **Second window, the lighter [2528, 2710) (`r6\aq139h-exact3-w2`): the same direction, smaller.** GPU mean -0.85
  6/6 (A/A 0.98), GPU p50 -0.6 6/6 (0.7), `gpu.scene` -0.5 to -1.5 by pair 6/6, main + HUD mean -0.32 6/6; inside
  that window's spread (fewer lamps in reach). All three stay on: exact, and lower GPU in 12 of 12 pairs.
- **`pyramidEvery` 2 with the three on, heavy view (`r6\aq139h-combo-every`, 6 clean pairs): nothing.** fps -0.8
  (2/6), GPU +0.5 (worse 4/6; the older answer draws about 0.3 M more triangles), reads still about 4.2 ms a
  frame: the answer takes about three frames, and the view is still GPU-bound (GPU 18.3, gap about 19). Stays off.
- **`bakedHwProbe` on top of them: nothing (`r6\aq139h-hwprobe`, mode logged effective, linear float store).**
  INCONCLUSIVE by the new rule (Brave on the GPU disturbed five windows), and the four clean pairs show no gain:
  GPU mean -0.25 (2/4), `gpu.scene` +0.4, +0.3, -0.4, +0.05. The probe fetches are not the baked term's cost.
  Off; not exact and no saving, so it is a candidate to delete.

### Check-in, 2026-12-20 08:40 Pacific (for Jordan and Codex)

- **Done since the last check-in:** steps 1 to 3 (above). The heavy view `aq139h` is GPU-limited at 18.6 ms
  against 16.9 ms of main + HUD. The blocking pyramid read costs main thread in proportion to GPU load (4.4 ms a
  frame heavy, 2.3 with the lamps off, about 1 with the lamps off and 0.6 pixel ratio). Moving it within the
  frame changes nothing. Once the main thread is the limit, skipping it gains about 3.5 fps in 5/6 pairs, inside
  the A/A spread.
- **The GPU side:** the map's shading is about 7 of the 14.5 ms scene: the lamp loop 3.6 (its shadow taps 1.0 to
  1.4), the baked term 1.9, the layer blend 1.3 to 1.8. The heavy view needs about 1.7 ms of GPU cut before the
  main thread limits it; the lamp loop alone covers that if half of it can go without changing the picture.
- **Proposed next, in order:** (1) package main with `pyramidEvery` and A/B every-1 against every-2 on the
  stand-in and the heavy view (scored on fps, gap, late, and GPU and triangles for the older answer's cost);
  (2) find the work behind the lamp term (lamps per pixel from the 2 m clustered grid, the shadow taps, the
  atlas fetches) and make it cheaper with the same picture, scored alone and combined with (1); (3) step 4's CPU
  bundle on Live Fire and Recharge, which the Round 5 recheck found CPU-limited.
- **Open:** `scopeLinear` waits on Jordan's look. The `aq139h` GPU is 2.5 to 3 ms under r16's, not explained.

### Round 6 end state (PAUSED 2026-12-20, about 11:10 Pacific, Jordan's call relayed by Codex)

This supersedes the check-in's "proposed next" above. Every A/B below is on one build and one point of view
(Aquarius 139134df, the `aq139h` follow in first person, 1080p, app at AboveNormal), as A/A + 6 ABBA pairs +
A/A, except the lamp-shadows-off screen (A/A + 4 pairs + A/A). It was scored with frames-analyze. Disturbed
windows were retaken or dropped (64ce4b1d0), and no screensaver ran. B is the tested change: the knob on, except
in the lamp-shadows-off screen, where B is the shadows switched off. Results are B − A; the A/A max |delta| is
in brackets.

| A/B (B is the tested change) | Window | GPU mean | GPU p50 | `gpu.scene` by pair | main + HUD | long gaps / tail | fps | Status |
|---|---|---:|---:|---:|---:|---:|---:|---|
| three exact levers off vs on | heavy [758, 940) | −1.61, 6/6 (1.06) | −1.49, 6/6 (0.87) | −0.8 to −2.75, 6/6 | p95 −7.3, 5/6 (4.2) | −13, 5/6 (9); gap p95 −7.2 (5.2) | +3.8, 6/6 (5.1) | clean |
| the same | light [2528, 2710) | −0.85, 6/6 (0.98) | −0.6, 6/6 (0.7) | −0.5 to −1.5, 6/6 | mean −0.32, 6/6 (1.34) | 0 | +0.56, 5/6 (5.7) | clean, inside A/A |
| `lampShadowPacked` off vs on | heavy | −0.5, 6/6 (0.91) | −0.6, 6/6 (0.36) | −0.35 to −1.0, 6/6 | mean −0.65, 6/6 (0.48) | −3, 3/6 (1) | +1.8, 6/6 (2.1) | clean |
| the same | light | −0.52, 5/6 (0.95) | −0.43, 3/6 (0.75) | −1.05 to +0.24, 5/6 | mean −0.64, 5/6 (1.74) | −1, 3/6 (0) | +0.53, 5/6 (8.2) | clean, inside A/A |
| `bakedHwProbe` on, the three on | heavy | −0.25, 2/4 (0.25) | −0.19, 2/4 | +0.4, +0.3, −0.4, +0.05 | about 0 | | −1.9, 2/4 | INCONCLUSIVE: 5 windows dropped |
| `pyramidEvery` 2, the three on | heavy | +0.53, 2/6 (0.84) | +0.1, 0/6 (0.81) | | about 0 | −3, 5/6 (5) | −0.8, 2/6 (4.0) | INCONCLUSIVE: aa0 dropped |
| lamp shadows off (a price, not a candidate; merged map only) | heavy, 4 pairs | −1.85, 4/4 (1.13) | −2.04, 4/4 (1.06) | | | −14, 4/4 (4) | +4.6, 4/4 (3.0) | clean; outside GPU differed by about 5 points between arms in its first two pairs, so it is a rough price |

- **Codex's rescore of the heavy exact-three run:** GPU 19.79 → 18.27 ms, main + HUD 17.52 → 16.65, fps
  48.65 → 53.12. With the packing on top, the heavy view's GPU is about 18.2 ms against a frame gap of about
  18.6. It is still GPU-limited, about 1.6 ms of GPU short of 60 fps, with little CPU margin.
- **The packing's defensible result:** GPU p50 −0.60 ms against a 0.36 ms A/A spread on the heavy view. Its
  GPU mean is inside the spread.
- **Exactness, by paused-frame hash sets** (Aquarius, film 27 s): the paused frame drifts between several
  images by itself, so each check compares sets.
  - The three levers: on and off share byte-identical frames.
  - The packing: on and off share four identical frames; lamp shadows off matches neither set.
  - The facing test also has a CPU-side argument: for a non-foliage surface, N·L ≤ 0 makes both of a lamp's
    terms 0.
  - The packing has a unit test: 4000 cases, edges and ties included.
- **On by default:**
  - `lampRangeFirst` (19011fb94), `lampFacingFirst` and `pyramidBlitGate` (618a745a9).
  - `lampShadowPacked` (58e6021a8, docs/SHADOW-TEXEL-PACKING.md).
- **Off:** `bakedHwProbe` (72402fb29, gated to the bound texture in 688478f72), `pyramidEvery` 1,
  `pyramidLand` 'mid', `pyramidPace` 'off', `scopeLinear`.
- **Caveats:**
  - **One map, one follow, two windows.** The light window's gains sit inside its A/A spreads.
  - **Outside GPU load between arms (Codex, from the `.load.txt` files):**
    - The separate lamp-shadows-off screen (`aq139h-shadows-now`): pairs p0 and p1 had 7.5/2.5% and 7.0/2.3%,
      so that screen is a rough price.
    - The heavy exact-three run: its first two pairs had 2.3/2.6% and 4.8/2.6%, so its result stands.
    - The light exact-three run (`aq139h-exact3-w2`): pairs p2 and p3 had 7.7/2.9% and 8.0/2.9%.
  - **The knobs' off arm only reverts the map:** it restores the old path in the merged map program only.
    Players, the first-person rig and weapons always run the new lamp code, so no whole-app number was taken.
  - **The voided Round 5 recheck:** a screensaver ran through it, so its numbers stand void. The unexplained
    `aq139h` against r16 gap is INFERRED to be that screensaver.
- **Evidence:** run folders and scripts are local (the private `FRAME-RATE-ROUND5-HANDOFF-LOCAL.md`, "Round 6
  end"). The tool changes are 66041d381, 64ce4b1d0 and 29f1bfbbf.
- **Future options on resume, only on Jordan's word:**
  1. A matched whole-app comparison against a build from before 19011fb94.
  2. Then measured CPU work on Live Fire and Recharge.
- **Deferred:**
  - a within-pair outside-GPU sensitivity flag (more than 3 points), not implemented;
  - deleting `bakedHwProbe`;
  - `scopeLinear` (Jordan's look).
- **Parked as before:** Rust, WebGPU and a custom renderer.

## 15. The card (2026-12-24)

All on the RTX 3090 PC, Live Fire 343ac86b paused at 33 s, 1920x1080, Standard, with a GPU timer around each draw.
A picture took the card 13.3 to 14 ms, and 11.3 with everything under Done below (CONFIRMED, pass timer, one load of the
final build). 120 pictures a second needs 8.3.

**Where it goes (ms):** the instanced objects' one batch 2.9, the merged map 1.9, the terrain 0.75, the depth prepass
0.75, the fog 0.85, the occlusion 0.8, decals 1.1, grass 1.0 to 1.4, the outline's line 0.45, the sky 0.35, bloom 0.15, SMAA
0.1. With the map's shading replaced by a flat color the total fell to 9.15, and at a sixteenth of the pixels to 5.97. Corrected 2026-12-25: this said "a pixel is lit 1.27 times on average, so hidden surfaces are not the cost". That does not follow. The
1.27 is an estimate of the extra shading at triangle edges, from the final picture of the opaque map alone: grass and other see-through
surfaces, depth-only draws, players and effects were hidden, and a surface covered by a later one leaves no trace in it. How much hidden,
see-through and hole-cut shading the card does is NOT measured. The flat color test bounds the map's share: about 4 to 5 ms, hidden pixels included.

A total at a sixteenth of the pixels is not the cost of geometry (CONFIRMED on the final build: 7.2 ms there, but the sky
dome alone read twice as slow as at full size). The card lowers its clock when it has little to do (INFERRED as the cause),
so such a reading overstates what does not shrink with the pixels.

**Do not compare the drawing thread's time across hours on the RTX 3090 PC.** The builds of 8:20 and 9:15 AM read 12.2 and
11.4 ms a picture at 9:17 AM; at noon the 8:20 build read 17.2 and the final one 15 to 17, so the change is the PC's and not
the code's. A fixed loop in the thread ran at full speed (33 ms, as in a bare process), and the cause is not known. The PC
dropped out soon after and came back to its BIOS with no drive. The final build's frame rate in play is therefore NOT
measured. Run old and new builds side by side, with the other work on the PC logged beside each window.

**Done, the picture unchanged:**

| Change | Before | After | Picture |
| --- | --- | --- | --- |
| The merged map reads only the layers that show; rare features (Forge chain, wetness, a second control map) get a material of their own (`layeredArrays3d`, `layeredMerge3d`) | 2.81 | 1.96 (the instanced batch) | equal but for 20 pixels where two surfaces lie in one plane, which an untouched copy of the material changes too |
| Grass writes its depth first, holes cut, then only the blades that show are lit (`depthPrepass3d`, `depthOnce3d`) | 1.09 | 0.71 | every pixel equal |
| The outline looks for a player only near one (`outlineShaders3d` TILE_FRAGMENT) | 0.436 | 0.078 | every pixel equal, three moments |

**Two surfaces in the same place.** Streets has a cabinet drawn grey by the merged map and dark by a surface of its own, at
exactly the same depth: the last one drawn shows, and draws go by shader program number, which is the order they compiled in. The first
version of the layer change moved some rows to another program and turned the cabinet grey. Split-off materials now draw right beside the one
they came from (`opaqueSort3d` MERGED_ORDER), so the picture is as it was. Compared on Streets and Aquarius at two moments each, in
16-pixel tiles: old and new differ no more than two loads of the old build do (both up to about 5 to 7% in a few dark tiles).
Live Fire alone did not show it: check a map shading change on Streets too.

**Tried, not worth it:**
- A simpler map surface for Standard (RTX 3090, 1758x989, the main scene pass drawn 12 times a picture so the card keeps its clock, base and changed
  pictures alternating): with ALL of the merged map's shading off the pass fell by 0.5 to 0.8 of 4.2 ms and 0.9 of 3.8 on Streets (263 and 500 s), and by
  0.9 to 2.0 of 5.3 and 0.35 of 6.1 on Aquarius (40 and 95 s). A simpler shader can only save part of that. Not built.
- Standard without its visual extras (Aquarius 40 to 46 s playing, settled, 2 to 4 windows each): 85 fps as it is; 89 with the outline, minimap, occlusion,
  volumetric light, back faces, bloom, light cones and antialiasing off; 91 with the shadow updates and the exposure meter off as well. The drawing thread went 9.2, 8.4,
  8.2 ms. Not measured on a weaker card.
- Decals: leaving the shader where the decal is fully clear saves 0.07 of 1.08.
- The terrain with the same layer skipping: 0.71 to 0.79, slower. The reads then need explicit gradients, and most of its
  pixels show most of its layers.
- The fog: 0.72 of its 0.83 is the light probes read at each of 16 steps. Testing only the regions a ray crosses saves
  0.04 (picture equal). Merging its two walks over the same probes is INFERRED to save about 0.1.
- Skipping lights of zero color, and the ambient read that a later line overwrites: nothing.
- The map's triangles in a better order for the card's vertex cache: 1.24 vertices shaded a triangle against 1.22 at best on
  Live Fire (offline, batches of 32). They already sit well.
- One index for the depth draws with the vertices that share a place joined: 1.24 to 1.12 on Live Fire, 1.19 to 1.09 on
  Aquarius, about 10% of the prepass's vertices, so under 0.1 ms (INFERRED). Not built.

**Open:** a program for the main view without the debug, meter and top-down branches (1 to 2% each, about 15% of the
map's shading together; the meter and the top-down view then need their own); the baked light's 15 regions tested at
every pixel; the depth prepass's vertex cost.

**The first open after a map shader changes.** The card's driver compiles the new programs, on Streets for minutes on
an i9-10850K: one of them takes Microsoft's compiler 30 to 50 s, about half of it in the layer code. A load gave up 90 s
after it started and showed the match with the rest still compiling, and the view then stood still. It now waits as long as any program
finishes (`compileReady3d`), so the load bar takes that time and later opens skip it.

**How to measure.** With `flatDraw` on the map's materials are taken as still, so a changed term does not reach the
card: set `flatDraw` to false in the worker first. The pass timer (`__it3dPerfOn`) and a timer around each draw cannot run
together (WebGL allows one at a time). Timing a paused picture is steady to about 0.05 ms a draw. The finished picture carries
dither that changes each frame, so compare the scene pass's own target, or draw both versions within one frame.

## 16. The drawing thread at High (2026-12-24 night, to 2026-12-25)

Live Fire 343ac86b's fight from 31 s, High, 1920x1080, RTX 3090 PC (i9-10850K), main 674f607c5, playing. CONFIRMED by counting `scene.render`
and by two 5 s profiles of the draw thread: **53.6 pictures a second**, 18.5 ms of thread each. `theater.mjs profile --draw` prints the PAGE's rate
(104 to 110 there), not the 3D view's: never quote it.

| Part of a picture | ms |
| --- | --- |
| Drawing: scene pass 7.0, after-occlusion layer 2.9, moved matrices 0.7, minimap or mask 0.7, exposure meter 0.3 | 11.85 |
| Effects | 3.4 |
| Players | 2.25 |

465 draws a picture, 6.76 ms inside `renderBufferDirect`, our own work for a draw and its WebGL calls together: 86 effect meshes at 12.8 us each, 44 lit meshes at 23.8,
35 lit batches at 21.4, 27 skinned at 23.4. (Corrected 2026-12-25: this said "inside the WebGL calls".) The browser's own WebGL functions are 2.1 to 2.6 ms of a picture
(CONFIRMED, self time in six profiles of that night, the profiler's own cost included), which fits the 1.0 to 1.6 ms of the lean replay in section 12.

**What a third thread could take, on paper (2026-12-25, Jordan's go the same day):**
- The graphics calls alone: out. At most about 2 ms, less what recording and passing them costs.
- The players' pose math alone (clips, pitch, bone matrices): out. 1.0 of the 2.9 to 3.1 ms of players in two profiles, so about 0.8 of the 18.5 ms unprofiled. The rest of the
  players' step is weapons in hand, tags, body effects and motion choice, which read and write the scene.
- Players and effects together, drawing alone on the other side: the only split with a large gain. Its best case is to be measured before it is built, by holding both still on a
  running build while the fight is drawn.

**Its best case, measured (2026-12-25, 4:18 AM; Ryzen 9 9950X and RTX 3090, High, 1920x1080, Live Fire 343ac86b from about 32 s, first person, playing, middle picture of 800 to 990):**

| | Drawing thread | Card (smoothed) | Pictures a second |
| --- | --- | --- | --- |
| As usual | 13.0 ms | 13.7 ms | 52 |
| Players held | 11.0 ms | 13.4 ms | 56 |
| Players and effects held | 8.8 ms | 13.4 ms | 57 |

- The thread loses 4.2 ms, about a third. The card does not move, and 120 pictures a second needs 8.3 ms of both. So on this card a third thread alone cannot pass about 75 a second (INFERRED:
  the card's timer may include waits for commands; a system trace would tell).
- A bound: holding effects also skips the uploads and list changes they cause. The pictures a second say little: that screen runs at 59 Hz.
- Weak points: other work took about a quarter of that processor in bursts, and the three cases did not cover the same film seconds (32 to 41, 32 to 43 and 32 to 36). The three took turns.
- **The i5-13500 and RTX 4080 PC (4:34 AM, a downstream build with main to fb62e0437, diagnostics on, app at Normal, other work at 37 to 50% of the processor; four rounds, every window the same film
  32.1 to 34.4 s, 1919x1079):**

  | | Drawing thread, middle (quietest quarter) | Card (smoothed) | Pictures a second | Draws |
  | --- | --- | --- | --- | --- |
  | As usual | 19.0 (16.7) ms | 15.0 ms | 45 | 475 |
  | Players held | 14.7 (12.9) ms | 13.2 ms | 58 | 431 |
  | Players and effects held | 10.1 (9.0) ms | 10.6 ms | 72 | 416 |

  The processor is the limit there: the thread loses 8.9 ms and the rate goes from 45 to 72. The card's time falls with it, so part of that time was waiting for commands or the 59 fewer draws (which of the
  two is not known). The first window after the load was slow (30.4 ms) and is in the numbers; without the first round the three cases read 16.6 to 20.1, 13.6 to 15.0 and 9.4 to 10.7. For 120 a second
  both sides still need about 2 ms less than this best case.
- Another split, not built (Codex, 2026-12-25): one side keeps the one scene and prepares the next picture whole (poses, effects, matrices, which draws in which pass); the other only owns the card's
  resources and draws from that list. By the profiles about 44 against 56 parts, better balanced than 31 against 69, and no second copy of the scene. In its way: draws three still makes itself, render hooks
  that upload in mid-draw, answers from the card that steer the next picture, and what may be freed when.

**Posing and drawing on two threads: not started.** Today one thread poses (about 6 ms) and then draws (about 12). Side by side a picture
could be ready about every 12 ms, so at best about 80 a second there (INFERRED). What posing hands to drawing was counted over 28 pictures (CONFIRMED): at most 756 objects moved,
of about 30,800; 84 uniforms on 55 materials; 179 buffers; 232 KB. So the copy is small. The work is ownership: the posing thread needs its own players, weapons, effects and
the map's shape for its rays, and what posing reads back from drawing is not counted. Costs: up to one picture of delay, and memory for the second copy (not measured).
First test: players only, on a branch of its own, timed before anything else moves.

**Tried, not worth it:**
- One draw for the depth-only copies and the wall backs: at most 0.9 ms, for a second copy of the map's positions on the card.
- High's guns at twice the texture size: at 1080p the one gun compared up close looks the same, a hair crisper zoomed twice. Standard's sun shadow at half size: thin shadows close up
  (Streets, the slats on the floor at 500.19 s), for about 0.25 GB (from the formats, not measured) and at most a few percent. Jordan agreed to drop both, tentatively
  (2026-12-24). They are kept on the local branch `feat/picture-levels`.

## 17. Where a picture's time really is, read from the whole PC (2026-12-25, morning)

Ryzen 9 9950X and RTX 3090, High, 1920x1080, Live Fire 343ac86b first person in the fight from 28 to 34 s, no third thread, unless said otherwise. "In turns" means a switch flipped between windows
of one open match, so other load falls on both sides alike.

**The three limits side by side.** The drawing thread 13.0 ms, the card 13.8 ms, the browser's graphics process 8.1 to 9.5 ms on its main thread (and 4.5 on the driver's). The first two each look as if they held the rate near 54 a second (corrected below: a 59 Hz screen did);
the third would hold it near 110 with both of those gone. On the i5-13500 and RTX 4080 PC, prepared pictures played back with none of our script came out at about 103 a second and about 60 of them were shown
(CONFIRMED twice, one PC): so taking our script away is not enough for 120 there either.

**The card, pass by pass** (ms at 1920x1080, then 960x540; the card may clock down at the smaller size, so what "does not shrink" is an upper bound):

| Pass | Full | Quarter of the pixels |
| --- | --- | --- |
| Scene (259 draws, 7 to 11 million triangles by moment) | 9.41 | 6.10 |
| Effects after the occlusion | 1.44 | 2.09 |
| Sun shadow | 1.10 | 1.12 |
| Light shafts | 0.93 | 0.46 |
| Occlusion | 0.84 | 0.23 |
| Exposure, bloom, SMAA, outline | 0.76 | 0.67 |
| All | 13.52 | 9.84 |

Three sizes in play, with the card's own meter read beside the timer (2026-12-25, 9:18 AM, High, 28 to 34 s, no refresh ceiling, two windows each, the build with one object layout). In play the clock does not drop at a smaller
size (1,856 to 1,920 MHz), so these ms compare. The timer also counts the card's waits inside a picture, so where the card is half idle "busy x time" is the better number:

| | 1920x1080 | 960x540 | 480x270 |
| --- | --- | --- | --- |
| Timer, whole picture | 15.1 | 12.1 | 10.5 |
| Busy x time a picture | 14.9 | 9.0 | 8.0 |
| Scene pass | 8.5 | 6.9 | 5.9 |
| Sun shadow | 2.2 | 1.5 | 1.4 |
| Effects after the occlusion | 1.4 | 1.3 | 1.1 |
| Occlusion and light shafts | 1.7 | 0.7 | 0.4 |

So about 8 of the 15 ms do not go with the pixels. **It is not the triangles** (2026-12-25, 10:57 AM, 480x270, the same fight, two windows each in turns; every draw call cut to one triangle, or to half its triangles, in the drawing thread):

| | Draws | Triangles | Busy x time a picture |
| --- | --- | --- | --- |
| As usual | 444, 429 | 11.7, 10.6 M | 8.5, 8.3 ms |
| One triangle a draw | 590, 585 | 0.05, 0.04 M | 8.2, 8.3 ms |
| Half the triangles | 531, 553 | 9.0, 9.5 M | 8.6, 9.2 ms |

The cut pictures draw more, because the hidden-map cull reads a depth nobody drew.

**Nor is it the number of cheap draws.** The same fight with the map's depth copies and wall backs drawn again, one entry and one triangle each, so that only the calls and their binds are added (2026-12-25, 11:10 AM, two windows each in turns):

| | Draws added | Card's timer | Busy x time a picture |
| --- | --- | --- | --- |
| 1920x1080 | 0 | 14.5, 14.4 ms | 14.9, 14.7 ms |
| | 64 | 14.3, 14.7 ms | 14.5, 15.1 ms |
| | 193 | 14.0, 14.7 ms | 14.6, 14.9 ms |
| 480x270 | 0 | 8.7, 11.3 ms | 7.9, 8.9 ms |
| | 190 | 11.1, 9.4 ms | 8.3, 7.4 ms |

So a cheap depth-only draw costs the card nothing that shows here, and joining the map's depth copies and wall backs into one draw would save it nothing either. Our own thread's script time moved by more than the
effect between windows (12.6 to 15.7 ms), so this run does not price the calls there. What the fixed 8 ms is, in parts, is below.

**What does cost the card: the pieces inside the batch draws, and the state changes between lit draws** (2026-12-25, 11:21 to 11:41 AM, in turns). A batch draw carries a list: about 30,000 pieces a picture, of which 7,000 to 8,600 draw something and the rest are
emptied by the hidden-map cull. "Again" is one triangle for each piece or draw repeated:

| Added at 1920x1080 | Card's timer without | With | Busy x time without | With |
| --- | --- | --- | --- | --- |
| 30,800 empty pieces | 13.9, 14.4, 14.3 ms | 14.2, 14.2, 14.5 | 14.6, 14.8, 14.6 | 14.7, 14.9, 14.6 |
| The 8,200 to 8,800 drawn pieces again | 13.9, 14.4, 14.3 | **16.6, 16.8, 17.1** | 14.6, 14.8, 14.6 | 15.0, 15.9, 16.4 |
| 125 lit solid draws again, with the textures, programs and values they change | 14.0, 14.6 | **16.1, 15.5** | 14.3, 14.8 | 16.1, 15.4 |
| The same 125 draws again at once, nothing changed between | 14.0, 14.6 | 14.4, 14.3 | 14.3, 14.8 | 14.4, 14.6 |

At 480x270 the pieces add 0.8 ms to the timer (9.5 to 10.4, means of three) and 0.5 to busy x time. Without the 4096 shadow map's draws busy x time falls by 0.8 ms at both sizes. With no draw issued at all, every bind and value still sent, it is 1.2 to 2.1 ms: the meters' floor.
Adding shows what more would cost; that taking away saves as much is INFERRED. It does fit step 4 of round 4 above: its runs cut the pieces to a quarter and gained nothing, because the lookup they needed cost 1.8 ms by itself.

Where the drawn pieces are (97 pictures, a mean of 7,060): the map's depth copies 2,156, its repeated meshes' lit surfaces 2,027, their wall backs 1,994, see-through ones 599, the rest 285. **The same 2,000 pieces go three times.**

**Tried, not worth it: the depth copy and the wall back of a repeated mesh in one double-sided draw** (2026-12-25, 11:49 AM, switched live in 20 batches, four windows each in turns). It draws 5,900 pieces for 8,050 and 16 draws fewer, and the card's timer goes from
14.3, 14.4, 14.4, 14.8 ms to 14.3, 14.2, 14.3, 14.3, the rate from 59 to 60 a second. The shared draw has to be pushed back in depth like the backs, so the lit surface writes its depth again and the copy writes color, which may be where the rest goes (INFERRED).
The picture changes too: 40 to 46 dB against the usual one in six paused views, where the usual one twice gives 64 dB to identical.

**The map's lighting, part by part** (2026-12-25, noon, 1920x1080, one part switched off at a time, two settled windows each). The card's busy time a picture is 15.1 and 15.0 ms with everything on. The whole map in one flat color: 11.0, 11.2. Without the baked light: 13.7, 13.7. Without the light shafts:
14.3, 14.3. The lamps, the texture layers, the fine detail and the ambient occlusion: within a millisecond of the usual, up or down. The rate stays at 57 to 60 in all of them, the flat map included: on that PC the card is not alone in holding it.

**Tried, worse: starting the next picture at once instead of at the browser's animation callback** (2026-12-25, 12:28 PM, i5-13500 and RTX 4080, 120 Hz, High, 1920x1080, six windows each in turns). The drawing thread waits about 2 ms a picture for that callback on average, up to 6. Without the wait it draws more, and fewer of them are seen:

| | Drawn a second | New pictures presented a second | Window updates a second |
| --- | --- | --- | --- |
| Usual | 67, 75, 74, 65, 75, 76 | 74 | 103 |
| At once | 82, 83, 86, 103, 100, 96 | 36 | 45 |
| At once, at most two pictures ahead of the card | 80, 74, 87, 76, 79, 83 | 49 | 103 |

The first column counts draws in play; the other two come from one browser trace of 3 s each, taken at another moment, so a row's columns are not to be subtracted from one another. A canvas on a worker hands its picture over at the browser's own frame signal, so those drawn between are replaced before anyone sees them, and with no limit the card has no time left to put the page on screen.
**A rate counted at the drawing thread says nothing about the screen when the loop itself is what changed: count the canvas's own commits that a presented swap follows**: `Surface::CommitFrame` of the canvas's surface, the start of `Display::DrawAndSwap`, and the time the screen reported for that swap (the end of `Graphics.Pipeline.DrawAndSwap`, the same time `Display::FrameDisplayed` carries; swaps that report one time count once). In the usual loop 79 pictures are handed over a second and 74 presented, one refresh of the 120 Hz screen apart 98 times in the 3 s, two apart 103 times and three apart 18 times. That each holds another film frame was not checked.
Left open: using that wait for the next picture's players and effects, which need no signal, and drawing at the signal. At most the 2 ms, INFERRED.

One picture's 7.3 million triangles at 33 s: map depth pass 1.2 and wall backs 1.1 (33 and 16 batches), grass and plants in the depth pass 0.9, one batch of repeated map meshes 0.65, terrain 0.52, players'
and guns' shadows 0.72, two grass kinds 0.7.

**The graphics process** (Windows' sampled profile with Microsoft's public symbols, 160 pictures). Of the time it spends on our calls: batches 25%, binding textures 20%, indexed draws 14%, instanced draws 6%, vertex arrays 5%.
- Leaving the map batches out saves nothing there (8.1 ms with and without), though they hold 29,980 single draws of which 24,320 are empty. Plain meshes cost the most: without them 5.2 ms.
- Chromium names a texture for its debugger at every bind, with no condition (`GLES2DecoderPassthroughImpl::DoBindTexture`, main, read 2026-12-25): 1.27 of the 1.52 ms the binds take under the profiler, a sixth of
  all our calls. Only fewer binds avoid it. Units chosen better would not: replaying 13 recorded pictures, 1,394 binds a picture as now, 1,233 to 1,290 with a unit for each sampler name, 1,136 at the very least.

**The drawing thread** (the same recording, then one with V8's own names for our functions). WebGL's calls are only about 1.5 of its 17.5 ms under the profiler. About 21% is the engine's slow path for reading a field:
a line of code that has met more than four kinds of object looks the field up in a table every time. No JavaScript profile shows it, it counts as the calling function's own time. It is spread thin: `take` 2.5% of the thread,
the matrix walk 1.3%, three's two `update`s 1.7%, `projectObject` 1.6%, `renderBufferDirect` 0.9%, `send` 0.7%, then some hundred functions. The limit of four is a setting of the engine
(`--max-valid-polymorphic-map-count`).

**One layout for every class of object** (built 2026-12-25; measured in the drawing bench and in the app). An object's fields in the order they were added are its layout, and four layouts at one line is the most the
engine handles fast. A memory snapshot of Live Fire's drawing thread has plain meshes in 38 layouts, skinned ones in 17, instanced ones in 11, geometry in 25, standard materials in 26: listeners, render hooks, `raycast`, depth
materials and our own marks (after-occlusion, matrix walk, draw records) are put on some objects and not on others, in whatever order. `web/threeInternals.ts` (`FIELDS`) now has three's constructors declare them all.
In the bench, whose scene is dressed the same way (more varied than the app's: 175 layouts among its objects, 12 with the fields declared), our draw path takes 0.9 ms against 2.5 warm (best of 200 pictures) and 1.5 against 3.0 to 4.7 with a cold cache; the same
9,634 draws. Raising the engine's limit to 16 instead (`--max-valid-polymorphic-map-count=16`) helped little.
In the app the gain is much smaller (each row a fresh start, four windows; ms are the middle picture; before and one layout ran twice):

| Build | Drawing thread | Card | Pictures a second |
| --- | --- | --- | --- |
| Before | 15.5, 14.2 | 13.8, 14.2 | 42 to 53 |
| One layout | 14.7, 13.5 | 13.9, 14.2 | 41 to 56 |
| One layout, the engine's limit at 16 | 13.2 | 14.3 | 47 to 56 |
| One layout, ANGLE on Vulkan | 35.0 | 23.1 | 19 to 22, and the players' outlines are missing |

So about 0.5 to 0.75 ms (CONFIRMED in two pairs), and the limit perhaps 0.3 more (one run, inside the spread between two runs of one build). These rates were under a 59 Hz ceiling (below), so compare the ms. Layouts in the app went 80 to 16 for objects, 25 to 13 for
geometry, 25 to 9 for materials, 19 to 7 for textures; still split: `geometry.attributes` (36) and the uniform dictionaries (35).
 `draw-bench --layouts` counts them and a test holds it: **a new mark on three's objects goes into `FIELDS`.**

**Slow matrices: understood, and mending them gained nothing.** The engine keeps an array of numbers either as plain doubles or as one object a number. A line of code that has met one array of the second kind turns every array of
doubles it meets into it, even one it only reads (CONFIRMED with a tracer in the app and a repro in Node). On some starts 1,500 to 2,400 of the 25,000 matrices were of the slow kind, on others none. It only spreads inside one family of arrays, so a
mark (a symbol property) on each matrix's array kept all of them plain. Four starts in turns, the app held to one group of cores (below), windows four to nine, with the thread's middle time over a fixed sum's to take out the clock: before 160 and 173,
marked 166 and 169 (13.6 and 13.9 ms marked, 11.9 and 14.5 before). No gain, and every matrix carries the mark, so it is not in the app.

**The card under load, by its own meter** (2026-12-25, 8:02 AM, the same fight, three windows, the PC quiet): 53 to 54 pictures a second, busy 77 to 78%, 1,850 to 1,870 MHz, about 290 W, its memory at full clock, and
its power limit the reason it gives for the clock. So in play it does not idle down: the 14 to 16 ms our timer reads are at full speed. Paused or loading it drops to a few hundred MHz, so a single draw timed on a paused picture reads
about twice too high; use such timings for shares only.

**Shares of a paused picture at 33 s** (a timer around every draw, seven pictures): opaque plain meshes 31% of the scene pass (the merged map 15, the terrain 13), batches 25% (the batch of repeated map meshes 12), see-through ground
decals 13%, draws this timer could not name (our own draw path) 19%. Two decal batches of 21 and 53 quads take most of the decals' share, and they are really seen: hidden, each changes about 120,000 of 2.07 million pixels by more than 1%.
The exposure meter draws the scene again into 192x108 (152 draws) every 250 to 350 ms. A comparison of pixels with a thing hidden has to be read after the see-through layer (`AfterAoPass`), not after the scene pass.

**A screen's refresh is a ceiling, and it was missed until 8:30 AM on 2026-12-25.** The app draws in step with the screen. The Ryzen 9 9950X PC's only screen runs at 59 Hz, so no rate taken there before that time could pass 59, and a picture that takes 13 ms beside one that takes 18 still reads as 50 to 57 a second. The ms
in this file stand; the rates from that PC are floors. To measure without it: `IT3D_BROWSER_ARGS=--disable-frame-rate-limit --disable-gpu-vsync` in the app's `env.txt` (never for looking at the picture, only for timing). Without the ceiling, High, 1920x1080, the same fight:

| Card | Pictures a second | Drawing thread | Card |
| --- | --- | --- | --- |
| RTX 3090 | 61 | 11.8 ms | 14.3 ms |
| RTX 5090 | 78 (78 to 88 but for each start's first window) | 11.5 ms (10.4 in the quietest quarter) | 8.2 ms |

So the card holds the rate on the 3090 and the drawing thread holds it on the 5090. With the fastest desktop parts there are, High does not reach 120: the drawing thread has to come down from 11 to 8 ms first.

**The first seconds of play after a load are the slowest.** On the i5-13500 and RTX 4080 PC three windows one after the other of the same seconds of film read 21.1, 17.6 and 14.9 ms of drawing thread in one start, 14.8, 14.1, 13.6 in another and 19.0, 15.3, 14.8 in a third; the RTX 5090 PC
goes 15.9 to 10.6. Two things follow: compare windows of the same rank only, and what makes them slow is what a viewer meets first. The graphics process is still busy then: on the Ryzen 9 9950X PC its threads that carry no
name take 3 to 8 cores for the first 8 to 12 s after "ready", then 0.2 to 2.5 in bursts (CPU time of every thread, 2 s slices, two starts, CONFIRMED). They are the card driver's own (`nvwgf2umx.dll`, by the module each thread starts in, a third start, up to 5 cores, CONFIRMED). That they are compiling shaders, and that they are what slows the drawing thread, are INFERRED.

**One PC, two speeds.** The Ryzen 9 9950X is two groups of eight cores, and the drawing thread runs faster on the first. The app held to one group, then the other, in turns of one start (High, 1920x1080, the same six seconds, 14 windows): 10.1 to 11.8 ms on the
first, 11.8 to 14.6 on the second, 10.7 to 12.0 left alone; a fixed sum beside each picture 0.080 to 0.085 against 0.100 ms. Windows picks the group, so two starts there can differ by 2 to 3 ms with nothing changed. **Compare builds there with the app held to the
first group** (its processes' affinity mask 65535). Differences of that size between single starts in the tables above are not evidence.

**Made is not shown.** On the i5-13500 and RTX 4080 PC (120 Hz) the kept pictures played back were made 103 a second; the window presented 83 a second (PresentMon) and each present stayed for one refresh (52%), two (40%)
or three and more (8%). At a quarter of the pixels one refresh 78 to 80%. The browser draws the page itself on the same thread that carries out our calls, so our calls delay its presents (INFERRED from the two sharing that thread; not shown by a trace).
**Tried in turns, saved nothing, taken out again** (built on the renderer branch, checked draw by draw against three's, then reverted):
- A list of what the scene can draw instead of climbing its tree in every pass. Written whole at every change it was slower (15.4 ms against 14.0: tracers and trails change the tree about every fourth picture); kept by
  branch, with cheap joins and leaves, equal (13.0 against 12.9). The time is in reading each object's fields, however the objects are found.
- The 4096 shadow map put back only where something had moved (0.5% of it, checked texel by texel): 14.03 ms of card both ways. A plain copy of the map is cheap.
- The canvas without its own antialiasing and alpha: 14.2 ms of card against 13.8, two starts of the app.

**The drawing thread as a tree** (the recording of the build with one object layout, High, 21.6 s, 143,788 samples, shares of the thread): drawing the passes 50.7% (the scene pass 35, of it our draw path `take` 12.6, climbing the tree
`projectObject` 6.2 and the shadow map 4.9), the matrix walk before them 5.9, effects 17.4 (spread over a dozen layers, the largest 3.7), placing and posing the players 13.3 (bodies 4.6, body effects 2.0, motion 1.2, weapon 1.1), the camera, the dead and Forge props 4.
Pure bone arithmetic is about 10% wherever it is called from: the pose 2.6, the bones' world matrices 2.2, the skeletons' matrices 3.6, the body spheres 1.5.
**Leave the first two seconds of a recording out**: V8 lists every function it has when the recorder attaches, on the page's own thread, and that time is counted under whatever function was running (10% of the whole recording under one small Oddball function).

**The players' bones are not a thread's worth of work.** A bench of the bone arithmetic alone (`web/scripts/bone-bench.mjs`, seven players, cold cache): blending the clips 0.28 ms, giving the bones their pose 0.11, their world matrices 0.15, the skeletons' matrices 0.13:
under 0.7 ms a picture. Leaving out the terms that are always 0 takes the last from 0.13 to 0.08 with the same bits out (`skinPlain`, `matrixWalk3d.ts`; every skeleton of the Live Fire film qualifies: 77,318 of 77,318, `window.__it3dSkinning.plain`). Everything in
flat arrays would save about 0.3. So a posing thread would win no more than that.

**What a draw costs us, by material** (a timer around each, 178 pictures of the fight, Ryzen 9 9950X): 435 draws a picture through our draw path at 8.5 us, 3.7 ms, and 7 through three's at 28 us. No material stands out: the largest group, the map's depth batches, is 0.2 ms, the players' shadows 0.2,
the merged map 0.17, the map's layered batches 0.16, then a tail of some three hundred groups under 0.05. So this part comes down with fewer draws or a cheaper draw for all of them, not by mending one material.

How to read these recordings again: `wpr` with processor samples and stacks (0.12 ms), plus V8's provider `57277741-3638-4A4B-BDBA-0AC6E45DA56C` for our function names; `xperf -symbols` with Microsoft's
symbol server for `msedge.dll`. A build made with `IT3D_PERF_BUILD=1` keeps readable names. Recording slows the page by about a third to a half, so read shares, not milliseconds.

## 18. How a finished picture reaches the screen (2026-12-25, afternoon)

Read from eleven browser recordings of the same fight (i5-13500 and RTX 4080, 120 Hz, High, 1920x1080, Live Fire 343ac86b first person) and from the source of Chromium 159.0.8154.113, the version inside WebView2
159.0.4402.78. No new run. "Shown" is new match pictures the screen reported.

**The browser's rules** (CONFIRMED in the source, seen in the recordings):
- A canvas on a worker may have two pictures the browser has not acknowledged. A refresh signal read with two out is refused, and the next chance is the next refresh.
- The refresh signal and the acknowledgment come by two connections into one queue, and only the first letter of a connection is read at a time. When a picture reaches the screen the browser sends two notes in front of the
  acknowledgment, just as the next picture starts, so the signal is read first and the start refused though the acknowledgment has arrived. In the fast recording that is 92 of 111 refusals in 3 s; the refusals cost the thread about a fifth of its time.
  Any turn between two pictures lets it read the acknowledgment.
- One window update may be in flight, and it waits for the calls of the picture it shows. The graphics thread that carries out our calls also reads pixels back for the hidden-map cull and paints the page: 11.6 ms a
  picture (our calls 6.1, read-backs 2.2, the page 1.3, the update itself 0.6), against 9.8 on the drawing thread and about 10 on the card.

**The page changed on every refresh for nothing.** The damage ring's full-view canvas was cleared on every page frame, arcs or not. The player followed takes no hit in the recorded seconds, and over the match a player has an arc
up 19% of the time alive. It was the only new thing in about half of the page's frames that had one (82 a second, 43 without it). The timeline's playhead moved 30 times a second by a tenth of a pixel; by whole pixels it is about 3,
which leaves 19. Both now stay still while they show the same (`arcLayerStale`, `atWholePixel`).

**A model of these rules, fed with each recording's own costs,** comes within about 8% of the recorded rate in ten of the eleven, nearly always above it (it is wrong for "at most two pictures ahead", 62 against 49). Hiding the page was measured at +8% and
came out at +7%. Its forecasts, all INFERRED until measured, shown a second:

| Change | Fast recording (75) | Slow recording (50, the model says 53) |
| --- | --- | --- |
| The next picture placed ahead of the signal | 82 | 53 |
| The page quiet (ring and playhead) | 82 | 56 |
| The hidden-map answers read every other picture | 76 | 56 |
| Ahead, page quiet | 91 | 57 |
| All three | 96 | 57 |
| All three, and 20% off the drawing thread | 106 (the card stops at about 100) | 68 |
| Two window updates in flight (a browser switch), in any combination | 0 to 6% fewer, at best 1% more | the same |

- **A faster drawing thread alone does not show more**: the graphics thread is 91 to 97% busy, so the extra pictures pile up behind it (59 to 85 shown against 75). That is also why starting at once showed half (section 17).
  First take work off the graphics thread, then the drawing thread's savings count.
- The slow recordings run the same calls 1.5 to 2.2 times slower on every thread, with the threads on a processor 98 to 100% of that time. A recording did not settle why. Probably section 24 (INFERRED): with nobody at the PC, Windows runs everything on the slow cores.

**Measured that evening** (one build, the three switched in turns, four laps of 3 s each, the PC busy with other work, 1920x1080 at High). About a tenth more, and noisy:

| State | Shown a second | Graphics thread, ms a picture |
| --- | --- | --- |
| Before | 46 | 20 to 23 |
| Ring and playhead still | 50 | 15 to 17 |
| And the hidden-map answers read behind a fence (`cardRead3d.ts`: a small context of its own, asked only once the card is done) | 52 | 15 to 17 |
| And the next picture placed ahead | 50 | 15 to 17 |
| And the answers read every other picture | 50 | 15 to 17 |

- The graphics thread was still 88 to 98% busy: it held the rate. Of 15.2 ms a picture, 10.5 were our own calls, which section 19 takes up.
- **Placing ahead gave nothing because it threw its work away** (CONFIRMED by a count: 208 pictures placed and dropped beside 533 drawn, 3.5 ms a drawn picture). The gate compared a picture placed for "the signal less the placing time" with the
  film at the signal itself, so once placing took 8 ms or more, the gate's own limit, every one was made anew.
- **The gate now compares like with like** (`FilmClock.forecast` and `acceptPlacement`, `SignalClock.waitAfterPlacement`): the picture is placed for the film time it is expected to be drawn at, and accepted against that. Same fight, one start,
  three matched laps: 53 shown a second with it, 44 with the old gate, 52 with placing ahead off; 8 to 17 placements dropped in five seconds instead of 36 to 45. So it no longer loses, and it gains nothing while the drawing thread has only 1 to 2 ms
  a picture to spare. It stays off (`poseAhead`) until a quiet PC shows its gain.
- **The fence way was given up for good at the first late answer.** A load keeps the graphics thread busy for minutes, so one start in three read its answers through the old 2D canvas for the whole viewing, at 3 to 3.5 ms a picture instead of 0.4.
  A missed deadline is now tried again after 1, 2, 4 seconds and so on, up to 32; an error or a lost context still ends it.
- Tried that evening and not kept, none of them outside the noise of about 4 a second: bodies placed once and reused, textures kept on shared units, only the used part of the particle buffers uploaded, the outline mask's roots skipped,
  the page's HUD painted on the drawing thread's message.
- **The name tags cost more than anything else on the page.** Measured the same night with section 19's pieces in, one start, the three ways in turns over three laps of 3 s:

  | Name tags and markers | Shown a second | Page frames a second | Graphics thread, ms a picture |
  | --- | --- | --- | --- |
  | As they are, page elements over the picture | 57 | 57 to 70 | 13.4 |
  | Not shown (`display: none` on their layer) | 69 | 15 to 16 | 9.2 |
  | Each on a layer of its own (`will-change: transform`) | 59 | 58 to 69 | 12.4 |

  Not shown was ahead in every lap (by 8, 9 and 20). Each picture moves the labels' page elements (`labelRenderer3d.ts`, played on the page by `mirrorDom.ts`), so the page sends a frame of its own after nearly every picture: a second window
  update, the labels' tiles painted anew, and the tags a refresh behind the players. Pictures waiting for those updates lose at most half a picture a second; the work itself is the price. A layer for each tag keeps the updates and most of the
  painting. The way out is to draw the tags as part of the 3D picture. The gain on a quiet PC, where the card is the limit, is not measured.
- **What else runs on the PC sets the rate more than any of this.** Sixteen turns with the threads left alone, raised in priority or kept on the fast cores: shown = 75.6 less 0.378 for each percent of the processor other programs
  use (r -0.945), and the four ways lie within 3 pictures of each other once that is taken off. On the slow cores it is 46 where 61 was due: Windows already puts the busy threads on the fast ones while somebody uses the PC (section 24). No core or priority setting ships.
- The card needs about 10.5 ms (timed with a dummy job queued ahead of the picture, so that it never waits for our calls); its timers read 12.6 to 13.4 as usual, because they count that waiting.

## 19. The map's pieces named by their draws (2026-12-25, evening)

**Why each piece was dear** (CONFIRMED in ANGLE's source). A batch is one `multiDrawElementsWEBGL` over many pieces, and its shader asks `gl_DrawID` which piece it draws. Direct3D 11 has no such thing, so ANGLE keeps it as a uniform:
every piece that is not empty costs an upload of the program's whole block of vertex uniforms and a draw of its own, 7,000 to 8,600 a picture, and every vertex reads its piece's number and matrix from two textures.

**Now** (`pieceStream3d.ts`) the matrices are a vertex stream that steps once a piece, the very array three keeps for its texture, and each entry of the multi-draw says where in the stream it begins. Nothing is uploaded for a piece, no vertex
reads a texture for its place, pieces the cull emptied are left out, and neighbors with the same triangles and consecutive ids go out as one entry. That leaves about 3,700 entries for 7,000 pieces. The same pieces, matrices and order.

The call (`multiDrawElementsInstancedBaseVertexBaseInstanceWEBGL`) belongs to a draft extension that Chromium offers only with `--enable-webgl-draft-extensions`, so the app's window starts it with that switch (`window_windows.go`). In a browser
without it `installPieceStream` changes nothing and the old way draws. 48 of about 450 programs read the stream.

**Measured** (one build started three times: with, without, with; i5-13500 and RTX 4080, High, 1920x1080, Live Fire fight, first person, the PC busy):

| A picture | Old way (3 recordings) | Named (6 recordings) |
| --- | --- | --- |
| Shown a second | 37.0 | 43.8 |
| Our calls on the graphics thread | 12.2 ms | 9.3 ms |
| Drawing thread | 18.8 ms | 15.7 ms |

- **The picture is the same.** At three paused moments the two ways differ by 54.4 to 55.2 dB, two starts of the same way by 54.4 to 55.4: grain at edges, nothing else.
- What the card itself saves is not settled: 9.2 and 9.3 ms in the first start, 10.9 and 11.4 in the third, against 11.4 the old way. The dummy job was shorter than our calls took that evening, so the timers may still hold waiting.
- **The first open after the update compiles every shader once more** (the switch changes what the browser keys its stored shaders by, INFERRED): ten minutes on that busy PC, about two afterwards.
- Gathering equal pieces that do not stand next to each other would leave about 3,000 entries of the 3,700, and sorting by natural neighbors saves a tenth of the pieces: neither is worth its bookkeeping.

## 20. Shaders kept between starts (2026-12-25, night)

**The browser threw its stored shaders out of memory at every start** (CONFIRMED in Chromium 159's source). The graphics process reads the whole store on disk into memory as it starts, newest first, whatever its memory limit. The first program
compiled after that cuts the memory down to its limit, beginning with the newest. With 1 GB on disk and 256 MB in memory, one new shader made nearly every program of the match compile again, at every start. Both limits are now 512 MB
(`webviewShaderStoreKB`, `window_windows.go`), so what is on disk fits in memory.

The same match opened at High with the PC busy: 205 and 244 s before, the graphics process at 636 and 796 s of processor time; 126 s and 330 s once the store fitted (that start with both limits at 1 GB, because the store was already over
512 MB, and with the PC less busy, so the processor time compares better than the clock).

**A store far over its limit is thrown away whole.** Chromium drops the store when it holds over 80 MB more than the limit (`backend_impl.cc`, `CheckIndex`), it does not trim it. The first two starts with the 512 MB limits on this PC took
449 and 386 s, the graphics process at 3572 and 3180 s: the first found the old large store, dropped it and saved nothing of its own (CONFIRMED: every program in the store dates from the second start). The app now reads the store's size
before it opens its window and lowers a large store's limit by 64 MB a start (`shaderStoreKB`), so nothing is lost at once.

**Most compiled programs never reached the disk** (CONFIRMED 2026-12-26 in Chromium 159's source, on a bare page and in the app). The page asks for each compile with `KHR_parallel_shader_compile`, which gives every link a completion query. The
graphics process collects finished links as it switches to the page's context (`GLES2DecoderPassthroughImpl::MakeCurrent`, `ProcessQueries`), and sets the function that writes a program to disk only after that (`CommandBufferStub`). A program
found finished in that moment is never written, and with many compiles running that is most of them. So a session could save nothing, and a match's third and fourth opens still compiled dozens of programs.

**Now** (`keptShaders3d.ts`) the page takes a program out of that query before the browser finds it finished. A page holds at most 128 completion queries and drops the oldest for a new one, so 128 links of empty programs push a real one's out.
From then on its state is asked for directly, which the browser answers after the writing function is set. The page looks every 15 ms: finished programs leave the front of the line, and only one that stands still for a whole look is pushed
out. A push costs 0.1 to 0.3 ms on the calling thread.

Live Fire at High, 1920x1080, on the second PC (RTX 3090, Ryzen 9 9950X), from an empty store:

| | First open | Second open | Programs stored after each |
| --- | --- | --- | --- |
| Before (a third open took 98 s, a fourth 91 s) | 202 s | 111 s | 276, 353 (396, 419) |
| Now, another job on 20 of the 32 threads | 164 s | 86 s | 375, 423 |
| Now, the PC quiet (the fix's first version) | 129 s | 56 s | 381, 411 |

- The clock depends on what else the PC runs. The graphics process's own processor time does not: 188 and 141 s in the third and fourth open before, 82 and 59 s in the second open now.
- 35 of the match's 446 different programs are still never written: effects and small map programs, about 10 ms each when compiled alone. Everything that costs time is.
- The stored programs are keyed by browser version, card and driver version, so an update of WebView2 or of the driver still compiles every map once more.

**Each surface is compiled once, with the reflections it ends up with** (2026-12-26). The map used to be compiled with a stand-in reflection for its own reflection pictures and then again with the finished ones; players and weapons were compiled
with every reflection they might carry. Three steps, each with a switch read when a map loads (`perfToggles3d.ts`), all on:

- `oneMapCompile`: the table the finished reflections live in is made before the first picture is taken, empty, so the map's materials start with their final program (`Lighting.prepareMapProbes`). Native maps only; a Forge map keeps the old order.
- `onePlayerCompile`: armor, held weapons and their paint are warmed with the reflection each copy really carries (`playerProbe3d.ts`).
- `skipShadowColorCompile`: the copies of a batch that only cast a shadow no longer get a color program. Seven programs of Live Fire at High belonged to such copies, among its most expensive, and none was ever drawn.

Live Fire at High, 1920x1080, on the second PC (RTX 3090) with its processor full with another job:

| | Programs | Written to disk after an empty start | Graphics process, empty store | Graphics process, full store |
| --- | --- | --- | --- | --- |
| Before | 456 | 387 (11.9 MB) | 1,692 s | 126 s |
| The map once | 421 | 344 (10.1 MB) | 1,198 s | 92 s |
| All three (this row with the PC quiet) | 390 | 333 (8.0 MB) | 996 s | 85 s |

The seconds are processor time over all threads, not waiting time: that first open took 123 s on the clock and the next one 60 s. Pictures were compared at 29 places on two maps at both quality levels: the same, and no program linked while a match was shown.

**A program is not deleted while it compiles** (2026-12-26). The graphics process answers `deleteProgram` only once the program's link is done, and its one main thread stands still until then. A material thrown away during a map's first open so
waited behind the whole queue. On a busy PC that took over 90 s, the browser ended the graphics process as hung, the window came back on Home and the load was lost (CONFIRMED: the browser's crash record of that moment names the call).
`keptShaders3d.ts` holds such a delete until the program is done; `window.__it3dHeldDeletes` on the draw thread counts them. Live Fire's first open has none on a quiet PC.

## 21. The name tags drawn in the picture (2026-12-25, night)

**What they cost** as page elements is in section 18: each one moves when the camera does, so the page sent a frame of its own after nearly every picture.

**Now** the draw thread draws them itself, after everything else in the picture (`replayScene3d.ts`, `drawLabels`). Each layer lists what its markers show, part by part (`navMarks3d.ts`, the lists the video export already painted from), `labelRenderer3d.ts` places them as
before, and `labelPaint3d.ts` turns every part into a quad of one texture. A picture's labels are one draw (`labelPass3d.ts`). Nothing of them reaches the page, and a tag stands where its player does in the same picture.

- **The tiles** (`labelSheet3d.ts`). An icon or a name is painted once on a 2D canvas and copied into a sheet of 2048 x 1024 texels (2048 x 2048 when that is full). Every look the match can show is painted while it loads (step `label-tiles`; 64 tiles in about
  28 ms on a test page with 40 kinds of label). A text that keeps changing, a distance or a countdown, is set from its letters' tiles. The tiles are painted again once the view has been over 10% larger or smaller for 30 pictures.
- **The page's look.** Both ways were drawn in the same browser for 40 kinds of label and compared:
  - A browser draws light text heavier than its shape, by the lightness of its color and the PC's own text settings (contrast and gamma). The sheet holds shapes without color, so the painter asks the browser once for each ink how heavy it comes out (`inkWeight`)
    and takes the letters' cover to that power. Without that the text held 78 to 93% of the page's ink, with it 95 to 105%.
  - `font:` resets a `line-height` written before it, so the markers' lines are as high as the font sets them. A canvas gives a font's rise and fall in whole pixels, so they are measured at 2000 px. Texts stand within 0.03 px of the page's layout, pings within 0.5
    (the font's line gap, which a canvas does not tell).
  - A marker's opacity applies to the whole marker. A docked pad's badge and its arrow are one quad for that reason: as two at 70% each, the white glyph shone through the arrow.
- **What stays HTML:** everything while the scene runs on the page's own thread, the name plates of the view from above, and the analysis labels.
- **They have the picture's resolution.** At Native that is the screen's own. With Resolution at 1080p or 1440p in a larger window they are as soft as the picture.
- **The switch:** `__it3dPerfToggles.labelsInPicture = false` on the draw thread brings the HTML ones back, to compare.

**Measured** (2026-12-25 and 26, High, picture 1920 pixels wide, Live Fire's fight at film 29.3 to 32.8 s in first person, four laps of each way in turns, one start of the app):

| | HTML | in the picture | labels hidden |
| --- | --- | --- | --- |
| Quiet second PC (RTX 5090, Ryzen 9 9950X, no screen limit), pictures drawn a second | 94.8 (90.9 to 96.7) | **108.9** (102 to 114) | 107.4 (104.6 to 112.8) |
| First PC (RTX 4080, i5-13500, other programs taking 32 to 64% of the processor), the same | 53.5 (52.0 to 55.4) | **58.6** (57.1 to 60.0) without its first lap, 54.7 with it (43.0) | 62.1 (58.5 to 66.1) |
| First PC, pictures the browser showed a second (its own trace, 3 s each, counted by a second reader) | 54.1 | **61.9** | |
| First PC, frames a second the page sent on its own | 48.3 | 10.3 | |

The first lap in the picture on the first PC was the first of all laps after the match opened. What slowed it is not known, so both means are given.

Compared at the same paused moments the two ways differ by 0.04 to 0.14 of 255 on average, only at the labels, on both PCs, and in a Strongholds match too: pings (one of them off screen), a countdown, a docked pad, zones with their capture rings, seen from both
teams' eyes. Not seen in the app yet: an exported frame.

**The two teams' colors come from the page, and the draw thread got them only once, as a match opened.** With one color per team they change places when the player followed is of the other team, so from then on the draw thread painted with them swapped: zone and flag
icons in the HTML way as well (since the scene moved to its own thread), and in the picture the distances and pings too. Every later change of the page's root colors is now sent on (`themeWire.ts`), and a zone's or flag's icon is painted anew when they change
(`objectiveNavpoints3d.ts`). A setting that only changes a page variable reaches the draw thread the same way.

**Left:** the page still sends about 10 frames a second of its own. The score bar's clock is one source (every 30 film frames); four bursts in the fight are INFERRED to be the reticle's full-view canvas (`ReplayHud3d.tsx`).

**Where the drawing thread stands with all of this in** (2026-12-26; the middle picture of each lap above, without a recorder): 8.0 to 8.9 ms on the quiet second PC (placing 2.6 to 2.8, drawing 5.3 to 6.1) and 15.1 to 16.3 ms on the busy first one (4.4 to 4.6 and
10.7 to 11.7), where the thread is what holds the rate. By a profile of the first PC, scaled to 15.5 ms: scene pass 4.4, effects 2.7, players 2.1, late pass 1.7, sun shadow 0.95, the rest of placing 0.75, outline mask 0.6, other passes 0.5, matrices before drawing 0.5,
exposure meter 0.25, outside the picture 0.9. By kind of work: walking the scene tree 2.8, our draw code 2.25, WebGL's own calls 1.55, values to the card 1.4, the loop around the draws 0.75. The next limits there are the graphics thread (9.4 to 10.2 ms a picture) and the
card (about 9.4).

## 22. Hidden objects out of every walk, and what was not worth keeping (2026-12-26, night)

**The scene holds three hidden objects for each one that shows.** In Live Fire's fight about 5,000 hidden ones stand beside 1,500 shown (weapons put away, pools waiting for their effect, copies of armor). Every render, the sun's shadow and our own walks went past
each of them to read that it is hidden, five or six times a picture.

**Now** every object keeps the list of its children that show, and the walks, three's and ours, go over that (`SHOWN` in `web/threeInternals.ts`, `shownChildren3d.ts`). A child that joins or leaves drops the list. `visible` is a setter that counts how many children
differ from the list, so one that is hidden and shown again before anyone walks leaves it good: that fight has 180 of those a picture. The shells over the armor are lit once now and not shown and hidden in every picture (`shellMerge3d.ts`), so 5 lists are made anew a
picture where it was 21.

- **Exact.** `window.__it3dShownLists.mode = 1` on the draw thread compares every kept list with a new one before it is used, and `faults` names those that differ. None of about 18 million differed (two PCs, five matches, both qualities). Four paused moments drawn both ways are
  the same to the last pixel. `mode = 2` switches the lists off, to time them.
- **A new mark on three's objects goes into `FIELDS`**, and code that edits a child list in place calls `forgetShown`.

**Smaller steps with it:**
- A value that many shaders share (the camera, a light, the fog) is read once for all of them in a render, and not once per material: 2.64 to 2.50 ms in the drawing bench.
- The draws our own path left to three were 6.5 of about 430 a picture and took 7% of all draw time: charms cast their shadow with a material of their own, and trails rewrite their index. Both go through our path; 0.6 a picture are left.
- The red reticle's wall test asks the wall that answered last time first. A particle pool with nothing playing closes its frame at once. A player's life, loadout, abilities and hand are looked up in his own entries of the film: 3 to 8 times as fast, the same answer in 443,000
  lookups over four matches.

**Measured** (High, 1920x1080, the fight at film 29.3 s, windows of 12 pictures in turns, three rounds, one start of the app):

| | every child walked | kept lists |
| --- | --- | --- |
| First PC (RTX 4080, i5-13500, other programs taking 26 to 48% of the processor), the drawing thread's time a picture | 16.4 ms | **16.0 ms** |
| Second PC (RTX 3090, Ryzen 9 9950X, the screen's 59 Hz), the same by its profile | 18.5 ms | **17.5 ms** |

**Measured and not kept:**
- **Joining draws** (depth copies, minimap dots, grass into one call each): 433 draws a picture became 349, and the thread gained 0.1 ms, less than one round differs from the next. The graphics thread gained nothing: INFERRED that the browser hands a joined draw's parts to Direct3D one
  by one.
- **Marking the players' materials as unchanging:** nothing.
- **Leaving out effects outside the view:** they cost 0.15 to 0.19 ms in all.
- **Placing effects on another worker:** shots, flights and the weapons' idle effects take 0.57 ms a picture offline; putting a finished recording of the same pictures in place takes 0.21. The most a worker could save is 0.36 ms, before it hands anything over.
- **Holding players nobody can see:** their bones are held already, and what is left is about 0.05 ms.

**Where the drawing thread stands** (first PC, High, the kept lists, the browser's own trace, two recordings of 3 s): 13.6 and 13.8 ms of processor time a picture (the middle one 13, nine of ten under 17.5), the graphics thread 9.0. By share: the main pass 31%, effects 15%, the pass
after the occlusion 13%, players 12%, the sun's shadow 5%, the outline mask 4%, matrices 4%. 120 pictures a second need all three, this thread, the graphics thread and the card, at 8.3 ms.

## 23. What draws, and how, is kept from one picture to the next (2026-12-26, morning)

**Half of what the walks still met draws nothing:** bones, groups, a map's empty nodes. Every object now also keeps the flat list of the meshes, lines, points, sprites and lights under it, in the order a walk meets them (`DRAWS` in `web/threeInternals.ts`). The main pass,
the sun's shadow, the pass after the occlusion, the outline mask and the hiding of players go over that one list. A change of visibility or of a child marks the object and those above it, and the next use makes only the marked lists again.

**A draw's entry stays with its mesh** (`drawItems3d.ts`). Three hands the entries of its draw list from object to object, and asks each object for its place, its bounds, its order and its material's program again in every render. An entry now keeps the numbers it was worked
out from. A render compares them and works out again only what moved, by three's own sums and in three's order.

**What the card has is not asked twice.** A buffer says itself which version the card holds, where three looked it up per attribute and draw. A scene's light arrays, its fog and the clip planes go to a program once per camera, and only when they moved. The opaque sort takes one
note per entry and looks nothing up while it compares. A map's level-of-detail cell is asked again only once the camera has gone as far as the cell was from its next edge.

- **Exact.** `window.__it3dShownLists.mode = 1` on the draw thread compares every kept list, buffer and entry with a fresh one before it is used: 55.4 million on Live Fire (High and Standard) and Outlook (High), none differed. Offline, `draw-bench.mjs --check` compares all the card holds at 41,000 draws
  over three scenes: none differed. `mode = 3` puts the way of section 22 back, to time it.
- **Measured** at High, 1920x1080, in a Live Fire fight, four laps in turns: on the first PC (i5-13500, RTX 4080) a picture takes 10.64 ms of the drawing thread where it took 11.74, on the second (Ryzen 9950X, RTX 3090) 10.07 where it took 10.64. Faster in every lap on both.
  The slowest tenth of the pictures takes 1.5 ms less on the first and about 0.9 ms less on the second.
- **For code that draws:** `add`, `remove` and `visible` need nothing. A child list changed in place needs `forgetShown`. An attribute's version moves by `needsUpdate` alone, and a geometry's attributes by `setAttribute` and `deleteAttribute`. A `Group` with a draw order makes
  every pass walk again (none has one today). A wrapper put around `renderer.renderBufferDirect` later on switches the kept entries off.

**Where the drawing thread stands with it** (same scene and PC, read from a profile, scaled to a picture of 10.0 ms):

| Part | ms |
|---|---|
| scene pass (about 250 draws; its shadows 0.29, working out what is in view 0.24) | 3.25 |
| pass after the occlusion (about 90 draws) | 1.35 |
| matrices of what moves | 0.44 |
| outline mask, blur, red reticle | 0.49 |
| the rest of the drawing half | 0.27 |
| effects placed (projectiles 0.53, grenades 0.29, idle weapons 0.25, shields 0.25, pads 0.14, others) | 1.81 |
| players placed (body 0.37, body effects 0.26, weapon 0.12) | 1.23 |
| labels, minimap, map props, glows, settings, occlusion questions | 0.50 |

No part of this thread is large on its own any more. A draw of the scene pass costs about 6.5 µs, spread over looking at the object, comparing, and the calls to the browser.

**The graphics thread, by function.** Windows' own recorder, read with Microsoft's symbols, on the second PC (Live Fire, High), twice on the same morning with the same film and the same calls:

| Part of the graphics process's main thread | First recording (8.2 ms a picture) | Second (5.9 ms) |
|---|---|---|
| sending a program's block of values again (`UpdateSubresource`, mostly from ANGLE's `StateManager11::updateState`) | 2.4 ms | 0.35 ms |
| the rest of setting a draw's state (`updateState`) | 1.54 ms | 1.68 ms |
| naming textures: Chromium calls `glObjectLabel` at every `bindTexture` | 0.65 ms | 0.75 ms |
| the map's pieces, once their batch's state is set | 0.05 ms | about the same |

On Direct3D 11 a program's values are one block for each shader stage, and one changed number sends that stage's whole block again at the next draw. The first recording made that look like the next thing to remove.

**It is not: sending no values at all saves nothing** (the bound, measured before building anything). The page held back every number after the first pictures, or only those all programs share, or the texture binds, in turns on one build:

| Held back | Graphics thread, ms a picture, playing | Standing still |
|---|---|---|
| nothing | 6.3 (one window) | 4.86 |
| the values every program shares | 5.9 | 4.90 |
| every value | 5.6 to 6.0 | 4.76 |
| every texture bind | 4.9 | 4.18 |
| both | 4.6 | 3.6 |

- Values: at most 0.1 ms with the picture standing, where the comparison is cleanest. A first run with shorter windows agreed. Texture binds: 0.7 ms standing, and only if all of them went. A picture binds 955 textures; with the most useful 32 kept in place 668 would be left.
- The driver has two ways of taking those uploads. In the first recording it spent 1.6 ms a picture on this thread while its helper thread kept polling for work; in the second 0.45 ms, and the helper waited to be woken. The first was made in a session's fourth match, with the graphics process held to
  four processor threads during the first one. What decides it is open (TODO 4i). The first PC, sampled while a match played, spends 9% of this thread in the driver, as in the second recording.
- So a share read from one recording is a lead, not a saving. Take the work out first and time that.

## 24. With nobody at the PC, Windows uses only the slow cores (2026-12-26)

**On a processor with fast and slow cores, Windows 11 moves every program to the slow ones once the mouse and keyboard have rested for a while** (CONFIRMED on an i5-13500, Windows 11 build 26300). It calls this user interaction-aware power management; the switch is in Settings,
under Power & battery. Somewhere between 23 and 58 minutes after the last input, all work ran on the eight slow cores and the six fast ones stood idle, whatever a program's priority. The app's start took 5 to 6 minutes there: its HUD icon step 5 minutes instead of 35 seconds.

| The same job, nobody at the PC | As it is | Asked for speed |
|---|---|---|
| a second of arithmetic | 1.02 s, slow cores only | 0.70 s, fast cores only |
| PowerShell starting and compiling | 7.3 s | 3.7 s |

A program that asks Windows to keep its speed (`SetProcessInformation`, power throttling, execution speed off) stays on the fast cores. High priority does not do it, keeping the PC or the screen awake does not, and what a program starts does not inherit it.

- **The app asks for itself** (`internal/awayspeed`, `away_speed.go`): for all its processes, while nobody has touched the PC for two minutes and it is on mains power. A first setup, an export or a long match keeps its speed when its owner walks away. It gives it back
  when somebody returns, when the PC goes to its battery and when it ends, and it asks for nothing while another program fills the screen: somebody plays that with a controller. Seen on 2026-12-26: `nobody is at the PC` in the server log, and the load of the fast cores from about 10% to 88% while a match opened.
- **The PC watcher asks for the heavy job and the open apps** (`tools/pcwatch`), so a build or a test run on a PC nobody is using takes as long as it does with somebody there. Its log says so: `SPEED kept`.
- **Before timing anything on such a PC,** look at the load of the single cores. A number taken after half an hour without input may be the slow cores'. The second PC has cores of one kind: the same job takes the same time there with and without asking.
