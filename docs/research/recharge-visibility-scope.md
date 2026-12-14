# Recharge precomputed visibility: scope study (2026-12-13)

Scoping only, no product code. Question: can the game's precomputed visibility (PVS) cull
Recharge's map draws? Context: at the busiest fight the map is 258 of the 393 scene-pass draws
(draw census, CONFIRMED per the brief); the main thread is the limit.

All tag numbers below come from the Library's libtool, CONFIRMED unless
marked INFERRED. Recharge = map key `sgh_blueprint`, module
`deploy\pc\levels\multi\sgh_blueprint\sgh_blueprint-rtx-new.module` (1705 tags, 43 groups,
`libtool mapgroups -map sgh_blueprint`). Its own tags: `sbsp` `68e3bf66` (exactly 1),
`levl` `d7014717` (exactly 1). No `bspv` tag in the module.

## 1. Is the data present and decodable?

Decodable: yes. Both tags decode fully against the Z-15 layouts (`tag 68e3bf66 -module <m>`
and `tag d7014717 -module <m>`: "sbsp.xml (aligned) fits", "levl.xml (aligned) fits").
Present and useful: no. The PVS Recharge ships is trivial.

- `levl` `zone set pvs`: **one** zone set (`zone sets|[0]`). `zone set pvs|[0]/structure bsp
  mask/flag data` = 0x00000001 (one structure BSP, matching the single sbsp). `bsp cluster
  mapings/root clusters`: **one** record (bsp index 0, cluster index 0). `connected clusters`:
  **one** record (bsp 0, cluster 0). No `attached clusters` records. No
  `baked_pvs_reference_tag` field among the zone set's fields, and no `bspv` tag exists in the
  module. There is nothing here to cull with: the one zone set marks the one BSP root-connected.
- `sbsp` `68e3bf66`: **no** `cluster portals`, **no** `CLUSTER INFO`, **no** per-cluster
  `portals`/`portal_indices`, **no** per-cluster bounds. The Library's own field meanings
  (`internal/viewer/data/field_meanings/sbsp-*.json`, data/m-qwen-look3) name
  `clusters/bounds x/y/z` as the whole-map geometry extent, matching the root world bounds, not
  per-cluster bounds. Live Fire's indexed sbsp `7047b96f` also decodes with zero portal and
  CLUSTER INFO fields: the absence is in the maps, not our decode (INFERRED: the Z-15 snapshot
  matches this build; fields change between updates, and runtime-computed visibility cannot be
  ruled out from tags alone).
- What the sbsp does carry (all CONFIRMED from the decode):
  - `clusters/instance Buckets Block`: 1 bucket holding 128 rtgo sub-buckets, each with
    `runtime geo tag reference` + `runtime geo mesh index` + an `instances Data Block` of
    instance indices; 2405 instance entries in total.
  - `uniqueIos`: 128. `instanced geometry instances|[0..127]`: each with `position`, `scale`,
    `bounds x0`, `world bounding sphere center`/`radius`. `Instance Count` field = 5164.
  - `super node parent mappings`: a single root super node, `first_aabb_index` = -1 (no AABBs);
    `super node recursable_masks|[0]/mask` = 0x7fff.
  - World bounds: x [-993.9, 1713.5], y [-1320.4, 1320.4], z [-250, 250] (a ~2.7 x 2.6 km map).
- libtool lookup gap (not built here, per the brief): no verb packages the instance buckets /
  IO bounding spheres as one answer; today they are reachable only through the full `tag` dump.

## 2. How our export groups geometry

- `CollecteMaillageMonde` (`third_party/map-images/himap/maillage_monde.go:217`) walks every
  structure BSP's instances (`ParcourtInstances`, line 309) and appends each mesh into ONE
  `out.Structure` group (line 292), then walks every other scenario-named structure into the
  same group (lines 316-327). Foliage is routed out to the instanced plant table (line 283);
  decor, shadow-pass and terrain get their own groups.
- `GroupeMaillage` (`maillage_monde.go:166-180`) is one indexed soup: a single vertex buffer
  plus `Indices map[materialGlobalID][]uint32` — indices grouped by material GlobalID only.
- The GLB writes one node per non-empty group (`structure`, `structureTerrain`, `decor`,
  `ombre`; `himap/glb.go:229`) with one primitive per material (`himap/geometry.go:80`,
  `himap/glb_test.go:18,53`).
- The viewer draws "one glTF primitive per game material" (`web/src/features/match-replay/
  scene3d/mapModel.ts:6-7`); families are structure/decor/see-through, and `batchDraws` draws
  merged-material surfaces per node+material (`mapModel.ts:426-429`). three-mesh-bvh is already
  linked for raycasting (`mapModel.ts:22`).
- Consequence: **no drawn map mesh ties to a cluster.** The instance-to-bucket(rtgo) link
  exists only in the sbsp; the export bakes every instance into per-material soups. Per-cell
  culling needs the export to split spatially; without a split the ~258 whole-map material
  primitives each cull as one unit, and most stay visible from mid-map.

## 3. Estimate for a camera in the fight area

Precomputed visibility would drop **0%** of Recharge's clusters, instances and triangles: the
PVS it ships marks the single BSP root-connected in one zone set (section 1, CONFIRMED), and
there are no cluster portals to walk. Any culling win must come from spatial partitioning, not
from PVS. What spatial data exists to partition with: 128 rtgo buckets / 2405 placement
instances with per-IO world bounding spheres (CONFIRMED above). The dropped share would be
view-dependent; Recharge is a small open arena, so from mid-map a frustum cull drops little
(INFERRED, not measured — this task runs no app). The draw-cost context is the census fact:
258 map draws at the busiest fight, all per-material primitives. Triangle context
(`libtool lod sgh_blueprint -rank`, CONFIRMED): the bake is 3,881,540 instance triangles over
536 meshes / 2660 instances; architecture_unsc is 70.2% of them (462 meshes), props 23.3% (44
meshes); the single costliest mesh, `24353a02/1` (props, 11 instances x 35,518 tris), is 10.1%
of the bake, and the top 10 meshes together are 31.7%.

## 4. The plan (smallest set of changes)

Since PVS is absent, the plan is spatial cell culling; the game's own buckets can seed the
cells:

1. **Export split** (himap fork + `internal/meshbuild` + `internal/mapmesh`): cut the
   `out.Structure` soup into spatial cells (per rtgo bucket = 128 cells, or a grid at ~128 wu),
   stamp each primitive's cell id; materials still merge within a cell. Bump `BuildFormat`
   (`internal/mapmesh/mapmesh.go`) and the cache revision (caches key on builder revision).
   Size: ~1-2 days.
2. **Library decode verb** (optional, only if cells come from the game's buckets rather than a
   grid): a libtool verb packaging buckets → rtgo → instance indices + IO bounding spheres. The
   raw fields already decode via `tag`; packaging is ~0.5 day in `cmd/libtool`.
3. **Viewer culling** (`mapModel.ts` / the map layer): per-frame frustum test of cell bounds
   (128 boxes, negligible CPU), hide out-of-frustum cells; visible cells draw their merged
   material primitives as today. Size: ~0.5 day.

Cheaper, almost as good:

- **Split only the costliest material primitives** spatially, keep the rest merged. The ranking
  exists (`libtool lod sgh_blueprint -rank 10`, section 3): the top 10 meshes are 31.7% of the
  bake, led by `24353a02/1` at 10.1%. Fewer export changes, culls the draws that hurt;
  granularity stays coarse for the long tail (462 architecture meshes).
- **GPU occlusion queries on mesh bounds**: three.js exposes no occlusion-query support; this
  is custom WebGL2 query + async readback work with stall risk, dearer than CPU cell culling for
  a similar win. Not recommended first.
- **The game's real runtime visibility** (the exe gathers object bounds per frame — Library
  research `frame-inventory.md`, `indirect-scale.md`): that is an exe-reading project in the
  Library, far larger than anything in the tag data path, and it produces runtime state we
  cannot prebake into the export.

## Cell split design (2026-12-13, design only)

Measure first: `node tools/mapCullEstimate.mjs --glb <mesh.glb> --cell 32,64,128 <pose flags>` (GLB from
`GET /api/matches/<id>/mesh.glb`, `serve.go` handleMesh, route in `remote_routes.go`; pose from
`window.__it3dView.camera`). It prints, per cell size, draws today, with per-cell meshes and with one
`BatchedMesh` per material. Pick the size from those numbers; cells only pay with batching unless the
per-cell count drops below today's.

Export (himap fork, LOCAL-CHANGE; smallest change, CONFIRMED by reading the code named):
- `OptionsCuisson.CelluleMaillage float64` (0 = off, today's file byte for byte). `internal/meshbuild`
  sets it for native maps only (variants, weapons, pieces keep 0).
- `GroupeMaillage` gains `Cellules map[uint32][]uint32`: one cell id per triangle, parallel to
  `Indices[id]`. `ajoute` (`maillage_monde.go:445`) fills it from each triangle's world centroid,
  `floor(c / size)` packed in a uint32. `Indices` keeps its type, so `probeForIndices`,
  `retireSansDessin`, `Triangles` and the plant routing read as before.
- `ecritIndicesGroupe` (`glb.go:914`): per material, sort its triangles by cell (stable) and write one
  index accessor per (material, cell) run; `meshGroupeSondes` writes one primitive per run with the same
  shared `attributes` and the same material/probe rank, and `extras: {cell: [ix,iy,iz], min, max}`
  (bounds in the GLB frame). Only `structure` and `decor` split; `structureTerrain`, `ombre`, plants,
  mobiles stay whole. The rtgo-bucket alternative (128 sbsp buckets) needs the instance-to-bucket map
  threaded through `ParcourtInstances`; the grid needs nothing from the tag and is sized by measurement.
- `BuildFormat` 156 -> 157 (`internal/mapmesh/mapmesh.go`): every native map rebuilds once. The BVH
  sidecar needs no revision (stale by mtime against the GLB, `serve_bvh.go`; its header checks counts).
  `geocompress` needs nothing (more, smaller index views). Commit needs a `Library-Finding: none`.

Viewer (primitive extras land in `geometry.userData`, GLTFLoader r170 `assignExtrasToUserData(geometry,
primitiveDef)`):
- `layeredBatch3d` groups by node + material + attributes and concatenates indices into ONE mesh
  (`drawOnce`), which would merge the cells back. With cells: each group becomes a `THREE.BatchedMesh`,
  one geometry per cell (the attributes compacted, as `layerBatch3d` does for the variant layer), one
  identity instance each, `perObjectFrustumCulled` and `sortObjects` on: one multi-draw per material,
  nothing when every cell is out of view.
- The map's merge then plans with `BATCHED_LIMITS` instead of `WEBGL2_LIMITS` (`mapModel.ts:684`; the
  batching program takes two more texture units, see `mapModel.ts:1361`). A composition the tighter plan
  refuses keeps its classic layered material and draws per cell (or whole) as an ordinary mesh.
- Already batch-ready (CONFIRMED): the baked-light graft (`bakedLightShader.ts:545`, `USE_BATCHING`),
  back faces (`backFaces3d.ts:65`), the depth prepass (`depthPrepass3d.ts:97` `batchedSibling`), the
  r170 color-texture workaround (`batchedColorTexture3d.ts`). Decal prints (`decalBatch3d`, own
  `onBeforeRender` per merged mesh) and see-through glows stay as they are.

## Verdict

The premise "use the game's precomputed visibility to skip map pieces" does not hold for
Recharge: its `levl` PVS is one trivial zone set and its `sbsp` carries no portals, cluster
info or per-cluster visibility lists (CONFIRMED by decode; the Live Fire comparison suggests
arena maps ship this way generally, INFERRED). Reaching 60 fps by culling map draws means
spatially splitting the export and culling cells in the viewer (plan above), or accepting the
per-material primitive as the culling granularity.
## Estimate (2026-12-13): the split does not cut draws

`node tools/mapCullEstimate.mjs` on Recharge's served GLB (default quality), four cameras at the
fight (512155b9: one player in third person at 33 and 35 s, two players in first person at 35.2
and 36 s), cell sizes 16 to 128 world units. CONFIRMED:

| camera | culled per primitive today | BatchedMesh per material | per-cell meshes | triangles after split |
|---|---|---|---|---|
| 3rd, 35 s | 872 | 868 | 1,211 to 3,289 | 2.52 to 2.69M of 2.99M |
| 3rd, 33 s | 520 | 472 to 492 | 741 to 763 | 1.22 to 1.90M of 2.21M |
| 1st, 35.2 s | 605 | 566 to 577 | 675 to 2,229 | 1.52 to 1.68M of 2.50M |
| 1st, 36 s | 852 | 844 to 845 | 1,183 to 3,408 | 2.50 to 2.66M of 2.98M |

The GLB carries 1,201 drawn primitives and the viewer merges them by material to about 258 draws,
which is already below any culled count above: from the fight nearly every material has a piece
in view. A cell split only drops triangles (GPU), and the main thread is the limit. Verdict: do
not build the split. Fewer map draws can only come from fewer materials per draw.
