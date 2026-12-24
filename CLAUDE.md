Before searching for files with Glob/Grep, check docs/sys/lookup.json — a concept-to-files index. If your search term matches a key, you already know which files to read.

## Project rules

- Use English in code comments, documentation, and commit messages. Use Go and TypeScript only.
- `third_party/` contains upstream code. Keep changes minimal, mark them, and list them in `third_party/README.md`.
- Never commit game-derived assets, anything under root `data/`, or credentials.
- A commit that changes game-decoding Go code (`third_party/map-images|files-reader|film-decoder`, `internal/meshbuild|mapmesh|weapons|weaponicons|build`, tests excepted) needs a `Library-Finding:` trailer: the field, offset, rule or values the Library should learn (CONFIRMED / INFERRED, tags named), or `none`. The `commit-msg` hook refuses it otherwise, and the `post-commit` hook appends every finding to `P:\software\infinite-library\docs\inbox\from-i08.md`, which the Library's new-decoder-manager drains. Put this rule in every builder brief.
- Every new first-party source file starts with its SPDX header line: Go/TS/TSX/JS/MJS use `// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.`, CSS uses `/* SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md. */`, and `tools/*.ps1` scripts use `# SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.` (placed after any `#requires` line).

## Test builds

Jordan's test build is `dist\hindsight.exe` (gitignored), built from `main` (remote `origin`) and replaced in place by each build. If the app is running, move the old file aside to `hindsight.exe~` first. Builds from before the Hindsight rename (2026-12-05) are `installation-08.exe`; `theater.mjs install` closes either name. No zips, no per-version folders, no `.old` copies, and never `P:\documents\levelup-3d`.

**Close what you open (Jordan, 2026-12-08).** More than one build of the app can run on this PC at once, and Jordan cannot tell whether an open one is in use. Each app holds several GB. An agent that opens, installs or relaunches an app for a check closes it the moment the check ends, by PID (never by name), unless Jordan is using it, and its report says which app it opened and that it closed it. Never leave an app running "for later". Other sessions may be driving an app you opened: one that starts using an app it did not open tells the opener first, and before closing an app that has run a while, ask the sessions working this repo whether anyone is using it.

## Branches

- All general work starts from `origin/main` and merges back to `main` as real commits (no squashes). A private downstream branch merges `main`; nothing goes the other way.
- Finished, checked work is pushed to `origin` without asking (Jordan, 2026-12-08).
- Tags, GitHub releases, the update channel and any public post need Jordan's explicit yes. The procedure is in `docs/RELEASING.md`.
- Before any push to `origin`, check `git log origin/main..HEAD --stat` and the messages for anything private: private feature names, partner or tester names, other players' gamertags, and local paths outside the repo.

## Visual changes: live first, merge only what was seen

Every visual change follows this loop (Jordan, 2026-11-24, after a night of regressions merged on passing tests):

1. Find the cause in the game data or the code, with evidence. No factor fitted to footage, no tuning by eye, no fallback table; if the data cannot settle it, BLOCKED.
2. Apply the change live in Jordan's running app first (`node tools/live-scene.mjs <file.js>`, CDP 9333), or build it and look over CDP yourself.
3. Look at it, and have Jordan look. A scene census or a passing test is not "seen" — and neither is looking at our own render alone: it counts as seen only with a `node tools/theater.mjs compare <key>` side-by-side against a real-game reference (`docs/references.json`, theater skill), naming what still differs.
4. Only then commit, package and install. One item at a time, in Jordan's order.

A reference frame is identified before it is compared (Jordan, 2026-12-18, after a plasma grenade on a grenade pad was compared with the camo dispenser because "Active Camo inbound" was on screen): name the object by its kind and place on the map (pad shape, callout, what stands around it), check the game clock against the item's schedule, and read the seconds either side of the frame. Text on screen (an announcement, a kill feed line) says nothing about what is under the crosshair. If our moment does not match the reference's place or object, the reference or the moment is wrong: never explain the mismatch away. A frame settles something only when the subject is close and unobstructed (a few meters away, large in the frame, clear of HUD text and the reticle): absence is never read from a frame where the subject is a few pixels or sits behind a marker (the same day, a gold hologram 35 m away through a scope was reported as "no hologram"). Our own shots are framed the same way, with `node tools/theater.mjs look <subject> [--from side|above|behind|front] [--out <file.jpg>]` (`shot/<n>` or any ledger id, `player:<gamertag>`, `point:x,y,z`, `object:weaponPad#n`): it seeks there paused, picks a pose with a clear sight, and exits 7 with reasons when the subject is off screen, small or occluded. Never a far free camera with the subject small. `goto` is for an explicit pose only.

The current state, who is working on what, and every open item are in `docs/TODO.md` (read it first). A doc that opens with a "Snapshot from" note is a dated record, not current guidance.

`docs/sys/lookup.json` is generated (gitignored, one per checkout) by `strap map`, which the post-commit hook runs in merge mode. Merge mode never drops a path, so after files are removed or a branch switch, rebuild it: move the file aside and run `strap map <checkout path>`.

## Builder agents: time-boxed, work and report, the lead looks

Every builder brief (Jordan, 2026-12-01, after agents spent 40 to 60 minutes re-confirming his facts while seven sessions slowed each other down; with time limits all three came back in about 20 minutes: "that is the new standard"):

- A hard time limit per item, about 15 to 25 minutes. Commit whatever works, report in at most 8 lines (commit, cause with evidence, CONFIRMED against INFERRED), put anything unfinished in `docs/TODO.md` as one line each, and stop.
- Facts the brief states as confirmed are not re-verified.
- Builders do the work only: no app looks, no verification rounds, no screenshots against references, no freeze hunting (only "do not add a new one": anything new that draws is made at load). The lead merges every branch, packages ONE batch build per round (no interim builds) and does every look on Jordan's app.
- Keep the agent count low: finish agents fast rather than run many at once.
- HUD painter changes (reticles, scope screens, the weapon corner): look at your own result with `tools/hud-paint.mjs` before reporting (docs/hud-paint.md: one command paints the screen at a state to PNG, offline, on a build machine).

## Every game fact comes from the Library's libtool

We draw only what the game data says, so every question about a tag, a StringID, a shader, a
bitmap or an exe constant goes to libtool first, from `P:\software\infinite-library` (load the
`library-tools` skill):

- `go run ./cmd/libtool about <id|name>` and `know <words>`: what the Library already solved.
- `shader <shdv> -head`: cbuffer fields and bindings.
- `bitmap <id>`: format and size.
- `exe func|xrefs|strings`: runtime constants that are not in the tags.

Over HTTP, the same answers come from `http://localhost:8765/api/tools/about?q=<id>`.

Builders decode for themselves with it. Never queue a decode question for new-decoder-manager,
never write a scratch `zz_` probe or a `%TEMP%` script for something libtool answers, and every
brief says so. A lookup libtool lacks becomes a new verb in the Library's `cmd/libtool`.

## Driving the app: read its state, never wait blind

**Test on arena matches only (Jordan, 2026-12-09).** Every check, look, walkthrough and readycheck uses an arena (4v4) match: Live Fire, Recharge, Aquarius, Streets, Solitude and the like. Never Big Team Battle (it is still buggy and loads slower), unless the test is about vehicles or something only Big Team Battle has. Every brief that touches the app says so.

Load the `theater` skill (a user-level skill, not in this repo) before any work that looks at the app. Everything goes through `node tools/theater.mjs`: never write your own CDP script, seek helper or wait loop; extend the tool instead. To look at an event: `node tools/theater.mjs events <matchId> kind=detonation type=frag` lists them with ids, and `node tools/theater.mjs clip <matchId> <eventId> <outDir>` frames it (the camera rides the event's object, a grenade from the thrower's hand to the blast) and writes a sheet, full-size frames and an mp4. Never follow a player or seek by hand to find an event.

- Open a match in the running app with `node tools/open-match.mjs <matchId>` (CDP 9333). Never write your own wait loop. It navigates a page that is anywhere else at once, answers the quality choice, prints each stage, and exits as soon as the match is ready (0), errors (2), stalls (3) or times out (4); no app on the port is 5, at once.
- To know where the page is, read `window.__it3dState` (`web/src/lib/appState.ts`: route, setup phase, the match's stage and the time it last changed). Never infer it from the page's text.
- To find a moment (a Frag detonation, a kill, a pickup, a medal, a shot), ask the match ledger, never the raw replay document: `GET http://127.0.0.1:8177/api/matches/<id>/ledger?kind=detonation&type=frag&fromMs=&toMs=&player=<gamertag or xuid>` (`cmd/infinite-theater-3d/serve_ledger.go`; kinds and types are comma lists, the answer's `types` lists what can be asked). Each event has `ms`, `frame`, `pos`, `actor`, `target`. `ms` is doc time: the timeline labels and a seek use it directly (`ms / 1000` seconds), not the in-game HUD clock. In the viewer the same ledger is the Events dropdown with its previous/next jump buttons (`web/src/screens/eventFinder.ts`).
- To look at a scope, list the scope-ins: `node tools/theater.mjs events <matchId> kind=zoom type=hinf_skewer` (one event per scoped span: `ms` start, `facts.endMs`, `facts.level`, actor; the viewer's level rule, `serve_ledger_zooms.go`; the weapon is the one in hand at the span's start, `facts.weaponFrom: "held"`, by the HUD corner's own rule, `serve_ledger_hand.go`; only when the film cannot place the hand is it named by the life's shots, marked `facts.typeInferred`, and a span neither names has no type).
- A wait you do write polls at least every few seconds, prints what it sees, and acts or stops the moment the state is not what it expects. Never sit out a timeout on a page that is already wrong (Jordan, 2026-11-27, after two 8-minute waits on a page that had landed on the match list).
- The theater tooling launches the app at BelowNormal priority by default (`theater.mjs install`), so a match load never pegs Jordan's PC while he is using it; `--priority <idle|below|normal|above>` overrides it (frame-rate measurement work raises it on purpose). An app a check finds running at Normal priority while Jordan is using the PC is lowered with `node tools/theater.mjs priority below`. Close the app with `node tools/theater.mjs close` (its whole process tree), never `Stop-Process` on the main PID alone: a WebView2 GPU process is a separate PID that a bare `Stop-Process` leaves running, compiling shaders at full CPU with nobody watching.

## Anything new that draws: loaded before the match shows

When the match says ready it must be fully loaded: no shader compiling or asset arriving on screen (Jordan, 2026-11-30, after 30 to 90 s of freezes after ready). Three rules for code that adds something drawn (an effect, a model, a glow, a material variant):

- Made at load: it is in the scene (hidden is fine) before the warm-up, so the warm-up compiles it.
- Made later (first play, first death, first update): `linkThenShow(object, show)` (`web/src/features/match-replay/scene3d/compileReady3d.ts`) and keep it hidden until `show` runs. Swapping materials on a shown object: compile the new ones first and swap on resolve (`rigPaint3d.ts`). `linkThenShow` only stops the late link: the first real draw can still freeze for seconds while ANGLE builds the draw's D3D executable, so it is the fallback, not the plan.
- Effect pools (particles, generators, anything instanced that draws nothing until it plays): made at load for every effect the match plays (the layer's `prepareEffects`, `ActionLayer3d`), registered in `warmDrawn` so the warm-up draws each once at one instance. A new effect path gets its pools into its layer's `prepareEffects`; a pool made at its first play is a miss (`LATE POOLS`, and `readycheck` fails on it).
- Fetched or decoded in the background: `gate.track(promise)` (`loadGate3d.ts`), so the load waits for it and the bar counts it.
- Variants count too: a setting or state that changes a material's program (a look setting that adds a pass, camo's transparency, a new define) is a new program at its first draw. Settings are applied before the warm-up (the drawer's look goes on when the map is placed, `Replay3DView`, never at ready), and a state a later moment switches on is compiled in that state at load (the warm-up's `withCamouflage`, `rigPaint3d.compileCloaked`).

The viewer records every program linked inside a draw (`lateLinks3d.ts`, `window.__it3dLateLinks`). `theater.mjs state`, `play`, `pause` and `clip` print a `LATE LINKS` line when the shown match froze that way (and a `LATE POOLS` line for effect pools made after the load); if your change caused it, fix it before merging, and `node tools/theater.mjs links` lists them. With the Diagnostics switch on (`serve_diagnostics.go`: off by default so shipped builds record nothing; on through the `IT3D_DIAGNOSTICS=1` user variable on Jordan's PC, or `node tools/theater.mjs diag on`, or the drawer's "Record diagnostics"), the app records with nobody watching:
- every 3D load (`loadProfile3d.ts`, `serve_loadreports.go`, `<data>/logs/loads`): label (map, first open on this build, rebuilds since the last load, session's first load), outcome, phases, every `it3d:` step, main-thread long tasks, late links, compile waits that ran out, the app's CPU, disk and working set and the GPU's use each second, every request served, the work redone since the previous report (`workRedone`: each rebuild, re-decode or repeated fetch with its reason; a repeat open on an unchanged build lists none, `serve_redone.go`) and the build it ran on (version, commit, exe hash, IT3D_ switches; also on the server log's start line). Read with `theater.mjs loads` or `loads <id>`. A cache is keyed by its inputs and its own builder's revision, never by the app build (Jordan, 2026-12-05: "we cant just have a build # key overtake all of the other map/weapon/etc keys for no reason").
- every freeze of 250 ms or more while a film shows (`freezeWatch3d.ts`, `serve_freezes.go`, `<data>/logs/freezes`): film time, causes (late links, late pools, new programs, page paint, the long animation frame's scripts, or "main thread free" for a GPU or compositor stall), and the CPU, disk and GPU around it. Read with `theater.mjs freezes` or `freezes <id>`.
Read these instead of timing a load or hunting a freeze by hand. `theater.mjs readycheck <matchId>` reopens a match fresh and hunts them; it takes a whole load, so it is for load-time work and sweeps, never a gate on every change (Jordan, 2026-11-30).

## Testing: targeted only, never full

- **Never run a full package test or a "baseline" run.** No `go test ./...`, and no `go test <pkg>` without `-run`. Never write either into a brief. Run only the tests you added or touched: `go test <pkg> -run '<names>' -count=1`, plus `go build` and `go vet` on the touched packages. Frontend: `npx tsc --noEmit -p web`, and the tests that depend on the touched source files: `npx vitest related --run <touched .ts files> --maxWorkers=2` from `web\` (Jordan, 2026-11-29: a renamed shader key token broke the Spartan and weapon merges for a day because only the touched file's own test ran; the merge tests import it). Never a bare `vitest run`.
- Several agents share this PC. Full runs from several of them at once will crash it (Jordan, 2026-11-23: "never full. targeted.").
- Gamefiles-tagged tests: one named test per process, only inside `gamefiles-slot.ps1 take` / `give`, and one at a time.
- Run builds and tests with `$env:GOMAXPROCS = '4'` at BelowNormal priority.
- No before/after A/B timing runs: no build-time comparisons, clean reruns or warm/cold pairs (Jordan, 2026-11-23). Report a speed change from the app's own setup log on a normal launch.
