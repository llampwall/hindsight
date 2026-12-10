// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE: added in infinite-theater-3d (not in infinite-library). The root flags (+0x24) of
// every effect a map's scenario places, next to its first event's duration: which placed effects
// loop (bit 6 "force looping") and which play once.

//go:build gamefiles

package library

import (
	"path/filepath"
	"sort"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

func TestScenarioEffectRootFlags(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	for _, m := range []string{"sgh_streets", "sgh_blueprint"} {
		module := filepath.Join(root, "pc", "levels", "multi", m, m+"-rtx-new.module")
		placements, err := himap.LitEffetsScenario(module)
		if err != nil {
			t.Fatal(err)
		}
		paths, err := himap.GeometrySearchPathMonde(root, module)
		if err != nil {
			t.Fatal(err)
		}
		gm, err := OpenModules(paths...)
		if err != nil {
			t.Fatal(err)
		}
		count := map[uint32]int{}
		flags := map[uint32]map[uint16]int{}
		for _, p := range placements {
			for _, id := range p.Effets {
				if id != 0 {
					count[id]++
					if flags[id] == nil {
						flags[id] = map[uint16]int{}
					}
					flags[id][p.Drapeaux]++
				}
			}
		}
		ids := make([]uint32, 0, len(count))
		for id := range count {
			ids = append(ids, id)
		}
		sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
		for _, id := range ids {
			tag, err := gm.Extract(id)
			if err != nil {
				continue
			}
			n, err := newTagNavigator(tag)
			if err != nil {
				continue
			}
			r, err := n.root()
			if err != nil {
				continue
			}
			rb := n.bytes(r)
			fx, _ := ReadParticleEffect(id, tag)
			var dur [2]float32
			var evFlags, systems int
			if fx != nil && len(fx.Systems) > 0 {
				dur, evFlags, systems = fx.Systems[0].EventDuration, fx.Systems[0].EventFlags, len(fx.Systems)
			}
			t.Logf("%s %08x x%d: placement flags %v, root flags %#x, first event flags %#x duration %v, %d systems", m, id, count[id], flags[id], u32(rb, 0x24), evFlags, dur, systems)
		}
		_ = gm.Close()
	}
}
