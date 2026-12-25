# Drivers and runtimes

Which GPU drivers and WebView2 runtimes Installation 08 has been measured on, and what each did.
Jordan, 2026-12-04: "so we need to keep track of what driver versions are the targets for people
using the app here."

Only measured results go in the tables. A row is added from a load report or a freeze record that
names its GPU, driver and WebView2 version (every report carries them from broadcast 31460c9a on,
see "Where the numbers come from").

## Measured

| Vendor | Driver | Windows driver string | WebView2 runtime | GPU | Result | Evidence | Date |
|---|---|---|---|---|---|---|---|
| NVIDIA | 610.88 | 32.0.16.1088 | 140.0.3485.54 | RTX 4080 16 GB | Usable but slow. Ready 52-57 s; freezes of 11.8 and 8.8 s after ready (post-ready shader work on one core). GPU-process hang present. | Ready times: TODO 50480e55 (cache-master). Freezes: cache-master's pkg52 Solitude fresh-launch first open, 30 s untouched from ready (11.8 s at ready, 8.8 s at 0:39, 1.2 s in the countdown; 13.5 s on another launch), TODO on onyx/perf/first-draw e28df9db, CONFIRMED. | to 2026-12-04 03:32 |
| NVIDIA | 610.88 | 32.0.16.1088 | 158.0.4370.61 | RTX 4080 16 GB | Poor. First launch on the new runtime FAILED: the warm-up stalled 701.5 s at "compiling shaders 7715/7820" and the load gave up. Second launch ready after 172 s, freezes 22.4 and 44.2 s during the countdown; the driver ran about one core for 139 of 179 s. | TODO 50480e55 (cache-master; loads mx8wsky7-ylujik) | 2026-12-04 03:32-03:50 |
| NVIDIA | 610.88 | 32.0.16.1088 | 159.0.4402.78 | RTX 3090 24 GB | Draws wrong at times. The score bar's see-through canvas came up solid black over the 3D view on two first opens, in whole 8 x 8 pixel tiles, until its next repaint. Black slabs on map surfaces were also seen on this machine on some first opens (link to the driver INFERRED). | TODO "The whole 3D view black" and "Black rectangle on a Fortress rooftop" | 2026-12-24 |
| NVIDIA | 621.47 | 32.0.16.2147 | 158.0.4370.61 | RTX 4080 16 GB | Current target, and the only good version measured so far. First launch after the update ready 135 s with one 0.3 s freeze, second launch 57 s with none; shader work spread over 4-8 cores, freezes after ready under 1 s (Aquarius first open: 0.56 s and 0.9 s). GPU-process hang still present: soaks pkg68 1 in 6 opens, pkg76 1 in 10, pkg85 0 in 12, pkg85 timed 0 in 12 (2 in 22, then 0 in 29; Threaded optimization: Auto, global, changed 2026-12-04 at a time not recorded, before about 5 PM, so those soaks ran on "On or Auto, unknown" and every soak from now on Auto; PERFORMANCE.md soak table); 4 on 2026-12-04 in all, each a reload behind the recovery cover (48.8 s with the browser-process relaunch, d133f143). | TODO "GPU-process hang during play"; Crashpad dumps 0e91f931, 9dc85297, bc07f5ef, eafd96f3 | 2026-12-04 |
| NVIDIA | 621.47 | 32.0.16.2147 | not recorded | RTX 3090 24 GB | Draws right so far. The three matches that came up black on this machine on 610.88 were opened again after the update: nine pictures, none black, no slabs (one round). | 2026-12-24, `docs/TODO.md`, the black rectangle entry. |
| AMD | unchecked | | | | Never measured. | | |
| Intel | unchecked | | | | Never measured. | | |

The GPU-process hang: the GPU main thread waits in the NVIDIA user-mode driver (nvwgf2umx) under
D3D11 Flush, a driver worker thread runs, the others wait on one lock; Chromium's watchdog kills the
GPU process after about 90 s. No Windows driver reset is logged. Not yet tried: NVIDIA Control Panel
"Threaded optimization" Off or Auto for msedgewebview2 (Jordan's setting).

## The cutoff

621.47 is the recommended minimum because it is the only version measured good. Versions between 610.88 and 621.47 have not been measured: they may be fine, and the line is shown for them anyway. The loading screen line (broadcast 31460c9a, seen live on pkg87 with a faked 610.88) shows only when the machine's NVIDIA driver is older than 621.47 (Windows driver string below 32.0.16.2147): nothing on 621.47 or newer, on AMD or Intel (unchecked, so nothing is said), or when the version cannot be read (Jordan 2026-12-04: "just do the softer loading screen line for now. only if the user has an older version.").

A new WebView2 runtime compiles every shader cold on its first load (610.88 + 158's first launch failed that way). WebView2 updates itself on users' PCs, so a user's first open after a runtime update can be slow whatever the driver.

## Other ANGLE backends tried (same PC, 621.47)

| Backend | Result | Evidence | Date |
|---|---|---|---|
| D3D11 (default) | In use. | | |
| d3d11on12 | Rejected: Aquarius 23 fps with the GPU at 97-100%, loads 3-5 times slower. | cache-master, TODO | 2026-12-04 |
| Vulkan | Rejected: draws wrong. | TODO | 2026-12-04 |
| OpenGL | Ignored by WebView2 (the flag has no effect). | TODO | 2026-12-04 |

## Where the numbers come from

- The driver: `nvidia-smi --query-gpu=name,driver_version --format=csv,noheader`, or the display
  adapter's DriverVersion in Device Manager or the registry. NVIDIA's Windows string ends in the
  marketing version: 32.0.16.2147 is 621.47 (the last five digits, 16.2147 -> 621.47).
- The WebView2 runtime: `HKLM\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}`, value `pv`.
- From a user's report: every load report (`<data>/logs/loads`, `theater.mjs loads <id>`) and
  freeze record (`<data>/logs/freezes`) carries a `system` object (every display adapter with its
  driver and NVIDIA version, the one the page renders on marked active, the Windows build, the
  WebView2 runtime and the WebGL renderer string) from broadcast 31460c9a on; `theater.mjs loads <id>`
  and `freezes <id>` print it as one `system:` line. For older builds ask for the two commands above.
- The loading screen shows one quiet line when the machine's oldest NVIDIA driver is older than
  621.47 (`GET /api/system`, `DriverNote.tsx`). `IT3D_FAKE_NVIDIA_DRIVER=32.0.16.1088` fakes the
  driver for that line only, to see it on a current PC.

## Research record: the 610.88 first-play freezes (2026-12-04 night, ported from perf/first-draw)

Ported verbatim on 2026-12-05 from the unmerged branch onyx/perf/first-draw (cache-master, tip
e4bbce68), whose TODO entries never reached broadcast. The branch's code is not merged: the GPU-quiet
hold (`gpuSettle3d.ts`, `GET /api/gpu-process`, `gpuproc_windows.go`) was refuted three times and
reverted; the first-draw watch fix 3a9b11e2 is a TODO item. The outcome: NVIDIA 621.47 removed the
freezes (the 621.47 row above). Read it as history and evidence, not as open work.
  - pkg50 (first session on a new exe, Solitude de4e1bc4, 12-04 1:39 AM): freezes 12.3 s at 0:21,
    5.7 s at 0:45, 3.5 s at 0:59, and every first draw in a new GL state after ready took under 1 ms.
    CONFIRMED: not WebGL first draws. The 5.7 s one is a frame never begun (LoAF blocking 0, render
    at +5.6 s) with the app at one core. INFERRED: the GPU process building Skia programs' D3D shaders
    for page paints (the nit28/29 case), a cold-session cost. NEXT: the first open after a fresh
    launch with `readycheck <id> --trace <out> --deep` (pkg52, after Jordan is done).
  - pkg52 cold first open (Solitude, 12-04 ~2:00 AM, deep trace from the countdown, 60 s at 1x;
    worst frame 9.06 s, 5 over 500 ms): CONFIRMED the freezes are the GPU main thread waiting in
    Skia's page raster (`RasterDecoderImpl::DoEndRasterCHROMIUM` > `AtlasTextOp` 7.2 s,
    `CircularRRectOp` 2.9 s, `CircleOp` 1.4 s, `FillRectOp` 9.0 s) for 8 Skia programs (27.7 s),
    each a Skia disk-cache hit whose ANGLE load (`LoadTaskD3D::load`, worker thread) took
    1.4-9.0 s of wall time with about 0 ms of its own CPU (trace `tdur`): the worker waits inside a
    driver call, it does not compile. All 216 WebGL first draws after ready took under 2 ms.
    The GPU process's busy non-Chromium threads all start in NVIDIA's D3D11 driver
    (`nvwgf2umx.dll+0xeba250`, by thread start address). INFERRED: the driver compiles shaders on
    its own threads after `CreatePixelShader` returns, so after the load it is still working
    through the warm-up's hundreds of WebGL shaders and every Skia program queues behind them.
    CONFIRMED by thread samples (fable-fps's cold launch, 12-04 2:14-2:16 AM, GPU process threads by
    start module each second): NVIDIA driver threads ran about one core without a break from the
    load's warm-up through two minutes after ready (bursts of 5-8 cores during the warm-up), and that
    session's 13.9 s freeze at 0:21 sits inside it; Chromium's own threads stayed light. The app's
    NVIDIA disk cache file (`DXCache\fc52a93c43c877cd.nvph`, 256 MB) was written during it, so the
    driver was compiling, not reading (why it misses on every launch: not known).
  - REFUTED (pkg55 cold first open, load mx8u853a-e1tmua): a GPU fence after the final render
    (a3c6e4ea) signaled in 55.6 ms, yet the driver threads ran about one core from 2:25:45 to
    2:27:29 AM (ready at 2:26:07, so 80 s past it), and all four freezes after ready (13.4 s at 0:21,
    1.1, 9.9, 2.1 s) fall inside that span. The draws do not wait on that work; INFERRED: NVIDIA's
    background (optimizing) recompile, which still blocks new shader creation. The fence was removed.
  - Fix on perf/first-draw (NOT SEEN): the load's last wait is the GPU process going quiet. The
    server reads the window's GPU process's CPU time (`GET /api/gpu-process`, found by its
    `--type=gpu-process` command line in the app's tree, `gpuproc_windows.go`), and the page holds
    ready until it stays under 0.6 of a core for 3 s, cap 150 s (`gpuSettle3d.ts`, step
    `gpu-settle`). Cost: a cold first open gets longer by the driver's queue (about 80 s on pkg55).
  - REFUTED too (pkg57 cold first open, load mx8ur4r4-7v6aau, ready 36.8 s): `gpu-settle` passed in
    2.0 s because the driver WAS quiet then (thread samples: the load's compile burst 2:40:29-2:40:39,
    quiet 2:40:40-2:40:48); its one-core run started at 2:40:49, when playback began (seek to 0:15,
    play), and ran past 2:42:07; freezes 9.4 s at 0:21, 6.1 s at 0:30 inside it. CONFIRMED: the
    driver's long work is set off by playing the film, not by the load. The hold was taken out of the
    load (2 s per load for nothing); the endpoint (`/api/gpu-process`), `gpuSettle3d.ts` and the
    `settling` label stay for later use.
  - pkg58 cold trace (my open): both freezes in play were Skia page-paint programs in ANGLE's
    program load (FillRectOp 10.3 s, FillRRectOp 3.1 s), no WebGL draw (CONFIRMED).
  - REFUTED a third time (pkg59 = broadcast e1c804d8 + 1744a842, cold load mx8vj77m-767mvr): a run
    through the whole film at load (70.3 s) and a settle hold (45.5 s) made ready 144 s, a warm
    reopen 149 s, and play still froze 10.8 s at 0:21 and 10.4 s at 0:33. Reverted. The thread
    samples show the driver at a steady one core from 03:03:30 through play (03:05:09), so the
    hold's "quiet" at 45.5 s is unexplained (a short dip, or the wrong process: NOT CHECKED).
  - CHANGES THE PREMISE (freeze records, CONFIRMED): warm opens freeze at the same film moments
    (fable-fps's pkg58 warm runs: 6.1 s at 0:21, 5.4 s at 0:25; Aquarius 2.0 s at 0:20, 9.7 s at
    0:27). Every Solitude run froze at about 0:21 and 0:30-0:33, whatever the load did. So the
    freezes belong to what first appears at those film moments (around match start: the broadcast
    counts `div.bc-count`, an svg, the kill feed's first row, new effects), not to a driver backlog.
  - CORRECTION (pkg52, 03:14, CONFIRMED for that session): after the launch's first pass froze
    13.5 s at 0:21 (03:09), a replay of 0:15-0:37 in the same open and a warm reopen both played
    with no freeze. So the freeze is once per app launch; fable-fps's pkg58 warm-run freezes at 0:21
    and 0:25 (same GPU process as my 2:49 open) are unexplained (GPU generator A/B toggles?). Warm
    removal trials cannot work. NEXT: on a fresh launch's first Solitude open, play 0:15-0:37 with
    the page overlay hidden (labels layer, HUD root, top and bottom chrome), then show it and replay
    the stretch: a freeze that moves to the visible replay names the page; one in the hidden pass
    clears it. Bisect the halves on later launches.
  - pkg60 fresh launch (03:15, GPU generators off by reload, my first Solitude open): page hidden
    pass froze only 1.6 s at 0:32.7, the visible replay none; NO 0:21 freeze at all, though the
    driver sat at about one core as on every launch. Inconclusive for the page; it also shows the
    driver's one core alone does not freeze. Every "0:21" record reads film 21.4 exactly and the
    film's first event is at 23.3 s, so 0:21 is INFERRED to be where an opened film first shows: the
    freeze belongs to the first frames after ready, on some launches. The freezing runs all left
    the film playing from ready (seek while playing); my trial paused at ready, then seeked.
  - Caches (read-only, 03:17): the WebView2 user-data caches persist across builds (oldest files
    11-16). `Default\GPUCache` (WebGL program binaries) is 263 MB, at the app's own 256 MB cap
    (`--gpu-disk-cache-size-kb=262144`, window_windows.go:43). NVIDIA's per-app
    `DXCache\fc52a93c43c877cd.nvph` is 256.0 MB, rewritten each launch (another app's file is
    1024 MB, so it may be a growth step, not a cap). Effect on the freezes NOT SHOWN.
  - REPRODUCED (pkg52 fresh launch 03:21:56, my first Solitude open, untouched play from ready,
    scrub ghost hidden from before the open): 1.2 s during the countdown (`div.bc-count`), 11.8 s
    at ready (film 21.4; 6 divs, an svg and a canvas added: the HUD mounting) and 8.8 s at 0:39 (no
    new elements; `killfeed-65.png` and an fx texture fetched 4 s before). No seek involved, so the
    scrub ghost (a suspect from fable-fps's 0:24 record) is cleared by removal; seeks while playing
    after it, ghost hidden then shown, froze nothing. In both big freezes the frame's render
    started 10 s (8.8 s) late with the main thread idle and the GPU at about 10%, and the thread
    samples show exactly ONE NVIDIA driver thread at 1.0 core with everything else idle
    (03:23:25-35, 03:23:41-50), each ending in a multi-core burst as the freeze ends (CONFIRMED). So
    each freeze is the GPU process waiting on one single-threaded driver compile of about 10 s;
    pkg58's trace showed the waiting call as a Skia page-paint program (cache hit in Skia's cache,
    then ANGLE's program load waiting). INFERRED: the HUD's first paint at ready and the kill feed's
    first image row at 0:39 ask for those compiles. NEXT (needs a fresh launch): hide the HUD root
    (`.bc-player-box div.pointer-events-none.absolute.inset-0`) from before the open, play 30 s
    untouched, then show it; a freeze that moves to the show proves it. Fix if so: mount and paint
    the HUD (and a kill feed row) under the loading screen, before ready.
  - HUD CLEARED by removal (pkg52 fresh launch 03:25, HUD root `display: none` from before the
    open, untouched play): the ready freeze shrank to 1.9 s, but an 8.9 s freeze moved to film
    27.4 (the first shots; the frame loop blocked in a WebGL call, `script r 8913 ms`); showing the
    HUD at 0:57 froze nothing. Thread samples: about ten NVIDIA driver worker threads take turns,
    exactly one at a time at a full core for 1-2 s each, a serialized job stream of one core
    total for minutes after the launch; the freeze (03:26:57-03:27:06) sat inside it and ended in
    a burst on another driver thread (03:27:07). CONFIRMED: the first thing to need a new shader
    during that stream (the HUD's first paint if shown, else the shot effects) waits its turn
    behind the queue; no single element causes it. Open: what fills the queue every launch (the
    app's NVIDIA cache file is 256.0 MB and rewritten each launch; NVIDIA driver 610.88 here, a
    newer one exists) and whether it drains (pkg59's hold read quiet while samples showed it busy).
  - NVIDIA cache NOT full (read-only, 03:35): `fc52a93c43c877cd.nvph` is the only DXCache file the
    launches write (created 11-17, 256.0 MB since), and 89% of it is zero-filled, its data ending
    at 28 MB. So a size cap is refuted, and whatever the driver's one-core job stream does on every
    launch is not being stored there. Leads left, each needing Jordan's word since they change the
    machine: a newer NVIDIA driver (610.88 here), and the WebView2 runtime the app loads (140 here,
    154 also installed). An ETW stack sample of the driver threads could say what the jobs are.
  - WebView2 158 (Jordan approved the update, 12-04 03:32; Edge update services are Disabled on
    this PC, which is why it sat at 140): NOT a fix. Launch 1 (maximized, cold caches, nightly
    backup running then paused): load mx8wsky7-ylujik stalled 701.5 s at the warm-up ("compiling
    shaders 7715/7820") and failed, "scene load failed". Launch 2 (normal window, backup paused):
    ready after 172 s (140: 52-57 s), froze 22.4 s and 44.2 s at film 21.4 during the countdown,
    none in 30 s of play after ready; driver about one core for 139 of 179 s. RISK for a streamer:
    WebView2 updates itself on users' PCs, and a new engine's first load compiles every shader
    cold and here ran past the load's own limit and failed. Window state: every run before 03:50
    was maximized (5120x2069 page); from 12-04 the app runs in a normal window (Jordan).
  - SOLVED BY THE DRIVER (12-04 04:41-04:47, Jordan approved NVIDIA 621.47 over 610.88, no
    reboot; pkg62, WebView2 158, normal window, backup paused; Solitude first open, 30 s untouched
    from ready): launch 1 (cold driver cache) ready 135 s, one 0.3 s freeze; launch 2 ready 57 s,
    no freeze. Thread samples (CONFIRMED): 621.47 runs the post-launch shader work across 4-8 cores
    at once and is quiet 17-18 s after ready, where 610.88 ran it one job at a time on one core for
    minutes. Its cache: new small files (prefixes 7c2aa93c, f424a93c, about 1.4 MB), the old 256 MB
    file untouched. For a streamer: NVIDIA 621.47 or newer before the stream, and one match opened ahead
    of it. Not covered: other maps on 621.47; AMD or Intel GPUs.
  - MERGED to broadcast (b198721a, 12-04 04:23; seen on pkg62: Solitude reopened with the page's
    main thread held 200 s by a busy loop in variant-prepare finished, ready at 261 s, where the old
    watchdog would have failed it; that load wrote no load report, cause not known): the stall
    watchdog no longer counts the time the page was blocked
    inside a synchronous step as silence (its 5 s tick passes how late it came). Launch 1 on 158
    failed "no progress for 240 s in warmup" after one `warmup-render-passes` call held the page
    227 s on the GPU's compile (CONFIRMED, load report).
  - The load bar's "compiling shaders N/M" counts MATERIALS waiting on their programs (one per
    material plus extra programs, compileReady3d.ts:193-203), not programs: Solitude's 7,820 is
    about 250 programs (every freeze record reads 247).
  - Program census (Aquarius, pkg61, renderer.info.programs, CONFIRMED): 331 programs for 1,787
    materials. 209 custom ShaderMaterial programs from 55 distinct source pairs; 122 standard
    (physical) programs in about 60 groups, one per named material because its onBeforeCompile
    hook makes the cache key unique, 8-12 variants in the largest groups (output color space,
    shadow, skinning/instancing, a few feature flags). INFERRED: sharing the hooked materials'
    programs through uniforms could cut about a third, not 10x; not worth starting unless the
    driver's work proves to scale with program count. fable-fps's warm Aquarius freezes (13.3 s at
    0:22, 11.5 s at 0:27) came after a page reload in the same GPU process; a reopen without reload
    did not freeze (one sample each, INFERRED: a reload restarts the driver's work).
