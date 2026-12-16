<!-- SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md. -->

# Particles: the whole lifecycle on the GPU

Status: built. Written 2026-12-04 on perf/fx2 after both GPU ports measured net negative; the
"Order of work" plan below (GPU looping generators, GPU collision against scene depth, the
depth-collision surface check, emission rate curves) has since shipped in
`web/src/features/match-replay/scene3d/genGpuStep3d.ts`, whose header cites this doc's sections
as implemented. Every claim is marked CONFIRMED (evidence named) or INFERRED (what would confirm it).

## 0. Why the two ports lost

The lead's A/B (Aquarius, 60 s of 1x first-person play, the app's frame records), CONFIRMED:

| | Both GPU paths on | Both off | Only fx2 on |
|---|---|---|---|
| Freezes | 21.7 s, 21.2 s, 3.4 s, about 10 s of script each | 0.5 s and 1.2 s | No big stalls |
| fps | 26.2 | 26.2 | 17.1 |
| Script per frame | 32.5 ms | 33.3 ms | 48.7 ms |
| Particle stage ("act") | 19 ms | 18 ms | 34.9 ms |

What the code shows about each (read on the branches, CONFIRMED by the source):

- **fx1** (perf/fx1, 4ab36769..7fededbc) moved the per-property math into a vertex program but
  kept spawn on the CPU: `liveSpawns` walks births to `SpawnRecord`s and the pool copies every
  live record into the instance buffer each frame (TODO line "GPU pools still copy every live
  spawn record ... each frame"). The program was a `PARTICLE_GPU` define on top of every existing
  `particleDraw3d` vertex variant, so each fragment key gained a second, larger program. The
  stalls are INFERRED to be those programs built by ANGLE inside a draw (7fededbc's own
  inference; the freeze records' "new programs" cause would confirm it).
- **fx2** (perf/fx2, 37ef77fb..0bf9c6d2) moved the update into a ping-pong pass but kept the
  emission and the ages on the CPU (`stepPlayAges` iterates every particle of every play each
  step), wrote birth texels per new particle, and ran one nested `renderer.render` per play per
  frame. CPU work per particle stayed, and per-play passes were added on top: script went up
  15 ms.

The lesson both teach: moving the *evaluation* to the GPU does nothing while the CPU still
*touches each particle* (spawn, age, copy) or *issues work per play*. This design removes both.

## 1. The design

### 1.1 Invariants

1. **No per-particle CPU work, ever.** The CPU writes per draw (uniforms) and per play (one row
   of a play table, at start and when a play's inputs change). Never per particle, never per
   step.
2. **A particle is a pure function of (play seed, particle index, age)** wherever the data
   allows. Its random draws are `unitHash(seedOf(playSeed, index, j))`, computed on the GPU in
   uint arithmetic (fx1's GLSL, already bit-exact to the CPU, `particleFunctionGpu3d.test.ts`).
   Spawn values never cross from JS.
3. **Emission is a formula of age.** The number of particles a play has emitted by age `a` is
   `E(a)`, and particle `i`'s birth `b_i` is the age where `E` passes `i`. The GPU computes
   `b_i` from `i`; nobody walks births.
4. **At most one pass per generator per frame**, covering every live play of that generator;
   **zero passes** where the state is closed-form in age (evaluated in the draw's vertex
   program, as fx1's level-effect math proved).
5. **A seek costs the CPU the same as a frame.** Closed-form families cost the GPU the same
   too; stepped families re-simulate inside their one pass (section 1.5).
6. **No instance attributes.** Every particle draw is a quad (or a mesh) drawn
   `instanceCount` times, the vertex program reading `gl_InstanceID` and textures. One input
   layout for every particle program (this matters for ANGLE, section 3.2).

### 1.2 The data each draw reads

- **Function table** (RGBA32F texture, per system or generator, built at load): fx1's packed
  property records (`PARTICLE_FUNCTION_GLSL` layout) and fx2's `packGenerator` records, plus
  each curve's integral coefficients (section 2.5) and the emission-rate prefix table.
- **Play table** (RGBA32F texture, per generator; a uniform block per level-effect draw): one
  row per play slot: anchor matrix at start, start film time, seed, team color, scale A/B,
  ageScale (system-age normalization), the reset age for stepped seeks, a probe index for lit
  pools. Written once per play; rewritten for that play only when an input changes (team, a
  moving anchor, section 2.7).
- **Frame uniforms**: film time split as an integer loop/second base plus a fractional part
  (section 6, precision), camera position (the camera distance input is computed in the vertex
  program from the placement or play origin, not by the CPU), the depth texture when collision
  is on.

### 1.3 Level effects (zero passes)

Already a pure function of time on the CPU: `simulateSystem` (weaponIdleEffects3dModel.ts
670-760) draws every particle from `seedOf(seed, rank, L, k)` with births at
`(first + k - start + 0.5) / rate` on the shifted clock (CONFIRMED by the source). So the
instance index *is* the particle:

- `instance = (loopOffset, k)` with `loopOffset` in `[0, back]` and `k` in
  `[0, perLoopBound)`; `instanceCount = (back + 1) * perLoopBound`, both from the data at load
  (`back` from the longest lifespan over the event duration, `perLoopBound` from
  `startingCount + rate * D`, capped by `MAX_PER_SYSTEM`).
- The vertex program recomputes `tau`, `born`, `life` and `age` for its `(L, k)`, discards dead
  ones (a degenerate quad), and evaluates spawn (emitter shape, `cubeSpawn` and the others),
  then size, alpha, rotation, frame, palette, tint, intensity and travel with `pfEvalAll`.
- The game-time rate (Recharge's battery sparks) is the same idea on the `RATE_STEP` grid:
  `instance = (cell n, j)` with `j < ceil(rateMax * RATE_STEP) + 1`; the vertex program computes
  the cell's count `c = floor(r(ts) * RATE_STEP + hash)` and discards `j >= c`.

### 1.4 Generators, closed-form tier (zero passes)

The update (`b0475d60`, Library SOLVED.md "Effect generators drawn", CONFIRMED via libtool
`about d4423cf1`): age += dt/life; gravity `vz += gravityMultiplier x -0.5 x gravity x dt`; air
resistance removes `min(max(|v|^2 dt/2 airResistance, 0), |v|)` (quadratic drag); the noise
field; wind; collision. Without noise, air resistance, wind and collision, the velocity is
`v0 + integral of gravity(s)` and the position its double integral: closed form, using the same
curve integrals `blendIntegrals`/`curveIntegrals` already compute for self-acceleration.
Those generators draw from the play table and the hash in the vertex program: no state, no
pass. Their emission:

- `E(a) = min(initialParticleCount, max_count) + floor(R(a))` inside the emission window, with
  `R` the integral of `emissionRate` over system age (a constant rate gives `rate * a`; a curve
  on system age uses the prefix table; the inverse `b_i` is a bisection with a uniform iteration
  count). INFERRED: the game emits `int(rate x (accumulated - lastEmitted))` per frame
  (`410cd8eb`, header of particleGenerators3d.ts), so its births are frame-quantized; `E` is the
  continuous limit. The CPU's are already step-quantized at `GEN_STEP_MAX`, so neither is the
  game's exact frame grid.

### 1.5 Generators, stepped tier (one pass per generator per frame)

Generators whose update reads the particle's current state (noise, quadratic air resistance,
collision) keep fx2's state textures, with three changes:

1. **Spawn on the GPU.** Slot `s` of play row `r` holds particle index `i` (section 2.3 for the
   cap). When the pass finds `b_i` inside the step, it writes the spawn state from the hash. No
   birth texels from the CPU, no `stepPlayAges`, no CPU particle list.
2. **One pass per generator**, all plays at once: the pass covers every row; each row reads its
   play's age and last simulated age from the play table. No nested `renderer.render` per play:
   one full-screen triangle into the generator's MRT targets per frame, issued from the
   generator layer's frame update.
3. **Seeks inside the pass.** A row whose target age is behind its last age, or past
   `RESIM_GAP`, re-simulates each slot from its own birth, the step loop bounded by a uniform
   (`min(ceil(life / GEN_STEP_MAX), cap)`, fx2's 0bf9c6d2 loop). The CPU writes the row's reset
   flag; that is all.

Capacity: rows per generator come from the film, not from a grow path. Every generator play is
started by a ledger event (shot, impact, detonation; INFERRED, confirm against
`GameShotEffects` and the action layer's play sources), so the load knows the most plays of
each generator alive at once (`generatorSeconds` bounds each). The slot texture is
`rows x max_count` and never grows mid-frame. A play beyond the rows (a source the ledger does
not know) evicts the oldest row and counts it (`__it3dGenGpu.evicted`).

### 1.6 Draw counts

One draw per level-effect system placement (as today) and one draw per generator per frame for
all its plays (today one per pool). Zero to one pass per generator.

## 2. Per family: what the hash and age cannot give, and the plan

Families: **level effects** (`levelEffects3d.ts` over `simulateSystem`), **generators** by kind
(`particleGenerators3d.ts` sprites, `litGenerators3d.ts` lit, `trailGenerators3d.ts`,
`contrailGenerators3d.ts`, `beamGenerators3d.ts`). **Shield sparks**: the shield impact
(`shieldGenerator3d.ts`) is already a pixel shader on the body mesh, a function of time since
the hit, with no particles and no CPU particle work (CONFIRMED by its header); the shield
*break* sparks (efge 309c8665) are an ordinary sprite generator with the noise field and go
with the stepped tier. **Contrails, trails and beams** do not use the particle machinery: they
are strips computed per play per frame on the CPU (CONFIRMED by their headers); they come last
(section 5) because they are not in the measured split.

### 2.1 Collision (generators; it reads the map)

The game tests the next position against the screen's depth buffer, a hit within
`collisionRadius` of the surface, the normal from three depth samples (genCollide's doc,
particleGenerators3d.ts 674-677, from the `d4423cf1` trace). The view casts against the map
instead (`GenCollider`, an INFERRED stand-in that also meets unseen surfaces); those casts are
the 7% "collision casts".

Plan: a define on the stepped pass, `GEN_DEPTH_COLLIDE`, sampling the composer's depth texture
(`postFx3d.ts` 352-353 makes one, a `DepthTexture` on the HalfFloat target) from the previous
frame, with the game's response block (bounce, stick, kill, the attempt count in the state
word) ported line for line from `genCollide`'s response. Held behind the depth-buffer release
Jordan gave with "keep an eye out": it ships with the off switch, and the risks in section 6
are what to watch. Until then colliding generators stay on the CPU pool, unchanged.

### 2.2 Noise that reads the current position

The noise field adds `dt/2 x 42 x noiseStrengthMultiplier x simplexGradient((pos - spawn +
seed) x scale)` while within `noiseFieldRadius` of the emitter (genUpdate, 885-889, CONFIRMED by
the source and libtool `about d4423cf1`, shield-break.md 2.3). Velocity depends on the path
taken: no closed form. Plan: the stepped tier (1.5). fx2's GLSL of it (`GPU_UPDATE_FRAGMENT`)
is kept, held to `genUpdate` by `gpuUpdateTwin` within 2e-4.

### 2.3 The CPU pool's 512 cap against the data's max_count

The CPU caps a play at `min(max_count, GEN_CAPACITY = 512)` and a pool draws at most 512 per
frame across plays; level effects cap at `MAX_LIVE_PER_SYSTEM = 512` (CONFIRMED by the source).
Neither 512 is game data. Plan: generators use each play's own `max_count`; level effects keep
the data's `maxCount`. Where the cap can bind (the load checks
`initial + rateMax x lifeMax > max_count`), the game refuses emission while full. On the GPU:
particle `i` takes slot `i mod max_count` and is born at `max(b_i, death of particle
i - max_count)`, the slot carrying its occupant's index in the stepped state (one compare per
slot per step). Equal to the game's rule when lifetimes are equal; INFERRED close when they are
random (the equivalence test measures the difference). A closed-form generator whose cap can
bind takes the stepped tier.

For level effects with `maxCount` (the CPU keeps the first `maxCount` live in loop order), the
rank of a live particle among earlier live ones is not local: when lifespans are constant the
live set is contiguous and the rank is `i - firstLive` (closed form); otherwise a one-row rank
pass (at most 512 texels, each counting earlier live indices in a uniform-bound loop). The load
counts how many systems need it (`__it3dFxGpu.rankPass`).

The picture changes where the data allows more than 512: more particles. That is the data's
answer, not a regression (fix-every-mismatch rule); its cost is in section 6.

### 2.4 Team tint re-read

Level effects: the placement's team is a draw uniform, read each frame (per draw).
Generators: the team color lives in the play row; the layer rewrites that play's row when its
team changes (per play). fx2's birth-time tint (TODO "a slot's tint is written at birth") goes.

### 2.5 Self-acceleration

`motionOffset` adds `(End - Start) x` the double integral of `selfAcceleration` (CONFIRMED by
the source, 874-912). `curveIntegrals` is already closed form for an age-input curve; port it
to GLSL over the function table (each piece's integral coefficients precomputed at load into
the table). The Simpson fallback (a non-age input) is not needed on the GPU: the other inputs
are either constant over a particle's life (randoms, scales, camera distance this frame) or
linear in its age (system age `(born + s) / D`, game time `t0 + s`), so the integral is the
curve's integral over a shifted, scaled interval, still closed form.

### 2.6 Frame inputs

- Camera distance (11): computed in the vertex program from `cameraPosition` and the
  placement's or play's origin (no CPU value per particle; per placement today).
- Game time (12): a uniform, split for precision (section 6).
- System age (1): from the loop's `tau / D` (level effects) or the play's age times `ageScale`
  (generators), both in the shader.

These were fx1's `cpuReason` "frame input" exits (Aquarius: 3 camera distance, 2 game time, 1
system age, CONFIRMED by its census in the TODO); none needs the CPU.

### 2.7 Moving anchors

Particles simulate in world space: a particle born while its emitter moves keeps its birth
anchor. A closed form needs the anchor *at the birth time*. Static anchors (placements,
impacts, detonations) are one row. Attached plays (firing effects on a weapon) keep a short
anchor ring in their row, written once per frame per play, and the vertex program reads the
entry at `b_i`. The CPU re-simulation today uses the current anchor for every particle (its
header says so), so this is a picture change toward the game. A play attached for longer than
the ring takes the stepped tier, where the anchor is read at birth.

### 2.8 Lit pools

Level effects: the probe follows the pool's first particle (`pool.at`, TODO line "lit pools").
Plan: the probe at the placement, bound once per draw. Lit generators (`litGenerators3d.ts`,
the Dynamo's chunks, shader f45bd0ca, collision by cast): the play row carries a probe index;
the probe is read per play. The lit pools' `LIT_NO_ENV` define switches to the probe's cube-UV
defines when `ParticlePools.end` binds a probe (particleDraw3d 1126-1127, 1157-1165): that is a
second program per lit key, so the warm-up binds the probe before it draws (section 3.2).
Lit generators share the stepped pass with a `LIT` define, and go after collision (they collide).

### 2.9 Mesh particles

fx1's `pfMesh` (8a402e7a) builds the mesh's turn and per-axis scale in the vertex program and is
held against `ParticlePools.write` by `meshMatrixAt`. Kept. A mesh draw is the mesh's geometry
instanced, the same no-attribute rule (the mesh's own vertex attributes only).

### 2.10 Orientation modes fx1 left on the CPU

'perpendicular', 'vertical', 'local', 'localVertical' depend on the particle's size and angle
(`ParticlePools.write`): that is arithmetic on values the vertex program already has. Ported as
cases of one uniform switch in the sprite program.

### 2.11 Wave kind 8

`frac(exp2(f) x 1e4)` (fx2 kept generators with it on the CPU because float32 does not reproduce
float64). The game evaluates it on the GPU in float32 (INFERRED from the generator programs
being DXIL compute), so the GPU is the closer one; the JS twin uses `Math.fround` per operation
and the test compares twin to GLSL, not to the float64 CPU.

### Summary: cannot derive from hash and age

Collision (map, depth variant); noise and quadratic air (stepped); the max_count cap when it
binds (slot chain or rank pass); moving anchors (anchor ring); lit probes (per play); team
(per play row). Everything else is closed form.

## 3. Programs

### 3.1 Count

Sources (each linked once per fragment key it meets):

| # | Program | Kind | Variant switch |
|---|---|---|---|
| 1 | `FX_SPRITE` | vertex, level-effect sprites, closed form | 6 orientations by a uniform int |
| 2 | `FX_MESH` | vertex, level-effect meshes, closed form | mesh / meshLocal by a uniform int |
| 3 | `FX_RANK` | pass, level-effect cap rank | none (only if the load counts any) |
| 4 | `GEN_CLOSED` | vertex, generator sprites, closed form | billboard type by a uniform int |
| 5 | `GEN_STEP` | pass, generator update with GPU spawn | none |
| 6 | `GEN_STEP` + `GEN_DEPTH_COLLIDE` | pass, after the release | define |
| 7 | `GEN_STATE` | vertex, generator sprites from the state | billboard type by a uniform int |
| 8 | `GEN_STEP` + `LIT` | pass, lit generators | define |

That is **8 sources, 6 without the deferred ones** (rank pass only when needed, depth collision
after the release, lit last). Linked programs = each vertex source times the fragment keys it
meets in the match (particleDraw3d's look defines for level effects; the generators' two pixel
programs), plus the passes. The rule: **the GPU vertex replaces the CPU vertex for a fragment
key, never sits beside it.** A family moves whole, so the linked count is at most today's
count plus the passes (at most 3 of them). A counter `__it3dFxPrograms` lists them per map.

### 3.2 Built and drawn in the warm-up

- **Made at load.** Each layer's `prepareEffects` makes the draw for every system and
  generator the match plays (the generator list from the ledger, section 1.5), with its real
  fragment key, and registers it in `warmDrawn`; the warm-up draws each at one instance.
- **Same input and output layout as the real draw.** ANGLE's D3D11 back end builds a vertex
  executable per input layout and a pixel executable per output layout (INFERRED from ANGLE's
  design; matches CLAUDE.md's "the first real draw can still freeze for seconds while ANGLE
  builds the draw's D3D executable"). So: no instance attributes (invariant 6), and the warm-up
  draws into the composer's real target (HalfFloat color + depth-stencil, postFx3d 352-353),
  not a stand-in target.
- **Passes drawn into their real MRT targets** at load, once, by `prepareEffects` itself (fx2
  did it in the draw's first `onBeforeRender`; explicit is better), with the depth texture bound
  for the collision variant.
- **Lit keys warmed in their final state**: the probe bound before the warm-up draw (2.8).
- Gate: `theater.mjs links` 0 and no `LATE POOLS` after a play-through; `readycheck` once per
  step (it is a load-time change).

### 3.3 The size rule

What makes a program small enough that ANGLE/FXC builds it fast (INFERRED: FXC unrolls
constant-bound loops and inlines every call):

1. **One evaluator call site.** `pfEvalAll` evaluates every property in one loop whose bound is
   a uniform (`uPfCount`, fx1 7fededbc). No per-property call of `pfValue`.
2. **No constant-bound loops.** Every loop (curve pieces, steps, bisection, rank) is bounded by
   a uniform or a texel, so it cannot be unrolled.
3. **Curves and tables in textures**, never in uniform arrays indexed per property.
4. **Variants by uniform int, not by define**, for orientation, billboard type and shape; the
   only defines are the three in 3.1.
5. **One spawn-shape function** with a uniform switch over the emitter shapes.

A unit test reads each GLSL source and fails on a second evaluator call site or a
`for (... < <literal>` loop. The load profile records each warm-up link's time; a program over
the budget the lead sets from the first measured load is a failed step.

## 4. What fx1 and fx2 keep and throw away

**fx1 keeps:** `PARTICLE_FUNCTION_GLSL` and its packed RGBA32F layout; the uint randoms and
periodic seeds (bit-exact); the float32 twin and `particleFunctionGpu3d.test.ts`; the
side-by-side harness of `particleGpuPath3d.test.ts` (120 seeded systems, played and scrubbed),
re-pointed at the new vertex twin; `drawnAt` as the vertex twin's base; `pfMesh` and
`meshMatrixAt`; `pfEvalAll` (the one-loop rule); `LevelEffects3dLayer.prepareEffects`;
`gpuCensus`/`cpuReason` as the census (its reasons shrink to collision and the deferred lit
pools); the counters `__it3dFxGpu` and the off switch `__it3dFxGpuOff`.
**fx1 throws away:** `liveSpawns`, `SpawnRecord` and its cache, the per-frame instance refill,
`spawnCounts`, and the `PARTICLE_GPU` define layered on each `particleDraw3d` vertex variant.

**fx2 keeps:** `GPU_UPDATE_FRAGMENT`'s update math (age, scales, noise, gravity, air, wind),
`gpuUpdateTwin` and `particleGpuUpdate3d.test.ts` (within 2e-4 of `genUpdate`), `packGenerator`,
the slot-per-particle layout, the step loop on a uniform bound and its step texture, row-only
uploads (`copyTextureToTexture` of a region), `gpuChoice`'s eligibility as the stepped tier's
entry, the counters `__it3dGenGpu` and `__it3dGenGpuOff`.
**fx2 throws away:** `stepPlayAges` and the CPU's per-play particle list on the GPU path, birth
texel writes, one nested `renderer.render` per play, the grow path (`GPU_ROWS_MAX` doubling and
its pass-through pass), and `usesWave8` as an exit (2.11).

## 5. Order of work, by measured share

The original CPU split on Aquarius (main thread, before any port): generator spawn 6%, update
4%, noise 5%, property curves 3%, look and upload 2% (generators together 20%); collision casts
7%; level-effect emitters 7%.

Every step's A/B is the lead's: Aquarius, 60 s of 1x first-person play, app frame records, the
same build with the step's off switch against on. **Pass:** freezes of 250 ms or more not above
the off run (off had 0.5 s and 1.2 s), no late links and no late pools, the act stage lower
than off, script per frame lower, fps not lower. Plus the step's twin tests and a
`theater.mjs compare` side-by-side for the picture.

0. **Hash spawn and the birth formula on the CPU first** (no share; it sets the picture). The
   CPU generators switch from one random chain per play to `seedOf(playSeed, index, j)` and to
   births from `E(a)`. It is a picture change (a stated substitution swapped for another, not
   game data), seen live like any other, and `particleSimExact.test.ts`'s snapshot is
   re-recorded once. From then on every GPU twin is held bit-exact or to 2e-4 against the CPU.
   Proof: the side-by-side; act stage unchanged within noise.
1. **Generators, stepped tier, non-colliding** (the 20% block, its non-colliding part): GPU
   spawn, one pass per generator, film-sized rows, cap by slot chain. Proof: the A/B with
   `__it3dGenGpuOff`; also Solitude de4e1bc4's plasma and frag clips (the pkg47 seeks at 0:36
   and 0:47) for seek freezes; `__it3dGenGpu.evicted` 0.
2. **Level-effect emitters** (7%): `FX_SPRITE` and `FX_MESH`, every orientation, frame inputs,
   self-acceleration, game-time rate, team uniform, rank pass if counted. Proof: the A/B with
   `__it3dFxGpuOff`; `gpuCensus` CPU count 0 apart from lit; Recharge for the game-time rate.
3. **Collision casts** (7%), after the depth-buffer release: `GEN_DEPTH_COLLIDE`. Proof: the A/B
   plus `genCastStats.real` at 0 on the GPU path, and a frag grenade clip compared against a
   real-game reference for bounces.
4. **Generators, closed-form tier**: no CPU share left by now (step 1 took it); it removes
   passes, so its proof is GPU time and fps from the frame records, not the act stage.
5. **Lit generators, then contrails, trails and beams** only if the frame records still show
   them: beams are closed form per segment from their endpoints; contrails need the
   projectile's path as a texture. Not in the measured split.

## 6. Risks

| Risk | To | How it shows |
|---|---|---|
| Hash draws differ from today's chain | picture | bursts spread differently in a side-by-side (step 0 takes this alone) |
| Closed form against the CPU's 1/30 s Euler | picture | gravity arcs land slightly apart in the twin test; a frag spark's landing point moves |
| 512 cap lifted to the data's `max_count` | picture, GPU time | denser sparks; GPU-bound frames, freezes recorded as "main thread free" with script down |
| A program the warm-up missed (a fragment key first met at a play, a lit key before its probe) | freezes | `LATE LINKS` / "new programs" in the freeze records |
| Warm-up drew into another target format | freezes | a freeze on a first play with no late link recorded, the long frame inside the draw |
| Program too large despite the rule | freezes, load | warm-up link time in the load profile over budget; `readycheck` long compile waits |
| Depth collision sees only visible surfaces, one frame late | picture | sparks bounce off the first-person rig or a player, fall through floors off screen, smear on fast camera turns |
| Stepped seek into a busy fight | freezes | one long frame on a seek, "main thread free" (GPU), on the Solitude clips |
| Film time in float32 | picture | periodic waves and game-time rates stutter late in a long match; prevented by passing loop index and local time, not raw `t` |
| Rows sized from the ledger miss a play source | picture | `__it3dGenGpu.evicted` above 0, a burst cut short |
| Moving anchors' ring too short | picture | a long firing effect's trail snaps to the weapon |
| `EXT_color_buffer_float` missing | picture | stepped generators blank; the load checks it and falls back to the CPU pool |
| Slot-chain cap against the game's refuse-when-full | picture | a capped generator's count curve differs from the CPU twin with random lifetimes |
