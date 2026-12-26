// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package eventsounds extracts a mixed set of one-shot replay sound effects from the user's
// installed game: the repair field's activation and end, the weapon stand-and-drop sounds, the
// objective family's skull (Oddball), zone capture and bomb detonation calls, and the equipment
// family's single-take sounds (camo end, shroud deploy, grapple, repulsor, pickup). The app
// ships no sound files of its own: the viewer requests these same stems, and the route serves
// them from the data directory's sound folder once this package has built them there
// (cmd/infinite-theater-3d/serve_sounds.go); a stem not yet built is a 404.
//
// EACH SOUND IS REACHED ONE OF TWO WAYS, both ending at a Wwise `sbnk` bank parsed by
// internal/wwise:
//
//   - Tag: the bank is an EKUR tag of the platform globals modules, extracted directly
//     (github.com/JGtm/halo-infinite-map-images/himap.ModuleIndex.Extract). This is the id a
//     sound tag's own dependency table names (same numbering internal/soundtags reads at its
//     offsets 0x2c/0x48) — not a Wwise name hash. Measured on the installed game: the repair
//     field's `eqip` (5c8e2316) names its bank by this id (5724312f), and extracting that id
//     directly yields the bank holding its event (c48cf171) and no other reachable path confirms
//     the id faster.
//   - Name: the bank is found by a brute scan of the platform globals modules for an `sbnk`
//     whose own id (the Wwise hash of its name) matches (the uisounds.go mechanism, same scan,
//     same early exit once every wanted bank is found). Used where the comment that named the
//     sound gave a bank NAME, not a tag id (the ability banks, the weapon-pad bank, the Spartan
//     character bank, the Assault bank).
//
// Every event id below was confirmed against the installed game: its media exist, are Wwise
// Vorbis, and (where the game's own Wwise event name or a documented duration survived in the
// code this package replaces) the repacked duration matches within a few milliseconds. A handful
// of candidate sounds surveyed for this package resolved to an event whose media duration was
// NOT close to the shipped file's (the ability events for the translocator and the thruster, and
// two "zone" gestures whose bank this package otherwise reaches cleanly) — those are left shipped
// deliberately; see the package's build-sounds report for the measured durations, and NOTICE.md
// for the running count of what remains embedded.
package eventsounds

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"

	"github.com/JGtm/halo-infinite-files-reader/himodule"
	"github.com/JGtm/halo-infinite-map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
	"github.com/llampwall/infinite-theater-3d/internal/wwise"
	"github.com/llampwall/infinite-theater-3d/internal/wwvorbis"
)

// ManifestName is the file the build writes to say which event sounds the folder holds.
const ManifestName = "events.json"

// ManifestVersion is the manifest's format version; an older one is stale and the build runs again.
//
// 2: the equipment family (camo end, shroud deploy, grapple, repulsor, equipment pickup).
// 3: the eight Spartan voices' grenade-throw grunts (grenadethrow_spartan01..08).
// 4: the thruster's impulse blast (thruster_activate, three variants).
// 5: layered gestures (several game media, each at its own bank-authored volume and start
// offset, played together instead of mixed into one file): camo_activate, overshield_activate,
// overshield_deactivate, translocator_teleport.
// 6: the melee kill confirm (melee_kill), the sandbox's global kill-confirm media.
// 7: the grenade detonations Frag, Plasma and Spike share, now layered: the shared effect sound
// (snd! bb28f615) plus each grenade's own per-type detonation sound (explosion_frag/_plasma/
// _spike; no more separate explosion_<type>_detonation stems). Dynamo's own detonation chain
// does not resolve (see Sounds' comment) and stays shipped.
// 8: the four Fusion Coil kill-sprite stems (coil_blast/_fusion/_plasma/_shock), all four sourced
// from the one detonation blast chain the game's own data gives (see Sounds' comment).
// 9: four multiplayer announcer lines (round_over_en, end_defeat_voice_en_01/_02,
// end_victory_voice_en_01), read by direct id (Library's announcer-objective-lines.md) from the
// announcer's own bank instead of a guessed vocalization name.
// 10: the CTF flag family (objective_flag_scored/stolen/grabbed_team/_enemy, _returned), each the
// mode's own SFX with no voice layer where the announcer track already speaks (see Sounds'
// comment), and objective_zone_tick_team/_enemy, sourced from the Oddball bank's own scoring-tick
// events (confirmed the same media as the shipped files by skullSound.ts's own correlation note).
// 11: end_tie_voice_en_01, the announcer's "Game Tied" by direct id.
// 12: the three end-of-match music stems (end_victory_music_01, end_defeat_music_01,
// end_tie_music_01), pinned by media id (Sound.MediaOnly) on the multiplayer music bank.
// 13: objective_zone_capturing_team (layered: event d8a2fcb8's two simultaneous Play actions,
// each its own media), objective_zone_securing_team/_enemy (looping events 93f632c0/dcf980a5,
// taken as random alternatives, one per trigger), and objective_zone_tick_team/_enemy
// RE-SOURCED from the zone bank's own scoring-tick events (1badec8a/af31554f, 5 random
// alternatives each) instead of the Oddball bank's scoring_team/scoring_enemy, which now keep
// their own stems (objective_oddball_tick_team/_enemy) for skullSound.ts. objective_zone_
// capturing_enemy (no matching event in the bank) and objective_zone_new (not in this bank)
// were never built here; both are deleted with no replacement (2026-12-07, Jordan), the
// triggers silenced in zoneSound.ts and bombCountdown.ts, OPEN for the game's own sound.
// 14: the Threat Sensor's activation (sensor_activate, also used for the Threat Seeker, same
// device) and the Drop Wall's deploy (wall_activate).
// 15: FIXED objective_zone_captured_team/_enemy, mapped since 2026-11-17 to the CAPTURING event
// (d8a2fcb8) by shipped-file duration alone; now the real captured event (4ebe99d6/8594aef7,
// media 226ee45c), per the Library's 2026-12-07 zone-bank sweep. CONFIRMED objective_zone_
// capturing_enemy has no game source at all (not merely unmatched): d8a2fcb8 carries no RTPC
// or switch (unlike every side-dependent event in this bank), and no other event fits by length
// or meaning -- the stem's enemy branch is removed (zoneSound.ts), not left shipped.
// 16: Dynamo's own detonation (explosion_dynamo), read node by node (Layer.Node, switch.go)
// instead of the flat event walk: see Sounds' comment.
// 17: FIXED explosion_frag/_plasma/_spike, which since version 7 layered the proj's "charged
// detonation effect" sound (snd! bb28f615) under the grenade's own detonation sound: that effect
// is a different role from the ordinary detonation (see Sounds' comment), and its takes carry the
// electrical crackle tail heard on every Frag (Jordan, test.45). Each stem is now its own
// detonation sound only.
// 18: explosion_frag/_plasma/_spike play every part of their own detonation event, node by node
// (Layer.Node + Split): the switch's default branch split into its two simultaneous pools, the
// transient, the mid layer and the shared 0.92 s tail (2ba1ad80), each at its authored gain and
// delay, each pool's full set of takes. See Sounds' comment.
// 19: the same three keep EVERY branch of their acoustic_space_type switch (not the default's
// only), each pool tagged with the values that select its branch (LayerTake.Space): the viewer
// plays the branch of the detonation's acoustic zone (the Library's zone -> value rule).
// 20: every layer's output bus id (LayerTake.Bus), where the viewer starts the Audio settings'
// bus walk in mix.json (internal/audiomix).
// 21: a layer's zone reverb send (LayerTake.ReverbDB) when its chain effectively uses the
// game-defined aux sends (wwise.Bank.GameAuxOf); absent, the layer is dry.
// 22: the shot projectiles' blasts explosion_rocket (M41 SPNKr), explosion_fuel_rod (Fuel Rod
// SPNKr) and explosion_hydra (Hydra), each its proj's own detonation sound read node by node like
// the grenades; before this every rocket hit exploded in silence.
// 23: every layer of a layered sound names its own attenuation (LayerTake.Falloff, curves in
// Manifest.Falloffs): the viewer plays each layer at its own curve's level for the listener's
// distance, and not at all where that curve is silent. Before this every layer of a blast played
// at every distance, so the Plasma's close-range crackle pool sounded across the map.
// 24: the grenade bounces bounce_frag/_plasma/_dynamo/_spike, each grenade proj's own material
// effects table (+0x13c) default-material sound (see the stems' comment).
// 25: the Plasma's fuse whine fuse_plasma, its proj's "detonation started" effect's start sound.
// 26: fuse_plasma_player, the same sound's "SFX Player Event Name" (the thrower's own whine).
// 27: every blast whose detonation `snd!` (Sound.SoundTag) names a Sound Tails `stai` lists its
// tail sounds by acoustic-space index (Take.Tails), each tail its own one-layer stem (tail_<snd!>).
// 28: every layer's gainDb includes the game's loudness normalization (LayerTake.NormalizeDb).
// 29: every falloff's game aux send curve (gameAux) and a non-dB scaling (volumeScaling,
// gameAuxScaling); a scaling-0 dry curve is no longer dropped (soundtags.FalloffOf).
// 30: sensor_activate_player (the Threat Sensor's player event) and the equipment `_world` twins
// (each `_player` equipment event's `_nonplayer` event), for every player but the followed one.
const ManifestVersion = 30

// Sound is one event sound the viewer plays: its file stem, where its bank is (Tag xor Name),
// the event that posts it, and how many of the event's media to write as numbered variants.
//
// A Sound with Layers set is LAYERED instead: see Layer's own doc.
type Sound struct {
	Stem string
	// Tag is the bank's EKUR tag id (extracted directly); Name is the bank's Wwise name (found by
	// scanning); exactly one of the two is set.
	Tag  uint32
	Name string
	// Event is the Wwise event id posted for this sound.
	Event uint32
	// Media, when nonzero, is the one media id to take among the event's (disambiguates an event
	// whose media are not interchangeable variants — a specific detonation layer, a specific
	// scoring tick).
	Media uint32
	// Variants is how many of the event's media to write, numbered stem, stem_v2, ... stem_vN (as
	// SOUND_VARIANTS lists them in web/src/features/match-replay/sound/replaySoundVariants.ts);
	// 0 or 1 writes a single file from the first matching media.
	Variants int
	// Layers, when non-empty, makes this a LAYERED sound: Tag/Name/Event/Media/Variants above are
	// unused, and every Layer's own media is written as its own file (stem__l0.ogg, stem__l1.ogg,
	// ...), with the volume and the start offset the bank itself stores — never mixed down to one
	// file, never a layer added by ear.
	Layers []Layer
	// MediaOnly, when nonzero, bypasses the event walk entirely: Tag/Name above still select the
	// bank, but the media is taken by this id directly (embedded, else streamed — the same
	// mediaBytes fallback extract() uses), no Event needed. For a sound reached only through
	// Wwise MUSIC nodes (switch container, segment, track): this package's event walk
	// (EventMedia/collectMedia) only descends Sound/RandomSeq/Switch/ActorMix/Layer containers
	// (bank.go's nodeBase/children), never a Music Track's own sub-track source list, so a track
	// under a music switch container is not reachable through any event that posts it. The same
	// direct-by-id read is footstepsounds/intro.go's builder.extract for the multiplayer theme.
	MediaOnly uint32
	// SoundTag, when set, is the `snd!` tag whose event this layered sound plays (a blast's
	// detonation sound). Its "Sound Tails" field (+0x94, a `stai` reference) names one tail sound
	// per acoustic-space index; each is extracted as its own stem (tailStem) and listed on this
	// stem's Take.Tails (ManifestVersion 27).
	SoundTag uint32
}

// Layer is one part of a layered gesture: its own bank source (Tag xor Name) and event, like a
// Sound, plus how its media and its start offset are picked.
//
// A Layer with Media == 0 EXPANDS: every media its Event plays becomes its own layer, each at the
// bank's own authored volume (wwise.Bank.EventMediaMix's GainDB) and start offset (that same
// media's InitialDelaySec) — the case of one Wwise event built from several simultaneous or
// staggered layers (camo_activate, overshield_activate, overshield_deactivate). A Layer with
// Media set takes exactly that one media (a specific take among several, or the event's only one)
// at the SAME bank-authored volume, offset by BaseOffsetMs added to the bank's own
// InitialDelaySec for that media — the case of a gesture built from more than one Wwise EVENT
// (translocator_teleport: the carrier's own start event, then the teleport effect's event,
// BaseOffsetMs the warmup the translocator's own eqip tag names, not an ear measurement).
//
// A Layer with Takes > 0 (Media == 0) is the THIRD case: the event is a RANDOM CONTAINER, whose
// media are ALTERNATIVE takes of this one layer, never simultaneous ones (unlike the Media == 0
// expand-to-many-layers case above, which is for a gesture's own several simultaneous or
// staggered Wwise media). Up to Takes of them are written as this layer's own alternatives
// (LayerTake.Files); the viewer picks one per play (layeredSound.ts), the same idea
// replaySoundVariants.ts applies to a plain stem's numbered takes.
//
// A Layer with Node set (Event == 0) is the FOURTH case: the layer's media are named by a raw
// Wwise hierarchy node id instead of a whole event's play target — for an event whose own several
// simultaneous Play targets or a layer container's own several simultaneous children must be told
// apart node by node (Dynamo's detonation, snd! c6633ffc event adc6fe39: a layer container of a
// switch container plus two random containers, where EventMedia would otherwise flatten all three
// into one wrongly-merged pool). Node's own media are read by switch.go's readSwitchContainer when
// the node is itself a switch container (resolved to its own DEFAULT value's branch, never a
// branch picked by name or every branch merged), else by wwise.Bank.NodeMedia directly. Takes
// still governs how many of Node's resolved media become this layer's alternative takes; BaseOffsetMs/
// bank-authored gain are not resolved for a Node layer (no event to read InitialDelaySec/GainDB
// from) and default to 0 — a known simplification, not a wrong value applied silently.
type Layer struct {
	Tag          uint32
	Name         string
	Event        uint32
	Media        uint32
	BaseOffsetMs int
	Takes        int
	// Node, when set, names a raw Wwise hierarchy node directly (see Layer's own doc, fourth case).
	// With Event also set (the event that plays Node), the layer takes the bank-authored gain and
	// initial delay of its media's node chain (wwise.Bank.EventMediaMix) instead of 0.
	Node uint32
	// Split, with Node, makes the node's simultaneous parts each a layer of its own (switch.go's
	// splitNode: a switch container's default branch, a layer container's children), every
	// part's media its alternative takes.
	Split bool
}

// Sounds are the event sounds this package extracts, confirmed against the installed game
// (durations and, where documented, exact media ids match the game's own events).
var Sounds = []Sound{
	// The repair field (eqip 5c8e2316, bank tag 5724312f): three interchangeable takes of the
	// activation, `play_007_abl_repairfield_activate` (event c48cf171, measured 3.26s — matches
	// the game's own naming survey exactly), and of the end/collapse,
	// `play_007_abl_repairfield_deactivate` (event 6aa63330, named by the same bank's naming
	// convention; the comment this package replaces never resolved this event, only the
	// activation).
	{Stem: "repair_field_activate", Tag: 0x5724312f, Event: 0xc48cf171, Variants: 3},
	{Stem: "repair_field_end", Tag: 0x5724312f, Event: 0x6aa63330, Variants: 3},

	// The Spartan's weapon stand-and-drop sounds (bank tag e9a52b26, `sb_006_chm_un_spartan`):
	// `play_006_chm_un_spartan_weapondrop` (event 6cdd92fd, measured ~0.31-0.40s across its three
	// takes, matching the shipped file's 0.32s) and the pickup (event 168832f6, ~0.29-0.34s,
	// matching the shipped file's 0.35s). Single takes: the shipped files are not the
	// variant-rotated kind (replaySoundVariants.ts has no entry for either stem).
	{Stem: "weapon_drop", Tag: 0xe9a52b26, Event: 0x6cdd92fd, Media: 191616773},
	{Stem: "weapon_pickup", Tag: 0xe9a52b26, Event: 0x168832f6, Media: 374880749},

	// The weapon and equipment stand appearance sounds, found by name (no sound tag chain was
	// documented for either): `play_004_mod_mp_shared_weaponpad_appear` (event 54bd9e43, bank
	// `sb_004_mod_mp_shared_weaponpad`, measured 1.41s, matching the shipped 1.42s) and the
	// equipment stand's event 4093f3c4 (bank `sb_007_abl_shared`, 0.56s, matching the shipped
	// 0.57s).
	{Stem: "objective_pad_spawn", Name: "sb_004_mod_mp_shared_weaponpad", Event: 0x54bd9e43},
	{Stem: "equipment_pad_spawn", Name: "sb_007_abl_shared", Event: 0x4093f3c4},

	// Assault's bomb detonation (bank `sb_004_mod_mp_assault`, found by name): event 984f65e5
	// plays two media, the documented one (538469998, 4.41s, matching the shipped 4.41s) and a
	// second, much longer one (8.0s) that is some other layer of the same event — Media picks the
	// documented take.
	{Stem: "objective_bomb_detonated", Name: "sb_004_mod_mp_assault", Event: 0x984f65e5, Media: 538469998},

	// Oddball's skull gestures (bank tag b0c651ea, `sb_004_mod_mp_oddball`): every one measured
	// within a few milliseconds of its matching shipped file. Variant counts match
	// replaySoundVariants.ts exactly (spawn has none, despawn/taken/pickup have two, dropped three
	// — the game's own RandomSequence sizes).
	{Stem: "objective_skull_spawn", Tag: 0xb0c651ea, Event: 0xf1dbd79a},
	{Stem: "objective_skull_despawn", Tag: 0xb0c651ea, Event: 0xfab3a00d, Variants: 2},
	{Stem: "objective_skull_taken", Tag: 0xb0c651ea, Event: 0xdb39b4c6, Variants: 2},
	{Stem: "objective_skull_pickup", Tag: 0xb0c651ea, Event: 0xf8b484a1, Variants: 2},
	{Stem: "objective_skull_dropped", Tag: 0xb0c651ea, Event: 0x4a27941d, Variants: 3},

	// The objective "modes shared" bank (bank tag 1c609526, 584 objects — Strongholds and CTF
	// calls together). FIXED 2026-12-07 (captured below was wrong since it was added on
	// 2026-11-17: it matched `objective_zone_captured_team`/`_enemy` to events by SHIPPED-FILE
	// DURATION ALONE -- d8a2fcb8's 2.886s layer happened to match the shipped captured file's
	// length, so it was taken for "captured, team" -- before the zone bank's roles were read
	// apart. The Library's zone-bank sweep of 2026-12-07
	// (infinite-library docs/research/announcer-objective-lines.md "Zone capture sounds")
	// identifies d8a2fcb8 as "capturing, team" (the gauge-climb event, now
	// objective_zone_capturing_team below) and 4ebe99d6/8594aef7/9fad450d as "captured" (the
	// flip-complete event, same single media 226ee45c 2.304s, three equivalent event ids declared
	// once per game mode). The viewer's own trigger for these two stems --
	// `zoneSound.ts`'s `missedCaptures` (an owner change) and `objectiveSound.ts`'s
	// `zone_captures` stat -- is a CAPTURE-COMPLETE moment, which is what 4ebe99d6/8594aef7
	// mean, not d8a2fcb8's in-progress gauge climb; the fix below corrects the event, not the
	// stem's meaning.) "contested" (event c3327c0b, 1.18s) was already right. The CTF flag calls
	// (no event id ever recovered in this package's predecessor, only a bank and a naming pattern
	// that does not resolve against this bank) and two more zone calls that DO resolve here (the
	// scoring tick and the zone-securing gestures) but whose media run far shorter than the
	// shipped files (roughly half and a third, respectively — a different gesture than the one
	// shipped) were deliberately left out at the time: see the package doc and the build-sounds
	// report, and the Strongholds/KOTH family further below, which now covers them.
	{Stem: "objective_zone_captured_team", Tag: 0x1c609526, Event: 0x4ebe99d6, Media: 0x226ee45c},
	{Stem: "objective_zone_captured_enemy", Tag: 0x1c609526, Event: 0x8594aef7, Media: 0x226ee45c},
	{Stem: "objective_zone_contested", Tag: 0x1c609526, Event: 0xc3327c0b},

	// The equipment family, found by name: each bank's own id is the Wwise hash of the name below
	// (confirmed against the installed game, globals-rtx-new.module), and each event's name is
	// LevelUp's own survey of the `sb_007_abl_*` banks (`.ai/V7.5/RE_BANQUES_SONORES_NOMMEES`
	// section 3.4). Every take was measured within 5 ms of the shipped file it replaces; where an
	// event plays several takes, Media pins the one each shipped stem was cut from, so a shipped
	// variant's stem keeps its own take.
	//   - active camo's end, `play_007_abl_activecamo_deactivate_player` (afde714f, one take,
	//     1908 ms vs the shipped 1903 ms). Its activation (aa932bc4, 1924 ms) is NOT the shipped
	//     3415 ms file, nor are the overshield's start/end (09eec642 1867 ms vs 3995 ms, 40d46c8f
	//     1700 ms vs 2155 ms): those shipped files are assembled from more than one layer and stay.
	//   - the shroud screen's deploy, `play_007_abl_shroud_deploy_player` (ecd34df7, three takes;
	//     343194978 is the shipped one, 1835 ms vs 1834 ms).
	//   - the grappling hook's fire, `play_007_abl_grapplinghook_deploy_player` (34df0941): its
	//     three takes are the shipped three, 745/765/757 ms vs 745/764/757 ms.
	//   - the repulsor's pulse, `play_007_abl_knockback_pulse_player` (5fa136df): its three takes
	//     are the shipped repulsor_kill three, 1537/1447/1595 ms vs 1536/1446/1594 ms.
	//   - the equipment pickup, `play_007_abl_shared_pickup` (c73036e4, two takes; 779938423 is
	//     the shipped objective_pad_pickup, 804 ms vs 804 ms).
	{Stem: "camo_deactivate", Name: "sb_007_abl_activecamo", Event: 0xafde714f},
	{Stem: "shroud_deploy", Name: "sb_007_abl_shroud", Event: 0xecd34df7, Media: 343194978},
	{Stem: "grapple_fire", Name: "sb_007_abl_grapplinghook", Event: 0x34df0941, Media: 646478996},
	{Stem: "grapple_fire_v2", Name: "sb_007_abl_grapplinghook", Event: 0x34df0941, Media: 880401016},
	{Stem: "grapple_fire_v3", Name: "sb_007_abl_grapplinghook", Event: 0x34df0941, Media: 970648875},
	{Stem: "repulsor_kill", Name: "sb_007_abl_knockback", Event: 0x5fa136df, Media: 429477947},
	{Stem: "repulsor_kill_v2", Name: "sb_007_abl_knockback", Event: 0x5fa136df, Media: 625402148},
	{Stem: "repulsor_kill_v3", Name: "sb_007_abl_knockback", Event: 0x5fa136df, Media: 856604309},
	{Stem: "objective_pad_pickup", Name: "sb_007_abl_shared", Event: 0xc73036e4, Media: 779938423},

	// ManifestVersion 14: the Threat Sensor and the Drop Wall, from the Library's
	// docs/research/equipment-sounds.md (2026-12-07). Both found by direct id (`libtool sound
	// <id> -tree`), own banks, single flat random containers under one Play action.
	//   - the Threat Sensor's activation, `snd! fd0b7435` (own bank sbnk 7acb11cc, event ccf37e75,
	//     3 takes 0.926/0.950/1.043 s — the onEffectStartSound of effe 242a1fb1). The catalog owner
	//     of fd0b7435 is actually the Threat Seeker (eqip 2f3f467b), not the Sensor, but the
	//     Sensor's own activate effect (effe 242a1fb1) references the same sound, so the one stem
	//     serves both equipment families (EQUIPMENT_SOUND_STEMS / CARRIED_USE_SOUND_STEMS in
	//     carriedUseSound.ts already route sensor and threat_seeker to the same stem). The tag's
	//     "SFX Player Event Name" (5d40da42, 0.987-1.184 s) is the user's own player's: it is
	//     sensor_activate_player below. Ping, scan and reveal carry no sound (the doc's own confirmed absence).
	//   - the Drop Wall's deploy, `snd! c0b2f968` (own bank sbnk 60b0f79c, event a4c1b0fb, 3 takes
	//     0.911/1.172/1.274 s — the creation effect of bloc 91625e05's Play side; the event's
	//     Stop_E_O action is the wall's collapse, a different sound (snd! 4ce827f5) not wired here).
	{Stem: "sensor_activate", Tag: 0x7acb11cc, Event: 0xccf37e75, Variants: 3},
	{Stem: "wall_activate", Tag: 0x60b0f79c, Event: 0xa4c1b0fb, Variants: 3},
	// sensor_activate_player (ManifestVersion 30): the same snd! fd0b7435's "SFX Player Event
	// Name" 5d40da42 (same bank, 3 stereo takes 0.987-1.184 s; `libtool sound fd0b7435`: world
	// chain total -12 dB, player chain +3 dB). The game posts the player event for the user's own
	// player, the world event for everyone else: the viewer plays this for the followed player's
	// own Sensor/Seeker use (carriedUseSound.ts).
	{Stem: "sensor_activate_player", Tag: 0x7acb11cc, Event: 0x5d40da42, Variants: 3},

	// The equipment WORLD twins (ManifestVersion 30). Every equipment stem above that plays a
	// `play_007_abl_*_player` event (the user's own player) has a `_nonplayer` event in the same
	// bank: its id is the Wwise FNV-1 hash of the twin name, and each one is defined in the bank
	// with its own mono takes (`libtool sound -bank <bank>`, 2026-12-09). The game plays the
	// `_player` event for the user's own player and the `_nonplayer` event for every other one; the
	// viewer plays these `_world` stems for every player but the followed one (equipmentWorldTwin.ts).
	//   - camo activate  aa932bc4 -> 788950ef (1 take 1.924 s)  bank sb_007_abl_activecamo
	//   - camo end       afde714f -> 4ccc5a7e (1 take 2.173 s)
	//   - shroud deploy  ecd34df7 -> 97fbdae6 (3 takes 1.55-1.76 s)  sb_007_abl_shroud
	//   - grapple fire   34df0941 -> 1478b180 (3 takes 0.20-0.29 s)  sb_007_abl_grapplinghook
	//   - repulsor pulse 5fa136df -> a874ad2e (2 takes 1.69-1.73 s)  sb_007_abl_knockback
	//   - thruster       307114b6 -> c4c81ff9 (3 takes 0.74-0.98 s)  sb_007_abl_evade
	//   - translocator start 10f62776 (`..._quantum_teleport_player_start`) -> c35cf81b
	//     (`..._quantum_teleport_nonplayer_start`, 3 takes 3.48-4.18 s), the teleport effect
	//     efe84c70 kept as it is (its name is not known, so not known to be a player event).
	// The overshield's events 09eec642/40d46c8f do not hash to a `_player` name tried, so they
	// have no twin here (docs/TODO.md).
	{Stem: "camo_activate_world", Layers: []Layer{{Name: "sb_007_abl_activecamo", Event: 0x788950ef}}},
	{Stem: "camo_deactivate_world", Name: "sb_007_abl_activecamo", Event: 0x4ccc5a7e},
	{Stem: "shroud_deploy_world", Name: "sb_007_abl_shroud", Event: 0x97fbdae6, Variants: 3},
	{Stem: "grapple_fire_world", Name: "sb_007_abl_grapplinghook", Event: 0x1478b180, Variants: 3},
	{Stem: "repulsor_kill_world", Name: "sb_007_abl_knockback", Event: 0xa874ad2e, Variants: 2},
	{Stem: "thruster_activate_world", Name: "sb_007_abl_evade", Event: 0xc4c81ff9, Variants: 3},
	{Stem: "translocator_teleport_world", Layers: []Layer{
		{Name: "sb_007_abl_quantum", Event: 0xc35cf81b, Takes: 3},
		{Name: "sb_007_abl_quantum", Event: 0xefe84c70, Media: 596614165, BaseOffsetMs: 200},
	}},

	// The Spartan grenade-throw grunt, one per multiplayer Spartan voice (the eight
	// `vo ai un mpspartan01..08` dialogues): each voice's `grenadethrow` line (snd! 9d2a84bf,
	// 9992e388, 2a87d32c, 21100e34, 4cfce914, 08529194, b51f3563, 5998c143) posts the event below,
	// defined in the voice's own `sb_001_vo_ai_un_mpspartanNN_emotes` bank tag (libtool `sound`,
	// 2026-12-05). The game draws one take per throw: 7/6/6/6/7/5/5/5 embedded takes, 47 in all
	// (the Library's sound catalog counts the same). Each event also names one streamed 0.512 s
	// media, which extract skips (not embedded), so a voice's numbered stems may skip one index:
	// the viewer reads the stems this manifest lists (grenadeGruntSound.ts), never a guessed range.
	{Stem: "grenadethrow_spartan01", Tag: 0xb37d5ef5, Event: 0x85f2a948, Variants: 8},
	{Stem: "grenadethrow_spartan02", Tag: 0x83339f03, Event: 0x638d47e5, Variants: 8},
	{Stem: "grenadethrow_spartan03", Tag: 0x5b281069, Event: 0x008b0f89, Variants: 8},
	{Stem: "grenadethrow_spartan04", Tag: 0x8c17065a, Event: 0xa6b52917, Variants: 8},
	{Stem: "grenadethrow_spartan05", Tag: 0x2bc95207, Event: 0xf04954fc, Variants: 8},
	{Stem: "grenadethrow_spartan06", Tag: 0x3087d26f, Event: 0xb1189619, Variants: 8},
	{Stem: "grenadethrow_spartan07", Tag: 0x0b5da670, Event: 0x4a6039d6, Variants: 8},
	{Stem: "grenadethrow_spartan08", Tag: 0xffce398a, Event: 0xe8ab7fdb, Variants: 8},

	// The grenade detonation blast, Frag/Plasma/Spike. ManifestVersion 17 (2026-12-07): each stem
	// is ONE layer, the grenade's own detonation sound (the proj's "detonation sound" field, below).
	// The shared layer the history below describes (snd! bb28f615) is GONE: it is reached only
	// through the proj's "charged detonation effect" (+0xc94, effe 565d0231 on the Frag, 5f1845a5 on
	// the Spike), never through the ordinary detonation's own fields -- the Frag's "detonation effect
	// (airborne)" (+0x76c, effe 5251a763) carries no sound at all, and its "detonation sound"
	// (+0x8e4, snd! 22480118) is a complete layered blast by itself (`libtool sound 22480118 -tree`:
	// a layer container of a switch container plus two random containers, and a second Play of node
	// 2ba1ad80). The "charged" role is a separate detonation state shared across 93 projectiles
	// (BR75, AR, Sniper, Scorpion...: the Library's SOLVED "Charged fields"); the bullets' own charged
	// detonation (effe ae231ce9) is an electric effect (Shock Rifle movement template dffed034,
	// plasma-turret particles), so INFERRED the charged role is the electrified detonation. bb28f615
	// itself is the Library's "snd! of Scorpion"; its four takes (33f8acb5 5.35 s, 37fb94b9, 2acf3ffa,
	// 1857c2fc) carry impulsive high-frequency energy after 2 s (above 4 kHz: peaks -4 to -15 dBFS
	// on RMS -37 to -46 dBFS, measured with ffmpeg astats on test.45's extracted files) where the
	// Frag's own takes peak at -22 to -42 dBFS: the "electrical crackles at the end" Jordan heard
	// (test.45) as "mixed with the dynamo sound".
	//
	// History (ManifestVersion 7 to 16): LAYERED as two layers, both at BaseOffsetMs 0 -- the shared effect sound every
	// playable grenade type's "charged detonation effect" field resolves to (Frag's effe
	// 565d0231, Spike's own effe 5f1845a5, Plasma's proj carrying the SAME field value as Frag's
	// -- confirmed by `tag -grep`/`tree`; snd! bb28f615, event 99ddcc23 in bank tag 9b9c2afb, a
	// shared small-explosion event whose own bank also serves the Scorpion and Drop Wall), and
	// each grenade's OWN per-type detonation sound (the `proj`'s own "detonation sound" field,
	// +0x8e4, resolved from `gggl 00000057`'s grenades[] table, the canonical live-MP record, not
	// a byModel guess: rank0 Frag proj 580b8831 -> snd! 22480118/bank 18686a35/event ff32f29f,
	// rank1 Plasma proj 6071a622 -> snd! 79688a34/bank 67504511/event b472fbbe, rank3 Spike proj
	// 49097214 -> snd! 2edf2404/bank d2b148e3/event fd46e8a3). Both snd! events are STREAMED, not
	// embedded (mediaBytes falls through to wwise.StreamIndex for them; an earlier pass mistook a
	// bank's own short "prefetch" stub of the SAME media id for a complete embedded copy --
	// mediaBytes now checks wwise.RIFFComplete, not just presence in Embedded, before trusting
	// it). Both events are RANDOM CONTAINERS (48-49 media for a detonation sound, 4 for the
	// shared effect): Takes: 4 on every layer here picks that many ALTERNATIVE takes per layer
	// (never simultaneous ones -- Media == 0 with no Takes would wrongly expand a random
	// container into dozens of simultaneous layers), and the viewer picks one per play
	// (layeredSound.ts's pickLayerUrl). Dynamo's proj has NO "charged detonation effect" field at
	// all (confirmed absent; Dynamo does not detonate with a blast in the game's own data --
	// grenadeSound.ts's own doc comment: "the screen does not make it detonate... a persistent
	// electric sheet"), but it DOES carry its own detonation sound a different way, through the
	// proj's own "detonation sound" field at +0x8e4: `snd! c6633ffc` (own bank sbnk 7376c853),
	// event adc6fe39 (`libtool sound c6633ffc -tree`, 2026-12-07). Its shape does NOT match the
	// other three grenades' flat two-layer model: the event posts TWO Play actions. The first
	// reaches a LAYER CONTAINER of three simultaneous children: a SWITCH CONTAINER keyed on
	// `acoustic_space_type` (group 87a3ead6, default 41340480; ITS OWN byte layout read directly
	// off the raw node, switch.go's readSwitchContainer -- ported from the infinite-library's
	// wwise_hirc.go readNodeBase/readSwitch, unit-tested in switch_test.go -- never a branch picked
	// by name or every branch merged) whose default-value package is node 23175e98, itself a layer
	// of two more random containers (16 media combined into this one layer's takes, ~2.05-2.56 s
	// each); plus two sibling random containers at the same level, node 32be98bb (7 takes,
	// ~1.35-1.44 s) and node 361cebb3 (8 takes, ~0.52-0.72 s). The second Play action reaches a
	// fourth, independent layer, node 2ba1ad80 (one take, media 28f100ac, 0.920 s -- the
	// equipment-sounds.md row's "plus 28f100ac 0.920s"). Four Layer entries below, each a raw Node
	// (Layer's fourth case) since no single Event cleanly isolates any one of them. Gain/offset are
	// not resolved for these Node layers (0 each): no event to read bank-authored
	// InitialDelaySec/GainDB from, a known simplification, not a wrong value applied silently.
	//
	// Library-Finding: proj cb9ebfbb +0x8e4 "detonation sound" field (snd! c6633ffc, event
	// adc6fe39, bank sbnk 7376c853) CONFIRMED as Dynamo's detonation chain; its tree is a layer
	// container of a switch container (group 87a3ead6 acoustic_space_type, default 41340480,
	// default package node 23175e98) plus two sibling random containers (32be98bb, 361cebb3), and
	// a second, independent Play action (node 2ba1ad80, media 28f100ac). CONFIRMED (same
	// `tag -grep`/`tree`, 2026-12-07) Frag's own detonation event (snd! 22480118, event ff32f29f)
	// and Plasma's (snd! 79688a34, event b472fbbe) carry the IDENTICAL switch-container shape
	// (same group 87a3ead6, same default 41340480) nested inside their own layer containers --
	// their current `Takes: 4` extraction below reads straight off the flat event walk
	// (bank.EventMedia), which does not resolve the switch and so draws its 4 "alternative" takes
	// from BOTH acoustic-space branches mixed together, never just the default one. Spike's own
	// event (snd! 2edf2404, event fd46e8a3) has no switch container at all (one flat random
	// container), so it is unaffected. Not changed in this pass (not a one-line use of the new
	// Node field: each would need its own layer container re-split, the same way Dynamo's was,
	// with regression risk to an already-shipped stem) -- flagged for a follow-up pass.
	{Stem: "explosion_dynamo", SoundTag: 0xc6633ffc, Layers: []Layer{
		{Tag: 0x7376c853, Node: 0x21597ee1, Takes: 16},
		{Tag: 0x7376c853, Node: 0x32be98bb, Takes: 7},
		{Tag: 0x7376c853, Node: 0x361cebb3, Takes: 8},
		{Tag: 0x7376c853, Node: 0x2ba1ad80, Takes: 1},
	}},
	//
	// ManifestVersion 18: each grenade's own detonation event is read node by node, every part of
	// what it plays its own layer (Layer.Node + Split), each part's whole random pool as its
	// alternative takes (Takes 0), at the gain and initial delay its node chain authors (Event set:
	// EventMediaMix). All three events share one shape (`libtool sound <snd!> -tree`): Play 1 -> a
	// layer container of a switch container on acoustic_space_type (group 87a3ead6, default value
	// 41340480) plus two random containers; Play 2 -> random container 2ba1ad80 (one take, media
	// 28f100ac 0.920 s, a node the Frag, Plasma, Spike and Dynamo events all play). The switch takes
	// its DEFAULT value's package (splitNode), a layer container of two random containers played
	// together, each split into its own layer. The default is the value the bank authors for a
	// context that sets none; the in-game value names of acoustic_space_type are not in the binary
	// (the Library's SOLVED "Switches and states"), so which value an open-air blast gets at runtime
	// is not known from the data, and the default is what the Library's own planner plays
	// (`/api/sounds/<snd!>/pick`, no switches: the media it picks sit under exactly these branches).
	//   - Frag (snd! 22480118, event ff32f29f): switch 0957ada1 -> default branch 2fc579fc
	//     (0670612d 8 takes 4.5-7.1 s, 134b2cdb 8 takes 2.9-6.6 s), 0eaf4e5b (transient, 8 takes
	//     0.38-0.58 s), 35016f03 (mid, 8 takes 1.5-1.9 s), 2ba1ad80 (tail).
	//   - Plasma (snd! 79688a34, event b472fbbe): switch 042134f6 -> default branch 1905c137
	//     (2aadf3a0, 38aa225e), 070df087, 313ed92b, 2ba1ad80.
	//   - Spike (snd! 2edf2404, event fd46e8a3): 079fc5db, switch 0ae86513 -> default branch
	//     327f1673 (1c667808, 3fddc026), 1e478586, 2ba1ad80.
	{Stem: "explosion_frag", SoundTag: 0x22480118, Layers: []Layer{
		{Tag: 0x18686a35, Event: 0xff32f29f, Node: 0x0957ada1, Split: true},
		{Tag: 0x18686a35, Event: 0xff32f29f, Node: 0x0eaf4e5b},
		{Tag: 0x18686a35, Event: 0xff32f29f, Node: 0x35016f03},
		{Tag: 0x18686a35, Event: 0xff32f29f, Node: 0x2ba1ad80},
	}},
	{Stem: "explosion_plasma", SoundTag: 0x79688a34, Layers: []Layer{
		{Tag: 0x67504511, Event: 0xb472fbbe, Node: 0x042134f6, Split: true},
		{Tag: 0x67504511, Event: 0xb472fbbe, Node: 0x070df087},
		{Tag: 0x67504511, Event: 0xb472fbbe, Node: 0x313ed92b},
		{Tag: 0x67504511, Event: 0xb472fbbe, Node: 0x2ba1ad80},
	}},
	{Stem: "explosion_spike", SoundTag: 0x2edf2404, Layers: []Layer{
		{Tag: 0xd2b148e3, Event: 0xfd46e8a3, Node: 0x079fc5db},
		{Tag: 0xd2b148e3, Event: 0xfd46e8a3, Node: 0x0ae86513, Split: true},
		{Tag: 0xd2b148e3, Event: 0xfd46e8a3, Node: 0x1e478586},
		{Tag: 0xd2b148e3, Event: 0xfd46e8a3, Node: 0x2ba1ad80},
	}},

	// The grenade bounce (ManifestVersion 24): each live-MP grenade proj (gggl 00000057
	// grenades[].projectile +0x68) names a material effects table ("object/material effects" +0x13c,
	// `libtool tag <proj>`), whose effects/sounds blocks 19, 24 and 25 carry, for the default
	// material (entry [0], material name 51710d2b), one snd! each. Block 19 is taken (INFERRED: the
	// bounce; the Library's notes call 19/24/25 the "bounce scuff", and the proj picks among them by
	// impact speed, bounce hard threshold at +0x95c). On the Frag and the Spike all three post the
	// SAME node, so the soft/hard pick changes nothing heard; on the Plasma and the Dynamo block 24
	// is another node, not extracted here. Each event's Play target is one layer, its whole pool the
	// takes, its attenuation the node chain's (Falloff). The container's impulse_scale RTPC
	// (17da4331, volume) is not applied: no impulse value is known to the viewer.
	//   - Frag (proj 580b8831, foot 0d6d28e0): snd! ef1002ca, sbnk 583f67e2, event e1025923 ->
	//     random 3b32a1fb, 6 takes 0.23-0.32 s (blocks 24 7cbf5672 and 25 f329d1c5 post 3b32a1fb too).
	//   - Plasma (proj 6071a622, foot dc4f7681): snd! cd825a59, sbnk 63e4cd35, event b35c5e17 ->
	//     sequence 3596d68f (two random containers 1147ab99, 1ac75fa2; their takes pooled here).
	//   - Dynamo (proj 1d92b3ea, foot ca45e89e): snd! 85e15d95, sbnk 7494f6cd, event e92c3d4d ->
	//     random 211303a6.
	//   - Spike (proj 49097214, foot c2a8e23b): snd! 14d3ddda, sbnk f0a69e5c, event 98bde11f ->
	//     random 284c1aab (block 24 968e7d1b posts the same node).
	{Stem: "bounce_frag", Layers: []Layer{{Tag: 0x583f67e2, Event: 0xe1025923, Node: 0x3b32a1fb}}},
	{Stem: "bounce_plasma", Layers: []Layer{{Tag: 0x63e4cd35, Event: 0xb35c5e17, Node: 0x3596d68f}}},
	{Stem: "bounce_dynamo", Layers: []Layer{{Tag: 0x7494f6cd, Event: 0xe92c3d4d, Node: 0x211303a6}}},
	{Stem: "bounce_spike", Layers: []Layer{{Tag: 0xf0a69e5c, Event: 0x98bde11f, Node: 0x284c1aab}}},

	// The Plasma's fuse whine (ManifestVersion 25). The Plasma proj (6071a622) names a "detonation
	// started" effect (+0x750, effe 20842fec; secondary flag 19 "detonation started effect attaches
	// to projectile"), played when its detonation timer starts ("detonation timer starts" +0x6f4 = 2,
	// INFERRED "when at rest"; "timer" +0x71c = [0.9, 0.95] s). The effect's onEffectStartSound is
	// snd! 6f4f4830 (sbnk 1db55179, max radius 20): its SFX event 72a3551e plays random 067a36d3,
	// 4 takes 1.62-1.92 s, longer than the fuse: the viewer cuts it at the detonation. The Frag,
	// Dynamo and Spike projs (and their parents) name no "detonation started" effect. The proj's
	// attached lsnd f6b7cc8d (the in-flight loop, 4.8-8.1 s takes) is extracted with every other
	// projectile's flight loops by footstepsounds (projloops.go, ProjectileLoops "grenade_1").
	//
	// fuse_plasma_player (ManifestVersion 26): the same snd!'s "SFX Player Event Name" ca6df955
	// (same bank tag 1db55179) plays random 0640df1c, 4 other takes 1.56-1.74 s; `libtool sound
	// 6f4f4830 -json` bus paths: world 067a36d3 +0 ... bus cce56dd7, total -15 dB; player 0640df1c
	// +5 ... bus df6b0130, total -10 dB. The viewer plays it for the followed player's own Plasma, the
	// world event for everyone else's, as the throw foley does (INFERRED: the player event is the
	// thrower's own; test.57 measured our world whine 7-10 dB under the game's for the followed player).
	{Stem: "fuse_plasma", Layers: []Layer{{Tag: 0x1db55179, Event: 0x72a3551e, Node: 0x067a36d3}}},
	{Stem: "fuse_plasma_player", Layers: []Layer{{Tag: 0x1db55179, Event: 0xca6df955, Node: 0x0640df1c}}},

	// The blast of a shot projectile that explodes on impact (ManifestVersion 22; the viewer's
	// impactSound.ts maps a weapon_key to the stem, shot_tables.toml [shot_impact] says which
	// weapons explode). Each is the proj's own "detonation sound" (+0x8e4, `libtool tag <proj>
	// -grep detonation`), and each event has the grenades' shape (`libtool sound <snd!> -tree`):
	// Play 1 -> a layer container of a switch on acoustic_space_type (group 87a3ead6, default
	// 41340480; every branch kept, Split) plus two random containers; Play 2 -> a one-take node.
	//   - M41 SPNKr: projs 267e2ad4 and 368ea9f2 -> snd! a437f53b, event 92098981 (sbnk 18686a35,
	//     the Frag's bank): 00f1cf57, 249141a6 (8 takes each), switch 33e84be3 (exterior 0563e700,
	//     interior 16346d45), 346e285c (media 28f100ac, the grenades' shared 0.92 s tail).
	//   - Fuel Rod SPNKr: proj c99735af -> snd! 355e1385, event 537fc4c6 (sbnk 89c2ce4a): switch
	//     02ab3877, 076b6129, 15f82c6e, 35278286. Its layer container carries an RTPC on
	//     player_nonplayer (d361c1f9, volume) that this extraction does not apply.
	//   - Hydra: projs 003ce73c and e0ac8a6c -> snd! 4b288fde, event 9def0b25 (sbnk 49978969):
	//     switch 0c13e388, 12a050d9, 3d3dd109, 1704bd10.
	// The Cindershot (230447b1) is not here: its weap's barrel names no projectile this pass found.
	{Stem: "explosion_rocket", SoundTag: 0xa437f53b, Layers: []Layer{
		{Tag: 0x18686a35, Event: 0x92098981, Node: 0x00f1cf57},
		{Tag: 0x18686a35, Event: 0x92098981, Node: 0x249141a6},
		{Tag: 0x18686a35, Event: 0x92098981, Node: 0x33e84be3, Split: true},
		{Tag: 0x18686a35, Event: 0x92098981, Node: 0x346e285c},
	}},
	{Stem: "explosion_fuel_rod", SoundTag: 0x355e1385, Layers: []Layer{
		{Tag: 0x89c2ce4a, Event: 0x537fc4c6, Node: 0x02ab3877, Split: true},
		{Tag: 0x89c2ce4a, Event: 0x537fc4c6, Node: 0x076b6129},
		{Tag: 0x89c2ce4a, Event: 0x537fc4c6, Node: 0x15f82c6e},
		{Tag: 0x89c2ce4a, Event: 0x537fc4c6, Node: 0x35278286},
	}},
	{Stem: "explosion_hydra", SoundTag: 0x4b288fde, Layers: []Layer{
		{Tag: 0x49978969, Event: 0x9def0b25, Node: 0x0c13e388, Split: true},
		{Tag: 0x49978969, Event: 0x9def0b25, Node: 0x12a050d9},
		{Tag: 0x49978969, Event: 0x9def0b25, Node: 0x3d3dd109},
		{Tag: 0x49978969, Event: 0x9def0b25, Node: 0x1704bd10},
	}},

	// The thruster's impulse blast (bank `sb_007_abl_evade`, found by name): event 307114b6,
	// `play_007_abl_evade_blast_player` (named by template against a dictionary of 138,886 tokens,
	// expected collision 0.00091, re-closed by the complementary `_player`/`_nonplayer` pair on the
	// same radical; `abilityImpulseSound.ts`). Three variants: the game draws one per dash, same as
	// `replaySoundVariants.ts`'s `thruster_activate`/`_v2`/`_v3` list.
	{Stem: "thruster_activate", Name: "sb_007_abl_evade", Event: 0x307114b6, Variants: 3},

	// LAYERED GESTURES (ManifestVersion 5): the candidate events found for these stems were left
	// shipped because their duration did not match the one-media pack file — they are assembled
	// from more than one layer. Each layer here is a Layer{Media: 0}: every media the event plays
	// becomes its own file, at the bank's own authored volume and start offset
	// (wwise.Bank.EventMediaMix), never mixed down and never an ear pick.
	//   - active camo's activation, `play_007_abl_activecamo_activate_player` (aa932bc4, bank
	//     `sb_007_abl_activecamo`, 1924 ms for its single media when read as one take — left
	//     shipped before because that one take (3415 ms shipped) did not match; layered, every
	//     media the event plays goes out at its own bank-authored offset.
	{Stem: "camo_activate", Layers: []Layer{{Name: "sb_007_abl_activecamo", Event: 0xaa932bc4}}},
	//   - the overshield's start and end, found the same way (name survey, `.ai/V7.5/
	//     RE_BANQUES_SONORES_NOMMEES`): bank `sb_007_abl_overshield`, events 09eec642
	//     (activate) and 40d46c8f (deactivate).
	{Stem: "overshield_activate", Layers: []Layer{{Name: "sb_007_abl_overshield", Event: 0x09eec642}}},
	{Stem: "overshield_deactivate", Layers: []Layer{{Name: "sb_007_abl_overshield", Event: 0x40d46c8f}}},

	// The translocator's teleport, two Wwise EVENTS of the device's bank `sb_007_abl_quantum`
	// (translocationSound.ts): the carrier's own departure, `play_007_abl_quantum_teleport_
	// player_start` (10f62776, media 123675313), then, 0.20 s later, the teleport effect
	// (efe84c70, media 596614165). The 0.20 s is not an ear measurement: it is the translocator's
	// own warmup field (eqip a1344fc2 +0x20, TRANSLOCATION_WARMUP_MS in translocationSound.ts),
	// decoded from the game's tag data, so it is a bank-adjacent fact the data gives, not a pick.
	{Stem: "translocator_teleport", Layers: []Layer{
		{Name: "sb_007_abl_quantum", Event: 0x10f62776, Media: 123675313},
		{Name: "sb_007_abl_quantum", Event: 0xefe84c70, Media: 596614165, BaseOffsetMs: 200},
	}},

	// melee_kill plays only on a MELEE KILL (KILL_SPRITE_SOUND_STEMS['killfeed-65'],
	// replaySound.ts), never on an ordinary melee swing — the same context as every other
	// weapon's kill confirm. The kill confirm is one sound for the whole sandbox (Library
	// hud-reticle.md "Per weapon or global"): every weapon's lethal snd! reaches the same media,
	// 3a70f021, in bank tag 66ba5285; the BR75's own kill event (78a1363d) is used to reach it,
	// pinned by Media so a future second media on that event cannot change this stem.
	{Stem: "melee_kill", Tag: 0x66ba5285, Event: 0x78a1363d, Media: 0x3a70f021},

	// The Fusion Coil's four kill-sprite stems (KILL_SPRITE_SOUND_STEMS, replaySound.ts: killfeed-42
	// shock, -43 blast, -44 fusion, -45 plasma). The game's own data carries exactly ONE bloc with a
	// sound chain, `bloc e5bb2c19` ("Fusion Coil"): its detonation attachment (effe c5425a13) ->
	// projectile (proj 57bb405a) -> detonation effect (effe d50e27b3) -> `snd! ff976eae` (own bank
	// tag bb3c420a, SFX Event b3aade5b, 4 stereo takes 1.33-1.73 s) -- the Library's
	// docs/research/coil-and-match-end-sounds.md section A, CONFIRMED by `libtool tag e5bb2c19
	// -json` / `libtool sound ff976eae`. The four `weap` variant-form tags carrying the four kinds'
	// distinct looks (1d63a8cd Hardlight, 2e4faab6/b44e6c18/e9e7ff79 -- `libtool know coil`,
	// 2026-12-07) carry NO detonation effect or idle hum of their own: each has only `gldf` light
	// attachments and an `item detonation damage effect` (jpt! feac2551 or 0d203522, both resolving
	// to the SAME `desd 71205134` hit-sound table the bloc's damage chain also reaches) -- confirmed
	// structurally identical across all four weap ids (`libtool tag <id> -json`, no effe/lsnd field
	// beyond the shared jpt!). INFERRED (the doc's own note): in gameplay every kind plays the
	// placed coil's own blast, since no kind-specific detonation sound exists anywhere in the data.
	// The shipped stems' durations (coil_blast 3033 ms, coil_fusion 5013 ms, coil_plasma 5302 ms,
	// coil_shock 2610 ms -- read from their Ogg Opus granule positions) are all longer than any
	// single blast take, consistent with each shipped file being a premixed blend of this blast
	// plus other layers (the idle-hum stop and the detonation afterglow lsnd 9f495162 the doc also
	// found on effe c5425a13), never shorter, so the blast role is not contradicted by the shipped
	// length. All four stems therefore share the one resolved layer.
	{Stem: "coil_blast", Layers: []Layer{{Tag: 0xbb3c420a, Event: 0xb3aade5b, Takes: 4}}},
	{Stem: "coil_fusion", Layers: []Layer{{Tag: 0xbb3c420a, Event: 0xb3aade5b, Takes: 4}}},
	{Stem: "coil_plasma", Layers: []Layer{{Tag: 0xbb3c420a, Event: 0xb3aade5b, Takes: 4}}},
	{Stem: "coil_shock", Layers: []Layer{{Tag: 0xbb3c420a, Event: 0xb3aade5b, Takes: 4}}},
	// Four multiplayer announcer lines, read by DIRECT ID instead of a guessed vocalization name
	// (unlike internal/announcer's name survey, internal/endmatchvoice's duration-matched
	// candidates): the Library's announcer-objective-lines.md enumerates every line of the
	// announcer's dialogue tag (udlg 2b67f169) by its own subtitle text, giving an exact snd!/
	// event/media per row, confirmed against this install (sbnk 60650144, Wwise bank a471c2ab,
	// one media each, STREAMED under Sound\win\<language>, picked up here the same way the grenade
	// detonations stream: mediaBytes falls through to the StreamIndex when the bank's own copy is
	// not complete). Matched to the shipped stem by meaning AND length (within a few ms, measured
	// from the shipped file's own Ogg granule position):
	//   - round_over_en: "Round Over" (event 8a706ae8, media 137f7839, 1.707s vs shipped 1.713s).
	//   - end_defeat_voice_en_01: "Defeat" (event d368376a, media 11c5664d, 1.088s vs shipped
	//     1.095s) -- supersedes endmatchvoice's guessed "defeat" candidate for this stem.
	//   - end_defeat_voice_en_02: "Defeat (2nd read)" (event e0406d2f, media 04859db6, 1.557s vs
	//     shipped 1.564s) -- the random second take endMatchSound.ts's pickTake alternates with.
	//   - end_victory_voice_en_01: "Victory (2nd read)" (event a11cd795, media 16eee256, 1.237s vs
	//     shipped 1.244s); the table's first "Victory" read (1.579s) does not match this shipped
	//     file's length and is not used.
	{Stem: "round_over_en", Tag: 0x60650144, Event: 0x8a706ae8, Media: 0x137f7839},
	{Stem: "end_defeat_voice_en_01", Tag: 0x60650144, Event: 0xd368376a, Media: 0x11c5664d},
	{Stem: "end_defeat_voice_en_02", Tag: 0x60650144, Event: 0xe0406d2f, Media: 0x04859db6},
	{Stem: "end_victory_voice_en_01", Tag: 0x60650144, Event: 0xa11cd795, Media: 0x16eee256},
	// "Game Tied" (snd! 65d98fb3): 1.259 s by `libtool sound`, the shipped file's exact length
	// (the Library's announcer-objective-lines.md, 1a7dc402). Not "Tie" (0.832 s) nor "Round
	// Tied" (1.472 s).
	{Stem: "end_tie_voice_en_01", Tag: 0x60650144, Event: 0x444cf513, Media: 0x3b7c000f},

	// The CTF flag family (objective_flag_*): every shipped file ran LONGER than any single
	// announcer line because each premixes the mode's own interface sound with a voice line the
	// announcer track ALREADY schedules separately (OBJECTIVE_VOICE in announcerVoice.ts:
	// flagcaptured/flagcapturedenemy for captures, flagtakenally/flagtakenenemy for steals,
	// teamflagreturned/enemyflagreturned for returns) -- so only the mode's own SFX is extracted
	// here; the voice is never duplicated. Bank `sb_004_mod_mp_ctf` (found by name, same mechanism
	// as `sb_004_mod_mp_assault`), confirmed on the installed game (libtool/own hashing, same
	// convention this package's header documents, verified against the already-known
	// play_004_mod_mp_assault_bomb_detonated hash):
	//   - flag_captures ("scored"): event `play_004_mod_mp_ctf_flag_scored_team` (59223651) and
	//     `_flag_scored_enemy` (be7759aa), each TWO media (the base capture cue plus a second,
	//     louder alert layer, same "declares its second layer" gesture objectiveSound.ts already
	//     described for this family) -- LAYERED, Media: 0 expands both.
	//   - flag_steals ("taken" in the game's own event name, not "stolen"): event
	//     `_flag_taken_team` (fefed142) and `_flag_taken_enemy` (f4084c17), each two media, same
	//     layered shape.
	//   - flag_grabs ("pickup" in the game's own event name): event `_flag_pickup_team` (ff3e5807)
	//     and `_flag_pickup_enemy` (47b28508), one media each -- no announcer voice exists for a
	//     grab (OBJECTIVE_VOICE has no flag_grabs entry), so nothing is omitted here either.
	//   - flag_returns: event `_flag_returned` (b2a0d0f0), one media, no side (the game has no
	//     `_team`/`_enemy` twin, matching objectiveSound.ts's own note).
	// "stolen"/"grabbed"/"dropped" were tried first and do not exist in this bank; "taken" and
	// "pickup" do, confirmed by non-empty EventMedia.
	{Stem: "objective_flag_scored_team", Layers: []Layer{{Name: "sb_004_mod_mp_ctf", Event: 0x59223651}}},
	{Stem: "objective_flag_scored_enemy", Layers: []Layer{{Name: "sb_004_mod_mp_ctf", Event: 0xbe7759aa}}},
	{Stem: "objective_flag_stolen_team", Layers: []Layer{{Name: "sb_004_mod_mp_ctf", Event: 0xfefed142}}},
	{Stem: "objective_flag_stolen_enemy", Layers: []Layer{{Name: "sb_004_mod_mp_ctf", Event: 0xf4084c17}}},
	{Stem: "objective_flag_grabbed_team", Name: "sb_004_mod_mp_ctf", Event: 0xff3e5807},
	{Stem: "objective_flag_grabbed_enemy", Name: "sb_004_mod_mp_ctf", Event: 0x47b28508},
	{Stem: "objective_flag_returned", Name: "sb_004_mod_mp_ctf", Event: 0xb2a0d0f0},

	// objective_oddball_tick_team/_enemy: the Oddball bank's own scoring-tick events (tag
	// b0c651ea, already loaded for the skull family), kept under their own stem now that the
	// zone modes bank (1c609526) gives the Strongholds/KOTH tick its own, separate events (below).
	// skullSound.ts was pointed at objective_zone_tick_team/_enemy only because that is where the
	// same-sounding file happened to live before this package resolved either source; now that
	// both are game-sourced from DIFFERENT events, each keeps its own name. One take each, pinned
	// by Media since each event also plays its own media a second time as a back-to-back repeat.
	{Stem: "objective_oddball_tick_team", Tag: 0xb0c651ea, Event: 0x60468d1a, Media: 578850042},
	{Stem: "objective_oddball_tick_enemy", Tag: 0xb0c651ea, Event: 0xb72c33bf, Media: 444143858},

	// The zone modes bank (tag 1c609526, Wwise bank 3c312014, already loaded for
	// objective_zone_captured_team/_enemy/objective_zone_contested above) also carries the
	// Strongholds/KOTH family this builder's brief covers:
	//
	//   - CAPTURING, team (gauge climbing): event d8a2fcb8 posts TWO SEPARATE Play actions, each
	//     its own one-media container (2d12b94d 1.951s, 0569e674 2.886s) -- the Wwise signature of
	//     two media played TOGETHER, not alternatives (confirmed: of the bank's ~95 events, this is
	//     the only one with two Play actions under one event id; every random/alternative-takes
	//     event here has exactly one Play action with several media in its container). Layers with
	//     Media == 0 expands both into their own layer file.
	//   - CAPTURING, enemy: CONFIRMED to not exist, not left OPEN. `libtool sound -bank 3c312014
	//     -tree` shows d8a2fcb8 with no `rtpc` and no switch (every side-dependent event in this
	//     bank marks it with one), and the bank's other candidates by length/meaning don't fit:
	//     contested (c3327c0b, 1.18s) and the captured copies (226ee45c, 2.30s) are already their
	//     own sounds. The trigger (zoneSound.ts's ZONE_SOUND_STEMS.capturing, now team-only) stays
	//     silent on the enemy side; objective_zone_capturing_enemy.ogg is removed, not shipped.
	//   - SECURING (KOTH guard siren), team/enemy: events 93f632c0 (3 media, 1.463s each) and
	//     dcf980a5 (4 media, 1.300s each), each a random/sequence container set to loop forever
	//     continuous -- the game holds the siren by looping through its own media for as long as
	//     the guard holds, stopped by 4a4b0852/d048aec7. This package has no held-loop playback
	//     path (one is landing on another branch, per this builder's brief); Takes extracts the
	//     media as alternatives and the viewer plays one per (re-)trigger, same as before. A true
	//     held loop is the follow-up once that path exists.
	//   - the ZONE's OWN scoring tick, team/enemy: events 1badec8a (5 media, ~1.108s) and af31554f
	//     (5 media, ~1.073s), also loop-forever-continuous random containers -- the SAME role
	//     objective_zone_tick_team/_enemy already plays, but from the zone bank's own, separate
	//     copy (not the Oddball bank's scoring_team/scoring_enemy, which now keep their own stem
	//     above). Takes extracts the 5 alternatives each; the viewer already triggers one tick per
	//     play (zoneSound.ts).
	{Stem: "objective_zone_capturing_team", Layers: []Layer{{Tag: 0x1c609526, Event: 0xd8a2fcb8}}},
	{Stem: "objective_zone_securing_team", Layers: []Layer{{Tag: 0x1c609526, Event: 0x93f632c0, Takes: 3}}},
	{Stem: "objective_zone_securing_enemy", Layers: []Layer{{Tag: 0x1c609526, Event: 0xdcf980a5, Takes: 4}}},
	{Stem: "objective_zone_tick_team", Layers: []Layer{{Tag: 0x1c609526, Event: 0x1badec8a, Takes: 5}}},
	{Stem: "objective_zone_tick_enemy", Layers: []Layer{{Tag: 0x1c609526, Event: 0xaf31554f, Takes: 5}}},

	// objective_zone_new (not in this bank's event list, not in a `sb_004_mod_mp_strongholds` or
	// `sb_004_mod_mp_totalcontrol` bank by name either -- both absent from this install) stays
	// shipped, OPEN. Duration 5.145s (replayAudio.ts:53 already notes this one). Trigger:
	// zoneSound.ts's subsequentHills -- every KOTH hill movement except the match's first.

	// The end-of-match music, Victory/Defeat/Tie (endMatchSound.ts's END_MUSIC_STEMS): the
	// Library's decoder (infinite-library docs/research/coil-and-match-end-sounds.md section B)
	// resolved the bank -- sbnk tag 0001ecb6 (Wwise bank id 4cbd76bc) -- and each track's own
	// media id, confirmed by decoded length within 7 ms of the shipped file: victory 075c09ce
	// (10.588s vs shipped 10.595s), defeat 10fc326e (9.926s vs shipped 9.933s), tie 2b3aa0ab
	// (11.667s vs shipped 11.673s). All three are 4 channels at 48 kHz, STREAMED from
	// Sound\win\SFX\sb_130_mus_multiplayer_global.pck (the same .pck introThemeMedia reads,
	// internal/footstepsounds/intro.go). The bank's 30 events (three dispatchers --177cacc0,
	// 7fa1af56, 8825bcc5 -- each reaching all 17 of the bank's media through one Wwise MUSIC
	// switch container, 3c364a65) are MUSIC nodes this package's event walk cannot descend (see
	// MediaOnly's own doc), so each track is pinned by media id directly, no event. Which switch
	// value picks which track is OPEN and not needed here: the viewer already knows win, lose or
	// tie and asks for the stem by name.
	{Stem: "end_victory_music_01", Tag: 0x0001ecb6, MediaOnly: 0x075c09ce},
	{Stem: "end_defeat_music_01", Tag: 0x0001ecb6, MediaOnly: 0x10fc326e},
	{Stem: "end_tie_music_01", Tag: 0x0001ecb6, MediaOnly: 0x2b3aa0ab},
}

// bankDirs are the platform globals modules this package scans for bank tags and, by name,
// `sbnk` tags: the same folders uisounds.go and the announcer's banks read.
func bankDirs(gameRoot string) []string {
	return []string{filepath.Join(gameRoot, "pc", "globals"), filepath.Join(gameRoot, "any", "globals")}
}

// Take is an extracted sound: its file, the event and media it came from, and its length. A
// LAYERED sound (Sound.Layers) has no File/Event/Media/DurationMs of its own: Layers lists every
// one of its own files instead, each at the bank's own authored volume and start offset.
type Take struct {
	File       string `json:"file"`
	Event      uint32 `json:"event"`
	Media      uint32 `json:"media"`
	DurationMs int    `json:"durationMs"`
	// Layers, non-empty only for a layered sound, lists every layer's own file, to be scheduled
	// together (never mixed down): each at its own start offset and the bank's own authored gain.
	Layers []LayerTake `json:"layers,omitempty"`
	// Tails, on a blast whose detonation sound names a Sound Tails `stai` (ManifestVersion 27),
	// maps the stai's entry index ("0".."9", INFERRED the acoustic-space index) to the stem of the
	// tail sound it names (tail_<snd!>, itself a one-layer Take in Sounds).
	Tails map[string]string `json:"tails,omitempty"`
}

// LayerTake is one layer of a layered sound: its file (or, for a layer built from Layer.Takes, its
// several alternative files -- a random container's takes, never played together), its start
// offset within the gesture (ms, 0 for the first layer), its length, and the bank's own authored
// volume for its media (dB, 0 = unchanged — summed node volumes, never an ear trim).
type LayerTake struct {
	// File is this layer's one file; set when it has exactly one take.
	File string `json:"file,omitempty"`
	// Files is this layer's alternative takes (a Layer.Takes > 0 random container); set instead
	// of File when it has more than one. The viewer (layeredSound.ts) picks one per play.
	Files      []string `json:"files,omitempty"`
	OffsetMs   int      `json:"offsetMs"`
	DurationMs int      `json:"durationMs"`
	GainDb     float64  `json:"gainDb"`
	// NormalizeDb is the part of GainDb the game's loudness normalization adds for the layer's
	// takes (each take's `akd ` gain under its chain's effective flag, wwise.AKDs.NormalizeDB),
	// absent when 0. NormalizeDbs, set instead when the layer's alternative takes differ, holds
	// each file's value, not folded into GainDb (version 28).
	NormalizeDb  float64   `json:"normalizeDb,omitempty"`
	NormalizeDbs []float64 `json:"normalizeDbs,omitempty"`
	// Bus is the layer's output bus id (8 hex digits, wwise.BusPath.Bus of its first media's node
	// chain); absent when no node names one (version 20).
	Bus string `json:"bus,omitempty"`
	// ReverbDB is the layer's zone reverb send, dB against its own level (the summed game aux send
	// volumes of its first media's node chain), set only when that chain effectively uses the
	// game-defined aux sends (wwise.MediaMix.ReverbDB); absent, the layer is dry (version 21).
	ReverbDB *float64 `json:"reverbDb,omitempty"`
	// Space, set on a part of an acoustic_space_type switch branch (Layer.Split, splitSpaceNode,
	// version 19): the switch values that select this layer's branch. The viewer plays it only
	// when the sound's acoustic zone gives one of them (layeredSound.ts), or, with no zone or a
	// value no branch lists, when Default is one of them. Absent: the layer always plays.
	Space *LayerSpace `json:"space,omitempty"`
	// Falloff is the attenuation this layer's first media plays with (8 hex digits, the
	// wwise.MediaMix.Attenuation of its node chain), a key of Manifest.Falloffs (version 23).
	// The game builds a blast from distance bands: each layer's own dry volume curve makes it
	// audible only in its own range (the Plasma's crackle pools 0 to 5 units, its far layer 18 to
	// 100). Absent when the chain names no attenuation or it has no dry volume curve.
	Falloff string `json:"falloff,omitempty"`
}

// LayerSpace is the acoustic space selection of one LayerTake: its branch's values and the
// switch's default value, each 8 hex digits (the Wwise FNV-1 of the value's lowercase name).
type LayerSpace struct {
	Values  []string `json:"values"`
	Default string   `json:"default"`
}

// Manifest lists the extracted sounds by stem; a variant-rotated sound's extra takes are keyed
// by their own stem (stem_v2, ...), exactly as the viewer requests them.
type Manifest struct {
	Version int             `json:"version"`
	Sounds  map[string]Take `json:"sounds"`
	// Falloffs maps an attenuation id a layer names (LayerTake.Falloff) to its distance curves:
	// the same soundtags.Falloff the foot step and shot manifests carry, plus the high-pass and
	// low-pass curves where the attenuation has them (version 23).
	Falloffs map[string]soundtags.Falloff `json:"falloffs,omitempty"`
}

// Options says where the game is and where the files go.
type Options struct {
	GameRoot string
	OutDir   string
}

// Result is what a build did: the manifest written, the files and bytes, and the stems it could
// not extract (bank or event not found in this install).
type Result struct {
	Manifest *Manifest
	Files    int
	Bytes    int64
	Missing  []string
	// FalloffMisses lists the attenuations a layer's chain names (non-zero id) whose curves could
	// not be read ("<attenuation> in bank <bank>"): a lookup miss, so that layer carries no Falloff
	// and plays at every distance. A layer whose chain names no attenuation is not listed here.
	FalloffMisses []string
	// TailMisses lists why a blast's Sound Tails were not read or a tail was not extracted.
	TailMisses []string
}

// Build extracts the event sounds into opts.OutDir and writes the manifest there. A sound whose
// bank or event the install does not carry is recorded in Result.Missing, never an error: the
// viewer falls back to the embedded file.
func Build(ctx context.Context, opts Options) (*Result, error) {
	if err := os.MkdirAll(opts.OutDir, 0o755); err != nil {
		return nil, err
	}
	tagBanks, nameBanks, ix, err := loadBanks(opts.GameRoot)
	if err != nil {
		return nil, fmt.Errorf("eventsounds: %w", err)
	}
	streams := gameStreams(ctx, opts.GameRoot)
	res := &Result{Manifest: &Manifest{Version: ManifestVersion, Sounds: map[string]Take{}, Falloffs: map[string]soundtags.Falloff{}}}
	// Attenuations are read from the layer's own bank or, failing that, from the bank that has
	// them (the shared attenuations live in banks of their own): soundtags.Media's lookup.
	media := soundtags.NewMedia(ix, opts.GameRoot)
	falloffOf := func(bk *wwise.Bank, id uint32) (string, bool) {
		key := fmt.Sprintf("%08x", id)
		if _, ok := res.Manifest.Falloffs[key]; ok {
			return key, true
		}
		a, ok := media.Attenuation(bk, id)
		if !ok {
			res.FalloffMisses = append(res.FalloffMisses, fmt.Sprintf("%s in bank %08x (not found)", key, bk.ID))
			return "", false
		}
		f, ok := soundtags.FalloffWithFiltersOf(a)
		if !ok {
			res.FalloffMisses = append(res.FalloffMisses, fmt.Sprintf("%s in bank %08x (no dry volume curve)", key, bk.ID))
			return "", false
		}
		res.Manifest.Falloffs[key] = f
		return key, true
	}
	for _, s := range Sounds {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if len(s.Layers) > 0 {
			n, err := extractLayered(tagBanks, nameBanks, s, opts.OutDir, res.Manifest.Sounds, streams, falloffOf)
			if err != nil {
				return nil, fmt.Errorf("eventsounds: %s: %w", s.Stem, err)
			}
			if n == 0 {
				res.Missing = append(res.Missing, s.Stem)
			} else if s.SoundTag != 0 {
				tn, err := extractTails(ix, media, tagBanks, s, opts.OutDir, res.Manifest.Sounds, streams, falloffOf, func(m string) { res.TailMisses = append(res.TailMisses, m) })
				if err != nil {
					return nil, fmt.Errorf("eventsounds: %s tails: %w", s.Stem, err)
				}
				n += tn
			}
			res.Files += n
			continue
		}
		var bank *wwise.Bank
		if s.Tag != 0 {
			bank = tagBanks[s.Tag]
		} else {
			bank = nameBanks[wwise.ID(s.Name)]
		}
		if bank == nil {
			res.Missing = append(res.Missing, s.Stem)
			continue
		}
		if s.MediaOnly != 0 {
			n, err := extractMediaOnly(bank, s, opts.OutDir, res.Manifest.Sounds, streams)
			if err != nil {
				return nil, fmt.Errorf("eventsounds: %s: %w", s.Stem, err)
			}
			if n == 0 {
				res.Missing = append(res.Missing, s.Stem)
			}
			res.Files += n
			continue
		}
		n, err := extract(bank, s, opts.OutDir, res.Manifest.Sounds, streams)
		if err != nil {
			return nil, fmt.Errorf("eventsounds: %s: %w", s.Stem, err)
		}
		if n == 0 {
			res.Missing = append(res.Missing, s.Stem)
		}
		res.Files += n
	}
	for _, t := range res.Manifest.Sounds {
		if t.File != "" {
			if info, err := os.Stat(filepath.Join(opts.OutDir, t.File)); err == nil {
				res.Bytes += info.Size()
			}
		}
		for _, l := range t.Layers {
			files := l.Files
			if l.File != "" {
				files = []string{l.File}
			}
			for _, f := range files {
				if info, err := os.Stat(filepath.Join(opts.OutDir, f)); err == nil {
					res.Bytes += info.Size()
				}
			}
		}
	}
	sort.Strings(res.Missing)
	if err := writeManifest(opts.OutDir, res.Manifest); err != nil {
		return nil, err
	}
	slog.InfoContext(ctx, "event sounds extracted", "files", res.Files, "missing", res.Missing)
	return res, nil
}

// gameStreams indexes the game's Sound\win streamed media once per build (announcer.SoundRoot's
// result; the same folder the announcer catalog already reads). A missing or unreadable folder
// is not a build error: a streamed-only sound this returns nil for is simply recorded Missing,
// the same as before this index existed.
func gameStreams(ctx context.Context, gameRoot string) *wwise.StreamIndex {
	idx, err := wwise.BuildStreamIndex(announcer.SoundRoot(gameRoot))
	if err != nil {
		slog.WarnContext(ctx, "eventsounds: no streamed media index", "err", err)
		return nil
	}
	return idx
}

// mediaBytes returns one media's raw bytes: embedded in its bank when that copy is complete
// (wwise.RIFFComplete -- a bank can embed a short "prefetch" stub of a media that is really
// streamed, under the same id, and that stub must never be used as if it were the whole file),
// else streamed from streams (gameStreams' result; nil is handled, it simply never has the id).
// false when neither has a complete copy.
func mediaBytes(bank *wwise.Bank, streams *wwise.StreamIndex, id uint32) ([]byte, bool) {
	if raw, ok := bank.Embedded[id]; ok && wwise.RIFFComplete(raw) {
		return raw, true
	}
	raw, ok, err := streams.Read(id)
	if err != nil || !ok {
		return nil, false
	}
	return raw, true
}

// extract writes one sound's media as one or more Ogg files (stem, stem_v2, ... up to
// s.Variants, or just stem when Variants is 0 or 1) into sounds, and returns how many it wrote.
// A media id not embedded in bank is tried against streams (nil when the build found no
// Sound\win to index) before being counted as missing.
func extract(bank *wwise.Bank, s Sound, outDir string, sounds map[string]Take, streams *wwise.StreamIndex) (int, error) {
	media := bank.EventMedia(s.Event)
	if s.Media != 0 {
		media = filterMedia(media, s.Media)
	}
	if len(media) == 0 {
		return 0, nil
	}
	want := s.Variants
	if want < 1 {
		want = 1
	}
	if want > len(media) {
		want = len(media)
	}
	written := 0
	for i := 0; i < want; i++ {
		stem := s.Stem
		if i > 0 {
			stem = fmt.Sprintf("%s_v%d", s.Stem, i+1)
		}
		raw, ok := mediaBytes(bank, streams, media[i])
		if !ok {
			continue
		}
		f, err := wwise.ParseMediaFormat(raw)
		if err != nil || f.Codec != wwise.CodecVorbis {
			continue
		}
		ogg, err := wwvorbis.Repack(raw)
		if err != nil {
			return written, fmt.Errorf("media %d: %w", media[i], err)
		}
		file := stem + ".ogg"
		if err := os.WriteFile(filepath.Join(outDir, file), ogg.Ogg, 0o644); err != nil {
			return written, err
		}
		sounds[stem] = Take{File: file, Event: s.Event, Media: media[i], DurationMs: ogg.DurationMs()}
		written++
	}
	return written, nil
}

// extractLayered writes every layer of a layered Sound (s.Layers), at the bank's own authored
// gain and start offset (wwise.Bank.EventMediaMix), and records them together under the stem in
// sounds. A Layer whose bank or event the install does not carry drops the WHOLE sound (never a
// partial layer set: a gesture missing one of its layers is not the gesture), returning 0
// written.
//
// Each Layer picks its media one of three ways (see Layer's own doc): Media set is one pinned
// take; Takes > 0 is a random container's several ALTERNATIVE takes of this one layer (never
// simultaneous: written stem__l{i}_t{j}.ogg, recorded together as LayerTake.Files, the viewer
// picks one per play); neither set EXPANDS the event's media into that many simultaneous layers
// (stem__l{i}.ogg each). A layer's media is read through mediaBytes (embedded, else streamed),
// the same fallback extract() uses.
//
// falloffOf, when not nil, records an attenuation's curves in the manifest and returns its key
// (false when it cannot be read): each layer names the attenuation of its first media's chain.
func extractLayered(tagBanks, nameBanks map[uint32]*wwise.Bank, s Sound, outDir string, sounds map[string]Take, streams *wwise.StreamIndex, falloffOf func(*wwise.Bank, uint32) (string, bool)) (int, error) {
	type pick struct {
		bank   *wwise.Bank
		event  uint32
		media  []uint32 // one id normally; more than one only for a Takes layer's alternatives
		baseMs int
		space  *LayerSpace
	}
	var picks []pick
	for _, l := range s.Layers {
		var bank *wwise.Bank
		if l.Tag != 0 {
			bank = tagBanks[l.Tag]
		} else {
			bank = nameBanks[wwise.ID(l.Name)]
		}
		if bank == nil {
			return 0, nil
		}
		if l.Media != 0 {
			picks = append(picks, pick{bank: bank, event: l.Event, media: []uint32{l.Media}, baseMs: l.BaseOffsetMs})
			continue
		}
		if l.Node != 0 {
			nodes := []uint32{l.Node}
			// A split switch on acoustic_space_type keeps EVERY branch, each part tagged with the
			// values that select it (splitSpaceNode); the viewer plays the zone's branch only.
			var spaces [][]uint32
			var spaceDefault uint32
			if l.Split {
				parts, def, ok, err := splitSpaceNode(bank, l.Node)
				if err != nil {
					return 0, fmt.Errorf("layer node %08x: %w", l.Node, err)
				}
				if ok {
					nodes = nodes[:0]
					for _, p := range parts {
						nodes = append(nodes, p.node)
						spaces = append(spaces, p.values)
					}
					spaceDefault = def
				}
			}
			if l.Split && spaces == nil {
				var err error
				if nodes, err = splitNode(bank, l.Node); err != nil {
					return 0, fmt.Errorf("layer node %08x: %w", l.Node, err)
				}
				if len(nodes) == 0 {
					return 0, nil
				}
			}
			for k, node := range nodes {
				media, err := resolveNodeMedia(bank, node)
				if err != nil {
					return 0, fmt.Errorf("layer node %08x: %w", node, err)
				}
				if len(media) == 0 {
					return 0, nil
				}
				n := l.Takes
				if n < 1 || n > len(media) {
					n = len(media)
				}
				// l.Event, when set, is the event that plays this node: its media's node chain gives
				// the layer its bank-authored gain and initial delay (EventMediaMix); 0 leaves both 0.
				pk := pick{bank: bank, event: l.Event, media: media[:n], baseMs: l.BaseOffsetMs}
				if spaces != nil {
					pk.space = &LayerSpace{Default: fmt.Sprintf("%08x", spaceDefault)}
					for _, v := range spaces[k] {
						pk.space.Values = append(pk.space.Values, fmt.Sprintf("%08x", v))
					}
				}
				picks = append(picks, pk)
			}
			continue
		}
		media := bank.EventMedia(l.Event)
		if len(media) == 0 {
			return 0, nil
		}
		if l.Takes > 0 {
			n := l.Takes
			if n > len(media) {
				n = len(media)
			}
			picks = append(picks, pick{bank: bank, event: l.Event, media: media[:n], baseMs: l.BaseOffsetMs})
			continue
		}
		for _, m := range media {
			picks = append(picks, pick{bank: bank, event: l.Event, media: []uint32{m}, baseMs: l.BaseOffsetMs})
		}
	}
	if len(picks) == 0 {
		return 0, nil
	}
	var layers []LayerTake
	written := 0
	for i, p := range picks {
		mixes := p.bank.EventMediaMix(p.event)
		mix := mixes[p.media[0]]
		offsetMs := p.baseMs + int(mix.InitialDelaySec*1000)
		var files []string
		var normalize []float64
		durMs := 0
		for j, mediaID := range p.media {
			raw, ok := mediaBytes(p.bank, streams, mediaID)
			if !ok {
				return 0, nil
			}
			// Each take's loudness normalization under its own chain's flag (version 28).
			var akd wwise.AKDs
			akd.Note(mediaID, raw)
			own, ok := mixes[mediaID]
			if !ok {
				own = mix
			}
			normalize = append(normalize, akd.NormalizeDB(own, mediaID))
			f, err := wwise.ParseMediaFormat(raw)
			if err != nil || f.Codec != wwise.CodecVorbis {
				return 0, nil
			}
			ogg, err := wwvorbis.Repack(raw)
			if err != nil {
				return 0, fmt.Errorf("layer %d take %d media %d: %w", i, j, mediaID, err)
			}
			file := fmt.Sprintf("%s__l%d.ogg", s.Stem, i)
			if len(p.media) > 1 {
				file = fmt.Sprintf("%s__l%d_t%d.ogg", s.Stem, i, j)
			}
			if err := os.WriteFile(filepath.Join(outDir, file), ogg.Ogg, 0o644); err != nil {
				return 0, err
			}
			files = append(files, file)
			if j == 0 {
				durMs = ogg.DurationMs()
			}
			written++
		}
		lt := LayerTake{OffsetMs: offsetMs, DurationMs: durMs, GainDb: mix.GainDB, Space: p.space, ReverbDB: mix.ReverbDB()}
		// The loudness normalization folds into the layer's one gainDb when every take of the layer
		// has the same; alternative takes that differ keep theirs apart in NormalizeDbs (not played
		// yet: the viewer has one gain per layer, docs/TODO.md).
		if same(normalize) {
			lt.NormalizeDb = normalize[0]
			lt.GainDb = mix.LevelDB(normalize[0])
		} else {
			lt.NormalizeDbs = normalize
		}
		if mix.Path.Bus != 0 {
			lt.Bus = fmt.Sprintf("%08x", mix.Path.Bus)
		}
		if mix.Attenuation != 0 && falloffOf != nil {
			if key, ok := falloffOf(p.bank, mix.Attenuation); ok {
				lt.Falloff = key
			}
		}
		if len(files) > 1 {
			lt.Files = files
		} else {
			lt.File = files[0]
		}
		layers = append(layers, lt)
	}
	sounds[s.Stem] = Take{Layers: layers}
	return written, nil
}

// extractMediaOnly writes s.MediaOnly's bytes as stem.ogg directly (no event, no music hierarchy
// read): the same mediaBytes fallback (embedded, else streamed) as extract(), for a Sound whose
// media sits under a Wwise MUSIC node this package's event walk does not descend (see
// Sound.MediaOnly's own doc). Returns 1 written, or 0 when the install does not carry this media.
func extractMediaOnly(bank *wwise.Bank, s Sound, outDir string, sounds map[string]Take, streams *wwise.StreamIndex) (int, error) {
	raw, ok := mediaBytes(bank, streams, s.MediaOnly)
	if !ok {
		return 0, nil
	}
	f, err := wwise.ParseMediaFormat(raw)
	if err != nil || f.Codec != wwise.CodecVorbis {
		return 0, nil
	}
	ogg, err := wwvorbis.Repack(raw)
	if err != nil {
		return 0, fmt.Errorf("media %d: %w", s.MediaOnly, err)
	}
	file := s.Stem + ".ogg"
	if err := os.WriteFile(filepath.Join(outDir, file), ogg.Ogg, 0o644); err != nil {
		return 0, err
	}
	sounds[s.Stem] = Take{File: file, Media: s.MediaOnly, DurationMs: ogg.DurationMs()}
	return 1, nil
}

// same reports whether every value of vs is the same (true for one value or none).
func same(vs []float64) bool {
	for _, v := range vs {
		if v != vs[0] {
			return false
		}
	}
	return true
}

// filterMedia returns only want among media, when present; otherwise the original list (the
// caller skips a media id the event does not actually play).
func filterMedia(media []uint32, want uint32) []uint32 {
	for _, m := range media {
		if m == want {
			return []uint32{m}
		}
	}
	return nil
}

// loadBanks returns every bank this package's sounds reach: by tag id (extracted directly) and
// by name (found by scanning), in one pass of the platform globals modules.
func loadBanks(gameRoot string) (byTag map[uint32]*wwise.Bank, byName map[uint32]*wwise.Bank, ix *himap.ModuleIndex, err error) {
	wantTags := map[uint32]bool{}
	wantNames := map[uint32]bool{}
	for _, s := range Sounds {
		if len(s.Layers) > 0 {
			for _, l := range s.Layers {
				if l.Tag != 0 {
					wantTags[l.Tag] = true
				} else {
					wantNames[wwise.ID(l.Name)] = true
				}
			}
			continue
		}
		if s.Tag != 0 {
			wantTags[s.Tag] = true
		} else {
			wantNames[wwise.ID(s.Name)] = true
		}
	}
	var paths []string
	for _, dir := range bankDirs(gameRoot) {
		p, err := filepath.Glob(filepath.Join(dir, "*.module"))
		if err != nil {
			return nil, nil, nil, err
		}
		paths = append(paths, p...)
	}
	ix, err = himap.NewModuleIndex(paths...)
	if err != nil {
		return nil, nil, nil, err
	}
	byTag = map[uint32]*wwise.Bank{}
	for tag := range wantTags {
		raw, err := ix.Extract(tag)
		if err != nil {
			continue // not in this install; the sound stays missing, never an error
		}
		at := wwise.IndexBKHD(raw)
		if at < 0 {
			continue
		}
		bk, err := wwise.ParseBank(raw[at:])
		if err != nil {
			continue
		}
		byTag[tag] = bk
	}
	byName, err = findBanksByName(bankDirs(gameRoot), wantNames)
	if err != nil {
		return nil, nil, nil, err
	}
	return byTag, byName, ix, nil
}

var errFound = errors.New("found")

// findBanksByName returns the banks of the wanted name hashes found among the `sbnk` tags of the
// given module folders, in one pass per folder that stops once every wanted bank is found: the
// same scan internal/uisounds.go runs for its own banks.
func findBanksByName(dirs []string, wanted map[uint32]bool) (map[uint32]*wwise.Bank, error) {
	found := map[uint32]*wwise.Bank{}
	if len(wanted) == 0 {
		return found, nil
	}
	for _, dir := range dirs {
		paths, err := filepath.Glob(filepath.Join(dir, "*.module"))
		if err != nil {
			return nil, err
		}
		for _, p := range paths {
			m, err := himodule.Open(p)
			if err != nil {
				return nil, fmt.Errorf("%s: %w", p, err)
			}
			ferr := func() error {
				for _, f := range m.Files(announcer.GroupBank) {
					data, err := m.Extract(f)
					if err != nil {
						return err
					}
					at := wwise.IndexBKHD(data)
					if at < 0 {
						continue
					}
					if len(data) < at+16 || !wanted[binary.LittleEndian.Uint32(data[at+12:])] {
						continue
					}
					bk, err := wwise.ParseBank(data[at:])
					if err != nil || !wanted[bk.ID] || found[bk.ID] != nil {
						continue
					}
					found[bk.ID] = bk
					if len(found) == len(wanted) {
						return errFound
					}
				}
				return nil
			}()
			cerr := m.Close()
			if errors.Is(ferr, errFound) {
				return found, nil
			}
			if ferr != nil {
				return nil, ferr
			}
			if cerr != nil {
				return nil, cerr
			}
		}
	}
	return found, nil
}

// ManifestStatus reads the manifest in dir: built when it is there and readable, stale when its
// version is not ManifestVersion, older or newer.
func ManifestStatus(dir string) (built, stale bool) {
	raw, err := os.ReadFile(filepath.Join(dir, ManifestName))
	if err != nil {
		return false, false
	}
	var m struct {
		Version int `json:"version"`
	}
	if err := json.Unmarshal(raw, &m); err != nil {
		return false, false
	}
	return true, m.Version != ManifestVersion
}

func writeManifest(dir string, m *Manifest) error {
	raw, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, ManifestName), raw, 0o644)
}
