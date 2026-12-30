# Known issues

What a user may notice in the current code, which can be ahead of the last release. See [docs/TODO.md](TODO.md) for the full
engineering backlog; this page keeps only the user-visible parts of it.

## Forge maps

- Pads and racks show the item they hold, but not the incoming-weapon hologram, the refill
  timer bar, the glow color for their current state, or rack doors opening.
- Forge object colors follow the game's own styles. How a style's color and intensity blend
  with its material is our own rule (Ekur does not draw them), so a few pieces can read
  slightly paler or darker than in game. Scratches are not drawn yet. A few surfaces
  (zero-color gradient layers on some shaders) render as a plain color instead of their
  gradient texture.
- Live Fire's horizon is missing the distant snowy mountains the game shows, and its clouds
  read flatter than in-game. It is unclear whether three of Live Fire's extra structures (266
  MB) are ever visible to a player; they have not yet been removed or thinned.
- Terrain material blending, its hole mask, and the Aquarius table's side color still don't
  match the game exactly.
- Map files are large: up to about 850 MB per map at Standard and 1.6 GB at High (Streets),
  mostly texture data. The first build of a large map takes minutes (Streets: about 2 minutes
  Standard, 8 minutes High), and the first start after an update that changes the weapons,
  arms or armor makes them again: up to a few minutes on the Getting ready screen, which shows
  each step and the time left.
- Origin: its surrounding hills draw snowy where the game shows brown rock and green hills.
- Signs, screens and neon animate with the game's own rates, but their scanline, noise and
  parallax layers and the holograms' noise and edge glow are not drawn. One Streets sign
  (BUENA) still draws nothing.
- A stored match built before a recent fix may still show the old (incorrect) version of a
  map or variant; rebuilding it picks up the fix.

## Oddball

- The ball's marker draws on the skull itself; in the game it floats above the ball.

## Sounds

- Weapon reload sounds are extracted from your own game install and timed to each weapon's
  reload animation. The followed player's reload plays the game's first-person sound at its own
  level; for other players the loudness target is an estimated guess, not yet checked by ear.
  Six weapons have no first-person reload sound yet. Shell-loading weapons (Cindershot, Heatwave, Hydra) play
  one loading sound per reload regardless of how many shells are loaded.
- Footsteps all use the game's default surface (no grass, metal or water variants yet). Each
  step plays where a foot plants in the body's animation; the exact foot-down frames of the
  game's run and walk loops are not decoded yet, so the plants are placed half a stride apart.
- The Shock Rifle's housing electricity comes from the game's own effect, but a few of its
  details (how the effect loops, how particles spread from their emitters) are read as
  closely as the data allows rather than exactly. Its three-beam shots are drawn by the
  viewer, not from the game's own effect. Other
  weapons' particle effects (the Ravager's and Disruptor's glow, plasma impacts) are not
  drawn.
- The Heatwave's vent glow on its fins and its ready glow come from the game's own effects.
  The vent shows while the film says the player reloads, scaled by the value the weapon's own
  reload animation sets (read from the game), while the magazine is not full (full at spawn,
  the film's last magazine reading less the shots since, plus one round per stage the reload
  plays). The first-person reload sounds of the
  Heatwave, Cindershot and Hydra (fins opening, each round, the closing) play for the followed
  player only, on top of the Spartan's reload sound, and are not yet checked by ear. Seen from outside, a weapon's own moving parts (the Heatwave's
  fins, slides, barrels) do not move: weapons are drawn as one rigid piece in third person.
- Weapon effects drawn as small 3D models (the Heatwave's vent and ready glow, the Shock Rifle's
  electric shell, the Cindershot's glow) are drawn at their size only. The game also gives each a
  width and length stretch (the particle's "scale x" and "scale y", offsets 664 and 700 of its
  properties), and which axes of the model these stretch is not known: neither the tag layouts
  nor any published documentation says. Read along the model's own long axis, the Heatwave's
  ready glow would be a 26 cm streak along the barrel; read across it, as the flat effects use
  them, an 11.5 cm wide disc. Until this is known, the part of the ready glow seen in first person
  is not drawn (drawn at its size alone, it showed as a round disc beside the gun).
- Vehicle engine and destruction sounds have not been checked against the game yet, and
  other players' shield alarms are not played.
- The announcer's objective calls (flag, bomb, hill) have not yet been checked in an actual
  match recording.
- Your own weapon's shots play a few dB louder than in the game.
- Other players' shots play at the game's own level for their distance. Bullet flybys, held
  beams and the tail of an automatic weapon's burst still use an estimated level, and walls do
  not muffle any sound yet.
- The game's mode mix (arena or Big Team) is not applied yet, and neither is its ducking:
  in the game your own fire and nearby explosions briefly lower the ambience.
- Weapons that fire in a loop have no shot tail. Their first-person layer the game plays once
  per trigger hold (the VK78 Commando's, for one) plays on every shot, and the sound the game
  plays when the trigger is released is not played.
- Weapon pickups play a stand-in sound: the game data does not say which sound a pickup uses.
- Your own weapon-ready, weapon-away, clamber, landing foley, health and pain sounds are not
  played yet.
- The ambience can come out several dB louder or quieter from one playback of the same
  moment to the next, most noticeably in quiet stretches.
- Setting **Sound effects** to 0 also silences the ambience.

## Weapons

- Reticle bloom follows shots and crouching. Reload and weapon-switch penalties are not
  applied yet, and the reticles that use the game's spread value (BR75, MA40 Assault Rifle,
  M41 SPNKr and a few others) do not draw that part.
- Reticle outlines are a thin hard line where the game draws a soft dark outline.
- Reticles are now drawn from the game's own screen data, but not every one has been checked
  against a real capture yet. The Commando sight's MAG and AMMO labels sit a little farther
  out from the center than in the game, and scope overlays sit about 10% farther from the
  center vertically.
- The bottom-right weapon corner's position on screen and the spacing inside it are measured
  from captures, not yet read from the game's layout rules. The popup that shows both grenade
  slots on a pickup or switch is not drawn.
- The Plasma Pistol's charged bolt does not draw its glowing core.
- Active Camo is missing the lit device face on the player, and the cloak's strength can vary
  within a single activation.
- The Zone Capture Plate can draw several stacked copies of itself, one per game mode the match
  uses.
- Weapon pads, racks and vehicles are still placed by their own older rules, not yet the single
  data-driven rule equipment pads use.

## Vehicles

- Riders on the Banshee, Mongoose, Chopper, Wasp, Scorpion and Wraith are not seated yet: they
  stand on or in the vehicle, some with their own weapon out. The Warthog, Ghost, Shade Turret
  and the fixed turrets (such as the Scrap Cannon) seat their riders from the game's own seats.
- Mounted guns (Warthog turrets, the Shade, fixed turrets) do not turn to follow their gunner's
  aim.
- The Shade Turret's base does not draw its blue energy column.
- In a rendered video, vehicle engines play at full level wherever they are, instead of fading
  with distance as they do in the viewer.

## First person

- There is no dedicated sway for a backward strafe. Some movement overlays (a fall, a grapple
  deploy) are not played yet.
- The death screen's HUD (who killed you, the respawn countdown) is not drawn.

## Frame rate

- The busiest 4v4 fights (Recharge's in particular) can still drop below 60 fps on some PCs.
  Most of the remaining cost is the main thread's per-draw work; this is being worked on.

## Film files

- Importing a folder of raw film chunks from the UI is not built; `.film` import and export are.
- An exported `.film` file carries each player's armor choices, but not the game's own definitions of
  that armor. On a PC that never downloaded those players the armor may be missing.
- Camera scripts (the camera script panel in the match view) are experimental and untested in
  this release.

## Equipment and animations

- Grapple, repulsor and shroud screen are animated; thruster and drop wall are built but have
  not yet been seen on screen (no recorded match with a drop wall was available to check).
- The shroud screen has no ground band, no deploy/retract animation, and an opaque view from
  inside it.
- A dropped capture-the-flag banner stays upright as it falls (the match recording carries its
  path but not its tilt).

## Viewer

- With RivaTuner Statistics Server running (it comes with MSI Afterburner), the app's window can flash once a few
  seconds after it starts: RivaTuner's overlay crashes the window, and the app makes it again. If it keeps
  happening, close RivaTuner before you start the app.
- Dragging the window to another monitor while a match is open hung the whole PC once. That
  PC was already heavily loaded, and the move (to a monitor with a different display scale)
  was the last straw. The view now does less work during such a move (see docs/CHANGELOG.md
  "0.2.0"), but this is not yet confirmed to prevent it. If your machine is busy, open
  the app on the monitor you want to use instead.
- The first time a match plays after it opens, the picture can stop for about 1 to 3 seconds,
  usually around the first grenade explosions (on Live Fire, around 0:21 to 0:30). Played again,
  the same stretch is smooth. One cause is fixed for the next release: on maps with fog, the
  shaders that draw shadows were prepared ahead with fog switched on, so the real ones were still
  built during play, and the HUD is now drawn once while the match loads. What remains is shorter
  and comes when a kind of map marker first appears (the hill's marker, the first enemy pings):
  the graphics process prepares how to draw it and the view waits for it.
- The 2D map view is one fixed picture of the whole map, cut over its highest walked floor:
  interiors under a walked roof are hidden (players there show as markers over the roof).
  It leaves out foliage, coarse decor, decals and every see-through surface (glass
  included). Its flat light and height shading were tuned on a few maps, not all.
- A grenade stuck to a player rides the part of his body it hit, but can sit a few inches off it:
  his animation is the viewer's reconstruction, not the game's. One stuck to something other than a
  player (a lift, a weapon, a Forge object) still stays where it hit until it explodes. In first person,
  a grenade stuck to your own body is not shown unless it is on your arms or hands. A grenade stuck at
  arm's length (it hits before the film records any of its flight) shows only its explosion, where the
  film places it: the grenade itself is not drawn on the player between the throw and the blast, since
  the film gives neither a flight nor the spot it stuck to. A match imported before this change needs a
  rebuild to get that explosion.
- The HUD's bottom strip (score, kill feed, ammo) can sit under the control bar while the bar
  is showing; only the shield indicator currently avoids this.
- The home screen does not yet have Settings or Quit rows, gamepad input, or live 3D
  backdrops.
- In the match library, free-for-all matches and local films (imported or recorded without a
  game mode) show no score or result.
- Fullscreen could not be checked by automated browser testing (the browser refused the
  synthetic click); it is covered only by unit tests and code review, not by seeing it run.

## Coatings

- After a successful setup the coating libraries rebuild in the background; the open match
  keeps its neutral paint until it is reopened once they finish.
- Weapon and armor coatings do not yet draw the per-swatch detail normals, so fine wear and
  grain reads softer than in the game.

## Export

- A 3D export renders every frame in full, so a long match at 1080p 60 fps can take somewhat
  longer than the match itself.
- Cancel during "Preparing" takes effect once the sound mix finishes rather than immediately.
- HUD Opacity below 100 is not applied to rendered videos.
- In a rendered video, marker fades and the minimap's floor dimming run on the clock of the
  render rather than the film's, so they can finish early or late.
- The weapon panel's two divider lines draw heavier in a rendered video than in the viewer.
- Vehicle engines send no reverb in a rendered video.

## Packaging

- The installer (`hindsight-setup.exe`, from 0.2.10) removes the app's data on uninstall
  (`%LOCALAPPDATA%\infinite-theater-3d`, named items only); a form asks whether to keep the
  downloaded films, clips and camera scripts, and the Xbox sign-in, favorites, settings and
  imported sounds, both kept by default. Up to 0.2.11 the favorites, the chosen match folder and
  the imported sounds are deleted whatever the answer, and an update inside the app does not
  replace the uninstaller: run the newest `hindsight-setup.exe` before uninstalling to keep them.
  Every answer is tested on made-up folders (`tools\uninstall-data-test.ps1`); the form itself has
  not been clicked through on a clean machine yet.
- If the PC loses power in the moment an update inside the app puts the new file in place,
  `hindsight.exe` can be missing: rename `hindsight.exe~` beside it to `hindsight.exe`, or run the
  installer again. Matches and settings are not touched.
- An update keeps the weapon, arm and armor files of the version before it, up to 1.5 GB from
  0.2.11. The numbered folders and loose files of older versions under `weapons`, `first-person` and
  `spartan-pieces` in the data folder can be deleted once Getting ready has finished.
- A `hindsight.exe` downloaded before 0.2.10 keeps running from wherever it was saved; installing
  adds the installed copy beside it (same matches and sign-in). The old file can be deleted.
