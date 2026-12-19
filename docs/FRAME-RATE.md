# Frame rate: where Hindsight stands, what was tried, what is next

One document for anyone picking up the frame-rate work (a session, a reviewer). Written 2026-12-19 by
hindsight-opus from the measurement record in [PERFORMANCE.md](PERFORMANCE.md) (sections 1 to 19) and the
retained-draw work in [RETAINED-RENDERER.md](RETAINED-RENDERER.md). Every number names where it came from and is
CONFIRMED (measured) or INFERRED (reasoned, with what would confirm it). Update the "Current state" and "Plan"
sections as work lands; the detail stays in the two source documents.

## 1. The goal

- **1080p at 60 fps, reliably, on Jordan's PC**, in the arena (4v4) maps, in first person, through the busiest
  fights. 60 is the floor; higher is better. There is no 120 or 180 Hz requirement.
- The PC is not the problem: an RTX 4080 (16 GB), a 20-core CPU, a 120 Hz display. It runs Halo Infinite itself at
  about 120 fps in 4K or 180 fps in 1080p (Jordan). Hindsight draws the same maps.
- 60 fps means **both** the main thread (JavaScript, `scriptMs`) and the GPU (`gpuMs`) under 16.6 ms every frame,
  with headroom. A frame snaps to 120 Hz vsync steps (8.3, 16.7, 25.0, 33.3 ms), so a saving shows in fps only where
  it crosses a step.

## 2. What the app is

- A Go server (`cmd/infinite-theater-3d`) serves decoded match films and map meshes to a web viewer.
- The viewer is React plus **three.js r170's WebGLRenderer**, in **WebView2 158** (Chromium), WebGL2 through
  ANGLE on Direct3D 11, NVIDIA 621.47.
- One frame (Live Fire, first person, CONFIRMED in PERFORMANCE.md 17): **13 render passes** (the scene, a depth
  prepass, shadows, after-AO draws, AO, outline mask and line, auto exposure, bloom, SMAA, the minimap and
  others); **452 draws**, **694 `renderBufferDirect` calls**, **5,289 GL calls**, about 24,000 uniform floats; a
  scene graph of about 13,000 objects (11,000 hidden at any moment, 3,104 bones).
- Map geometry: the game's meshes merged into a few large meshes with texture arrays per layered material
  (`layers merge`: 1,155 materials to 5, 1,311 meshes to 8 on Live Fire), instanced batches for repeated
  meshes, and 77 non-layered "structure" materials that still draw one mesh each.

## 3. Where it stands now

Live Fire Ranked Oddball 343ac86b, film 30 s (the first fight), first person following the same player,
1920x1080 view, pixel ratio 1, look settings at defaults, the app at AboveNormal. CONFIRMED as measured.

| Session | fps | Main thread (script) ms | of it `draw` ms | GPU ms | Source |
|---|---|---|---|---|---|
| 2026-12-18 (PC busy: other agents at about 25% of the CPU) | 28 to 32 | 27 to 31 | 20 to 21 | 20 to 22 | PERFORMANCE.md 17 |
| 2026-12-19, knob-off windows, two app sessions | 24 to 43 (mostly 34 to 43) | 19 to 31 (mostly 19 to 23) | 13.6 to 19.7 | 19.7 to 24.9 | RETAINED-RENDERER.md, piece 1 and 1b |

- **Both sides are over budget at once**: the main thread about 20 to 30 ms and the GPU about 20 to 25 ms. Halving
  either alone does not reach 60.
- **The same moment swings 30 to 40% between app sessions** (three's `renderBufferDirect` 13.6 ms a frame on 12-18,
  7.4 to 8 ms on 12-19), with other sessions' builds and agents on the PC. Inside one session, alternating windows
  hold to about 1 us a draw. Every comparison must be same session, same moment, alternating.
- Older maps' state (2026-12-04, PERFORMANCE.md 1): Aquarius busiest 29.5 fps (GPU 36.8 ms), Recharge 52.4, Solitude
  44 to 56. Aquarius is the heaviest arena map on the GPU.

### The GPU frame (Live Fire, PERFORMANCE.md 17)

Scene pass 12.5 ms; AO 2.4; shadow 2.3; auto exposure 1.7; bloom 0.9; outline line 0.7; SMAA 0.3.

On Aquarius (sections 12 and 14, paused first-person view): of the map's about 19 ms, about 10 ms is shading
(the clustered lamp loop the largest term, 1.5 to 5 ms depending on build and view; baked indirect 3; layers 2.3)
and about 9.5 ms is paid with flat shading. About 6.5 to 7 ms of that is vertex work on 33 M triangles (front faces
11.7 M, depth prepass 10.8 M, back faces 10.8 M), paid whatever is on screen. Shadows, fog and probe volumes cost
nothing measurable.

### The main-thread frame (Live Fire, PERFORMANCE.md 17 and 18)

- `draw` (the 13 passes' render calls) 20 ms of 27 to 31 on 12-18; avatars 2 to 5; effects 2 to 4.
- CPU profile: three's WebGLRenderer and its math about 44% of samples (self time); native (GL calls into
  the command buffer, GC) 14 to 19%; our own code about 25% (effects update 10.6% inclusive, avatar placement
  6.3%, React 4%).
- Inside the scene pass: three's `setProgram` 51% (checks 15%, uniform setters 20 to 25%, texture units and
  binds 15%), its scene walk `projectObject` 14%, shadow-map render 11%, VAO setup 7.6%.
- **Our diagnostic wrappers** on `renderBufferDirect` and the GL calls (`firstDraws3d`, `lateLinks3d`, the array
  uniform cache) are about 20% of the scene pass's CPU.
- One plain material on every draw (`scene.overrideMaterial`): `draw` 20 to 13 ms, GPU 21 to 17. So about 7 ms
  of `draw` is our materials' state, and the same draws with a trivial material still cost 13 ms.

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
| Hidden-map culling (instanced batches' own list, a depth-pyramid test) | on by default since cf16f3ea9; after it, the main thread holds the frame | shipped | docs/design/hidden-map-culling.md |
| GPU particle lifecycle | no fps gain in four A/Bs | parked | PERFORMANCE.md 3 |
| Pixel ratio 0.8 / 0.75 / 0.5 | GPU -4.2 / -6.8 / -12.1 ms on Aquarius | Jordan's call (picture) | PERFORMANCE.md 8 |
| d3d11on12 ANGLE backend | worse (23 fps, loads 3 to 5x slower) | rejected | PERFORMANCE.md 3 |

### Main-thread side

| Change | Effect | Verdict | Where |
|---|---|---|---|
| Array uniform cache (`arrayUniformCache3d`) | uniform calls 2,648 to 1,144 a frame; scene CPU 12.3 to 9.8 ms | shipped | PERFORMANCE.md 11 |
| Opaque draws grouped by program (`opaqueSort3d`) | one program switch per run instead of per material | shipped | `opaqueSort3d.ts` |
| One material per object kind; BatchedMesh colorTexture fix | `getProgram` re-runs 104/s to 13/s | shipped | PERFORMANCE.md 3 |
| Effects: exact-only particles and sight rays, the flights world in a worker, shield bar on the GPU | Aquarius act 25 to 17 ms and more; effects no longer the main cost on Live Fire | shipped | PERFORMANCE.md 3, 11 |
| `fastDraw`: our own per-draw path for plain opaque standard draws, three's checks redone | 2.5 of 32 us a draw saved; pixel-identical | prototype, not merged | PERFORMANCE.md 18, branch perf/fast-draw |
| `frameUniforms`: 26 shared light terms in one std140 uniform block (shaders rewritten at load) | no gain separable from the session spread | prototype, not merged | PERFORMANCE.md 18, branch perf/frame-uniforms |
| Retained draws, piece 1: recorded map draws kept out of three's list and drawn from our own sorted list | 60 to 64 draws a frame, same picture, 16 us a draw against three's 25 to 30 (12-18 session); gain inside the noise. Drawn ahead of the depth prepass first: GPU +6 ms (lost early depth rejection) | superseded by 1b | RETAINED-RENDERER.md |
| Retained draws, piece 1b: each recorded standard mesh replayed in place, in three's order (transparent included) | 124 to 131 draws a frame, 0 fallbacks, the same picture (an off/on pair bit-identical); replay 12 to 15 us a draw against three's 17 us on the same draws (12-19 session); about 0.5 ms a frame | works; behind the `retained` knob, off by default | RETAINED-RENDERER.md, branch perf/retained |

### What the tries established (CONFIRMED unless marked)

- **WebGL is not the per-draw limit at our draw count; the state each draw changes is.** A replayed map draw
  issues 16 GL calls: about 3.5 texture changes (7 calls), 2.8 matrix uploads, 4.5 other uniforms, the draw.
  Nearly every map draw is a material switch (117 of 131), because the 77 structure materials draw one mesh each
  and the replay must send each one's textures and values. A lean test draw with less state (3 matrices, 8 binds,
  one buffer range) costs 2 to 7 us (`leanfloor.js`); that "floor" was the basis of the first plan-A estimate
  (8 to 12 ms recoverable) and is withdrawn: our materials need more state per draw than it set.
- **Trimming three's per-draw path gains little**: its cost is spread (upload 4 to 10 us of a lit draw, checks and
  VAO about a tenth, object-graph lookups cold in cache), and the replay that skips all of it still pays the GL
  state.
- **Replaying every family the same way** (skinned, batched, shader, basic) would save about 2 to 4 ms of `draw`
  (INFERRED: 4 to 5 us on each lit draw, less on the cheap ones).
- **Three r170's own WebGPURenderer is slower than its WebGL renderer** here (Recharge `render` 1.6x the median,
  Aquarius stalls). A newer three and a hand-written WebGPU renderer were not measured (PERFORMANCE.md 13).
- **No API change makes a shading term cheaper** (same fragment work on the same GPU, INFERRED). The flat-shaded
  9.5 ms (vertex work, empty quads, back faces, prepass) is where an architecture change could matter
  (visibility buffer, GPU culling of dense surfaces), which WebGL2 limits and WebGPU allows.

## 5. What has not been tried

Main thread:
- **Material tables and texture arrays for the 77 structure materials** (the layer merge's method): their values
  in one uniform buffer or data texture indexed per draw, their textures in arrays, drawn as a few draws or one
  multi-draw. About 70 draws a frame and their state changes down to a few (INFERRED). The shaders read material
  values from the table (the `frameUniforms` rewriter is a start). The batched layers already draw through
  `BatchedMesh` (multi-draw), so the extension is there (INFERRED from that, not checked directly).
- **Retained replay for skinned, batched, shader and basic draws** (2 to 4 ms in all, INFERRED).
- **Recording diagnostics only while the Diagnostics switch is on** (the late-link and first-draw wrappers are
  about 20% of the scene pass, maybe 1 to 2 ms; INFERRED). Jordan's call: the records are a project rule.
- **Fewer passes walking the scene**: 13 render calls a frame, each a three scene walk and render-list sort.
- **The renderer in a worker** (OffscreenCanvas): moves the render loop off the main thread, so React, the
  HUD, avatars and effects run beside it. It does not make the render itself cheaper.
- **WebGPU with render bundles** (plan B, below), measured only through three r170's renderer.
- **A newer three.js** (its WebGL and WebGPU renderers have changed since r170).

GPU:
- **Visibility for the first-person view** (PERFORMANCE.md 15: almost all of the map is behind the walls of the
  room the camera is in; spatial chunks did not cut it from inside a room). The game's own cluster data or a
  visibility buffer.
- **The back faces' 3.5 ms and the prepass** read at both views (the busiest fight and inside a room) after the
  culling change.
- **The post chain at 1080p** (AO 2.4, shadow 2.3, exposure 1.7, bloom 0.9, outline 0.7): each against its game
  source; none is a layer to switch off.
- **Pixel ratio or a render scale**: measured, Jordan's call.

## 6. The plan

Jordan's decision on 2026-12-19: build our own renderer in pieces (plan A on WebGL), then move it to WebGPU
(plan B). The first pieces showed where the renderer has to own more than the draw loop:

**Plan A, as it stands:** our renderer owns each family's material data layout and draw submission, with three
kept for loading, the scene graph, animation and shader compiles.

1. **Done:** the retained replay (piece 1b) on branch `perf/retained`, knob `retained` off by default: records,
   in-place replay in three's order, the shared and per-material uniform split, program switch-back for shared
   materials, the build-time patch that exposes three's render state (`vite.config.ts` threeInternals).
2. **Next: the structure materials into one material table and texture arrays**, drawn as a few multi-draws,
   behind a knob. Measured the same way (same moment, alternating; GL calls and us a draw against three; the
   picture against three at a paused moment). Its test: GL calls per map draw down by about an order of
   magnitude. If it does not do that, the approach is wrong.
3. Then the same layout for the other families (Spartans and weapons, effects), and replay for what stays
   per-object.
4. The GPU in parallel: visibility for the first-person view, the back faces and prepass, the post chain.

**Plan B (WebGPU)** after A: the same records and material tables become bind groups and storage buffers;
render bundles record static draws once and replay them with no per-draw script; compute for culling; shader
compiles off the main thread. Cost: every shader rewritten in WGSL (59 files plus the parts of three's lighting we
use) and the render-target plumbing off three's WebGL renderer. A newer three's WebGPU renderer could be measured
first.

## 7. How to measure (the rules that held)

- Live Fire 343ac86b at 30 s, first person, the same follow target; the app tree at AboveNormal
  (`theater.mjs install --priority above`); `window.__it3dPerfOn = true` for the GPU timers.
- A/B a knob in one app session, at the same moment, alternating off/on/off/on from the same seek
  (`tools/perf-probes/rab.ps1` with `rabwin.js`: 1 s settle, 4 s of the page's rAF and `__it3dPerf` medians).
  Never across builds or sessions.
- Picture: paused shots alternating off and on, every pair's PSNR (`tools/perf-probes/rpix3.ps1`); the first shot
  after a seek is still settling.
- Per-draw costs: `drawtime.js` (every `renderBufferDirect` by family), `eligtime.js` (three's time on the draws
  the replay takes), `blockgl.js` (GL calls by method inside and outside replayed draws), `glcount.js` (all GL
  calls a frame), `calls.js` (each render call of the main camera), `leanfloor.js`, `uploadbench.js`. All run
  through `node tools/theater.mjs eval "<script>"` and write their result to a `window.__xx` variable read
  after; a script that wraps `renderBufferDirect` turns the retained replay off while it runs.
- Profiles: `theater.mjs profile <s> <out.cpuprofile>` on an unminified build (`IT3D_PERF_BUILD=1` for
  `tools/package.ps1`), read with `profileLib.mjs` or a subtree script.
- Tell the other sessions before measuring; their builds and agents move the numbers by 30 to 40%.
- Arena matches only; close the app you open; dist holds main's build.

## 8. Where things are

- Measurement record: [PERFORMANCE.md](PERFORMANCE.md) (sections 17 to 19 for this round).
- Retained renderer record, piece by piece: [RETAINED-RENDERER.md](RETAINED-RENDERER.md).
- Branches, not merged: `perf/retained` (the replay, the build-time patch; pushed), `perf/fast-draw` and
  `perf/frame-uniforms` (prototypes; local).
- Code: `web/src/features/match-replay/scene3d/retained3d.ts` (the replay), `fastDraw3d.ts`,
  `frameUniforms3d.ts` (on its branch), `opaqueSort3d.ts`, `arrayUniformCache3d.ts`, `perfToggles3d.ts` (the
  knobs, `window.__it3dPerfToggles`), `ui/ReplayCadence3d.tsx` (publishes `window.__it3dPerf`).
- Probes: `tools/perf-probes/`.
