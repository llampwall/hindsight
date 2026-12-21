# Shadow texel packing: four shadow depths in one atlas fetch

A source note for writeups. Snapshot from 2026-12-20 (Round 6 of the frame-rate work, docs/FRAME-RATE.md
section 14). Hindsight's lamp shadow filter used to read 24 atlas texels per shadowed lamp per pixel. It now
reads 6 and gets the same picture. The design came from Codex (Jordan's coordinator session), and
hindsight-opus built and measured it. It is a rediscovery of a known layout (see Prior work).

## The setup and its constraints

- The map's placed lamps (Forge and native spot lights) draw static shadows from depth tiles rendered once at
  load (`lampShadows3d.ts` `renderLampShadows`). Each tile is `side × side` texels (512, halved until all tiles
  fit; 256 on Aquarius, 66 tiles).
- The tiles live in a shared RGBA float atlas (`uBakedIrr`). The same texture holds the probe irradiance, the
  lamp grid, the lamp records and the gobos. It is a 32-bit float texture whenever a map has lamps
  (`clusteredLights.ts` `appendLampData`).
- Every shadow read is a `texelFetch` of a linear texel offset (`lampTexelIn`: a float quotient for the row,
  then one exact correction). Tiles are stored row after row at `offset + y * side + x` in tile UV order, so
  a tile's rows do not line up with the atlas's rows.
- **No sampler to spare.** The layered map materials already use all 16 texture units of a typical GPU, which
  is why the atlas is shared in the first place. That rules out a separate depth texture with hardware
  comparison sampling (`sampler2DArrayShadow`). That path also carries a potential precision risk: hardware
  filter weights are fixed point. It has not been shown to differ, since it was never built.
- **No `textureGather`.** WebGL2 (GLSL ES 3.00) does not have it.

## The filter

`clusteredLightShader.ts` `sampleLampShadow` follows the game's static shadow filter (shader 036dcaa0
L9762-9849):
- the projected depth minus the tag's bias;
- six taps on a disc (`LAMP_SHADOW_DISC`), rotated per pixel and scaled by the Filter Width in tile UV;
- averaged.

Each tap (`lampShadowTap`) does compare-before-interpolate, like a linear comparison sampler:
- find the 2×2 texels around the tap: `p0 = floor(uv * side - 0.5)`, clamped to the tile, and
  `p1 = min(p0 + 1, side - 1)`;
- compare the pixel's depth with each texel (`step(d, depth)`, 1 lit and 0 shadowed);
- blend the four results bilinearly with the tap's fraction `f`.

So the filter costs 6 taps × 4 texels = **24 fetches and 24 address calculations** for each shadowed lamp a
pixel is inside.

## The change: one fetch per tap

A tile texel used only its R channel, and G, B and A sat unused. Now each tile texel carries its own 2×2
neighborhood:

| Channel | Before | After |
|---|---|---|
| R | depth at (x, y) | depth at (x, y), unchanged |
| G | unused (0) | depth at (min(x+1, side−1), y) |
| B | unused (0) | depth at (x, min(y+1, side−1)) |
| A | unused (0) | depth at (min(x+1, side−1), min(y+1, side−1)) |

- **Packed once, at load, in tile UV order.** `packShadowNeighbors(data, offset, side)` (`lampShadows3d.ts`)
  runs right after the shadow pass writes a tile's R channel. That write includes the half turn of
  `tileTexelOfPixel`, so neighbors are taken in the final UV layout the shader indexes, not in the render's
  pixel order.
- **Borders are clamped exactly as the shader clamps `p1 = min(p0 + 1, side - 1)`.** At the tile's last column or row, the
  "neighbor" is the texel itself, so the packed value equals the old fetch there too.
- **Undrawn tiles start fully lit.** All four channels are initialized to depth 1 (`appendLampData`), so a
  tile the shadow pass never draws reads lit in both paths.
- **The fog still reads R.** The volumetric fog's lamp shadow (`volumetric3d.ts` `fogLampShadow`) reads only
  R, which is unchanged. Nothing else reads G, B or A of tile texels.
- **The tap** becomes the code below. `p0`, `f`, the bias, the per-pixel rotation and the blend order are
  untouched.

  ```glsl
  vec4 s = step(vec4(d), lampTexel(base + p0.y * side + p0.x));
  return mix(mix(s.r, s.g, f.x), mix(s.b, s.a, f.x), f.y);
  ```
- **No extra atlas bytes and no extra sampler.** The tiles already took four channels per texel, so the
  packing fills space that was allocated and unused. The atlas keeps its size, format and binding. The
  occlusion store (`indirectAo3d.ts`) copies the atlas in full RGBA at the atlas's own float type, so the
  packed channels survive that copy without rounding.

**The 75% is a fetch count for this filter:** 24 fetches and 24 address calculations become 6. Time saved
is a different number (below): the lamp loop does much more per lamp than these fetches, and only pixels
inside a shadowed lamp's frustum, within its fade distance, run the filter at all.

## Code and commits

All on `main`:
- `58e6021a8`: `perf(lamps): pack each shadow tile texel's neighbours, one fetch per shadow tap`.
  - Shader: `web/src/features/match-replay/scene3d/clusteredLightShader.ts`, `lampShadowTap`.
  - Packing: `lampShadows3d.ts`, `packShadowNeighbors`, called in `renderLampShadows`.
  - Initialization: `clusteredLights.ts`, `appendLampData`.
- The knob is `lampShadowPacked` (`perfToggles3d.ts`, uniform `uMapTermsD.x` in `mapTerms3d.ts`), on by
  default. Off reads the four texels' R as before, so one load can A/B the two paths. Outside the merged map
  program (players, first-person rig) the packed path is always used.

## Validation

- **Unit test** (`lampShadows3d.test.ts`, "packs each tile texel…"):
  - a 7×7 tile with tied depths;
  - 4000 random taps, edges and equal depths included, where one packed fetch gives exactly the four-fetch
    result;
  - R unchanged, and texels outside the tile untouched;
  - undrawn tiles lit in all four channels.

  Codex's separate synthetic CPU check found 0 mismatches in 120,000 cases.
- **Pixel check on the app** (Aquarius 139134df, film 27 s, paused, first person):
  - The paused frame drifts between several images by itself, so the check compares sets of hashes.
  - Packed on and packed off share four byte-identical frames.
  - With lamp shadows switched off, the frames match neither set. So shadows were in view, and the packed
    path draws them identically.

## Measurements

Each A/B had the same build and point of view, with the three other exact levers on in both arms, as
A/A + 6 counterbalanced ABBA pairs + A/A on Jordan's PC (RTX 4080, 1080p, app at AboveNormal). Windows with
outside GPU disturbance or a screensaver were retaken or dropped. Windows with a little over one core of
outside CPU load were kept and marked (7 of 16 in the heavy run, at 1.01 to 1.24 cores). All numbers are B − A.

Times are in ms per frame and frame rate in fps. "6/6" counts the pairs where B was better.

| Window (film frames) | `gpu.scene` by pair, ms | GPU p50, ms (A/A) | GPU mean, ms (A/A) | main + HUD mean, ms (A/A) | fps (A/A) |
|---|---:|---:|---:|---:|---:|
| Heavy Aquarius view [758, 940), GPU-limited | −0.35 to −1.00, 6/6 | −0.60, 6/6 (0.36) | −0.50, 6/6 (0.91) | −0.65, 6/6 (0.48) | +1.77, 6/6 (2.11) |
| Light Aquarius window [2528, 2710) | −1.05 to +0.24, 5/6 | −0.43, 3/6 (0.75) | −0.52, 5/6 (0.95) | −0.64, 5/6 (1.74) | +0.53, 5/6 (8.17) |

Honest limits:
- One map and one viewpoint. The filter only runs where shadowed lamps are, so the saving scales with how
  much of the screen sits inside them.
- The defensible result is the heavy view's GPU p50, −0.60 ms against a 0.36 ms A/A spread, with main + HUD
  also beyond its spread. GPU mean and fps are inside their spreads. The light window agrees in direction
  (5 of 6 pairs at the scene's GPU time) but stays inside its spreads.
- A separate screen with the lamp shadows switched off (merged map program only, 4 pairs) cost 1.85 ms
  less GPU on the heavy view. Its first two pairs had outside GPU use differing by about 5 points between
  arms, so it is a rough price of the whole shadow path, not a bound this change is measured against.
- A whole-app number (a matched build from before the change) was not taken.

## Prior work

This is a rediscovery of an established layout, not an invention, and no claim is made that it matches
either implementation:
- **The same layout:** Yuri Kryachko, "Using Vertex Texture Displacement for Realistic Water Rendering",
  *GPU Gems 2* (2005), section 18.2.4, "Packing Heights for Bilinear Filtering", packs a texel's 2×2
  neighborhood of heights into one RGBA texel, so a manual bilinear filter needs one fetch:
  https://download.nvidia.com/developer/GPU_Gems_2/GPU_Gems2_ch18.pdf#page=6
- **Four shadow depths per fetch, a different layout:** Louis Bavoil, MS thesis (University of Utah, 2007),
  section 5.5. It packs the first four depth-peeled layers of one shadow-map texel into RGBA (5.5.2: "the
  four first depths for each light beam"), not a texel's 2×2 neighbors:
  https://www.sci.utah.edu/~csilva/papers/thesis/louis-bavoil-ms-thesis.pdf#page=57
