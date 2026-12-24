# HUD coverage: the renderer against the game's UI records

Snapshot from 2026-12-24, branch `feat/hud-audit` (cut from `feat/weapon-corner` at 35ca925e2), export format 20. A dated record: rerun the census before acting on any number.

**Rerun:** `node tools/hud-census.mjs` on a machine with the game files (writes `web/test-output/hud-census/`, gitignored: `hud-census.json`, `hud-census-summary.txt`, `hud-census-record.json`, `reticle-screens.json`). Go half: `internal/weaponicons/hud_census_gamefiles_test.go` (`TestHudCensusFromGame`, tag `gamefiles`). Page half: `web/src/features/match-replay/model/hudCensus.census.test.ts` (skipped without `HUD_CENSUS_DIR`).

How it counts (C = straight from the census JSON, I = my reading of it):
- **record**: every element of the screen expanded with its templates (`expandCuiTree`), all eight property kinds.
- **exported**: what the viewer merges (`reticleScreenOf`, `scopeScreenOf`; for the corner, the layout record's spec nodes that the solver placed as widgets).
- **drawn**: the real prim code (`reticlePrims`, `cornerPrims`). A reticle widget draws at a moment when taking it out of the screen takes primitives away. Moments, as `aimHud.ts` passes them: hip rest, hit, headshot, kill, sprint, alt mode, full bloom; scope at level 1 with a full magazine, level 2, an empty magazine. Corner: rest (one weapon, two frags, no equipment), a stowed weapon, equipment filled.
- **handled sets** come from the code: `DRAWN` / `LAYOUT` / `LOGIC` / `DATA_CONTEXTS` and `contextValue`'s cases are parsed from `reticleScreens.ts`, the moment fields from `aimHud.ts`, `LAYOUT_PROPS` from `weaponCornerState.ts`. A property counts as read when a painter asked for it while running (node values behind proxies, bound values through the binding map).
- A "fault" is a widget that draws nothing at rest, of a kind the code draws, that the record leaves visible at rest. Widgets the record hides at rest, or that are event markers (hit, kill), are not counted as faults.

## Totals (C)

| | count |
|---|---|
| screens | 42 (28 hip, 9 scope, 4 HUD, 1 corner) |
| widgets in records | 2360 |
| exported | 2346 (the corner drops 14 logic elements, see below) |
| drawn at rest | 438 (hip and scope widgets, plus corner widget instances) |
| bindings | 496 resolved, 106 constant, 199 data routing, 148 unresolved |
| states | 149 applied, 84 event-only (hit), 390 never entered |
| faults at rest (record-visible, drawn kind, no primitive) | 29: 23 hip (8 of them by design: the S7's bloom arcs, the Hydra's alt-mode arcs, which draw at bloom and in alt mode), 6 corner |

## 1. Faults a player would see, most visible first

| # | weapon / screen | what is wrong | when | widgets | cause class | fix size |
|---|---|---|---|---|---|---|
| ~~1~~ | every weapon (28 hip screens) | WIRED f76b7084a, NOT FED b18d528b1 (footage: no dim at a reload; docs/TODO.md): the pair's states take the screen binding into their `prop_active` as their trigger; `canshootweapon` is fed from the film's reloads and vents (`model/canShoot.ts`; the exe's four cases are listed there; overheat and an empty weapon are not fed) | | | | |
| ~~2~~ | every weapon (28 hip screens) | FIXED f76b7084a: `hit_out_animation` plays at the persist time. Its tracks hold one key at 0 ms (opacity 0), so the tick hides at once at 250 ms as before: the game's out is a cut, not a fade (the 333 ms in fade is at 0.25 there) | | | | |
| ~~3~~ | every weapon (28 hip screens) | NOT PLAYED b18d528b1 (footage: the reticle is whole right after a swap or spawn; docs/TODO.md), was f76b7084a: the intro `#0e73db54` plays from the latest hand change or the spawn (`aimHud.drawnAt`); the out `#5c52892c` is not played (the viewer swaps screens at the hand change) | | | | |
| ~~4~~ | Bandit (hip) | FIXED f76b7084a: an arc whose end is below its start runs back to it (arc build 0x141582f90: no wrap, `flip` +0xad0 swaps the ends, the middle is their mean); `#03e6a68e` is the 82 degrees across 12 o'clock | | | | |
| ~~5~~ | Hydra (hip) | FIXED f76b7084a: same arc rule; the two arcs are the 32 degrees around 3 o'clock | | | | |
| 6 | VK78 Commando, MA5K Avenger (hip, shared e5ac08f8) | four lines `#d5743d66`, `#45115b92`, `#a88672d7`, `#bece089f` are length 0 | at rest (INFERRED: they grow with spread; at rest in the game unverified) | e5ac08f8:4371fd7d76c476b0, :4b2cbc9a03dd54aa, :428998bbc0a2b0ab, :4175ebf8e56c09b8 | animation `#94bb6abe` on `normalizedspread`, which `contextValue` holds at 0 (its writer is not decoded) | missing input / decode question (spread's rest value) |
| 7 | Sidekick (hip) | the center dot `#46537c81` stays at opacity 0 | at rest (INFERRED, same input) | 19c28337:4de55443512d7317 | `normalizedspread` held at 0 | same input |
| 8 | weapon corner, both ability slots | the recharge meter (two-tone `@f636a0`, quad `@54857b`, line `@e840a9`) is never drawn | always (full at rest, filling after a throw) | 6 widgets (listed in the census `faults`) | open binding: `NormalizedTimeUntilAvailable` / `InverseNormalizedTimeUntilAvailable` | missing film input (equipment cooldown) |
| 9 | Plasma Pistol, Pulse Carbine, Stalker Rifle, Ravager | the heat ring (shared screen 98901cd9, 4 arcs 45 to -45) never shows; overheat states (`#02c63a69` on `#be54fcb0`) never enter | firing, overheat | `#f5cc67bc`, `#ad3c74e9`, `#79ed5803`, `#bd0d117c` per weapon | two faults stacked: no heat input (`#a0d32ae9` OverheatPercent, `#be54fcb0`) and the backward-arc rule (#4) | missing input (heat) + the arc line |
| 10 | Plasma Pistol (hip) | the charge arcs `#230e4003`, `#bbc03662`, `#95eeb1e4` never fill; the `charge` state group (trigger unnamed) never plays | charging | d020474f:4650756c90be8591, :4b320eb7748371cb, :43248e15a369a948 | `charge` held at 0 in `contextValue`; state triggered by `#00000000` | missing input (charge) |
| 11 | Ravager (hip) | charged state `#3cde1626` on `#912acd84` (IsFullyCharged, hud-layout.md 5.2) never enters; its lines `#8238747a`, `#e97c9288` stay at completion 0 and polygons `#338e1e50` (two) draw nothing at rest | charging (the polygons: at rest, cause not settled by the census) | f5b3d91e:4866af2a56a0f217, :4e14aa3eaff87bf5, :4f2c17673500a787, :410082e6a096c0e6 | no input for IsFullyCharged; polygons unresolved | missing input; polygons a look |
| 12 | Shock Rifle scope, S7 scope | the low-ammo tint (`#0ba647d6` on `#bd295761` IsAmmoLow) never plays | low magazine, scoped | 3cbf72d9, 9ff17183 | IsAmmoLow has no value in `contextValue` (the corner has it as a named binding) | a line (derive from the magazine already passed to scopes) |
| 13 | BR75 scope, S7 scope | the zoom-in start state (`#58649bb2` on `altmodetransitioninstarted`: length and opacity tracks on the BR75's) never plays | zooming in | a5bbf481, 9ff17183 | no value for `altmodetransitioninstarted` | a line (true while the zoom fraction rises) |
| 14 | Hydra (hip) | lock-on animation `#d609632e` (8 tracks) never plays | locking | d2162ac9 | `weaponlockingdc` `#cb9316a0`, `#aae419b3` have no value | missing input (lock-on) |
| 15 | Cindershot (hip) | its zoom states `#11abbac9` (offsets, opacity) never enter | scoped | 83c971c0 | `zoomlevel` is not in the hip moment (`gameReticleAt` passes no `sight`) | a line |
| 16 | S7 Sniper (hip) | four bloom arcs draw only with bloom | at rest none; correct if the game does the same (INFERRED correct) | c23db208 `#f8c2e96e`, `#807ac556`, `#b6921fac`, `#87ea53db` | opacity bound to bloom | none expected |
| 17 | weapon corner | every overlay animation is dropped (12 entries, e.g. `#3a2fe736` 12 tracks, `#972ac2f6` pickup flash on the cradle, `#0e73db54`/`#5c52892c` in and out) | pickup, swap | ecab1ddc | the layout record carries no animations | export field + rule |
| 18 | weapon corner | states with opacity or offset tracks are not in the layout record: `#ba05e64d` on AmmoAdded `#309799c2`, `#57954e71` on WeaponPickedUp `#495a1334`, `#8c0b328f` on IsRecharging `#f53df2d4`, `#897246c4`/`#2d47bba8` on `isvisible`, `#3dd5a1d9` | ammo pickup, weapon pickup, recharge | ecab1ddc | the export keeps colour states only (format 16); whether the solver applies their reals in a case is not checked | export + inputs |
| 19 | Disruptor (hip) | animation input `#f207a309` is bound twice (`decreasingbarrelrecoveryfraction`, `normalizedspread`); the merge keeps the last | firing | 645c1d02 | binding shadowed in `mergeScreen` (one bind per target) | a line |
| 20 | Shock, Sword, Disruptor, Mangler, S7, Skewer, Bulldog (hip) | barrel recovery animations (`#dfaf463c`, `#f207a309`) never play | between shots | 27000c0d, 39a21983, 645c1d02, 6dec8ef0, c23db208, c6175453, 103bad4b | no value for `increasing/decreasingbarrelrecoveryfraction` | missing input (derivable from the barrel model in `reticleBloom.ts`, INFERRED) |

Settled since (f76b7084a, not fixed):
- #6, #7 `normalizedspread` is not a 0..1 fraction (CONFIRMED, exe): its getter 0x140b70d94 reads the reticle data's +0x16c (0x1411ac9e0), written at 0x1406114b7 by 0x140c1c8bc: 0 without barrels, else k x the bloom cone's half-angle in degrees ([0x298] x 57.29578) x [+0x164], k = 1 when barrel 0's flag 0x4000 is set or the object's +0x350 is above 0, else the sight's zoom value (0x14049af70 at the zoom level +0x461). [+0x164] is not traced, so it stays held at 0; the Commando's rest frame (lines at 0) says the product is 0 at rest there (INFERRED).
- #9 the heat ring's four arcs now draw by the backward arc rule when shown; the ring still stays hidden at heat 0 (no heat input).
- #11 the two Ravager polygons `#338e1e50` bind `endcompletion` to `charge` (held at 0): charge meters, empty at rest by the data, not a fault.
Not faults (checked): every repeated template is exported once per placement (Stalker `bf243f01` x4, Gravity Hammer `5e5d1087` x3, corner `f79ae875` x3, `bd9fbb75` x2, `e84a6b22` x2: C). No hip or scope screen loses an element at export (record = exported on all 37: C). Every bound expression is exported; the unexported ones are named by no element (C). No missing templates, no cycles (C).

## 2. Coverage tables (C unless marked)

**Widget kinds** (widgets / screens): drawn: vectorlinewidget 540/32, fui_textured_quad_widget 257/41, vectorarcwidget 186/37, fui_two_tone_gradient_quad_widget 141/14, vectorpolygonwidget 105/19, fui_numeric_display 44/3, fui_text_widget 37/6, fui_meter_two_tone_quad_widget 3/3. Layout: layout_container 622/42, stacked_layout_container 57/16, container 33/28, viewonlylist and item 31/30 each. Logic: expression 68/34, decision_maker 68/30, custom_animation 37/25, explicit_shader 29/29, weaponreticledc 28/28, number_animator 13/6, weaponsightdc 9/9, overheatdc 4/4, eventfromanimatedstringidcomponent 4/3, number_formatter 3/3, weaponlockingdc 1/1. **Unknown to the reticle code**: weaponcradledc 2, hudwiresdc 1, shieldbardc 1, abilitysuit / abilitydc / abilityequipment / abilitycontrolstatedc 1 each (data contexts of HUD screens drawn by their own painters), **uieffectbloom 1 (shield screen 9299c419: a bloom effect, not drawn)**.

**Properties**: 504 (kind, property) pairs in the records; 320 read by a painter, 181 carried but ignored, 3 dropped at export. Dropped (the string property kind is not carried by `cuiSpecOf`): fui_numeric_display `characterlist` 44/3 (the scope counter uses a hard table `SPRITE_GLYPHS`; the corner carries it in its layout record), fui_text_widget `prop_ascii_text` 12/2 (the cradle's six inline-text widgets `@6eef23`, `@16a5d2` per slot), fui_numeric_display `paddingcharacter` 6/2. Largest carried-but-ignored: line `flip` 336/28, line `strokealignment` 116/28, polygon `roundness` 91/17 (documented as not drawn), `prop_preserve_aspect_ratio` 90/15 (quads) and 57/9 (two-tone), container `prop_anchor_x/y` 76/28, arc stroke caps 48/10 and 46/8, polygon caps 36/7 each, two-tone `minedgefilteramount` 36/10, numeric display text props 42/2 each, `prop_drop_shadow_*` 36/2. Also not carried (Go side): animated string-id tracks (1: the ability slot's `eventname`), the screens' own pseudo-component values (`prop_chromatic_aberration_data_name` on 40, `parallaxname` and `warpdataname` on the scopes, `blurspreviousscreens` on 3 scopes, the Vestige scope's screen tint and blend), 1 unused overlay variant per screen at most, and template renames naming no element (155 on the cradle, 223 on the corner: open).

**Blend modes** (widgets / screens): `prop_alpha_blend_mode` 41 (additive) 361/41 handled; 25 60/6 and 0 9/3 drawn as alpha blend (0 "Opaque" not drawn as its own mode); 2 (multiply) 2/1 handled. `prop_additive_blend` 1: 65/11 handled as additive on reticles, not on the corner (by rule). `prop_tint_blend_mode` 1 158/12 (linear, INFERRED shader), 0 52/6, 3 50/8 handled.

**Bindings** (largest groups): `reticletintcolor`, outline thickness and opacity, `hudopacity`, `isvisible`, the cones: resolved on all 28 hip screens. `charge` (28 screens): constant 0. Routing (data context, item source, `prop_active`) 199. Unresolved (148): `canshootweapon` 56 (2 per hip screen), `autoaimvalue` and `targettype` (aimtarget, 28 each: the red reticle comes from the viewer's own aim test instead), `aimassistautoaimangle` 8 (Bulldog, Sidekick, BR75, MA40, M41, Hydra, Pulse Carbine, Commando/Avenger), overheat `#a0d32ae9` 24 and `#be54fcb0` 4 (4 screens), barrel recovery fractions 14, `grapplelocationvalid` 4 (Stalker, M41, Hydra), weaponsightdc hashes `#0436980f` (the small-arms and Skewer scope counters' number, scope-zoom.md:395 "unread"), `#cd74cdbd` (offsetv on the small-arms scope, Cindershot, S7), `#bd02e0f6`, `hudweapon` hashes `#dd358ccd`, `#b218e49d`, `#68fb6e7d`, `#311a72e1` (scope visibility and meter mask), `#b11f1b92` (Shock scope, Stalker, M41), corner `NormalizedTimeUntilAvailable`, `AmmoTypeIndex`, `Name`.

**States**: hip template: sprint pair applied, three hit kinds event-only, `#c1331299` (can shoot) never, `#d6a68a03` / `charge` / `#d8516c90` never (no tracks). Never with tracks, by visibility: #1, #9 to #15 above; Commando `#4453517f` and others with conv 2 and no trigger (no tracks: invisible). Every applied state is snapped to its end value except the sprint and alt-mode pairs, which play their transitions (C: `reticlePrims` plays states at `Infinity`).

**Animations**: played: `hit_in_animation`, kill `#7735873d` (events), scope fade `#823c0a58` and Bandit Evo / Cindershot inputs on `altmodetransitionfraction`, Stalker `#877f91ef` on `zoomlevel`, inputs on bloom. Held at a constant: every input on `charge` and `normalizedspread`. Ignored: `hit_out_animation`, `#0e73db54`, `#5c52892c` (28 each), `#136824e5` on every scope (1 to 18 tracks, no input: INFERRED scope in/out), `#30f2bb10` (heat), `#b50d475f`, `#27f1ed3a`, `#721f65f4`, `#d609632e`, one looping `#972ac2f6` (6 looping tracks, not honored). Eased keys play linear (`#5c52892c`, 3 tracks).

## 3. Inputs the records want that the viewer does not supply

| input | screens | where it could come from |
|---|---|---|
| can shoot (`canshootweapon`) | all 28 hip | reload, swap and pickup spans: the Library measures them from films (film-weapon-handling.md); the ledger's weapon events (`serve_ledger_hand.go`) |
| heat `#a0d32ae9` OverheatPercent, `#be54fcb0` | Plasma Pistol, Pulse Carbine, Stalker, Ravager | not in the document: `weapon-state-overheated` (i32) is read only in full-state keyframes and event 37 is in no stored film (film-weapon-handling.md:29); the exe heat rule is SOLVED (SOLVED.md "Stalker Rifle heat"), so heat could be simulated from the shots ledger (INFERRED) |
| charge, IsFullyCharged `#912acd84`, NormalizedChargePercent `efb99389` | Plasma Pistol, Ravager (and `charge` bound on all 28 hip) | trigger charging time is known (weapon-sheet.md 6: 1.2 s, 1.5 s); a trigger-held span in the film is not identified (open) |
| lock-on `#cb9316a0`, `#aae419b3` | Hydra | weaponlockingdc names unresolved (reticle-states.md); not in the film decoder |
| `normalizedspread` | 9 hip (Bulldog, Sidekick, Disruptor, BR75, MA40, M41, Hydra, Pulse Carbine, Commando/Avenger) | writer not decoded (`contextValue` comment) |
| barrel recovery fractions | 7 hip | INFERRED from the barrel error model `reticleBloom.ts` already in the viewer |
| `aimassistautoaimangle`, `autoaimvalue`, `targettype` | 8 / 28 / 28 hip | aim target: the viewer computes its red reticle itself (`redReticle3d`); the autoaim angle is a weapon field (`HipReticle.autoaimAngle`) |
| IsAmmoLow `#bd295761` | Shock and S7 scopes | the magazine already reaches scopes (`ammo`); the threshold is in the weapon (open) |
| `altmodetransitioninstarted` | BR75, S7 scopes | the zoom fraction (`zoomAt`) |
| `zoomlevel` at the hip | Cindershot | `gameReticleAt` passes no `sight` |
| sight hashes `#0436980f`, `#cd74cdbd`, `#bd02e0f6` | small-arms, Skewer, S7, Cindershot scopes | unread in the Library (scope-zoom.md:395) |
| equipment cooldown (`NormalizedTimeUntilAvailable`) | corner | `document_ability_charges.go` dates remaining charges; the cooldown itself is not decoded (INFERRED) |
| `AmmoTypeIndex`, `Name` | corner | not wired (`cornerBound`) |
| `grapplelocationvalid` | Stalker, M41, Hydra | not in the film decoder |

## 4. First-person HUD not drawn from the game's records (list only)

| piece | drawn now | game screen |
|---|---|---|
| shield bar | `ShieldBar3d.tsx` / `shieldScreenPaint.ts`, evaluated from `cusc 9299c419` (partly from the record; `uieffectbloom` not drawn) | 9299c419 |
| motion tracker | not drawn; only its place name (`mapCallouts.ts`, cusc b1c58b9e's text) | unknown |
| grenade and equipment slots | slot backdrop from the record (`slotBackdropPaint.ts`, af8a25b4); glyphs placed by `slotGlyphFit.ts` | ecab1ddc (corner, on the branch) |
| pickup prompt | `model/pickupPrompt.ts` from `interactpromptdc` values (hand-placed per the Library's figures) | d6f43a04 |
| kill feed | `ReplayHudFeed3d.tsx` (DOM) with CUI ink | unknown |
| medals and score combo | `ReplayKillPopup3d.tsx`, anchored where cusc c3e4d873 puts it | c3e4d873 |
| score bar | `ScoreBar3d.tsx` / `scoreBarPaint.ts` (canvas, warped) | unknown |
| objective and pad markers | `objectiveNavpoints3d.ts`, `padNavpoint3d.ts` (from nvpt tags, not CUI) | nvpt chains |
| damage indicators | `damageArcPaint.ts` (canvas) | unknown |
| weapon corner (default) | `WeaponCorner3d.tsx` DOM version unless `weaponCornerV2On` | ecab1ddc |
