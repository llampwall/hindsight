# Generic alpha-cutout rule (onyx/cutout-generic)

Landed: this branch merged (db0de10f via ec22f7a7). The BuildFormat number below is the one this
branch bumped to at the time; the repo's current BuildFormat (`internal/mapmesh/mapmesh.go:544`)
has since moved on to 156.

Replaces the per-shader hand list (`decoupe.go`'s `rolesDecoupe`, 10 shader IDs) with ONE rule,
`decoupeGenerique` (`third_party/map-images/himap/decoupe.go`), keyed on the shader DECLARING one
of the engine's four generic alpha-cutout threshold fields (`ac_threshold`, `tod_threshold`,
`decalNormalClipThreshold`, `particleAlphaClipThreshold`) together with one of a small set of
declared texture names. The 4c8f46d6 poster family's add+pow shape (`decoupeParNoms`) is kept as
its own function — it reads the material's own first color layer, not a named texture — but the
new rule reuses the same add+pow math when a shader happens to declare `alpha_power`/`alpha_add`
alongside its threshold field on a DIFFERENT named texture (confirmed on `alpha_map`'s own
family, CSV-verified below).

## Key on declared names (CONFIRMED)

onyx already reads declared parameter names by `mapvar.LabelHash` (`couches_noms.go`,
`decoupe.go`'s own `nomAlphaPuissance`/`nomAlphaAjout`/`nomSeuilDecoupe`). The texture names in
infinite-library's `ac-threshold-family.csv` (DXC's own compiled field names, trimmed) carry the
engine's real declared parameter name with a `"_texture"` suffix — CONFIRMED against onyx's own
already-known hashes for the three names it could cross-check:

- `hashTexture("alpha_map")` = `0xaa8e74ef` = `nomCarteAlpha` (materiaux.go)
- `hashTexture("macro_coh_texture")` = `0xcdfccd37` = `nomHauteurMacro` (couches_hauteur.go)
- `hashTexture("surface_color_map")` = `0x9d92f94d` = `nomsSurfaces[1].couleur` (couches_noms.go)

(checked with a scratch `mapvar.LabelHash` test against these constants this session, removed
before commit — command: `go test ./himap/ -run TestScratchHashCheck -v` from
`third_party/map-images`). No generated ID table was needed for any of the families this rule
covers; every one resolves by its own declared name.

`decoupeGenerique` resolves the texture directly through the material's `ParametresShader` map
(the same way `nomCarteAlpha`/`nomAtlasFeuillage` already do), NOT through the material's layer-0
color map: `grayscale_map`, `macro_coh_texture` and `macro_transparency_map` are measured
(couches_hauteur.go, couches_noms.go) to be a DIFFERENT bitmap from the visible diffuse layer on
their families, so reading "the first color layer's own alpha" (decoupeParNoms's approach) would
have silently cut nothing on them (a diffuse texture's own alpha is usually opaque).

## Channel (new)

`Decoupe` gained a `Canal` field (0 = the old heuristic, 1-4 = explicit R/G/B/A) because the CSV's
real alpha tests are not all on the alpha channel: `alpha_map` tests red, `grayscale_map` blue,
`macro_transparency_map` green. `encodeMasque` (glb_masques.go) and `couleurMasque`
(glb_couches.go) — the two places that bake a cut's value into an exported PNG's alpha — now read
`Canal` when set; every existing call site (none of which set it) keeps its old heuristic exactly
(`TestDecoupeParNoms`, `TestEcritGLBPosterDecoupe`, `TestDecoupeAtlasFeuillage`,
`TestEcritGLBDecoupeAtlas`, `TestDecoupeDuShader`, `TestEcritGLBDecoupe`,
`TestEcritGLBCouchesDecoupe`, `TestDecoupeMasqueStyle` all still pass, unchanged). The crossing
pre-check (`alphaTrancheDecoupe`, gates a cut off a material whose mask never actually crosses the
threshold) reads the same explicit channel through the new `canalOctet`/`alphaTrancheCanal`
helpers.

## Both draws, no new pipeline (CONFIRMED)

The cut is carried entirely as a `Decoupe` on the material, the same type decoupeParNoms already
produces; `glb.go`'s existing code path (`aDecoupe && masque != nil`, `materiaux.go`'s
`litPostprocess`) sets `AlphaMode = "MASK"`, `AlphaCutoff`, `extras.decoupe` and
`DecoupeApplique` for ANY `Decoupe`, regardless of which function produced it. The viewer's
`layeredCutDepth`/`mergedCutAlpha` (added in 53af06f2/6fc7b576) read `extras.decoupe`'s presence
and the glTF MASK alpha, not which game channel fed it — so both the main draw and the shadow/
depth draw cut correctly with no TypeScript change (`web/src/features/match-replay/scene3d/
layeredMaterial.ts` grep-checked this session: `DecoupeApplique` is Go-internal, `json:"-"`; the
TS side only reads `decoupeMasque`/the glTF alpha mode).

## Export with alpha (CONFIRMED, no change needed)

`textures_monde.go`'s `resoutTextures` already loads ANY `mat.Decoupe.Bitmap` into `m.Masques`
(a separate map from `m.TexturesCouches`), regardless of which function set `Decoupe` — this was
already true before this branch (used by `decoupeDuShader`'s hand table and
`decoupeAtlasFeuillage`). `LitBitmap` decodes it as a full-channel `Texture`, not the lossy JPEG
diffuse path; `couleurMasque`/`encodeMasque` always write the chosen channel's value into a fresh
PNG's alpha. No widening of `imageCouleurAlpha` (the decal path) was needed: that gate is for a
DIFFERENT case (a decal's own base color map keeping its own alpha), not this one.

## Before / after counts (CONFIRMED against infinite-library's `ac-threshold-family.csv`)

Computed this session directly against the CSV (177 distinct shaders across the whole
installation declare one of the four fields):

| | count |
|---|---|
| distinct shaders with a generic threshold field, whole install | **177** |
| covered BEFORE (rolesDecoupe/decoupeParNoms by shader ID) | **4** (`4a13c07c`, `70d10617`, `b125c3cf`, `5a4ba711`) |
| covered AFTER (`decoupeGenerique`, by declared name) | **80** |
| newly covered | **76** |

`TestDecoupeGeneriqueCensus` (`third_party/map-images/himap/decoupe_generique_census_test.go`)
checks the brief's five named biggest-uncovered shaders plus a sixth small-family shader against
`decoupeGenerique` directly (offline, no game files): all six now cut, for **9,545,995** five-map
triangles newly reached:

| shader | texture | channel | five-map tris | before | after |
|---|---|---|---|---|---|
| `2f41fa3a` | `surface_color_map` | alpha | 2,478,406 | uncut | **cut** |
| `6cb3add7` | `surface_color_map` | alpha | 1,259,914 | uncut | **cut** |
| `c406a4d4` | `grayscale_map` | blue | 2,890,880 | uncut | **cut** |
| `dd26a1d3` | `grayscale_map` | blue | 1,389,571 | uncut | **cut** |
| `4a8713ab` | `alpha_map` | red (add+pow) | 1,526,384 | uncut | **cut** |
| `1fe32543` | `macro_transparency_map` | green | 840 | uncut | **cut** |

The six texture families now in `famillesDecoupeGenerique` (`surface_color_map`, `alpha_map`,
`macro_coh_texture`, `macrocoh`, `macro_transparency_map`, `grayscale_map`) account, per the
Library's cutout-sweep five-map table (not present in this checkout), for: `surface_color_map`
4,963,297 + `grayscale_map` 4,601,523 +
`alpha_map` 1,718,786 + `macro_transparency_map` 840 = **11,284,446** five-map triangles now
reached by the generic rule (`layer1_color_map`, 334,036, stays with `decoupeParNoms`, already
fixed for `4c8f46d6` and now structurally reachable for its siblings through that same function).

## Still not cut, and why (deliberate, not an oversight)

- **`sdf_bitmap`** (96 discard sites, `4934c8d6` etc.): some of its rows are the plain
  `texture.r < ac_threshold` shape, but others are
  `((t1*t1)*(3-(t1*2)) - ac_threshold) < 0` — a smoothstep-shaped remap of the sampled value
  before the compare (an SDF edge, not a bare alpha test). Cutting on the raw channel against the
  same threshold would land the edge in the wrong place. Needs that remap term read and inverted
  before it is safe to generalize (the Library's cutout-sweep notes, row 6's own caution).
- **`Dissolve_Mask` / `DissolveTexture2` / the `Diffuse_Map` and `UV_Distortion` rows with a
  `SoftClip_forHair` term** (dissolve VFX reveal progress, hair rendering): these are an animated
  gameplay progress threshold or a hair-specific soft-clip blend, not a static material look
  question (sweep-cutout.md row 10). Cutting them from the tag's own baked `ac_threshold` would
  show whatever reveal-progress state the tag happened to have at export time, not the game's
  actual static look (the Library's cutout-sweep notes, row 10).
- **`layer1_control_map`, `slot_0_color_map`, `slot_2_color_map`, `slot_3_color_map`**: some rows
  blend in a second Forge overlay layer's own opacity (`slot_3_forge_layer_opacity`,
  `layer2_heightBlendRange`, …) before comparing to the threshold — the discard is on a
  layer-blended value, not a bare texture channel. Left out until that blend term is read.
- **`tod_noise_map`/`tod_threshold`**: the one family that currently declares `tod_threshold` has
  a time-of-day-blended formula (`sat(alpha_add + pow(...))`, a day/night frac term), not a plain
  compare; the Library's cutout-sweep notes flag it "not traced past the leaf." `tod_threshold` stays in
  `nomsSeuilsGeneriques` (the rule recognizes the field structurally) but has no texture paired to
  it in `famillesDecoupeGenerique`, so nothing is cut through it yet — this is intentional, not a
  bug, and should be revisited once that family's full slice is read.
- **`decalNormalClipThreshold`'s decal-ish families** (`color_map`, `coneMap`): the
  `MelangeOpaque` gate this rule shares with `decoupeParNoms` naturally excludes actual decals
  (their blend mode is `melangeDecalAlpha`, not opaque); not independently traced this pass
  whether any OPAQUE material also uses these names, so none are in `famillesDecoupeGenerique`
  yet.

## What the theater should look at live

- **Foliage on Live Fire and Aquarius** (`2f41fa3a`'s family, `surface_color_map`): should now
  show leaf-edge holes instead of solid opaque card.
- **Streets' posters**: unchanged behavior (still `decoupeParNoms`), confirm no regression from
  the `Canal` field's default (0) on that path.
- **The Aquarius `grayscale_map` family** (`c406a4d4`/`dd26a1d3`, 4.3M tris on Aquarius alone per
  the Library's cutout-sweep five-map table): the biggest single visual change this branch makes; watch
  for the blue-channel mask producing the wrong cutout shape if the CSV's channel read is
  mismeasured on this family specifically (not independently re-verified against a real export
  this session — read-only against CSV + synthetic unit data, no gamefiles slot taken).

## BuildFormat

Bumped to **68** at the time this branch merged (coordinator correction: 67 was taken meanwhile
by `fable-fps`'s sign fix on main, 27ed957c). The repo's current BuildFormat
(`internal/mapmesh/mapmesh.go:544`) is 156; later work has bumped it further since.
