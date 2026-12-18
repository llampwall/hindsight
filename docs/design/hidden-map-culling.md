# Hidden-map culling: a plan

Status: proposed, 2026-12-17 (hindsight-opus). Item 1 of "Frame rate, GPU side" in `docs/TODO.md`.
Numbers are from `docs/PERFORMANCE.md` sections 8 and 14 to 16 unless marked otherwise.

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

## Steps, each gated on the one before

### 1. Size it (one builder round, then one read on the app)

A dev hook, for example `window.__it3dCellCensus(cellSize)`, that:

- gives every merged-map triangle a cell (by its centroid on a grid of `cellSize` metres);
- draws the merged map once into an offscreen target, from the main camera, with a cell-id material;
- reads the target back and counts the distinct cells and the triangles in them.

The lead runs it at three views (the room view of sections 14 to 16, the busiest fight of section 8,
top-down), for 2, 4 and 8 m cells.

Output: the share of triangles in visible cells per view and cell size. **Gate:** if the room view sees
more than about a third of the triangles at the best cell size, stop here and write it in
PERFORMANCE.md. That is the most this design can save.

### 2. The merged map drawn by cell (the main build work)

- At merge time (`batchLayered` / `concatIndices`), sort each merged mesh's triangles by cell, with
  cells in Morton order so neighbors are close in the buffer. Keep per-cell index ranges and tight
  per-cell bounds (from the real triangles, not the grid box). This must happen before
  `releaseIndexAfterUpload` drops the CPU copy.
- Draw a merged mesh as a list of index ranges, one multi-draw call. The ranges of consecutive visible
  cells are joined into one, so a mostly visible map stays a few ranges.
- How to multi-draw a plain `Mesh` in three r170: its `renderBufferDirect` uses
  `WEBGL_multi_draw` only for `isBatchedMesh`, and flagging the mesh as batched changes its program
  (`USE_BATCHING`). The likely route is a small, marked patch in the style of
  `batchedColorTexture3d.ts`: a flagged mesh draws its range list with `multiDrawElementsWEBGL`, with
  no program change. Converting the merged meshes to a real `BatchedMesh` is the fallback; it copies
  the vertices (they are shared with the hidden surfaces for raycasts) and adds the batching shader
  chunk.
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

### 3. Occlusion (the step that removes the hidden map)

- WebGL2 occlusion queries (`ANY_SAMPLES_PASSIVE_CONSERVATIVE`), one per cell in the frustum: the
  cell's bounds drawn with no color or depth write, tested against the depth the prepass just laid.
  The prepass draws the cells visible last frame, so those are the occluders.
- WebGL2 returns a query's answer at a later frame at the earliest, so each frame uses older answers.
  The rules that keep the delay from showing as missing geometry:
  - a camera cut (seek, follow switch, view change, a jump of the free camera) draws every cell in the
    frustum that frame, then queries start again;
  - a cell entering the frustum is drawn until a query says otherwise;
  - a cell is dropped only after N frames reported hidden (start at 3);
  - a hidden cell is queried every frame; a visible one can be queried every few frames (staggered) to
    cap the query count;
  - the boxes are inflated a little (start at 0.25 m).
- Queries are issued with raw GL inside the scene pass, after the prepass, with three's state reset
  around them; or as small three meshes whose `onBeforeRender` and `onAfterRender` begin and end the
  query. The builder picks one and states the CPU cost per query in the report.
- ANGLE on D3D11 has no native multi-draw. INFERRED: it lowers a multi-draw to a loop of draws in the
  GPU process, so a fragmented visible list costs real CPU there. Joining consecutive ranges (step 2)
  is the first answer; the query step reports the D3D draw count it produces.
- **Fallback if pop-in shows anyway:** a per-cell visibility table baked on the GPU, at load or on
  first open, cached by map build: from sample points in each cell, render cell ids into cube maps and
  record which cells show. That has no frame of delay, but it is a much bigger job (sampling density,
  dilation to neighbors so nothing slips through a gap, bake time) and is only built if step 3's rules
  fail.

### 4. Check (the lead)

- Paired reads (base, off, back on, four pairs) at the room view and the busiest fight, plus Recharge
  and one more arena map.
- `theater.mjs readycheck` on one match: no late links, no new long load task.
- Pop-in: a moving-camera clip at 10 fps or more through doors and around corners (first person and
  free camera), a seek, and a follow switch; every frame read. Then `theater.mjs compare` against the
  Aquarius tour film (match 43cbb810) at the export change's four moments.
- A console knob (`mapCull`, default on) for the A/B.

## What it might save

Unknown until step 1. INFERRED: if the room view sees only 10 to 20% of the map, most of the map's
roughly 7 ms of triangle cost goes away across the front faces, the prepass and the back faces, plus
some of the shading. The busiest fight, which looks across open space, will gain less.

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
