# Handoff: hindsight-opus, frame-rate lead, 2026-12-20

Snapshot from 2026-12-20, written when Round 5 closed. A dated record: the living state is
`docs/FRAME-RATE.md` (section 0 status, section 13 results) and `docs/TODO.md` items 4b and 4c. Local
paths (run data, scratch scripts) are in Jordan's private hindsight-launch folder,
`FRAME-RATE-ROUND5-HANDOFF-LOCAL.md`, because this repo is public.

## 1. Role and responsibilities

- **Owns:** frame-rate work on the viewer (Round 5 and whatever round Jordan picks next), the perf
  measurement tools (`tools/perf-probes/frames.ps1`, `frames-ab.ps1`, `framesLib.mjs`,
  `frames-analyze.mjs`, `f16upload.js`) and the perf knobs in
  `web/src/features/match-replay/scene3d/perfToggles3d.ts`.
- **Does not own:** looks and map parity, weapons, Library decoding, releases. Peer sessions commit to
  `main` all the time (a push was rejected once this round for that reason).
- **Coordinator:** Jordan's Codex session ("Astra") relayed the Round 5 go and agreed the plan with
  this session. Jordan gives the go for each round.
- **Shared resources:** Jordan's app on CDP 9333 (`dist\hindsight.exe`), one at a time. Check running
  `hindsight*` processes right before any install or launch, and close what you open with
  `node tools/theater.mjs close`.

## 2. Standing rules

- Jordan's go for Round 5, relayed verbatim: "alright, can you have hindsight-opus update FRAME-RATE.md
  with the revised plan and get started on round 5? i'd like it to just keep moving through the plan."
- The plan's own rules: decide on matched live playback with GL capture off; keep the CPU-limited
  window safeguard; stop a losing experiment at its gate; no broad port, worker migration or Rust
  rewrite in this round; leave visual decisions pending and keep moving.
- Decision rule: about 1 ms, or a late-frame cut beyond the A/A spread, in 5 of 6 counterbalanced pairs,
  confirmed in a second window. Schedule: A/A, six A/B pairs, A/A in one load.
- Learned the hard way this round:
  - Other load ruins a run. The first scope-hold run went at 4 to 6.6 cores of other load (a backup,
    7z) and had to be redone. Every window logs other load; above 1 core it is flagged. Jordan then
    closed the other programs and stopped FreeFileSync, and the repeat ran at 0.4 to 1.4 cores.
  - A gamertag went into TODO.md and had to come out before the commit. Gamertags never go in docs.
  - `dist` lives in the repo's main checkout, not in this worktree.

## 3. State right now

- **Branch:** `perf/round5` in worktree `.worktrees/fr-measure`, equal to `origin/main` at the handoff
  commit (CONFIRMED, `git rev-parse`). Nothing is unmerged. The tree also holds untracked `node_modules/`
  and `web/tsconfig.check.json`, which are not this session's.
- **dist:** `dist\hindsight.exe` is a build of main 45f172b95 (CONFIRMED, packaged and copied
  2026-12-20 05:00 PST). The previous build is `hindsight.exe~`. No app is running (CONFIRMED,
  `Get-Process` empty after `theater.mjs close` on PID 306652).
- **Knobs on main, all off by default:** `scopeLinear` (the step 1 fix), `scopeHold` and
  `drawFamilies` (measurement only). The record columns for scope paint, uploads and the pyramid read
  are on main too.
- **No agents or workers running.** The Qwen lane refused both times this round (BLOCKED, no coding
  lane), so builders were Opus agents; their worktrees are merged.
- **Environment:** nothing was changed on the machine. The app was run at AboveNormal priority for
  measurement, as the measurement rules ask.
- **Write-up for Jordan:** the Claude Doc "Hindsight frame rate, Round 5 results" (link in the
  local companion).

## 4. In flight and next, in order

1. **Jordan's look at the scope (pending).** When he says it looks right, set `scopeLinear` to true in
   `PERF_TOGGLES_DEFAULT`. Bar: no new late links on a scope-in (`theater.mjs links`), and the
   targeted tests (`vitest related` on `perfToggles3d.ts`, `reticleScreens.ts`, `hudLight3d.ts`).
2. **Jordan's next decision** (FRAME-RATE.md section 13 close-out): (a) the three small CPU cuts
   measured as one change; (b) the GPU side where pixels are the limit (Aquarius); (c) the worker
   study; (d) stop. Recommended: (b) for 60 on Aquarius, (a) if Live Fire matters more.
3. **TODO 4c before any new baseline:** put the followed player (and camera mode) in the frame record's
   meta (`frameRecord3d.ts`), then rebaseline the control windows. Bar: two runs of one window name the
   same player, and the call counts agree within the A/A spread.

## 5. What is written nowhere else

- **`theater.mjs eval` takes ONE expression.** A string with `;` sets nothing and reports no error.
  Use one assignment per eval and read the knob back (`eval "window.__it3dPerfToggles.scopeLinear"`)
  before a run. (Now also in FRAME-RATE.md section 13.)
- **After every install the defaults check fails** until `node tools/theater.mjs defaults on
  --resolution 1080p` is run. `recheck.ps1` does that per site.
- **`theater.mjs profile` used to overwrite `window.__it3dFrames`**, so every recording after a
  profile failed until a reload. Fixed in 3a1ba4296; a page opened before that build still has it.
- **The record's meta carries the view mode, buffer size, pixel ratio and every toggle**, but not the
  followed player. That is why the Round 4 against Round 5 control windows cannot be compared
  (TODO 4c). Do not read the Aquarius GPU rise (13.7-15.0 to 21.0-21.7 ms) as a regression of the
  build: it comes with 25% more triangles in the same view. INFERRED: a different followed player, not
  shown.
- **Draw-family names do not show in CPU profiles** (V8 inlines the wrappers). Use the census's
  per-draw times, `drawCensus3d.ts` `familyTotals`.
- **Mapping a profile to source:** build the same commit unminified and map each sample through its
  `index-*.js.map`; `prof-map.mjs` in the scratch folder does it. Without that, minified names hide
  `placeAvatars`, the rig refresh and the outline pass.
- **The scope paint's slow part is a read-back stall, not pixels:** about 13 ms a read for about
  0.15 Mpx. Any other float16 `willReadFrequently` layer read every frame will behave the same
  (INFERRED from the scope numbers).
- **Trust levels:** step 1's results are solid (6/6 in three windows, low other load). Step 3's
  savings per cut are profile estimates, not measured (INFERRED). Recharge first person is CPU limited
  only narrowly (main 14.5 to 16.1 against GPU 13.5 to 14.2), so a GPU change can show there.

## 6. Said and not done

- The coordinator was not sent the Round 5 close-out by this session (INFERRED from this session's
  record). Jordan has it in chat and in the write-up.
- `scopeLinear` on by default waits on Jordan's look (item 1).

## 7. Open with Jordan

- **The scope look:** sent the comparison and before/after shots. No answer yet.
- **The next round's choice (a to d):** asked in the close-out, no answer yet. His last words on the
  round were the go quoted in section 2.
