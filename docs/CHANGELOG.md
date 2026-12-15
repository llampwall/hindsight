# Changelog

## 0.2.11

Frame rate:

- Busy fights draw faster. Pickup outlines draw once per item instead of once per piece, the
  pad glows draw once per state, empty effects and empty shells are no longer drawn, and
  opaque surfaces are grouped by shader. On Recharge's busiest 4v4 fight the scene went from
  about 450 draws a frame to about 310.
- The shield bar and health strip no longer stall the frame waiting on the graphics card,
  and their paint is skipped while nothing on them changes.
- Less per-frame work in the HUD, the markers, the sound, the shot effects and the pad
  timers.

First person:

- Your own arms and weapon draw with the game's first-person depth, so they no longer cut
  into walls you stand against. Effects on the held weapon (the Oddball's flames) draw the
  same way.
- The held Oddball shows from the moment it is picked up until it is dropped, with no empty
  hand in between, and its carrier no longer sees the ball's marker over it.
- Opening an event in orbit from first person no longer leaves your arms and weapon floating
  in view.

Viewer:

- The timeline's K / D / A plate counts up to the playhead, matching the scoreboard, instead
  of showing the whole match's totals.
- Every armor piece (kneepads, belts, shoulder pads) carries the shield shell; some showed
  their armor through it.
- The Oddball carrier's marker follows the carrier after their first life.
- Weapons rebuild once, the first time the app starts after the update.

Diagnostics:

- With **Record diagnostics** on, closing the app by force no longer leaves a GPU monitor
  running in the background.

## 0.2.10

Install and uninstall:

- Hindsight now comes as an installer, `hindsight-setup.exe`. It installs for your Windows user
  only (no administrator needed) into `%LOCALAPPDATA%\Programs\Hindsight`, with a Start menu
  entry and an entry under Installed apps. Updates still install from inside the app.
- Uninstalling removes the app and the maps, weapons and sounds it built from your game. One
  window asks whether to keep your downloaded films and your Xbox sign-in; both are kept unless
  you uncheck them. Your exports in `Documents\Hindsight` are never touched.
- `npx hindsight-app` installs through the same installer.
- If you already run a downloaded `hindsight.exe`, the installed app uses the same matches and
  sign-in; the old file can be deleted.

HUD:

- The visor's structure lines above and around the shield bar draw, bent with the shield bar's
  curve as in the game.

## 0.2.9

Signs and glows:

- Signs, screens and glowing panels that draw on their own show again on every map. A change in
  0.2.8 stopped their shaders from compiling, so they drew nothing; on Streets the GAUSS
  billboard, the FREE sign and the ramen panel were among them.
- Streets' holo sign pictures draw their whole picture instead of being cut by an alpha channel
  their shader never reads.
- Each map rebuilds once, the first time it opens after the update.

Capture the flag:

- The flag spawn plays its home effect while its flag is home, and the stand's clamps hold the
  flag.
- Near a flag you can take, the HUD shows PICK UP FLAG with the flag's own icon. The flag's
  waypoint has its label, and a dropped flag's return ring starts full and drains as the flag
  nears its return, as in the game.
- A dropped flag falls along the path the film records instead of jumping to where it lands,
  and the boundary the game draws around a dropped flag is drawn. A dropped Oddball falls through
  the air too.
- The banner cloth hangs from its own marker, with its glows on the cloth.
- When the followed player takes the flag, first person plays the flag's draw.

Viewer and library:

- Finder mode is now an **Event follow** checkbox, on by default. With it on, clicking an
  event's mark frames that event and "Back to my view" returns you; with it off, the camera stays
  in whatever view you were in.
- The library's tabs are All, Downloaded and Favorites. The star adds a match to Favorites (key
  F). Existing stars carry over.
- The match history pages back through older seasons; it stopped about eight months back.
- An empty match library shows the home screen's ring scene behind it.
- Team plates on light team colors (yellow) use dark text.

Maps:

- Aquarius: the Blue Courtyard's floor glass is see-through, with the cyan pipes under it.
- Recharge: the bottom-mid rotor turns.
- Forge effect systems play at their own markers.

HUD and grenades:

- The grenade slot draws the game's own silhouette.
- A magazine weapon's ammo count no longer shows as a percent.
- A grenade stuck to a moving player explodes where the player carried it.

Rendered videos:

- A clean render draws no analysis aids unless its camera script asks for them, and the watched
  player's name is not painted twice when the nameplate sits at the top.

## 0.2.8

First person sounds and feels like the game's own:

- Your own footsteps, reloads, sword and hammer swings, Threat Sensor and melee kills play the
  game's first-person sounds at the game's levels. They played the sounds meant for other
  players, which were several times louder (footsteps about 14 dB, armor rustle on reload about
  18 dB).
- Other players' footsteps play only the layers the game lets through, and walking down stairs or
  a slope no longer reads as a fall with a landing sound at the bottom.
- Your own shots no longer play the far-away echo tail the game plays only for other players'
  shots. This was the doubled, phasing sound on the Bandit and other single-shot weapons.
- The melee kill sound plays only for your own melee kills, once. It played for every player's
  melee kill, from anywhere on the map, and twice for your own.
- The Shock Rifle sounds once per trigger pull, the Needler's per-shot sound no longer draws its
  long takes, a Needler shot the film records twice plays once, and automatic weapons fire at
  their own even rhythm (the MA5K's rounds 50 ms apart instead of alternating 33 and 66).
- The scope-in sound plays once; it often played twice.
- Equipment used by other players plays the version meant for hearing someone else.

HUD:

- The shield bar sits in the notch of the visor's red low-shield frame, as one piece.
- Scope parts draw at the game's sizes: the BR75's range numbers are small labels beside the
  line instead of huge digits across it, and the Skewer, Commando, Bandit Evo and SPNKr sights
  are corrected the same way.
- Weapon icons in the bottom-right corner draw each weapon at its own size, the holstered weapon
  at the game's scale and position, and the grenade and equipment boxes and icons at the game's
  sizes. An empty equipment box is dark.
- The small lines under the grenade box show which grenade slot is selected and whether the
  other slot holds grenades.

Fixes:

- The Threat Sensor no longer sits in your left hand; it shows only while you deploy it.
- A stray weapon no longer appears in front of the camera on a film's last frame.

## 0.2.7

- Footsteps play when a foot lands on screen. They used to run on their own beat, out of step
  with the legs, and restarted after every stop, landing or slide.
- Shooting a grenade on its pad in a matchmaking film now draws its blast and plays its sound.
  Stored matches re-decode once when you next open them.
- Grenade and equipment pads: the items on a pad take the game's own pickup outline and color,
  the pad's glow shows when the film's grenades confirm it, Forge pads draw their light cones
  instead of a lens flare, and the items sit at the right height.
- Map spotlights aim the way the game aims them.
- Nameplates whose emblem name has capital letters load.
- Rendered videos match the viewer's contrast. They are now standard limited-range video, which
  every player reads right; before, most players crushed their shadows and highlights.
- Render video ends with Save as: pick the folder and the name instead of a file dropped in
  Downloads.

## 0.2.6

- The followed player's Halo nameplate shows over the view: their emblem, gamertag and service
  tag on the nameplate they wore in that match, as the game draws it. It is in exported videos
  too. Turn it on or off under Overlays in the settings, and put it in the bottom left (the
  default) or the top left.

## 0.2.5

- A new timeline. It is a thick lane with one row per kind of mark you have on: kills as green
  reticles, deaths as red X's, medals with the game's own art, grenade throws as grenades, and
  every other kind with its own symbol. Each mark sits right on its moment; click it to jump
  there. The lane darkens while the player is waiting to respawn. A ruler above it marks the
  minutes, and the clock rides the playhead.
- The plate left of the timeline names the followed player, with their team and K / D / A from
  the scoreboard. Click it to follow someone else, from two team columns. The Marks and Finder
  buttons sit above it.
- In free camera the timeline shows the whole match: each team's kills on their own row in that
  team's color, everyone's medals, and every other kind you have on.
- Each team keeps one color whoever you follow. In a match you played, your team is your Friendly
  UI color and the other team your Enemy color, as you saw it in game; in free camera, or a match
  you were not in, the teams take your Observer Team 1 and Team 2 colors. All of them come from
  your Halo settings.
- The controls are one cleaner row above the timeline: camera and view modes on the left, the
  big clock in the middle, speed, sound and the tool buttons on the right.
- The viewer's header shows the map in big type with its mode, and the Hindsight wordmark sits
  centered above the game. Back to the match library is the arrow at the top left.
- The HUD always draws above the 3D name labels.
- Ping markers scale with distance like the game's other markers, and the settings have a HUD
  Marker Opacity slider for them.

## 0.2.4

- Updates come straight from the same `hindsight.exe` the download link serves: the app checks
  GitHub's latest release, downloads its exe, checks it against the SHA-256 GitHub publishes for
  it, swaps it in and restarts. A release is just the exe; there is no separate update file.
  A 0.2.3 copy downloads 0.2.4 by hand once.

## 0.2.3

- Updates install from inside the app: the "Update available" line opens a window with what's
  new and an Update now button, which downloads the new version, checks it, swaps it in and
  restarts (the previous version stays beside it as `hindsight.exe~`). 0.2.2 and earlier could
  only open the download page, so this one version is downloaded by hand; every later one
  installs from the app.
- The update line shows in the match library as well as on the home screen, and the match
  library checks for a new version each time you open it. The line no longer misses an update
  when GitHub answers slowly at start.

## 0.2.2

- Export film opens its save window again: the window was closed by the app before it showed, so
  every export failed with "file dialog: Show 0x..." since 0.2.0.
- The match list ends with "Load older matches" (Up/Down and Enter or a click), for your own
  matches and a searched gamertag's, so older matches load without a map or mode filter.
- The home screen's credits sit under the main menu at every window size and no longer draw over
  the Match storage tile.
- A film export or import that fails says what happened in a plain sentence instead of a raw
  system error; the details go to the log.
- When the app's background server stops answering, the match library says so and asks you to
  restart Hindsight, instead of naming a developer command.
- A match download that fails says why in plain words (not found, sign-in expired, service busy,
  no connection) instead of the server's raw error.
- The viewer's settings panel lists the keyboard shortcuts, and the README table now has `4` for
  the orbit camera.

### Look

- The Oddball skull carries the game's own effects: the flames, the shell glow over the cranium,
  the starburst at its forehead ring, the blue cast it throws on nearby walls, and the full-screen
  pulse while it is held. Weapons' idle effects (glows, flames, sparks) play at their own
  attachment points and stop past their distance cutoff.

### Camera scripts

- A camera script plays and exports only its shot, from its first key to its last, instead of
  from the start of the film; the panel shows it as "Shot 1:36 to 1:47, 11 s".
- A new script's name is suggested from the film time ("shot-1m36"), any typed name is turned
  into a valid one ("Kill Clip" becomes "kill-clip"), and a refused name stays in the field
  with the reason shown.
- New scripts move the camera at an even pace along the whole path, easing in and out only at
  its ends, so keys spaced unevenly in time no longer make the camera surge between them; the
  panel's Pace choice switches a script back to timing by its keys.
- "Shot from event" in the camera panel turns the kill or medal nearest the playhead into a ready
  6 s shot: a sweep around the player from 3 s before to 3 s after, kept in front of walls, in
  its own script named after the event, and plays it.
- The camera panel is laid out for a short shot: an empty panel leads with Shot from event (or a
  named script by hand), an open script shows its shot, key count and Play first, key rows take
  two lines, and pace, player segments, holds and the orbit's event shot sit under Advanced.
- The camera panel checks a script's path against the map after each edit: a key whose move
  passes through a wall, or puts the map between the camera and what it looks at, says so in red
  with the times.
- "Shot from event" on a kill no longer follows the victim after they die: from the kill on, the
  camera holds its place and keeps looking at the death spot.
- Render video opens on a short clip, 5 s either side of the playhead (or the open camera
  script's shot) instead of the whole film, and each bound has -1s and +1s nudges.
- After "Save video", the export dialog says where the clip went: "Saved to Downloads: <name>".

## 0.2.1

### Look

- Hindsight has its own logo and app icon: the exe and taskbar icon, the browser tab, the top bar
  and the home screen.

### Loading and performance

- Every player's first-person armor is painted while the match loads (in matches of up to 12
  armored players; larger matches paint the rest in the background after the match opens), so
  switching to another player in first person shows their own armor at once, never raw or grey.
- Switching the followed player in first person no longer freezes while the new player's arms
  and weapon compile: the switch shows copies prepared at load until the new paint is ready.
- After the app reloads itself following a graphics driver reset, the player you were following
  is prepared during the load instead of freezing the view for several seconds after it.
- Less memory on the GPU and in the app: map geometry that is only drawn leaves the CPU once it is
  on the GPU (about 0.25 GB on Live Fire), texture arrays no longer reserve twice their room
  (about 0.2 GB), and an anti-aliasing mode that is off no longer holds its screen-size buffers
  (about 0.15 GB). On Live Fire the page settles at about 4.4 GB, down from about 5 GB.
- Where you pick the texture quality, the app now says that High uses about 6 GB of video memory
  and that an 8 GB card should pick Standard (the default, about 4.8 GB).
- First-person arm armor pieces use their full-resolution textures.
- With Diagnostics on, the first-draw watch no longer adds freezes of up to 1.5 s.
- Much less memory per open match: sounds are decoded in a window around the playhead instead of
  every sound the match plays (about 0.85 GB on Live Fire) or every sound layer of the install
  (about 1 GB before that), and the loaded map file (about 1 GB on Live Fire) is no longer kept
  in memory after the map is built.

### Viewer

- The 3D view now keeps the game's 16:9 frame by default, letterboxed in a window of any other
  shape. If you already turned the 16:9 lock on or off, your choice is kept. The resolution cap
  stays off (Native) by default.
- After the 3D view changes size, the HUD no longer leaves a stale second copy of the shield bar
  (or other HUD pieces) in a corner.
- The HUD and the first-person view now agree on the frame a weapon is switched, picked up or
  dropped: a weapon's scope or ammo no longer shows for a moment over an Oddball skull or flag
  still in hand.
- With a player selected, the timeline's marks show only that player's events (an Oddball
  pickup, a flag grab, a grenade), and the marks menu counts only those. Events that belong to no
  one player, such as a team's score or a zone capture, still show. With nobody selected, every
  player's marks show as before.
- The match ID in the top bar is labeled "Match ID:". A click still copies the ID.

### Films

- An exported `.film` now carries each player's armor and the match's game variant, so players in
  a shared film draw in their own armor instead of the default one. Films exported before this
  still import, with the default armor as before.

## 0.2.0

This release replaces most of the viewer's guessed and hand-tuned look and feel with the
game's own decoded data: color grade, fog, sky, Forge lighting, decals, particle effects,
sounds, vehicles, Spartan coatings and Active Camo are now drawn and played from what the
game files actually store, instead of an invented stand-in. The app is renamed Hindsight.

### Maps and geometry

- Forge weapon racks, spawn pads and other placed props are now posed by the game's own
  animation clips instead of standing still, and Forge maps light from their own baked
  lighting probes instead of a stand-in.
- Beyond the ranked maps setup builds, a map now builds only when a match actually needs it,
  instead of every map building up front, and a queued build can be cancelled; an out-of-date map updates itself
  in the background instead of needing a manual Update button.
- Map surfaces and animated props shade on the game's own vertex normals instead of
  recomputed or flat ones; terrain textures vary using the game's own texture-bombing data
  and blend height layers the same way the game's composite does; grass and clumps get real
  normals and tangents instead of a flat approximation and light correctly, flipped on back
  faces.
- A surface stretched across a large area keeps its native texture resolution on the High
  setting instead of being downscaled, and a mesh keeps its finest level of detail instead of
  silently dropping to the wrong one, or the wrong fallback, when nothing fits.
- Weapon rack guns hang at their real mount point with baked lighting and a stencil outline,
  instead of a ghost box; Live Fire's stand-in proxy shells are replaced by the game's real
  meshes, fixing a soft wall and poster flicker there.
- Decals: mud footprints and similar decals are masked to their real shape instead of solid
  blocks, masked decals draw their actual artwork instead of a flat tint, torn posters clip
  to their real shape, tinted decals (such as the blue AXYS logos) keep their tint, a wall
  can carry several layered decals that blend correctly from their own transparency, and
  decal prints baked into a level's sheet are now decoded and drawn.
- Plants and other objects placed many times over (foliage, railings, repeated props) are
  now drawn as instanced batches that pick the game's own distance-based level of detail,
  instead of one full-detail copy per placement, which also improves frame rate on maps with
  heavy foliage.
- Glowing (emissive) surfaces are capped at the brightness the game itself stores and decode
  self-illumination for more of the game's shader types, instead of guessing or staying flat;
  a map's plain-colored and glowing surfaces now merge into fewer draws without losing that
  glow.
- Glass: Recharge's long hall windows show the outside instead of a faint film drawing as a
  solid wall behind the glass, and the Whirlpool's slats draw as solid metal instead of blue
  glass.
- A grenade dropped by a dead player is now read as an item drop rather than a mistaken
  equipment placement.

### Lighting, sky and atmosphere

- Map surfaces reflect each level's own baked reflection cube maps and reflection probes,
  captured at the game's own strength, picked per pixel from whichever probe is nearest, and
  read in the correct light space instead of an already brightness-adjusted picture; a probe
  behind the surface it would reflect gives way to the next game probe in front of it, and a
  Forge map's probes are recaptured after its Forge layer is placed, so an enclosed arena is
  no longer lit by the open sky that used to sit behind its walls.
- Players, the first-person rig, and third-person characters now pick up the level's own
  reflection probe and the game's own character lighting, instead of generic scene light, and
  take the sun's own shadow; a model with no normal used to make the shadow test read as
  undefined, so a Spartan standing in direct sun could show only lamp and ambient light with
  no sunlight at all.
- The sun's direction on each map now follows the game's own hour-angle and season data, its
  color comes from the game's own lighting palette, its light reflects with the game's own
  specular lobe, and the shadow-casting sun tracks the level's own defined sun (probed from
  the baked Sun on Recharge) instead of a placed guess.
- Lamps (the point and spot lights placed in a level) take their color, range, intensity
  function, dimmer, falloff and shadow behavior from the game's own lamp data: a lamp casts a
  shadow only when the game marks it as one that should, its specular highlight matches the
  game's lobe shape, and foliage lit by a lamp lets light wrap around and pass through it the
  way the game's shader does.
- Forge-placed lights now read their brightness, cone angle, projected gobo pattern and aim
  direction from the game's own light properties instead of a guessed default, draw their own
  visible light-ray cones, and matching Forge spot lights cast their own shadows with the
  game's own filter and fade.
- Each map now shows its own color grade exactly as the game stores it (the grading lookup
  table, highlight roll-off, and the game's own SDR paper-white and gamma), and each level's
  own camera exposure settings can switch the view's exposure. Screen brightness
  auto-adjusts by metering a lighting-only image the way the game's own exposure system does,
  using each map's own sensitivity and brightness settings and (on Forge maps) the map's own
  exposure settings, now on by default on every map; a map with no stored settings falls back
  to the same engine default the game uses. Light cones (equipment and weapon pad glow,
  grenade dispenser glow) take their brightness from the game's own manual exposure setting
  instead of the viewer's general light compression.
- Fog and haze: levels draw their own height and depth fog, decoded per pixel the way the
  game's shader computes it, with the game's own colors and distance ramps, thinned by the
  game's terrain density factor and measuring its height from the map's terrain instead of a
  fixed plane; outdoor haze uses the game's real Bruneton atmospheric-scattering model,
  marched slice by slice along the view ray and lit by the sky ambient term multiplied by the
  level's own Sky Tint, matching the game's math.
- Each map's sky is drawn from its own data: the painted Forge canvas sky dome or sky cube the
  map references, any procedural sky layer over it, and the sky's own term and light-bounce
  tint feeding into the map's baked lighting, instead of one shared sky picture reused
  everywhere; sky visibility under an open roof follows the game's own bias formula.
- The viewer can render with the game's own temporal anti-aliasing (TAA), fed by real motion
  vectors from players, the first-person rig, vehicles and projectiles, with a Sharpening
  setting for the game's own post-TAA sharpening pass; its antiflicker and dither terms match
  the game's own resolve pass.
- Ambient occlusion now dims only indirect lighting, matching the game, instead of darkening
  everything, and particles draw after it is applied so it no longer incorrectly darkens them.

### Materials and surfaces

- Layered map materials reflect using the game's own F0 reflectance value, read their
  roughness and metalness switches the way the game does, read the correct texture coordinate
  set and texture rank for each layer, and carry the shader's declared processing kind instead
  of one generic blend rule; merged layered surfaces draw the shader's own detail-block
  overlay.
- The game's screen material family (scanlines and blend weight), forward water (so water is
  never mistaken for glass), and street and puddle wetness/gloss are now decoded and drawn;
  the game's own UI screen format, used for reticles, scopes and the HUD, is read directly.
  More of the game's own compressed texture formats pass straight through to the viewer
  instead of being re-encoded.
- Holographic signs draw their border mask and sit in front of the surface they are mounted
  on. Forge materials draw the style their own named palette assigns, instead of a default
  style or an untinted swatch, and a Forge swatch's style tint now keeps each color's relative
  brightness so a painted pattern (such as Design Grid's floor lines) still reads.
- First-person and weapon decals draw with their real coverage and artwork instead of as
  grey slabs or a flat tint (the Plasma's ground decals included), and a handful of weapons
  whose shot texture tables were out of order now read their uncompressed texture arrays
  correctly.

### Weapons

- Every weapon's projectile now flies and detonates using the game's own effect data, with
  the shot's real GPU particle generators, cheap shot-effect lights, and lens flares where the
  game's data has them, instead of a simplified stand-in. The Shock Rifle fires the game's own
  beam in its correct color, the Sentinel Beam draws its own firing effect, and the Energy
  Sword's blade draws the game's own Hologram material with its idle plasma arcing across the
  blade gap.
- Aim-down-sights is now always the weapon's own decoded sight screen, with no hand-drawn
  overlay left for any weapon: the Shock Rifle, Skewer, Stalker and Vestige draw their real
  sight screens, the Shock Rifle's vignette comes from its own sight screen, the S7 Sniper's
  scope lens renders with the game's own lens shader, and scope zoom is read from the weapon's
  own sight data instead of a lookup table. Scoped weapons draw their own attached sight
  objects (the Bandit Evo's Holopoint, the BR75's scope), and the Bandit Evo's Holopoint shows
  its real paint coating instead of a plain grey model.
- The Stalker Rifle's heat bar is now simulated from the game's own heat rules. Each weapon's
  real magazine size is read from the game for the HUD instead of a guessed number, and a
  weapon's bullet impact effect is read from its own material data instead of a default.
  Vehicle-mounted weapons get their own shot-table entry so their effects key off the right
  weapon.
- Weapon charms now swing on the game's own two-body hinge physics instead of hanging still,
  collide with the weapon's own body instead of passing through it, and take the weapon's own
  lighting, drawing their own metal and gloss instead of a flat color.
- The first-person MA40 now wears the player's own weapon coating, matching the world model.
  The first-person weapon and arms pick up the level's own reflection and the sun's own
  shadow instead of reading flat, with anisotropic filtering on first-person textures too; a
  ghost outline that could trail onto nearby walls while moving is gone, an ambient-occlusion
  fix. The Shock Rifle, Sidekick and Bandit get hand-tuned first-person grips as their default
  pose.
- First-person strafe (moving left or right) now plays its own sway, and a crouch jump no
  longer shows the slide pose while airborne; the game's crouched airborne animation plays
  instead.
- Players' bodies and first-person arms draw the game's combined health-and-shield visual
  pass. Reticle Outline Thickness and Opacity, and a UI Bloom setting matching the game's own,
  are now exposed as viewer options, with the outline opacity's default matching the game's
  own default of 60.

### Equipment and grenades

- Equipment the player is holding or has equipped is now drawn on them (instead of being
  invisible), with the gadget's own attach effects such as glows and trails; a camouflaged
  holder's equipment and weapon glows dim correctly, matching the Spartan under them.
- The Quantum Translocator's thrown anchor, teleport effect, tether beam and carried shell are
  all read from its own game data and drawn, including its beacon-out screen flash in first
  person, and the Grappleshot pulling in a pad weapon hangs it on the arm and reels it to hand.
- The deployed Drop Wall now draws the game's own model and energy-shield material.
- Shield break, recharge and the overshield effect each draw from their own real game effect
  generator: a shield break throws team-colored sparks and plays its particle systems and
  electric arcs directly on the player's body, a fully broken shield shows its depleted energy
  loop instead of nothing, and breaking a shield floods the screen the way the game's own
  screen effect does; an overshield pickup no longer stacks an invented shimmer on top of the
  real decoded one.
- Grenades sitting in a dispenser play the game's own resting effect for their type (the
  plasma grenade's faint blue sparks and small glow light among them) and looping effects
  first seen paused or after a seek now show their particles at once instead of starting
  empty; dispensers glow with their own effect and a blue rim instead of red, find their real
  socket joints so the right number of grenades shows, and hold the grenade type their own
  placement data names instead of a hard-coded one (Spike grenade pads no longer substitute a
  Frag). Grenade blasts scorch the ground and nearby walls along their real blast direction
  and their sparks collide with the map instead of passing through it; the Frag's blast cloud
  now plays at the game's own faster, smaller timing.
- Active Camo now draws the game's own screen-space distortion effect on a cloaked Spartan,
  using the level's own distortion texture, instead of flat transparency, and a camouflaged
  player's own weapon and equipment glows go dark the way the game's do; blended armor decals
  correctly stay hidden while camouflaged instead of showing through.
- The first-person shield bar refills all the way after damage. The game records the shield
  twice per replay frame, and the replay kept only the first of the two, so a recharge whose
  last step landed second stopped at 98% (common on Empyrean); each frame now takes its last
  shield reading. The shield bar fills from the left and empties on a break, sized to match
  the health strip, and a low shield no longer turns the bar a washed-out red: the game's bar
  has no low-shield color, so a low bar stays blue and short, with red coming only from the
  shield just lost and the empty-shield alert, as in the game. Broken-shield arcs are now
  colored by the affected player's own team.

### Effects

- Particle effects now read their collision response, near/far fade distances, tint and
  alpha remap, and motion (self-acceleration, positional offset, movement-template drag) the
  way the game's own particle data describes them, instead of an approximation or a pop in
  and out; tinted, radial and lit particle shader styles are now decoded and drawn, not just
  the basic kind, and sword/hammer-style sprite quads sit correctly across their prong gap.
- Effects the scenario places directly in a map (sparks, mist, glows) are now drawn and on by
  default, honoring the game's own live-forever and no-velocity flags and skipping placements
  the game itself never auto-creates; Recharge's six lit room layouts and their near/far fades
  are decoded and drawn. Small bright particles are pre-filtered before bloom the way the
  game treats them, now on by default.

### Spartans and vehicles

- Vehicles and vehicle-mounted weapons are now built through the same decode pipeline as the
  weapons, with real damage states and chassis weapon-mount markers so mounted guns sit in the
  right place; the Falcon, Shade and other turrets draw their real game models instead of
  placeholders, and the Razorback draws the Warthog's real unarmed chassis.
- Vehicles face the way they drive instead of backward, stand on the ground instead of hovering
  a little above it, and the Warthog's driver, passenger and gunner, the Ghost's pilot, and the
  gunners of the Shade Turret and fixed turrets (such as the Scrap Cannon) sit at the game's own
  seats in its seat poses, the driver and gunner with empty hands. The Shade Turret on Deadlock
  draws its emplacement instead of a placeholder box, its shield plates drawn with the game's own
  orange energy-shield shader instead of a white stand-in, and vehicle models rebuild when their
  data changes instead of keeping an old copy.
- Vehicle engines fade with distance by each engine sound's own game attenuation, instead of
  every driven vehicle playing at full level across the whole map.
- The death camera now holds the death spot and can orbit it freely, sits low near the body
  after a short blend from the eye, and centers on the ragdoll instead of clipping into its
  head; spectators draw the game's own spectator outline style. A teammate's colored outline
  is a clean silhouette line again, with no accidental tint or fill bleeding over their whole
  body.

### Objectives and game modes

- The Capture the Flag flag, the Oddball and other objective props now show their real
  in-play effects and sit on the ground with their real game model instead of a stand-in.
  King of the Hill and Strongholds zones draw the game's own glowing wall visual, chosen by
  each zone's declared object type, and Strongholds zones show as neutral (no team's color)
  before anyone has captured them, as in the game.
- Flag, Oddball and other objective waypoints, including the carrier's own navpoint marker,
  are now drawn from the game's real navpoint tag data, with each zone's real upper and lower
  height bounds, shrinking with distance by the game's own navpoint scale and tinted the way
  the game tints them (the neutral Oddball waypoint is a dark diamond with its white skull,
  not a solid white one).
- A match's game mode and declared match info (score target, time limit, overtime, loadout)
  are now read from what the film or match itself declares, instead of being guessed from
  event patterns or a hard-coded table; a taken power weapon's waypoint hides correctly and
  only returns once its respawn is actually known, and Capture the Flag films missing a
  capture-burst event still decode their flag carries correctly.

### HUD and overlays

- Walking up to a weapon now shows the game's own pickup prompt and damage-type glyph, read
  from the actually drawn pads; the game's two ping marker types are drawn from their
  navpoint tags with feed lines, and players show the game's own teammate (X) and engagement
  markers. Objective and ping markers follow the game's rounded-rectangle screen clamp at the
  edge of the view, as weapon pad markers already did, now read from the vertex shader
  instead of a CPU approximation, and a taken weapon pad's marker stays hidden until 10
  seconds before it respawns.
- HUD text (medal feed, scores) renders in the game's own fonts, the medal feed draws from its
  real screen data with a new HUD Opacity setting, and the shield and score bars are drawn as
  the game's own warped screens instead of flat rectangles, with the score bars' team emblems
  and brighter center band. HUD elements draw with the game's own per-pixel screen warp and
  composite their glow in linear light, fixing washed-out brightness, and additive HUD
  elements with an opacity above 1 keep brightening correctly instead of clamping.
- Every hip reticle is drawn from the game's own screen data, including the sprint dot it
  collapses to while sprinting; landing a hit or kill shows the game's own reticle hit tick
  and kill marker, with a distinct tick for a headshot kill, and the reticle and scope
  on-target highlight use the viewer's own correct enemy color. The held-weapon HUD icon now
  draws the game's real line art at the game's real width.
- Hip reticles bloom the way the game's do: every shot adds the weapon's own firing penalty and
  the bloom recovers at the weapon's own rate, so a reticle opens during a burst and closes
  after it, sized on screen by the game's own projection. The Bandit Evo, which has no bloom in
  the game's data, keeps its small inner ring. Hit ticks are the game's tapered wedges, starting outside the reticle and running
  outward, leaving its center clear. In the viewer and the video export.
- At HUD Opacity above 100, the score bar's fills and the kill feed's backing plates and weapon
  icons brighten and turn solid the way the game's do, instead of staying see-through.
- The equipment pads glow again: their ring, light cone and lens flares had been hidden by
  their own pads. Grenade dispensers glow like the game's too, and the item outlines drawn on
  pads are corrected. Battery weapons (the Plasma Pistol, Disruptor and others) show their
  remaining charge as a percentage read from the film's own battery gauge, a weapon with a
  charge-up effect plays it for every charge held, and a charged Plasma Pistol shot is marked
  as charged. Forge-editor-only objects (markers and helpers not present in the played game)
  no longer render, and the scoreboard's team headers fill with their own team color.
- The health strip under the shield bar takes the game's own colors (amber over black when
  empty, paling toward white as the shield returns, lost health in red), and the first-person
  shield bar is thinner, bowed down toward the middle, and a paler steel blue, matching the
  game; video exports draw it the same way. The weapon in hand is drawn at the game's own
  size in the bottom-right corner (stockier weapons such as the Shock Rifle no longer look
  compressed), and the HUD keeps its size after the window is resized.
- The kill feed now shows every kill, death, medal and mode event the film records, including
  unnamed medals and life-end events, names a killer even when that killer never died, and
  resolves nearly a thousand previously weapon-less kills from the game's own stored damage
  data; the Bandit, Spike grenade, Falcon grenade launcher, Scrap Cannon and boarding-melee
  kills now show their correct attribution and icon.

### Sound

- Sound now comes from the game's own audio, read from your install: every weapon fires with
  its own shot and its tail, near, mid and far layers for other players fading with distance
  and the shooter's own version for your shots; grenades and explosions play their distance
  layers and ring out in the room's reverb; footsteps and movement, vehicles, equipment, the
  announcer, and each map's ambience with its placed emitters all play from the game's data.
  The game's own audio settings (master, music, dialog, sound effects, hit detection,
  ambience, dynamic range) and its compressor are applied, in the settings drawer's **Game
  audio** section.
- Rounds passing a followed player now play the game's own projectile flyby sound, timed to
  the round's real speed, and every sound carries its own max radius and mix level from its
  real audio bus path (shots, steps, reloads, ambience) instead of one flat volume. The
  shooter now hears their own hit, kill, headshot, shield-break and friendly-hit confirms.
  Jump and fall landing sounds, a slide's scrape timing, and the Translocator's teleport sound
  timing are all fixed, and a destroyed vehicle's explosion now plays from the vehicle instead
  of the camera.

### Film files, playback and export

- Matches can be shared as files: **Import film** in the match library opens a `.film` (one
  exported here, or another theater film file) and **Export film** saves a stored match as
  one, from the library or from the match view itself. A film that does not name its map asks
  for it.
- The video export is now named **Render video** (with its own icon), so it is never confused
  with the **Export film** that saves the `.film` file; the two sit side by side on the match
  view. The 3D view can be locked to a 16:9 aspect ratio for export.
- Rendered videos carry the same sound as the viewer, heard from the export's own camera,
  and the same HUD: minimap, score bar with its objectives, shield, navpoint and pad markers,
  and the medal and kill feeds, at the sizes the viewer draws them.
- A match can be opened directly by typing its ID into the match list's search box, and any
  recorded event can be found and framed directly from the timeline, by keyword or filtered
  by kind.

### Loading and performance

- Opening one match after another no longer piles up memory: each closed match's sound player
  is freed (its audio compressor kept the whole closed audio graph and every decoded sound
  alive, about 0.6 to 0.7 GB more per open). Reopening a match also no longer keeps the first
  match's map model alive (about 280 MB).
- A freeze of about half a second when the reticle first changed (seen on Live Fire) is gone: the
  reticle's images are now read on the CPU instead of waiting on the GPU.
- A map texture that fails to load is skipped and listed in the load report instead of failing
  the whole match; after earlier matches on the page, a load that misses textures or fails is
  retried once on a fresh page.
- Streets' frame rate roughly tripled (52 to 65 fps instead of about 21) from a round of
  rendering optimizations, and splitting Live Fire's merged shader cut its cold load link time
  from about 107 seconds to about 65. Players hidden behind the map are now detected with real
  GPU occlusion queries and skipped in the main view by default.
- The first start after updating builds the first-person weapons faster: weapons that share a
  rig (the same model and animation) read it once, build the ranked set first, and build side
  by side in the background; vehicle models are decoded once each and built in parallel, and
  texture encoding results are cached by content and shared across map and variant builds so
  repeat builds skip re-encoding.
- Shader compilation now happens in parallel ahead of probe captures and warm-up draws, the
  app's GPU shader cache limit is raised to 256 MB, and every weapon idle effect, grenade idle
  effect, and followed player's rig is fully prepared during the initial load screen instead
  of on first use, so there is no first-play stutter. A single load bar now covers the whole
  match open, tracking shader compiles and each map's own phase timings for a more accurate
  progress.
- Painted weapons and Spartan armor merge their geometry by default, cutting many small draw
  calls into one; a map's static see-through glow surfaces draw in far fewer calls, its plain
  color-and-emissive surfaces merge across materials, and all of a map's reflection probes
  pack into a single atlas with their lighting values read from shared tables, picking the
  nearest probe per pixel directly in the shader. Ragdoll physics and particle spatial
  structures now run on a background worker instead of the main render thread, texture
  decoding happens off the main thread, and screen auto-exposure is metered four times a
  second instead of every frame.
- The app refuses to open its window on top of a running copy of a different build, instead
  of two windows competing for the same match's data.
- Two more preparations moved into the load: Active Camo's look on weapon charms, which froze
  the view for about two seconds the first time a followed player cloaked, and every weapon
  each player carries, which froze the view briefly at a weapon swap.

### App, setup and branding

- The app is renamed to Hindsight; the exe is now `hindsight.exe` (older builds are
  `installation-08.exe`), with its own black-and-gold logo, app icon and UI color scheme, and
  a credits corner naming the maker and the projects it thanks. The repository moved to
  `llampwall/hindsight`, and the app's update check and support links point there too.
- First-run setup now builds every shared step and the ranked native maps up front, rather
  than on the first match, and reads the player's own Halo settings (including the HUD feed
  plate) as sensible defaults. A Resolution setting caps the 3D view's render size at 1440p or
  1080p for a higher frame rate on large screens; the view itself always follows the window as it
  is resized.
- The match library is redone: rows show each match's map, mode, date, score and result, All
  and Stored tabs switch with Left/Right, and score lookups are queued and cached. The top bar
  keeps the texture setting on the left and signs out from a small exit icon beside the
  gamertag, and the home screen shows an available update in the top bar.
- The match list shows final scores on matches not yet fully stored, can be filtered by map
  and mode, and a fetched match shows its real build progress instead of snapping back to a
  Fetch button; the map picker no longer confuses built and unbuilt maps, and the app no
  longer silently queues the five most recently played maps at every startup, and setup
  screen status rows display correctly instead of being truncated.

### For contributors

- Several schema and build-format numbers moved (replay document, film facts, map build
  format, weapon library schema, server routes, viewer scene files); every bump invalidates
  its matching cache, so old replay documents, map builds and weapon libraries rebuild rather
  than migrate. The vendored film decoder gained new published fields (declared game mode and
  match info, zone object type, dispenser grenades, pings, stuck-projectile poses, point-blank
  detonations with no flight, entity damage on things with no life track, and a kill damage
  modifier), and several existing fields were fixed to stop dropping or miscounting records
  (fire records anywhere in a packet, kill lines for a killer who never died, several kill
  icon mappings). Hand-drawn weapon-sight overlays are gone entirely, so there is no old
  overlay path left to hook into, and a mapping layered on top of the decoder's own kill-feed
  resolution may now double-handle cases the decoder resolves itself.

## 0.1.2-test.2

- The Shock Rifle's diamonds shrink with each shot in first person, as in the game (12 rounds, 3 a shot). The Stalker Rifle's heat bar and the window behind the Commando's digits stay as before. The first start after updating rebuilds the first-person weapons once more.
- A player held in a camera script no longer floods with their team color when the film shows them taking a hit at the hold's moment.
- A camera script can be rendered and its clip saved from a link, without clicks, for tools that render on their own.

## 0.1.2-test.1

- The ammo counter on the BR75, Bandit and Commando shows your magazine in first person, the same number as the HUD, counting down as you fire and refilling on reload. It used to read 00. The digits are the game's own. Weapons held by other players and weapons on the ground still read 00, and the Stalker Rifle's and Shock Rifle's gauges stay as before. The first start after updating rebuilds the first-person weapons once.
- Camera scripts: a Camera script button beside Export opens a panel to build a camera move from keys captured with the free camera (button or C), then play, preview, save and delete scripts per match. A script can ramp the film into slow motion or freeze it while the camera keeps moving; sound goes silent wherever the speed is not normal.
- Holds: a camera script can take a player out of the film and pose them, with a gameplay idle or one of the game's emotes, stances and idles, turned to face the camera if you like, then blend them back into the film.
- The video export can render the open camera script, and can export a clean frame with no HUD, name tags, minimap or panels, for footage you composite graphics onto later. A script export that changes the film's speed is silent, and the export dialog says so.
- Player outlines are thinner (1 px).

## 0.1.1

Everything in 0.1.1-test.4 through 0.1.1-test.12 below, plus:

- Reflections come from the nearest capture point on every part of every surface. Test.12 did this only for most of the map's surfaces; the rest (on Streets about a hundred, among them glass) still reflected one capture point across their whole length. On every map.

## 0.1.1-test.12

- The shield bar is blue again. Since test.10 it read as a pale grey hex pattern: the game's bar bitmap leaves the inside of its hex cells mostly see-through, so our blue fill barely showed. The bar now keeps the game's shape and hex pattern with a solid, brighter blue fill, in the viewer and the video export. The blue is set by eye, not taken from the game.
- The score bars show the team emblems from the game, the eagle and the cobra (and the other teams' emblems in matches that use them), at the outer end of each bar, in their team's color. In the viewer and the video export.
- Each score bar has the game's brighter band through its middle over a dim team-colored body. In the viewer and the video export.
- In first person, the view floods with your team's color for half a second when your shield breaks, as in the game. In the viewer and the video export.
- The score bars fill with the game's own meter art, a striped bar with rounded ends, growing from the center as before. In the viewer and the video export.
- When your shield is empty, the frame above the shield bar glows red and the bar's outline flashes red, as in the game, and a red burst drops away from the bar the moment it breaks. In the viewer and the video export.
- An orange health strip shows inside the shield bar whenever the shield is not full, shrinking toward the center as health drops. Its color is matched to game footage because the game's own color setting for it is not decoded yet.
- The shield bar glows, using the bloom settings from the game's shield screen. The glow is brighter for a couple of seconds after the shield refills, as in the game. The blur sizes are not in the game data and are our choice. In the viewer and the video export.
- The Bandit's aim-down-sights view is redrawn from game footage. It has the blue housing with thick corners, the light bars outside the window, filled MAG and AMMO tabs, brighter brackets, and the game's reticle (a ring with four short arcs) instead of a diamond. The view outside the window is darker, as in the game.
- The weapon corner is brighter: the magazine count is near white, and the reserve count and weapon icon are pale cyan at full strength. The hip reticle has a dark edge so it stays visible over bright walls.
- The kill feed sits near the middle of the screen on the left, as in the game. It starts just below the middle and grows downward, with the newest row last. In the viewer and the video export.
- The first start after updating rebuilds the HUD icons once to add the emblems, the meter, the shield glow and the health strip; until then they draw as before.
- Reflections come from the right place. Many map surfaces are one piece across the whole map (Streets' road is about 74 units wide), and each piece reflected a single capture point, often a bright room in the middle of the map. So Streets' roads read white and its walls grey. Each part of a surface now reflects the capture point nearest to it, which leaves Arc Street's road dark wet asphalt. On every map.
- Reflections no longer outshine the game's own light. Where the map's baked light is darker than the reflection captures suggest, reflections dim by the same amount, which takes the white glare off the subway floor on Streets. On every map with baked light.

## 0.1.1-test.11

- The video export draws the shield bar in the game's own shape too, matching the viewer: the same angled ends, hex pattern, draining fill and red band. Exports made before the HUD icons rebuild still draw the old shape.
- A slide no longer sometimes sounds twice. It plays the game's slide-in sound at the start and the surface's slide sound once at the end, as the game's slide events do. The viewer used to also repeat that slide sound along the slide, and the last repeat often landed right on the end one.
- Maps draw their layered see-through surfaces solid again unless they are glass. Since test.10 they all drew as clear glass, which left Streets' wet roads and floors white and stripped layers off walls (on other maps too). Recharge's attic windows stay clear. The first time you open each map after updating, it rebuilds once.

## 0.1.1-test.10

Changes since 0.1.1-test.9.

- The followed player's shield sounds (low, break, depleted, recharge) and own first-person shots no longer feed the zone reverb, as in the game, which switches the room reverb off for both. The shield sounds were sent at full world level before, the shot's thump and click at a low level.
- The shield bar takes the game's own shape, read from your install: the game's shield bitmap, with its angled ends, its shallower middle and its hex pattern, instead of our hand-drawn outline. The fill still drains from both ends and the red band still marks the shield just lost. In the viewer only for now; the video export still draws the old shape. The first start after updating rebuilds the HUD icons once to add it; until then the old shape draws.

## 0.1.1-test.9

Changes since 0.1.1-test.8.

- The whole mix goes through the game's own master compressor (-17 dB, 7:1, read from the install), as in the game. Loud close sounds, your own shots most of all, come down when they cross it, and distant fire keeps its body against them. The volume setting comes after it, so the mix sounds the same at any volume. Not in the video export yet.
- The in-view HUD uses the game's own typefaces, read from your install: Normative Pro for the kill feed, medals, weapon corner and place name, and Industry for the score and clock, as the game's scoreboard names it. In the viewer and the video export. The first start after updating builds them once with the HUD icons; until then, and on an install without them, the old font draws.

## 0.1.1-test.8

Changes since 0.1.1-test.7.

- Each foot step and game shot now feeds the zone reverb at the level the game sets for it, instead of all at one level. The followed player's own first-person shot is dry, as in the game: its tail is in the recording itself. Its thump and click get much less reverb. Other players' shots and the foot steps keep about the same reverb, a few dB more or less each, and it fades with distance like the sound itself. Other sounds are unchanged.
- The followed player's own shots are 4 dB quieter.
- The intro music no longer cuts off: it plays the game's whole multiplayer theme from your install, with the same rise onto the kickoff, and lets it ring out for about ten seconds. Without the theme in the install, the old excerpt plays.
- The grenade box never shows the generic word "Grenades". When the film never says which grenade is selected, the box shows the frags, or without frags the first type carried, so it looks like any other frame.
- The first start after updating extracts the sounds once more.

## 0.1.1-test.7

Changes since 0.1.1-test.6.

- When the followed player's shield drops, a light red band covers the part just lost, as in the game. It holds briefly, then shrinks back to the remaining shield within a second. It shows even when the hit breaks the shield. In the viewer and the video export.
- The grenade box keeps showing the selected grenade after a throw or a pickup. Before, when the player carried two grenade types, a throw could turn the box into the generic word "Grenades" until the next full reading.
- The weapon name tag is smaller, sized to the game's tag (text and dark plate), in the viewer and the video export.
- The followed player's own shots with the 15 weapons that use the game's shot now play the game's first-person version: a stereo take drawn among 30, with the low thump and mechanical click the shooter hears. Test.6 played the far-away version heard at point blank, which lacked the punch (the S7 most of all). Other players' shots keep the layered third-person version, and a shot's level is now set by the loudest it gets at any distance, which brings the S7 up 4 dB. The first start after updating extracts the sounds once more.

## 0.1.1-test.6

Changes since 0.1.1-test.5.

- The weapon name tag no longer pushes the rest of the weapon corner up when it appears: it hangs below the ammo row. It is smaller, as in the game, and sits on a dark plate that fades with it, in the viewer and the video export.
- Footsteps and slides play at the volume the game sets for each one (walking -29 dB, running -11 and -20 dB, sprinting -9.5 and -14 dB, slides -7 dB) instead of a flat -3 dB. They fade with distance on the game's own curves, measured in 3D so a player a floor away is quieter, and fall silent within 5 to 18 units as in the game. A run or sprint step plays its layers together (foot and gear) as the game does. In the free camera, every player's steps now come from where that player is; before, they all played at full volume from the center.
- Running and sprinting are told apart at the speeds the film actually records. Before, most runs played the walking sound.
- 15 weapons now fire with the game's own shot instead of a single file: BR75, Bandit, S7, Bulldog, Hydra, SPNKr, Fuel Rod, Skewer, Cindershot, Heatwave, Disruptor, Mangler, Pulse Carbine, Stalker Rifle and Vestige Carbine. Each shot draws a random take for its near, mid and far layers, so two players firing together no longer phase on the same sample, and the layers fade with distance on the game's curves, so a far shot sounds far. The automatic weapons and four weapons with several shot sounds (Sidekick, Plasma Pistol, Ravager, Mutilator) keep their current sound.
- The zone reverb is 3 dB quieter.
- The first start after updating extracts the new footstep and shot sounds once.
- When the followed player takes damage, a red arc on a ring around the reticle points toward the attacker and turns with the player's view, as in the game. It uses the game's own arc art, size and hit pulse. It shows more of the arc the more damage the attacker's hits did, and fades over 2 seconds. Shown in first person in the viewer and in the video export. Not shown when the attacker is unknown, for self damage or for falls. A grenade or splash hit points at the thrower.

## 0.1.1-test.5

Changes since 0.1.1-test.4.

- Sounds in the world (gunfire, footsteps, impacts, engines, shields) now reverberate like the zone the camera is in. Each zone of a map names one of the game's reverb presets (Streets and Live Fire share four), and the viewer applies that preset's decay, tone and wet level from your install. It crossfades to the next zone's reverb when the camera moves. The game's exact recorded reverb is not decoded yet, so each preset is rebuilt from its measured energy over time and frequency. The announcer, the music and the ambient loops stay dry. The first start after updating extracts the reverbs once. Video export has no reverb yet.
- The video export draws the new HUD weapon corner too: the weapon put away, the one grenade slot, the fading weapon name tag, and the equipment box, which the export used to leave out.

## 0.1.1-test.4

Changes since 0.1.0.

- The ambient sound now follows the map's own sound zones: the viewer plays the background loop of the zone the camera is in and crossfades when the camera moves into another one. Outside every zone, and in the 2D view, it plays the map's main loop. Before, every map played one loop everywhere, and on Live Fire that was the wrong one. The first start after updating extracts the extra loops once.
- Each ambient loop now plays at the game's own volume for it (its Wwise volume, summed with the groups above it) instead of one level for every loop. Ambience is quieter overall, and differs by map as in the game: Live Fire's main bed is 12 dB below Streets'.
- The pre-game screen fits its window: on a short window the roster shrinks to fit and the page scrolls, so the button below it stays reachable. Big-team rosters use tighter rows.
- The window has a minimum size (1024 x 640 at 100 % scale) and a maximum size of 5120 x 2160. A remembered size smaller than the minimum opens at the default size instead.
- The window opens at 1920 x 1080 (at 100 % scale; was 1600 x 900) the first time, shrunk to fit a smaller screen.
- F11 full screen works. Before, it never entered full screen.

- Moving the window to a monitor with a different display scale now redraws the 3D view at that monitor's sharpness. Before, it kept the scale it opened at: moved from a 150 % monitor to a 100 % one, it drew about 2.25 times the pixels the screen needed.
- A match whose Forge objects (crates, props, weapon pads) were built by an older version of the app now rebuilds them when it opens, showing their build progress. Before, the viewer silently left them out until they were rebuilt by hand.
- While the window is being resized (or rescaled by a monitor move), the 3D view now rebuilds its full-screen drawing buffers once, after the size settles, instead of for every intermediate size. For that moment the picture stretches slightly. This takes a burst of graphics-memory allocations off a machine that is already busy.
- The HUD's weapon corner matches the game more closely. The weapon that is put away now shows as a small dimmed icon beside the grenade, and it trades places with the weapon in hand on a swap. The name of the weapon just taken out appears under the ammo and fades out over 2 seconds. Only the selected grenade type shows, with its count, where before every type carried had its own box. The equipment box sits at the far right.

## 0.1.0-test.22

Changes since 0.1.0-test.21.

- The main menu credits the projects the app builds on in its bottom-left corner: LevelUp (JGtm), OpenSpartan (Den Delimarsky), Ekur (The Halo Archive) and SPNKr (Andy Curtis), with a link to the full credits. The links open in your browser.
- Nine more sounds are now built from your Halo install instead of shipping with the app: active camo ending, the shroud screen's deploy, the grappling hook (three takes), the repulsor (three takes) and the equipment pickup. They are rebuilt once on the next start.
- The app no longer ships the eight French end-of-match and round-over voice lines, which it never played.

## 0.1.0-test.21

Changes since 0.1.0-test.20.

- A match that stops loading no longer spins forever. If nothing makes progress for three minutes, the loading screen says which step stopped and to press Ctrl+R. The Forge object build, which runs on the server, is exempt.
- Errors in the app's pages are now written to `server.log` as "viewer error" lines with their details: uncaught errors, unhandled failures, a map that failed to load, and a stalled load. Sending the log is now enough to see what went wrong in the window.

## 0.1.0-test.20

Changes since 0.1.0-test.19.

- Fixed: every match hung on "Decoding materials…" in the packaged app (test.18 and test.19). The geometry decoder's background worker broke when the release build was minified; geometry now decodes on the page itself. On the test machine Vacancy's map decodes in about 1.9 s and an Absolution match is playing in about 16 s.

## 0.1.0-test.19

Changes since 0.1.0-test.18.

Highlights:
- The first start is much shorter: the weapon, first-person and Spartan libraries build on every core, and a bar at the top shows their progress.
- The main menu shows the Installation 08 wordmark.

- On first start the weapon, first-person and Spartan-piece libraries build on all of the machine's cores instead of one item at a time. A weapon in a match you open while they build moves to the front of the queue. A bar at the top of every page shows the progress ("Weapons 84/190") with the note "Optimizing assets. Playback may be less smooth until this finishes." and disappears when the work is done. A clean first start on the 20-core test machine took about 11 minutes.
- The main menu shows the Installation 08 wordmark.
- 24 objective, pad, repair-field and weapon pickup/drop sounds and one end-of-match voice line ("Defeat") are now built from your Halo install, like the announcer and reloads, instead of shipping with the app.
- `server.log` records when each library build starts and finishes and how long it took.
- The film decoder's log and error messages are in English.
- Fixed: the packaged exe was missing the browser-tab icon and other small web files.
- Fixed: after an update the app window could keep showing the previous version's pages until a reload.

### Notes on the parallel library builds

- The weapon, first-person and Spartan-piece libraries now build on all of the machine's
  logical cores at once instead of one weapon/rig/piece at a time, and a weapon the viewer
  actually asks for (a match you open while the library is still building) moves to the front
  of the queue.
  Measured on a 20-core / 64 GB machine, timing a fixed 20-weapon subset of the first-person
  library (a full ~190-weapon run was too long to time twice for this change): 297.2 s wall,
  3.70 GB peak working set before this change, vs. 190.1 s wall, 6.72 GB peak after (about
  1.6x on this small, geometry-read-dominated subset; the per-rig write/compress step itself —
  the real cost at full roster size — went from fully sequential to running all 20 at once).
  Peak memory per worker (~340 MB) stayed well inside a typical 16 GB machine's budget even at
  this machine's full 20-way concurrency, so the default stays every logical core, uncapped.

## 0.1.0-test.18

Changes since 0.1.0-test.17.

Highlights:
- The app is now called Installation 08, with its own icon. The exe is `installation-08.exe`.
- Opening a second match on a map you already visited is much faster.
- The window is sharp on high-DPI screens, and its menus work.

- The app's name is Installation 08, with a new icon on the exe, the title bar, the taskbar and the browser tab. The exe is now `installation-08.exe`; delete the old `infinite-theater-3d.exe` after updating. Your matches, maps and settings stay where they were (`%LOCALAPPDATA%\infinite-theater-3d`).
- Going back to a map you already opened in the same session reuses it: on the test machine a revisited Outlook loads in about 6 to 7 s (11 s the first time) and a revisited Streets in about 7 to 8 s (18 to 20 s the first time). The cache holds up to 3 GB of maps, objects and weapon models.
- Each map's collision index is saved beside it the first time it opens and loaded after that (Streets: under 0.1 s instead of about 2 s).
- The window is sharp at any display scaling and on mixed-DPI monitors.
- The window has a menu bar (File, View, Help) with F11 for full screen and Ctrl+R to reload. It remembers its size and position, opens at 16:9 the first time, and asks before closing while a video export is running.
- Fixed: a weapon rack could vanish after switching matches.

## 0.1.0-test.17

Changes since 0.1.0-test.16.

Highlights:
- The app opens in its own window, with no console.
- Matches open much faster (Outlook about 27 s to 11 s on the test machine).
- Exported videos are about half the size.

- Double-clicking the exe opens the app in its own window (the Microsoft Edge WebView2 Runtime that comes with Windows 10 and 11) instead of a browser tab, and no console window stays open. Closing the window stops the app. Links to other sites, such as the Microsoft sign-in, open in your normal browser. `serve --ui browser` keeps the old behavior, and the app falls back to the browser if the window cannot start. Without a console, the server log is written to `logs\server.log` in the data folder.
- Loading a match is faster: texture decoding uses more of the machine, only the gun on screen holds the loading screen, the other first-person guns load after the first frame, the map's collision index builds faster, armor, weapon and first-person files download in a few bundled requests instead of about 1,400, and the first frame is set up without wasted draws. On the test machine Outlook went from about 27 s to about 11 s and Streets from about 27 s to about 18 to 21 s.
- Map geometry is compressed (meshoptimizer), so map files are about 40% smaller. Maps already built are converted automatically when the app starts, and High texture maps built before this version update correctly.
- Exported videos use a smaller H.264 setting by default, about 45% of the old size at nearly the same quality.
- Exporting a video works in Firefox.
- The Heatwave shows its vent and magazine feed, and its reload sounds play in stages.
- The weapon library's Textures switch sits beside the title.

## 0.1.0-test.16

Changes since 0.1.0-test.15.

Highlights:
- Sticky grenades ride the player they hit.

- A plasma or spike grenade stuck to a player rides on the part of the body it hit (a foot, the torso, the helmet, a hand) until it explodes, instead of staying where it hit. Takes effect once the match is rebuilt.

## 0.1.0-test.15

Changes since 0.1.0-test.14.

Highlights:
- Shock Rifle electricity from the game's own effect.
- Sounds land on time in busy fights.
- Slide-exit sound.

After updating, the weapon and first-person libraries and the footstep sounds rebuild themselves at the first start.

- Shock Rifle: blue electricity crackles inside its barrel housing while it is held, in third and first person, read from the game's own particle effect (its arcs, glowing shell and bolts, textures and blue palette). It goes out while scoped and during a reload. The invented shroud arcs of test.14 are gone. Takes effect once the weapon and first-person libraries rebuild, which happens by itself at the first start after updating.
- A player whose team the match recording leaves unnamed is placed on their team from the match stats; one stored Origin match showed a 4v4 as 5v3.
- Slides end with the game's slide-exit sound (it was silent). The footstep sounds re-extract themselves at the first start after updating.
- Sounds no longer come out late or bunched together when the view is busy: they are scheduled slightly ahead and start on their own moment. In crowded fights, the followed player's own sounds and other players' shots now keep priority over distant footsteps.

## 0.1.0-test.14

Changes since 0.1.0-test.13.

Highlights:
- Streets' signs, screens and neon animate as in game (switch "Animated lights").
- Shock Rifle: electric arcs on the shroud and three-beam shots.
- Sound: other players' sounds come from where they are; vents; CTF announcer calls.
- Texture quality chosen once, on the matches page or at a map's first build.
- Better exports: name tags as on screen.

After updating, the sounds and the weapon and first-person libraries rebuild themselves at the first start. To see the animated signs, the Origin pad fix or the Sentinel Beam glow on a map or Forge layer you already built, rebuild it.

### Look
- The map's self-lit surfaces move as the game animates them: Streets' holographic signs scroll, flicker and change tint, its screens scroll and flicker, and its neon pulses, at the game's own rates, on match time so exports match the screen. A new "Animated lights" switch next to Bloom turns it off. Takes effect once the map is rebuilt.
- Shock Rifle: blue electric arcs flicker around its open barrel shroud while it is held (third and first person), and each shot fires three jagged electric beams to where it lands instead of one straight line.
- The Sentinel Beam's energy parts glow, in third and first person.
- Origin's spawn-end pads no longer carry round sand-colored stacks rising half a meter above them: the Forge cylinders under each pad are sized about their center, as the game does, and now form the pad's stepped top where players stand. The same fix lowers two floor blocks on Outlook and a few cylinders on Solitude to the surface players walk on. Takes effect once the Forge layer is rebuilt.

### Sound
- Other players' sounds come from where they are and fade with distance: grenade throws, weapon and equipment pickups, thruster, grapple, repulsor, translocation, equipment use, wall placement and weapon pad spawns played at full volume everywhere before. Your own player's sounds stay full and centered.
- Other players' gunshots sit clearly below your own: they were as loud as yours up close. Your own reloads no longer move around with the camera.
- Heat weapons (Stalker Rifle, Plasma Pistol, Pulse Carbine, Ravager and others) sound their vent, timed to the vent animation.
- CTF announcer: "Flag taken" for both teams and the enemy's flag capture are called, and flag captures and returns land at the right moment (Fortress CTF: 9 calls instead of 4). An enemy stronghold capture has its line ("Stronghold lost").

### Viewer and export
- Texture quality is a Standard / High switch in the matches page's top bar, and a map's first build asks which quality to build, with the rough time and size of each, so you no longer wait for a Standard build and then a second one for High.
- Exported videos name the same players as the screen, with the same fade at distance, and the name tags take the same share of the picture as on screen instead of drawing too large.

## 0.1.0-test.13

Changes since 0.1.0-test.12.

Highlights:
- Footsteps, slides and landings, from the game's own sounds.
- Night maps light up: signs, billboards, neon, screens and holograms.
- Bloom, and Spartans lit by the map's lamps.
- Glowing weapon light strips and ammo screens, and sharper weapons.
- Origin and other Forge maps: sunlight, backdrop and Forerunner metal as in game.
- A High texture quality setting, with GPU-compressed textures at a quarter of the memory.
- Weapons stay in the players' hands.

After updating, the weapon and first-person libraries and the sounds rebuild themselves in the background at the first start. A map or Forge layer built by an earlier version shows as outdated with a rebuild button, and its build shows its progress; a large map can take several minutes.

- Texture quality setting (Standard / High) in the replay settings. High builds a separate, sharper map file the first time it is chosen.
- Map and Forge variant textures are GPU-compressed (KTX2 / Basis Universal): about a quarter of the graphics memory. Maps built before keep working; rebuilding one compresses it. Map builds take longer (Streets: about 2 minutes Standard, 7 minutes High).
- At High, armor, arms and weapons no longer lose their textures (they ran out of memory behind the uncompressed map).
- Long video exports no longer fail at the end with a size error: the file is written in pieces instead of one block of memory.
- Switching the texture quality during a replay no longer blanks the page; a map not yet built at that quality shows its build button in the viewer.
- The held weapon (and with it the first-person arms and ammo counter) no longer vanishes when the film's weapon readings leave the slot unnamed: picked-up weapons, a single carried weapon, the spawn weapon and weapons named only by their shots are now kept. Across the stored test matches, empty-hand time fell from 7537 frames to 943 (about 0.2% of time alive); what remains is where the film itself says the hands are empty or says nothing.
- Weapons a player only picked up are named (painted, with their icon and ammo counter).
- The Stalker Rifle placed on maps such as Streets (a second weapon id) is recognized: painted, with its scope and ammo counter.
- Spartans, corpses and the first-person arms and weapon are lit by the map's lamps, like the floor they stand on. On night maps such as Streets they read near black on a lamp-lit street before.
- Bloom: lamps and other self-lit surfaces glow (setting "Bloom", on by default).
- Weapon light strips and ammo screens glow (BR75, Commando, Bandit, Plasma Pistol, Pulse Carbine, Stalker Rifle, Shock Rifle, Needler and others), in third and first person. They drew as black glass before. Takes effect once the weapon and first-person libraries are rebuilt.
- Night maps light up: holographic signs and billboards show their picture, neon signs and light strips glow in their color, screens are lit, and the NMPD hologram on Streets is a see-through blue emblem instead of a bright blob (Streets: 257 self-lit materials instead of 35; also a few on Recharge, Live Fire and Aquarius). Signs stay readable rather than glowing white. Their scanlines, flicker and scrolling are not drawn yet. Takes effect once the map is rebuilt.
- Sharper weapons: weapon textures are read at twice the size (four times for the first-person weapon and arms) and GPU-compressed, so they still take less graphics memory than before. The first-person library on disk shrinks to about 40% of its size. Takes effect once the weapon and first-person libraries are rebuilt.
- Footsteps: every Spartan's steps (walk, run, sprint), slides and landings, from the game's own sounds extracted from your install at the server's next start. The followed player's in first person, other players' placed in the world. In the live replay and in video exports. Steps use the game's default surface for now; the step rate is estimated from speed (the film does not record footfalls).
- Forge maps: the sun comes from the map's own Sun Direction, not its base map's, and a weak declared sun no longer turns a daylight map toward night. Origin (sun intensity 2) was dark blue-grey and shadowless; Fortress, Vacancy and Origin take effect once their map is rebuilt. Native maps whose sun is between 2 and 8 (Outlook, Breaker, Forbidden and others) also draw at full daylight now.
- Forge maps: the sunlight takes the map's own sun color (Origin's warm orange), and the map's own backdrop (cliffs, hills) is no longer buried in a dark blue haze past a few dozen meters. Native maps keep their haze.
- Forge maps: Forerunner pieces (hex pillars, supports, platforms, beams) draw their blue-grey Forerunner metal with its panel lines instead of sand-colored stone. On Origin this was about a third of the map. Takes effect once the map's Forge layer is rebuilt.

## 0.1.0-test.12

Changes since 0.1.0-test.11.

- The export dialog's start and end times now match the playback bar (they counted from gameplay start, so they disagreed by the pre-game length).
- The first-person weapon keeps its paint when the arms are repainted, for example after zooming and reloading. It could show plain grey for a moment before.

## 0.1.0-test.11

Changes since 0.1.0-test.10.

### Video export
- Much sharper video. Exports are encoded at constant quality, so moving the camera, other players moving and shooting, and explosions no longer turn the picture into blocks. Files are larger as a result. Browsers that refuse constant quality fall back to a higher bitrate than before.
- Shield sounds are in the exported audio: the low-shield beeping, the shield break and its alarm, and the recharge, for the player followed in first person.
- A finished export now waits in the dialog with a **Save video** button instead of downloading by itself. Chrome no longer blocks the file as an unrequested download, and if a save fails (for example the file is open in a video player) you can click Save again.

### First person
- The first-person arms no longer drop to a floating gun while their paint, armor pieces or arm parts are still loading. They keep the previous look until the new one is ready.
- A coating that finishes loading while the arms are being built is no longer lost.

## 0.1.0-test.10

Changes since 0.1.0-test.9.

Highlights:
- Forge maps now show their real colors and lighting.
- The game's shield bar and shield sounds.
- Callouts for the area you are in.
- Scope overlays per weapon.
- Floating equipment and weapon pads.
- Darker, more dramatic lighting.
- Smooth 60 fps grenades.
- 60 fps video exports with the full first-person HUD.
- Shared match links.

### Video export
- 3D exports are encoded at 60 frames per second (30 only if the browser refuses 60, and the dialog says so).
- Fixed: a 3D export could repeat one early frame for the whole clip when the tab was in the background. Each frame is now read straight from the renderer.
- Fixed: a first-person export started from the 2D view showed the player's own body and the map markers. The export now renders the 3D view and returns to 2D when it ends.
- The exported first-person HUD now matches the live one: the weapon reticle (red over an enemy), the zoomed scope overlays, the area name, and the new shield bar.

### First-person HUD and sound
- The shield bar looks like the game's: a glass bar that drains from both ends and refills smoothly, with low, broken and recharging states.
- Shield sounds for the followed player: the low-shield beeping, the shield break and its alarm, and the recharge.
- The name of the area the player is standing in shows bottom-left, as in game (for example "OVERHANG").
- Scope overlays redrawn from in-game captures for each weapon. The Skewer's first-person model hides while zoomed.
- The camera zooms for the Shock Rifle and both Bandits (it stayed at 1x before).
- Countdown beeps before the match starts. Each map's ambient sound plays under the replay.

### Look of the maps
- Lighting: dark areas are dark again and skylight shadow patterns show on the ground. Recharge's roof over the overhang is dark instead of clear glass.
- Forge maps now look like the game, with their real colors:
  - Every piece is drawn with its own Forge style in the game's Forge palette, so the maps are no longer washed out and grey. That includes the fixed red and blue banners, wood, moss, sand and stonework.
  - Each map uses its own sun and sky settings instead of its base map's, so Fortress is warm and sunny.
  - Foliage cutouts are correct.

### Weapons, pads and racks
- Weapon racks hold their weapon in the right orientation, where the game holds it.
- Equipment pads show their item (Repulsor, Threat Sensor, Drop Wall, Grappleshot, Thruster and others) floating upright, spinning, with a faint glow.
- Weapons on pads and racks are painted with their default coating and no longer cast a stray shadow on the floor.
- Grenades and other projectiles fly and bounce smoothly at the film's own rate.
- Kill feed icons for every kill, solid and pointing at the victim. The followed player's kills are highlighted.

### Playback
- Playback starts a second before the first player moves, skipping the empty pre-match time.
- An honest loading bar that finishes before the countdown.
- Space pauses reliably. Optional FPS counter in the settings.

### Scoreboard and 2D map
- Mode-aware scoreboard columns with personal score, live captures and ball time from the film. Score bars fill in zone modes and use dark team colors.
- The 2D map: a stable picture without foliage or decals, shaded by height, flat even light, level arrows on every marker. Equipment pads are named.
- The minimap's orientation can be locked. Clicking it opens the 2D view.

### Finding and fetching matches
- Search any player's recent matches by gamertag, and open their match following that player.
- A shared match link opens on any install: if the match isn't there yet, the page offers to fetch it and shows the progress.
- Fetches queue instead of refusing a second one.
- Map pictures for the recent-matches list download up front.

### Performance
- Reopening a map is faster: the browser keeps map and Forge variant files and only downloads them again after a rebuild.
- The static map renders into the sun's shadow map once. Forge object layers draw in batches. The minimap's map image renders once per scene.
