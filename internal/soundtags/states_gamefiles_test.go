// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package soundtags

import (
	"context"
	"encoding/binary"
	"math"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/firstperson"
	"github.com/llampwall/infinite-theater-3d/internal/wwise"
)

// TestStateOffsets reads the state offsets of the chains the Library named (`libtool sound
// -who-plays <leaf> -props`, 2026-12-07): efea00bf / 97dc7aed sets Volume -4 on the first-person
// fire actor-mixer 280705ab, efea00bf / 135661e9 Volume +5 on the ambience bed root 1a6c3e49; and
// the positioning of the two first-person fire leaves.
func TestStateOffsets(t *testing.T) {
	root, module, err := firstperson.ResolveModule(context.Background(), firstperson.Options{})
	if err != nil {
		t.Skipf("no installed game: %v", err)
	}
	paths, err := himap.GeometrySearchPathMonde(root, module)
	if err != nil {
		t.Fatal(err)
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Close()
	m := NewMedia(ix, root)
	m.ensurePools()
	bankOf := func(id uint32) *wwise.Bank {
		tag, ok := m.objPool[id]
		if !ok {
			t.Fatalf("no bank holds %08x", id)
		}
		bk, err := m.Bank(tag)
		if err != nil {
			t.Fatal(err)
		}
		return bk
	}
	for _, node := range []uint32{0x280705ab, 0x0af1684d, 0x1a6c3e49} {
		offs, ok, err := bankOf(node).NodeStates(node)
		if err != nil || !ok {
			t.Fatalf("node %08x: ok %v, %v", node, ok, err)
		}
		for _, o := range offs {
			t.Logf("node %08x: group %08x state %08x %s %+.3f", node, o.Group, o.State, wwise.StateParamName(o.Param), o.Value)
		}
	}
	for _, bus := range []uint32{0x41c67740, 0xea242354} {
		bk := bankOf(bus)
		o, ok := m.BusObject(bus)
		if !ok {
			t.Fatalf("bus %08x not found", bus)
		}
		b, err := wwise.ReadBus(o, bk.Version)
		if err != nil {
			t.Fatal(err)
		}
		for _, s := range bk.BusStates(b) {
			t.Logf("bus %08x: group %08x state %08x %s %+.3f", bus, s.Group, s.State, wwise.StateParamName(s.Param), s.Value)
		}
	}
	cases := []struct {
		name         string
		node         uint32
		group, state uint32
		want         float64
	}{
		{"first-person fire actor-mixer 280705ab", 0x280705ab, 0xefea00bf, 0x97dc7aed, -4},
		{"ambience bed root 1a6c3e49", 0x1a6c3e49, 0xefea00bf, 0x135661e9, +5},
	}
	// Positioning (item 2): the Library's -who-plays -props on the two first-person fire leaves.
	for _, c := range []struct {
		name            string
		leaf, decider   uint32
		spatial, panner uint8
		panFR           float64
	}{
		{"Bandit first-person fire 19cf2457", 0x19cf2457, 0x2774363f, 0, 1, 70},
		{"S7 first-person fire 02505c4d", 0x02505c4d, 0x02dd385a, 2, 0, 0},
	} {
		p, ok := bankOf(c.leaf).PositioningOf(c.leaf)
		t.Logf("%s: %+v (ok %v)", c.name, p, ok)
		if !ok || p.Decider != c.decider || p.Spatial != c.spatial || (c.spatial == 0 && (p.Panner != c.panner || p.PanFR != c.panFR)) {
			t.Errorf("%s: positioning %+v, want decider %08x spatial %d panner %d panFR %v", c.name, p, c.decider, c.spatial, c.panner, c.panFR)
		}
	}
	for _, c := range cases {
		offs, _, _ := bankOf(c.node).NodeStates(c.node)
		found := false
		for _, o := range offs {
			if o.Group == c.group && o.State == c.state && o.Param == wwise.StateVolume && math.Abs(float64(o.Value)-c.want) < 1e-3 {
				found = true
			}
		}
		if !found {
			t.Errorf("%s: no Volume %+.0f for group %08x state %08x", c.name, c.want, c.group, c.state)
		}
	}
}

// TestChainStateCensus lists every state offset on the chains of the own Bandit and S7
// first-person fire and the ambience bed root, naming the groups and states whose names the
// Library's SetState census gives (ids are the FNV-1 of the lowercase name).
func TestChainStateCensus(t *testing.T) {
	root, module, err := firstperson.ResolveModule(context.Background(), firstperson.Options{})
	if err != nil {
		t.Skipf("no installed game: %v", err)
	}
	paths, err := himap.GeometrySearchPathMonde(root, module)
	if err != nil {
		t.Fatal(err)
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Close()
	m := NewMedia(ix, root)
	m.ensurePools()
	names := map[uint32]string{}
	for _, n := range []string{"global_gamemode", "arena", "btb", "campaign", "academy", "forge", "none",
		"player_perspective", "first_person", "third_person", "splitscreen_num_listeners", "l1", "l2", "l3", "l4",
		"kill_cam", "killcam_on", "killcam_off", "spectator", "player_environment_type", "interior", "exterior",
		"cinematic_playing", "on", "off", "true", "false", "playing", "not_playing", "mp_gamemode", "forge_edit_mode",
		"player_vehicle_type", "mainmenu", "tacmapopen", "live_theater_scrub", "entered"} {
		names[wwise.NameID(n)] = n
	}
	for _, c := range []struct {
		name string
		leaf uint32
	}{{"Bandit fp fire", 0x19cf2457}, {"S7 fp fire", 0x02505c4d}, {"bed root", 0x1a6c3e49}} {
		tag, ok := m.objPool[c.leaf]
		if !ok {
			t.Fatalf("no bank holds %08x", c.leaf)
		}
		bk, err := m.Bank(tag)
		if err != nil {
			t.Fatal(err)
		}
		for _, o := range bk.ChainStateOffsets(c.leaf) {
			t.Logf("%s: on %08x group %08x(%s) state %08x(%s) %s %+.3f", c.name, o.On, o.Group, names[o.Group], o.State, names[o.State], wwise.StateParamName(o.Param), o.Value)
		}
	}
}

// TestMainTakeChains finds the sound node of the S7's and the Bandit's main first-person take (media
// 03d6be7d, 28ae7ed6, footsteps.json shotsFirstPerson layer 0) in the bank of each weapon's
// first-person fire leaf and logs its positioning, bus path and every state offset on its chain.
func TestMainTakeChains(t *testing.T) {
	root, module, err := firstperson.ResolveModule(context.Background(), firstperson.Options{})
	if err != nil {
		t.Skipf("no installed game: %v", err)
	}
	paths, err := himap.GeometrySearchPathMonde(root, module)
	if err != nil {
		t.Fatal(err)
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Close()
	m := NewMedia(ix, root)
	m.ensurePools()
	for _, c := range []struct {
		name        string
		leaf, media uint32
	}{{"S7 main", 0x02505c4d, 0x03d6be7d}, {"Bandit main", 0x19cf2457, 0x28ae7ed6}} {
		bk, err := m.Bank(m.objPool[c.leaf])
		if err != nil {
			t.Fatal(err)
		}
		for id, o := range bk.ByType[wwise.HircSound] {
			if len(o.Body) < 9 || binary.LittleEndian.Uint32(o.Body[5:]) != c.media {
				continue
			}
			p, _ := bk.PositioningOf(id)
			bp := bk.BusPath(id)
			t.Logf("%s: sound %08x positioning %+v bus %08x path %+.2f", c.name, id, p, bp.Bus, bp.TotalDB())
			for _, o := range bk.ChainStateOffsets(id) {
				if o.Group == 0x5922bc5c {
					t.Logf("%s: on %08x global_gamemode state %08x %s %+.2f", c.name, o.On, o.State, wwise.StateParamName(o.Param), o.Value)
				}
			}
		}
	}
}
