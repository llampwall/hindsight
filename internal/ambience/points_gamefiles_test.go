// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package ambience

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"sort"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
)

// TestScenarioPointEmitters reads Live Fire's (sgh_interlock) and Origin's canvas (fo08_wetland)
// scenario point emitters and checks them against the Library's `libtool soundemitters` rows
// (448 point emitters naming 79 distinct loops on Live Fire; one, lsnd dde8243b, on Origin's
// canvas). It prints Live Fire's distinct loops, their decoded length and the ten loudest with the
// distance at which their falloff goes silent. IT3D_EMITTERS_OUT, when set, receives the emitters.
func TestScenarioPointEmitters(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skipf("no installed game: %v", err)
	}
	dir := t.TempDir()
	res := &Result{Manifest: &Manifest{Version: ManifestVersion, Maps: map[string]Bed{}}, Skipped: map[string][]string{}}
	b := &builder{root: root, out: dir, res: res,
		streams: &streams{dir: filepath.Join(announcer.SoundRoot(root), "SFX")}, written: map[uint32]Take{}, reverbs: map[uint32]Reverb{}}
	beds := map[string]Bed{}
	for _, key := range []string{"sgh_interlock", "fo08_wetland"} {
		bed, reason, err := b.mapBed(key)
		if err != nil || reason != "" {
			t.Fatalf("%s: %q %v", key, reason, err)
		}
		beds[key] = bed
	}
	if out := os.Getenv("IT3D_EMITTERS_OUT"); out != "" {
		raw, _ := json.MarshalIndent(map[string][]Emitter{"sgh_interlock": beds["sgh_interlock"].Emitters, "fo08_wetland": beds["fo08_wetland"].Emitters}, "", " ")
		_ = os.WriteFile(out, raw, 0o644)
	}
	if es := beds["fo08_wetland"].Emitters; len(es) != 1 || es[0].Loop != "dde8243b" {
		t.Errorf("fo08_wetland: %d point emitters %+v, want one on dde8243b", len(es), es)
	}
	lf := beds["sgh_interlock"]
	distinct := map[string]int{}
	for _, e := range lf.Emitters {
		distinct[e.Loop]++
	}
	if len(lf.Emitters) != 448 || len(distinct) != 79 {
		t.Errorf("sgh_interlock: %d point emitters on %d loops, want 448 on 79", len(lf.Emitters), len(distinct))
	}
	var seconds, sampleBytes float64
	type loud struct {
		loop          string
		db, silentAtM float64
		n             int
	}
	var rows []loud
	for loop, n := range distinct {
		takes := lf.Loops[loop]
		if len(takes) == 0 {
			t.Errorf("loop %s: no take", loop)
			continue
		}
		tk := takes[0]
		seconds += float64(tk.DurationMs) / 1000
		// Decoded in the viewer as float32 PCM; 48 kHz assumed (INFERRED, the take does not carry it).
		sampleBytes += float64(tk.DurationMs) / 1000 * 48000 * 4 * float64(tk.Channels)
		db := tk.GainDB
		if tk.BusDB != nil {
			db += *tk.BusDB
		}
		f, ok := lf.Falloffs[loop]
		silent := math.Inf(1)
		if ok {
			silent = silentDistance(f)
		}
		rows = append(rows, loud{loop, db, silent, n})
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].db > rows[j].db })
	// The voice budget: standing at each emitter, how many emitters are inside their own falloff's
	// reach (the viewer's audible set before AMBIENCE_EMITTER_CAP, 32).
	reach := map[string]float64{}
	for _, r := range rows {
		reach[r.loop] = r.silentAtM
	}
	maxN, over := 0, 0
	for _, at := range lf.Emitters {
		n := 0
		for _, e := range lf.Emitters {
			dx, dy, dz := e.Position[0]-at.Position[0], e.Position[1]-at.Position[1], e.Position[2]-at.Position[2]
			if math.Sqrt(dx*dx+dy*dy+dz*dz) < reach[e.Loop] {
				n++
			}
		}
		if n > maxN {
			maxN = n
		}
		if n > 32 {
			over++
		}
	}
	t.Logf("sgh_interlock: standing at each of the %d emitters, at most %d audible at once; %d spots over 32", len(lf.Emitters), maxN, over)
	t.Logf("sgh_interlock: %d point emitters, %d distinct loops, %d with a falloff, %.0f s of loops, ~%.0f MB decoded (48 kHz float32)",
		len(lf.Emitters), len(distinct), len(lf.Falloffs), seconds, sampleBytes/1e6)
	for i, r := range rows {
		if i == 10 {
			break
		}
		t.Logf("  %s  x%-3d  %6.1f dB  silent at %.1f", r.loop, r.n, r.db, r.silentAtM)
	}
}

// silentDistance is the first falloff point at which the dry volume is under -80 dB (the viewer's
// INAUDIBLE_LEVEL, soundSpatial.falloffReach); +Inf when it never is.
func silentDistance(f soundtags.Falloff) float64 {
	for _, p := range f.Volume {
		var g float64
		if f.VolumeScaling != nil && *f.VolumeScaling == 0 {
			g = math.Pow(10, p[1]/20)
		} else {
			g = 1 + p[1]
		}
		if g < 1e-4 {
			return p[0]
		}
	}
	return math.Inf(1)
}
