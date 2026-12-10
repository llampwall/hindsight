// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package reloadsounds

import (
	"reflect"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

func TestClipRankResolvesByActionThroughTheModeTree(t *testing.T) {
	anyID := himap.NomAnimation("any")
	g := &himap.GrapheAnimation{
		Animations: []himap.AnimationGraphe{
			{Rang: 0, Groupe: 0, Membre: 0},
			{Rang: 1, Groupe: 2, Membre: 5},
		},
		Entrees: []himap.EntreeMode{
			{Etiquettes: [himap.NiveauxModes]uint32{anyID, anyID, anyID, anyID, himap.NomAnimation("idle")}, Graphe: -1, Animation: 0},
			{Etiquettes: [himap.NiveauxModes]uint32{anyID, anyID, anyID, anyID, himap.NomAnimation("melee_strike_1")}, Graphe: -1, Animation: 1},
		},
	}
	if rang, parent, ok := ClipRank(g, "melee_strike_1"); !ok || parent != 0 || rang != 1 {
		t.Fatalf("melee_strike_1: got (%d, parent %d, %v), want (1, 0, true)", rang, parent, ok)
	}
	if _, _, ok := ClipRank(g, "no_such_clip"); ok {
		t.Fatal("a clip the graph's mode tree does not name resolved")
	}
}

// The first-person reload is the action's entry in mode "any" when the rig has one, whatever comes
// first in the tree; without one, ClipRank's first entry.
func TestAnyModeRankPrefersModeAny(t *testing.T) {
	anyID, armed := himap.NomAnimation("any"), himap.NomAnimation("armored")
	full := himap.NomAnimation("reload_full")
	g := &himap.GrapheAnimation{
		Entrees: []himap.EntreeMode{
			{Etiquettes: [himap.NiveauxModes]uint32{armed, anyID, anyID, anyID, full}, Graphe: -1, Animation: 4},
			{Etiquettes: [himap.NiveauxModes]uint32{anyID, anyID, anyID, anyID, full}, Graphe: -1, Animation: 7},
			{Etiquettes: [himap.NiveauxModes]uint32{armed, anyID, anyID, anyID, himap.NomAnimation("reload_empty")}, Graphe: -1, Animation: 9},
		},
	}
	if rang, parent, ok := anyModeRank(g, "reload_full"); !ok || parent != 0 || rang != 7 {
		t.Fatalf("reload_full: got (%d, parent %d, %v), want (7, 0, true)", rang, parent, ok)
	}
	if rang, _, ok := anyModeRank(g, "reload_empty"); !ok || rang != 9 {
		t.Fatalf("reload_empty without a mode-any entry: got (%d, %v), want (9, true)", rang, ok)
	}
	if _, _, ok := anyModeRank(g, "reload_1"); ok {
		t.Fatal("a clip the rig does not name resolved")
	}
}

func TestClipRankFollowsAnInheritedGraph(t *testing.T) {
	anyID := himap.NomAnimation("any")
	g := &himap.GrapheAnimation{
		Parents: []uint32{0xaabbccdd},
		Entrees: []himap.EntreeMode{
			{Etiquettes: [himap.NiveauxModes]uint32{anyID, anyID, anyID, anyID, himap.NomAnimation("melee_strike_1")}, Graphe: 0, Animation: 3},
		},
	}
	rang, parent, ok := ClipRank(g, "melee_strike_1")
	if !ok || parent != 0xaabbccdd || rang != 3 {
		t.Fatalf("got (rang %d, parent %08x, %v), want (3, aabbccdd, true)", rang, parent, ok)
	}
}

// testGraph builds a graph tag with two sound references (the first naming sound A1 and a bank,
// which is not a sound, the second naming sound A2) and one resource group of two members:
// member 0 posts nothing, member 1 posts A2 at frame 30 and A1 at frame 5. The group's resource
// root also owns a block that is not a whole number of members, which must be passed over.
func testGraph(t *testing.T) (tt *testTag, resource int) {
	t.Helper()
	tt = &testTag{deps: []testDep{{"snd!", 0xA1}, {"snd!", 0xA2}, {"sbnk", 0xC1}}}
	root := tt.block(make([]byte, graphOffGroups+groupStride))
	tt.link(0, root, -1, 0)
	refs := tt.block(make([]byte, 2*soundRefStride))
	tt.link(structTagBlock, refs, root, graphOffSounds)
	tt.link(structTagBlock, tt.block(soundEntries(0xA1, 0xC1)), refs, soundRefOffBlock)
	tt.link(structTagBlock, tt.block(soundEntries(0xA2)), refs, soundRefStride+soundRefOffBlock)
	groups := tt.block(make([]byte, groupStride))
	tt.link(structTagBlock, groups, root, graphOffGroups)
	resource = tt.block(make([]byte, 16))
	tt.link(structResource, resource, groups, groupOffResource)
	tt.link(structTagBlock, tt.block(make([]byte, 10)), resource, 8)
	members := tt.block(make([]byte, 2*memberStride))
	tt.link(structTagBlock, members, resource, 0)
	tt.link(structTagBlock, tt.block(soundEvents([2]int{1, 30}, [2]int{0, 5})), members, memberStride+memberOffSounds)
	return tt, resource
}

func TestAnimationSoundsReadsEventsInGraphOrder(t *testing.T) {
	tt, _ := testGraph(t)
	tag := tt.parse(t)
	got, err := animationSounds(tag, 0, 1)
	if err != nil {
		t.Fatal(err)
	}
	want := []postedSound{{Frame: 30, Sounds: []uint32{0xA2}}, {Frame: 5, Sounds: []uint32{0xA1}}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("member 1 posts %+v, want %+v", got, want)
	}
	if got, err := animationSounds(tag, 0, 0); err != nil || len(got) != 0 {
		t.Fatalf("member 0 posts %+v (%v), want nothing", got, err)
	}
}

func TestAnimationSoundsRefusesWhatTheGraphDoesNotHold(t *testing.T) {
	tt, _ := testGraph(t)
	tag := tt.parse(t)
	if _, err := animationSounds(tag, 1, 0); err == nil {
		t.Fatal("a group the graph does not have was read")
	}
	if _, err := animationSounds(tag, 0, 2); err == nil {
		t.Fatal("a member outside its group was read")
	}
	tt.data[len(tt.data)-2*soundEventStride] = 7 // the first event's reference index, past the two references
	if _, err := animationSounds(tt.parse(t), 0, 1); err == nil {
		t.Fatal("an event naming a missing reference was read")
	}
}

func TestMembersBlockRefusesTwoCandidates(t *testing.T) {
	tt, resource := testGraph(t)
	tt.link(structTagBlock, tt.block(make([]byte, memberStride)), resource, 12)
	if _, err := membersBlock(tt.parse(t), 0, 0); err == nil {
		t.Fatal("a resource with two members blocks was accepted")
	}
}
