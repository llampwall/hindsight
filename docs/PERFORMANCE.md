# Performance

> Snapshot from 2026-12-04. Kept as a record: it is not current guidance. At least five more
> performance commits have landed since (pickup hulls, pad glow, HUD/marker caching, bodyfx
> indexing), not reflected in section 1 or the change log.

The record of every performance measurement on onyx: where the app stands now, how it got there,
what was tried, and what is left. Jordan, 2026-12-04: "do you have an overall performance tracking
document? because we obviously need one at this point."

Owner: fable-fps. cache-master adds its own rows. Rule (also in TODO.md): a performance
measurement is not done until its row is here.

How to read a row: every number names its build, its source (a TODO commit, a load report id, a
profile file, a script) and is CONFIRMED (measured, source named) or INFERRED (reasoned, with what
would confirm it). RELAYED marks a number that reached fable-fps only through another session's
message and was not found in TODO; the owner of that number replaces it with its source. Where two
methods gave different numbers both are kept, with why. Drivers and WebView2 runtimes are in
[DRIVERS.md](DRIVERS.md) and are not repeated here.

The machine for every row unless a row says otherwise: Jordan's PC, RTX 4080 16 GB, NVIDIA 621.47,
WebView2 158.0.4370.61, the app in a normal window (1936x1293 window, 1920x1080 3D view), pixel
ratio 1, 120 Hz display.

## 1. Current state (c4f4b066 code = pkg85, 2026-12-04)

### Frame rate at the audit moments

Method: `audit.ps1` (a scratch script in the fable-fps session's own job folder, not kept in the repo):
open, `warmpass` plus three play-throughs, app raised to AboveNormal, then 15 s of the page's own
rAF timing at 1x in first person, starting 2 s after play. Moments: busiest fight (most kills,
blasts and breaks in 15 s) and mid-match.

| Map (match) | Moment | fps | p50 / p90 / p99 / max frame | Frames over 33 ms, over 100 ms | GPU frame ms (scene pass) | Held by |
|---|---|---|---|---|---|---|
| Aquarius (139134df) | busiest, 25 s | 29.5 | 33.3 / 41.8 / 66.7 / 75.0 ms | 141, 0 of 443 | 36.8 (26.6) | GPU |
| Aquarius | mid, 201 s | 25.8 | 33.5 / 50.1 / 74.9 / 108.3 ms | 201, 1 of 388 | 28.1 (22.1) | GPU |
| Recharge (9220185c) | busiest, 85 s | 52.4 | 16.7 / 25.1 / 41.6 / 166.6 ms | 13, 1 of 787 | 13.1 (11.0) | GPU |
| Recharge | mid, 223 s | 49.7 | 16.7 / 33.3 / 50.0 / 108.2 ms | 47, 1 of 746 | 10.6 (9.0) | GPU |
| Solitude (de4e1bc4) | busiest, 65 s | 44.0 | 16.8 / 33.4 / 50.0 / 141.7 ms | 55, 1 of 661 | 13.7 (10.5) | GPU |
| Solitude | mid, 333 s | 56.0 | 16.7 / 33.2 / 41.5 / 66.5 ms | 17, 0 of 841 | 10.7 (6.4) | GPU |

Build pkg85 (c4f4b066 code), 2026-12-04 2:25-2:42 PM, fable-fps, `audit85.log` in the
scratch folder; GPU timers on (`__it3dPerfOn`), as in every audit row. Opens ready in 44, 40 and
31 s, no program linked while shown. CONFIRMED. "Held by" is the perf record's `bound`. On Recharge
and Solitude the GPU frame is 10-14 ms yet the p90 frame is 25-33 ms: frames miss the 120 Hz step
for something other than average GPU time (bursts; not traced). Against pkg70/71 (section 2):
Aquarius +1.3 / +4.1 fps, Recharge +3.1 / +7.7, Solitude -2.7 / +5.5; one run each, so a few fps
either way is within run-to-run spread (INFERRED; the same moment's follow target and particle load
repeat, the warm state does not exactly).
### Ready time, first-play freezes, hangs (closing soak)

Method: cache-master's `soak4.ps1` (soak3's order AQ, RC, ST, SOL three times, 75 s of 1x play per
open: 25 s from the landing view, then 25 s at one third and two thirds of the film), app in one
session. Source: TODO 9d7c9bc1. CONFIRMED.

| Measure | pkg85 |
|---|---|
| Opens ready | 12 of 12, ready 26-53 s (load reports 36-53 s) |
| First-play freezes | all 0.3-0.5 s: Aquarius at 0 s (2, 1, 2 per open), Streets at 22 s (1 each), Solitude 21 s once |
| GPU-process hangs | 0 in 12 (1 in 22 across the pkg76 and pkg85 soaks) |
| Memory, private GB after each Aquarius visit | 13.1, 14.9, 15.4 (from a fresh app at 0.6 GB); working set 8.2, 9.6, 9.8 GB; GPU 6.1-8.1 GiB |

Ready on a first open after a build change (the map caches rebuild): 121-145 s on the 2026-12-04
packages (fable-fps's session reads of the load reports, `theater.mjs loads`; the report ids are
not in TODO), CONFIRMED in session, re-read with `theater.mjs loads` on the next build.

Solitude fresh-launch first open by driver and WebView2 runtime (cache-master, 2026-12-04, 30 s untouched play from
ready, NVIDIA driver threads sampled), CONFIRMED:

| Driver + runtime, build | Ready | Freezes | Source |
|---|---|---|---|
| 610.88 + 140, pkg52, maximized (03:20 AM) | 52-57 s | 11.8 s at ready, 8.8 s at 0:39, 1.2 s in the countdown (13.5 s on another launch) | TODO on onyx/perf/first-draw e28df9db |
| 610.88 + 158, pkg62, normal window (03:50 AM; the first launch on 158 failed at "compiling shaders 7715/7820") | 172 s | 22.4 s and 44.2 s in the countdown, none in play | DRIVERS.md row, cache-master's report |
| 621.47 + 158, pkg62, normal window, launch 1 (cold driver cache) | 135 s | one 0.3 s | TODO e4bbce68 |
| 621.47 + 158, pkg62, normal window, launch 2 | 57 s | none | TODO e4bbce68 |

### Frame rate and GPU while paused (the timed soak, first viewing)

Method: cache-master's `soak5.ps1` (scratchpad `leak\soak5.ps1`), from 2026-12-04 the soak: the
pkg68 order AQ, RC, ST, SOL three times from a fresh app session, no warmpass (so FIRST VIEWING,
not audit rows), app tree at AboveNormal, `__it3dPerfOn`, three windows per open measured the
audit's way (follow the most kills in [at-5 s, at+15 s], first person, 1x, 15 s of the page's own
rAF deltas from 2 s after play, first delta dropped): first play from ready on the landing view,
then the audit's busiest and mid moments (Streets 160 s and 191 s). Plus GPU load with nothing
touching the page (nvidia-smi, from 8 s after the last tool call). Run 2026-12-04 14:45-15:56 on
pkg85, record `leak\soak5-pkg85.txt`, CONFIRMED.

| Map | First play from ready, fps | Busiest, fps | Mid, fps | Held by | Worst frame / frames >= 100 ms in a 15 s window |
|---|---|---|---|---|---|
| Aquarius (139134df; 25 s, 201 s) | 29.1, 24.5, 25.1 | 30.0, 27.8, 29.4 | 24.9, 22.8, 21.4 | GPU, scene 28-42 ms | 166.7 ms / 0-4 |
| Recharge (9220185c; 85 s, 223 s) | 24.3, 18.1, 22.8 | 54.2, 49.1, 51.0 | 51.2, 46.5, 46.5 | GPU 13-17 ms; first play script 20-29 ms | 175.0 ms / 0-7 (first play) |
| Streets (ee234787; 160 s, 191 s) | 23.3, 23.3, 29.1 | 29.5, 30.5, 35.3 | 31.9, 34.7, 40.7 | GPU, scene 19-25 ms | 116.7 ms / 0-2 |
| Solitude (de4e1bc4; 65 s, 333 s) | 32.9, 24.9, 34.8 | 36.0, 49.5, 47.3 | 47.8, 49.9, 51.6 | GPU 9-17 ms (CPU at some) | 124.9 ms / 0-3 |

The busiest and mid moments land near the warm audit (pkg85 audit: Aquarius 29.5 / 25.8, Recharge
52.4 / 49.7, Solitude 44.0 / 56.0); first play from ready is the weak window on every map,
Recharge's most (18-24 fps). Loads 43-63 s (load reports), freezes all 0.3-0.8 s (the app's
freeze records), hangs 0 in 12 (no GPU restart in the server log, no event 4101), Aquarius
private 13.1, 14.9, 15.4 GB.

OPEN QUESTION, the weak first play: it is not the stray re-decode found on 2026-12-04 (change log).
That child ran during the download and decode phase, before the 3D load, and ended before ready
on every open measured (pkg89-ms: Solitude's child 16:16:35-16:16:44, its load 16:16:47-16:17:22),
so it never overlapped the first 15 s of play (CONFIRMED from the server log and the load reports).
The cause of 18-35 fps at first play is still unknown; fable-fps's first-play profile is the next
read.

ANSWER for Recharge (fable-fps, 2026-12-04 5:40-5:45 PM, pkg93, CONFIRMED): the weak first window is
mostly what the opening seconds show, held by the main thread, with a small first-time cost in its
first 5 s. Method: a fresh page session (reload), Recharge 9220185c opened (disk caches warm, ready
29-35 s), film 0-15 s at 1x right after READY ("cold"), then the same 0-15 s again ("warm"), same
camera, AboveNormal, `theater.mjs profile 15` running in both (profiler on, so not comparable with the
soak's profiler-off numbers); script `firstplay.ps1` in fable-fps's job folder.

| View | Cold fps (0-5 / 5-10 / 10-15 s) | Warm fps | Scene pass GPU cold / warm | Main thread busy |
|---|---|---|---|---|
| First person, the most kills in 0-15 s (2535440401401284) | 41.5 (37.0 / 44.3 / 43.1) | 45.8 (44.1 / 43.9 / 49.2) | 14.9 / 14.2 ms, 15.2 M tris | 92% / 93% |
| Free camera (landing view) | 52.1 (53.6 / 51.9 / 50.7) | 54.8 | 8.2 / 8.1 ms, 14.3 M tris | 91% / 92% |

Cold and warm have the same GPU time per pass, the same triangles and draw calls, and the same top
functions in the profile (three's render list, uniform uploads `upload`/`setValue`, matrix updates);
script time (13-19 ms a frame) runs past the GPU time (10-12 ms), so these windows are main-thread
bound. Both runs have one 475-650 ms frame about 1 s after play starts (the seek/play start, not a
first draw: it is there warm too). 0 late links while shown; 238 first draws in a new state after the
match showed, none of 100 ms or more. Against the soak's 18.1-24.3 on pkg85, this window is now about
twice as fast on pkg93 (INFERRED: different builds and the profiler, not an A/B). Not covered:
Aquarius (its first window was GPU-heavier, 42.1 ms on pkg93; the LOD plan addresses that) and a
first open on a new build.

GPU with nothing touching the page, pkg85, Solitude (`nvidia-smi`, CONFIRMED):

| State | GPU | Power |
|---|---|---|
| Film ended (666 s), normal mode | 0-1 % | 41 W |
| Paused mid-film (300 s), normal mode, 7-60 s after the last tool call | 97-98 % | 235-260 W |
| After 704e1a9f (pkg91-pr): paused mid-film, normal mode, 8-60 s after the pause | 0-1 % | 40-42 W |

Paused mid-film is a bug: the view key's tone exposure jitters by up to 8e-5 a frame (0.8471), so
IdleDraw never rests (161 renders in 1.2 s, live probe). Fixed by 704e1a9f, seen on
pkg91-pr: paused mid-film 0-1 % and 41 W. Note for every measurement: each `theater.mjs` evaluate wakes the
resting view (`theater.mjs:202`), so polling the page every few seconds keeps it drawing.### First-viewing stalls

Method: cache-master's first-viewing trace (`theater.mjs profile` and the freeze records over a full
match at 1x on a fresh open). Source: TODO 3226 entry (d6432a83). CONFIRMED.

| Measure | Streets, pkg74 |
|---|---|
| Frames 60 ms or more | 25 |
| Frames 100 ms or more | 2 |
| Worst frame | 144 ms |
| Map-ray share of the main thread | 0.4% |

### Allocation

Method: `theater.mjs heap 60` on Origin (5a9cd4e8), film 100-160 s, 1x, first viewing in a fresh
open. CONFIRMED.

| Build | Sampled per minute | Source |
|---|---|---|
| pkg76 | 7.8 GB | cache-master, TODO 1026f6da |

### Hang recovery

| Path | Ready again after | Source |
|---|---|---|
| GPU-process kill, browser-process relaunch (d133f143) | 48.8 s | cache-master, TODO 78fc8a38, CONFIRMED |
| GPU-process hang, page reload on the old browser (before d133f143) | 143-164 s; the watchdog first holds a frozen frame about 93 s | TODO "GPU-process hang during play", CONFIRMED |

The watch and the recovery since 2026-12-21 (`window_gpu_heartbeat_windows.go`):

- A silent page whose main thread is computing is only busy: the GPU process is left alone and the
  30 s start again. Five context losses on 2026-12-21 each fell in one page task of 42 to 111 s
  (CONFIRMED, load reports); that the watch ended a healthy GPU process each time is INFERRED (the
  logs had rotated). A page stuck in a GL call waits, so its main thread uses about no CPU time:
  tested on stand-in processes, not on a real hang.
- Before a hung GPU process is ended, its dump goes to `<data>/logs/gpu-hangs` (the newest 5 stay).
- A GPU process still there 10 s after its end is held by the display driver: no new window opens,
  the app says to restart the PC and closes. On 2026-12-21 (Streets, 11 s after ready, 12.4 GB of
  16 in use) the PC restarted by itself minutes after such an end.
- The WebView2 processes end with the app when it is killed or crashes (a job object).

## 2. History

### Frame rate at the audit moments (fps, busiest / mid)

| Build, date | Machine state | Aquarius | Recharge | Solitude | Source |
|---|---|---|---|---|---|
| pkg41 = 99c3abee, 12-03 evening ("call era") | 610.88, WebView2 140, maximized | 21 / 19 at fixed 85 s and 223 s, not the busiest seek (a runner bug) | 40 / 33 | 34 / 43 (match 9531540e, a different Solitude film) | TODO "Ranked-map frame-rate audit", CONFIRMED; not comparable moment for moment with the rows below |
| pkg44 (perf/particles + perf/sight + match-leak-4), 12-03 | 610.88, WebView2 140, maximized | 26.3 / 17.9 | 41.2 / 32.1 | none | TODO "Particle CPU and sight rays" (pkg44 round), app frame records at 0:25 and 3:21, not audit.ps1, CONFIRMED |
| pkg44, 12-04 4:59 AM | 621.47, WebView2 158, normal window | 26.6 / 21.3 | 43.2 / 39.3 | 39.8 / 44.2 | TODO 3232 (fa67b0eb), CONFIRMED |
| fa67b0eb (depth prepass), 12-04 7:16 AM | same | 28.4 / 23.1 | 49.3 / 42.0 | 42.7 / 45.8 | same |
| pkg71 (+ Forge prepass 7dee4a35), 12-04 7:43 AM | same | 28.2 / 21.7 | not run | 46.7 / 50.5 | same |
| pkg85 (c4f4b066 code), 12-04 2:25 PM | same | 29.5 / 25.8 | 52.4 / 49.7 | 44.0 / 56.0 | audit85.log, CONFIRMED |

The pkg44 change from 610.88 maximized to 621.47 normal window mixes three things (driver, runtime,
window size); they were not separated.

### Ready time and hangs (soaks)

| Build, date | Opens | Hangs | Ready | Memory, private GB | Threaded optimization | Source |
|---|---|---|---|---|---|---|
| pkg68, 12-04 06:00-06:36 | 12 | 1 (open 6, Recharge) | 26-65 s; 120-158 s for the three opens after the restart | 10.3-14.7, no climb across rounds | On or Auto, unknown | TODO "Soak, pkg68", cache-master, CONFIRMED |
| pkg76, 12-04 11:29-11:54 | 10 (stopped by the hang) | 1 (open 10, Recharge) | 36-50 s repeats; 124-144 s first opens after the 10:52 restart | 11.2-16.0; Aquarius 14.8, 15.7, 16.0 | On or Auto, unknown | TODO, cache-master, CONFIRMED |
| pkg78, 12-04 12:09-12:19 (5-open repeat, AQ,RC,AQ,ST,AQ, the first open already on Aquarius) | 5 | 0 | 36-60 s to ready | Aquarius private 13.03, 14.07, 14.84 GB | On or Auto, unknown | cache-master, soak3.ps1 record (scratchpad leak\soak-pkg78.txt), CONFIRMED |
| pkg85, 12-04 13:51-14:15 | 12 | 0 | 26-53 s | Aquarius 13.1, 14.9, 15.4 | On or Auto, unknown | TODO 9d7c9bc1, CONFIRMED |
| pkg85 timed soak, 12-04 14:45-15:56 (soak5: frame rate, paused GPU) | 12 | 0 (7 false alarms of the script, below) | 43-63 s (load reports) | Aquarius 13.1, 14.9, 15.4 | On or Auto, unknown | leak\soak5-pkg85.txt, cache-master, CONFIRMED |
| pkg93, 12-04 17:45-18:12 (tools/soak.ps1, AQ,RC,ST,SOL x3; first soak known on Threaded Auto) | 12 | 0 | 26-38 s to READY (open-match.mjs); load reports 36.0-47.9 s, Streets' first open on pkg93 65.3 s | Aquarius 13.41, 14.36, 14.55 (rise slowing: pkg85 13.1, 14.9, 15.4) | Auto (global) | scratchpad soak-auto-pkg93.txt, cache-master, CONFIRMED. Frame rate, fps, landing / busiest / mid, rounds 1-3: AQ 19.7-24.3 / 26.6-27.4 / 20.0-21.8; RC 18.7-25.2 / 36.4-48.3 / 38.6-46.1; ST 23.2-26.0 / 29.0-32.2 / 34.8-35.6; SOL 23.8-34.3 / 27.6-37.0 / 38.0-46.9. Round 1's opens 1-2 ran beside cache-master's tsc and vitest (17:48-17:51, 2 workers): their figures are low by an unknown amount. GPU paused and at film end 7-13% except two: AQ #5 at film end 81% / 157 W and SOL #12 paused 78% / 220 W, nobody else on the app (fable-fps): the paused view stayed awake twice, TODO. Solitude LATE LINKS shown every open: 2, 4, 6 (51 ms in all on #12), one material mat_185562f4 on structure_3 in two program variants |
| pkg95, 12-04 18:58-19:27 (tools/soak.ps1, AQ,RC,ST,SOL x3, Threaded Auto) | 12 | 0 | 30-51 s to READY, Solitude's first 70 s | Aquarius 13.70, 14.45, 14.84 | Auto (global) | scratchpad soak-auto-pkg95.txt, cache-master, CONFIRMED. Frame rate, fps, landing / busiest / mid: AQ 16.3-19.3 / 17.1-21.8 / 12.2-13.0; RC 13.1-19.5 / 29.9-38.9 / 29.7-37.0; ST 14.4-19.6 / 18.8-27.0 / 28.3-34.3; SOL 19.7-29.7 / 20.5-28.7 / 26.8-40.3. NOT COMPARABLE (CONFIRMED by fable-fps): four package builds (Go and web) and vitest runs at about 18:58, 19:11, 19:16 and 19:25, a few minutes each at GOMAXPROCS 4 BelowNormal, ran beside the soak (and an Aquarius build-mesh 18:39-18:42, before it); a Sonnet builder edited files, no tests. Paused GPU 0-1% on 11 of 12; SOL #4 36% / 118 W, its idle state named the camera matrix creeping by 1e-15 a frame (fixed 991558ea). Exit 6: 8 repeat opens listed repeated fetches (library files with no cache validator, fixed 0fc91e66; /api/weapons twice on Solitude). Solitude LATE LINKS 4 and 6: the first-person BR under the followed player's camo drawn in two passes (fixed 485dcf88) |

Soak rule (fable-release-help, cache-master, fable-fps, 2026-12-04): while a soak runs, nobody packages,
builds, runs tests or decodes on this PC; the soak is announced to the other sessions first. Two soaks broke it
(pkg93: cache-master's tsc and vitest under round 1's first opens; pkg95: four package builds by fable-fps), and
their frame rates are not comparable. tools/soak.ps1 now records each play window's other CPU (processes outside
the app's tree, % of the machine, Claude sessions shown apart) and marks a window above 5% CONFOUNDED, so a spoiled
row marks itself; a row with confounded windows gives no frame-rate figures.

Threaded optimization (NVIDIA): Auto, the global setting (the driver default, what other users
have), changed by Jordan on 2026-12-04, time not recorded, before about 5 PM ("i told you i set the
threaded optimization to auto. globally."). The soaks above ran on "On or Auto, unknown"; every soak
from now runs on Auto, and pkg93's 17:45 soak is the first one known to be (0 hangs in 12). A driver setting
applies to processes started after it; each soak above began on a freshly launched app (pkg68 also
after a restart mid-soak), so it ran on whatever the setting was at its own launch. Hangs so far: 2
in 22 opens (pkg68, pkg76), then 0 in 29 (pkg78, pkg85, pkg85 timed), then 0 in 12 on Auto (pkg93). The setting is not readable
from the registry or nvidia-smi: it lives in NVIDIA's binary settings database
(C:\ProgramData\NVIDIA Corporation\Drs\nvdrsdb0.bin, rewritten at every app start, so its date says
nothing) and needs NvAPI's DRS calls; until a reader exists it is a manual field in every soak row.

Hangs outside soaks on 2026-12-04: 06:15, 08:35, 10:52, 11:51 (Crashpad dumps 0e91f931, 9dc85297,
bc07f5ef, eafd96f3), all gpu-process, no Windows driver reset. The Aquarius memory rise is the
weapon and equipment model template cache (heap diff, TODO 4c57d0b7: flat across an
Aquarius-Recharge-Aquarius cycle, 13.21 then 13.24 GB), INFERRED bounded.

### First-viewing stalls (Streets, full match, 1x, fresh open)

| Build | Frames 60 ms+ | Frames 100 ms+ | Worst | Source |
|---|---|---|---|---|
| pkg73 | 46 | 12 | 355 ms | cache-master, TODO d6432a83, CONFIRMED |
| pkg74 (rays + particle allocation) | 25 | 2 | 144 ms | same |

### Allocation (Origin, film 100-160 s, first viewing)

| Build | Per minute | Note | Source |
|---|---|---|---|
| pkg73 (or73) | 7.9 GB | taken after a full 370 s play in the same open, so the surface caster's trees were already built | cache-master, CONFIRMED |
| pkg74 (or74) | 10.4 GB | caster still building trees in that window (5.4 GB from it): window state, not the branches | fable-fps and cache-master, CONFIRMED |
| pkg75 (or75, + sight listing) | 8.35 GB | caster's unlisted-cube walk 2.56 to 0.76 GB | fable-fps, CONFIRMED |
| pkg76 (or76, + per-kind materials) | 7.8 GB | | cache-master, CONFIRMED |

The or73 and or74 totals are not comparable with each other (different caster state); the split
by area is: map rays 1,181 to 5-52 MB/min, particle sim and trails 1,952 to 1,618-1,671, shot
effects 1,037 to 755-835 (TODO d6432a83).

## 3. Change log

| Change | Commit or branch | Measured effect | Verdict | Why |
|---|---|---|---|---|
| A stored match is no longer re-decoded at every first open | fix/recode-schema-scan 1550763f, merge 90f263c1 | pkg93: 4 first opens, 0 re-codes, documents unchanged. Before it, every first open of a stored match in every session (2026-11-21 to 2026-12-04) ran a decode child of 2-13 s of CPU during the download and decode phase, before the 3D load (pkg89-ms and pkg92-rs: Solitude 9.6 s, Aquarius 5.3 s, Origin 14 s), CONFIRMED; it never overlapped the first 15 s of play | shipped | the check read a nested "schemaVersion":"publication-142" stamp instead of the top-level field and judged every document behind |
| Server log keeps the last 10 runs (64 MB cap) | feat/server-log-keep 6945e46d, merge 90f263c1 | pkg93: server.log.1 and .2 present after relaunches, CONFIRMED | shipped | keeping one run let each relaunch erase the re-code warning for two weeks |
| One shared variant layer per map version (match store folder) | feat/match-store-dir, merge 4a696036 | pkg89-ms: a map version's layer is built once into data\variant-cache\shared (Origin 4cfc34a9, 402 MB, ready 121 s with the build) and every other match on it opens without one (Origin from another store 48 s); Solitude served from the existing shared copy, ready 35.5 s; nothing built in match folders, CONFIRMED | shipped | each match no longer keeps or builds its own copy; the exe-hash copies (36 GB) are no longer written |
| NVIDIA driver 610.88 to 621.47 | machine | post-ready freezes 9-44 s to under 1 s | shipped (Jordan's PC) | see DRIVERS.md |
| Depth prepass, merged map | 126808c4 | Aquarius scene pass 28.3 to 22-23 ms GPU; audit +1.8 to +6 fps | shipped | three draws structure-back first by material id, so a full prepass was the missing half |
| Depth prepass, Forge layers and probe parts | 7dee4a35 | Solitude scene pass 11.8 to 7.3-9.7 ms; audit 42.7 to 46.7, 45.8 to 50.5 fps | shipped | shares the source's draw list (three r170 internals: re-check on an upgrade) |
| Live-front buffer uploads | dbb7bdef, 38d927ed | bufferSubData 11.8 to 3.7 MB a frame; fps unchanged (on/off/on/off) | shipped | removes transfer work; frames are GPU-bound, so no fps |
| Early-stop map rays | 49afa7da | map-ray CPU 9.2% to 0.4%; 1,607 casts identical | shipped | the first-viewing burst frames |
| Particle allocation (scratch, reuse) | 20d95b0c, d53a87a3, 1051279c | particle allocation down 15-27% | shipped | GC pauses; exact snapshot unchanged |
| Sight casts list cubes | 1c280ad7 | caster allocation 2.56 to 0.76 GB/min; 10,750 casts identical | shipped | |
| One material per object kind | 46df72bc | getProgram re-runs (with 533b2048) 104/s to 13/s on Streets | shipped | |
| BatchedMesh colorTexture getter | 0a6d018d (cache-master) | colorTexture re-runs to 0 | shipped | three r170 bug |
| Shield screen paints on a changed key | 1cd68161 (cache-master) | ShieldScreen3d 15.4% to 6.7% of the main thread | shipped | |
| Shield light on the GPU | 3993535e, c4f4b066 (cache-master) | paintShieldLight 3.0 to 0.23 s per 90 s; worst paint 88-138 to 13-22 ms; 118 of 12M pixels one level off | shipped (fable-release-help ruled) | |
| Browser-process relaunch after a GPU restart | 4067d153, d133f143 (cache-master) | recovery 143-164 s to 48.8 s | shipped | Chromium drops the program cache for the session after a crashed compile |
| Spatial chunks with culling | onyx perf/chunks 4c3aaee1 | triangles 36.8 to 36.6 M, +100 calls | refuted | the geometry is dense where the camera looks |
| Fold back faces into the front draw, or drop them | live test | +15 to +24 ms scene pass | refuted | structure-back is the partial occluder |
| GPU particle lifecycle (steps 0 and 1) | onyx perf/gpu-step0, perf/gpu-step1 | four live A/Bs, no fps gain, also at pixel ratio 0.5 | parked | the GPU path's own per-frame work ate the saving (TODO 3223) |
| Program-flips alias (last 13/s) | onyx perf/program-flips a87bbac7 | not measured live | parked | about 0.2% of the main thread against a new material forwarding mechanism before the demo |
| Shield bar raster on the GPU | onyx perf/shield-bar-gpu 5aa6dbd9 (cache-master) | readPixels 5.9 of 6.0 s; 6.9 s against the CPU's 6.4 s; structural pixel mismatches | rejected | a synchronous float readback per paint |
| d3d11on12 ANGLE backend | launch flag | Aquarius 23 fps, GPU 97-100%, loads 3-5x slower | rejected | DRIVERS.md |
| Coarsest LOD on Live Fire | 12-01 test, 9330ffaf | 2 ms of 18.7 | parked by Jordan | Live Fire is pixel-bound; see Aquarius below |
| Exact-only particle and sight-ray round | pkg44, 12-03 | Aquarius busiest act 25-27 to 17.4 ms, 22-23 to 26.3 fps | shipped | TODO 3235 |
| GPU fence wait after the load's final render (step gpu-drain) | perf/first-draw a3c6e4ea (cache-master) | pkg55 cold Solitude first open (load mx8u853a-e1tmua): the fence cleared in 56 ms, yet NVIDIA driver threads ran about one core until 80 s past ready and all four after-ready freezes (13.4, 1.1, 9.9, 2.1 s) fell inside that run; thread sampler, CONFIRMED | refuted; replaced by the settle hold | TODO on onyx/perf/first-draw a2330c98 |
| GPU-process-quiet hold before ready (step gpu-settle, under 0.6 core for 2 s, cap 150 s) | perf/first-draw a2330c98, 2306eb90 (cache-master) | pkg57 cold open: the hold passed in 2042 ms while the driver was quiet; the driver's long compile run starts when playback begins, so it cost every load 2 s and caught nothing; CONFIRMED | refuted; taken out | onyx/perf/first-draw 6ee5a189 (revert message) |
| 64x playthrough of the whole film behind the loading bar, then the quiet hold | perf/first-draw 1744a842 (cache-master) | pkg59: playthrough 70.3 s plus hold 45.5 s made ready 144 s cold and 149 s on a warm reopen; Solitude still froze 10.8 s at 0:21 and 10.4 s at 0:33; CONFIRMED | refuted; reverted 8177c4cc | TODO on onyx/perf/first-draw b78ae9ee |

## 4. Open levers, ranked

| Lever | Expected gain | Whose decision | Basis |
|---|---|---|---|
| NVIDIA Threaded optimization Auto, then Off, for msedgewebview2 | the GPU-process hang (1 in 6 to 1 in 22 opens) | Jordan (machine setting) | dumps: driver thread 9 runs while Flush waits (TODO "GPU-process hang"), INFERRED |
| NVIDIA shader cache off for msedgewebview2 (per-program setting) | the GPU-process hang, INFERRED; never tried | Jordan (machine setting) | 14-18 driver threads wait in nvwgf2umx's disk shader cache code in all three dumps (fable-release-help's suggestion) |
| Aquarius coarsest-LOD test (`IT3D_LOD_CAP=min`, one map rebuild) | DONE 2026-12-04: GPU per frame -7.0 ms busiest, -5.7 mid, -16.4 first play (section 6); coarsest everywhere breaks close-up geometry, so it is a bound, not a fix | fable-fps | next: a real distance LOD (TODO "LOD on Aquarius") |
| GPU heartbeat merge | a hang shows a note and relaunches in about 31 s instead of a frozen frame for 93 s | Jordan | onyx feat/gpu-heartbeat, live-tested on pkg81-hb |
| BVH builds at load (shots' meshes, cube trees' gathers) | about 2.1 GB/min of first-viewing allocation, INFERRED | Jordan if it adds load time, otherwise fable-fps | or76 split (cache-master) |
| Uniform arrays (about 157 k floats a frame, mat_2dbd67bf first) | main thread only; frames are GPU-bound, INFERRED small | fable-fps | GL census 2026-12-04 |
| Exposure meter readback rate (getBufferSubData 5%) | main thread only | Jordan (a picture change) | TODO 3222 |
| Remaining getProgram re-runs (program-flips, Aquarius envMap 18/s) | about 0.2% of the main thread | fable-fps | TODO 3225 |

## 5. Measurement rules

- Raise the app to AboveNormal for frame-rate reads; other agents load the CPU.
- Frames snap to vsync steps (16.7, 25.0, 33.3 ms at 120 Hz). A saving shows in fps only where a
  moment crosses a step; report p50 next to fps.
- The page's rolling frame record (`__it3dPerf`) still holds the post-seek hitch for a while: read
  fps from the audit script's own rAF timing, not `playbackFps` right after a seek (fable-fps's
  retracted 13.5 fps Recharge mid, TODO history 2026-12-04). Per-pass GPU timer averages from the
  record are fine for A/B within one session.
- Profiler-on numbers are not comparable with profiler-off numbers.
- A/B a change with its switch inside one app session (on, off, on again), never two builds timed
  against each other. No before/after timing builds, no clean reruns (Jordan, 2026-11-23).
- Numbers come from the app's own reports: load reports, freeze records, `__it3dPerf`, profiles.
- A first open on a new build rebuilds the map caches (variant-prepare up to 86 s): never time it
  as a normal open, and check the load report before trusting an early READY.
- Before any check, record the state: driver, WebView2, window size, pixel ratio, what else runs
  (FreeFileSync, other sessions).
- A pass that trades work in one place for work in another (the depth prepass, back faces, culling,
  chunking) is read at two views at least: the first-person view inside a room (sections 14-16) and the
  open busiest fight it was built for (section 8). One view can read a net cost where the other reads a
  net saving: section 14's "the prepass costs more than it saves" came from the room view alone, while
  the prepass went in for the busiest fight (126808c4, 28 to 23 ms there).
- Read why a pass was added (its commit) before calling it a cost.

## 6. Aquarius coarsest LOD (2026-12-04, fable-fps)

One exe (pkg93: c747852f + recode-schema-scan, server-log-keep, forge-light-fields and the
switch perf/lod-cap-min 9ca29d51), Jordan's app, 1920x1080, pixel ratio 1, AboveNormal, warm pass
before the moments; the only change between the two sides is Aquarius's map file, rebuilt once with
`IT3D_LOD_CAP=min` (every mesh's coarsest readable LOD). Match 139134df-8810-4216-8d5a-b6bea00a0d5e,
first person, 15 s of rAF at 1x after 2 s of play; GPU ms from `window.__it3dPerf.gpuMs` (one
reading per moment, not a median: INFERRED good to about a millisecond).

| Moment | Triangles drawn | fps | frame ms p50 / p90 / p99 | GPU ms |
|---|---|---|---|---|
| First 15 s of play right after ready, normal | 54.1 M | 21.4 | 41.7 / 58.4 / 100.1 | 42.1 |
| First 15 s, coarsest | 14.4 M | 28.4 | 33.4 / 50.0 / 75.0 | 25.7 |
| Busiest, 25 s, normal | 53.9 M | 30.4 | 33.3 / 41.7 / 58.3 | 31.1 |
| Busiest, coarsest | 14.4 M | 36.0 | 25.0 / 33.4 / 50.0 | 24.1 |
| Mid, 201 s, normal | 53.8 M | 25.3 | 33.5 / 58.3 / 66.7 | 23.2 |
| Mid, coarsest | 14.3 M | 27.4 | 33.4 / 50.0 / 58.4 | 17.5 |

CONFIRMED: 73% fewer triangles save 5.7 to 7.0 ms of GPU at the warm moments and 16.4 ms in the
first-play window, well over the 3 ms bar fable-release-help set, where Live Fire's 12-01 test (62%
fewer, one paused view) saved 2 ms. The viewer also reported fewer textures (2236 to 1447) and
geometries with the coarse file; INFERRED that coarse LODs carry fewer material parts. CONFIRMED by
the side-by-side stills (job folder `tmp\lod\*-side.jpg`): coarsest everywhere is not shippable; at
the mid moment the stair grate in front of the camera becomes a flat, blotchy slab. Costs: the
rebuild took about 45 s inside the first open (map file written 5:03:25, the page's load began
5:03:32; INFERRED from file times), the coarse file is 671 MB against 1,063 MB, the load's working-set
peak 9.7 GB against 11.7 GB. Restoring the normal build cost nothing: the normal files were renamed
aside and renamed back (`data\maps\ctf_aquarius.high.{glb,bvh}.lodmin` are the coarse files, kept for
a rerun; delete them with Jordan's say-so only).
## 7. Distance LOD plan for Aquarius (fable-fps, 2026-12-04, for agreement with fable-release-help)

Numbers from the Library's new `libtool lod` (Library branch feat/libtool-lod 3edde6cc, 76ecb61d), on
`ctf_aquarius`: one structure `9ef5277f`, 15,077 kept instances of 803 meshes, no strip meshes.
Level rule: the game's object rule with each instance's baked `lod Overrides` (Library
`docs/research/lod-distances.md`), multiplier M = 1 (Ultra max). INFERRED: structure instances use
that rule (the Library doc's own OPEN point), and M = 1 at the top setting.

**The baseline, one number.** Our export bakes 18.32 M instance triangles (CONFIRMED, `libtool lod`;
it matches the 18 M `merged-map` count in section 1's GPU census). Drawn per frame on Aquarius: 54 M,
which is that geometry three times: `merged-map` 18 M, `structure-back` 17 M (every surface's back,
`backFaces3d.ts`) and the depth prepass's copy of `merged-map` 18 M (perf/prepass, which came after
the 35.9 M = 18.1 + 17.1 census). INFERRED from the sums; a per-name triangle census on the app
confirms it. So every triangle the LOD removes from the bake is removed up to three times.

**What the game would draw** at the audit cameras (bbox distance; Halo coordinates of the fights at
25 s and 201 s): 9.21, 8.56, 9.61, 7.92 and 7.38 M of the 18.32 M bake, 48 to 60% fewer.

| Option | Bake drawn at the audit cameras | Export (instance tris; today 18.32 M, 1,063 MB) | Load and memory | What breaks | Build |
|---|---|---|---|---|---|
| A. Bake by reachable distance (four Aquarius films, 38,305 positions) | 17.01 M at margin 0 (-7%), 17.99 M at 3 wu | about the same | none | nothing | small, but worth 7%: DROPPED |
| B. Zones: one bake per camera cell | 8 wu cells: median 9.17 M, max 11.04 M; 16 wu: 8.32 / 12.56 M | 33.0 M (180%) at 8 wu, 30.2 M (165%) at 16 wu | one full index set per zone: about 108 MB of indices per zone for `merged-map` alone, 10 to 22 zones, or a rebuild and upload of about 100 MB at every crossing (a hitch each time) | a free camera outside the films' cells has no zone | medium |
| C. Exact per-instance pick every frame | 7.38 to 9.61 M | all levels: 40.1 M (219%); only the range any film position needs: 33.6 M (183%) | indices rebuilt as the camera moves, or one draw per instance (15,077) through multi-draw, which ANGLE emulates as separate draws on D3D11 (INFERRED) | nothing | large |
| **C'. Chunk bands (recommended)** | INFERRED 9 to 11 M: each spatial chunk picks its level per instance by the distance to the chunk, never finer-farther than C | the range bands need: about 33.6 M (183%), INFERRED about 1.9 GB on disk | static index variants per chunk and band, about 2x the bake in indices (INFERRED about 0.45 GB, GPU), no rebuild; per frame only which range each chunk draws | a near chunk keeps its finest band, so close-ups stay fine; a pop at band edges where the game's own switch is | medium: perf/chunks (onyx 4c3aaee1) already cuts `merged-map` and `structure-back` into grid cells |

**Recommendation: C', in two steps behind one export change.**
1. Export (`third_party/map-images/himap`, `internal/meshbuild`): keep, per instance, every LOD level
   from its finest that any band needs to its coarsest, with its switch distances, instead of
   `chooseLOD`'s one. BuildFormat bump: every map rebuilds once on Jordan's PC. Size and load cost
   are measured on that build before anything else ships.
2. CORRECTED by section 8 (measured): back faces off saves only about 0.6 ms, so this step is worth well under 1 ms; it stays only as the cheapest first user of the new levels. Step one in the viewer: `structure-back` draws the coarsest level always. It only plugs gaps
   (dark, unlit, pushed back in depth) and must not be removed (it occludes: +15 ms without it), so a
   coarse plug is enough. Estimate: 17 M -> about 4.8 M drawn (the coarsest test's share), about
   2 ms of GPU (INFERRED from the coarsest test, about 0.16 ms per million triangles).
3. Step two: perf/chunks' grid, each (chunk, group) carrying one index range per distance band (band
   edges at the instances' switch distances, quantized); per frame each chunk draws the band for its
   distance to the camera; the prepass sibling draws the same range. Estimate: `merged-map` and the
   prepass 18 -> about 9 to 11 M each, about 3 to 4 ms of GPU more at the busiest moment, about 10 ms
   in the first-play window (INFERRED by the same scale).
Gates: each step behind a `__it3dPerfToggles` switch, A/B on, off, on in one session at the audit
moments; the picture against the tour (`theater.mjs compare --video ...aquarius_tour.mp4`) for pops and
for close geometry (the stair grate the coarsest test flattened is near, so it keeps its finest band).
Not covered by the numbers: other maps (Live Fire's earlier estimate was 33 to 73% depending on
distance), shadows (their proxies keep the baked level), and what the game does at High (M 0.5 to 0.6
for architecture), which would allow more.

### 7.1 Jordan's own marks: per-object overrides (first row type built 2026-12-05)

**Built (perf/instanced-meshes, 2026-12-05): the level pin for instanced meshes.** `web/src/features/match-replay/scene3d/levelOverrides3d.ts` holds the checked-in rows (map module, then an asset category or an rtgo tag id with an optional mesh index, a level: `coarsest` or `k`, Jordan's words and the date), read by `plantBatch3d.batchPlants` where the level pick is set up: a covered node's placements draw that level everywhere and stay out of the distance pick; the batch's draw list carries it, so shadows, backs and the depth prepass draw it too. No export change (every level is exported). First row: ctf_aquarius, foliage_decorators -> coarsest (Jordan: "it should just be extremely low detail for us always"): 9,082 placements in 10 nodes over 3 (rtgo, mesh) pairs in the export, 5.06 M triangles at the finest, 1.64 M pinned. The load logs each active mark and `window.__it3dPlantBatch` lists them (`marks`, `pinnedNodes`, `pinnedPlacements`, `pinnedKept`: a marked node left as an InstancedMesh, which the pin does not reach). Not built yet: the tracked/local JSON, the other row types (cap, scale, hide, effects), the inspector's mark button.

Jordan (2026-12-04, relayed): "at a certain point I think it would be useful to go after particle
simulations that can be toned down and geometry that is extra detailed but not needed. and I might
have to go in and mark some of these things personally. like in Aquarius there are tons of plants
behind glass ... I would certainly support dumbing them down significantly."

The project draws what the game data says. An override is Jordan's own deliberate departure from it,
for frame rate, so it is explicit and per item: nothing is coarsened by a rule he did not set, every
active override is listed in the picture notes, and the default without the file is the game's own
data.

- **What an entry says.** Keyed by the game's own ids, never by our build's indices:
  - geometry: (rtgo tag id, mesh index) -> `level N` (force that LOD level everywhere), `coarsest`,
    `cap K` (never finer than level K), `scale S` (multiply its switch distances by S), or `hide`;
  - effects: effe tag id (or prt3 for one particle) -> `particles x S` (cap the live count), `rate x S`,
    or `off`.
  One line per entry, with Jordan's note (why) and the date.
- **Where it lives.** A tracked JSON per map on the build line (`internal/refdata/data/overrides/<map>.json`,
  embedded in the exe, so it ships). A local file of the same shape in the data folder
  (`<data>/overrides/<map>.json`) layers over it for trying things without a package; a mark he keeps
  gets copied into the tracked file by a session.
- **How it applies.** At load in the viewer, not at export: the step 0 export carries every coarser
  level and a per-instance table (`extras.lodBase` / `levelupLod` pieces: rtgo id, mesh, sbsp instance,
  vertex range, switch distances), so forcing or capping a level is the same choice step 2's chunk bands
  make, clamped per mesh; `hide` drops the instance's index range when the batch is built. Batching is
  unaffected (the batch is built from the chosen ranges), no map rebuild, and an edit shows on the next
  open. Effects apply in the layer's `prepareEffects` (pool sizes) and emission (rate), so the pools are
  still made at load.
- **How he picks an object without knowing its id.** The surface inspector (`surfaceProbe3d.ts`,
  `useSurfaceProbe.ts`) already reads the surface under the pointer (material, shader, hit point). With
  the step 0 table it can name the instance: the hit triangle's vertex index falls in one instance's
  range -> rtgo id and name, mesh, instances of that mesh in the map, triangles per level, the level drawn
  now. A "mark" button in that panel writes the local override. Effects: the same panel on a particle
  hit is harder (particles are not raycast); first version is a ranked list in the drawer (section 8's
  effect costs) with a toggle per effect.
- **Cost to build (INFERRED).** Inspector naming: small (one lookup on data the export already
  writes). Override file read and applied at load for geometry: medium, and it rides on step 2's band
  code (without step 2, `coarsest` and `hide` alone are small: they use step 1's coarse geometry and the
  batch's index filter). Effect caps: small to medium (pool size and rate are already parameters).
  Mark button writing the local file: small (one server route).

### 7.2 Step 0 measured, and the instanced route that replaces steps 1 and 2 (fable-fps, 2026-12-04)

**Step 0 fails on size (CONFIRMED).** perf/lod-export (every coarser level kept, baked per instance)
built Aquarius in 161 s: 1,958,521,076 bytes, 184% of today's 1,063,158,172. Images are unchanged
(405 MB); the extra 0.9 GB is geometry, because every instance's vertices are baked separately and
every coarser level repeats them (the plant `5ce3f978` alone is 4,436 baked copies). Not installed,
not shipped (fable-release-help, agreed). The branch stays as the source of the level columns.

**The route: draw repeated meshes instanced, as the game holds them.** Design head, for the builder;
everything below the line "INFERRED" is to verify in the code before building.

1. **Which meshes.** A mesh (rtgo + mesh index) goes instanced when it has at least 16 instances in
   the map; a mesh used fewer times stays baked into the merged map as today. First deliverable: the
   plants only (asset category foliage_decorators: 19 meshes, 9,139 instances, 5.36 M of 18.32 M
   triangles, section 8), everything else unchanged, so it is measurable alone.
2. **Export.** For each instanced mesh: one geometry per LOD level, in object space, once; plus an
   instance table (3x4 transform, the instance's `lod Overrides` switch distances O[k] with its scale
   already in them, its chunk cell, its rtgo/mesh identity). Its instances leave `structure`/`decor`.
   The file shrinks (5.36 M baked plant triangles become 19 meshes' levels). One BuildFormat bump.
3. **Drawing.** One `THREE.BatchedMesh` per merged-map group the plants fall in (the same grouping key
   and layered texture rows as `layeredBatch3d`), with every level of every plant mesh added as a
   geometry and every placement as an instance. WEBGL_multi_draw draws a group in one call per pass.
   three's per-frame JavaScript over instances is switched off (`perObjectFrustumCulled = false`,
   `sortObjects = false`): the GPU gets every instance, which is cheap for vertices (section 8: 17 M
   back-face triangles cost 0.6 ms).
4. **The level pick, no per-frame JavaScript.** Instances are grouped by chunk cell (perf/chunks' grid).
   Each cell has its distance band against the camera; only when the camera crosses a band edge for a
   cell does the code walk that cell's instances and `setGeometryIdAt(instance, level)` from O[k]
   (CPU work proportional to crossings, not to 9,139 instances a frame). A still camera does nothing.
   A GPU-side pick (all levels drawn, the vertex shader collapsing the wrong ones) was rejected: it
   costs one draw per level per pass, against `draw` at 11.9 ms.
5. **Draw calls it ends at (INFERRED).** About +1 to +3 multi-draw calls per pass per plant group
   (INFERRED 2 to 5 groups), so about +10 over today's 428, while the merged map loses the plant
   triangles. Fewer index bytes in the merged buffers also shorten their upload.

INFERRED, to verify before building:
- Per-instance data the merged map carries today: the probe-atlas slot is per material
  (`PlainFacts.slotOf`, `writePlainRows`); instanced plants spread across the map may need it per
  instance (an instance row, read by batch id, which BatchedMesh already uses for its matrices).
  Baked light is a world-position lookup (`bakedLightShader`; the map's vertices carry only NORMAL,
  POSITION and the game's TEXCOORD_0-2, no lightmap set), so it should follow the instance matrix
  unchanged. Tints and decals per instance: not known to exist on plants; check the rtgo instance
  record.
- Back faces (`backFaces3d`, BackSide + polygon offset + gap plug) and the depth prepass
  (`depthPrepass3d`) clone the merged meshes. For a BatchedMesh they need a sibling that shares its
  geometry and instance state (or the same BatchedMesh drawn again with an override material in that
  pass). Plants may be alpha-tested foliage, which the prepass handles differently: check their
  materials first.
- Jordan's marks (7.1) become one row per instanced mesh: `coarsest` pins the level, `hide` removes the
  instances, `cap` sets a maximum level.

Order (fable-release-help, 2026-12-04): behind the main-thread work (section 8's `act` and `draw`).

**Checked in the code before the builder starts (fable-fps, 2026-12-04, approved design).**
- three 0.170 BatchedMesh, CONFIRMED (`node_modules/three/src/objects/BatchedMesh.js`):
  `setGeometryIdAt` exists (line 950). `onBeforeRender` (line 1246) returns at once when
  `_visibilityChanged` is false and `perObjectFrustumCulled` and `sortObjects` are both off, so the
  multi-draw arrays are rebuilt only on a change. Gap: `setGeometryIdAt` does NOT set
  `_visibilityChanged`, so with culling and sorting off a level swap never reaches the draw list. Fix:
  after a cell's swaps, raise the flag once (a two-line subclass `LevelBatch` that sets it in its own
  `setGeometryIdAt`, or set it after the loop); no delete and re-add. Without `WEBGL_multi_draw`
  three falls back to one draw per instance (`WebGLBufferRenderer.renderMultiDraw`); `plainBatch3d`
  already depends on the extension, which ANGLE D3D11 has.
- Probe slot, CONFIRMED: assigned per exported material (`extras.reflectionProbe`, read onto the
  mesh at mapModel.ts:1156, carried per merged row by `layeredMerge3d` row texel GLOW_TEXEL.w). The
  export splits a material per probe region, so plants of one mesh in different regions carry
  different slots: the instanced path needs the slot per instance (an instance row read by batch id,
  beside the matrices), or it groups instances by slot (one BatchedMesh per group and slot).
- Sway, CONFIRMED: the viewer animates no foliage (no wind or sway code in scene3d). Noted: the game's
  foliage programs may sway; instancing gives back the object-space position a wind term needs.
- Plant materials (alpha cut, two-sided): NOT settled. The merged map's materials are exported
  doubleSided (the ones sampled), and `layeredMerge3d` merges glTF MASK cut materials ("foliage
  atlases"); which of the 19 plant meshes are MASK needs the instance-to-primitive map (step 0's
  `first`/`count` are vertex ranges in the shared buffer, not index ranges) or the surface probe on a
  plant. First step of the builder, before any drawing code.
- Shadows: the casters (`shadowProxy3d`, 'map-shadow', 17.15 M) are built from the merged map. The
  plants leave it, so the instanced path must cast: the same BatchedMesh with a depth material at the
  coarsest level (shadow updates are rare), or the shadow pass keeps the full count.
- Gate for the plants deliverable: paused frames identical at the audit cameras with every plant at
  level 0 (the instanced path alone changes nothing), then the level pick on with pops checked against
  the Aquarius tour; export size, load and ready time, memory; GPU scene ms and `draw` ms before and
  after.

**Every repeated mesh (perf/instanced-meshes, BuildFormat 133, cache-master, 2026-12-05; built and
unit-tested, not yet seen).** The 16+ rule now takes every category. What the plants could skip and
architecture cannot, and how the branch gives it back:
- Draw calls: the instanced nodes join the layered merge (`convertLayered`: their layered materials
  become the merged ones, each vertex's composition in `cRow`; the levels get the same `cRow` and
  `cMacro`, `mergeAttributesLike`), then one LevelBatch per merged material, family and flags
  (`batchKeyOf`), every node in it with its own levels and switch distances. Aquarius 133 export
  (scratch build, CONFIRMED from the GLB): 403 instanced nodes, 705 primitives, 12,635 placements;
  keys after the merge about 3 layered plus 7 non-layered (INFERRED from the GLB's materials: about 10
  batches; one batch per node and material would have been about 400 draws per pass).
- Export (Aquarius, `build-mesh --textures png`, 36 s): 305 MB of geometry and other buffers, from about
  658 MB before the plants went instanced (1,063 MB minus 405 MB of images, BuildFormat 127); 12.0 M
  triangles placed by instances (502 k in object space, 995 coarser level meshes), 6.5 M left merged.
- Rays (ground, reticle, camera arm, particle casts, ragdolls): one hidden mesh per non-plant placement
  sharing its node's finest geometry (one ray tree per node), under a hidden group (`instancedRays3d`).
  Plants keep no rays, as since 128. A mirrored placement's ray mesh takes the opposite side (its
  object-space winding is reversed by the export).
- Back faces: a structure batch's back is a sibling drawing the batch's own storage and picked levels
  (`backFaces3d` batchBack, `depthPrepass3d` batchedSibling). Depth prepass: the batches join it.
- Probes: a batch takes its build probe (`extras.reflectionProbe`) or the captured probe nearest its box,
  never the per-triangle split. The plant batches had no probe assignment at all before this.
- Shadows: the batch casts with three's batched depth; the level pick skips shadow renders and
  orthographic cameras (`attachLevelPick`), so a shadow update never re-picks the map.
- Export: the proxy-shell and relief-only-decal removals and the native texture choice count the
  instanced groups (each placement at its area factor).
## 8. Where Aquarius's busiest frame goes, and what reaches 60 (fable-fps, 2026-12-04 6:12-6:24 PM)

One app session, pkg93, Aquarius 139134df at 25 s (the audit's busiest window), first person
following 2533274851996701, 1x, after a full warm pass, app tree at AboveNormal, 1920x1080, pixel ratio 1.
Each row: 6 s of the page's rAF and `__it3dPerf` readings (medians) from 2 s after play, with one live
switch off, then back on; base readings at the start, middle and end. Script `budget.ps1` in fable-fps's
job folder. CONFIRMED as measured; run-to-run spread at base is GPU 26.8 / 27.2 / 29.4 ms and script
28.1 / 26.4 / 29.5 ms, so a row within about 1.5 ms of base is noise.

**Triangles, CONFIRMED by `__it3dSceneCensus`:** `merged-map` 18.12 M, `structure-back` 17.13 M,
`depth-prepass` 16.85 M (53.7 M drawn a frame; the shadow casters `map-shadow` 17.15 M are drawn only
when the shadow map updates). This is the one baseline for section 7.

**The frame is held by both sides at once:** GPU 27 ms and main thread 28 ms (fps 31 to 35). At pixel
ratio 0.5 the GPU falls to 15.7 ms and fps does not move (33.0): the main thread holds it. 60 fps needs
both under 16.6 ms.

### GPU, base about 27.8 ms (mean of the three base reads)

| Pass | GPU ms (base) | What it is |
|---|---|---|
| scene | 18.6 to 20.3 | the map, players, weapons, effects drawn into the frame (prepass included) |
| afterAo | 2.6 | the draws after the AO pass, 200 calls |
| volumetric | 1.9 | volumetric fog and light |
| ao | 1.5 | ambient occlusion |
| outlineMask | 1.1 | the team outline's mask |
| shadow | 0.4 to 0.6 | shadow map updates |
| autoExposure | 0.4 | the exposure meter |
| bloom, smaa, outlineLine, minimap | 0.2, 0.1, 0.1, 0.05 | |

### Levers, measured with the live switches (whole-frame GPU against the 27.8 ms base mean for pixel ratio and post; the pass's own time for single-pass switches, which is steadier)

| Lever | GPU saving | Picture | Note |
|---|---|---|---|
| Pixel ratio 0.8 (64% of the pixels) | -4.2 (scene 16.4) | softer; still `budget\aq-busy\still-pr-0.8.png` vs `still-pr-1.png` | Jordan's call |
| Pixel ratio 0.75 | -6.8 (scene 15.1) | softer fine texture (floor grates); `still-pr-0.75.png` | Jordan's call |
| Pixel ratio 0.5 | -12.1 (scene 11.4) | soft; main thread then holds the frame | |
| All post passes off (`postFx`) | -5.2 | loses AO, volumetric, outline, bloom, SMAA | not a lever, a bound on the post chain |
| Volumetric off | -1.9 (its pass) | loses the game's fog light | game layer: never off by default |
| AO off | -1.5 (its pass) | loses AO | game layer |
| Placed lamps' loop (uLampDims 0) | -2.1 in the scene pass | the lamps' light | measures the clustered lamp loop's cost; a cheaper loop is the lever, not lamps off. `perf/lamp-loop`: cells list only lamps whose outer cone and near window reach them (dark lamps in none), the loop skips a lamp at its first zero factor before the color, direction, gobo and lobe, a point lamp no longer reads its direction texel, and one index fetch serves four lamps; saving not yet measured |
| Light cones off | about -1 in the scene pass (near noise) | the ray cones | |
| Team outline off | -1.1 (its mask pass) | outline | |
| Depth prepass off | +0.9 in the scene pass | none | the prepass still earns its keep |
| Back faces off | -0.6 in the scene pass, 17.1 M fewer triangles | gaps show sky | **corrects section 7: step 1 (coarse back faces) is worth well under 1 ms, not 2** |
| Shadows off | -0.5 (its pass) | shadows | |
| SMAA, bloom, minimap | within noise | | |

What the numbers say about triangles (INFERRED from the rows above and section 6): 17 M back-face
triangles cost about 0.6 ms, so vertex work is cheap; the coarsest-LOD test's 6 to 7 ms came from the
FRONT surfaces drawn as millions of tiny triangles (median about 2 cm, section 4's census), which shade
in partly empty 2x2 pixel quads. So the LOD that pays is the front one (section 7, step 2), and a
coarser front level near the camera pays most per triangle. Revised estimate for step 2: about 4 ms at
the busiest moment (front and prepass carried about 6.4 of the coarsest test's 7 ms; the per-camera pick
cuts about half the front triangles).

### Main thread at the same moment, CONFIRMED (`__it3dPerf.stagesMs`, base, medians)

| Stage | ms | What |
|---|---|---|
| act | 14.7 | effects and particles: simulation, emission, their buffers |
| draw | 11.9 | three's render submission: scene walk, uniforms, about 425 draw calls, all passes |
| av | 1.8 | players placed and posed |
| cam | 0.8 | camera |
| shd, lbl | 0.2 | |
| script | 29.5 | |

### Does it reach 60?

Not with what is measured. GPU: step 2's LOD (about -4, INFERRED) plus a cheaper lamp loop (part of
-2) plus the outline mask folded into another pass (part of -1) gets from about 27.8 to about 21 ms;
pixel ratio 0.75 on top reaches about 15 to 16 ms. Main thread: 29.5 ms has to fall by 13 ms, and the
two big stages are effects (14.7) and draw submission (11.9). Effects are what Jordan named (particle
simulations to tone down, section 7.1) and the GPU particle port (perf/gpu-step1) did not lower `act`
on its own; draw submission falls with fewer draw calls and uniform uploads. INFERRED: the busiest
Aquarius moment reaches about 40 to 45 fps with LOD, the lamp loop and the per-effect costs found and
cut; 60 there needs pixel ratio 0.75 AND the main thread halved. Mid-match and quieter maps are closer
(Recharge first window 41 to 46 fps with the main thread 92% busy, section 1).

Next measurements, in order: the per-effect cost table (section 7.1 item; needs per-effect timers in
`ActionLayer3d`, not there yet), the draw stage by pass (calls and uniform uploads per pass), and step 2.

### What costs the triangles on Aquarius (Library `libtool lod ctf_aquarius -rank`, CONFIRMED)

Full ranking: Library `docs/research/lod-rank-ctf_aquarius.txt` (top 40 meshes) and
`lod-rank-ctf_aquarius-plants.txt`. Meshes have no names in the Library yet (`?`), only their rtgo id and
asset category; `dmin` is the nearest any player in the four Aquarius films gets to any instance (wu).

| Asset category | Meshes | Instances | Baked triangles | Share | At their coarsest level | Median dmin |
|---|---|---|---|---|---|---|
| architecture_unsc | 669 | 4,241 | 6.75 M | 36.9% | 1.27 M | 1.3 |
| foliage_decorators (plants) | 19 | 9,139 | 5.36 M | 29.2% | 1.68 M | 0.9 |
| props | 56 | 563 | 1.95 M | 10.6% | 0.42 M | 0.7 |
| 038043a5 (unnamed category) | 8 | 164 | 1.82 M | 9.9% | 0.21 M | 0.6 |
| f286cd55 (unnamed category) | 10 | 395 | 1.26 M | 6.9% | 0.17 M | 0.8 |
| props_small | 27 | 407 | 0.85 M | 4.6% | 0.39 M | 0.7 |
| others | 14 | 168 | 0.33 M | 1.8% | 0.08 M | |
| total | 803 | 15,077 | 18.32 M | 100% | 4.23 M | 0.9 |

Jordan's plants: 19 plant meshes, 9,139 instances, 5.36 M triangles (29% of the map). The top three
meshes on the whole map are plants and one dense prop: `5ce3f978` mesh 1, a plant, 4,436 instances x 692
triangles = 3.07 M (16.8%; levels 692 / 454 / 314 / 180, so 0.80 M at its coarsest); `bfc38c84` mesh 2
(category 038043a5), 92 x 14,948 = 1.38 M (coarsest 1,153 each, 0.11 M); `1406c289` mesh 1, a plant,
2,058 x 536 = 1.10 M. All plants at their coarsest level would cost 1.68 M, 3.7 M less. Whether these are
the plants behind glass is not known yet (no names; players come within 0.1 wu of some instance of
each, median about 1 wu, so many of them sit beside the walkways); the viewer pick in section 7.1 or a
render of `5ce3f978` settles it.

Likely big wins before Jordan marks anything (coarsest a small fraction of the bake and the object
never near a player in the films): `78fa0598` mesh 1 (22,200 -> 392 triangles, nearest 2.3 wu, median
6.1), `87dd3ea0` mesh 0 (6,943 -> 280, 1.8 / 6.8), `bb503a84` mesh 1 (3,860 -> 760, 3.1 / 6.6); these
are small totals (0.5 M together). The big totals (the plant `5ce3f978`, `bfc38c84`, `ad65ee7c`,
`24353a02`) are all near players somewhere, so their saving comes from the per-distance pick (step 2)
or from Jordan's marks, not from a "never seen up close" rule. Other maps: not ranked yet.

## 9. Repeat-open audit: what an open consults, keyed by what (cache-master, 2026-12-05)

The rule (Jordan, 2026-12-05): "the cache obviously has to be somewhat keyed on what it was built
from... we cant just have a build # key overtake all of the other map/weapon/etc keys for no
reason." A cache is keyed by its inputs and judged current by its own builder's revision; a new app
build invalidates it only when that builder changed.

Each row: the key as coded (CONFIRMED by the file:line named), and whether it hits on a repeat open
of the same match on the same build, and on a new package with unchanged inputs and builders.

| Cache | Lives at | Key and current check | Repeat open | New package, same inputs |
|---|---|---|---|---|
| Stored match document | `<match>\replay.json.gz` | top-level `schemaVersion` >= `replay.SchemaVersion` (142), `serve_recode.go:51` | hit | hit; misses only when the decoder's schema is bumped |
| Map world mesh, native | `data\maps\<module>[.high].glb` | module name; `BuildFormat` (127) in asset.extras, `serve_jobs.go` glbMapCurrent | hit | hit; misses on a BuildFormat bump |
| Map world mesh, Forge | `data\maps\forge_<sha>.glb` | sha of `forgeMeshRevision` ("flight1"), asset, version, `serve_mapmesh.go:68`; plus BuildFormat | hit | hit; misses on a forgeMeshRevision bump (bba8e997 bumped it: each Forge map rebuilds once) |
| Variant layer | `data\variant-cache\shared\<sha>.glb` (+ `.bvh`) | sha of asset, version, quality, mode filters (or the mvar's bytes with no version), `variantroutes.go` sharedVariantPath/contentVariantPath; `BuildFormat` and `VariantRevision` stamps | hit | hit |
| Variant layer copies keyed by the exe's hash | `data\variant-cache\<sha>.glb` | sha of the exe's bytes plus the inputs | (not reached) | MISS on every package by construction. REMOVED on feat/open-audit 8222aeea: since the shared cache it was only ever written for layers outside it, which no match with a map variant has. The 256 old files (about 36 GB) are Jordan's to delete (TODO) |
| KTX2 texture encodes | `<data>\<encode cache>\<2 hex>\<key>.bin` | content-addressed: source bytes, class, preset, `encodeCacheRevision` (1), `internal/texcompress/encodecache.go:24` | hit | hit |
| Ray index sidecar | `<layer>.bvh` | header `version` = `SIDECAR_FORMAT_VERSION` (1), `web/.../bvhCache.ts:169` | hit | hit |
| Weapon, armor, first-person, vehicle, icon, sound libraries | `data\weapons`, `data\first-person`, ... | presence and index completeness only; `jobModuleOutdated` has no format check for most kinds (`serve_jobs.go`), the coating libraries check their index schema | hit | hit |
| WebGL programs | WebView2's GPU program cache | the browser's own (shader source, driver, runtime) | hit | hit for unchanged shader sources (INFERRED: Chromium keys by source; a GPU-process restart stops its writes for that browser process, DRIVERS.md) |
| Weapon index in the page | page memory | none: each field fetched it for itself | MISS 10 of 11 reads (19.7 MB each, Recharge repeat open on pkg93, load report mx9qsby4-mc89zc) | same. FIXED on feat/open-audit 75257faf: one read per URL shared for 10 s |

Not a cache, noted: the replay document's weapon labels are completed per request when the document
was cooked before the registry knew a weapon (server log "weapons named at request", `added=1` on
Recharge); that is a small in-memory join each request, not a rebuild.

The 121 to 145 s first open after a build change (section 1) is gone for native maps since the
shared layers (4a696036): on pkg93 the first opens of Aquarius and Recharge were ready in 31.1 s and
53.2 s (load reports mx9p9s1q-qkq6rw, mx9pahya-lgw1i6, both labeled "first open on this build").
What still rebuilds after a package is what a builder revision bump names: Solitude's first open on
pkg93 took 155.4 s, "variant built during the load" (mx9p53xw-1pfgoj), from forge-light-fields'
forgeMeshRevision bump. The label "first open on this build" is keyed by the exe's write time
(`buildStamp`) and only names the open; it invalidates nothing.

The check from now on: every load report lists `workRedone` (everything rebuilt, re-decoded or
fetched again since the previous report, each with its reason; `theater.mjs loads <id>`), the
server log's start line and every report's system block name the build (version, commit, exe hash,
the IT3D_ switches), and tools/soak.ps1 fails a repeat open of a map that redid any work (exit 6).
Bar: a repeat open prints `work redone: none`.

Seen on pkg93, one repeat open (Recharge 9220185c, 17:36, 36 s to ready), from its server log and
load report: no server-side rebuild of any kind; the page fetched `/api/weapons` 11 times and one
4.3 MB effect sprite (fx-fe7d996e.png) twice. Also seen: `/api/builds`, a 72-byte answer, took
0.66 to 2.66 s seven times during that load and about 1 ms idle (server-side handler time, so a lock
wait; INFERRED to be the build runner's mutex held while another caller's ready or outdated check
reads files; not found, open in TODO).

## 10. Warm open: where the time goes (cache-master, 2026-12-04)

From the load reports of the 32 warm opens since pkg93 (ready, not a first open on the build nor the session's
first load; Solitude 13, Aquarius 7, Recharge 7, Streets 4, Live Fire 1), with rebuilds now keyed by their inputs
(section 9). Ready at a median 29.4 s. The app's own timed steps (`client.steps`), seconds per open:

| Step | Mean | Median | p90 | What it is |
|---|---|---|---|---|
| warmup | 10.8 | 7.9 | 27.5 | compile, render passes, one presented frame; inside: warmup-compile 3.6 / 0.01 / 17.0, render passes 2.1, compile start 1.1 |
| variant:capture-compile | 5.5 | 1.0 | 21.4 | the variant layer's program compile; a long tail |
| gate-idle-2 | 4.7 | 3.3 | 10.5 | waits for what the first frame's pose requested (the held first-person rig and its paint, fp-paint 2.9 / 0.8 / 6.9) |
| map:load | 3.8 | 3.1 | 8.9 | the map GLB's fetch and parse |
| gate-idle-1 | 2.2 | 2.2 | 3.9 | waits for the models (weapons, armor, arms) |
| variant:attach, map:attach, variant:materials, variant:layered, map:capture-compile, lit-models, test-render | 1.4-2.1 each | | | |

The critical path is sequential: gate-idle-1, then test-render (the first frame's pose, which only then requests
the first-person rig), then gate-idle-2, then the warmup. First two cuts (perf/load-cuts, cache-master's builder,
expected, not measured): (1) the first frame's requests go out with the other models, so gate-idle-2 overlaps
gate-idle-1; (2) a background compile of what is already attached starts while the gates wait, so the warmup's
compile finds most programs linked. Next candidates: the compile tails (warmup-compile and capture-compile p90 17
and 21 s, on opens whose programs the driver had not cached) and map:load.
## 11. Main thread after the prt3 GPU work: where it goes now, and the uniform-array cache (fable-fps, 2026-12-05 3:40-4:40 AM)

Build: Batch F (pkgF, d55b5df4), app tree at AboveNormal, 1920x1080, pixel ratio 1, 1st person.
Sources: `__it3dPerf` reads with `__it3dPerfOn` (script `perfread.ps1` in fable-fps's job folder), two 8 s
CPU profiles (`lf-live.cpuprofile`, `aq-cache.cpuprofile`, same folder, analyzed with `profan.mjs`), a 2 s
count of every GL uniform call by uniform name (`unicount.js`), `theater.mjs effects`.

**Live Fire 84057a7d, playing (Jordan's own viewing), CONFIRMED:** 41 to 56 fps; script 17 to 21 ms, of it
draw 13 to 17, act (effects) 1.3 to 1.6, av 1.6 to 2.5; GPU 17 to 23 ms. Per pass, main thread: scene 4 to
8 ms, afterAo 3.7 to 4.6 ms (60 to 90 calls, GPU under 1.5 ms there). Effects are no longer the main-thread
cost here (section 8's act 14.7 was Aquarius on pkg93, before the prt3 GPU slices).

**Aquarius 139134df busiest (25 to 29 s), CONFIRMED:** playing 28 to 34 fps, GPU 28 to 34 ms, script 21 to 30
ms (act 2 to 4, draw 15 to 24). Paused at 28.9 s: GPU 36 to 39 ms, fps 26. **The busiest Aquarius moment is
GPU-bound now**; its main-thread timings are noisy because they absorb command-buffer stalls.

**Profile, Live Fire (8 s, 37 fps under the profiler), inclusive:** the render 90%; three's setProgram 27.5%,
of it the uniform upload 17.8%; renderBufferDirect self 4.1%; scene walk (projectObject) 3.7% self;
updateMatrixWorld about 3%; texture unit binds 3.8%.

**Cause of the upload cost, CONFIRMED by counting GL calls:** three re-uploads every uniform of a material on
each material switch and keeps a same-value check only for single values (`SingleUniform`), never for arrays
(`PureArrayUniform` flattens and sends the whole array on every call). Live Fire, 2,648 uniform calls and
about 245,000 floats a frame: `uProbeTiles` / `uProbeParams` / `uProbePlaces` 136 times each at 432 floats,
`uBaked` 166 times at 256, `uLayer`, `uPaint`, the hero light arrays.

**Lever: `arrayUniformCache3d` (179c2916, 1c1e408e; Batch G).** Each program's array uniform skips the upload
when the value is what that program last received: the probe tables and `uBaked` by identity and a version
their owner bumps on every write, every other array by an element check against a float64 copy (a float32
copy rounded 1/atlasWidth and never matched: the first live try skipped only the integer tables). Applied
live on Jordan's app, Live Fire paused at 457.7 s, three reads each, CONFIRMED: uniform calls 2,648 to 1,371
a frame, scene-pass CPU 12.3 to 9.8 ms, draw 17.4 to 15.5, script 20.2 to 18.1. That frame's fps did not move
(48 to 50): its GPU is 20 to 21 ms. Aquarius paused: script 19 to 23 against 25 to 36 base, draw within
noise. The element check on the probe tables cost about 1 ms a frame on Aquarius (the live port's setter was
5.8% of the profile), hence the version path for them.

**Effects on Aquarius's busiest window (22 to 32 s, `theater.mjs effects`), CONFIRMED:** Flights 4.9 ms a
frame (inside it: the grenade sparks' surface warm-up `warmCast`, 6.3% of the profile, and the grenade
detonation generators' CPU simulation, 9%); ShotEffects impact 61b3e97b 1.2 ms (34 plays a frame);
game-grenade-generator 4a31718a 0.8 ms. HUD: the shield bar's canvas repaint 6.5% of the profile while the
shield recharges (about 3 ms a repainted frame; Batch G's fix/shield-color adds two full-view canvas uploads
to each repaint, to be read on G).

**What 60 needs (INFERRED from the numbers above):** Live Fire: GPU -4 ms (cache-master's instanced route and
distance LOD, the lamp loop, pixel ratio 0.8 to 0.75 is Jordan's call) and the main thread -2 to -3 ms after
the cache (fewer draws and material switches, the same instanced route; the shield repaint; the warm-up's
budget). Aquarius's busiest moment: the GPU must roughly halve (33 to 16 ms); LOD, the lamp loop and pixel ratio
0.75 together reach about 20 ms (about 50 fps); 60 there also needs the scene pass's fragment cost cut.

### 11.1 Batches G to N on the app (fable-fps, 2026-12-05 4:30 AM to 5:10 AM)

Same reads as above (`perfread.ps1`, `theater.mjs effects`, CPU profiles), app tree AboveNormal. CONFIRMED unless marked.

- **Uniform cache, built (G):** Live Fire uniform calls 1,144 a frame; the probe tables and `uBaked` no longer upload per draw.
- **Shield bar during a recharge** (Live Fire 84057a7d, the followed player, 158 to 166 s): on G the bar's CPU rasterize was 41.8% of the main thread (16 fps); I (GPU raster, sync readback) 12.2% but recharge frames 42 to 47 ms from the readPixels stall; K (async readback) recharge frames 24 to 29 ms, the same as frames with no recharge (27 to 29 ms). The paint's canvas work is still 15% of the main thread in a recharge (later lever).
- **Flights layer** (Aquarius 139134df, 22 to 32 s): F 4.9 ms a frame; K 7.7 (world sized but never posted to the caster's worker); M 1.7 ms with the world in the worker (cube builds on the main thread 823 to 1).
- **Instanced meshes:** H (first try) drew every instanced node and level alone, scene pass 1,385 draws, and put up the 16-texture-unit banner: reverted. J/L: 24 batches, 701 nodes, levels picked, scene pass about 313 to 384 draws, no banner. Playing at Aquarius 25 to 29 s the GPU and fps overlap G's within noise (G 28 to 34 ms / 28 to 34 fps; L 29.5 to 35.6 / 18 to 29). A "4 ms worse at 28.9 s paused" reading was wrong: G's paused reads were at about 35 s, not 28.9. N adds Jordan's Aquarius plant mark (9,082 placements at their coarsest).
- **Lamp loop (L, Aquarius 28.9 s paused, two rounds):** uLampDims 0 takes the scene pass from 31.5 to 29.6 ms, about 2 ms, as in section 8: perf/lamp-loop did not shrink it.
- **Where the GPU goes now (INFERRED, nearby frames):** the scene pass costs more per triangle than on pkg93: section 8 had about 52 M scene triangles at 18.6 to 20.3 ms; L at 28.9 s draws 35.2 M at 31.3 ms. Map off takes the scene pass to about 2.5 ms (from 19.5 at a 14 s frame), so the map's shading is the cost, not its geometry. Next: split the map shader's terms (probe volumes read about 2.7 ms, noisy; AO-on-indirect, placed-light terms, fog) on one paused frame with the same seek path.
- **Measurement rule learned:** a paused comparison across builds needs the same seek path (seek to the time, then pause), and a frame with an effect in view (a grenade fire at 28.9 s after one seek path) is not comparable to one without.

## 12. The map's shading split by term (hindsight-opus, 2026-12-16)

Build: main 0d265bbe (the `mapTerms3d` knobs), Jordan's app, 1920x1080, pixel ratio 1, Aquarius
139134df seeked to 28.9 s then paused (29.18 s, frame 884), `__it3dPerfOn`. Each row: one knob off,
70 woken frames, the median of the last 45 of `__it3dPerf.passes.scene.gpuMs`, then the knob back on;
two runs of the same script (scratchpad `terms.js`, not checked in). Flipping every knob linked nothing
(`theater.mjs links`: 0 while shown). CONFIRMED as measured.

| Knob off | Scene pass GPU ms, run 1 / run 2 | Against base (about 24.4) |
|---|---|---|
| none (base, four reads per run) | 25.1, 24.3, 25.1, 21.4 / 23.5, 24.3, 23.9, 21.8 | |
| `map` (the whole map) | 5.1 / 5.3 | -19 |
| `mapFlat` (constant color after the alpha cut) | 13.9 / 14.6 | -10 |
| `mapLamps` (clustered lamp loop) | 18.9 / 19.5 | -5 |
| `mapBaked` (baked indirect light) | 21.5 / 21.4 | -3 |
| `mapLayers` (base layer only) | 22.3 / 21.8 | -2.3 |
| `mapDetail` (flat normals, no detail) | 21.2 / 24.0 | -3 / 0, unsettled |
| `probeVolumes` | 24.3 / 23.5 | within noise |
| `mapShadowSample`, `mapFog` | 24.1 to 24.5 | within noise |

What it says: of the map's about 19 ms, about 10 ms is shading and about 9.5 ms stays with no shading
at all (the dense front surfaces' raster, partly empty 2x2 quads, the depth prepass and back faces,
the alpha cut). The lamp loop is the largest shading term, 2.5 times section 11.1's 2 ms. Shadows, fog
and probe volumes cost nothing measurable here. The last base of each run, read after `map` went off
and on, is about 2.5 ms lower than the others, both times: not explained (TODO).

For the API question (WebGPU or native D3D12): none of these terms gets cheaper by changing the API
(INFERRED: the same fragment work on the same GPU). The 9.5 ms with flat shading is where a different
architecture could matter (a visibility buffer, or GPU culling of the dense surfaces), which WebGL2
limits and WebGPU or D3D12 would allow.

## 13. WebGPU against WebGL in the app's WebView2: the lab (hindsight-opus, 2026-12-16)

Build: main 19a1d659, Jordan's app, `theater.mjs lab <match> --renderer both --seconds 10`
(`web/src/lab/webgpuLab.ts`). The lab loads the match's map through the viewer's own loader, converts
every geometry to float32 position / normal / uv, rebuilds BatchedMesh draws as plain and instanced
meshes (no viewer batching, so many more draws than the viewer's 300 to 430), and draws them unlit
with no textures (three r170's WebGPU backend cannot upload BC7/BC5, and the merged surfaces carry no
normal attribute), on a fixed orbit. Both renderers draw the same scene. CONFIRMED as measured, one run.

WebGPU is exposed in WebView2 158 on Jordan's PC: backend WebGPU, adapter nvidia / lovelace.

| Map | Renderer | Draws | Triangles | Compile | Frames in 10 s | `render` CPU ms median / p90 | Frame ms median / p90 |
|---|---|---|---|---|---|---|---|
| Recharge 9220185c | WebGL2 | 3,796 | 10.6 M | 1.6 s | 979 | 0.8 / 13.8 | 8.4 / 16.7 |
| Recharge | WebGPU (three r170) | 3,842 | 10.8 M | 2.2 s | 791 | 1.3 / 25.3 | 8.4 / 25.0 |
| Aquarius 139134df | WebGL2 | 7,991 | 32.2 M | 0.1 s | 316 | 31.3 / 34.5 | 33.3 / 33.5 |
| Aquarius | WebGPU (three r170) | 8,121 | 38.6 M | 2.6 s | 1 | 63.1 (one frame) | none |

WebGPU's `render` time is the synchronous part of `renderAsync`. Its GPU timestamps (0.4 ms median on
Recharge against WebGL's own timer) are not trusted. On Aquarius the WebGPU run drew one frame in 10 s
and no error was raised; why it stalled is not known.

What it says: through three r170's WebGPURenderer, our scene's submission is slower than WebGL, not
faster (Recharge 1.6x the median and 1.8x the p90), and at Aquarius's draw count it stalls. INFERRED:
three's per-draw work in its WebGPU renderer (render objects, node materials, bind group bookkeeping)
outweighs what the API saves, at this three version. The porting gaps met on the way, each a real
port's work: 3-wide 8-bit vertex attributes (WebGPU needs 4-byte strides), 8-bit indices, BC7/BC5
textures unsupported by r170's WebGPU backend, two copies of three when `three/webgpu` sits beside
`three`. Not measured: a newer three (its WebGPU renderer has changed since r170), and a hand-written
WebGPU renderer with render bundles.

## 14. The map's flat bound is triangle count; the lamp loop's atlas reads (hindsight-opus, 2026-12-16)

Build: main 6073d2d3 (the lamp atlas read without an integer divide, `mapCut` knob,
`window.__it3dLampGrid`), the app on Jordan's PC at AboveNormal priority, 1920x1080, Aquarius 139134df
paused at 29.54 s (frame 895), `__it3dPerfOn`. Each row: knobs set, 70 woken frames, the median of the
last 45 `passes.scene.gpuMs`, knobs back. Second of two runs (the first drifted 21 to 18.6 ms); its
base held 20.6 to 20.8 ms until a `map` off/on. CONFIRMED as measured.

| Knobs off | Scene pass GPU ms | Against base 20.7 |
|---|---|---|
| `mapLamps` | 17.50 | -3.25 |
| `mapFlat` | 13.02 | -7.7 (shading) |
| `mapFlat` + `mapCut` | 12.06 | -1 more (the alpha cut) |
| `mapFlat` + `depthPrepass` | 9.01 | -4 more |
| `mapFlat` + `backFaces` | 8.89 | -4.1 more |
| `mapFlat` + `mapCut` + `depthPrepass` + `backFaces` | 7.06 | |
| `depthPrepass` (full shading) | 19.29 | -1.5: the prepass costs more than it saves |
| `backFaces` (full shading) | 17.24 | -3.5 |
| `map` | 3.60 | -17.1 |
| pixel ratio 0.5 / 0.5 with `map` off | 11.92 / 3.71 | the map 8.2 ms at a quarter of the pixels |
| pixel ratio 0.25 / 0.25 with `map` off | 10.23 / 3.84 | the map 6.4 ms at a sixteenth |

Triangles (`passes.scene.triangles`): 34.6 M in 217 calls: the map's front faces 11.7 M, the depth
prepass 10.8 M, the back faces 10.8 M, everything else 1.1 M. The map's 1,373 source meshes are merged
into 7 meshes (`__it3dLayersMerge`), each with a bounding sphere over the whole map, so frustum culling
drops none of them.

The camera moved to one spot (Halo 1.25, 8.5, 6.4) and pointed three ways, the same reads:

| View | base | `mapFlat` off | `map` off |
|---|---|---|---|
| Horizontal | 17.25 | 11.53 | 3.62 |
| Up (sky, some structure overhead) | 11.49 | 7.85 | 1.00 |
| Down at the floor | 15.18 | 8.46 | 1.74 |

What it says: about 6.5 to 7 ms of the map's cost is vertex work on its 33 M triangles, paid whatever
is on screen (down at a bare floor, the unshaded map still costs 6.7 ms). That is most of section 12's
9.5 ms flat bound. The lever is culling: the merged meshes split into spatial chunks so the frustum
drops the triangles behind the camera, in all three passes and the shadow passes (INFERRED gain:
the share of the map outside a 70 to 90 degree frustum). Second: the back faces redraw the whole map
to plug gaps (3.5 ms), and the prepass now costs more than it saves (1.5 ms).

Lamp grid (`__it3dLampGrid`): 462 lamps, 2 m cells, 4,873 lit cells of 16,320, 4.05 lamps per lit cell,
at most 25, none dropped; 66 lamps with a static shadow, read as 6 taps x 4 atlas texels each. The
lamp term read -5 ms in section 12 (main 0d265bbe, frame 884) and -3.25 ms here (frame 895): INFERRED
that the atlas read without an integer divide saved about 1.5 to 2 ms, not shown on one frame and one
build.

The scene pass reading 2.5 to 3 ms lower after `map` goes off and on (section 12) did not hold: the
same base read 20.8 ms again a minute later with all 34.6 M triangles drawn. A transient, not a state
the viewer can keep.

## 15. Spatial chunks and the lamp taps, measured (hindsight-opus, 2026-12-17)

Build: main b6c3163e plus branch `worktree-agent-aafcf75f492e23048` (32d01929: the 7 merged map meshes
and the back-face meshes split into at most 24 spatial chunks each, `spatialChunks3d.ts`; 62 chunks on
Aquarius), the app at AboveNormal, Aquarius 139134df paused at 29.49 s (frame 894, the first-person
follow view of section 14, inside Blue Base). CONFIRMED as measured.

Triangles in the scene pass, before (section 14) and with the chunks:

| View | Before | Chunks | Scene GPU ms before / chunks |
|---|---|---|---|
| The paused first-person view | 34.55 M, 217 calls | 34.55 M, 322 calls | about 20.7 / 19.1 to 22.0 (noise) |
| Free camera horizontal (Halo 1.25, 8.5, 6.4 toward +x) | 34.2 M | 25.8 M | 17.25, 15.48 / 14.56, 13.30 |
| Free camera up | 33.7 M | 21.0 M | 11.49 / 9.82 |

From inside a room the frustum still crosses most of the coarse chunks, so the view that matters drew
every triangle while the chunks added about 100 draws (scene CPU 4.2 to about 5 ms). The branch is not
merged. What would cut the first-person view's triangles is visibility: almost all of the map is behind
the walls of the room the camera is in.

Knobs in alternating pairs (base, knob off, knob back; four pairs each, median of the off minus on):

| Knob | Deltas, ms | Median |
|---|---|---|
| `mapLamps` | -1.86 -1.48 -1.60 -0.66 | -1.5 |
| `mapLampShadows` | -0.29 -0.71 0.34 -0.72 | -0.3 |
| `mapLampGobos` | -0.32 0.07 -0.59 0.61 | 0.1 |
| `depthPrepass` | -1.87 -1.16 -0.62 -0.43 | -0.6 |
| `backFaces` | -1.03 -2.26 -0.56 -1.14 | -1.0 |

The lamp loop is about 1.5 ms at this view on this build (section 12 read 5 ms on main 0d265bbe at frame
884; the atlas read without an integer divide is the change between, INFERRED to be most of the
difference). The lamp shadow and gobo taps cost little: replacing them is not worth it. Unpaired reads
this session swung 19 to 22 ms on the same paused frame; paired reads are the ones to trust.

## 16. Fewer map triangles from the game's own levels (hindsight-opus, 2026-12-17)

Aquarius 139134df, the app at its defaults, paused at 28.9 s (the first-person view of sections 14-15).
Triangles are exact; the scene GPU is three reads of 40 frames each and only good to about 1 ms
across loads. `libtool lod ctf_aquarius -rank`: the bake is 18.3 M finest triangles (4.2 M at every
mesh's coarsest): foliage 5.3 M (Jordan's coarsest mark), meshes placed 16+ times (instanced, the
game's distance pick) 6.5 M, meshes placed fewer times (baked at the finest into the merged map) about
6.5 M. CONFIRMED as measured.

| Build / rows | Scene triangles | Scene GPU ms |
|---|---|---|
| main c726aedd | 34.56 M | 23.84, 23.71, 23.32 |
| main + trial rows: 8 heaviest instanced meshes at coarsest (`bfc38c84`, `ad65ee7c`, `24353a02`, `6602cb8a`, `61d6d83d`, `962b2b4d`, `7d38b5ff`, `db7458a1`) | 30.35 M | 22.01, 23.09, 22.64 |
| branch `worktree-agent-ac6a5421cacdc035f` (ead28f6d: a mesh under 16 placements with 4,000+ finest triangles and a coarser level goes instanced; BuildFormat 157) | 30.19 M | 21.62, 22.73, 23.18 |

The export change moved 451 of the 1,373 merged source meshes out (922 left); 28 instanced nodes are
kept at their finest because their layered material has its own texture list and a level batch needs
two more texture units (`plantBatch3d.ts:402`, `layerBatch3d.ts:131-134`). The 8 pins cut 4.2 M and the
export change 4.4 M: each about 1 ms. The export change was then seen against the Aquarius tour film (`theater.mjs compare --video aquarius_tour.mp4`, match
43cbb810, video 15, 40, 65 and 90 s, the film 0.68 s earlier): every distant object drawn in place, no hole or gap;
the differences are the lighting and material tone already open. Merged to main. The pins stay Jordan's call (the
trial rows were cleared).

## 17. With culling on, the main thread holds the frame: what the draw stage is made of (hindsight-opus, 2026-12-18)

Build: main cf16f3ea9 (hidden-map culling on by default), dist package, launched fresh at AboveNormal (whole tree),
look settings at their defaults, 1920x1080 view, pixel ratio 1. Live Fire Ranked Oddball 343ac86b, first open of
that match on the build (ready in 222 s), first viewing, first person following the first fight's top killer, film 30 to 45 s (the first
fight). Other load on the PC: about 25% of 20 cores from other sessions (two C++ compiles, node, eight Library
decode agents at BelowNormal); the busy sessions were asked to hold builds and tests and did. CONFIRMED as measured.

**The frame.** Playing, profiler off (`__it3dPerf`): 28 to 32 fps; script 27 to 31 ms, of it `draw` 20 to 21, `av`
2 to 5, `act` 2 to 4; GPU 20 to 22 ms (scene 12.5, ao 2.4, shadow 2.3, autoExposure 1.7, bloom 0.9, outlineLine
0.7, smaa 0.3). Both sides are over the 16.6 ms budget; the main thread is the larger. Per pass, main thread: scene
10 to 11 ms (347 calls), afterAo 2.9 (92), autoExposure 2.0 (no draws; its readback), shadow 1.9 (35), outlineMask
1.1 (21). `theater.mjs draws`: 452 draws over 13 passes. GL calls counted on the context prototype (60 frames):
5,289 a frame, of them bindTexture 1,284, activeTexture 1,201, uniformMatrix4fv 557, uniform3f 469, uniform1f 254,
uniform4fv 199; about 24,000 uniform floats a frame.

**The profile** (`theater.mjs profile 10`, 23 fps under the profiler, main thread 85% busy; minified names read
from the bundle text at each position, scratch `profname.mjs` and `profline.mjs`): three's WebGLRenderer
(setProgram `nt` 25% inclusive and 7.7% self, `renderBufferDirect` 33% inclusive, `projectObject` 6.4%, the render
lists) and three's core math (`updateMatrixWorld`, `multiplyMatrices`) and uniform setters together about 44% of
the samples as self time; native time (GL calls into the command buffer, GC) 14 to 19%; our own code about 25%
(effects `update` 10.6% inclusive, `placeAvatars` 6.3%, the after-AO walk 2.4% self, React 4%).

**One plain material for every draw** (`scene.overrideMaterial` = one MeshBasicMaterial, alternating 3.5 s
windows while playing, scratch `override.js`; the two settled pairs):

| Materials | fps | script ms | draw ms | scene pass CPU ms, calls | GPU ms |
|---|---|---|---|---|---|
| normal | 31.6, 29.8 | 27.1, 27.0 | 20.5, 20.2 | 11.2, 11.3 (355, 362) | 21.4, 22.8 |
| one plain material | 43.6 | 19.4 | 13.3 | 7.1 (352) | 17.1 |

What it says:
- About 7 ms of `draw` is our materials' state: their uniforms and texture binds on each material switch.
- The other 13 ms remains with a trivial material, the same draws and the same 13 passes. A first reading
  called that three's per-render structure (13 scene walks over 13,088 objects, 11,008 hidden, 3,104 bones,
  `__it3dWalkCensus`). The profile's scene-pass subtree corrects it: projectObject is 14% of the pass, three's
  `setProgram` 51% (its own checks 15%, uniform setValue loops about 20 to 25%, texture units and binds about
  15%), VAO setup 7.6%, the shadow map render inside the pass 11%. A plain material still pays most of
  setProgram's checks, texture and VAO work, so the per-draw path is the cost either way.
- Per-draw timing (`renderBufferDirect` wrapped live for 60 frames, the same moment, scratch `drawtime.js`):
  694 calls and 13.6 ms a frame, 19.5 us a call. No family dominates: plain map meshes with
  MeshStandardMaterial 77 draws, 2.33 ms (30 us each); lit materials generally 20 to 37 us a draw, basic and
  shader materials 5 to 14 us. The lever is a cheaper per-draw path for every draw, not one family.
- WebGL is not the limit at this draw count. The lab (section 13) drew 3,796 plain draws through the same three
  and WebView2 at a 0.8 ms median `render`; here about 450 draws cost 13 ms with a plain material. The per-draw
  cost comes from how three's renderer is used, 13 times a frame over a 13,000-object scene.
- On the GPU, the plain material took 4 to 5 ms off; the rest is geometry and the post chain, about 8 ms of fixed
  passes at 1080p (AO, shadow, the exposure meter, bloom, outline).
- The switch linked two programs inside draws (451 ms of freeze): that was the test's own new material, not a
  product bug.

**Correction to the reading in section 13.** That lab measured three r170's WebGPURenderer, which was slower than
its WebGL renderer, and the API question was then set aside. It answered whether three's WebGPU renderer is
faster. It did not test whether a renderer that keeps its draw lists between frames, which WebGPU's render bundles
and uniform buffers allow, is faster.

## 18. Trimming three's per-draw path, and the floor of a lean WebGL draw (hindsight-opus, 2026-12-18 to 12-19)

Same match, moment and settings as section 17 (Live Fire 343ac86b, 30 s, first person, AboveNormal); per-draw
times from `renderBufferDirect` wrapped live (scratch `drawtime.js`), which held to about 1 us across windows of
one session and drifted 20 to 30% between sessions (warm-up, other load). CONFIRMED as measured.

| Change (branch, local, not merged) | What it skips | Map draws (MeshStandardMaterial, plain Mesh), us a draw | Picture |
|---|---|---|---|
| `fastDraw` (perf/fast-draw 165f260a9): our own per-draw path for plain opaque MeshStandardMaterial draws, three's checks re-done, its VAO bound directly, the material upload through three's own `WebGLUniforms.upload` | setProgram's checks, VAO setup, camera and light walks | 32.1 / 31.8 off, 29.9 / 29.3 on (55 draws a frame taken); all draws 15.3 to 13.4 ms a frame (two pairs, order effect not excluded) | PSNR 99.6 dB on against off (two shots off: 75.6 dB) |
| `frameUniforms` (perf/frame-uniforms dfa03b91d): 26 shared light terms in one std140 block, removed from three's lists (154 shaders rewritten) | 26 of 72 to 116 entries a lit material uploads | not separable from session spread (20 to 22 us off, 27 us on, with unaffected families 25% slower in that session too) | PSNR 54.4 dB across two loads (TAA history differs; not settled) |

Three's material upload alone, in a tight loop on two real map materials that share a program
(`uploadbench.js`): 4.1 to 9.6 us per upload for 72 to 93 entries (3 to 16 samplers); only the entries whose
uniform object differs between the two materials (19 to 40): 2.3 to 7.5 us; samplers alone 0.3 to 1.9 us. So the
upload is a quarter to a third of a lit draw's 20 to 30 us, and the checks and VAO about a tenth. The rest is
spread: our diagnostic wrappers on `renderBufferDirect` and the GL calls (`firstDraws3d`, `lateLinks3d`, the
array uniform cache) about 20% of the scene pass's CPU in section 17's profile, and three walking its object
graph for each draw (property lookups per material, texture, geometry and program, cold in the CPU cache in a
real frame, warm in the tight loop). No single part is large enough to cut.

**The floor** (`leanfloor.js`, the app's own context, our GL wrappers still in place): a draw that switches
program every 4th draw, binds a VAO, 8 textures and a uniform-buffer range, sets 3 mat4 uniforms and draws costs
2.1 to 7.6 us of main thread (rising with the count: 700 draws 1.5 to 5 ms, 3,000 draws 22.8 ms). Against three's
about 20 us average over 700 calls (13.6 ms), a renderer that resolves each draw's GL state at load and issues only
the GL calls leaves about 8 to 12 ms of the draw stage on the table at this draw count (INFERRED from the floor;
not built). WebGL's own cost per GL call (about 0.2 to 0.5 us through the command buffer) bounds it; WebGPU's
render bundles record the static draws once and replay them with no per-draw script.

## 19. The decision: a retained renderer of our own (2026-12-19)

From sections 17 and 18, Jordan chose plan A: our own retained draw lists on WebGL, reusing three's compiled
programs, with three drawing whatever is not moved yet; WebGPU (plan B) to follow. The design, the pieces, their
measurements and the next steps are in [RETAINED-RENDERER.md](RETAINED-RENDERER.md).
