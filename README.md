<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/brand/logo-horizontal-tagline-dark.svg"><img alt="Hindsight: Replay, Analysis, Simulation" src="assets/brand/logo-horizontal-tagline-light.svg" width="480"></picture></p>

**Watch, share, and render clips from Halo Infinite matches outside the game. Maps, weapons and effects rebuilt in a custom three.js engine from the files in your own Halo install.**

The maps and their lighting, every Spartan's armor and coatings, the weapons, grenades and
equipment, the effects, the HUD and the sounds are read from your installed copy of the game and
drawn outside its engine. Nothing is recreated by hand and no game files ship with the app. It is
close to the game now, and still being finished.

Today Hindsight plays theater films, the game's own recording of every match, without launching
the game. It also does a few things the game's Theater can't: it renders any stretch of a match
to a video file, keeps the matches you open on your PC, saves one as a single `.film` file you
can share, and plays matches from more than a year and several game updates ago.

By Jordan Hewitt ([llampwall](https://github.com/llampwall)). Hindsight began as a 3D replay inside JGtm's [LevelUp](https://github.com/JGtm/LevelUp) and still uses his published decoding modules; see [Credits](#credits).

## What you can do

- **Watch any player's match** in first person, third person, or a free camera, at 0.5x to 4x
  speed or frame by frame.
- **Jump to the action**: kills, deaths and medals are marked on the timeline, and you can
  step from one event to the next.
- **See it the way it looked**: the game's own maps, lighting, armor, weapon coatings and
  first-person arms, weapon charms included, all read from your installed copy of Halo Infinite.
- **Follow objective modes**: flags, the Oddball, Strongholds zones and King of the Hill
  hills show on the map and the HUD as they did in the match.
- **Look up other players**: search any gamertag and fetch their recent matches.
- **Render video**: any stretch of a match to a video file.
- **Export film**: save a stored match as one shareable `.film` file (the match library or
  the match view).
- **Switch to a 2D map view** to follow the whole match from above.

Everything runs locally. The app reads only Halo's own data: your installed game files and
match records from the Xbox services. It has no account of its own and nothing is uploaded
anywhere.

## Getting started

### What you need

- Windows 10 or 11 (64-bit).
- Halo Infinite installed through Steam or the Xbox app. The app finds either install on any
  drive. If yours lives somewhere unusual, set `LEVELUP_HALO_DEPLOY` to its `deploy` folder.
- A capable GPU: it is developed on an RTX 4080 with 64 GB of RAM. On a weaker card, use
  Standard textures rather than High.
- Disk space: each map you watch is built once per texture quality, at roughly 600 MB to
  1.5 GB per map per quality.

### Run it

1. **[Download `hindsight-setup.exe`](https://github.com/llampwall/hindsight/releases/latest/download/hindsight-setup.exe)**
   (always the latest version) and run it. It installs Hindsight for your Windows user only (no
   administrator needed) into `%LOCALAPPDATA%\Programs\Hindsight`, with a Start menu entry, and
   it shows under **Installed apps**, where you can uninstall it. The app starts a small local
   server and opens the viewer in its own window. New versions install from inside the app, so
   this is the only download. If you ran a downloaded `hindsight.exe` before 0.2.10, the
   installed app uses the same matches and sign-in, and the old file can be deleted.

   Windows SmartScreen may still show **"Windows protected your PC"** for a new download.
   [Check the download](#checking-a-download) before running it. If Windows reports a threat,
   keep the file blocked and please report it.

   Or from a terminal, if you have Node 18 or later: `npx hindsight-app`. It downloads the same
   `hindsight-setup.exe` from the latest release, checks its SHA-256 against the release's,
   installs it silently to the same place and starts the app. The script is in
   [`packaging/npm`](packaging/npm).

   Uninstalling asks whether to keep your downloaded films and your Xbox sign-in; both are kept
   unless you uncheck them. Maps, weapons and sounds built from your game are always removed,
   and your exports in `Documents\Hindsight` are never touched.

2. **Sign in** from the home screen. You get a short code and a Microsoft link; open the link,
   sign in with your Xbox account, and enter the code. The app never sees your password, and
   it stores its sign-in encrypted for your Windows user only.

3. **Pick a match** under Recent matches and click **Fetch**. The app downloads that match's
   film and stats.

4. **Watch.** The first time you open a match on a map, the app builds that map from your game
   files, once per texture quality. This takes a few minutes per map (longer at High); after
   that it opens right away.

On the very first start the app also prepares, in the background, the things every match
shares: weapons, armor, first-person arms, coatings and the announcer. The home screen's
**Getting ready** panel shows their progress. You can sign in and fetch matches meanwhile.

Your matches and builds live in `%LOCALAPPDATA%\infinite-theater-3d\data`.

When a new version is out, the app shows **Update available** at the top; click it, then
**Update now**, and it installs and restarts. To report a bug, use **Help > Report an issue** in
the app's menu.

### Checking a download

For a signed release, right-click `hindsight-setup.exe`, open **Properties > Digital Signatures**,
select the signature and click **Details**. Windows should say the digital signature is OK.
Older unsigned builds have no Digital Signatures tab.

Each file on the [release page](https://github.com/llampwall/hindsight/releases/latest) shows its
SHA-256. To confirm your copy is the one that was published, hash it and compare:

```powershell
Get-FileHash .\hindsight-setup.exe -Algorithm SHA256
```

The release also has the app's `hindsight.exe` on its own (installed copies update from it) and
a zip with that exe plus the license files of the code it includes.

## Watching a replay

The player has a control bar and a timeline at the bottom; the keyboard covers the rest. The
same list is under **Keyboard shortcuts** at the bottom of the viewer's settings panel.

| Key | Does |
|---|---|
| Space | Play / pause |
| J / L | Rewind / fast-forward: each press goes faster, 1x, 2x, 4x, 8x, 16x; the other key slows it down |
| K | Stop, or play when stopped |
| Left / Right | Back / forward 10 seconds |
| `,` / `.` | Previous / next frame |
| `[` / `]` | Previous / next kill, death or medal of the selected player |
| 1 / 2 / 3 / 4 | First person / third person / free / orbit camera |
| V | Switch between the 3D view and the top-down view |
| Tab (hold) | Scoreboard |
| M | Sound on / off |
| R | Restart |
| F | Fullscreen |

Choose whose view you watch with the player menu at the bottom left. **Textures** on the match
library page picks Standard or High map textures: High looks sharper, but its first build of
each map takes longer and uses more space.

See [docs/KNOWN-ISSUES.md](docs/KNOWN-ISSUES.md) for what is still rough in this release, and
[docs/CHANGELOG.md](docs/CHANGELOG.md) for what changed.

## Build from source

You need:

- [Go](https://go.dev/dl/) 1.26.11 or newer.
- A 64-bit MinGW-w64 C compiler (`gcc`) on `PATH`; for example
  [WinLibs](https://winlibs.com/), or `winget install BrechtSanders.WinLibs.POSIX.UCRT`. The
  build needs cgo for the game's texture decompression and texture compression.
- [Node.js](https://nodejs.org/) 22 or newer, with npm.
- PowerShell 7.

Then, from the source folder:

```powershell
cd web
npm ci
cd ..
tools\package.ps1 -Version my-build
```

The result is in `dist\`: the same single `hindsight.exe` the release ships (with the
viewer built in), its folder and a zip. Run it exactly like the downloaded release. The first
compile takes a few minutes. Your build won't be byte-for-byte identical to the published
release, because the version name is baked in.

## Going deeper

- [docs/REFERENCE.md](docs/REFERENCE.md): the command line, the one-time builds, the local
  server's options and routes, where data lives, and how sounds and coatings are extracted.
- [docs/PARITY.md](docs/PARITY.md): what the viewer covers compared with the game.
- [docs/TODO.md](docs/TODO.md): the engineering backlog.

## Credits

- **[JGtm](https://github.com/JGtm)**: [LevelUp](https://github.com/JGtm/LevelUp) and its
  published modules this project vendors and builds on:
  [halo-infinite-film-decoder](https://github.com/JGtm/halo-infinite-film-decoder),
  [halo-infinite-map-images](https://github.com/JGtm/halo-infinite-map-images), and
  [halo-infinite-files-reader](https://github.com/JGtm/halo-infinite-files-reader)
  (GPL-3.0-only as a whole, with its vendored `ooz` decompressor; the others are AGPL-3.0), plus
  [halo-api](https://github.com/JGtm/halo-api) (used directly as a Go module, not vendored).
  Early versions used a replay sound set hand-produced by LevelUp; since 0.2.0 every sound is read from the game's own audio in your install.
  See [third_party/README.md](third_party/README.md) for versions and the changes made here.
- **[TheHaloArchive](https://github.com/TheHaloArchive)**: [ekur](https://github.com/TheHaloArchive/ekur)
  (Copyright (c) 2026 The Halo Archive, GPL-3.0-or-later), the coating reference for armor,
  weapon and first-person coatings: `internal/ekurport` translates parts of Ekur 1.3.1 to
  build the export straight from the game (the ported files keep Ekur's copyright line) and
  follows the tag reading approach of infinite-rs 0.13.2 (Surasia, Unlicense OR MIT).
  GPL-3.0-or-later can be combined with this project's AGPL-3.0.
- **[Den Delimarsky](https://github.com/dend)**: [OpenSpartan](https://github.com/OpenSpartan)'s
  libfilmshell (MIT), the Rust decoder of the match film format whose vocabulary the vendored
  `film-decoder` maps to (`third_party/film-decoder/GLOSSARY.md`). No libfilmshell code is
  included.
- **[Gravemind2401](https://github.com/Gravemind2401)**: [Reclaimer](https://github.com/Gravemind2401/Reclaimer)
  (GPL-3.0): several tag layouts and rules in the vendored `map-images` module were first
  read from Reclaimer's sources, then independently re-measured on game files and
  reimplemented in Go. No Reclaimer code is included; see
  `third_party/map-images/NOTICE.md`.
- **[Andy Curtis](https://github.com/acurtis166)**: [SPNKr](https://github.com/acurtis166/SPNKr),
  the Python SDK for the Halo Infinite web API, whose reading of the match highlight and medal
  events the film decoder builds on. No SPNKr code is included.
- **[hcs](https://github.com/hcs64)**: [ww2ogg](https://github.com/hcs64/ww2ogg): the basis
  for `internal/wwvorbis`'s Go port that repacks the game's Wwise Vorbis voice lines to Ogg.

## License

AGPL-3.0. See [LICENSE](LICENSE), [NOTICE.md](NOTICE.md) and
[third_party/README.md](third_party/README.md).
