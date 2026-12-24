# hud-paint: the HUD painter offline

`node tools/hud-paint.mjs` paints one first-person HUD screen at a given state to PNG files in a few
seconds, with no app, no browser and no GPU: a weapon's hip reticle, its scope screen, or the weapon
corner. It runs the page's own painter modules from `web/src` (`model/reticleScreens.ts`
`paintReticleScreen`, `model/aimHud.ts`, `model/weaponCornerState.ts`, `ui/weaponCornerPaint.ts`,
`model/hudWarp.ts`), loaded through Vite's SSR transform, never a copy, on a real 2D canvas in node
(`@napi-rs/canvas`, a web/ dev dependency: Skia, the engine Chromium's canvas uses, prebuilt binaries,
no native build step).

It exists so a builder who changes the HUD painter or its data can see the result before reporting,
instead of waiting for a packaged build, an install, a match, a seek and a crop on another machine.

## HUD painter changes: look before you report

Paint the screen you changed at the state you changed it for, read the PNG, and say what it shows.
The widget list (`--widgets`) is the text twin of the picture: quote it when a widget is missing, in
the wrong order, the wrong colour or the wrong blend.

## The data

The HUD set is game-derived and is never committed. Two sources:

- `--hud-set <dir>`: a HUD set folder (`reticle-screens.json`, the PNGs it names, the HUD fonts). By
  default `web/test-output/hud-set` (gitignored), which this writes on a machine with the game files:

  ```
  go test -tags gamefiles ./internal/weaponicons -run TestHudSetForPaint -count=1
  ```

  (`HUD_SET_OUT` writes it elsewhere.) The app's own HUD set folder on a machine that ran this
  branch's build works too. A set of another format than the checkout's (`RETICLE_SCREENS_VERSION`)
  is drawn with a warning: rebuild it.
- No HUD set: the corner paints from the committed record `model/weaponCornerLayout.sample.json`
  (records only, no art). Image quads draw as labelled magenta boxes and the picture says NO ATLAS.
  Reticles need a HUD set.

## On a build machine

This PC may be busy, and the game files live on the build machines. Commit, then run the export and
the paints there and fetch the PNGs back (`<run-on-build-machine>` is the runner that sends a
committed branch to a build machine, runs `npm ci` in `web/`, runs the command in the checkout and
fetches the named files):

```
<run-on-build-machine> <branch> \
  --fetch web/test-output/hud-paint/corner-A-warped.png \
  --fetch web/test-output/hud-paint/hinf_br75.png \
  cmd /d /c "go test -tags gamefiles ./internal/weaponicons -run TestHudSetForPaint -count=1 && node tools/hud-paint.mjs --corner --corner-state A --warped --layers --widgets --out web/test-output/hud-paint/corner-A-warped.png && node tools/hud-paint.mjs --screen hinf_br75 --layers --widgets --zoom 4 --out web/test-output/hud-paint/hinf_br75.png"
```

The export takes about 25 s and each paint a few seconds. Everything it writes is under
`web/test-output/` (gitignored).

## Options

What to paint:

- `--screen <weapon key>`: the weapon's hip reticle at rest (`hinf_br75`, `hinf_shock_rifle`; `--list`
  prints the HUD set's keys). With `--state level=1` the scope screen is painted over it.
- `--corner`: the weapon corner (CUI screen `ecab1ddc`).

State (`--help` prints each key with the code field it sets):

- `--state k=v,...`: the reticle's and scope's inputs (bloom, field, on-target tint, hit tick, kill
  marker, sprint, alternate mode, outline, scope level and transition, magazine, HUD Opacity).
- `--corner-state <A|B>[,k=v,...]`: the corner's inputs on a preset: held and stowed weapon (a weapon
  key, resolved to its UI sprite through `weap` and `internal/refdata/data/weapon_icons_tags.json`, or
  a sprite number), magazine and reserve, grenade type and count, equipment frame and uses, HUD Opacity.
  - `A`: VK78 in hand at 20 | 40, MA40 stowed, 1 Frag, equipment frame 4 (the Repulsor glyph) with 3 uses.
  - `B`: BR75 in hand at 33 | 108, MA40 stowed, 2 Frags, the equipment slot empty.

Size and look:

- `--at <1080p|1440p|4k|N>`: the view height the app would paint at (default 1080p: 0.5 px per HUD
  canvas unit, the canvas being 3840 x 2160); `--scale <px per unit>` overrides it.
- `--warped` (corner): painted as `WeaponCorner3d` paints it, flat at the app's raster density and bent
  through the game's HUD warp (the exact CPU warp, `paintWarpedCpu`) onto the view, cropped to the look
  crop 520 x 240 at (1400, 840) of 1920 x 1080 (scaled with `--at`), so it overlays a game crop of the
  same rectangle. Without it the corner is flat (no warp) over the record's region.
- `--crop x,y,w,h`: the crop of the view (reticle default: 160 x 160 around the center).
- `--bg <#rrggbb|checker|file.jpg>`: the backdrop (default `#202020`). Additive light can only be
  judged over a backdrop: pass the game crop to judge it over the same scene.
- `--zoom <n>`: nearest-neighbour enlargement of every PNG written.
- `--out <file.png>`: the composite (default `web/test-output/hud-paint/<screen>.png`).
- `--layers`: also writes `<out>-cover.png` (the covering layer) and `<out>-light.png` (the additive
  light, sRGB-encoded and premultiplied, as the 3D pass takes it); the app keeps the two apart.
- `--widgets`: prints every primitive in draw order: group (reticle, scope, static, live), kind, the
  bitmap and its art size or the text, the corner widget's id and name, its box in output pixels, its
  colour before the CUI decode, its opacity and its blend (`over`, `multiply`, `add(light)`), then the
  corner's skipped widgets with their reasons and the state used.

The composite is the app's: the corner and the scope are laid as the 3D pass's `coverOf` does
(linear light, at the HUD Opacity gain) and the reticle as the page lays its canvas (sRGB, at the HUD
group's opacity); then the light is added in linear light at the gain (`hudLight3d.ts`).

Compare:

- `--compare <game crop.jpg>`: writes `<out>-compare.png`, the crop left and ours right (over the crop
  when `--bg` is that same file, else over the `--bg` colour).
- `--offset x,y`: shifts ours over the backdrop by whole pixels.
- `--region name=x,y,w,h` (repeatable): prints the mean sRGB of the game crop and of ours in the box,
  numbers to quote.

## What it does not prove

It is the painter's output, not the app's frame. What the app does after the painter is not here: the
3D scene behind the HUD, the post-processing the 3D view applies to the whole frame (bloom, exposure,
the colour grade), the GPU twin of the warp (the app's live HUD warps on the GPU, `paintWarped`; this
uses the exact CPU warp the export uses), the text rendering of the browser (Skia here too, but its
font fallback differs when a HUD set has no fonts), and the page's own scale and pixel ratio. A
merge is still decided by the app look against a game reference (`theater.mjs compare`).

## What a picture proves

The harness shows what a rule paints at the state you give it, not whether the rule is applied at the
right moments. A rule that changes WHEN something shows (a state fed from the film, an animation
started by an event) is checked against game footage of that moment before it is fed: in December
2026 a can-shoot dim fed from reloads and an intro played at every swap both painted exactly as the
record says and were both wrong in play, because the game shows neither at those moments.
