// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"os"
	"testing"
	"time"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// handSwapPickupDoc is one life (frames 0..1000) with a birth loadout (rifle in 0, pistol in 1), a
// swap to the pistol at 100 and back at 300, and a native pickup at 500 that no weapon change saw:
// both emplacements are full, so the game's rule puts it in the emplacement in hand (0). A second
// life of another player has no reading at all and one shot: the shot rule names it, inferred.
func handSwapPickupDoc() *replay.ReplayDocument {
	zero, one := 0, 1
	return &replay.ReplayDocument{
		FrameIntervalMS: 33,
		Tracks: []replay.Track{
			{Slot: 4, XUID: "4", StartFrame: 0, EndFrame: 1000, Points: []replay.Point{{T: 0}, {T: 1000}}},
			{Slot: 5, XUID: "5", StartFrame: 0, EndFrame: 400, Points: []replay.Point{{T: 0}, {T: 400}}},
		},
		Roster:       []replay.RosterEntry{{XUID: "4", Name: "P4"}, {XUID: "5", Name: "P5"}},
		Loadouts:     []replay.Loadout{{T: 0, Slot: 4, W: []string{"0xAAAAAAAA", "0xBBBBBBBB"}, Src: replay.LoadoutSrcBirth, K: []int{0, 1}}},
		DrawnWeapons: []replay.DrawnWeapon{{T: 100, Slot: 4, D: &one}, {T: 300, Slot: 4, D: &zero}},
		Pickups:      []replay.Pickup{{T: 500, Slot: 4, Kind: replay.PickupWeapon, W: "cccccccc"}},
		WeaponChanges: []replay.WeaponChange{
			// Slot 5: a weapon change of unknown emplacement since the birth, so the hand is not located.
			{T: 50, Slot: 5, Kind: replay.WeaponTaken, W: "dddddddd"},
		},
		Shots: []replay.Shot{{T: 200, Slot: 5, Weapon: "0xDDDDDDDD00000000"}},
		WeaponLabels: map[string]replay.WeaponLabel{
			"0xAAAAAAAA":         {Key: "hinf_br75"},
			"0xBBBBBBBB":         {Key: "hinf_sidekick"},
			"0xCCCCCCCC":         {Key: "hinf_m41"},
			"0xDDDDDDDD":         {Key: "hinf_vk78_commando"},
			"0xDDDDDDDD00000000": {Key: "hinf_vk78_commando"},
		},
	}
}

func handEventsOf(doc *replay.ReplayDocument) []ledgerEvent {
	out := buildLedger(doc, nil, 0)
	out.window(nil, nil)
	out.filter(ledgerFilter{kinds: []string{"hand"}})
	return out.Events
}

// The hand kind lists a swap and back and a pickup as four spans of the life, each typed by the
// weapon key, held (not inferred); the life no reading covers is one span named by its shot,
// inferred.
func TestLedgerHandSpans(t *testing.T) {
	events := handEventsOf(handSwapPickupDoc())
	type want struct {
		slot       uint32
		start, end int
		typ        string
		inferred   bool
		from       string
	}
	wants := []want{
		{4, 0, 100, "hinf_br75", false, "held"},
		// Frames 0..50 have the weapon change at 50 between them and the shot: nothing names them.
		{5, 51, 400, "hinf_vk78_commando", true, "shotAfter"},
		{4, 100, 300, "hinf_sidekick", false, "held"},
		{4, 300, 500, "hinf_br75", false, "held"},
		{4, 500, 1000, "hinf_m41", false, "held"},
	}
	if len(events) != len(wants) {
		t.Fatalf("%d hand events, want %d: %+v", len(events), len(wants), events)
	}
	for i, w := range wants {
		e := events[i]
		if e.Actor == nil || e.Actor.Slot == nil || *e.Actor.Slot != w.slot || e.Frame != w.start || e.Ms != int64(w.start*33) ||
			e.Facts["endFrame"] != w.end || e.Type != w.typ || e.Weapon != w.typ || e.Facts["inferred"] != w.inferred {
			t.Fatalf("hand %d = %+v facts %+v, want %+v", i, e, e.Facts, w)
		}
		if e.Facts["weaponFrom"] != w.from {
			t.Fatalf("hand %d weaponFrom %v, want %s", i, e.Facts["weaponFrom"], w.from)
		}
		if e.Facts["endMs"] != int64(w.end*33) {
			t.Fatalf("hand %d endMs %v", i, e.Facts["endMs"])
		}
	}
	// The inferred life is one span: the shot at 200 names it after (shotAfter), at (shotsInSpan) and
	// before (shotBefore) its own frame; the span reports the rule of its first frame.
	if _, ok := events[1].Facts["emplacement"]; ok {
		t.Fatalf("an inferred span has no emplacement: %+v", events[1].Facts)
	}
	if events[0].Facts["emplacement"] != 0 || events[2].Facts["emplacement"] != 1 || events[4].Facts["emplacement"] != 0 {
		t.Fatalf("emplacements: %v %v %v", events[0].Facts["emplacement"], events[2].Facts["emplacement"], events[4].Facts["emplacement"])
	}
}

// The spans walked from the rule's change points are the spans of a frame-by-frame read.
func TestLedgerHandSpansMatchSampling(t *testing.T) {
	doc := handSwapPickupDoc()
	b := &ledgerBuilder{doc: doc, interval: doc.FrameIntervalMS}
	hand := b.handReader()
	for i := range doc.Tracks {
		tr := &doc.Tracks[i]
		walked, sampled := b.handSpansOf(hand, tr), b.handSpansSampled(hand, tr)
		if len(walked) != len(sampled) {
			t.Fatalf("track %d: walked %+v, sampled %+v", i, walked, sampled)
		}
		for j := range walked {
			if walked[j].start != sampled[j].start || walked[j].end != sampled[j].end || !walked[j].state.same(sampled[j].state) {
				t.Fatalf("track %d span %d: walked %+v, sampled %+v", i, j, walked[j], sampled[j])
			}
		}
	}
}

// TestLedgerHandSpansOfDocument times the hand pass on a real match document read in place
// (IT3D_LEDGER_DOC, as TestLedgerZoomsOfDocument): the shared reader's build and the walk, in ms,
// and the spans it lists. One run, no comparison.
func TestLedgerHandSpansOfDocument(t *testing.T) {
	path := os.Getenv("IT3D_LEDGER_DOC")
	if path == "" {
		t.Skip("IT3D_LEDGER_DOC not set")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) < 2 || raw[0] != 0x1f || raw[1] != 0x8b {
		var gz bytes.Buffer
		w := gzip.NewWriter(&gz)
		w.Write(raw)
		w.Close()
		raw = gz.Bytes()
	}
	doc, err := decodeReplayDocument(raw)
	if err != nil {
		t.Fatal(err)
	}
	cat, err := weapons.LoadLabelCatalog()
	if err != nil {
		t.Fatal(err)
	}
	enrichWeaponLabels(context.Background(), cat, doc)
	b := &ledgerBuilder{doc: doc, interval: doc.FrameIntervalMS, bySlot: map[uint32]*replay.Track{}, names: map[string]string{},
		slotTracks: map[uint32][]*replay.Track{}, xuidTracks: map[string][]*replay.Track{}, teams: map[string]int{}}
	for i := range doc.Tracks {
		tr := &doc.Tracks[i]
		b.bySlot[tr.Slot] = tr
		if len(tr.Points) > 0 {
			b.slotTracks[tr.Slot] = append(b.slotTracks[tr.Slot], tr)
			if tr.XUID != "" {
				b.xuidTracks[tr.XUID] = append(b.xuidTracks[tr.XUID], tr)
			}
		}
	}
	t0 := time.Now()
	b.handReader()
	reader := time.Since(t0)
	t1 := time.Now()
	b.hands()
	walk := time.Since(t1)
	spans, inferred := 0, 0
	for _, e := range b.events {
		if e.Kind == "hand" {
			spans++
			if e.Facts["inferred"] == true {
				inferred++
			}
		}
	}
	t.Logf("hand pass: reader %.1f ms, walk %.1f ms, %d spans (%d inferred), %d lives, %d shots", float64(reader.Microseconds())/1000, float64(walk.Microseconds())/1000, spans, inferred, len(doc.Tracks), len(doc.Shots))
}

// A ledger request builds the hand spans only when it asks for the kind (buildLedgerAsked).
func TestLedgerHandSpansOnlyWhenAsked(t *testing.T) {
	count := func(out ledgerResponse) int {
		n := 0
		for _, e := range out.Events {
			if e.Kind == "hand" {
				n++
			}
		}
		return n
	}
	if n := count(buildLedgerAsked(handSwapPickupDoc(), nil, 0, nil, false)); n != 0 {
		t.Fatalf("%d hand spans built unasked", n)
	}
	if n := count(buildLedgerAsked(handSwapPickupDoc(), nil, 0, nil, true)); n == 0 {
		t.Fatal("no hand spans when asked")
	}
}

// TestLedgerBuildOfDocument times one whole ledger build of a real match document read in place
// (IT3D_LEDGER_DOC), as a request builds it (no hand spans, no context highlights), and the zoom
// pass's share of it (the shared hand reader's build plus the span typing). One run, no comparison.
func TestLedgerBuildOfDocument(t *testing.T) {
	path := os.Getenv("IT3D_LEDGER_DOC")
	if path == "" {
		t.Skip("IT3D_LEDGER_DOC not set")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) < 2 || raw[0] != 0x1f || raw[1] != 0x8b {
		var gz bytes.Buffer
		w := gzip.NewWriter(&gz)
		w.Write(raw)
		w.Close()
		raw = gz.Bytes()
	}
	t0 := time.Now()
	doc, err := decodeReplayDocument(raw)
	if err != nil {
		t.Fatal(err)
	}
	decode := time.Since(t0)
	cat, err := weapons.LoadLabelCatalog()
	if err != nil {
		t.Fatal(err)
	}
	enrichWeaponLabels(context.Background(), cat, doc)
	t1 := time.Now()
	out := buildLedgerAsked(doc, nil, 0, nil, false)
	whole := time.Since(t1)
	b := &ledgerBuilder{doc: doc, interval: doc.FrameIntervalMS, bySlot: map[uint32]*replay.Track{}, names: map[string]string{},
		slotTracks: map[uint32][]*replay.Track{}, xuidTracks: map[string][]*replay.Track{}, teams: map[string]int{}}
	for i := range doc.Tracks {
		tr := &doc.Tracks[i]
		b.bySlot[tr.Slot] = tr
		if len(tr.Points) > 0 {
			b.slotTracks[tr.Slot] = append(b.slotTracks[tr.Slot], tr)
			if tr.XUID != "" {
				b.xuidTracks[tr.XUID] = append(b.xuidTracks[tr.XUID], tr)
			}
		}
	}
	t2 := time.Now()
	b.zooms()
	zoom := time.Since(t2)
	ms := func(d time.Duration) float64 { return float64(d.Microseconds()) / 1000 }
	t.Logf("ledger build %.1f ms for %d events (decode %.1f ms, not part of it); zoom pass %.1f ms (%d spans), %.0f%% of the build", ms(whole), len(out.Events), ms(decode), ms(zoom), len(b.events), 100*ms(zoom)/ms(whole))
}
