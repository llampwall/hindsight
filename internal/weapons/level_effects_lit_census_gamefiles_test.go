// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"os"
	"path/filepath"
	"sort"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// recentLitShaders are the six lit layouts ported from infinite-library particle_look.go:732-997
// (third_party/README.md): before the port a level effect system on one of them was skipped.
var recentLitShaders = map[uint32]bool{0x552a3653: true, 0x32b3bcfd: true, 0x1d7dea76: true, 0x9d637765: true, 0x473c296e: true, 0x2e926792: true}

// TestLevelEffectsRecentLitCensus lists, map by map, the placed level effect systems drawn on the
// six ported lit layouts: the systems that export now and were skipped before. It reads the tags
// only (no textures written). Recharge must carry 41fb083d's rain system 6a89ea98.
func TestLevelEffectsRecentLitCensus(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	maps, err := os.ReadDir(filepath.Join(root, "pc", "levels", "multi"))
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]bool{}
	for _, m := range maps {
		module := filepath.Join(root, "pc", "levels", "multi", m.Name(), m.Name()+"-rtx-new.module")
		if _, err := os.Stat(module); err != nil {
			continue
		}
		placements, err := himap.LitEffetsScenario(module)
		if err != nil {
			t.Logf("%s: placements: %v", m.Name(), err)
			continue
		}
		paths, err := himap.GeometrySearchPathMonde(root, module)
		if err != nil {
			t.Logf("%s: modules: %v", m.Name(), err)
			continue
		}
		gm, err := library.OpenModules(paths...)
		if err != nil {
			t.Logf("%s: open: %v", m.Name(), err)
			continue
		}
		count := map[uint32]int{}
		for _, p := range placements {
			for _, id := range p.Effets {
				if id != 0 {
					count[id]++
				}
			}
		}
		ids := make([]uint32, 0, len(count))
		for id := range count {
			ids = append(ids, id)
		}
		sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
		for _, id := range ids {
			fx, _ := gm.ParticleEffect(id)
			if fx == nil {
				continue
			}
			for _, s := range fx.Systems {
				l, err := gm.ParticleLook(s.Particle)
				if l == nil || !recentLitShaders[l.Shader] {
					continue
				}
				t.Logf("%s: effect %08x (%d placements) system %d particle %08x shader %08x err %v", m.Name(), id, count[id], s.Index, s.Particle, l.Shader, err)
				if err == nil {
					found[m.Name()+":"+hex8(s.Particle)] = true
				}
			}
		}
		_ = gm.Close()
	}
	if !found["sgh_blueprint:6a89ea98"] {
		t.Errorf("Recharge's rain system 6a89ea98 not read on 9d637765: %v", found)
	}
}

func hex8(v uint32) string {
	const digits = "0123456789abcdef"
	b := make([]byte, 8)
	for i := 7; i >= 0; i-- {
		b[i] = digits[v&0xf]
		v >>= 4
	}
	return string(b)
}
