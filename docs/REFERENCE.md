# Reference

How Hindsight works underneath: its commands, the one-time builds, the local
server's routes, where data lives, and how the sounds and coatings are extracted from the game.
For installing and using the app, see the [README](../README.md).

## Data directory

Every command takes `--data <dir>`, or reads `IT3D_DATA_DIR`. The default is the `data` folder
of the checkout the program runs from (gitignored; worktrees share the main checkout's), else
`%LOCALAPPDATA%\infinite-theater-3d\data` outside any checkout (the downloaded release).

Fetched matches live in the match store, `<data>\matches` by default. It is chosen, in order, by
`--matches <dir>` (on `serve`, `fetch`, `import`, `rebuild`, `recode-all`), the
`IT3D_MATCHES_DIR` environment variable, the folder saved in the app's Match storage panel
(`matchesDir` in `<data>\settings.json`), and the default; every other cache stays in the data
directory. A folder from the flag or the variable that does not exist is created when its parent
exists; when the parent or drive is missing the program stops with an error naming the path,
rather than falling back to the default and splitting the store. A saved folder that is missing
(a drive not connected) is never created: the app opens with no matches and the home screen names
the folder with Retry and Choose another folder, and the command-line commands stop with an error
naming it. The server logs the resolved folder at start (`matches=` on the
`Hindsight serving` line).

File, Match storage (also a row on the home menu) shows the folder, its match count and size
(from the match index), and the free space on its drive. Change opens the folder picker: an
existing store is used as it is; for an empty folder the app offers to move the matches there or
to start an empty store there and leave the old matches where they are. A move copies one match
at a time into the new folder, checks the copy (the same files at the same sizes), renames it into
place, and only then removes that match from the old folder; it shows matches and bytes done, can
be cancelled between matches, and a stopped move leaves every match whole in one folder or the
other (moving into the same folder again finishes it). Fetches are refused while a move runs.
Nothing outside the two folders is touched, and the old folder itself, its index and any file that
is not a match folder stay. A change takes effect by restarting: the app starts a new copy of
itself (`--restart`, which waits for this copy to close) and closes. With `--matches` or
`IT3D_MATCHES_DIR` set the panel shows the folder as fixed and Change is disabled.

A match folder holds only what was fetched (film chunks, stats, customization, the map variant
file). It also holds the match's game variant, the mode's settings file (which item each pad
spawns), under `gamevariant\`: every file the discovery service lists for that `UgcGameVariant`
asset, plus a `manifest.json` naming the asset id, version, blob prefix and each file's size. A
match stored before this existed can get it added with `fetch-game-variant --match <match-id>`;
a game variant fetch that fails during a normal `fetch` is logged and does not fail the match.
The variant layer built from it (`variant[.high].glb` and its `.bvh` ray index) lives once
per map variant in `<data>\variant-cache\shared`, keyed by the map variant's asset and version
with the mode's object filters and the texture quality, or, for a match with no published version
(an imported film), by the map, the mode, the quality and the map variant file's bytes. Every match on
that map variant opens the same file. A match folder from before this change may still hold its
own layer: while the cache has no current entry it is served as it is (no rebuild) and copied
into the cache in the background, so after one open the match folder's copy is no longer read
and can be deleted by hand. Nothing deletes it for you.

`--game` is the game's `deploy` root. When omitted it is auto-detected: `LEVELUP_HALO_DEPLOY`
first, then the default Steam install, any Steam library `libraryfolders.vdf` declares, and an
Xbox app install (`<drive>:\XboxGames\Halo Infinite\Content\deploy`) on any drive letter. The
exact search order is in `third_party/map-images/himap/deploy_root.go`. Without a detected
install, map, weapon, icon and sound builds cannot run, but sign-in and fetching still work.

## Sign-in

The program uses this project's own public Microsoft app registration (no secret involved);
`--client-id` or `IT3D_CLIENT_ID` replaces it. Sign-in is Microsoft's device-code flow: the
server shows a short code and a link, you enter the code in your own browser, and the server
never sees your password. It asks only for Xbox Live sign-in and offline access (OAuth scopes
`Xboxlive.signin Xboxlive.offline_access`). Tokens are stored DPAPI-encrypted for the current
Windows user under `auth` in the data directory; `logout` removes them. No route ever returns a
token.

## Command line

The same steps the viewer takes are available without it:

```powershell
.\hindsight.exe login
.\hindsight.exe matches --count 10
.\hindsight.exe fetch --match <match-id>
.\hindsight.exe fetch-game-variant --match <match-id>
```

- `serve`: the local server and viewer (see [serve](#serve)). Running the exe with no
  arguments is `serve` plus opening the viewer in the default browser.
- `version`, `decode-info <chunk-dir>`.
- `decode --chunks <dir> --map <name> --out <doc.json> [--manifest <file>] [--stats <file>]
  [--catalog <file>]`: build a replay document from film chunks already on disk.
- `import --chunks <dir> --map <name> [--manifest <file>] [--stats <file>] [--mvar <file>]
  [--customization <dir>] [--gamevariant <dir>] [--match <id>] [--catalog <file>] [--data <dir>]`:
  build and store a match from local files. `--mvar` and `--stats` add the map variant and the
  scoreboard rows; `--customization` (each player's armor, `<xuid>.json`) and `--gamevariant`
  copy a stored match's folders of those names whole.
- `import --film <file.film> [--map <name>] [--match <id>] [--data <dir>]`: store and build a
  match from a single-file film (see [Film files](#film-files)).
- `rebuild <match-id> [--data <dir>]`: rebuild a stored match from its saved inputs, with no
  network request.
- `import-sounds --from <sounds-dir> [--data <dir>]`: see [Replay sounds](#replay-sounds).

Films expire on the service, and a film still being finalized must be tried again later.

### Film files

A `.film` is one file holding a whole theater film: the Header chunk, then every film chunk back
to back, then an end marker. It is how a match is
shared as a file.

- **Import.** The match library's **Import film** button opens a file dialog; the film is copied
  into the match store, its replay is built (a progress line shows copying, then the build), and
  the list lands on the new match. From the command line: `import --film <file>`. The match id is
  the one an exported film carries, else the GUID at the end of a server-named film
  (`asq_<mode>_<map>_<build>_<guid>.film`), else one derived from the film's bytes (importing the
  same film again replaces it). The map comes from the film's header (a matchmade film), from the
  map variant an exported film carries (a Forge map), or from a server-named film's name; when none
  names it, the import asks for it (`--map`, or a map list in the library). A plain film carries no
  stats, so its game type and scoreboard stay empty.
- **Export.** From the match library (with a stored match focused) or from the match view
  itself, **Export film** opens a save dialog (the suggested name is map, mode and date). The
  file is the plain layout followed by a trailer
  after the end marker carrying the exact chunk list and the match's store files (manifest,
  stats, map variant, map/mode pair, Forge light probes and cubemaps, and every file of its
  `customization/` and `gamevariant/` folders: each player's armor and the game variant). A reader
  of the plain layout stops at the end marker and ignores the trailer. Importing the file rebuilds
  the same match. A film exported before those folders were carried still imports; its players
  draw in the default armor.
- Routes: `POST /api/films/import` (`{"path", "map"}`; without a path the server opens the file
  dialog; errors `not_a_film`, `unreadable`, `needs_map` with `maps`; the job's progress is the
  fetch state, `GET /api/matches/{id}/fetch/state`) and `POST /api/matches/{id}/film/export`
  (`{"path"}`; without one the save dialog). The playlist (`playlist.json`) is not carried yet, so
  an imported match shows no playlist name.

## One-time builds

The heavy assets are built once from the local game installation into the data directory,
either at `serve` startup or by hand.

| Command | What it builds | Key flags |
|---|---|---|
| `build-mesh` | one map's world mesh (geometry, sun, light probes, placed lights) to a GLB; a Forge map (`--mvar`) is its canvas framed on the variant's objectives, its objects left to the variant layer | `--map <module-key or Forge map asset id>`, `--out <file.glb>`, `--game <deploy-root>`, `--mvar <file.mvar>`, `--name <map name>`, `--texture-quality <standard or high>`, `--textures <ktx2 or png>` (ktx2, the default: GPU-compressed Basis Universal textures, `KHR_texture_basisu`); the geometry is always written compressed (meshoptimizer, `EXT_meshopt_compression`, `internal/geocompress`) |
| `build-variant` | a map variant's object layer (the crates and cover a `.mvar` places) to its own GLB, each distinct model written once and placed by node transform | `--map <key> --mvar <file.mvar> --out <file.glb>`, `--texture-quality <standard or high>`, `--textures <ktx2 or png>` |
| `build-weapons` | the whole weapon model library (every installed `weap` tag, the grenades, the Spartan body) plus `index.json`; with a coating reference, the weapon coating files too | `--map <module-key>`, `--data <dir>` |
| `build-icons` | the weapon icon set (PNG set + `index.json`) and the HUD equipment/grenade icon set | `--data <dir>`, `--game <root>` |
| `build-sounds` | the announcer's voice lines, every weapon's reload sounds, the interface sounds and every multiplayer map's ambient bed (see [Replay sounds](#replay-sounds)) | `--lang en\|fr`, `--data <dir>` |
| `build-firstperson-library` | the whole first-person rig library (one rig per first-person-capable weapon, shared texture depot, `index.json`) | `--data <dir>`, `--map <module-key>` |
| `build-spartan` | the Spartan body with its game animations, to one GLB | `--map <module-key>`, `--out <file.glb>` |
| `build-piece` | one Spartan armor piece (a region's permutation) to one GLB | `--region <hex-id> --permutation <hex-id> --map <key> --out <file.glb>` |
| `build-firstperson` | one weapon's first-person rig to one GLB | `--weapon <hex-id> --map <key> --out <file.glb>`, `--no-arms` |
| `build-weapon` | one weapon's static third-person model to one GLB | `--weapon <hex-id> --map <key> --out <file.glb>` |
| `setup-coatings` | the coating reference at `<data>/ekur` (see [Coatings](#coatings)) | `--data <dir>`, `--game <deploy-root>` |

A map's module key is its folder name under `<deploy>/pc/levels/multi` (for example
`sgh_blueprint` for Recharge). The map's objective-anchor positions, name list and background
calibration come from reference data shipped inside the binary (`internal/mapref`), not from
the game install: see [NOTICE.md](../NOTICE.md).

When `serve` finds a game installation it queues every one-time build in the background: the
weapon icon set, the HUD icon set, the rank badge set, the announcer's voice lines and the
weapons' reload sounds, the weapon model library, the first-person library, the Spartan piece
library, and, for every stored match, its map mesh and variant layer. A build whose output is
already on disk is skipped, so a restart only builds what is still missing. The builds run one
at a time and never block the server from listening.

## Coatings

Armor, weapon and first-person paint coatings need a coating reference: the JSON tables
[TheHaloArchive/ekur](https://github.com/TheHaloArchive/ekur) extracts from the game, used
only as a lookup table. The app builds it itself; nothing is downloaded and no Ekur is run. It
reads the coating data straight from the installed game and writes the export to `<data>/ekur`
(the same five parts an Ekur export has: `materials/`, `stylelists/`, `styles/`,
`globals.json`, `visor_data.json`; about 52,000 small files, 109 MB, about 20 to 25 seconds on
a Steam install).

When `serve` starts with no valid `<data>/ekur` (and `IT3D_EKUR_DIR` unset), it builds the
export first, then the three coating libraries; no click needed. `setup-coatings` does the
same by hand. If you already have a full Ekur export, point `IT3D_EKUR_DIR` at it: the variable
always wins over `<data>/ekur`, and while it is set the app never writes its own. Use a full
export of the installed game: an older export lacks newer armor and weapons, which then render
neutral.

The three coating libraries (Spartan pieces, weapons, first person) record a short stamp of the
export in their `index.json`. When the export changes, `serve` moves the stale library aside at
its next start (or right after Set up coatings writes a new export), rebuilds it, and removes
the old copy once the rebuild succeeds. With no export set, existing libraries are kept.

Map and variant GLBs record their build format in `asset.extras.buildFormat`; one in an older
format is rebuilt by the normal build flow (at `serve` start for stored matches, Standard and any
High file already on disk, or when the match is opened; a High file is never built from nothing at
startup). Format 3 compresses the geometry (meshoptimizer, `EXT_meshopt_compression`:
positions and indices lossless, since the game's decals sit a fraction of a millimeter off their
walls; the other float attributes at the resolution of their largest value or within a float's
last bit), about 60% of the size of a format-2 map.
A format-2 GLB differs only by that encoding, so it is upgraded in place in seconds, without
reading the game.

The viewer's top bar shows a **Set up coatings** button only if the automatic step failed
(until it succeeds, coated materials render in a neutral color and the bar shows "Coatings
off"). With an export that is missing some materials, the bar shows "Coatings incomplete: N
pieces are missing from the Ekur export". When everything is fine it shows nothing. Nothing
else about the export reaches the viewer (no path, no environment value).

## Replay sounds

**No built-in set.** The program ships no sound files. Every sound the viewer plays is extracted
from your own Halo Infinite installation by the builds below, into the data directory, and the
viewer plays it from `/static/sounds/halo_infinite/`. A sound the install did not yield is
silent. Up to 0.1.x the program embedded a set of `.ogg` files (hand-produced for a replay
player by JGtm's [LevelUp](https://github.com/JGtm/LevelUp)); it was removed in 0.2.0 (see
[NOTICE.md](../NOTICE.md)). A gesture the game builds from several sounds (a weapon shot, an
explosion, a melee swing) is extracted layer by layer and the layers are played together, with
the game's own alternative takes picked at random per play.

To replace individual files with your own versions, `import-sounds --from <sounds-dir>` copies
every `.ogg` file into `<data>/assets/sounds/halo_infinite/imported/` (subfolders kept), skips
files already present and identical, and replaces a changed one. The route serves your file first,
then the extracted one; a name in neither is a `404`.

**One folder per revision.** The extracted sounds, the weapon, first-person and Spartan piece
libraries are each kept under the revision of the build that made them
(`<data>/weapons/r<schema>`, `<data>/first-person/r<schema>`, `<data>/spartan-pieces/r<schema>`,
`<data>/assets/sounds/halo_infinite/r<versions>`), so two builds of the app can share a data
folder. A library from before this lies in the folder itself, and is used, never changed, by a
build of the same revision.

**Announcer.** The announcer's calls (medals, objectives, mode name, time warnings) come from
your own game install, extracted once at startup or by hand with
`build-sounds [--lang en|fr] [--data <dir>] [--game <deploy-root>]`. The game stores the voice
as Wwise Vorbis. The program rebuilds each line's standard Ogg Vorbis headers and pages around
the game's own audio packets, without decoding or re-encoding (`internal/wwvorbis`, a port of
ww2ogg; no other program runs). The 168 lines are 168 `.ogg` files, about 5.4 MB of 48 kHz
stereo. A rebuild removes the take files of an earlier extraction that the new `announcer.json`
no longer lists. Without an extraction `announcer.json` is a `404` and only the built-in
round-over voice speaks.

**Reloads.** The game posts a reload's sounds from the Spartan's third-person reload animation
of the held weapon's type (`<stance>:<class>:<type>:reload_1`, standing and crouched). The
build reads each animation's sound events and their frames, follows each `snd!` tag to its
third-person Wwise event and writes every take as `reload_<media id>.ogg` (183 files, about
1.4 MB of 48 kHz mono, for 52 weapon tags), with `reloads.json`. A weapon type with no
`reload_1` animation (the battery weapons, which vent, and the melee weapons) gets no entry and
its reloads stay silent. The viewer plays each sound at its frame after the film's reload
action, cancels the rest of the reload at the player's death, weapon change, melee, throw, shot
or next reload, and plays each sound at the level the game's Wwise hierarchy sets for it: its
node chain's volume plus its path to the master bus (`gainDb`, `busDb`, manifest v6;
`web/src/features/match-replay/sound/reloadManifest.ts`).

**Map ambience.** A map's level tag (`levl`) holds a palette of background sounds, one per
acoustic zone (1 or 2 on the Forge maps, 9 to 45 on the native ones); each names a looping
sound tag (`lsnd`) whose Wwise play event plays one quad loop of 8 to 78 s. The build keeps, per
map, the loop the most zones name and writes it as `ambience_<media id>.ogg` (34 files, about
65 MB, for the 31 maps of the install), with `ambience.json`. The viewer loops the bed quietly
under the replay while it plays; pausing fades it out. It is one non-positional bed per map: the
game also switches beds between zones and places positional emitters, which the viewer does not
play.

**Interface sounds.** The pre-game countdown tick and the followed Spartan's shield alarms, in
`ui.json`.

## serve

```powershell
.\hindsight.exe serve [--addr <host:port>] [--web <dir>] [--data <dir>] [--game <deploy-root>] [--map <module-key>] [--read-only]
```

- `--addr` is the listen address (loopback by default, `127.0.0.1:8177`).
- `--web` is a directory of static files to serve for non-API paths (the built web app).
- `--read-only` refuses every state-changing request (403): for a server shown to others
  through a tunnel, so a viewer cannot start a sign-in, a fetch or a build.
- `--data`, `--game` and `--map` are as above.
- `--gpu-adapter <value>` (or the `IT3D_GPU_ADAPTER` variable; the flag wins) chooses the graphics
  card the app window draws on, on a machine with more than one. The value is a PCI vendor and
  device id (`10DE:2204`, hex, any case) or a part of the adapter's name as Windows lists it
  (`3090`, any case); software adapters are never candidates. At start the app lists the adapters
  through DXGI, takes the one the value names, and passes that boot's LUID to WebView2 as
  Chromium's `--use-adapter-luid=<high>,<low>` (the browser hands it to the GPU process, which
  gives it to ANGLE's D3D11 display: `ui/gl/gl_display.cc`). A value that names no adapter or
  more than one is logged with the list of adapters, and the app draws on the card Windows picks,
  as with no value. The server log's start line and every load report's build record name the
  result (`gpuAdapter=`). A `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` you set yourself replaces all
  of the app's own WebView2 arguments, this one included.

Routes (all under `/api` unless noted; state-changing routes accept loopback origins only):

- `GET /api/health` (ok, version, commit, viewer; a second launch opens its UI on a running copy only when the commits match, else it names both builds and exits) and `GET /api/matches` (summaries, newest first). The list never waits for the matches' own files when more than 64 of them are unread: one background pass reads them, rows show without their details until it gets there, and `GET /api/matches/details` says how far it is (`running`, `done`, `total`).
- `GET /api/matches/{id}/replay` (the built replay document, gzip as stored or decompressed)
  and `GET /api/matches/{id}/context` (header, scoreboard, regulation, kill and medal events,
  media; `?xuid=` for one player's perspective).
- `GET /api/matches/{id}/ledger?fromMs=&toMs=` (every event of the match in order, read from the
  served replay document and the context's kills, deaths and medals: kill, death, medal, shot,
  damage, melee, throwStart, grenade, projectile, detonation, weaponChange, pickup, score; each with an `id`,
  frame, doc ms, actor, target, weapon key and facts; the window is inclusive doc ms). Kills and medals
  sit at `event_time_ms + t0_ms - originMs`; a medal names the kill it attaches to (500 ms). The export's render coverage joins its draw records to
  these ids (`docs/design/camera-scripts.md`), for those kinds only. For lookups and camera setups it also
  lists objective, ballPickup, ballDrop, translocation, vehicleSpawn, vehicleEnter, vehicleExit,
  vehicleDestroyed (with who destroyed it), equipmentOn, equipmentOff, abilityUse (every thruster push
  and every carried equipment activation, typed by family: translocator_beacon, powerup_camo, ...), grapple, knockback,
  equipmentPlaced, itemDropped, flagTaken, flagDropped, flagHome, zoneActivated, zoneCaptured, zoneLost,
  vipStart, vipEnd, bombPickup, bombDrop and bombPlant (`serve_ledger_places.go`, `serve_ledger_more.go`);
  deaths and kills follow the game's feed credit (`deathCauses`): a death no one is credited with is a
  suicide (`facts.suicide`) typed by its fatal source (`environment` for a fall or out of bounds,
  `suicide` for their own weapon, `explosive`), and a credited kill whose fatal damage came from the
  world is a knock-off, typed `environment` with its victim's death. The viewer's event finder (the
  picker beside the speed buttons, `web/src/screens/eventFinder.ts`) marks a chosen kind or type on
  the scrub bar and steps through it with `[` and `]` (a step only seeks, 2 s before the event). With
  the transport's Event follow checkbox checked (the default, a persisted preference), a mark's click
  puts the orbit camera (key 4) on the event: it rides the event's film object (a grenade or
  projectile's flight, a kill's victim, a pickup's player, `objectOf`), else turns around its `pos`,
  and stays in front of walls, decor and glass; unchecked, the click only seeks. A "Following" chip
  names what the camera follows, with "Back to my view" to the camera mode and player from before
  (`useEventFollow`). A tool's `frameLedgerEvent` always frames, whatever the checkbox says. And
  every event carries a `type` (lowercase grenade type, pickup family, medal, objective stat, vehicle family)
  and a `pos` (`x`, `y`, `z` in document units, Halo axes, z up; `from` is `event`, `event-xy` or `track`,
  the subject's track point at `pos.frame`). Filters: `kind` and `type` (comma lists, a type also matches
  the weapon key) and `player` (xuid or gamertag); `types` counts the window by kind/type before them.
  Example: `?kind=detonation&type=plasma` (`cmd/infinite-theater-3d/serve_ledger_places.go`).
- `GET /api/matches/{id}/mesh.glb` / `mesh/state`; `POST .../mesh/build`; `POST .../mesh/cancel`.
- `GET /api/matches/{id}/variant.glb` / `variant/state`; `POST .../variant/build`.
- `GET /api/matches/{id}/spartans` (per-player armor manifests, including the equipped weapon
  coatings).
- Auth: `POST /api/auth/login`, `GET /api/auth/state`, `POST /api/auth/logout`,
  `GET /api/remote/matches?count=N[&start=S][&gamertag=GT]` (the signed-in account's history,
  or any player's by gamertag; 404 `gamertag not found`; `start` skips the S newest, up to
  2000, for the match list's map and mode filter reading further back),
  `GET /api/remote/scores?ids=a,b,c[&gamertag=GT]` (up to 25 not-stored matches' final scores
  by id, `{teamScores, outcomes, viewerTeam}`, rounds for an Oddball variant; one service stats
  call per match, kept for the process; `cmd/infinite-theater-3d/remote_scores.go`),
  `POST /api/matches/{id}/fetch`, `GET /api/matches/{id}/fetch/state`.
- Weapon library: `GET /api/weapons` (index + coating files), `GET /api/weapons/{file}` (one
  model GLB, range-capable), `POST /api/weapons/build`, `GET /api/weapons/state`.
- First-person library: `GET /api/first-person/index.json`, `bras.json`, `state`;
  `POST /api/first-person/build`; `GET /api/first-person/{file}` (a rig or texture).
- Spartan piece library: `GET /api/spartan-pieces/{file}`, `POST /api/spartan-pieces/build`,
  `GET /api/spartan-pieces/state`.
- Announcer, reload and ambience sounds: `GET /api/announcer/state` (the job state plus `built`
  and `stale`, true when all three manifests are there and when any is of an older format, which
  is rebuilt), `POST /api/announcer/build` (one job extracts all three).
  `GET /api/matches/{id}/ambience.ogg` is the match's map bed (range-capable), a JSON `404`
  `ambience_not_built` when the map has none yet. `GET /api/matches/{id}/ambience.json` is the
  map's layout for picking a bed by camera position: `{"fallback", "files" (loop -> take file),
  "zones" (each zone's floor polygon, floor, height and loop)}`, a JSON `404`
  `ambience_not_built` when the map has none. `GET /api/matches/{id}/ambience/{file}` serves one
  take file (range-capable) only when that file is listed in the layout; a JSON `404`
  `ambience_not_built` otherwise.
- `GET /api/matches/{id}/callouts`: the named areas of the match's map (the place name the HUD
  shows under the motion tracker), `{version, source, zones: [{en, fr, polygon, zBottom, zTop}]}`
  in game world meters, read at runtime from the installed game (a native map's level tag, a
  Forge map's variant) and cached under `<data>/assets/callouts`; a JSON `404`
  `callouts_unavailable` with a `reason` when the map cannot be read.
- `GET /api/coatings/status`: whether the coating export is `ok`, `not_set` or `invalid`, and per
  coating library whether it is built, stale, and how many of its materials the export does not
  know (`materials_missing`), plus `override` (true when `IT3D_EKUR_DIR` names the export). It
  never carries a path or an environment value.
- Coatings setup: `POST /api/coatings/setup` starts the one setup job (202, or 409 while one
  runs), `GET /api/coatings/setup/state` reports its `state` (`idle`, `extracting`,
  `validating`, `queuing`, `ready` or `failed` with an `error` message).
- Static assets: `GET /static/weapons-assets/halo_infinite/jeu/{file}` (weapon icons),
  `.../hud/{file}` (HUD equipment and grenade icons), `GET /static/ranks/halo_infinite/{file}`
  (rank badges), `GET /static/sounds/halo_infinite/{file}` (replay sounds).
- `GET /api/halo-settings`: `{found, values}`, the player's own Halo Infinite settings the viewer
  maps (`internal/halosettings` `Keys`), read-only from `%LOCALAPPDATA%\HaloInfinite\Settings`;
  each value becomes the default of a viewer setting (`web/src/features/match-replay/settings/haloSettings.ts`).

### Team colors

Each team keeps one color whoever is followed (`settings/teamColorRule.ts`,
`settings/observerColors.ts`). When the signed-in gamertag is on a team of the match and a player
is followed, the user's own team draws in his Friendly UI color and the other team in his Enemy UI
color. In free camera, or in a match he is not in, the two teams draw in his Observer Team 1 and
Team 2 colors (film team 0, Eagle, is Team 1). The colors come from his Halo settings
(`friendly_ui_color`, `enemy_ui_color`, `observer_team_1_color`, `observer_team_2_color`, indices
into the game's Disposition Colors lists, `settings/dispositionPalette.ts`), else the game's
defaults (Sky, Salmon, Aubergine, Pineapple). Allegiance (the red reticle, the announcer, the
sounds) stays relative to the followed player. A free-for-all keeps the followed player in the
Friendly color and everyone else in the Enemy color.

## Packaging

`tools\package.ps1 -Version <version>` builds `web\` (`npm run build`; run `npm ci` in `web\`
first), stages `web\dist\index.html` and `web\dist\assets\` into `internal\webdist\files`,
builds the Go binary with the `embedweb` build tag, the `-ldflags` version, and a static MinGW
link (no `libwinpthread-1.dll` or other MinGW runtime DLLs on the target machine), runs the
load check, and writes:

```
dist\hindsight.exe
dist\hindsight-<version>-windows-amd64\
    hindsight.exe
    LICENSE
    NOTICE.md
    README.md
    third_party\...
dist\hindsight-<version>-windows-amd64.zip
dist\SHA256SUMS.txt
```

`-OutDir <dir>` changes the output folder. `SHA256SUMS.txt` lists the zip and any installer
in standard `sha256sum` format (`<lowercase hex>  <file name>`). With `-Sign` it also lists
the standalone exe.

`-Sign` uses [Azure Artifact Signing](RELEASING.md#windows-signing) after embedding the
manifest and running the load check. The standalone exe, zip and installer carry the same
signed app. With `-Installer -Sign`, Inno Setup also signs the uninstaller and the installer.
Omitting `-Sign` skips Azure entirely.

The load check (`web\scripts\release-check.mjs`) runs before the zip. It starts the new exe on
this machine's app data folder (`%LOCALAPPDATA%\infinite-theater-3d\data`; when the app is open,
it serves the same `web\dist` bundle through `vite preview` against the running server instead)
and loads the first stored match whose map is built in headless Chromium (Playwright's own, one
persistent profile in `%TEMP%\it3d-release-check-chrome-profile`). Packaging stops unless the
scene reaches `ready` (the `data-it3d-scene-load` attribute on the page) with no page error and
no viewer error. With no stored match it only warns; `-SkipLoadCheck` skips it. Run it alone
with `node scripts/release-check.mjs --exe <exe> [--match <id>] [--data <dir>]` from `web\`.

With `-Installer` the script also compiles a Windows installer (Inno Setup 6) from
`tools\installer.iss` and writes `dist\<exe base name>-setup.exe` — for the default build
that is `hindsight-setup.exe`, a fixed name, so the release's
`releases/latest/download/hindsight-setup.exe` link serves every version. The script passes
the build's identity to the installer as defines: `-AppId` (the installer's identity, a
GUID without braces; default the default build's), the displayed name (the `-Title` when
given, else Hindsight), the exe's file name, the output's base name, and the variant
suffix (`-<id>` for a variant build). A variant build's installer takes its own `-AppId`,
so it installs, updates and uninstalls beside the default build, each keeping its own
Installed-apps entry (`cmd\infinite-theater-3d\installed_app.go`).

The installer is per-user only (no administrator prompt, no elevation choice: an all-users
install into Program Files would break the self-update) and installs the release folder to
`%LOCALAPPDATA%\Programs\<name>`: it shows the license, offers a Start menu shortcut
(always) and a desktop shortcut (optional, off by default), and asks whether to launch the
program at the end. A running installed copy is closed through the Restart Manager on
install and uninstall (`CloseApplications`). The default build's install also removes the
old npx launcher's exe copies from `%LOCALAPPDATA%\infinite-theater-3d\bin`, and that
folder when it ends up empty; a variant build leaves that folder alone.

Uninstalling removes the installed files plus the named items of the app's per-user root
`%LOCALAPPDATA%\infinite-theater-3d`. What goes depends on whether another build of the
app is on the PC: every build keeps its logs in `data\logs<suffix>` (its own suffix), and
every uninstall removes its own logs folder, so a logs folder that is not this build's
names a build that is still installed. When another build is present nothing shared goes —
the films, the sign-in and the app settings stay, since the other build still uses them —
and this build removes only its own items (`data\logs<suffix>`, `data\server.lock<suffix>`,
`data\server.addr<suffix>`, and its browser profile `webview2<suffix>\` unless the sign-in
is kept); one message says the shared items stay. With no other build, a form asks two
things first, both kept by default and both kept without asking by a silent uninstall:
keep the downloaded films (`data\matches`) and keep the Xbox sign-in and app settings
(`data\auth`, `webview2<suffix>\`, `window.json`). Every other child of `data\`,
`webview2<suffix>\` and `window.json` when their keeping was declined, and `bin\` (default
build only), go; `data\` and the root themselves are removed only while empty. Signing keys
and other private files in the root are never touched, and a locked file never aborts the
uninstall. The script finds `ISCC.exe` on `PATH`
or in the usual Inno Setup 6 install locations and fails with a clear message when it is not
there.

A plain development build of the Go server, without the embedded viewer:

```powershell
$env:CGO_ENABLED = '1'
go build -o installation-08.exe ./cmd/infinite-theater-3d
```

cgo is needed because the vendored files-reader includes the `ooz` decompressor, map textures
are compressed with the Basis Universal encoder (`internal/basisu`; its first compile takes about
a minute), and map geometry with meshoptimizer's codecs (`internal/meshopt`).

### Self-update

Every packaged build updates itself in place (`cmd/infinite-theater-3d/self_update.go`); a `-dev`
build does not. Its source is one of two:

- **The public release** (default): GitHub's latest release, read from the API 20 s after start
  and every 4 hours (`self_update_release.go`). The update is that release's `hindsight.exe`
  asset, the same file the README's download link serves, checked against the SHA-256 GitHub
  publishes for the asset (`digest`). A release needs nothing else.
- **A private channel**, baked in at package time from two environment variables, both or neither
  (never committed): `IT3D_UPDATE_MANIFEST_URL`, the https URL of a signed manifest
  (`-X main.UpdateManifestURL`), and `IT3D_UPDATE_PUBLIC_KEY`, the base64 ed25519 key that signs
  it (`-X main.UpdatePublicKey`). The server fetches the manifest on the same schedule (https
  only, 15 s timeout, 64 KiB cap). The manifest is JSON: `version`, `commit`, `url` (https
  download of the exe), `sha256` (of the exe), `notes`, and `sig`, the base64 ed25519 signature
  over `version + "\n" + commit + "\n" + sha256 + "\n" + url`. A bad signature, a non-https URL or
  a malformed file counts as no update (with a log line).

An update is offered only when its version orders after the running build's (`versionNewer`).

`GET /api/update/self` reports the state (checked, available, version, notes, phase, bytes
done/total, error, download link); `POST /api/update/self/apply`, sent only by the update dialog's
"Update now", downloads to `<exe>.new`, checks the SHA-256, renames the running exe to `<exe>~`,
puts the new one in its place, starts it with `--restart` and closes this copy. Any failure undoes
the renames and leaves this copy running; the dialog and the update line show the error, "Try
again" and the download link. A folder that cannot be written fails before the download.

The public release check (`update_check.go`) asks GitHub's latest release 15 s after start;
`GET /api/update` reports its cached answer: `current`, `latest`, `url` (the release page),
`newer`, `checked`, `error`, and the release's `name` and `notes` (its markdown body, capped at
8 KB). `POST /api/update/check` runs both checks again now and answers `{release, self}` (the two
states above). Each check runs at most once every 5 minutes (GitHub allows 60 unauthenticated
requests an hour), never two at once, and the channel is never asked while an update is being
applied; inside that window the route answers the cached states. The startup check and the
channel's background check follow the same window. A `-dev` build answers its unchecked state.

The update line ("Update available", the version and the first words of its notes) sits in the top
bar of the home screen and the match library (`web/src/screens/UpdateNotice.tsx`). Both pages ask
the two checks on open and every 5 s until the server's first check has run (up to 2 minutes,
`useUpdates.ts`); the match library also sends `POST /api/update/check` on open. Clicking the line
opens the update dialog (`UpdateDialog.tsx`): "Hindsight <version>", the running version, the
release notes (headings, lists and bold drawn as plain text, scrollable), and **Update now** when
the channel has the update (its progress shows in the dialog and the line) or **Open download
page** when it does not, with **Not now** (or Escape) to close. Nothing installs without Update
now. The dialog says the app restarts after updating and the previous version is kept beside it as
`hindsight.exe~`.

Publishing a build:

```powershell
hindsight.exe update-manifest --exe dist\hindsight.exe --url https://<host>/hindsight.exe --out manifest.json --notes "Short notes"
```

It reads the exe's version and commit (or takes `--version` and `--commit`), hashes and signs it,
and writes the manifest. The signing key is made on first use at
`%LOCALAPPDATA%\infinite-theater-3d\update-signing.key` (`--key` for another file) and never leaves
that PC; the command prints only the public key, as `IT3D_UPDATE_PUBLIC_KEY=<base64>`. Upload the exe
and the manifest to their URLs; the manifest URL must stay the one the build was packaged with.

## Web viewer development

`web/` is a Vite + React + TypeScript app:

```powershell
cd web
npm ci
npm run dev   # http://localhost:5183, proxies /api to 127.0.0.1:8177
```

Run `serve` alongside it. For production, `npm run build` and point `serve` at the output with
`--web <dir>`, or use the packaged build, which embeds it. See [PARITY.md](PARITY.md) for what
the viewer covers and what is still open, and [TODO.md](TODO.md) for the engineering backlog.
