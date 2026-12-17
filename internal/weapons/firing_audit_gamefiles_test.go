// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

// firing_audit_gamefiles_test.go — one weapon's firing effect, every part and particle system the
// game data has (the Library's reader, the one the export falls back on), against what the export
// keeps for it. Run one weapon per process inside a gamefiles slot:
//
//	$env:IT3D_AUDIT_WEAPON='2b1824d5'; go test -tags gamefiles ./internal/weapons -run TestFiringEffectAudit -count=1 -v
//
// The weapon defaults to the BR75 (2b1824d5, firing effect 54e44bf4).

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"
)

func TestFiringEffectAudit(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	module := filepath.Join(root, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	if _, err := os.Stat(module); err != nil {
		t.Skip(err)
	}
	key := os.Getenv("IT3D_AUDIT_WEAPON")
	if key == "" {
		key = "2b1824d5"
	}
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	ctx := context.Background()
	got, err := readShotEffects(ctx, a, root, module, t.TempDir(), []string{key})
	if err != nil {
		t.Fatal(err)
	}
	w, ok := got.Weapons[key]
	if !ok || w.Firing == "" {
		t.Fatalf("%s: no firing effect", key)
	}
	out := got.Effects[w.Firing]
	id, err := parseKey(w.Firing)
	if err != nil {
		t.Fatal(err)
	}
	r, done, err := openShotReader(ctx, a, root, module, t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer done()
	if r.gm == nil {
		t.Skip("no Library readers")
	}
	pe, err := r.gm.ParticleEffect(id)
	if pe == nil {
		t.Fatalf("effect %s: %v", w.Firing, err)
	}
	t.Logf("weapon %s firing %s: deathDelay %.3f cameraRange %v cameraCurve %s globalSizeScale %.3f lodFlags %#x",
		key, w.Firing, pe.DeathDelay, pe.CameraRange, curveText(out.CameraCurve), pe.GlobalSizeScale, pe.LodFlags)
	t.Logf("export: %d systems, %d generators, %d lights, %d flares; weapon markers %v", len(out.Systems), len(out.Generators), len(out.Lights), len(out.Flares), markerCounts(w.Markers))
	for _, s := range pe.Skipped {
		t.Logf("GAME system left out by the reader: %s", s)
	}
	for _, p := range pe.Parts {
		t.Logf("GAME part event %d %s %08x at %08x camera %d delay %v duration %v", p.Event, p.Group, p.ID, p.Location, p.CameraMode, p.Delay, p.Duration)
	}
	used := make([]bool, len(out.Systems))
	for _, s := range pe.Systems {
		loc := fmt.Sprintf("%08x", s.Location)
		look, lerr := r.gm.ParticleLook(s.Particle)
		lookText := "look: " + fmt.Sprint(lerr)
		if look != nil {
			var tex []string
			for _, tx := range look.Textures {
				tex = append(tex, fmt.Sprintf("%s=%08x", tx.Name, tx.Bitmap))
			}
			lookText = fmt.Sprintf("blend %d program %s shader %08x model %08x textures [%s]", look.Blend, look.Program, look.Shader, look.Model, strings.Join(tex, " "))
		}
		t.Logf("GAME event %d system %d camera %d coord %d flags %#x sizeScale %.3f eventDuration %v at %s (weapon markers %d) particle %08x emitters %d; %s",
			s.Event, s.Index, s.CameraMode, s.Coordinate, s.Flags, s.SizeScale, s.EventDuration, loc, len(w.Markers[loc]), s.Particle, len(s.Emitters), lookText)
		for k, em := range s.Emitters {
			t.Logf("  emitter %d billboard %d shape %d appearance %#x direction %v: %s", k, em.Billboard, em.Shape, em.Appearance, em.Direction, libProps(em.Properties))
		}
		// The export's entries for it: same event, location and particle, in order.
		n := 0
		for i, x := range out.Systems {
			if used[i] || x.Event != s.Event || x.Location != loc || x.Particle != fmt.Sprintf("%08x", s.Particle) {
				continue
			}
			used[i] = true
			n++
			var tex []string
			for _, tx := range x.Render.Textures {
				tex = append(tex, fmt.Sprintf("%s=%s(layers %d)", tx.Name, tx.File, tx.Layers))
			}
			t.Logf("  EXPORT #%d camera %d sizeScale %.3f billboard %d blend %d program %s textures [%s]: %s",
				i, x.CameraMode, x.SizeScale, x.Emitter.Billboard, x.Render.BlendMode, x.Render.Program, strings.Join(tex, " "), himapProps(x.Emitter.Properties))
			if n == len(s.Emitters) {
				break
			}
		}
		if n == 0 {
			t.Logf("  EXPORT: dropped")
		} else if n != len(s.Emitters) {
			t.Logf("  EXPORT: %d entries for %d emitters", n, len(s.Emitters))
		}
	}
	for i, x := range out.Systems {
		if !used[i] {
			t.Logf("EXPORT #%d not in the game read: event %d at %s particle %s", i, x.Event, x.Location, x.Particle)
		}
	}
}

// auditProps are the emitter properties the audit prints, in order.
var auditProps = []string{"startingCount", "emissionRate", "maxCount", "lifespan", "size", "scale", "scaleX", "scaleY", "aspectRatio", "alpha", "intensity", "velocity", "frameIndex", "animationRate"}

func libProps(m map[string]library.MappingFunction) string {
	var b strings.Builder
	for _, n := range auditProps {
		f := m[n]
		fmt.Fprintf(&b, "%s{t%d in%d %.3g..%.3g} ", n, f.Type, f.Input, f.Min, f.Max)
	}
	return b.String()
}

func himapProps(m map[string]himap.FonctionParticule) string {
	var b strings.Builder
	for _, n := range auditProps {
		f := m[n]
		fmt.Fprintf(&b, "%s{t%d in%d %.3g..%.3g} ", n, f.Type, f.Input, f.Min, f.Max)
	}
	return b.String()
}

func curveText(f *himap.FonctionParticule) string {
	if f == nil {
		return "none"
	}
	return fmt.Sprintf("{t%d in%d %.3g..%.3g curves %v}", f.Type, f.Input, f.Min, f.Max, f.Curves)
}

func markerCounts(m map[string][][3]float64) map[string]int {
	out := map[string]int{}
	for k, v := range m {
		out[k] = len(v)
	}
	return out
}
