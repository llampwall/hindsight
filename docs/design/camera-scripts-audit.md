# Camera scripts: audit and improvement plan

> Snapshot from 2026-12-09. Kept as a record: it is not current guidance. Both headline bugs
> (B1, B2) were fixed the same day; B3 (camera path through walls) got a partial, flag-only fix.

Date: 2026-12-09. Scope: the camera script panel and its export path on `main` (fff391f4), used
on the public build the way a new user would. Design reference: `docs/design/camera-scripts.md`.

## How the audit was run

- Code read: `camera-script/CameraScriptPanel.tsx`, `useCameraScriptEditor.ts`,
  `cameraScriptModel.ts`, `eventShot.ts`, `scene3d/cameraScript3d.ts` (evaluator and timing),
  `scene3d/cameraScriptStore.ts`, `scene3d/replayCamera3d.ts`, `export/replayExportPlan.ts`,
  `export/ReplayExportDialog.tsx`.
- Live use: a Live Fire Oddball match, a double kill by one player at 101.6 s and 104.6 s. Goal:
  an 11 s shot, four keys (96 s, 100 s, 103 s, 107 s), position on the world, look on the killer,
  made with the panel only (name, New, Free camera, Add key, Set from camera, Go to, Play, Save,
  then the Render video panel).
- Captures are named below (`capture 01` and so on): 01 the empty panel, 03 the Free camera at
  the first key, 04 the panel with four keys, 05 after Play, 08 the Render video panel with the
  script ticked, 09 a playback frame at 101.5 s, 10 a 10 fps sheet from 104.1 s to 105.5 s. They
  are not committed: they are frames of the game's map. The recorded playback is about 48 frames per second, read at 10 fps and above.
- The video export was not run to the end: it would have rendered 1:46 of footage for the 11 s
  shot (Broken, item B1), which is the finding.

## What works

- **Capturing is quick once a script exists.** `C` adds a key at the current film time from the
  free camera, and "Set from camera" recaptures a key in place, keeping its ease, FOV and roll
  (`useCameraScriptEditor.ts:383`).
- **The look stays locked on a player without jitter.** With all four looks on the killer, the
  subject held its place in the frame from frame to frame at 10 fps through both kills (capture
  10, frames 380 to 455). The player anchor is read on a smooth curve with a 250 ms centered
  average (`cameraScript3d.ts`, design decision 3), and it shows.
- **The motion is smooth through keys.** Distance along the path is a C1 monotone curve of time
  (`cameraScript3d.ts:1395` `runSlope`, `:1453` `pathAt`): the camera never stops at an interior
  key and never backs up.
- **One evaluator for preview and export.** `evaluateCameraScript` (`cameraScript3d.ts:867`)
  feeds the screen loop and the export alike, so the preview is the export.
- **Go to** previews a key's frame through the script (`useCameraScriptEditor.ts:369`), and the
  status line says "Previewing at ... (Stop to fly the camera)".
- **Scripts are saved by the app per match** and can be written by other tools (JSON over
  `/api/matches/{id}/camera-scripts`), so a script survives a restart.
- **The format has depth**: cuts, a speed clock, lens (depth of field, focus pulls), shake, camera
  weight, holds, player segments, hero lights, cutaway near plane. The design doc is thorough.
- **An event shot exists** (`camera-script/eventShot.ts`): three keys sweeping around a framed
  event, 1.5 s each side. It is the right idea, but hard to find (Friction 9).

## Broken

- **B1. A new script's preview and export start at the start of the film.** A script made with
  New has no clock (`cameraScriptModel.ts:24`), so script time is document time from 0, and its
  length is its last key's time (`scriptClockOf`, `cameraScript3d.ts:640`). The panel showed
  "Length: 1:46.986" for keys from 1:36 to 1:47 (capture 04). Pressing Play jumped the film to
  0:00.12 and held the first key's pose there ("Previewing at 0:00.122", capture 05), because Play
  starts from the panel's cursor, which is 0 until a Go to or a Stop sets it
  (`useCameraScriptEditor.ts:295` to `:304`). The Render video panel then offered "Script length:
  1:46" (capture 08): `buildScriptExportPlan` samples script time from 0 to the length
  (`replayExportPlan.ts:166` to `:181`), so the file would be 1:46 long, the first 1:36 a still
  camera. Every clock-less script exported from the panel hits this.
- **B2. A refused script name is cleared.** "Kill Clip" was refused ("Name must be 1 to 64
  characters of [a-z0-9_-]"), and the field was emptied anyway: the button calls
  `editor.create(newName)` then `setNewName('')` whatever the outcome
  (`CameraScriptPanel.tsx:198` to `:199`). The user retypes the name blind to the rule.
- **B3. The camera path runs through walls with no warning.** Between key 2 and key 3 the
  camera passed inside a building at 101.5 s, which is the moment of the first kill: the frame
  is dark, only the outlines show (capture 09, frame 259). Earlier it passed through camouflage
  netting (frames 74 to 111). The keys were each in open air; the spline between them is not
  checked against the map. The app already has a sight cast (`cameraSight3d.ts`,
  `host.withSightCast`) used only for the export sidecar.

## Friction

Each step a user has to fight, in the order they meet it.

1. **No empty state.** The panel opens on "No script", a blank name field and a row of disabled
   controls (capture 01). Nothing says "name a script, then fly the camera and press C".
2. **Names are slugs.** `[a-z0-9_-]` only (`useCameraScriptEditor.ts:60` `NAME_RE`), with no
   suggested name, and a refusal clears the field (B2).
3. **Two clocks that disagree.** The panel's status line read "0:00.00" while the film was at
   1:36 (captures 03, 04): it shows the panel's own cursor, not the playhead, for a clock-less
   script. Key times are shown as m:ss.mmm ("1:35.997"), the transport as m:ss.
4. **Capturing needs a mode change first.** Add key is disabled until the camera is on Free or
   Orbit (`useCameraScriptEditor.ts:185` `canCapture`). Switching to Free drops the followed player,
   and the Free camera only starts behind the player it was following.
5. **"Look at <player>" does not center the player.** It stores the free camera's orbit point as
   an offset from the player's feet (`cameraScriptModel.ts:138` to `:143`). If the user aimed past
   the player, the offset is kept and the look drifts as the camera moves. To center a player the
   user has to aim the free camera exactly at them first.
6. **Keys cannot be retimed.** The key row has ease, FOV, roll, Go to, Set from camera and
   Delete, but no time field or nudge (`CameraScriptPanel.tsx:488` `KeyRow`), though the model
   accepts a `t` patch (`useCameraScriptEditor.ts` `updateKey`). Moving a key means deleting it,
   seeking and capturing again.
7. **Key rows do not say what differs.** All four rows read "World → look at <player>" (capture
   04); only the time tells them apart. There is no thumbnail and no distance or FOV summary.
8. **Nothing on the timeline.** The scrub bar shows event marks but no key marks and no script
   range (captures 04, 09), so the shot's extent is invisible outside the panel.
9. **The event shot is hidden.** "Event shot" is enabled only on the Orbit camera after the event
   finder framed an event (`CameraScriptPanel.tsx`, its `title`). A new user does not find it.
10. **The panel covers a quarter of the view, including during playback** (captures 04, 09). The
    preview shows the shot partly hidden; there is no compact or auto-hide mode while playing.
11. **Advanced sections sit in the main flow.** Player segments and Hold (with Blend, Turn, Pitch,
    Heading, Until, Loop, Freeze) follow the key list directly; the basic flow scrolls past them.
12. **The export panel keeps options that do not apply.** With "Export camera script" ticked it
    still shows Camera (1st, 3rd, Free view fixed) and Follow (capture 08), which the script
    overrides. It shows no estimate of the render time.
13. **No undo.** A Delete or a Set from camera on the wrong key is permanent until a reload of
    the saved copy.

## Result quality

What an 11 s shot looks like with no tuning (four keys, default ease `smooth`, viewer FOV):

- **Easing.** The run starts from rest at key 1 and comes to rest at key 4; interior keys pass
  without a stop. This default is right for a short clip.
- **Speed changes between keys.** The pace follows each key gap. Straight-line distances between
  the keys were 7.6 u in 4.0 s, 10.8 u in 3.0 s and 6.0 u in 4.0 s: about 1.9, 3.6 and 1.5 u/s.
  The camera more than doubles its speed in the middle segment, which is where the first kill
  happens. This is smooth (C1) but reads as a surge. Even spacing of keys in time does not give
  even speed; an even pace over the whole run is the better default for a short shot.
- **Jitter.** None seen at 10 fps on the look or the position (capture 10).
- **Framing.** The look kept the killer at a fixed screen place, but the subject's size changed a
  lot (close at key 1, small at key 4), and the victims of both kills were off frame: the look
  follows one player only. The panel covers the right quarter, so the "center" in the preview is
  not the center of the visible area.
- **Occlusion.** The camera passed through netting and then through a building at the kill
  (B3). This is the most visible defect of an untuned shot.
- **Up vector.** The camera uses `lookAt` with the world's up and then the key's roll
  (`replayCamera3d.ts:230`); no tilt or flip was seen. A look straight down (a top shot) is the
  degenerate case for `lookAt` with a fixed up and is not guarded (inferred from the code, not
  tried).
- **Export.** Not rendered to the end: the plan would have been 1:46 long (B1). The design's
  single evaluator means a fixed range would export what the preview showed.

## Plan, ranked

Ranked by how much each one moves "a short clip is easy and looks decent by default". Sizes:
S under a day, M one to three days, L more.

1. **The script's range is its keys (fixes B1). M.** A clock-less script's preview and export run
   from its first key to its last, with an optional short lead-in and tail. Either `New` writes a
   clock whose `startMs` is the first key's document time (and key times become shot-relative),
   or `scriptClockOf` gives a clock-less script a start at its first key. Play starts at the first
   key, or at the playhead when it is inside the range. The panel shows "Shot 1:36 to 1:47 (11 s)".
   Files: `scene3d/cameraScript3d.ts` (`scriptClockOf`), `export/replayExportPlan.ts`
   (`buildScriptExportPlan`), `camera-script/useCameraScriptEditor.ts` (`play`, `cursorMs`),
   `CameraScriptPanel.tsx` (status and length), their tests.
2. **A shot from an event, in the panel. M.** A "Shot from event" list in the panel: the ledger's
   kills, multi-kills and medals near the playhead (or of the followed player), each with "Make
   shot", which writes 3 or 4 keys around it (the existing `eventShot` sweep), sets the range,
   frames the killer and the victim together, and previews it. This is the one-click path to a
   decent clip; the current Event shot button needs the Orbit camera and the event finder first.
   Files: `camera-script/eventShot.ts`, `CameraScriptPanel.tsx`, `useCameraScriptEditor.ts`,
   `scene3d/cameraScriptStore.ts` (`EventShot`), the ledger client used by the event finder.
3. **Even pace by default. S to M.** A script-level `pace: "even"` (the default for new scripts):
   distance along a run is spread over the run's whole time, easing only at its ends, so key
   spacing in time no longer sets the speed. `pace: "keys"` keeps today's behavior for existing
   scripts. Files: `scene3d/cameraScript3d.ts` (`pathAt`, `runSlope`, the parser), the design doc,
   `cameraScript3d.test.ts`.
4. **Check the path against the map (B3). M.** After each edit, sample the run (every ~100 ms)
   with the existing sight cast and mark segments where the camera is inside or behind geometry:
   a red span on the key row and on the timeline, with "Raise path" (lift the in-between keys) or
   "Add cutaway" (set `near`). Files: `scene3d/cameraSight3d.ts`, `scene3d/cameraScriptStore.ts`
   (`withSightCast`), `useCameraScriptEditor.ts`, `CameraScriptPanel.tsx`.
5. **Panel layout and empty state. M.** An empty state with the three steps and a suggested name
   (`shot-1`, any typed name slugged rather than refused, B2 fixed); a one-line header "Shot:
   1:36 to 1:47, 11 s, 4 keys"; compact key rows (time, a short summary such as "18 u, FOV 70",
   Go to, a menu for the rest); Player segments and Hold behind an "Advanced" disclosure; the
   panel collapses to its header while a script plays. Files: `CameraScriptPanel.tsx`,
   `useCameraScriptEditor.ts`, `CameraScriptPanel.test.tsx`.
6. **"Look at" centers the subject. S.** Look on a player stores the body center (no offset) by
   default; "Keep composition" keeps today's captured offset. Files:
   `camera-script/cameraScriptModel.ts` (`captureKey`), its tests.
7. **Keys and range on the timeline. M.** Key ticks and a range band on the scrub bar; click a
   tick to Go to it, drag it to retime. Files: `screens/PlayerTransport.tsx` and the timeline
   strip, `useCameraScriptEditor.ts` (`updateKey` with `t`).
8. **Edit a key in place. S.** A time field and ±0.25 s nudges on the key row (the model already
   validates a `t` patch and the 250 ms minimum gap), and "Add key here" at the playhead without
   leaving the followed camera: capture from the current 3rd person view, switching to Free
   behind the scenes. Files: `CameraScriptPanel.tsx`, `useCameraScriptEditor.ts`.
9. **Export panel for a script. S.** With a script ticked: hide Camera and Follow, show the shot's
   range and length, an estimated render time, and default Clean frame on. Files:
   `export/ReplayExportDialog.tsx`, `export/Export3dChoice.tsx`.
10. **Undo. S to M.** A short history of script states in the editor hook (Ctrl+Z while the panel
    has focus). Files: `useCameraScriptEditor.ts`.
11. **Shot presets (the design's maneuver layer). L.** Pick a subject and a move (push in, orbit
    90 degrees, crane up, fly past) and a length; it compiles to keys. Files: a new
    `camera-script/maneuvers.ts`, the panel.

Items 1, 3 and 6 change what an untuned shot looks like; items 2 and 5 change how fast a user
gets to one. Doing 1, 2 and 3 first gives a usable short-clip tool; 4 removes the worst visual
defect.

## Out of scope, seen in passing

- The toolbar's "Export film" button (the `.film` file) failed on this launch with "Export failed:
  file dialog: Show 0xc9fb4830". The app was launched from an automation session, which may lack
  an interactive desktop for the native dialog; not confirmed on a normal launch.
