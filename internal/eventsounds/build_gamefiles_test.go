// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package eventsounds

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestBuildFromTheInstalledGame extracts every event sound of the installed game: nothing is
// missing, every take is a real Ogg file, and each has the measured duration this package's
// table was confirmed against (within the repack's own rounding).
func TestBuildFromTheInstalledGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skipf("no installed game: %v", err)
	}
	dir := t.TempDir()
	if d := os.Getenv("EVENTSOUNDS_BUILD_DIR"); d != "" {
		dir = d // keep the manifest for a level census
	}
	res, err := Build(context.Background(), Options{GameRoot: root, OutDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Missing) != 0 {
		t.Fatalf("missing %v", res.Missing)
	}
	for stem, take := range res.Manifest.Sounds {
		if len(take.Layers) > 0 {
			for i, l := range take.Layers {
				files := l.Files
				if l.File != "" {
					files = []string{l.File}
				}
				if len(files) == 0 {
					t.Errorf("%s: layer %d has neither File nor Files", stem, i)
					continue
				}
				for j, f := range files {
					raw, err := os.ReadFile(filepath.Join(dir, f))
					if err != nil || !bytes.HasPrefix(raw, []byte("OggS")) || l.DurationMs <= 0 {
						t.Errorf("%s: layer %d take %d %+v is not an Ogg file (%v)", stem, i, j, l, err)
					}
				}
			}
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, take.File))
		if err != nil || !bytes.HasPrefix(raw, []byte("OggS")) || take.DurationMs <= 0 {
			t.Errorf("%s: %+v is not an Ogg file (%v)", stem, take, err)
		}
	}
	within := func(stem string, lo, hi int) {
		take, ok := res.Manifest.Sounds[stem]
		if !ok {
			t.Errorf("%s: not extracted", stem)
			return
		}
		if take.DurationMs < lo || take.DurationMs > hi {
			t.Errorf("%s: %d ms, want %d..%d", stem, take.DurationMs, lo, hi)
		}
	}
	// Measured against the installed game (see build.go's table comments) and, for every stem
	// below, within a few ms of the embedded file it replaces.
	within("repair_field_activate", 3750, 4050)
	within("repair_field_activate_v2", 3100, 3450)
	within("repair_field_activate_v3", 2650, 2950)
	within("repair_field_end", 1700, 1950)
	within("repair_field_end_v2", 1700, 1950)
	within("repair_field_end_v3", 1700, 1950)
	within("weapon_drop", 250, 450)
	within("weapon_pickup", 250, 450)
	within("objective_pad_spawn", 1300, 1500)
	within("equipment_pad_spawn", 450, 650)
	within("objective_bomb_detonated", 4300, 4500)
	within("objective_skull_spawn", 5350, 5600)
	within("objective_skull_despawn", 1650, 1900)
	within("objective_skull_taken", 2600, 2950)
	within("objective_skull_pickup", 2150, 2400)
	within("objective_skull_dropped", 2800, 3100)
	// FIXED 2026-12-07: both now the real captured event (226ee45c, 2.304s), not the capturing
	// event's 2.886s layer (see build.go's comment on these two entries).
	within("objective_zone_captured_team", 2200, 2450)
	within("objective_zone_captured_enemy", 2200, 2450)
	within("objective_zone_contested", 1050, 1300)
	// The equipment family: each shipped file's own length, within a few ms.
	within("camo_deactivate", 1880, 1930)
	within("shroud_deploy", 1810, 1860)
	within("grapple_fire", 730, 760)
	within("grapple_fire_v2", 750, 780)
	within("grapple_fire_v3", 740, 770)
	within("repulsor_kill", 1520, 1550)
	within("repulsor_kill_v2", 1430, 1460)
	within("repulsor_kill_v3", 1580, 1610)
	within("objective_pad_pickup", 790, 820)
	// The Threat Sensor's activation (also used for the Threat Seeker) and the Drop Wall's deploy
	// (ManifestVersion 14), measured against the installed game within build.go's documented takes.
	within("sensor_activate", 880, 970)
	within("sensor_activate_v2", 1010, 1080)
	within("sensor_activate_v3", 900, 1000)
	within("wall_activate", 1240, 1310)
	within("wall_activate_v2", 870, 950)
	within("wall_activate_v3", 1140, 1210)
	// The thruster's impulse blast (measured against the installed game: 830/996/895 ms across its
	// three takes). Its duration does not match the old pack file (1.44 s): the pack's own takes
	// were cut to the impulse category's fixed length (replaySound.ts's "duration is a property of
	// the category"), not a 1:1 copy of the event's raw media, same as every other ported stem's
	// duration need not match a hand-produced file that was deliberately re-cut.
	within("thruster_activate", 750, 900)
	within("thruster_activate_v2", 920, 1060)
	within("thruster_activate_v3", 820, 960)

	// LAYERED GESTURES: each layer's own duration and bank-authored gain (measured against the
	// installed game). camo_activate, overshield_activate and overshield_deactivate resolve to a
	// single layer each (their event plays one media in this bank): the durations match the ones
	// already documented in build.go's table exactly (1924/1867/1700 ms), confirming the event
	// ids; the old pack files they replace were a different, longer mix (not reproduced here).
	withinLayer := func(stem string, layer int, loMs, hiMs int, offsetMs int) {
		take, ok := res.Manifest.Sounds[stem]
		if !ok || layer >= len(take.Layers) {
			t.Errorf("%s: layer %d not extracted", stem, layer)
			return
		}
		l := take.Layers[layer]
		if l.DurationMs < loMs || l.DurationMs > hiMs {
			t.Errorf("%s: layer %d %d ms, want %d..%d", stem, layer, l.DurationMs, loMs, hiMs)
		}
		if l.OffsetMs != offsetMs {
			t.Errorf("%s: layer %d offset %d ms, want %d", stem, layer, l.OffsetMs, offsetMs)
		}
	}
	withinLayer("camo_activate", 0, 1900, 1950, 0)
	withinLayer("overshield_activate", 0, 1840, 1890, 0)
	withinLayer("overshield_deactivate", 0, 1680, 1720, 0)
	// objective_zone_capturing_team: event d8a2fcb8's two simultaneous Play actions, each its own
	// one-media layer (measured against the installed game, build.go's table).
	withinLayer("objective_zone_capturing_team", 0, 1930, 1970, 0)
	withinLayer("objective_zone_capturing_team", 1, 2860, 2910, 0)
	// objective_zone_securing_team/_enemy and objective_zone_tick_team/_enemy: one layer each, its
	// media taken as random alternatives (Layer.Takes) -- the game's own loop-forever-continuous
	// container, extracted as takes since this package has no held-loop playback path yet.
	withinLayer("objective_zone_securing_team", 0, 1440, 1490, 0)
	withinLayer("objective_zone_securing_enemy", 0, 1280, 1330, 0)
	withinLayer("objective_zone_tick_team", 0, 1080, 1140, 0)
	withinLayer("objective_zone_tick_enemy", 0, 1050, 1100, 0)
	// translocator_teleport: the carrier's own start (layer 0, offset 0) then the teleport effect
	// (layer 1, offset 200 ms — the translocator's own warmup field, not an ear measurement).
	withinLayer("translocator_teleport", 0, 1900, 1980, 0)
	withinLayer("translocator_teleport", 1, 4500, 4600, 200)
	// melee_kill: the sandbox's global kill-confirm media (3a70f021, 2.192 s, Library
	// hud-reticle.md), reached through the BR75's own kill event.
	within("melee_kill", 2150, 2250)
	// Four announcer lines by direct id (Library's announcer-objective-lines.md), each within a
	// few ms of the shipped stem it replaces (build.go's table).
	within("round_over_en", 1680, 1740)
	within("end_defeat_voice_en_01", 1060, 1120)
	within("end_defeat_voice_en_02", 1530, 1590)
	within("end_victory_voice_en_01", 1210, 1270)
	// The CTF flag family's own mode SFX (no voice: see build.go's comment).
	within("objective_flag_returned", 1, 10000)
	within("objective_flag_grabbed_team", 1, 10000)
	within("objective_flag_grabbed_enemy", 1, 10000)
	// Oddball's own scoring ticks, pinned by media (unchanged event/media, renamed stem since the
	// zone bank's own ticks below took back objective_zone_tick_team/_enemy).
	within("objective_oddball_tick_team", 1750, 1870)
	within("objective_oddball_tick_enemy", 2120, 2240)
	// The end-of-match music, pinned by media id on the music bank (sbnk 0001ecb6), each within a
	// few ms of the shipped file it replaces (build.go's table).
	within("end_victory_music_01", 10540, 10640)
	within("end_defeat_music_01", 9880, 9980)
	within("end_tie_music_01", 11620, 11720)
	withinLayer2 := func(stem string, layer int, loMs, hiMs int) {
		take, ok := res.Manifest.Sounds[stem]
		if !ok || layer >= len(take.Layers) {
			t.Errorf("%s: layer %d not extracted", stem, layer)
			return
		}
		l := take.Layers[layer]
		if l.DurationMs < loMs || l.DurationMs > hiMs {
			t.Errorf("%s: layer %d %dms, want %d..%d", stem, layer, l.DurationMs, loMs, hiMs)
		}
	}
	for _, stem := range []string{"objective_flag_scored_team", "objective_flag_scored_enemy", "objective_flag_stolen_team", "objective_flag_stolen_enemy"} {
		take, ok := res.Manifest.Sounds[stem]
		if !ok {
			t.Errorf("%s: not extracted", stem)
			continue
		}
		if len(take.Layers) != 2 {
			t.Errorf("%s: %d layers, want 2 (base + alert, from the event's own two media)", stem, len(take.Layers))
		}
		withinLayer2(stem, 0, 1, 10000)
	}
}

// TestDynamoExplosionLayersFromTheInstalledGame — explosion_dynamo resolves to four Node-based
// layers (build.go's comment): the switch container's default branch (16 alternative takes), the
// two sibling random containers (7 and 8 takes), and the second Play action's single-take layer.
func TestDynamoExplosionLayersFromTheInstalledGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skipf("no installed game: %v", err)
	}
	dir := t.TempDir()
	res, err := Build(context.Background(), Options{GameRoot: root, OutDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	take, ok := res.Manifest.Sounds["explosion_dynamo"]
	if !ok {
		t.Fatalf("explosion_dynamo: not extracted (missing %v)", res.Missing)
	}
	if len(take.Layers) != 4 {
		t.Fatalf("explosion_dynamo: %d layers, want 4", len(take.Layers))
	}
	wantTakes := []int{16, 7, 8, 1}
	for i, l := range take.Layers {
		files := l.Files
		if l.File != "" {
			files = []string{l.File}
		}
		if len(files) != wantTakes[i] {
			t.Errorf("explosion_dynamo: layer %d has %d takes, want %d", i, len(files), wantTakes[i])
		}
		for j, f := range files {
			raw, err := os.ReadFile(filepath.Join(dir, f))
			if err != nil || !bytes.HasPrefix(raw, []byte("OggS")) {
				t.Errorf("explosion_dynamo: layer %d take %d (%s) is not an Ogg file (%v)", i, j, f, err)
			}
		}
	}
}

// TestGrenadeExplosionsStreamFromTheInstalledGame — each of explosion_frag/_plasma/_spike is the
// grenade's own detonation event read node by node (ManifestVersion 19): seven layers, both of
// the acoustic_space_type switch's branches split into their two pools each (tagged with the
// values that select them), two more pools, and the shared tail 2ba1ad80
// (streamed: Frag's snd! 22480118, Plasma's snd! 79688a34, Spike's snd! 2edf2404 -- this also
// checks that mediaBytes does not mistake a bank's own short prefetch stub of the same id for the
// whole file). The charged detonation effect's snd! bb28f615 is not layered in (ManifestVersion 17).
func TestGrenadeExplosionsStreamFromTheInstalledGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skipf("no installed game: %v", err)
	}
	dir := t.TempDir()
	res, err := Build(context.Background(), Options{GameRoot: root, OutDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	// Version 22: the shot projectiles' blasts share the grenades' shape (the Hydra's one-take node
	// is its own 1.403 s media 09dc50e5, the others the shared 0.920 s 28f100ac).
	tailMs := map[string][2]int{"explosion_hydra": {1380, 1430}}
	for _, stem := range []string{"explosion_frag", "explosion_plasma", "explosion_spike", "explosion_rocket", "explosion_fuel_rod", "explosion_hydra"} {
		tail, ok := tailMs[stem]
		if !ok {
			tail = [2]int{900, 940}
		}
		take, ok := res.Manifest.Sounds[stem]
		if !ok {
			t.Errorf("%s: not extracted (missing %v)", stem, res.Missing)
			continue
		}
		// Version 19: both acoustic_space_type branches are kept, each split into its two pools
		// and tagged with its values (the Library's lists, 2026-12-07): seven layers, four spaced.
		if len(take.Layers) != 7 {
			t.Errorf("%s: %d layers, want 7", stem, len(take.Layers))
			continue
		}
		// Version 20: every layer names its output bus (the Audio settings' walk starts there).
		for i, l := range take.Layers {
			if len(l.Bus) != 8 {
				t.Errorf("%s layer %d: bus %q", stem, i, l.Bus)
			}
		}
		t.Logf("%s layer 0 bus %s", stem, take.Layers[0].Bus)
		spaced := map[string]int{}
		for _, l := range take.Layers {
			if l.Space != nil {
				spaced[fmt.Sprint(l.Space.Values)]++
				if l.Space.Default == "" {
					t.Errorf("%s: spaced layer without the switch default", stem)
				}
			}
		}
		wantSpaced := map[string]int{
			fmt.Sprint([]string{"09c1d050", "43c34786", "4a695f35", "dcfff122"}):             2,
			fmt.Sprint([]string{"1542dac0", "41340480", "75c5a7a8", "89c28a2f", "d44dad57"}): 2,
		}
		if fmt.Sprint(spaced) != fmt.Sprint(wantSpaced) {
			t.Errorf("%s: spaced layers %v, want %v", stem, spaced, wantSpaced)
		}
		for i, l := range take.Layers {
			// Every part is a whole random pool (several takes), except the shared tail 2ba1ad80
			// (one take, media 28f100ac, 0.920 s), the last layer.
			if i == len(take.Layers)-1 {
				if l.File == "" || l.DurationMs < tail[0] || l.DurationMs > tail[1] {
					t.Errorf("%s: tail layer %+v, want one file of %d-%d ms", stem, l, tail[0], tail[1])
				}
			} else if len(l.Files) < 2 {
				t.Errorf("%s: layer %d has %d takes, want a random pool", stem, i, len(l.Files))
			}
			for _, f := range append(append([]string{}, l.Files...), l.File) {
				if f == "" {
					continue
				}
				raw, err := os.ReadFile(filepath.Join(dir, f))
				if err != nil || !bytes.HasPrefix(raw, []byte("OggS")) {
					t.Errorf("%s: layer %d file %s is not an Ogg file (%v)", stem, i, f, err)
				}
			}
			t.Logf("%s: layer %d: %d takes, %dms, %.1fdB, offset %dms, falloff %q", stem, i, len(l.Files), l.DurationMs, l.GainDb, l.OffsetMs, l.Falloff)
			// Version 23: a blast is built from distance bands, so every layer names its own
			// attenuation and the manifest carries its curves. A layer without one plays at every
			// distance; FalloffMisses says whether that is a lookup miss or the chain naming none.
			if l.Falloff == "" {
				t.Errorf("%s layer %d: no attenuation (lookup misses %v)", stem, i, res.FalloffMisses)
			} else if _, ok := res.Manifest.Falloffs[l.Falloff]; !ok {
				t.Errorf("%s layer %d: falloff %s not in Manifest.Falloffs", stem, i, l.Falloff)
			}
		}
	}
	// Versions 24 to 26: the four bounces and the Plasma's fuse whine (world and player events), one
	// layer each, whose pool lists at least one Ogg take.
	for _, stem := range []string{"bounce_frag", "bounce_plasma", "bounce_dynamo", "bounce_spike", "fuse_plasma", "fuse_plasma_player"} {
		take, ok := res.Manifest.Sounds[stem]
		if !ok || len(take.Layers) != 1 {
			t.Errorf("%s: not extracted as one layer (%+v, missing %v)", stem, take, res.Missing)
			continue
		}
		l := take.Layers[0]
		files := append(append([]string{}, l.Files...), l.File)
		n := 0
		for _, f := range files {
			if f == "" {
				continue
			}
			raw, err := os.ReadFile(filepath.Join(dir, f))
			if err != nil || !bytes.HasPrefix(raw, []byte("OggS")) {
				t.Errorf("%s: file %s is not an Ogg file (%v)", stem, f, err)
			}
			n++
		}
		if n == 0 {
			t.Errorf("%s: no take file", stem)
		}
		t.Logf("%s: %d take files, %dms, %.1fdB, falloff %q", stem, n, l.DurationMs, l.GainDb, l.Falloff)
	}
	// Version 27: each blast lists its Sound Tails by stai index; index 9 (exterior open) of the Frag
	// is snd! 6b30b78c (6 takes, node chain -4 dB before its -5 dB bus path, attenuation 3002c5f9),
	// of the Plasma 0b2fc44e, of the M41 SPNKr dbffaacf (the Library's stai decode).
	for stem, want := range map[string]string{"explosion_frag": "6b30b78c", "explosion_plasma": "0b2fc44e", "explosion_rocket": "dbffaacf"} {
		take := res.Manifest.Sounds[stem]
		tail := take.Tails["9"]
		if tail != tailStem(mustHex(t, want)) {
			t.Errorf("%s: tails %v, want index 9 = tail_%s", stem, take.Tails, want)
			continue
		}
		tt, ok := res.Manifest.Sounds[tail]
		if !ok || len(tt.Layers) != 1 || len(tt.Layers[0].Files) < 2 || tt.Layers[0].Falloff == "" {
			t.Errorf("%s: tail %s not extracted as one layer of takes with a falloff: %+v", stem, tail, tt)
			continue
		}
		t.Logf("%s: tails %v; %s %d takes %.1f dB bus %s falloff %s reverb %v", stem, take.Tails, tail, len(tt.Layers[0].Files), tt.Layers[0].GainDb, tt.Layers[0].Bus, tt.Layers[0].Falloff, tt.Layers[0].ReverbDB)
	}
	t.Logf("attenuation lookup misses: %v", res.FalloffMisses)
	t.Logf("tail misses: %v", res.TailMisses)
}

func mustHex(t *testing.T, s string) uint32 {
	t.Helper()
	v, err := strconv.ParseUint(s, 16, 32)
	if err != nil {
		t.Fatal(err)
	}
	return uint32(v)
}

// TestFusionCoilStemsStreamFromTheInstalledGame — all four kill-sprite stems (coil_blast/_fusion/
// _plasma/_shock) resolve to the SAME one-layer detonation blast (snd! ff976eae, bank bb3c420a,
// event b3aade5b, a 4-take random container), since the game's own data gives no kind-specific
// detonation sound (build.go's Sounds comment).
func TestFusionCoilStemsStreamFromTheInstalledGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skipf("no installed game: %v", err)
	}
	dir := t.TempDir()
	res, err := Build(context.Background(), Options{GameRoot: root, OutDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	for _, stem := range []string{"coil_blast", "coil_fusion", "coil_plasma", "coil_shock"} {
		take, ok := res.Manifest.Sounds[stem]
		if !ok {
			t.Errorf("%s: not extracted (missing %v)", stem, res.Missing)
			continue
		}
		if len(take.Layers) != 1 {
			t.Errorf("%s: %d layers, want 1", stem, len(take.Layers))
			continue
		}
		l := take.Layers[0]
		if len(l.Files) != 4 {
			t.Errorf("%s: layer 0 has %d takes, want 4", stem, len(l.Files))
		}
		for j, f := range l.Files {
			raw, err := os.ReadFile(filepath.Join(dir, f))
			if err != nil || !bytes.HasPrefix(raw, []byte("OggS")) {
				t.Errorf("%s: layer 0 take %d (%s) is not an Ogg file (%v)", stem, j, f, err)
			}
		}
		if l.DurationMs < 1300 || l.DurationMs > 1800 {
			t.Errorf("%s: layer 0 first take %d ms, want 1300..1800 (the blast's own 1.33-1.73 s takes)", stem, l.DurationMs)
		}
		t.Logf("%s: %d takes, %dms, %.1fdB", stem, len(l.Files), l.DurationMs, l.GainDb)
	}
}
