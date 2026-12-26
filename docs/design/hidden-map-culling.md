# Hidden-map culling: a plan

Status: proposed, 2026-12-17 (hindsight-opus); reviewed by fable-release-helper the same day, its
points folded in below. Item 1 of "Frame rate, GPU side" in `docs/TODO.md`. Numbers are from
`docs/PERFORMANCE.md` sections 8 and 14 to 16 unless marked otherwise.

## The problem

The scene pass is about 22 to 23 ms of GPU on Aquarius at the first-person view inside Blue Base
(1080p, RTX 4080); the CPU side is 4 to 5 ms, so the frame is GPU-bound. The map is about 17 ms of it.

- About 30 M triangles a frame (after the export change, 72d51195): the merged map's front faces, the
  depth prepass and the back faces, each about 10 M. Everything else is about 1 M.
- With the map's shading off, the map still costs about 7 ms, whatever is on screen: looking down at a
  bare floor costs 6.7 ms. That is vertex and raster setup on triangles that end up hidden.
- The pixel count barely matters: at a sixteenth of the pixels the map is still 6.4 ms.
- From inside a room almost all of the map is behind its walls, but nothing removes it:
  - the 7 merged meshes (`layeredBatch3d.ts`, `merged-map`) each bound the whole map, so frustum
    culling drops none;
  - spatial chunks for frustum culling (branch `worktree-agent-aafcf75f492e23048`, 62 chunks) cut
    nothing at the room view and added about 100 draws: not merged;
  - the game ships no usable visibility for arena maps: a trivial PVS and no cluster portals
    (`docs/research/recharge-visibility-scope.md`).

So we build our own visibility.

## What must not break

- **No missing geometry, ever.** A wall that appears a frame late is a visible defect. Every rule below
  errs toward drawing too much.
- **The depth prepass stays.** It went in for the open busiest fight (126808c4: scene pass 28 to 23 ms
  there). It reads as a net cost only at the room view, where little overdraw is on screen. Culling
  shrinks its cost without dropping what it does.
- **Other cameras see the whole map.** Probe and reflection captures, the minimap, the top-down view,
  the exposure meter, the outline mask and the shadow passes keep drawing everything, or cull for their
  own camera by frustum only. Only the main camera's scene pass uses occlusion.
- **Load rules** (CLAUDE.md, "Anything new that draws"): everything is built before the warm-up; no new
  program at a later first draw; the load report must not gain a long task.
- **Draw count.** The chunk branch's lesson: more draws cost CPU. The design keeps about 7 draw calls
  per pass from three's side.
- **What we judge and publish draws everything.** `record`, `clip`, `shot`, `compare` and every video
  export force culling off: a hole there is worse than a slow frame.
- **Ships off.** Steps 2 and 3 land behind `mapCull`, default off. The default flips only after step 4
  passes on several maps and the switch has run a while, and not in the release it lands in.
  (Superseded 2026-12-18: Jordan turned the default on after Aquarius, Recharge, Live Fire and
  Empyrean read clean; the rest of the ranked maps are checked with it on.)

The back faces plug gaps where the sky would show through from inside the map (a ceiling slab seen from
below through a lattice, `backFaces3d.ts`), so they cannot simply be skipped while the camera is inside
the playable volume. Whether every map triangle needs one is a separate question (Jordan, 2026-12-17):
see "The back faces" below.

## The back faces (Jordan, 2026-12-17)

`structure-back` draws the back of every opaque, front-facing map surface: about 10 M triangles a frame
on Aquarius, about 1 ms in paired reads at the room view. It has been there since the first viewer commit
(57330766, 2026-11-13); nobody has asked why the gaps exist. Before the depth prepass, dropping it cost
15 to 24 ms, because the dark back faces drawn first were the map's only early depth (PERFORMANCE.md
change log, "refuted: structure-back is the partial occluder"). With the prepass that role is gone (section
14: back faces off now saves 1 to 3.5 ms). It is already cheap per pixel: one dark unlit material, and not
in the prepass (`hasPrepass` takes front-facing surfaces only).

1. **Why the gaps exist (game data, libtool).** The game culls back faces too. Either it marks some map
   surfaces two-sided (a cull mode in the material or render method), or something we dropped sat behind
   the gaps (the far backdrop, deliberately not drawn). If the data names the two-sided surfaces, only
   those get a back face and the rest go: that is the real answer.
   **Answered 2026-12-17 (libtool, CONFIRMED): no Aquarius surface is two-sided.** The game's flag is the
   `shdv` root flags bit 27 `is_two_sided_shader` (himap `shaders.go:78`; 24 of 1,679 shaders game-wide).
   Aquarius's one structure (`9ef5277f`, 18.29 M triangles) uses 108 shaders and none sets it (`libtool
   shadercensus ctf_aquarius`, Library 4cfef1fb: each shader's triangles, parts and named flag bits). The material, mesh-part and
   instance flags carry no render cull bit; the sbsp surface "two sided" flag is collision only. The far
   backdrop does not apply either: Aquarius's scenario names only that structure and every instance falls
   inside the export frame. Our export writes `DoubleSided: true` on every map material regardless
   (himap `glb.go:805`). INFERRED: the back faces we fill are mostly sides the game never shows from
   playable space; the census below is the check. Also open: 184,811 triangles in 93 groups `faces`
   labels `hidden` (whether we drop them is unread), and the exe string `DisableBackfaceCulling`.
2. **How many are ever seen (with step 1's census).** The hook also draws `structure-back` with a
   triangle-id material, from the three views plus a handful of other points inside the playable area,
   and reports the share of back-face triangles that ever show: "X% of back faces are ever visible from
   inside". If it is small, the export keeps only those back faces (or the surfaces they belong to) and
   drops the rest: most of a third of the map's triangles gone, with no per-frame visibility system. A few
   cameras give a first number, not a guarantee: keeping a back face is decided from many sample points,
   and the check is the step 4 pop-in clip plus sky gaps.
3. A six-sided box around the map would block real sky on any map open to it; it only suits a fully
   indoor map, so it is not pursued.

## Steps, each gated on the one before

### 1. Size it (one builder round, then one read on the app)

A dev hook, for example `window.__it3dCellCensus(cellSize)`, that:

- gives every merged-map triangle a cell (by its centroid on a grid of `cellSize` metres);
- draws the merged map once into an offscreen target, from the main camera, with a cell-id material;
- reads the target back and counts the distinct cells and the triangles in them.

It also reports the conservative figure step 3 can actually reach: the cells whose box, inflated as in
step 3, passes a depth test against the map's own depth. The render and readback are written so a baked
table (step 3's alternative) can reuse them.

The lead runs it at three views (the room view of sections 14 to 16, the busiest fight of section 8,
top-down), for 2, 4 and 8 m cells.

Output: per view and cell size, the exact and conservative shares of triangles, and the projected saving
in ms (the share times the map's measured triangle cost at that view). A 1080p readback misses cells
seen only through sub-pixel gaps, so the exact share reads slightly low; the result says so.

**Gate, on the conservative figure:**
- The busiest fight sets the minimum frame rate. If its projected saving is 2 ms or more, go on.
- If only the room view gains, the minimum frame rate does not move and the queries cost something at
  the fight. That trade (a higher typical frame rate, not a higher minimum) goes to Jordan with both
  numbers.
- If neither gains 2 ms, stop and write it in PERFORMANCE.md.

### 2a. The instanced batches first (revised 2026-12-17 after step 1's numbers)

The instanced batches hold about 7.6 of the 9.9 M map triangles a pass on Aquarius, and only 14 to 15%
of them belong to an instance with a visible pixel at the busiest fight. They already draw from three's
BatchedMesh draw list (one multi-draw per batch, `setVisibleAt` per instance, the prepass and back-face
siblings sharing the list: `depthPrepass3d` `batchedSibling`), so culling them needs no three patch:

Reviewed by fable-release-helper the same day; its points are folded in.

- **Measure the prize first (before any build):** a diagnostic hook hides, for one paused view, every
  instance outside the census's exact visible set (then outside the conservative cell set), and paired
  scene-pass reads give the real saving. That replaces the INFERRED 5.5 ms and 2.5 ms, which assume
  the cost is linear in triangles. The hook records each instance's visibility first and puts it back
  (the level pick owns it).
- **Units, bounded:** about 1,000 to 2,000 query units in all, not one per instance: the level pick's
  8 m cells (about 440 on Aquarius), then inside the cells that pass, large instances singly and small
  ones clustered in 2 to 4 m sub-cells. Each query is a draw call through ANGLE. Find out first what the
  40 batches hold: a large structural piece is always its own unit under the full conservative rules
  (a late one is a missing wall), never clustered with props.
- **The realistic figure is conservative and in motion:** the 14 to 15% is exact visibility. With N hidden
  frames before a drop and a bounded query budget, thousands of instances take on the order of a second
  to converge after a cut or a step forward. Step 4 reports the share actually realized while the
  camera moves, not only paused.
- **Mechanism: our own draw list for the main scene pass, not `setVisibleAt`.** Flipping and restoring
  instance visibility each render would write about 17,000 instances twice a frame, make three rebuild
  the list for every later camera, share one flag with the level pick, and leak the culled state to the
  minimap, probes and shadows on any exception. Instead: keep our own starts and counts (level-visible
  AND in the frustum AND not occluded), updated only when an answer changes; install them in the main
  pass's `onBeforeRender` after three built its list and put three's back in `onAfterRender`, in a
  try/finally (`batchedSibling` already shares lists between meshes). Other cameras see no changed state.
  Check `perObjectFrustumCulled` and `sortObjects` on those batches: either makes three rebuild the list
  every render.
- Shadows, probe captures, minimap and top-down are unaffected; `mapCull` default off; every rule from
  the first review (cuts from camera jumps, inflation scaled by travel, culling off for the clip
  export, top-down and orbit) applies.
- Gate: identical picture with every instance drawn; then the step 4 checks, and the same step 1 table on
  Recharge and Live Fire before the default ever flips.

**Rounds for 2a** (after the measured numbers; fable-release-helper's third review folded in):

1. **Inventory and the swap, no queries.** List what the 40 batches hold (structural pieces vs small
   props, triangles and bounds per object). Build the draw-list swap:
   - The main scene pass is marked by an explicit flag set by the code that drives the passes, around
     that one render. The swap never keys on `camera === main`: the outline mask and the exposure meter
     may render with the main camera too.
   - The swap covers the front batch, its prepass sibling and its back-face sibling inside that pass, or
     the saving is a third of the measured one. Three may rebuild its list in each sibling's
     `onBeforeRender`, so our list goes in after that for each one, and three's goes back after the last.
   - Visibility state is kept per placed object (or cluster), never per batch instance id: the level
     pick moves an object between detail-level batches, and a state on the instance id would reset or
     go stale on a level switch. Each unit's box comes from the object at its finest level, and the state
     maps to whichever instance is current when the list is built.
   - Gate, two cases: switch off gives the same picture, triangles and frame time; switch on with every
     unit forced visible gives the same picture and the same triangle count through our own list.

   **Built (round 1, `web/src/features/match-replay/scene3d/mapCull3d.ts`).** The knob is
   `__it3dPerfToggles.mapCull` (off by default; the perspective view only, never top-down). Our list
   keeps three's starts and length and sets the count of each hidden unit's entry to 0: three's list
   has a parallel indirect texture (draw k to instance, read through gl_DrawID), so a compacted list
   would draw the wrong matrices. Nothing of three's is written: `LevelBatch` keeps three's counts
   behind a `_multiDrawCounts` accessor and returns ours only inside `withMainScenePass` (set by
   `postFx3d`'s scene pass around its one render, try/finally), with the knob on, and after a
   main-list `onBeforeRender` ran for the batch (a shadow call has no scene and stays on three's; the
   shadow map renders before any main draw). The prepass and back siblings read the counts through
   from their source (`batchedSibling`). A unit is a placed object (the node carrying the levels and
   its placement index), mapped to one instance per batch it joined. Size class: structural when the
   finest world box's largest side is at least 4 m or the finest has 2,000 or more triangles (wider
   than a 2 to 4 m cluster sub-cell, or dense), else small prop. INFERRED thresholds; the inventory
   shows how they split.

   Hooks: `__it3dBatchInventory()` (per batch: instances, finest triangles, structural and small
   counts; totals; placed objects and their classes), `__it3dMapCull.force({ hideAll })` or
   `.force({ hideIds: [unit, ...] })`, `.clear()`, `.state()`.

   Inventory table (the lead fills it on the app, Aquarius 139134df):

   | | batches | instances | finest triangles | placed objects | structural | small |
   |---|---|---|---|---|---|---|
   | all (2026-12-17) | 37 | 18,619 | 16.10 M | 13,021 | 1,256 | 11,765 |

   Per-batch rows not read yet (the next loan, with round 2).

   **Gate run, 2026-12-17 7:40 PM** (hindsight-hook's build 3b80cde61 = feat/hook-all + main e20b8d76c,
   aids off; Aquarius, first person following 2533274851996701 at 25.7 s, paused; four alternating
   pairs, median of the deltas). CONFIRMED as measured:

   | Case | Scene triangles | Draw calls | Scene GPU deltas | Median | Picture |
   |---|---|---|---|---|---|
   | 1-2. knob off to on, all visible | 29.19 to 29.19 M | 230 to 230 | -2.21 -1.96 -0.09 -0.25 | -0.25 ms (drift) | byte-identical shots |
   | 3. knob on, `hideAll` | 29.19 to 7.77 M | 230 to 239 | -5.20 -5.40 -3.94 -6.58 | **-5.20 ms** | props, panels, plants gone; merged map stays |
   | `hideAll` with the knob off | 29.19 to 29.19 M | 230 to 231 | 0.07 0.23 -0.13 -0.64 | 0.07 ms | unchanged |

   - The drop of 21.4 M is about three times the batches' front triangles, so the prepass and back
     siblings follow the swap.
   - After `clear()` and the knob off, the picture comes back byte-identical once the view settles (the
     first frame after differs, auto exposure settling).
   - Shadows, minimap and top-down keeping every instance is covered by the tests, not read on the app.

   Gate the lead runs, same view as step 1 (paused, first person at 26 s), scene-pass GPU read with
   `renderer.info` triangles:
   1. `mapCull` off: picture, triangles and frame time match the build before this round.
   2. `mapCull` on, `__it3dMapCull.clear()` (all visible): identical picture, identical triangle count
      through our list.
   3. `mapCull` on, `force({ hideAll: true })`: the instanced batches vanish from the view, and the
      triangle drop equals the batches' front plus their prepass and back siblings' triangles (not only the front's),
      while the minimap, shadows and top-down still show them.

2. **The query loop.** Its first read reports CPU ms per 1,000 queries before any tuning (each query is
   its own draw call through ANGLE; the frame has 4 to 5 ms of CPU today). The hierarchy keeps the count
   down: a hidden 8 m cell is one query for everything in it, only passing cells open their units.
   The loop's state is on a hook (units, queried this frame, kept, frames to settle after a cut), and
   the lead reads the realized triangles while playing in first person as soon as it exists, before
   any polish: if motion keeps most of the map drawn, the budget, N and cluster size change.

   **Built (round 2, `web/src/features/match-replay/scene3d/mapCullLoop3d.ts`), not yet read on the
   app.** Nodes: 8 m cells by each placed object's center; inside, structural objects alone and small
   props in 4 m clusters. Queries are a pool of 512 box meshes made with the view (in the scene before
   the warm-up), on the prepass layer at render order -0.5, so three draws them right after the
   prepass and they test against its depth only; `onBeforeRender`/`onAfterRender` begin and end an
   ANY_SAMPLES_PASSED_CONSERVATIVE query; only result-available is polled. Rules: N = 3; inflation
   0.25 m + travel x measured latency; cut at 2 m or 30 degrees in a frame; above 1 m a frame
   everything in the frustum draws; a box holding the camera (near + 1 m) draws unqueried; budget 512 a
   frame, hidden nodes first, visible ones round robin about one in 4 frames. Off in top-down and
   orbit; `force()` pauses the loop until `clear()`. Hook: `__it3dMapCull.loop()` (units, cells,
   structuralNodes, clusters, queriesLastFrame, keptUnits, keptTriangles, hiddenUnits, latencyFrames,
   framesSinceCut, loopMs, drawMs, msPer1000Queries, cutsSeen). All thresholds INFERRED.

   **Read on the app, 2026-12-17 8:05 PM** (hindsight-hook's build b0c4c77c6 = feat/hook-all + main
   48c09b9ac, aids off; Aquarius, first person following 2533274851996701). CONFIRMED as measured:

   - Paused at 25.7 s: settles in about 40 frames (from 13,021 units drawn to 3,718 kept, 4.40 M finest
     triangles); scene pass 29.19 to 13.39 M. Nodes: 51 cells, 1,256 structural, 265 clusters.
     Paired GPU deltas (knob off to on, 35 frames each after 35 to settle): 3.77 -1.98 -1.96 -2.19,
     median **-1.96 ms**. The census hide of the conservative per-instance set gave -4.32 ms at 11.29 M
     with no queries running, so about 2 ms goes to the queries themselves (GPU), INFERRED until a
     frozen-set read isolates it.
   - CPU: loop plus box draws 1.3 to 1.9 ms a frame paused, **7.46 ms per 1,000 queries**.
   - In motion, 20 to 29 s at 1x (unpaired, 9 s each): knob on 18.79 M median triangles (p90 21.81 M),
     scene GPU median 17.4 ms (p90 23.0); knob off 29.16 M, 16.9 ms (p90 22.2). The budget is full
     (512 queries every frame) and the loop costs 2.3 ms CPU (p90 3.4). 301 frames against 361 in the
     same 9 s: **a net loss in motion.**
   - No cut was detected in the stretch; no pop-in clip taken (moot until the loop pays).

   **Decision:** queries as built cost more than they save. One round 3 attempt at query cost, with a
   hard gate, before switching to the baked table (step 3's other source):
   - `freeze()` on the hook: keep the flags, stop the queries, so a paired read isolates the queries'
     GPU cost.
   - Cheaper queries: every box in one buffer drawn with raw GL in one place (no three per-object
     overhead), a budget near 128, visible nodes rechecked every 16 frames or so, structural pieces
     grouped into their cell's clusters unless a piece is larger than a cluster.
   - Gate, in motion at the busiest fight: scene GPU at least 2 ms better than knob off, loop CPU under
     0.7 ms a frame, and more frames delivered over the same 20 to 29 s stretch than knob off (round 2
     lost 60 of 361 while its GPU number looked nearly even). The freeze() paired read plus the boxes'
     screen coverage (`boxScreens`) tell fill cost from call cost: if the queries still cost near 2 ms
     GPU with one buffer and 128 a frame, it is fill, and larger clusters make it worse.
   - Fails: queries stop here. Next is a **depth pyramid test** (fable-release-helper, 2026-12-17), not
     the baked table: after the prepass, a small max-depth mip chain from its depth (from a quarter-size
     copy); one draw tests every unit as a point into an N-wide strip (project the box, pick the mip where
     it covers about 2 by 2 texels, compare its nearest depth with the farthest there); the strip read
     back without blocking (`readRenderTargetPixelsAsync`) and used one or two frames later. Cost does
     not grow with units or box size, so every instance is tested singly each frame with no budget and
     N drops to 1 or 2; conservative because the pyramid keeps the farthest depth; same cut and travel
     rules. Risk to measure: a hidden stall on ANGLE in the depth copy or the readback (CPU around both).
     Programs and targets made at load.
   - The baked table moves to last: it needs the never-seen cut's sampling plus per-cell storage, and the
     pyramid test, if it works, makes it unnecessary.

   **Built (round 3, `mapCullGl3d.ts` + `mapCullLoop3d.ts`), not yet read on the app.** Every node's
   box in one static buffer (36 vertices a node, corner plus sign; inflation is one uniform), one raw
   GL program linked and warm-drawn at construction, issued from one hook mesh's `onAfterRender` at
   render order -0.5 on the prepass layer (one drawArrays per query). GL state: masks, depth, cull,
   blend, stencil, polygon offset and program through three's `renderer.state` (its cache stays
   true); VAO and ARRAY_BUFFER read and bound back; viewport and framebuffer untouched, no
   `resetState()`. Budget 128 a frame, visible nodes rechecked about every 16 frames; a piece stays
   alone only when its largest side exceeds 4 m, everything else joins its cell's 4 m cluster.
   Hook: `__it3dMapCull.freeze()` / `.unfreeze()`; `loop()` adds `frozen`, `nodes`, `boxScreens`
   (summed screen-rect fraction of last frame's queried boxes: fill against call cost).

   **Read on the app, 2026-12-17 8:30 PM** (hindsight-hook's build b618141ed = feat/hook-all + main
   f7ffbe8c3, aids off; same view). CONFIRMED as measured:

   - Nodes 532 (51 cells, 202 alone, 279 clusters). CPU 0.2 to 0.5 ms a frame (passes the 0.7 ms line).
   - Paused: settles slowly, 80 frames in still at 18.3 M (round 2 reached 13.4 M); the queried boxes
     cover up to 30 screens a frame (`boxScreens`). Freeze paired read (running vs frozen, same set,
     16.81 M): -0.85 -0.64 -0.6 +0.14, median -0.6 ms of query GPU at about 5 screens covered.
   - Motion, 20 to 29 s at 1x, off/on/off/on: knob on 23.2 and 24.3 M median triangles, scene GPU 16.97
     and 16.64 ms, 378 and 380 frames; knob off 29.25 and 29.2 M, 16.81 and 16.94 ms, 289 and 394
     frames (the first off run was slow for another reason). Boxes cover 20 screens median (p90 26 to
     30). **Fails the gate**: no GPU gain in motion. The cost is fill (boxes rasterized across the
     screen), and the coarser grouping plus a budget of 128 leaves most of the map drawn while moving.
   - **Queries stop here.** Next: the depth pyramid test above. Round 2 and 3 code stays behind the off
     knob until it is replaced.

   **Depth pyramid, read on the app 2026-12-17 8:55 PM** (`mapCullPyramid3d.ts`, hindsight-hook's build
   d347f25d5 = feat/hook-all + main aa8c01904, aids off; same view). CONFIRMED as measured:

   - Paused at 25.7 s: settles in 8 to 16 frames to 2,917 kept units (5.54 M finest), scene 29.19 to
     15.40 M. Knob paired deltas -4.60 -1.87 -1.91 -2.56, median **-1.91 ms**. Freeze paired (running
     vs frozen, same set): +0.55 -1.50 +0.17 +0.90, median +0.55 ms: the pyramid's own GPU cost is
     within noise. Latency about 2 frames, 7 levels, level 0 488 x 275.
   - Motion, 20 to 29 s at 1x, off/on/off/on: on 15.10 and 14.00 ms scene GPU median at 18.5 and 18.4 M;
     off 18.37 and 17.93 ms at 29.0 and 29.2 M: **3.3 to 3.9 ms saved**. Frames 309 and 377 on, 200 and
     342 off (the first off run after opening is slow again, as in round 3). CPU (pyramid plus
     readback) median 0.5 ms, p90 2.0 to 2.2 ms (readback spikes). **Passes the gate** on GPU, CPU
     median and frames; the p90 CPU spikes are to bring down.
   - The set is looser than the ideal (15.4 M against 11.3 M paused): quarter-size level 0 and the 2 by
     2 span keep near-occluded units. A finer level 0 is the lever if more is wanted.
   - **Defect:** the pyramid's third program (`map-cull-pyramid`, drawn into a 244 x 138 level) is not
     warmed at load and linked at its first draw: an 838 ms freeze when the knob turns on. Fix before
     anything else.
   - Pop-in: one clip with the knob on (20 to 23 s at 0.5x, 267 frames), five frames read at grid size,
     no hole seen. Not yet the full check (full-size frames, knob-off comparison, cut, respawn, 4x).

   **After the read (2026-12-17).** The late link's cause: the construction warm ran the same pyramid
   step as a frame, with the level count still 1 (it is set at the first resize), so the 2 x 2
   reduction never drew at load; reduce-from-depth and the test did (the two programs the load
   counted). `warm()` now draws each of the three into a target of its kind (R32F level, RGBA8
   result); not yet read on the app. The query path is removed: `mapCullGl3d.ts`, the loop class,
   cells, clusters, budget and its report, and `__it3dMapCull.source()`; no query program, box buffer
   or query hook mesh is made at load any more. `mapCullLoop3d.ts` keeps only the cut, fast-travel and
   inflation rules the pyramid uses; `freeze()` / `unfreeze()` stay (the pyramid honors them).

   **Follow-up read, 2026-12-17 9:15 PM** (hindsight-hook's build d2d469c58 = feat/hook-all + main
   14fd61d11). CONFIRMED: turning the knob on links nothing (`links`: 0 while shown). Pop-in: clips
   with the knob on and off over 20 to 23 s at 0.5x (four matched moments compared side by side),
   the death at 31.7 s through the respawn at 1x, and 40 to 56 s at 4x (nine frames each at third
   size): no hole or missing piece seen. Six cuts were detected over the clips. Pyramid CPU 0.2 to
   0.3 ms, readback 0.4 to 0.5 ms a frame at rest. Open: the readback p90 spikes are not split yet.

   **Recharge and Live Fire, 2026-12-18 5:20 PM** (main 064a32060 packaged, BelowNormal, look settings
   at defaults; each map's densest 10 s of kills, first person; paired paused read as above, then the
   same 9 s at 1x off/on/off/on). CONFIRMED as measured:

   | Map, moment | Scene triangles off / on | Paused scene GPU delta | Motion scene GPU off / on | Motion fps off / on |
   |---|---|---|---|---|
   | Recharge 512155b9, 649 s (a followed player) | 12.5 / 10.1 to 10.5 M | -0.80 ms | 7.95, 8.84 / 8.39, 7.95 ms | 51.0, 50.7 / 45.8, 50.6 |
   | Live Fire abb84d42, 237 s (a followed player) | 26.8 / 16.1 to 16.5 M | -0.92 ms | 12.42, 12.56 / 10.11, 10.17 ms | 41.7, 44.1 / 47.3, 49.2 |

   - Recharge: nothing gained; the scene pass is about 8 ms of an 18 ms frame, so another stage holds
     it near 50 fps. Live Fire: 2.3 ms of scene GPU and about 5 fps in motion. Culling CPU median 0.3 to
     0.4 ms, p90 0.6 to 0.8 ms on both.
   - Pop-in, Live Fire 231 to 237 s at 0.5x with culling on (506 frames, 18 read at grid size): no hole
     or missing piece seen. Recharge has no pop-in clip yet.

   **Built (the depth pyramid test, `mapCullPyramid3d.ts`), not yet read on the app.** The flags'
   default source behind the same knob (`__it3dMapCull.source('queries')` brings round 3 back). The
   depth: the scene target already has a depth texture (DEPTH24_STENCIL8), but it is attached while the
   pass draws, so the prepass hook (order -0.5) blits its depth (DEPTH_BUFFER_BIT only, same size,
   NEAREST) into our own DEPTH24_STENCIL8 target; cost risk: one full-size depth copy a frame, and ANGLE
   may take a slow path for depth blits (pyramidMs shows the CPU side). After the pass: level 0 is the
   max of 4 x 4 (R32F), then 2 x 2 maxes down to 8 px; one full-screen draw tests every unit into a
   128-wide RGBA8 grid (boxes from a float texture packed at rebuild); `readPixels` into our own pack
   buffer plus a fence polled each frame (r170's `readRenderTargetPixelsAsync` exists but leaves its
   pack buffer bound until it lands, which would break the synchronous reads of the highlight meter
   and the minimap). Depth is three's standard (0 near, 1 far, no log or reversed buffer). N = 2; the
   loop's cut, fast-travel and inflation rules, plus the rect grown by turn x latency. Off-screen boxes
   answer visible (three's per-instance frustum cull owns them). Hook `loop()`: `source`, `pyramidMs`,
   `readbackMs`, `latencyFrames`, `keptUnits`, `keptTriangles`, `levels`, `level0`, `tests`, `answers`.
3. **Polish and the step 4 checks**, then the Recharge and Live Fire tables.

The merged map (2.3 M) follows as step 2b, below, unchanged.

### 2b. The merged map drawn by cell

- At merge time (`batchLayered` / `concatIndices`), sort each merged mesh's triangles by cell, with
  cells in Morton order so neighbors are close in the buffer. Keep per-cell index ranges and tight
  per-cell bounds (from the real triangles, not the grid box). This must happen before
  `releaseIndexAfterUpload` drops the CPU copy.
- Draw a merged mesh as a list of index ranges, one multi-draw call. The ranges of consecutive visible
  cells are joined into one, so a mostly visible map stays a few ranges.
- How to multi-draw a plain `Mesh` in three r170: its `renderBufferDirect` uses
  `WEBGL_multi_draw` only for `isBatchedMesh`, and flagging the mesh as batched changes its program
  (`USE_BATCHING`). The route is a small patch in the style of `batchedColorTexture3d.ts`: a flagged
  mesh draws its range list with `multiDrawElementsWEBGL`, with no program change. Marked and listed
  like that file, with a test that fails when three's `renderBufferDirect` changes shape, so an upgrade
  cannot drop it silently. A real `BatchedMesh` is ruled out: `USE_BATCHING` is a new program for every
  map material variant (warm-up and late-link exposure), it copies the vertices (shared with the hidden
  surfaces for raycasts), and it brings its own per-frame loop.
- **The range list is per render.** The same meshes are drawn by the probe captures, the minimap, the
  outline mask, the exposure meter and the shadow passes, some with override materials. The list is set
  for the main camera's scene pass only and cleared after it, never left on the mesh; a test covers it.
- The cell structure serves any source of visibility: frustum, queries or a baked table.
- The prepass sibling and the back-face mesh read the same visible-cell list. The back faces have their
  own index (`backFaces3d.ts`), so they get their own per-cell ranges on the same grid.
- Frustum culling per cell comes with this step at no extra cost.
- Sun shadow casters (`shadowProxy3d`, `map-shadow`) are drawn only when the shadow map updates:
  out of scope.
- **Gate:** with every cell visible, the picture is identical and the scene pass costs the same (paired
  reads). The draw count from three is unchanged.

Load time: sorting about 11 M triangles in JS is INFERRED at a few hundred ms. If it shows as a long
task in the load report, move the bucketing into the export (Go, `internal/mapmesh`: each surface's
triangles pre-sorted on a global grid, so the client only merges buckets). That would need a
BuildFormat bump, which costs Jordan a rebuild, so only if the load report shows it.

**Built 2026-12-22** on the draw-thread branch (`mapCells3d.ts`), with 2 m cells and the pyramid's test as
the source. Against the live depth on Live Fire's fight, 2 m cells keep 16 to 32% of the merged map's
triangles, 4 m 21 to 38%, 8 m 32 to 67%. It takes the scene pass from 19.7 to 14 M triangles and gains
about 1 fps at most on a 3090: triangles are cheap there, draws are not.

### 2c. The draws with nothing to show (built 2026-12-22, `mapPieces3d.ts`)

A batch whose every object is hidden, a map piece drawn on its own, and what stands at a fixed place (racks,
pads, the items on them, dropped weapons at rest) each still cost a full draw behind a wall. They are
units of the same test; the hidden ones go off their layers for the scene pass, the after-occlusion
pass and the exposure meter, and come back for the shadow map, which three renders inside the scene pass.
An item's place is measured at load from the form it draws: one box size for all was mostly air, and a
corner of it past a wall kept the item drawn. On a 3090 at 1080p Standard, Live Fire's fight: 47.5 to
51.1 fps, 1.5 ms less on the draw thread, same picture. After a camera cut everything is drawn until the
first answer, about three frames.

### 3. Occlusion (the step that removes the hidden map)

Two sources of visibility, chosen after step 1:

- **Queries** (below): smaller to build, but their failures depend on timing and camera speed.
- **A baked table:** per cell, the cells visible from sample points in it (cell ids rendered into cube
  maps on the GPU, at load or first open, cached by map build, dilated to neighbors so nothing slips
  through a gap). No latency and no per-frame cost; its misses come from sampling, are the same every
  run, and can be tested offline. The bigger job. It is weighed against the queries, not only kept as a
  fallback for them.

The queries:

- WebGL2 occlusion queries (`ANY_SAMPLES_PASSIVE_CONSERVATIVE`), one per cell in the frustum, shared by
  the 7 meshes, the prepass and the back faces (not one per mesh and cell): the cell's bounds drawn with
  no color or depth write, tested against the depth the prepass just laid. The prepass draws the cells
  visible last frame, so those are the occluders.
- The depth they test against holds only opaque map geometry: no glass, no cutout drawn without its
  alpha test, no first-person arms or weapon, no players. Any of those would hide cells that are in
  fact visible.
- WebGL2 returns a query's answer at a later frame at the earliest (on ANGLE perhaps 2 to 3), so each
  frame uses older answers. The rules that keep the delay from showing as missing geometry:
  - a camera cut is detected from the camera's own jump (position or rotation change per frame), not
    from a list of user actions: in first person a respawn, a death, a translocator or a kill cam
    teleports the camera with no seek and no follow switch. A cut draws every cell in the frustum that
    frame, then queries start again;
  - a cell entering the frustum is drawn until a query says otherwise;
  - a cell is dropped only after N frames reported hidden (start at 3);
  - the boxes are inflated by the camera's travel per frame times the measured query latency (not a
    fixed size), which also covers 4x and 8x playback and frame stepping; above a set travel per frame,
    every cell in the frustum is drawn;
  - a hidden cell is queried every frame; a visible one can be queried every few frames (staggered) to
    cap the query count;
  - only result-available is ever polled; nothing blocks on a result, and nothing waits on one while
    the view is paused.
- Top-down and orbit see the whole map, so the queries are pure cost there: culling is off in those
  views.
- Queries are issued with raw GL inside the scene pass, after the prepass, with three's state reset
  around them; or as small three meshes whose `onBeforeRender` and `onAfterRender` begin and end the
  query. The builder picks one and states the CPU cost per query in the report.
- ANGLE on D3D11 has no native multi-draw. INFERRED: it lowers a multi-draw to a loop of draws in the
  GPU process, so a fragmented visible list costs real CPU there. Joining consecutive ranges (step 2)
  is the first answer; the query step reports the D3D draw count it produces. If that is still costly,
  one dynamic index buffer compacted when visibility changes, drawn with a plain draw, replaces the
  multi-draw.

### 4. Check (the lead)

- Paired reads (base, off, back on, four pairs) at the room view and the busiest fight, plus Recharge
  and one more arena map.
- `theater.mjs readycheck` on one match: no late links, no new long load task.
- Pop-in: a moving-camera clip at 10 fps or more through doors and around corners (first person and
  free camera), a seek, a follow switch, a respawn, and 4x playback; every frame read. Then `theater.mjs compare` against the
  Aquarius tour film (match 43cbb810) at the export change's four moments.
- The `mapCull` switch (default off until the default flip above) for the A/B.

## Step 1, first numbers (2026-12-17, Aquarius 139134df, first person following 2533274851996701 at 26 s, paused, app at its defaults)

Run with the census injected live (`tools/live-scene.mjs` on `mapCensus3d.ts`, surfaces found by
shared position attributes), on hindsight-hook's combined build (no map changes against main).
CONFIRMED as measured, one view:

| Cell size | Merged-map triangles | In the frustum | Seen (exact) | Conservative |
|---|---|---|---|---|
| 4 m | 2.30 M in 303 cells (943 surfaces) | 40.3% (112 cells) | 31.0% (56 cells) | 36.7% (76 cells) |

- **The merged map is now only 2.3 M of the roughly 10 M triangles a pass.** After the export change
  (72d51195) most map triangles are instanced (`plantBatch3d` level batches, BatchedMesh). The plan
  as written covers the merged map only, so its ceiling here is about 1.5 M triangles a pass. The
  instanced batches are where the triangles are, and they already sit in spatial cells (`levelBatch3d`
  picks levels per cell) with three's per-instance frustum culling switched off on purpose (no
  per-frame walk over instances, `plantBatch3d.ts` 181). Next: count the instanced triangles per view
  the same way, and cull the level cells (frustum first, then visibility) rather than single instances.
- The back-face census read 24% of the plain back-face triangles (203 of 958 surfaces, 2.38 M) seen
  from one cube point; NOT trusted: the instanced batches are not drawn as occluders in it, so back
  faces they would hide count as seen. 21 instanced back batches are not counted at all.
- The 4 m cell call took 113 s with the page busy (the per-cell id render); the back-face cube call
  about 2.5 min. A third call (28.9 s view) ended with the page reloaded (hook gone, match back at
  ready, no context-lost line in the console): cause unknown, the census's GPU load is the suspect.

## Step 1, with the instanced batches (2026-12-17 6:13 to 6:19 PM, same match, view and build)

Census `68d96d8e` injected live: id renders in 500k-triangle chunks, the instanced batches counted
and drawn as occluders. Each call took about 86 s with the page answering between chunks (busy
stretches up to about 40 s). The 25.5 s and 28.9 s first-person views turned out to be the same
place (camera within 1.5 m): this is one view, the busiest fight inside Blue Base. CONFIRMED as
measured; 4 m cells; shares of triangles:

| | Triangles a pass | In the frustum | Seen (exact) | Conservative | Seen per instance |
|---|---|---|---|---|---|
| Merged map, 25.5 s / 28.9 s | 2.30 M (943 surfaces) | 85% / 85% | 38% / 45% | 59% / 64% | |
| Instanced batches, 25.5 s / 28.9 s | 7.6 M (40 batches, 18,573 instances) | 75% / 79% | 42% / 50% | 64% / 63% | 14% / 15% (1,427 / 1,311 instances) |
| The level pick's own 8 m cells (441) | 7.6 M | 93% / 91% | 60% / 65% | | |

What it says (INFERRED from the shares and section 14's roughly 7 ms of map triangle cost):
- **Cell culling at 4 m (conservative):** about 6.2 M of 9.9 M triangles kept a pass, about 37% fewer,
  roughly 2.5 ms. It passes the gate (2 ms at the busiest fight) narrowly, and only if the cost is linear
  in triangles.
- **Per-instance visibility is the real prize:** only 14 to 15% of the instanced triangles belong to an
  instance with a visible pixel. Merged map seen per 4 m cell plus instances seen is about 2.1 M a pass,
  about 79% fewer, roughly 5.5 ms. The instanced batches already draw from three's BatchedMesh lists
  (`setVisibleAt` per instance, multi-draw), so for them the culling needs no three patch: the work
  is deciding visibility per instance cheaply (queries per level cell first, then per instance inside
  the cells that pass), or on the GPU (WebGPU, item 3).
- Frustum alone (4 m cells) keeps about 79% here: the busiest fight looks across the open middle.

Back faces (plain surfaces only, 2.38 M; the 21 instanced back batches are not counted yet), with
every batch as an occluder, accumulated over two cube points at that one place: 73 of 958 surfaces,
13.5% of the triangles. One place is not "ever visible from inside"; the share will rise with more
points.

## The prize, measured (2026-12-17 6:30 PM, same view, hindsight-hook's combined build 3266a0c2)

Census `b5c6609e` injected live, then `__it3dCensusHide` in four alternating pairs per mode (base,
hidden, restored; scene pass GPU, median of 35 woken frames each; the app at normal priority). Only the
instanced batches are hidden; the merged map stays. Every placement restored afterwards (scene back at
29.59 M triangles). CONFIRMED as measured, one view; absolute ms are that build's, the pairs are valid:

| Hidden | Placements hidden | Scene triangles | Scene pass GPU, deltas | Median |
|---|---|---|---|---|
| Every instance with no visible pixel (exact) | 17,401 of 18,573 (6.61 M a pass) | 29.59 to 10.53 M | -6.01 -6.40 -3.71 -4.45 | **-4.45 ms** |
| Every instance outside the conservative 4 m cells | 7,187 (2.88 M a pass) | 29.59 to 21.13 M | -1.73 -1.51 -3.99 -0.70 | **-1.51 ms** |

- The cost is roughly linear in triangles here (about 0.2 ms per million drawn, across the three passes).
- **Cell-level culling at 4 m fails the 2 ms gate** at the busiest fight (-1.5 ms), even before any query
  cost. The 8 m level cells would cull less.
- **Per-instance visibility is worth up to about 4.5 ms** for the instanced batches at this view (the
  exact ceiling: no inflation, no hold frames, paused). What a conservative per-instance system realizes
  lies between 1.5 and 4.5 ms; the census can measure that figure next (each instance's inflated box
  against the map's depth), and it decides whether 2a is built. The census reports it per row as
  `instancedConservativeInstances` / `instancedConservativeInstanceTriangles` (of
  `instancedFrustumInstances`), and `__it3dCensusHide({ mode: 'instanceConservative' })` hides outside it
  for the paired scene-pass read: read below.

## Per-instance conservative, measured (2026-12-17 6:39 to 6:50 PM, same build)

Census `8948c5c7` injected live: each instance in the frustum gets an occlusion query on its own box,
inflated 0.25 m, against the map's depth (merged map plus instanced batches); then
`__it3dCensusHide({ mode: 'instanceConservative' })` in four alternating pairs. Every placement
restored afterwards. CONFIRMED as measured:

| View | Instances in the frustum | Kept (conservative, per instance) | Scene triangles | Scene GPU deltas | Median |
|---|---|---|---|---|---|
| Busiest fight, 25.7 s (Blue Base, first person) | 10,563 | 2,320 (1.49 M of 7.6 M, 20%) | 29.19 to 11.29 M | -4.69 -5.09 -4.32 -3.30 | **-4.32 ms** |
| Same, exact (pixel seen) for comparison | | 1,100 (0.90 M) | 29.19 to 9.84 M | -4.32 -4.07 -4.91 -4.67 | -4.32 ms |
| 120 s, another part of the map (death camera) | 8,954 | 1,002 (1.12 M of 9.05 M, 12%) | 32.13 to 9.94 M | -6.53 -9.48 -4.22 -3.36 | **-4.22 ms** |

- **Per-instance conservative culling passes the 2 ms gate with room: about 4.2 to 4.3 ms** at both
  views, as much as the exact set (the inflation and the extra 1,200 instances cost nothing measurable).
- This is the paused steady state. Step 2a's realized figure in motion (hold frames, query budget,
  convergence after cuts) is still to be measured, and query cost (about 10,000 instances in the frustum,
  clustered to 1,000 to 2,000 units) is not in these numbers.
- Decision: 2a is worth building, per instance (clustered small props, structural pieces alone), with
  our own draw list for the main pass.

## What it might save

Unknown until step 1. INFERRED: if the room view sees only 10 to 20% of the map, most of the map's
roughly 7 ms of triangle cost goes away across the front faces, the prepass and the back faces, plus
some of the shading. The busiest fight, which looks across open space, will gain less.

## Never seen from play (Jordan, 2026-12-17)

Jordan: Aquarius is surrounded by geometry nobody sees from inside; only a few skylights high up show
the sky. That geometry is a static cut, cheaper than any per-frame query and additive to it:

- Measure first: run the exact census from a spread of points players actually stand at (positions from
  the match ledger across stored Aquarius films, plus spawns), union the seen sets, and report the
  triangles never seen from any of them, by batch and by merged surface.
- If that share is large, those pieces are drawn hidden (kept for the warm-up, raycasts and shadows as
  the data needs) rather than deleted, from a per-map list built from the game's playable area (its
  kill and soft-ceiling volumes, through libtool), never from a list picked by eye.
- Runs in parallel with the runtime culling, whichever method wins: it has no per-frame cost and adds
  to it.
- A draw list for player views only (first and third person), never a deletion: the free camera,
  top-down, orbit and recordings from outside the play space keep everything.
- Sample points cover the whole play space at standing, crouching and jumping heights, the seen set is
  dilated, and it fails safe: anything unsampled counts as seen.
- The same census settles the back-face question: back faces seen only through the skylights or through
  gaps in our own geometry.

## Connections

- The pins and the 28 instanced nodes at their finest (TODO item 1) are separate and add to this.
- The instanced meshes (`plantBatch3d`, BatchedMesh) already cull per instance by frustum. They could
  read the same cell visibility later.
- WebGPU (item 3) could move these tests to the GPU (compute culling with indirect draws). That is a
  reason to keep that test, not a dependency of this plan.

## Who does what

- Builders: step 1's hook; step 2; step 3. Each is one time-boxed round (15 to 25 minutes) on its own
  branch, with targeted tests only (`npx tsc --noEmit -p .`, `npx vitest related --run <files>
  --maxWorkers=2` from `web\`). No app looks.
- The lead: every read and look on Jordan's app (arena matches only), the merge, and one batch build
  per round.
