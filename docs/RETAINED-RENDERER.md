# The retained renderer (plan A), and what comes after it (plan B)

The living record of the frame-rate play that started on 2026-12-18: why we are building our own draw path, how
it is built, what each piece measured, and what is next. Update it with every piece: its status, its commit, its
numbers (CONFIRMED as measured, or INFERRED with what would confirm it).

## Where it stands (2026-12-24): `flatDraw`, the draw path for every mesh and pass

`flatDraw3d.ts`, knob `flatDraw`, on by default since 2026-12-24. It replaces the prototype of plan A below (`perf/retained`, never
merged). Three draws an object once; from then on we keep the program, the vertex array and a flat table of the
program's values, and send only what differs. Map materials are marked still (`markStillUnder`): their values are read
once and kept in one run, and the promise is checked in turn while it plays (`stats.moved` names one that breaks it).
Whatever a record cannot prove valid goes to three, counted by reason in `window.__it3dFlatDraw.why`.

- CONFIRMED, script time only, on a stand-in context, about 250 draws (`node --experimental-strip-types
  web/scripts/draw-bench.mjs`): three 2.8 ms, ours 1.65 ms with a cold cache; 2.3 against 1.1 ms hot.
- CONFIRMED, same picture (`--check`, also in `flatDraw3d.test.ts`): program, uniforms, textures, attributes and fixed
  state are equal at each of 6,974 draws, hard cases included.
- CONFIRMED in the app (i5-13500 and RTX 4080, Live Fire 343ac86b, 31 to 35 s, 1920x1080, Standard, seven interleaved
  rounds of each on a PC other work kept busy, so read the differences and not the levels): as before 34.9 to 48.3 fps;
  with the pyramid's answer on another thread 36.2 to 51.5; with this path as well 41.6 to 59.4. Against `as before`,
  round by round, both together gained 6.8 fps on average (17%): faster in six rounds, level in one.
- CONFIRMED, the picture: paused at 24, 33 and 52 s, on against off differs no more than two shots of one side do (65 dB
  and up, some pairs identical).
- CONFIRMED on four more maps (Streets, Aquarius, Empyrean, Serenity, two paused moments each, RTX 3090 PC): on against
  off differs no more than two shots of one side do. No program linked and no first draw after a match showed, on
  Live Fire, Empyrean and Serenity (`__it3dLateLinks`, `__it3dFirstDraws` read inside the draw thread).
- CONFIRMED on a quiet PC (i9-10850K and RTX 3090, Live Fire 343ac86b, 31 to 35 s, 1920x1080, Standard, middle of three
  interleaved rounds): the drawing thread takes 15.7 ms a picture as before, 12.2 with this path and the pyramid's answer
  on another thread, 11.4 with the exposure meter's answer there too; its slow pictures (95 in 100) 26.6, 16.5 and 13.8.
  The frame rate stays at 60 to 61 there: the card is the limit (below).
- The exposure meter's image is read on another thread too (`meterAnswer3d.ts`; `meterLand` `'buffer'` is the old way). It
  stood the thread still for 6 to 7 ms about three times a second. CONFIRMED in the app: of 20,736 metered values 6 differ,
  by 4e-8, as they do between two of the old reads.
- Treating every material as still (`markStill`) would save at most 5% of this path's own time (the bench): not worth building.
- The cull pyramid's answer no longer waits on the drawing thread (`cullAnswer3d.ts`, `pyramidLand` `'thread'`, the default):
  the answer is drawn into a corner of the canvas and another thread reads its picture. CONFIRMED in a browser test on an
  RTX 4080 (Edge 159): 0.11 to 0.14 ms an answer on the drawing thread, no wrong texel, one picture late instead of two. In
  the app the wait fell from about 1.4 to 0.2 ms a picture (the rest was the exposure meter's own read, gone since). `'latch'` is the old way, and the fallback.
- The old way, `getBufferSubData`, has no cheaper form: in Edge 159 the read takes
  0.3 to 0.4 ms for every buffer usage, on the page and in a worker, so Chrome's shared copy is never served.
  CONFIRMED 2026-12-24 with Edge 159's own warnings: the shared copy is made at the fence and thrown away unread, for a
  buffer reused, set up again or new at each read. Chromium's main source does serve the read from it
  (`GLES2Implementation::GetBufferSubDataCHROMIUM`, "Fast path"), so a later WebView2 should make this read free with no
  change here (INFERRED). Keep `STREAM_READ`: only a READ usage gets the copy.
- BOTH SIDES COUNT. On the RTX 3090 PC with the thread at 11.4 ms the card is 86% busy at 342 of its 350 W, about 14 ms a
  picture, and 39% busy at a sixteenth of the pixels: most of its work is per pixel (CONFIRMED 2026-12-24). The RTX 4080's
  61 to 68% below is about 13 ms a picture, so with a free processor it would stop near 80 fps (INFERRED).
- CONFIRMED on an RTX 4080 with an i5-13500 (Live Fire 343ac86b, 31 to 35 s, 1920x1080, Standard): the processor side was
  the limit there. With a sixteenth of the pixels the scene pass's timer still reads 8 to 10 ms and the card is 23 to
  28% busy (61 to 68% at full size), at 17 to 18 ms of draw thread a picture. So a GPU timer around the scene pass
  counts the card's waits for commands: read it with the card's busy share, never alone.
- CONFIRMED (profile of the drawing thread, 2026-12-24, RTX 3090 PC, this path on): particles simulated on the processor cost
  3.3% of the thread, all effect layers together (`simulateSystem`, `simulateOnce`, `write`). Three's scene walk
  (`projectObject`) is 3.6% of its own time over all renders, 7.5% with what it calls. Neither is the unlock alone.
- The grass by patch (`clumpPatches3d.ts`): 18 to 30 of 42 patches drawn at five moments, the picture equal pixel for
  pixel with all of them forced on. Scene pass 9.64 against 9.95 ms over six rounds: inside the noise on that PC.
## Why

Measured on Live Fire 343ac86b at 30 s, first person, 1080p, the app at AboveNormal (PERFORMANCE.md sections 17 and
18): 28 to 32 fps. The main thread spends 27 to 31 ms a frame, of it 20 ms in the `draw` stage; the GPU spends 20 to
22 ms. Both are over the 16.6 ms budget, and the main thread is the larger.

- `renderBufferDirect`: 694 calls a frame, 13.6 ms, 19.5 us a call. Lit materials cost 20 to 37 us a draw, basic
  and shader materials 5 to 14 us. No family dominates (the map's plain meshes are the largest at 77 draws and
  2.3 ms).
- The rest of `draw` (about 6.5 ms) is three's scene walks (13 passes over a 13,000-object scene), sorting, the
  post chain's own work.
- A lean WebGL draw in this WebView2 (switch program every 4th draw, bind a VAO, 8 textures and a uniform-buffer
  range, set 3 matrices, draw) costs 2 to 7 us of main thread. So WebGL is not the limit at our draw count. Three's
  per-draw design is: its checks, uniform walks and object-graph lookups, cold in the CPU cache in a real frame.
- Trimming three piece by piece gains little: our own per-draw path (`fastDraw`) saved 2.5 of 32 us a draw; the
  shared light terms in one uniform buffer (`frameUniforms`) gave no measurable gain. Three's material upload alone
  is 4 to 10 us of a lit draw. No single part is large enough to cut.

So the unlock is to stop asking three to work out each draw every frame: resolve each draw's GL state once, keep it
in flat lists, and issue only the GL calls. INFERRED gain from the floor: 8 to 12 ms of the 20 ms `draw` stage, the
main thread from 27 to 31 ms to about 15 to 18 ms.

## Plan A: retained draws on WebGL, three's compiled programs reused

Decided by Jordan on 2026-12-19 ("go with A. probably gonna follow up with B"). Branch `perf/retained`
(worktree `.worktrees/retained`), off main, with the `fastDraw` prototype (perf/fast-draw) merged in as its
starting hook.

### Shape

- **Three stays in charge of everything except the draw loop of moved families**: loading, the scene graph,
  animation, matrices, shader compiling and our shader patches. No GLSL is rewritten; the programs are the ones
  three compiled at the warm-up.
- **A record per draw**, built from what three left after its own first draw of that object and material: the GL
  program, the VAO, the draw call and range, the material's render state, the uniform entries split into those every
  material of the program shares and those that differ per material, and the texture units three assigned.
- **Per program, once per render call**: the camera uniforms, the light uniforms and the shared entries. Per
  material change: only that material's own entries (19 to 40 instead of 72 to 116). Per draw: the object's
  matrices, the VAO and the draw.
- **Three's state cache stays true**: program, material state and textures go through `renderer.state`; the VAO
  three believes bound is restored after our draws; three's current-material id is reset so its next draw refreshes
  in full.
- **Fallback is three**: anything a record cannot prove still valid (a new program, a material version bump, a
  changed environment, fog, light count or target colour space, a disposed geometry) is drawn by three, which
  records it again.
- **A build-time patch exposes three's internals** to our path (its `WebGLMaterials` refresh, binding states,
  textures, current render state, current material id), so the path works for every material type without porting
  three's refresh code. Listed in `third_party/README.md` like any upstream change. Without the patch (dev server,
  tests) the path stays off and three draws everything.
- **Behind a knob** (`retained`, `perfToggles3d.ts`) until it is measured and the picture is pixel-identical to three
  at the same moment; then on by default, the knob kept as the way back.

### Pieces

Each piece is measured live with the same-moment A/B (below) and has its picture checked against three's at the
same paused moment before the next starts.

| # | Piece | Status |
|---|---|---|
| 0 | Measurement: per-draw timing (`drawtime.js`), same-moment A/B windows, the lean floor | DONE (PERFORMANCE.md 17, 18) |
| 1 | The block: records on three's draws, recorded opaque MeshStandardMaterial meshes kept back from three's opaque list and replayed from our own sorted list, with the shared/per-material uniform split; a build-time patch exposing three's render state, textures and current material id | DONE on `perf/retained` (knob off), measured below |
| 2 | Our own list for the scene pass: retained objects skipped by three's scene walk, drawn by us after three's opaque list, sorted at load by program and material, frustum-culled from bounds kept in flat arrays | open |
| 3 | Families: InstancedMesh, SkinnedMesh (bone texture), BatchedMesh (multi-draw), ShaderMaterial effects | open |
| 4 | The other passes: after-AO, shadow, outline mask, depth prepass (one override program each, per draw only matrices) | open |
| 5 | Static materials as flat value arrays (no refresh walk per material change), when a material's values are shown not to change | open |
| 6 | On by default; `fastDraw` deleted | open |

### How each piece is measured

- Live Fire 343ac86b, follow the same player in first person, the app at AboveNormal, diagnostics as Jordan has
  them.
- Same moment for both sides: seek to 30 s, play, time from 1 s after play, knob off then on then off then on in the
  same session (per-draw times hold to about 1 us inside a session and drift 20 to 30% between sessions).
- Read `renderBufferDirect` ms and calls a frame, `__it3dPerf` script ms, `draw` ms and scene-pass CPU ms, fps.
- Picture: paused shot at 33 s with the knob off and on, PSNR between them (two shots with the knob off give the
  noise floor).

### Results by piece

**Piece 1** (`perf/retained` f39a22417, 6d29def76, fd739ec9a, 2fe04979d; `retained3d.ts`). Live Fire 343ac86b at 30 s, first person, AboveNormal, unminified build. CONFIRMED as
measured on 2026-12-19:

| | Knob off (4 windows) | Knob on (3 windows) |
|---|---|---|
| Items the block draws a frame | 0 | 60 to 64 (0 drawn by three's fallback, 12 switched back to their program) |
| Block CPU | n/a | 1.0 to 1.1 ms, about 16 us a draw with the sort and checks (three: 25 to 30 us for these draws, section 18 of PERFORMANCE.md) |
| Scene pass CPU ms | 7.48, 8.77, 7.29, 8.04 | 7.39, 8.57, 7.69 |
| `draw` stage ms | 13.6, 16.2, 13.6, 14.8 | 14.5, 16.6, 14.4 |
| GPU ms | 19.7, 21.5, 20.3, 20.6 | 20.8, 20.7, 21.0 |
| Picture at 33 s, paused | two shots off: 58.7 dB (TAA noise) | off against on: 77.7 dB (the same frame) |

What it says:
- The replay works and draws the same picture, at about half three's cost per draw. At 62 of about 694 draws a
  frame, the saving (about 0.5 to 1 ms INFERRED) is inside the session's spread: coverage is the lever now.
- Which draws are eligible was not what the census by family suggested. Of the map's opaque standard draws a
  frame, 46.6 carry the map cut's clip plane and 20.9 always write the pickup stencil; only 4.6 are plain;
  62.7 standard draws are transparent; 7.2 carry their own render hooks. The block now takes the first two.
- The block's place in the opaque order matters on the GPU: drawn ahead of the depth prepass and the map base,
  the map's shaders lost their early depth rejection (GPU 22 to 28 ms). It now sorts at render order -0.5.
- Materials shared with an instanced or batched sibling switch programs within a frame (three pays a
  `getProgram` each time). The block switches them back as three's program cache hit does (`adopt`) instead
  of handing them to three.
- The block's own profile now: three's `upload` 19%, the array uniform compare (`sameAndStore`) 9%, the
  standard refresh 6%, the record check 5%; the full upload of each program's first draw (12 to 13 a block)
  carries the large shared tables.

**Piece 1b: replay in place** (`perf/retained`, "retained draws replay in place, in three's own order", and the
debug switches after it). The app's opaque sort already groups by program, so keeping items out of three's list
bought little and made the order a GPU risk. Each recorded standard mesh is now replayed at the point three
reaches it, in three's own order, which also takes transparent, depth-write-off, polygon offset, stencil and
render-ordered materials. Same match, moment and settings, minified build, a faster session than piece 1's
(three's `renderBufferDirect` 7.4 to 8 ms a frame here against 13.6 in section 17). CONFIRMED as measured:

| | Knob off | Knob on |
|---|---|---|
| Draws replayed a frame | 0 | 124 to 131, 0 by three's fallback |
| Those draws' CPU | three: 2.1 to 2.2 ms, 17 us a draw (timed live, knob off) | replay: 1.5 to 1.9 ms, 12 to 15 us a draw |
| Scene pass CPU ms (alternating windows) | 10.43, 7.88, 7.75, 7.17 | 9.10, 7.43, 7.47 |
| Picture at 33 s, paused, 3 shots each, alternating | off/off 64 to 76 dB | off/on 64 dB to identical (one pair bit-identical); the low pairs are all the first shot after the seek |

**The GL census of a replayed draw** (the context's calls counted while a replay draws, 30 frames): 16 GL calls a
draw. Bind texture and active texture 7 (about 3.5 texture changes), matrices 2.8, other uniforms 4.5, program
0.5, the draw 1. Nearly every draw is a material switch (117 switches over 131 draws: the map has one material
per mesh), each uploading 35 entries through three's setters.

**What it says about plan A** (the 8 to 12 ms estimate in "Why" is withdrawn):
- The replay is close to the cost of the GL state it changes. The lean floor of PERFORMANCE.md 18 set 3
  matrices, 8 binds and one uniform-buffer range; our materials change textures and 10 or so uniforms on
  every draw, which a replay must still send. Three itself costs 17 us on these draws and 10 to 11 us on the
  other 520 a frame in this session, not 25 to 30.
- Taking every family the same way would save about 2 to 4 ms of `draw` (INFERRED: 4 to 5 us on each lit draw,
  less on the cheap ones). Worth having, not the unlock.
- The CPU unlock is fewer state changes per frame, not a cheaper path through the same ones:
  - **Material tables and texture arrays for the map's own materials.** The layered materials are already
    drawn this way (`layers merge`: 1,155 materials to 5, 1,311 meshes to 8); the 77 non-layered structure
    materials still draw one mesh each. Folding them in takes about 70 draws a frame, with their texture binds
    and uniform switches, down to a few.
  - **WebGPU render bundles (plan B)**: static draws recorded once and replayed with no per-draw script.
- In this session the GPU (21.7 to 24.9 ms) is as large as the main thread (script 20 to 25 ms). Both must come
  down for 60 fps, and nothing on the main thread changes the GPU's share.

### Next steps (in order)

As of the 1b census, in the order they pay:

1. **The GPU (21 to 25 ms).** As large as the main thread, and no main-thread work moves it. PERFORMANCE.md 17's
   split: scene 12.5, AO 2.4, shadow 2.3, exposure 1.7, bloom 0.9, outline 0.7.
2. **The map's own materials into tables and texture arrays** (the layer merge's method for the 77 non-layered
   structure materials): about 70 draws a frame with their state changes down to a few; helps both sides.
3. **Retained replay for the other families** (skinned 25 to 37 us a draw under the slower session, batched,
   shader, basic): about 2 to 4 ms of `draw` in all (INFERRED). Each family needs its own per-draw uniforms
   (bone texture, batching textures) in the record.
4. **The rest of the `draw` stage** that is not `renderBufferDirect`: three's scene walk per pass and the post
   chain.
5. **Plan B (WebGPU)**: render bundles remove per-draw script for static draws; the large port.

The replay as built (knob off) is the same picture and about 0.5 ms; it stays on the branch until one of the
above makes it worth turning on by default.

## Levers outside the plan

- Our diagnostic wrappers on `renderBufferDirect` and the GL calls (`firstDraws3d`, `lateLinks3d`, the array uniform
  cache) are about 20% of the scene pass's CPU (PERFORMANCE.md 17). They feed the late-link and first-draw records
  the project's rules require. Recording them only while diagnostics are on would give back maybe 1 to 2 ms
  (INFERRED). Jordan's call; not started. The retained path's own draws do not go through them.
- The GPU side (20 to 22 ms) is the next limit once the main thread is under budget: scene 12.5 ms, AO 2.4, shadow
  2.3, auto exposure 1.7, bloom 0.9, outline 0.7.

## Plan B: WebGPU (after A)

The same retained design on WebGPU, which this WebView2 (version 158) exposes on the 4080:

- Render bundles record the static draws once and replay them with almost no per-frame script.
- Uniform buffers and bind groups replace per-draw uniform calls; compute passes for culling and the post chain;
  shader compiles off the main thread.
- Cost: every shader rewritten in WGSL (59 files, plus the parts of three's lighting we use), and the loading and
  render-target plumbing moved off three's WebGL renderer. Three r170's own WebGPURenderer measured slower than its
  WebGL renderer here (PERFORMANCE.md 13), so B is our own renderer, not three's.
- A carries straight into B: the records, the shared/per-material split and the per-program frame data are the
  bind-group layout B needs. B starts when A is on by default and the frame is GPU-bound again.

## The lean floor of a whole frame (Round 4 step 6, 2026-12-20)

FRAME-RATE.md section 12 captured the viewer's whole WebGL call stream for 30 fight frames
(`__it3dDrawCapture`, `drawCapture3d.ts`) and replayed the same calls leanly (`__it3dReplayScreen.run`,
`replayScreen3d.ts`; trivial shaders, degenerate geometry, dummy textures): 1.0 to 1.6 ms of main thread a frame
(about 2 to 5 us a draw with all its state) against about 10 to 14 ms for the same render window in the viewer.
CONFIRMED as measured, five captures on Aquarius and Live Fire. What it changes here:
- The 1b reading above ("the replay is close to the cost of the GL state it changes", the 2 to 4 ms ceiling) does
  not hold: sending those state changes costs a few us a draw. Piece 1b's 12 to 15 us a draw is the script around
  them (three's uniform setters, the material refresh, the record checks). Pieces 2 to 5, above all piece 5 (each
  draw's uniform values kept in flat arrays, changed only when the data changes), are where plan A's gain is.
  INFERRED ceiling: most of the 8 to 12 ms between the render window and its lean floor, less what must still be
  computed per frame (moving objects' matrices, uniforms that change).
- Plan B on the main thread: screened out. The same state changes on hand-written WebGPU took 9.5 to 15 ms (the
  map's multi-draw entries become single draws, bundles rebuild as passes change); and with WebGL's own floor at
  1 to 1.6 ms, no API can save 3 ms. WebGPU stays a GPU-side question (compute culling, the post chain), if the GPU
  becomes the limit.
- `run({ renderer: 'webgl' })` on a fresh capture is the yardstick for each piece: how far its render window
  still sits above the lean floor.

## Log

- 2026-12-18: frame split, profile and per-draw timing (PERFORMANCE.md 17); `fastDraw` and `frameUniforms`
  prototypes and the lean floor (PERFORMANCE.md 18).
- 2026-12-19: Jordan picks plan A, with B to follow. This record started; piece 1 begun on `perf/retained`.
- 2026-12-19: piece 1 works (60 to 64 draws a frame, 0 fallbacks, the same picture, about 16 us a draw against
  three's 25 to 30), but its gain is inside the noise at this coverage. Next: coverage, then per-draw cost.
- 2026-12-19: replay in place: 124 to 131 draws a frame, the same picture, about 0.5 ms saved. The GL census
  (16 calls a replayed draw) sets plan A's ceiling at about 2 to 4 ms of `draw`; the 8 to 12 ms estimate is
  withdrawn. The bigger CPU levers are fewer state changes (the map's materials into tables and texture
  arrays, or WebGPU render bundles), and the GPU is as large a limit as the main thread.
