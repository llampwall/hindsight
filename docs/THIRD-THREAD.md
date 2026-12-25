# The third thread: one side prepares the picture, the other only draws it

Started 2026-12-25, branch `perf/pose-thread`, not on main. The numbers behind it are in [FRAME-RATE.md](FRAME-RATE.md) section 16.
Update this file with every stage: what was built, what it measured, what broke.

## Why

At High, 1920x1080, Live Fire's fight, the drawing thread takes 19.0 ms a picture on the i5-13500 and RTX 4080 PC (16.7 in the quietest quarter), 45 pictures a
second. One thread does two jobs one after the other. By two profiles of ordinary play (i9-10850K and RTX 3090, readable names):

| Side | Share |
| --- | --- |
| Preparing: effects 20%, draw lists 12 to 13%, players 12%, matrices 4%, the rest 3 to 4% | 51 to 52% |
| Drawing: our work per draw 24 to 25%, passes around the draws 11%, the card's calls and uploads 9 to 10% | 44 to 46% |
| Render hooks that do both in mid-draw | 3 to 4% |

So side by side a picture could be ready about every 10 ms on that PC, near 95 a second (INFERRED: the shares come from another PC, and passing the work over is not
in them). That is not 120. Each side then has 1 to 2 ms to lose, and the card has to come down too (10.6 to 15 ms there).

## The shape

One scene, one three.js, both on the thread that has them now. The new thread owns the canvas and the card, and nothing else.

- **three talks to a stand-in for the card.** The stand-in has WebGL's own functions; each call is written into the picture's tape with numbers in place of the card's
  objects. The new thread reads the tape and makes the calls. So everything three does itself (first draws, compiles, uploads, a repainted weapon) works unchanged,
  and no second scene, material or model exists.
- **Our own draws go over as short entries** (`flatDraw3d`, about 97% of the draws): which record, its matrices and what changed. Comparing and sending its values, the 24%, happens on the new thread.
- **What it holds is only the card's objects by number**, each let go when three deletes it. It cannot live and die with one match as first planned: the renderer is kept from match to match on purpose
  (`sessionRenderer3d`), so its compiled programs and its shared models are ready for the next one, and a new context would compile and upload them all again. So a leak check is part of stage 2: the count of
  objects it holds (`held()`) after a match closes has to come back to what it was.

## In its way

1. **Questions to the card.** Three asks at startup (limits, extensions) and when a program is first used (its uniforms and attributes). The first set is asked once and kept; the second
   comes back with "this program is ready", which the load already waits for. In play only a few of ours ask: the players' visibility, the depth pyramid, the exposure meter, the shield screen's
   light, the timers. Each must take an answer that comes with a finished picture.
2. **Answers a picture later.** The pyramid is one picture late today and would be two: things could pop in on a fast turn. To be looked at, not assumed.
3. **Reading the canvas.** The pyramid's and the meter's answers are taken as a picture of the canvas's corner; that has to happen on the new thread. Stills, the video export and the HUD's shield screen read or draw there too.
4. **What may be freed when.** A buffer is never reused before the new thread has read the picture that names it.
5. **Shared memory:** the app's own server now sends the two headers a page needs for it (`Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Embedder-Policy: require-corp`; `serve.go`). The app loads nothing from other sites, so nothing is shut out.
   The writer can then wait for the other thread, and tapes need no copying.

## Stages, each with the same picture and each able to stop here

1. **The stand-in on one thread.** Write the tape, read it back at once on the same thread. Bar: every picture equal, and what writing and reading a tape costs. This decides whether the rest is worth it:
   writing has to stay under about 1.5 ms a picture.
   **Offline: passed (2026-12-25).** `glTape3d.ts`; `draw-bench.mjs --check` and `--tape`. 9,634 draws of the two test scenes hold the same state on the card and 2,125 uploads carry the same bytes, straight and
   through the tape. Drawing takes the same time either way (middle 3.40 against 3.40 ms, 3.04 against 3.10 with a cold cache; best 0.1 to 0.3 ms more), 6,128 calls and 434 KB a frame. After startup and each
   program's first use a frame asks the card nothing. The test context draws nothing, so the player's own cost there (0.2 ms) leaves out the browser's part of each call. `it3d.glTape` = `1` in the page's storage, read when the renderer is made (reload the page after setting it);
   off by default. `window.__it3dTape.replay(pictures, laps)` on the drawing thread keeps consecutive pictures and makes their calls again with the scene stopped, one a screen refresh. That times the browser's
   calls alone with the real uploads: the least the drawing side can cost, without our per-draw checks (stage 3 moves those over), packing or the way between threads.
   Found on the way: camo and water do nothing on a context that is not `instanceof WebGL2RenderingContext` (the stand-in now is); layered textures close their images right after the upload (such uploads are
   played at once); the depth pyramid's and the meter's answers read the canvas in mid-picture (the picture is taken by a call in the tape).
   **In the app (2026-12-25, Ryzen 9 9950X and RTX 3090, High, 1920x1080, Live Fire's fight): the picture is the same, the bar is missed.** Script and calls together 14.8 ms against 12.3 straight in the better of two passes
   (22.0 against 17.5 in the first), 44 against 57 pictures a second. About 30 questions a picture (the players' occlusion queries, one timer) each cut the tape and play it. The browser's calls are 1.1 to 1.7 ms of it.
   Kept pictures played again cost 0.6 to 0.7 ms each and hold the screen's 59 a second.
2. **The tape read on the new thread.** Bar: the picture equal, no freeze, answers a picture later look right on a fast turn.
   **Built (2026-12-25).** `it3d.glTape` = `2`: `cardLink3d.ts` (both ends), `drawThread/cardWorker.ts` (the thread), `drawThread/cardSeat.ts` (the canvas that is only its size). Two tapes in shared memory take turns, so the writer is at most
   one picture ahead. Queries, fences and compiles answer `not yet` until the other side says so, and nothing is asked in play. An upload's picture goes ahead of its tape by number. One picture is one message: a picture in two
   messages could be shown half drawn. The offline check holds it to the same 9,634 draws and 2,125 uploads.
   **In the app (Ryzen 9 9950X and RTX 3090, High, 1920x1080, Live Fire's fight, four passes each way one after the other, both under the same heavy outside load): 46 to 54 pictures a second against 36 to 43 as usual.** The scene thread's
   script 17.0 to 21.1 ms against 17.7 to 22.7; the new thread 1.3 to 1.5 ms a picture, one tape each, nothing asked, never waited for, no errors. The paused picture is the same (likeness 0.9988). The load takes as long as before (87 to 89 s, once 155).
   **On a quiet PC it does not work: it is slower or equal (2026-12-25, 8:30 to 8:49 AM, in turns, a fresh start each, four windows each, High, 1920x1080, one object layout, the engine's limit at 16, the browser's frame ceiling off).**

   | Card | | Pictures a second | Scene thread's script | Card |
   | --- | --- | --- | --- | --- |
   | RTX 5090 | as usual | 78 (78 to 88 but for each start's first window) | 11.5 ms | 8.2 ms |
   | RTX 5090 | third thread | 69 (64 to 78) | 13.8 ms | 9.0 ms |
   | RTX 3090 | as usual | 61 (59 to 63) | 11.8 ms | 14.3 ms |
   | RTX 3090 | third thread | 63 (61 to 64) | 12.8 ms | 15.4 ms |

   Writing the calls down costs the scene thread 1 to 2.3 ms more than making them does. The calls themselves are only about 1.5 ms of it (section 17), so there was never more than that to win here. The earlier gain was under heavy outside load, where the calls
   may have waited for the graphics process (INFERRED). **A third thread has to take real work, not calls: posing the players and playing the effects are 9 of the 19 ms there.**
   On the i5-13500 and RTX 4080 PC (9:05 to 9:13 AM, High, 1920x1080, 120 Hz screen, three starts of three windows each; a fourth start did not fit) it is level: as usual 45, 52, 63 pictures a second, then the third thread 51, 58, 70, then as usual 56, 65, 67. The rate climbs for the
   The first windows after every load are the slowest (script 21.1, 17.6, 14.9 ms in the first start), which is more than any difference between the two. **So the tape is not worth shipping; it stays on the branch behind its switch.**
   The 7:49 AM runs on the 3090 (53 against 54) were under a 59 Hz ceiling and say nothing: the PC's only screen runs at 59 Hz and the app draws in step with it.
   Not shown: on a fast turn, over a second match (`held()`), or in the export and stills. **Trap:** a copied `ImageBitmap` that lives on the card is read back from it, about 30 ms; the HUD's lights were
   a fifth of the thread that way until they were passed on instead (`giveAway`).
3. **Our own draws as short entries.** Bar: the time of each side on the RTX 4080 PC, at High. **Worth less than planned:** of the 24% only comparing, sending and binding can go over, 8 to 10% of the thread and part of that already went with stage 2; the rest decides
   whether last picture's draw still holds, which needs the scene. So first:
   **Tried and taken out (2026-12-25): a list of what draws in place of the climbing saved nothing**, whole or by branch ([FRAME-RATE.md](FRAME-RATE.md) section 17); the time is in reading the objects.
   **One walk of the scene tree a picture.** Five things each walk it: the matrices, the after-occlusion step, every pass's draw list, every shadow cascade, the outline's and shadow depth's own look. 19 to 20% of the thread in four profiles (`projectObject` 8%, matrices 4%, shadows 3%, after-occlusion 2.5%, the others 2%).
4. Trim whichever side is longer.
