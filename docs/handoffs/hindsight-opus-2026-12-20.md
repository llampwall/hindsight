# Handoff: hindsight-opus, frame-rate lead, 2026-12-20

> **Superseded 2026-12-25.** The work was resumed on 2026-12-22. Open items are in [TODO.md](../TODO.md); the current numbers are in
> [FRAME-RATE.md](../FRAME-RATE.md) sections 15 and 16.

> **PAUSED, end of Round 6 (2026-12-20, about 11:10 Pacific).** Jordan paused the frame-rate effort and moved
> to feature work (relayed by Codex). **This block supersedes everything below:** the restart point, section 4's
> steps, and every "next". Nothing runs until Jordan resumes it.
>
> - **End state:** `docs/FRAME-RATE.md` section 0's PAUSED box and section 14's "Round 6 end state" block, with
>   the final paired results, control spreads, exactness evidence and defaults.
> - **The shadow packing write-up:** `docs/SHADOW-TEXEL-PACKING.md`.
> - **Local run data and scripts:** the private `FRAME-RATE-ROUND5-HANDOFF-LOCAL.md`, "Round 6 end" section.
> - **On by default, all exact:**
>   - `lampRangeFirst` (19011fb94)
>   - `lampFacingFirst` and `pyramidBlitGate` (618a745a9)
>   - `lampShadowPacked` (58e6021a8)
> - **Off:**
>   - `bakedHwProbe`: no gain, to delete.
>   - `pyramidEvery` 1, `pyramidLand` 'mid', `pyramidPace` 'off'.
>   - `scopeLinear`: Jordan's look.
> - **Measurement tools:**
>   - frames.ps1 refuses a window under a screensaver.
>   - DISTURBED(gpu) marks one process at 10% or more, a sum over 15%, or a screensaver.
>   - frames-analyze drops a disturbed or GPU-unknown pair and says INCONCLUSIVE.
> - **On resume, as options:**
>   1. A matched whole-app comparison against a build from before 19011fb94.
>   2. Then measured CPU work on Live Fire and Recharge.
> - **Deferred:**
>   - the within-pair outside-GPU sensitivity flag (more than 3 points);
>   - deleting `bakedHwProbe`;
>   - `scopeLinear`.

Snapshot from 2026-12-20, written when Round 5 closed and revised the same day after comparing notes with the
Codex coordinator. A dated record: the living state is `docs/FRAME-RATE.md` (section 0 status, section 13
results) and `docs/TODO.md` items 4b and 4c, but **two points there need correcting** (the missing `-Follow`
is not recorded, and the Aquarius fill figure is overstated; section 5) and that is restart step 0. Local paths (run data, scratch scripts, the write-up) are in Jordan's private
hindsight-launch folder, `FRAME-RATE-ROUND5-HANDOFF-LOCAL.md`, because this repo is public.

**Restart point.** Jordan gives the start signal after the clear. Until then nothing runs. On his word, begin at
section 4 step 0. Round 6 has not started, `scopeLinear` is still off, and no code was changed after
672991c19.

## 1. Role and responsibilities

- **Owns:** frame-rate work on the viewer, the perf measurement tools (`tools/perf-probes/frames.ps1`,
  `frames-ab.ps1`, `framesLib.mjs`, `frames-analyze.mjs`, `f16upload.js`) and the perf knobs in
  `web/src/features/match-replay/scene3d/perfToggles3d.ts`.
- **Does not own:** looks and map parity, weapons, Library decoding, releases. Peer sessions commit to `main`
  all the time (a push was rejected once this round for that reason).
- **Coordinator:** Jordan's Codex session ("Astra"). It relayed the Round 5 go, agreed the plan, rescored the
  Round 5 data and agreed the proposal in section 4. Jordan gives the go for each round.
- **Shared resources:** Jordan's app on CDP 9333 (`dist\hindsight.exe`), one at a time. Check running
  `hindsight*` processes right before any install or launch, and close what you open with
  `node tools/theater.mjs close`.

## 2. Standing rules

- Jordan's go for Round 5, relayed verbatim: "alright, can you have hindsight-opus update FRAME-RATE.md with the
  revised plan and get started on round 5? i'd like it to just keep moving through the plan."
- The plan's rules: decide on matched live playback with GL capture off; keep the CPU-limited window safeguard;
  stop a losing experiment at its gate; no broad port, worker migration or Rust rewrite; leave visual decisions
  pending and keep moving.
- Decision rule: about 1 ms, or a late-frame cut beyond the A/A spread, in 5 of 6 counterbalanced pairs,
  confirmed in a second window. Schedule: A/A, six A/B pairs, A/A in one load. Judge long gaps, late share,
  mean gap and GPU separately: a win in one that moves a stall elsewhere is not a win.
- Learned the hard way this round:
  - Other load ruins a run. The first scope-hold run went at 4 to 6.6 cores of other load and was redone after
    Jordan closed the other programs. Every window logs other load; above 1 core it is flagged.
  - **A control window without `-Follow` does not fix its view.** `recheck.ps1` passed only `-View`, so its
    follow was whatever the page held, and the record does not say who that was (section 5). Every control run
    passes `-Follow`.
  - A gamertag went into TODO.md and had to come out before the commit. Gamertags never go in docs.
  - `dist` lives in the repo's main checkout, not in this worktree.

## 3. State right now

- **Branch:** `perf/round5` in worktree `.worktrees/fr-measure`, pushed and equal to `origin/main` at this
  commit. Nothing is unmerged. Untracked `node_modules/` and `web/tsconfig.check.json` are not this session's.
- **dist:** `dist\hindsight.exe` is a build of main 45f172b95 (CONFIRMED, packaged and copied 2026-12-20 05:00
  PST); the previous build is `hindsight.exe~`. No app is running (CONFIRMED, `Get-Process` empty after
  `theater.mjs close` on PID 306652).
- **Knobs on main, all off by default:** `scopeLinear` (the step 1 fix), `scopeHold` and `drawFamilies`
  (measurement only). Record columns for scope paint, uploads and the pyramid read are on main.
- **No agents or workers running.** The Qwen lane refused both times this round (BLOCKED, no coding lane);
  builders were Opus agents and their worktrees are merged.
- **Environment:** nothing changed on the machine.

## 4. Next, in order (the joint proposal with the coordinator)

0. **Correct the records (docs only).** In `docs/FRAME-RATE.md` section 13 and section 0, `docs/TODO.md` 4c
   and Jordan's Round 5 write-up: the recheck omitted `-Follow` (CONFIRMED); a changed POV, and whether it
   caused the workload drift, stay hypotheses until matched reruns; the "about 9 ms of Aquarius is per-pixel
   work" figure is a confounded extrapolation with no rigorous bound (section 5) and comes out.
1. **Matched controls.** Add the followed player to the frame record's meta (`replayScene3d.ts`, the meta
   object around line 3000, beside `view` and `mode`), plus a check at window start in `frames.ps1` that fails
   when the effective follow and view differ from what was asked. Add `-Follow` to `recheck.ps1` with
   `r9-rebase.ps1`'s players. Rerun the four control sites (same seeks, film bounds, build, settings).
   Bar: aq139 back near Round 4's 325 calls and 16.2 M triangles within the A/A spread; only then is the drift
   attributed to the POV and 4c closed. If a mismatch remains, check assets, map cache, settings and app versions before blaming a
   build, then bisect. Keep r16's heavier Aquarius view as a second GPU stress only if two or three candidate
   follows identify it (correlate the per-frame calls and tris series); otherwise drop it.
   **Gate for steps 2 and 3:** the matched reruns must reproduce the read and GPU pressure (long reads in long
   gaps, GPU-limited frames) in a verified heavy view, with its follow and view recorded. If no verified view
   reproduces it, skip steps 2 and 3 and go to step 4.
2. **The pyramid read: a pacing experiment.** Both arms run the same pyramid, test, PBO `readPixels` issue and
   fence, and apply the same visibility flags (recorded per film frame from a reference run and replayed, or a
   short fixed representative mask); only arm A calls `getBufferSubData` and discards the result. Measure fence
   retirement and read incidence per frame. The existing `mapCullState.frozen` is not a substitute: it skips
   the whole pipeline. If that knob is too invasive, fall back to a bounded cadence screen (skip the read on
   alternate fence-ready frames) with explicit staleness and draw-count checks, called inconclusive if the
   workload changes. Score six pairs against A/A, plus a second window for a win. Reject a result that shifts
   the stall elsewhere or changes visibility. Stop rule: no move beyond A/A in 5 of 6 pairs means no
   demonstrated win, and the item closes; it does not prove the read is GPU backlog.
3. **Split `gpu.scene`** next, on the verified heavy view, one change at a time.
4. **CPU bundle** (rig bones-only refresh, outline mesh lists, pyramid read) only where a CPU bottleneck is
   measured, such as Live Fire's busiest segment.

Separate from the round: when Jordan approves the scope look, set `scopeLinear` true in `PERF_TOGGLES_DEFAULT`
(bar: no new late links on a scope-in, `vitest related` on `perfToggles3d.ts`, `reticleScreens.ts`,
`hudLight3d.ts`).

## 5. What is written nowhere else

- **The recheck omitted `-Follow` (CONFIRMED in the script).** `frames.ps1` runs `theater.mjs follow` only when
  `-Follow` is given (`frames.ps1:29`); `recheck.ps1` never gave it. The record's meta holds view, mode,
  buffer, pixel ratio and toggles but not the follow, so the actual player is unrecorded. Round 5's control
  windows draw more (Aquarius [758, 940): about 325 to 408 calls, 16.15 to 21.46 M triangles). A changed POV is
  a hypothesis for that, and so is any other cause, until matched reruns. Do not read the Aquarius GPU rise
  (13.7-15.0 to 21.0-21.7 ms) as a build regression or as a POV effect yet.
- **The Aquarius fill figure is confounded.** In `aq139-half` (pixel ratio 0.6, two pairs only), triangles fell
  about 5% and the mean pyramid read fell 3.47 to 0.77 ms besides `gpu.scene` 15.94 to 11.32 ms (CONFIRMED by
  the coordinator's rescoring). That a smaller buffer's smaller pyramid culls differently, and so moved the
  triangles, is INFERRED. Either way the "about 9 ms per-pixel" figure has no rigorous bound.
- **Pyramid read alignment (CONFIRMED in code).** `poll()` runs inside `frame()` after the entry write
  (`mapCullPyramid3d.ts:618-621`, poll at :670), so row i+1 holds the read callback i ran; `gap[i]` is
  `raf[i] - raf[i-1]` (`frameRecord3d.ts:7`), so work in callback i shows in `gap[i+1]`. Pair `read[i+1]`
  with `gap[i+1]`.
- **Why a read takes over 10 ms after the fence passed (INFERRED).** Chrome's `clientWaitSync(…, 0, 0)` reads a
  cached status; `getBufferSubData` is a blocking round trip to the GPU process, which first works through its
  queue, including present backpressure when the GPU is the limit.
- **The coordinator's rescoring of r16/aq139 [758, 940), four 1080p controls (CONFIRMED by it, not rerun
  here):** mean read 4.44 ms, p95 24.2; 118 of 134 gaps over 33.33 ms include a read over 10 ms. Of those 118,
  only 9 have any whole-GPU sample over 33.33 ms on issue rows i-1 to i+1; on row i itself 64 are sampled,
  median 21.49 ms, 8 over 33.33. Gap medians around them are 14.5 / 41.7 / 14.8 ms: a late frame then an early
  one, a pacing hiccup more than lost throughput. The GPU timer alternates frames, so spikes can be missed.
  Across the four runs mean reads rose 2.16 to 5.71 ms while fps rose 44.2 to 45.9 (four runs; weak). Live Fire
  fight reads are about 0.44 ms. Steady state on Aquarius leaves almost no bubble (GPU 21.0 to 21.7 ms against
  a 22 to 23 ms gap). Reading: this supports a pacing experiment, not proof of lost throughput.
- **A replay comparison is clean enough with caveats.** The film is deterministic: the same follow, view, seek
  and film bounds give the same camera path by film time. What still differs: which film frames get drawn
  depends on fps, and the cull answer's lag is counted in frames, so a slower run culls from staler answers.
  Scoring by film segment and the A/A spread cover most of it; replayed visibility flags (step 2) remove it.
- **`theater.mjs eval` takes ONE expression.** A string with `;` sets nothing and reports no error. Read a knob
  back before a run. (Also in FRAME-RATE.md section 13.)
- **After every install the defaults check fails** until `node tools/theater.mjs defaults on --resolution
  1080p` runs. `recheck.ps1` does that per site.
- **`theater.mjs profile` used to overwrite `window.__it3dFrames`** (fixed in 3a1ba4296; a page opened on an
  older build still has it).
- **Draw-family names do not show in CPU profiles** (V8 inlines the wrappers): use the census's
  `familyTotals`. A profile names our functions only through the same commit's unminified sourcemap.
- **Trust levels:** step 1's scope results are solid (82 to 6 long gaps pooled over the three aiming windows by
  the coordinator's rescoring; 6/6 in each). Step 3's per-cut savings are profile estimates (INFERRED). Recharge
  first person is CPU limited only narrowly.

## 6. Said and not done

- Restart step 0: the corrections to FRAME-RATE.md, TODO 4c and the write-up were held back on the
  coordinator's instruction to change handoff docs only in this turn.
- `scopeLinear` on by default waits on Jordan's look.

## 7. Open with Jordan

- **The scope look:** comparison and before/after shots sent; no answer yet.
- **Start signal:** he clears this context, then says when to begin at section 4 step 0. Section 4 is the
  proposal agreed between this session and the coordinator, which recommends it in place of the close-out's
  options (a) to (d). Jordan has not approved it yet; his start signal is that approval.
