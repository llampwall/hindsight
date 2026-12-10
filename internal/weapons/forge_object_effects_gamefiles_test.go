// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"context"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// TestForgeObjectEffectsSolitude exports the effects Solitude's placed objects carry (the variant
// of IT3D_FORGE_MVAR, a match's map.mvar) and checks the gravity lift (bloc e15ba42b) is among
// them. It logs the census: objects carrying attachments, placements per effect, and each effect's
// systems with their emission rate and particle count properties, the cost the view will pay.
func TestForgeObjectEffectsSolitude(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	path := os.Getenv("IT3D_FORGE_MVAR")
	if path == "" {
		t.Skip("IT3D_FORGE_MVAR not set")
	}
	blob, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	v, err := mapvar.Parse(blob)
	if err != nil {
		t.Fatal(err)
	}
	canvas := filepath.Join(root, "pc", "levels", "multi", "fo11_blank", "fo11_blank-rtx-new.module")
	if p := os.Getenv("IT3D_FORGE_CANVAS"); p != "" {
		canvas = p
	}
	out, err := WriteForgeObjectEffects(context.Background(), root, canvas, t.TempDir(), v.Objects)
	if err != nil {
		t.Fatal(err)
	}
	objects := map[int]bool{}
	perEffect := map[string]int{}
	perTag := map[string]int{}
	for _, p := range out.Placements {
		objects[p.Object] = true
		perEffect[p.Effect]++
		perTag[p.Tag]++
	}
	t.Logf("objects %d, with attachments %d, placements %d, distinct effects %d", len(v.Objects), len(objects), len(out.Placements), len(out.Effects))
	tags := make([]string, 0, len(perTag))
	for k := range perTag {
		tags = append(tags, k)
	}
	sort.Strings(tags)
	for _, k := range tags {
		t.Logf("tag %s: %d placements", k, perTag[k])
	}
	// The live-particle bound: per drawn system, its emission rate's largest output times its (capped by its max count)
	// lifespan's largest, plus its starting count's largest (every system taken as looping); lights:
	// each placement's effect lights.
	peak := func(s IdleSystem, name string) float64 {
		f, ok := s.Emitter.Properties[name]
		if !ok {
			return 0
		}
		return math.Max(math.Abs(float64(f.Min)), math.Abs(float64(f.Max)))
	}
	perEffectLive := map[string]float64{}
	for k, e := range out.Effects {
		for _, s := range e.Systems {
			n := peak(s, "emissionRate")*peak(s, "lifespan") + peak(s, "startingCount")
			// A system's max count (when set) caps its live particles.
			if m := peak(s, "maxCount"); m > 0 && m < n {
				n = m
			}
			perEffectLive[k] += n
		}
	}
	live, lights, markers := 0.0, 0, 0
	for _, p := range out.Placements {
		live += perEffectLive[p.Effect]
		lights += len(out.Effects[p.Effect].Lights)
		if p.MarkerFound {
			markers++
		}
	}
	t.Logf("Solitude totals: about %.0f live particles at most (all systems looping), %d effect lights, %d of %d placements at a read marker", live, lights, markers, len(out.Placements))
	for _, p := range out.Placements {
		if perEffectLive[p.Effect] > 200 {
			t.Logf("heavy: effect %s bound %.0f on object %d tag %s", p.Effect, perEffectLive[p.Effect], p.Object, p.Tag)
		}
	}
	keys := make([]string, 0, len(out.Effects))
	for k := range out.Effects {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		e := out.Effects[k]
		t.Logf("effect %s x%d: %d systems, %d generators, %d lights, live bound %.0f each", k, perEffect[k], len(e.Systems), len(e.Generators), len(e.Lights), perEffectLive[k])
		for i, s := range e.Systems {
			t.Logf("  system %d event %d duration %v particle %s", i, s.Event, s.EventDuration, s.Particle)
			for name, f := range s.Emitter.Properties {
				if l := strings.ToLower(name); strings.Contains(l, "emission") || strings.Contains(l, "count") || strings.Contains(l, "lifespan") || strings.Contains(l, "max") {
					t.Logf("    %s %+v", name, f)
				}
			}
		}
		for i, g := range e.Generators {
			t.Logf("  generator %d kind %s duration %v maxLifetime %v", i, g.Kind, g.Duration, g.MaxLifetime)
		}
	}
	// The lifts (Library forge-objects.md, dig M-variant, CONFIRMED there): each RepresentationID
	// picks its own food record, so its own bloc and size variant, and the size variants are in none
	// of the lift's attachment lists: the game creates none of them, and neither does the export.
	paths, err := himap.GeometrySearchPathMonde(root, canvas)
	if err != nil {
		t.Fatal(err)
	}
	gm, err := library.OpenModules(append([]string{ForgeDefinitionsModule(root)}, paths...)...)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gm.Close() }()
	want := map[uint32]struct {
		tag   uint32
		index int
	}{0xac734dc8: {0xe15ba42b, 39}, 0x32e480f0: {0x9c1b4bf4, 40}}
	seen := map[uint32]bool{}
	for i, o := range v.Objects {
		if o.TypeID != 352792487 || o.RepresentationID == nil {
			continue
		}
		rep := uint32(*o.RepresentationID)
		tag, variant, ok := forgeRepresentation(gm, o.TypeID, o.RepresentationID)
		t.Logf("lift object %d representation %08x -> tag %08x variant %08x index %d valid %v", i, rep, tag, variant.Name, variant.Index, variant.Valid)
		if w, listed := want[rep]; listed {
			seen[rep] = true
			if !ok || tag != w.tag || !variant.Valid || variant.Index != w.index {
				t.Errorf("lift representation %08x: tag %08x index %d, want %08x index %d", rep, tag, variant.Index, w.tag, w.index)
			}
		}
		if objects[i] {
			t.Errorf("lift object %d (representation %08x) exports an attachment; the game creates none", i, rep)
		}
	}
	if len(seen) != len(want) {
		t.Errorf("lift representations found %v, want both of ac734dc8 and 32e480f0", seen)
	}
}
