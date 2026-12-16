# Made-up audit: SOUNDS (census only, 2026-12-01)

> Snapshot from 2026-12-01 (plus a 2026-12-07 addendum). Kept as a record: it is not current
> guidance. Many rows are marked OPEN/unchecked and are weeks old in a fast-moving area; no row
> should be trusted without re-running the check.

Paths are under `web/src/features/match-replay/sound/` unless noted. "Pack" = the 140 hand-produced
LevelUp files embedded in `internal/sounds/files/halo_infinite/` (NOTICE.md:40: "decoded, assembled
and picked by ear"; one mixed file per gesture, renormalized to -16 LUFS, replaySound.ts:33-52).

`Library` column (re-check 2026-12-01, Library server up, libtool `know`/`tag`/`tree`/`sound`): Library
paths are under `P:\software\infinite-library`; `SOLVED.md:<n>` is `docs/SOLVED.md`.

| thing | what the game data says | what onyx plays (file:line) | made up? | cause | Library |
|---|---|---|---|---|---|
| Distance law for every placed sound WITHOUT a game falloff (grenades, pack weapons, equipment, pads, vehicles' one-shots, knockback, pickups) | each sound's Wwise attenuation (type-14 HIRC curve) via its snd!/lsnd; snd! +0x1c max radius (TODO.md:2878) | `gain = 3/d` past 3 u, no floor; pan width 0.5 (soundSpatial.ts:16-23, 154) | yes | CONFIRMED: only shots, flybys and footsteps carry `falloff` (grep: falloff used only in gameShotSound, flybySound, footstep*). Every other `at:` event (grenadeSound.ts:122,138, padSpawnSound.ts:84, soundPositionOfSlot callers) falls to the invented 1/d | SOLVED: SOLVED.md:5138 (HIRC 14 layout, attenuation id = node prop `0x46` from nearest ancestor; 72,255 nodes resolve), coverage-sounds.md:247-252 (snd! Max Radius `+0x1c`, `SoundLimits`), SOLVED.md:2833 (lsnd `maximum radius`, `lsndLayout`). Code: `mapextractor/internal/himap/wwise_attenuation.go` `SoundAttenuations`, onyx's own `internal/wwise/attenuation.go`. Port: resolve every played event's attenuation, not only shots/flybys/footsteps. Library itself only exposes it (coverage-sounds.md:291) |
| Falloff unit scale | Wwise distance units vs world units: not read | `FALLOFF_UNITS_PER_WORLD_UNIT = 1` (soundSpatial.ts:57) | partly | INFERRED in code (argued from sniper 90 u reach); one constant rescales every game curve. Confirm: engine's position scale in exe (libtool `exe`) | PARTLY: the Library reads curve distances as world units too (SOLVED.md:14350-14357: every flyby curve ends at 6 wu = 18.288 m on 8 weapons, `FlybyRadiusMeters`) / missing: no exe proof; OPEN: the listener/emitter position scale passed to `AK::SoundEngine::SetPosition` (exe `xrefs` on the Wwise position call) |
| Voice threshold | Wwise project volume threshold (not read) | -80 dB `INAUDIBLE_LEVEL` (soundSpatial.ts:63) | partly | INFERRED as Wwise default | OPEN: no Library hit; the init settings live in the exe (AkInitSettings / platform init), an `exe strings`/`func` question |
| Curve shapes | AkCurveInterpolation per segment (read) | non-linear shapes are textbook forms (soundSpatial.ts:70-82) | partly | INFERRED (code says so); linear/constant exact | PARTLY: codes 0-9 named from Audiokinetic's SDK, scaling 0/2 conversions, SOLVED.md:5139-5140 / missing: curved formulas are "approximations inherited from Onyx", unconfirmed (SDK formula or exe) |
| Weapon shots, 21 keys (Bandit/Evo, BR75, Cindershot, Bulldog, Disruptor, Fuel Rod, Heatwave, Hydra, SPNKr, Mangler, Mutilator, Plasma Pistol, Pulse Carbine, Ravager, S7, Shock Rifle, Sidekick, Skewer, Stalker, Vestige) | snd! 3p event: near/mid/far random containers, authored volumes, per-layer falloff, max radius; 1p event (30 takes, no attenuation) | game layers and takes, falloff, maxRadius (gameShotSound.ts:38-87); CONFIRMED key list from installed footsteps.json `shots` | partly | levels re-anchored so loudest layer = 0 dB (gameShotSound.ts:116-117), bus chain/HDR not read (:20-24); `FIRST_PERSON_SHOT_DB = -4` by ear (:100-106); `OTHER_SHOOTER_GAIN_DB = -4` by ear (fireBurstSound.ts:32-45) | PARTLY: fire sounds table and Firing Type (weap `+0x1100`, SOLVED.md:5436-5440), pick plan (SOLVED.md:5117-5137), bus nodes read whole (241 bus, 1 aux bus, SOLVED.md:5143-5144) / missing: bus volumes named and summed (audit i08-internal-port-audit.md:46 row 34: props 0x00/0x17 uninterpreted), HDR window. OPEN: the by-ear -4 dB trims until bus volume is read |
| Weapon shots, pack-only keys: MA40 AR, VK78 Commando, MA5K Avenger, Needler, Sentinel Beam, Energy Sword, Gravity Hammer | CORRECTED (Library): automatic weapons' fire is the weapon tag's own LOOPING fire sound, not an effect: weap `Weapon Fire Sounds` Firing Type 1 -> `lsnd`. MA40 `48c19d2d`: lsnd `5a2b4a0e`/`625034f9`/`3fd85fcd` (3 variations), shell `lsnd a589aa5d`, dry fire `snd! b6a07472` (CONFIRMED `libtool tag 48c19d2d -grep "fire sound"`). Was: "through effects not read here" (internal/footstepsounds/shots.go:13-16) | pack file per weapon, 1.2 s cut, -16 LUFS, 1/d (replaySound.ts:237-266) | yes | CONFIRMED absent from footsteps.json `shots`; onyx's shot picker skips looping records | SOLVED: SOLVED.md:5436-5440 (75 looping fire-sound records over 192 weap; Shock Rifle `lsnd 7da2a96a` `..._player_fire_loop`), lsnd Start/Stop events (SOLVED.md:2829-2833), loop planning (SOLVED.md:5128-5130). Library Bench plays the fire loop while the fire clip plays (SOLVED.md:5506-5512, `GET /api/objects/{id}/animations` `firing`). Commando/Avenger/Needler/Beam INFERRED same table (check `tag <weap> -grep "fire sound"`); Sword/Hammer have no fire sound: their swings are jmad clip sound events (SOLVED.md:5318-5337) |
| Full-auto bursts (infantry) and Sentinel beam | game loop/trigger-rate containers | sustained pack file; beam threshold `CADENCE_FAISCEAU = 30`/s "decided by ear" past the measured families (fireBurstSound.ts:47-53) | partly | threshold hand-picked; beam held as pack file | SOLVED: loop vs one-off vs burst is the record's Firing Type (0/1/2, SOLVED.md:5438-5440); a looping lsnd plays Start Event while held and Stop Event on release (lsnd layout SOLVED.md:2829-2833); continuous containers' trigger rate planned (SOLVED.md:5128-5130). Port drops the 30/s threshold |
| Weapon RANGED variation (volume/pitch) | Wwise RANGED randomizer per container | read from bank (weaponSoundLogic.ts:8-11, weaponSoundVariations.ts) | no | INFERRED only whether per layer or per shot (gameShotSound.ts:27) | PARTLY: base params (props, positioning, RTPC, advanced settings) read whole per node, SOLVED.md:5117-5120 / missing: the Library's plan does not apply randomizer ranges; per-layer vs per-shot unanswered (Wwise applies a node's range at each voice start: INFERRED) |
| Distance "chain" setting (dull/quiet slider) | none (game uses per-sound curves) | -24 dB / 500 Hz LPF at 100% (weaponSoundLogic.ts:53-58, 148-156) | yes | a user effect, not game; stacks on every sound when on | n/a: viewer setting. The game's own low-pass/high-pass curves are decoded (826/714 curves, SOLVED.md:5139): port them and the slider has no game role |
| Master compressor | 480f6a5a: -17 dB, 7:1, 0 s, 0.5 s, +0.5 dB (read) | GAME_MASTER_COMPRESSOR (masterBus.ts:34-40) | partly | CONFIRMED values read; plugin identity inferred; `GAME_BUS_CHAIN_DB = -5` summed for "nearly every sound" (masterBus.ts:17-21,43); one compressor stands in for two buses (:23-25) | OPEN: no Library hit (`know master compressor` empty). Needs the bus tree (bus node parent links and volume prop 0x00, nodes already read whole SOLVED.md:5143) and the FX share-set's plugin id (Wwise Compressor) per bus |
| Flybys (22 weapons) | flyby tag enter/exit snd!, falloff, +0x1c radius; proj initial speed | game takes, falloff, speed (flybySound.ts:2-33) | partly | trigger radius falls back to falloff reach when no +0x1c (INFERRED, :22-26); gravity/speed change parked; carries the by-ear -4 dB | SOLVED: SOLVED.md:14340-14367 `FlybyRadiusMeters`: snd! -> Max Radius, lsnd -> largest attenuation MaxDistance (the Library's rule, the same fallback onyx infers; 6 wu on all 8 weapons checked). Proj `+0x968` -> prjf `+0x10` enter sound. Only the -4 dB stays (bus volume, row above) |
| Reverb send | zone reverb IR x wet level from game chain | game chain minus `REVERB_SEND_DB = -3` by ear (zoneReverb.ts:27-30); bus volume not read; IR not the game's exact recording (:10) | partly | one by-ear trim; reverb bus level unread | PARTLY: the game's IRs are in the banks as 36 embedded convolution impulse tables, counted not decoded (SOLVED.md:5096); onyx is ahead on the reverb share-set (audit i08-internal-port-audit.md:16 row 4) / missing: aux bus volume (the 1 aux bus node, SOLVED.md:5144), IR decode |
| Ambience beds | lsnd loop per acoustic zone, summed container volumes | game loops and gains (ambienceBed.ts:36-41) | partly | output bus not read, `AMBIENCE_BUS_GAIN = 1`; fades/hold/crossfade 0.8/0.25/0.3/1.5 s hand (:42-48) | PARTLY: zones are onyx's decode adopted by the Library (SOLVED.md:2795-2820, `MapSoundZones` plays the smallest containing zone) / missing: bus volume (OPEN as above); zone transition fades are in no Library doc (OPEN: exe or the lsnd's own Stop/transition) |
| Placed level point emitters (levl +0x1dc) | lsnd per emitter, position, Wwise attenuation | not played | missing | TODO.md:2881-2884: needs lsnd reading + curves | SOLVED: SOLVED.md:2806-2812 (`+0x1dc`, 148 B, position `+0x08`, lsnd ref `+0x30`; 148 Recharge / 361 Aquarius / 1975 Drydock), map-module lsnd pick (SOLVED.md:2822-2840, `sound_modules_map.go` `MapSoundModules`). Code: `emetteurs_son_scenario.go` `LitEmetteursPonctuelsScenario`, `effects.js` `MapSoundEmitters` (PannerNode). Not yet heard by anyone |
| Effect start/loop sounds (effe -> lsnd/snd!) | effe root sound list (Library ccabbc5) | not played | missing | TODO.md:2886-2887 | PARTLY: root `+0x70` list (0x6c records, ref `+0x1c`, snd! and lsnd), `ParticleEffect.Sounds` (conn-effe-2.md:31-48, conn-effe-3.md:43) / missing: the record's other fields (marker, start/loop role), no page plays them (SOLVED.md:2925) |
| Footsteps (walk/run/sprint/slide/land/jump) | surface takes, authored volumes (walk -29, run -11/-20, sprint -9.5/-14, slide -7 dB), falloff | game takes, volumes, falloff (footstepSound.ts:77-81) | partly | cadence invented: gait speeds measured from film, `STRIDE` 0.8/1.1/1.4 u, `MIN_STEP_SPEED`, `LAND_SOFT/HARD` ESTIMATED (footstepSound.ts:52-75); surface fixed "default" | PARTLY: Spartan graph `000033ce` clip sound events (frame per clip, 1364 clips with sounds, SOLVED.md:5318-5337, `clip_events.go`); surface: `material_effects.go` kinds unresolved to gaits (audit row 20) / missing: member frame events `+0x10` (type, frame) not read (SOLVED.md:5354-5357): INFERRED to be the foot-down markers that drive cadence |
| Reloads | per-weapon reload snd! takes; level in Wwise hierarchy (not read) | game takes, every reload normalized to -24 dBFS RMS, -1 dB peak (reloadLoudness.ts:5-35) | partly | level is a measured guess (TODO.md:3050); no place/falloff (staged, followed player only, stagedSound.ts:10 INFERRED) | PARTLY: first-person reload clip sound events with frames (Shock Rifle reload clip 48: 7 sounds, SOLVED.md:5393-5395) / missing: level = node volume + bus (OPEN, row "Weapon shots") |
| Hit tick, kill confirm, shield break dealt, friendly hit | desd cases per weapon, Wwise initial delays (read) | game media and delays (hitSound.ts:5-33) | partly | level: file level (no gain read in internal/reloadsounds, CONFIRMED by grep); one-frame kill rule INFERRED (:17,26) | SOLVED: hud-reticle.md:223-352 (desd layout, per-weapon sweep, shield break and friendly hit; `sound ccf58cdb` BR75 tick). Level: OPEN (bus) |
| Shield alarms (low, break, depleted, recharge) | Spartan bank events; recharge switch state set by game code | game events (shieldSound.ts:5-12) | partly | rise chosen by matching bar length "A design choice" (:18-20); `SHIELD_RISE_TAIL_MS = 180` measured; level = file | OPEN: onyx is ahead (`internal/uisounds`, audit row 3); the Library's switch reader can read the container (`wwise_hirc.go` `hircSwitchCntr`) but who sets `hud_shield_recharge` is game code (exe) |
| Grenade throws (4) and explosions (4) | grenade proj/effe -> snd! layered explosion, falloff | pack files, 4 s, -16 LUFS, 1/d (grenadeSound.ts:122,138; replaySound.ts:314-318) | yes | NOTICE.md:40: mixed files the extraction cannot reproduce; time = last replicated position, ~1.4 s early for frag (grenadeSound.ts:26-29) | SOLVED (explosion): Frag `proj 580b8831` `detonation sound` `+0x8e4` = `snd! 22480118`, `submerged detonation sound` `+0x91c` = `snd! ecf7c12b`, loop `lsnd 4537b464`; detonation effe `5251a763`, `565d0231` (-> `snd! bb28f615`); all resolve to bank events (CONFIRMED `libtool tag/tree/sound`). Plan and curve decoded (rows above). The pack's "cannot reproduce" no longer holds. Throw: PARTLY, the Spartan's `throw_grenade` clip events (SOLVED.md:5396). Other 3 grenades: same fields (INFERRED, `tag <proj> -grep sound`) |
| Melee kill | melee damage desd/snd! | pack `melee_kill` | yes | pack file | PARTLY: melee clip sounds per weapon (Shock Rifle melee_strike `snd! 8042fd3c`, SOLVED.md:5395-5396) and jpt! -> desd (hud-reticle.md:223) / missing: which desd case is the kill |
| Coil explosions (4) | exp_single_small_* bank, 5-layer event | pack `coil_*` (replaySound.ts:331-334) | yes | pack mix of the game's layers, by ear | PARTLY: layered Play actions and blend containers planned (SOLVED.md:5125-5130) / missing: the coil object's chain to its snd! (no Library doc; `libtool tree <coil bloc> -only effe,snd!,lsnd`) |
| Camo/overshield on/off, sensor, wall, thruster, translocator deploy/teleport | eqip -> effe -> snd! -> event | pack files (`camo_activate`, `overshield_*`, `sensor_activate`, `wall_activate`, `thruster_activate*`, `translocator_*`) with 1/d | yes | pack; thruster and translocator events found but media length did not match the shipped file (internal/eventsounds/build.go:31-35); rift hit offset 1045 ms measured on footage (riftPoseSound.ts:24-25) | PARTLY: per-equipment eqip -> effe chains (equipment-use-chain.md:124-137; Bench plays the use effects, SOLVED.md:11472-11524); Equipment sound group 30 rows, 29 play (SOLVED.md:5247) / missing: effe sound-list record roles (row "Effect start/loop sounds") |
| Repair field, camo end, shroud, grapple (3), repulsor (3), equipment pickup, weapon stand/drop, pad spawn | snd! events (ids in internal/eventsounds/build.go:87ff) | game media (eventsounds), events chosen by duration match or by ear (padSpawnSound.ts:21,42; weaponChangeSound.ts:21) | partly | media are the game's; level = file (no gain), falloff = invented 1/d; translocator warmup 200 ms is the tag's (translocationSound.ts:27-31) | PARTLY: the 16-entry table is onyx-only (audit row 7: zero Library hits) / the falloff is SOLVED (row 1): port job. OPEN: which event the game fires (eqip/effe chain per item) |
| Vehicle engines (enter/loop/exit, 9 vehicles) | vehicle snd!/lsnd, RTPC-driven engine containers | pack loops, 150 ms crossfade, bus 0.85 "user decision", fades 0.6/0.3 s, move threshold 1 u/s (vehicleEngineSound.ts:16-111) | yes | pack; no RPM/RTPC; no place (INFERRED: no spatial call in vehicleEngine*.ts) | OPEN: Vehicles group 109 rows, 92 play (SOLVED.md:5246); RTPC chunks read raw (SOLVED.md:5119) but not evaluated. Needs each loop's RTPC curves and the game parameter the engine feeds (speed/throttle, exe) |
| Vehicle weapon shots (Ghost, Banshee, Chopper, Falcon, Gungoose, Scorpion, Warthog rocket, Wasp, Wraith) | vehicle weapon snd! layers | pack reconstructions "designated by ear" (vehicleShotSound.ts:13-29); trigger-rate periods read (fireBurstSound.ts:12-15) | yes | pack | PARTLY: vehicle guns are `weap` tags with the same Weapon Fire Sounds table (SOLVED.md:5436-5440; INFERRED per vehicle gun, confirm `tag <vehicle weap> -grep "fire sound"`) / missing: which weap each vehicle mounts in onyx's pack keys |
| Vehicle destruction (6 families x 3) | vehicle death effe -> snd! | pack `vehicle_boom_*` | yes | pack | PARTLY: destruction effect per vehicle decoded (`vehicle_damage.go`, SOLVED.md:10055) / missing: that effe's sound list played (row "Effect start/loop sounds") |
| Announcer calls and medals | announcer catalog lines | game lines (internal/announcer) | partly | level = file, dry, centered (no gain read: grep CONFIRMED); queueing `ANNOUNCER_MAX_WAIT_MS` 3 s hand (announcerSound.ts:49) | PARTLY: Announcer group 1943 rows, 1909 play (SOLVED.md:5246-5247); onyx ahead on naming (audit row 22) / missing: bus level, queueing rule (OPEN: game code, the `announcerstacker` bank's own containers are a lead) |
| Objective calls (flag, zone tick/capturing/securing) | mode banks (Assault, KotH, CTF) | pack `objective_*` (16 files) plus eventsounds for skull/zone/bomb; several "designated by ear" (zoneSound.ts:67,98; objectiveSound.ts:49,97) | partly | flag and zone family still pack; opposing-side zone sound not designated | PARTLY: catalog lists every snd! with owners (SOLVED.md:5239-5245; Scripts 654 rows) / missing: which event per mode state; OPEN: the mode `hsc*` scripts name them (`libtool strings -group hsc* -grep <state>`) |
| End of match / round over voice and music, intro theme | announcer catalog; intro music event | pack voice/music except `end_defeat_voice_en_01` (endmatchvoice) and intro theme from install (introSound.ts:46-53) | partly | duration-matched; intro start point 3.19-1 s hand-aligned | PARTLY: music controls plan (137 of 281 musc play, SOLVED.md:5230-5238) / missing: the states the match sets; 114 musc OPEN (SOLVED.md:5237) |
| Voice cap | Wwise voice limits per bus/container | 8 voices, louder steals quietest (replayAudio.ts:89) | yes | technical cap, not the game's limits | PARTLY: each node's advanced settings (max instances, priority) read whole (SOLVED.md:5119) / missing: named and applied |

## Ranked fixes

Port jobs first (Library SOLVED), by what a listener notices:

1. Grenade explosions from the game: Frag `proj 580b8831` `+0x8e4` -> `snd! 22480118` (and the other three grenades' same field), planned and attenuated; retires the four pack explosions.
2. MA40, Commando, Avenger, Needler, Sentinel Beam fire as the weapon's own looping `lsnd` (weap Weapon Fire Sounds, Firing Type 1; MA40 `48c19d2d`), Start while held, Stop on release; retires the pack files and the 30/s beam threshold.
3. One distance law: every played event gets its own type-14 curve (prop `0x46`) and snd!/lsnd max radius; retire `3/d` (equipment, pickups, pads, knockback, eventsounds table).
4. Placed level point emitters (`levl +0x1dc`, map-module lsnd pick), with their curves.
5. Hit tick, kill confirm, shield break dealt, friendly hit: already the game's; only their level waits on the bus read.

Then decodes:

6. Bus volumes and the bus tree (prop `0x00`, the aux bus, the master's FX plugin): retires the three by-ear -4/-4/-3 dB trims, the -24 dBFS reload rule and the compressor stand-in.
7. Effect sound-list record roles (effe `+0x70`): unlocks equipment use, vehicle destruction and coil sounds through their effects.
8. Footstep cadence from the jmad member frame events (`+0x10`, unread).
9. Vehicle engines: RTPC curves and the game parameter that drives them.
10. Curve formulas, unit scale and voice threshold (exe questions).

Notes:
- Library state: `know sound falloff level` (libtool) points at coverage-sounds.md and the snd! maxRadius
  port note; Wwise type-14 attenuation decoded (Library 46bdfb2, f680695); lsnd reading not ported (TODO.md:2878-2884). CONFIRMED by the libtool run.
- Re-check 2026-12-01 (Library up): the grenade and MA40 ids above are CONFIRMED by `libtool tag 580b8831 -grep sound`,
  `tree 580b8831`, `sound 22480118 ecf7c12b bb28f615 4537b464` (each resolves to a bank event) and `tag 48c19d2d -grep "fire sound"`.
  Vehicle, coil and the other grenades' ids are still INFERRED.

## Shipped .ogg audit, 2026-12-07

Jordan wants every one of the 140 `.ogg` files under `internal/sounds/files/halo_infinite/`
(`internal/sounds/sounds.go`, `cmd/infinite-theater-3d/serve_sounds.go`) gone, replaced by media
extracted from the user's own install. This is a per-file pass over the census above, grouped by
the family prefixes Jordan named; it answers (1) still requested? (2) already has a game-sourced
path with the shipped file only a fallback? (3) the tag/event for files with no game-sourced path
yet, CONFIRMED/INFERRED/OPEN. Time-boxed to 25 minutes: no gamefiles-tagged test was run (none
needed for this pass — it reads code, not the install), so every per-weapon resolution the actual
build decides (ambiguous-candidate ties, which `snd!`/`lsnd` wins) is marked OPEN where the code
itself does not settle it, never guessed.

### `hinf_*` weapon shots (26 files)

Still requested: **yes, for every key**, via `WEAPON_SOUND_STEMS` (`replaySound.ts:238-267`) and
`shotSoundStem`/`killSound` (`replaySound.ts:500-556`); the stem seeds the track event.

Already game-sourced, shipped file a fallback only: **yes, but only where the weapon's own
extraction found exactly one far-reaching layered shot** (`internal/footstepsounds/shots.go`,
`shotCandidates`/`isShot`). `useSoundTimeline.ts:119` runs every track through
`withGameShots(track, footsteps, cache)` (`gameShotSound.ts`) whenever the running build's
`FootstepManifest.shots` has an entry for that stem; `withGameShots` then expands the event into
the game's own near/mid/far (or first-person) layers and the shipped stem is never heard for that
key. A key `shots.go` has no entry for — because its shot reads as a loop (`loopShots`, only
`hinf_shock_rifle` is listed) or several `snd!` tie and the fire-mode table does not break the tie
(`ShotAmbiguous`) or nothing qualifies as a shot at all (`ShotNone`) — keeps playing the shipped
file for every shot, not only as a rare fallback.

CONFIRMED from `shots.go`'s own header and the Shock Rifle special-case (`shots.go:150-161`) and
from `docs/TODO.md:133-152` (`fix/pp-shot`/`fix/charged-shot`, today's branches): the extraction
already covers the semi-automatic weapons whose tag names one unambiguous `snd!` shot (the common
case `shots.go` documents, e.g. Bandit, S7, BR75), the Plasma Pistol's normal fire (one of three
tied candidates, picked by table order, `TODO.md:151`), and the Plasma Pistol's and Ravager's
charged fire (`ShotsCharged`, same TODO). The Shock Rifle's shot is read through its looping
`lsnd` (`loopShots`), the only automatic-style weapon handled.

INFERRED, not settled without a gamefiles-tagged shots test (not run, per the time box): exactly
which of the other 24 keys still land on `ShotNone`/`ShotAmbiguous` today. From the code's own
comments (`shots.go:9-16,150-160`) three groups are named as still falling back for every shot:
- **Automatic rifles** (MA40 AR, MA5K Avenger, VK78 Commando): their fire is a looping sound whose
  container switches between first-round/sustained/tail states the loop reader does not decode
  (`shots.go:157-160`) — `ShotNone` or unread, shipped file plays always.
- **Needler, Sentinel Beam**: pass the layer/reach test but start held sounds (grains/beam loop),
  and the loop-vs-one-shot flag is not decoded (`shots.go:153-156`) — excluded from `loopShots` on
  purpose, shipped file plays always.
- **Energy Sword, Gravity Hammer**: no gun shot at all — their swings are `jmad` clip sound events
  (census row 17, SOLVED.md:5318-5337), a different mechanism `shots.go` does not read. Shipped
  file plays always; no amount of `shots.go` work fixes this, it needs the clip-sound path
  `footstepSound.ts`'s cadence work already reads for footsteps.
- **Sidekick**: named in `replaySound.ts:48` among weapons capped by crest factor, and the pack's
  own `WEAPON_SOUND_STEMS` keeps a dedicated `hinf_sidekick` entry with no TODO note of a
  resolved manifest entry — OPEN whether its tag's `snd!` set is single or tied.
- **Cindershot, Disruptor, Heatwave, Hydra, Mangler, Pulse Carbine, Ravager (normal fire), S7,
  Skewer, SPNKr (both `hinf_m41_spnkr`/`hinf_fuel_rod_spnkr`), Stalker Rifle, Vestige Carbine,
  Cqs48 Bulldog**: no TODO or test evidence either way — OPEN, each is "probably resolved, same
  as Bandit/BR75/S7" by `shots.go`'s own description of the common case, but not CONFIRMED per key
  without running the extraction.

Game tag/event, where known: Plasma Pistol `weap 000041b7` normal fire one of `snd!`
`b66862ae`/`d25f3d7f`/`00db8cec`, charged `snd! ce53ef52` (CONFIRMED, `TODO.md:151`); MA40
`48c19d2d` looping fire `lsnd 5a2b4a0e`/`625034f9`/`3fd85fcd` (CONFIRMED, census row 17, `libtool
tag 48c19d2d -grep "fire sound"`); Shock Rifle loop `lsnd 7da2a96a` (CONFIRMED, `shots.go:151`).
The rest: OPEN, would need a `libtool tag <weap> -grep "fire sound"` per key not run in this pass.

### Vehicle family (68 files: `vehicle_<v>_enter/exit/loop` x9, `vehicle_boom_<v>_1..3` x6,
`vehicle_shot_*`)

Still requested: **yes, every file**, via `vehicleEngineSound.ts`/`vehicleEnginePlayer.ts` (engine
triplets), `vehicleDestructionSound.ts` + `replaySound.ts:628-631` (the `vehicle_boom_*` triplets,
one per destroyed vehicle), and `vehicleShotSound.ts`/`vehicleWeaponRegistry.ts` (shot pairs).

Already game-sourced, fallback only: **no**, for all three sub-families. CONFIRMED by census rows
36-38 (re-checked 2026-12-01, Library up) and by `vehicleEngineSound.ts:1-40`'s own header, which
still describes the engine triplet as "THE CONTRACT OF THE BANK (HANDOFF SFX_vehicles)" — the
pack's own delivery contract, not a game read — and `vehicleShotSound.ts:5-9`, which says the
`Shot.w -> stem` table is "no longer decided here" by weapon tag but gives no replacement read.
No fallback path exists yet for any of the three; they are the shipped file, full stop.

Tag/event, CONFIRMED vs OPEN:
- **Destruction** (`vehicle_boom_*`, 18 files): CONFIRMED the per-vehicle destruction effect is
  decoded (`vehicle_damage.go`, SOLVED.md:10055); OPEN which effect's sound-list role plays which
  of the 3 variants (census row 38 — "missing: that effe's sound list played").
- **Vehicle weapon shots** (23 files): INFERRED each vehicle gun is a `weap` tag with the same
  Weapon Fire Sounds table as an infantry weapon (census row 37); OPEN which `weap` id each
  vehicle's mount resolves to in `vehicleWeaponRegistry.ts` — not checked against `libtool` in
  this pass.
- **Engine loops** (27 files): OPEN at the RTPC level — census row 36: "Vehicles group 109 rows,
  92 play (SOLVED.md:5246); RTPC chunks read raw but not evaluated. Needs each loop's RTPC curves
  and the game parameter the engine feeds (speed/throttle, exe)." No per-vehicle tag ids checked
  in this pass; would need a `libtool` pass per vehicle, not run (time box).

### `coil_*` (4 files) and `explosion_*` (4 files)

Still requested: **yes**, both via `KILL_SPRITE_SOUND_STEMS` (`replaySound.ts:316-335`) on a kill
whose thumbnail is `killfeed-42..45` (coils) or `killfeed-46..49` (grenade explosions), and
`explosion_*` additionally via `grenadeSoundEvents`/`grenadeSound.ts` at every grenade's end of
flight (not only on a kill).

Already game-sourced, fallback only: **no** for both.

Tag/event: **explosions are CONFIRMED resolvable** (census row 31, re-checked 2026-12-01) — Frag
`proj 580b8831` `detonation sound +0x8e4` = `snd! 22480118` (submerged `snd! ecf7c12b`), detonation
`effe 5251a763`/`565d0231` -> `snd! bb28f615`, all CONFIRMED by `libtool tag/tree/sound`; the
other three grenades (Plasma, Dynamo, Spike) are INFERRED to carry the same field, not individually
checked this pass. **Coils are OPEN**: census row 33 — the five-layer bank event is planned, but
"the coil object's chain to its snd!" (which decorative object -> which bank) has no Library doc
yet; this pass did not run `libtool tree <coil bloc>` to settle it.

### `throw_*` (4 files)

Still requested: **yes**, via `grenadeSoundEvents`/`grenadeSound.ts` at each throw's start.
Already game-sourced, fallback only: **no**. Tag/event: PARTLY — the Spartan rig's
`throw_grenade` clip sound event is read (census row 31, SOLVED.md:5396) for the gesture, but not
wired as a fallback or primary source here; OPEN whether it covers all four grenade types or only
frag (not checked this pass).

### `end_*` (7 files: defeat/tie/victory x {music, voice}, defeat voice x2)

Still requested: **yes, all 7** — `endMatchSound.ts:66-97` (`END_VOICE_STEMS`,
`END_FFA_WIN_VOICE_STEMS`, `END_MUSIC_STEMS`) draws every one, including both defeat voice takes
(random pick between them, `pickTake`).

Already game-sourced, fallback only: **no** for the music and voice stems used here. `internal/
endmatchvoice` exists as a package name in this repo but `endMatchSound.ts` imports nothing from
it — OPEN whether that package already extracts a usable replacement nobody wired in, or is
upstream work for a different caller; not read this pass (over the 25-minute line to chase).

Tag/event: OPEN. Census row 41: "music controls plan (137 of 281 musc play); missing: the states
the match sets; 114 musc OPEN." No specific `musc`/announcer-catalog id matched to
victory/defeat/tie in this pass.

### `objective_*` (13 files: flag x7, zone x6)

Still requested: **yes**, via `objectiveSound.ts` (`OBJECTIVE_SOUND_STEMS`,
`objectiveSoundEvents`), called from `replaySound.ts:725`.

Already game-sourced, fallback only: **no**.

Tag/event: PARTLY, per census row 40 — "the catalog lists every `snd!` with owners (Scripts 654
rows); missing: which event per mode state; OPEN: the mode `hsc*` scripts name them." Not resolved
per stem in this pass.

### `camo_activate`, `overshield_activate`/`_deactivate`, `sensor_activate`, `wall_activate`,
`thruster_activate`/`_v2`/`_v3`, `translocator_deploy`/`_teleport` (11 files)

Still requested: **yes** for every stem that has a code reference — `EQUIPMENT_SOUND_STEMS`
(camo/overshield activate+deactivate, `replaySound.ts:344-349`), `EQUIPMENT_PLACEMENT_SOUND_STEMS`
(`wall_activate`, `replaySound.ts:428-430`), `carriedUseSound.ts` (sensor), `abilityImpulseSound.ts`
(thruster, three variants for impulse strength/tier — not checked individually), and
`translocationSound.ts` (deploy/teleport).

**FINDING, not in scope to fix here**: `camo_deactivate.ogg` is referenced by
`EQUIPMENT_SOUND_STEMS.camo.deactivate` but is **not among the 140 shipped files** (confirmed by
directory listing) — a camo deactivation never plays today, silently. Flagged via the
`allmind-capture` skill rather than fixed in this audit.

Already game-sourced, fallback only: **no** for any of these 11.

Tag/event: PARTLY per census row 34 — "per-equipment `eqip -> effe` chains read
(equipment-use-chain.md:124-137); missing: effe sound-list record roles." OPEN per stem.

### `round_over_en` (1 file), `intro_music_01` (1 file), `melee_kill` (1 file)

Still requested: **yes**, all three — `roundOverSound.ts` (round_over), `introSound.ts:38`
(`INTRO_MUSIC_STEM`), `KILL_SPRITE_SOUND_STEMS['killfeed-65']` (melee_kill, `replaySound.ts:320`).

Already game-sourced, fallback only: **no**.

Tag/event: `round_over_en` OPEN (not covered by name in the census above — needs its own
`hsc*`/announcer lookup, not done this pass). `intro_music_01` OPEN (census row 41's "intro theme
from install" note describes alignment, not a source swap — not re-checked). `melee_kill` PARTLY:
census row 32 — per-weapon melee clip sounds are read (e.g. Shock Rifle `snd! 8042fd3c`) but
"which `desd` case is the kill" is OPEN — a single generic file still stands in for 21+ weapons'
distinct melee sounds either way.

### Summary against item 2's test

The 26 `hinf_*` files are **not** fully game-sourced and the shipped files are **not** dead: at
least the automatic rifles (MA40, Commando, Avenger), Needler, Sentinel Beam, Energy Sword and
Gravity Hammer play the shipped file on every shot with no fallback mechanism built for them, and
roughly a dozen more keys are OPEN (plausibly resolved, not confirmed without running the
extraction). But the live, in-progress branches named in `docs/TODO.md:133-152` (`fix/pp-shot`,
`fix/charged-shot`, today's date) are actively extending exactly this mechanism for the Plasma
Pistol and Ravager's charged fire, mid-edit on the same files (`gameShotSound.ts`,
`footstepsounds/shots.go`, `footstepsounds/manifest.go`) this item would touch. Closing the
remaining gaps (automatic-weapon loops, the ambiguous ties, melee clip sounds) is real decode work
— new `lsnd` Start/Stop loop reading, a new held-loop game-sourced playback path parallel to
`fireBurstSound.ts`'s pack loop, and a `jmad` clip-sound path for melee — none of which fits a
25-minute, unverifiable-without-the-gamefiles-slot window on top of same-day concurrent edits to
the same files. Item 2 is therefore not attempted this round; see `docs/TODO.md`.
