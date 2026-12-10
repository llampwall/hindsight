// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE: added in infinite-theater-3d (not in infinite-library). ReadParticleEffect reads an
// effect's first level of detail only; this test reads every level of Recharge's skylight rain
// 41fb083d from the game (its lod distance, camera range, flags and each event's systems), so the
// question "is the rain gated by a detail level" is answered from the tag.

//go:build gamefiles

package library

import (
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

func TestRechargeRainLevelsOfDetail(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	// The effect lives in the map's `any` module (its `pc` sibling holds the platform resources).
	gm, err := OpenModules(filepath.Join(root, "any", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module"))
	if err != nil {
		t.Fatal(err)
	}
	tag, err := gm.Extract(0x41fb083d)
	if err != nil {
		t.Fatal(err)
	}
	n, err := newTagNavigator(tag)
	if err != nil {
		t.Fatal(err)
	}
	r, err := n.root()
	if err != nil {
		t.Fatal(err)
	}
	rb := n.bytes(r)
	t.Logf("root flags %#x allocation priority %d custom location flags %#x always play %v never play %v",
		u32(rb, 0x24), rb[0x38], rb[0x39], f32At(rb, 0x50), f32At(rb, 0x54))
	lods, nl, err := n.records(r, effeOffLods, effeLodSize)
	if err != nil || nl != 2 {
		t.Fatalf("%d levels of detail (%v)", nl, err)
	}
	lodBlock := n.tagBlock(r, effeOffLods)
	for k := 0; k < nl; k++ {
		l := lods[k*effeLodSize:]
		t.Logf("lod %d: name %08x distance %v timer %v camera range %v..%v flags %#x",
			k, u32(l, 0), f32At(l, 0x04), f32At(l, 0x08), f32At(l, effeLodOffCamera), f32At(l, effeLodOffCamera+4), u16(l, effeLodOffFlags))
		events, ne, err := n.records(lodBlock, k*effeLodSize+effeLodOffEvents, effeEventSize)
		if err != nil {
			t.Fatalf("lod %d events: %v", k, err)
		}
		// Level 1 is the far level: past 40 units it switches to a non-rendering level (flags bit 0)
		// with no events, so the rain stops drawing; level 0 draws at every distance below that.
		if k == 1 && (f32At(l, 0x04) != 40 || u16(l, effeLodOffFlags)&1 == 0 || ne != 0) {
			t.Errorf("lod 1: distance %v flags %#x events %d, want 40, non-rendering, none", f32At(l, 0x04), u16(l, effeLodOffFlags), ne)
		}
		evBlock := n.tagBlock(lodBlock, k*effeLodSize+effeLodOffEvents)
		for e := 0; e < ne; e++ {
			systems, ns, err := n.records(evBlock, e*effeEventSize+effeEventOffSystems, effeSystemSize)
			if err != nil {
				t.Fatalf("lod %d event %d systems: %v", k, e, err)
			}
			for s := 0; s < ns; s++ {
				rec := systems[s*effeSystemSize : (s+1)*effeSystemSize]
				p, _ := tagRef(rec, effeSystemOffParticle)
				t.Logf("lod %d event %d (flags %#x) system %d: particle %08x priority %d flags %#x near %v/%v",
					k, e, u16(events[e*effeEventSize:], effeEventOffFlags), s, p, rec[effeSystemOffPriority], u32(rec, effeSystemOffFlags),
					f32At(rec, effeSystemOffNearCutoff), f32At(rec, effeSystemOffNearRange))
			}
		}
	}
}
