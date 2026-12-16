# New-user audit (0.2.1)

> Snapshot from 2026-12-09. Kept as a record: it is not current guidance. At least four findings
> (film export/import errors, the stale serve string, raw server errors on match fetch, and the
> export save dialog blocker) were fixed within hours of this audit.

A walkthrough of Hindsight as a Halo player who just downloaded it, done before the launch posts.
Audit only: nothing here is fixed yet.

**Status.** Two sessions. The first covered the home screen and the match library live, and
shortcuts, camera hints, error strings and settings labels by code. The second (findings 15 to
22, [Second session](#second-session-in-match-export-map-build)) covered loading to ready, the
in-match bar, a 5 s video render, film export, and a map-build wait and its cancel. What is still
open is in [Not yet covered](#not-yet-covered). Checks use arena matches only.

Screenshots are kept outside the repo (they show game imagery); they are named by file below.

Already known and not repeated here: no "load older" in the match list without a filter, the
camera script issues, the Oddball marker on the skull, the first-play freezes, and the
SmartScreen warning.

Severity: **BLOCKER** stops a core task, **BAD** a launch visitor will hit it and be confused or
annoyed, **MINOR** polish. Size: S (under an hour), M (a few hours), L (a day or more).
Evidence marked *code* was read, not seen running.

## BAD

### 1. Film export and import failures show raw system errors
- **Tries:** Export film (library or match view), or Import film, and the save/open dialog fails.
- **Happens:** the note reads `Export failed: file dialog: Show 0x8007....` or the server's raw
  error string. Only two import errors (`not_a_film`, `unreadable`) have friendly text. Cancel is
  handled correctly (no error).
- **Evidence (code):** `web/src/screens/useFilmFiles.ts:151-152` puts `a.error` / `String(err)`
  on screen; `cmd/infinite-theater-3d/filedialog_windows.go:70,104` builds `file dialog: ... 0x%08x`;
  `cmd/infinite-theater-3d/film_routes.go:73,167` returns `err.Error()`. The export dialog
  failure itself is a real bug for everyone: see 15.
- **Fix:** map dialog and export failures to plain sentences ("Windows could not open the save
  window. Try again, or restart Hindsight.") and log the code. **S**

### 2. No shortcut list anywhere in the app, and the README misses keys
- **Tries:** looks for how to switch to Orbit, zoom, or what keys exist.
- **Happens:** there is no `?` overlay or help panel in the match view. The README table omits
  `4` (Orbit), `+` / `-` / `0` (zoom in, out, reset) and Shift+Arrow (pan).
- **Evidence (code):** `web/src/features/match-replay/hooks/useReplayShortcuts.ts:90-117,156`;
  README "Watching a replay" table.
- **Fix:** add the missing rows to the README now (**S**); a `?` key that shows the same table
  over the viewer (**M**).

### 3. Server-down message tells users to run a developer command
- **Tries:** opens the library while the local server is not answering.
- **Happens:** "Could not reach the server: ... Is `it3d.exe serve` running on 127.0.0.1:8177?"
  `it3d.exe` is an old internal name; a user has no such file.
- **Evidence (code):** `web/src/screens/MatchSelectScreen.tsx:645-647`.
- **Fix:** "Hindsight's local server stopped. Close and reopen Hindsight." **S**

### 4. Match fetch failures pass the server error through verbatim
- **Tries:** fetches a match and the download fails (network, service hiccup, expired sign-in).
- **Happens:** `Fetch failed: <raw server error>` with a generic retry; sign-in failures append
  the raw error in parentheses.
- **Evidence (code):** `web/src/screens/matchNotFetchedModel.ts:94,108`,
  `web/src/screens/matchSelectModel.ts:382`.
- **Fix:** classify the common cases (offline, signed out, film expired, service busy) into
  sentences with the next step; keep the raw text behind a "details" toggle. **M**

### 5. Home screen credits overlap the Match Storage tile
- **Tries:** first launch, home screen, window at a typical laptop size (1512 x 938 CSS px here).
- **Happens:** the "HINDSIGHT / by ... / SPECIAL THANKS" block draws on top of the bottom of the
  MATCH STORAGE menu tile. It is the first screen every visitor sees. At smaller window heights
  it is likely worse (inferred, not checked).
- **Evidence:** `01-home.jpg`, `02-home-later.jpg`.
- **Fix:** let the credits flow below the menu (or collapse them to "All credits") when the
  window is short. **S**

## MINOR

### 6. Home shows "NO MATCHES YET / 0 MATCHES STORED" for the first seconds
- **Happens:** right after launch the featured panel says NO MATCHES YET with "Connecting to
  server" and "0 matches stored", then switches to a featured match a few seconds later. A
  returning user briefly thinks their matches are gone.
- **Evidence:** `01-home.jpg` (at launch) vs `02-home-later.jpg` (about 5 s later).
- **Fix:** show a neutral "Loading..." state until the server answers. **S**

### 7. The selected match changes by itself when recent matches arrive
- **Tries:** opens the library and, without clicking a row, reads the preview or presses Enter.
- **Happens:** the preview first shows the top stored match (Ready, "Opens at once"); when the
  account's recent matches load a few seconds later they are inserted above it and the
  untouched selection, which means "the first row", now points at a different match that is
  not downloaded ("Downloads the film and builds the map first (about 8 min)"). Enter then starts
  that. A row the user picked is kept by id, so this only hits the untouched default.
- **Evidence:** `03-library.jpg` then `04-list-end.jpg` / `05-list-top-after-recent.jpg`;
  `web/src/screens/MatchSelectScreen.tsx:165-166,317`.
- **Fix:** when the list first renders, pin the default selection to that row's id. **S**

### 8. Mode labels are raw and inconsistent
- **Happens:** rows read `BTB:One Flag CTF`, `CTF:BTB`, `Slayer:BTB`, `Ranked:Oddball`: no space
  after the colon, and playlist and mode swap places between rows.
- **Evidence:** `04-list-end.jpg`, `05-list-top-after-recent.jpg`, `10-search-tag.jpg`.
- **Fix:** render as "Big Team Battle · One Flag CTF" / "Ranked · Oddball" from the two parts. **S**

### 9. Stored rows show no result; some recent rows show no score
- **Happens:** recent (not yet stored) rows show "Victory" / "Defeat"; stored rows show only the
  score. An Oddball row (Ranked:Oddball) shows neither score nor result. Several stored custom
  games show "0 - 0" or no mode at all.
- **Evidence:** `03-library.jpg`, `10-search-tag.jpg`.
- **Fix:** carry the viewer's result into stored rows; show rounds for Oddball. **S-M**

### 10. Old project name in an error string
- **Happens:** if the map builder is missing: "Reinstall LevelUp to restore it."
- **Evidence (code):** `web/src/features/match-replay/i18n/scene3dText.ts:355`.
- **Fix:** "Reinstall Hindsight". **S**

### 11. README's getting-started steps do not match the screens
- **Happens:** README step 3 says "Pick a match under Recent matches and click **Fetch**"; the
  library's button is **OPEN** (it fetches and builds as needed). README describes texture
  quality only as the library's Textures toggle; first open of an unbuilt map also asks for a
  quality on the pre-game screen, with its own size and video-memory notes.
- **Evidence:** README "Run it" and "Watching a replay"; `03-library.jpg`;
  `web/src/screens/PreGameScreen.tsx:161-216` (code).
- **Fix:** reword step 3 to match the Open button and mention the first-build quality choice. **S**

### 12. Settings labels assume engine vocabulary
- **Happens:** "Level color grade", "Level exposure", "Level haze", "Level bloom", "Forge sky
  color". Each has a hint line, which helps.
- **Evidence (code):** `web/src/features/match-replay/i18n/scene3dText.ts:264-279`.
- **Fix:** group them under "Map look (from the game)" and drop the "Level" prefix. **S**

### 13. Home menu entries are not buttons
- **Happens:** WATCH / RECENT MATCHES / MATCH STORAGE are `div role=option tabindex=-1`; mouse
  and the Up/Down + Enter keys work, Tab and screen readers do not reach them.
- **Evidence:** DOM read on the home screen.
- **Fix:** render them as buttons inside the listbox. **S**

### 14. A rendered video goes to the browser download folder without saying where
- **Happens (code):** after "Save video" the file is a browser download; the dialog says
  "Saved" with the file name, with no path or "show in folder".
- **Evidence (code):** `web/src/features/match-replay/export/ReplayExportDialog.tsx` (`exportDoneFmt`).
  Not yet checked live.
- **Fix:** name the folder in the done line. **S**

## Good

- A bogus match ID gives a clear page: "MATCH NOT ON THIS INSTALL", a Fetch button, then "This
  film is no longer available on the Halo service" with a way back (`08-search-bad-id.jpg`,
  `09-fetch-bad-id.jpg`).
- Invalid gamertag input gets an inline rule ("up to 16 letters, digits, spaces or #")
  (`07-search-bad-tag.jpg`).
- The preview panel says exactly what Open will do: "Opens at once" or "Downloads the film and
  builds the map first (about 8 min)", with Film and Map state, and READY badges in the list.
- Footer key hints on every list screen; map and mode filters are grouped (Ranked / BTB / ...).
- Free and Orbit cameras show their controls on screen when entered (`scene3dText.ts:201-202`,
  code).
- Cancelling a native file dialog is not treated as an error; leaving a loading match cancels
  its requests.
- Help > Report an issue opens a form with only the app and Windows versions.

## Second session: in match, export, map build

### 15. BLOCKER: Export film never opens the save window, for anyone
- **Tries:** Export film, from the match view or the library.
- **Happens:** no dialog appears; the top bar says `Export failed: file dialog: Show 0x6618d340`
  in small grey text. The hex number changes on every try. It is not caused by automation.
- **Cause (code, read against the Windows SDK's IFileDialog method order):**
  `cmd/infinite-theater-3d/filedialog_windows.go:28` sets `vtblSetDefaultExtension = 23`, but slot
  23 of IFileDialog is `Close` (SetDefaultExtension is 22). Line 91 therefore calls
  `Close(hr)` with the pointer to the string "film" as the HRESULT, and `Show` (line 98) returns that
  value straight away: the "error code" is the low 32 bits of a pointer, which is why it changes.
  Only the save path calls it, so Import film's open window is not affected (inferred; the open
  dialog was not driven, since a native window cannot be closed by the test tools).
- **Evidence:** `29-export-film.jpg`, `30-settings.jpg` (note in the top bar).
- **Fix:** set it to 22, then export a film by hand once. **S**

### 16. BAD: Render video defaults to the whole match and takes about 24x real time
- **Tries:** Render video, then Export.
- **Happens:** the range starts as the whole match (here 0:22 to 9:47, "Exported range: 9:24").
  A 5 s range took about 2 minutes to render (298 frames, the progress line counts them with a
  good time estimate), so the default would take hours. The range is two 199 px sliders over the
  whole match, about 3 s per pixel: setting a short range by dragging is close to impossible, and
  there is no "from here" or typed time.
- **Evidence:** `23-render-dialog.jpg`; slider widths read from the page.
- **Fix:** default to the 10 s around the playhead, and add "start here" / "end here" buttons
  (or time fields). **S-M**

### 17. BAD: "Save video" gives no sign that it saved, or where
- **Tries:** after the render, clicks Save video.
- **Happens:** the file lands in the Windows Downloads folder; the dialog stays exactly as it was
  ("File ready: ... Save video"), so a user clicks again or goes looking.
- **Evidence:** `25-save-video.jpg`; the mp4 appeared in Downloads.
- **Fix:** after the click, say "Saved to Downloads" with a "Show in folder" button. **S**

### 18. BAD: "Opens at once" took about 3 minutes on a Ready arena match
- **Tries:** opens a Live Fire Slayer match marked READY, "Opens at once".
- **Happens:** the pre-game screen showed loading for about 3 minutes before ready (first open of
  that match in this app run). A full-roster match (16 vs 16, not an arena match) took
  4 minutes including the film download.
- **Evidence:** state polled every 5 s while it loaded; `22-ready.jpg`.
- **Fix:** say "Ready to load (about N min)" from the app's own load reports instead of
  "Opens at once" (**S**); load time itself is its own work.

### 19. BAD: with a big roster, the pre-game progress bar and buttons are below the fold
- **Tries:** opens a match with many players.
- **Happens:** the roster fills the screen and the progress line, the quality choice and the
  Cancel button sit below it in a scroll area (a plain white scrollbar appears). The screen shows
  only "MATCH LOADING" in the footer; nothing moves for minutes.
- **Evidence:** `21-loading-stuck.jpg`; `web/src/screens/PreGameScreen.tsx:471-506` (roster, then
  `ProgressLine`). Seen on a 16 vs 16 match before the arena-only rule; an arena roster fits.
- **Fix:** pin the progress line and actions to the bottom of the screen. **S**

### 20. MINOR: map build in the library shows no progress for the first minute
- **Happens:** after Open on an unbuilt map, the preview says "Film Downloading / Map
  Preparing…" and "Preparing…. Opens when ready. CANCEL" (with a doubled full stop) for 50 s with
  no number, after promising "about 8 min". Cancel worked at once and left the film downloaded,
  with Open now saying "Builds the map first (about 8 min the first time)".
- **Evidence:** `26-unbuilt-open.jpg`, `27-building.jpg`, `28-cancelled.jpg`.
- **Fix:** show the download and build percentages in that line; fix the "…." typo. **S**

### 21. MINOR: sound is off when a match opens
- **Happens:** the viewer opens muted; the only sign is a crossed speaker. Its tooltip still
  says "Weapon sounds on kills, grenade throws and equipment activations, cut at one second ...
  Off by default", which does not match the README ("the match's sounds").
- **Evidence:** bottom bar read from the page; `22-ready.jpg`.
- **Fix:** start with sound on at a low level, or show "Sound off, press M" once; update the
  tooltip. **S**

### 22. MINOR: render video's Follow list shows a raw numeric player ID
- **Happens:** one entry in Follow is a long number instead of a name.
- **Evidence:** dialog text read from the page.
- **Fix:** label unresolved players "Unknown player" plus their team. **S**

Also seen: Escape does nothing once a match is live (code binds it only before the viewer shows,
`PreGameScreen.tsx:299-307`); "← Matches" works. One shader program fails to link at every load
(`'normal' : undeclared identifier`, reported by the app's own load check; one of about 200 draws
nothing). The render dialog's note "The field scrolls inside the video frame while it computes"
reads oddly.

Good in this pass: Match ID is a button that copies, with a tooltip. The camera buttons have
clear tooltips (Free and Orbit list their controls). Marks and Finder explain themselves. 2D
switches at once. The settings drawer is grouped and readable. The render progress line has a
reliable time estimate. Cancel on a map build is immediate and keeps the downloaded film.

## Not yet covered

- Import film with the native open window (not driven: a native window cannot be closed by the
  test tools).
- Fullscreen, speeds, seeking, the scoreboard, and the player picker, beyond reading their labels.
- First-run sign-in and the Getting ready panel (this install was already signed in and
  prepared).
