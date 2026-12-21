// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_ledger_hands.go — THE WEAPON IN HAND AS SPANS: kind "hand", one event per stretch of a
// life over which the weapon in hand stays the same.
//
// The weapon is the viewer's HUD-corner rule (`handReader.weaponInHand`, serve_ledger_hand.go), the
// one a zoom span's type comes from. Where that rule does not locate the hand, the frame falls back
// to the shot rule a zoom span and a reload use (`zoomWeapon`: the shots at the frame, else the
// nearest shot before or after with no hand event between), and the span says so:
// `facts.inferred: true` and `facts.weaponFrom` naming the shot rule. A stretch neither names is no
// span (a gap between two hand events).
//
// THE SPANS ARE BUILT FROM THE RULE'S CHANGE POINTS, not by sampling every frame. Both rules read
// the film only through dated inputs (selector flips, magazine reads, loadout rows, inventory
// keyframes, weapon changes and placed pickups, carries, shots), so their answer can only change
// at an input's frame, the frame after it, or between two shots (the nearest-shot choice flips at
// their midpoint). The rule is read at each of those frames of the life (handChangeFrames); where
// two neighbouring readings differ, every frame between them is read, so the change lands on its
// exact frame. TestLedgerHandSpansMatchSampling checks the result against a frame-by-frame read.
//
// Each event: `ms` and `frame` the span's first frame, `facts.endFrame` / `endMs` the frame the next
// span starts (or the life's last frame), `facts.inferred`, `facts.weaponFrom` ("held" or a shot
// rule), `facts.w` the identifier the rule returned and `facts.emplacement` when held. The type is
// the weapon key (`hinf_br75`), or the identifier itself when the catalog has no label for it.

import (
	"fmt"
	"math"
	"sort"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

func init() {
	ledgerKindRank["hand"] = 41
}

// handState is the hand at one frame: what the span groups by and what it reports.
type handState struct {
	key         string // the weapon key, or the identifier when unlabeled; "" when nothing names it
	id          string
	from        string // "held" or the shot rule's name
	emplacement int
	inferred    bool
}

func (s handState) same(o handState) bool { return s.key == o.key && s.inferred == o.inferred }

// handStateAt reads the hand of a life at a frame: the HUD-corner rule, else the shot rule.
func (b *ledgerBuilder) handStateAt(hand *handReader, t *replay.Track, start, end, frame int) handState {
	if id, k, ok := hand.weaponInHand(t.Slot, float64(frame)); ok {
		key := b.weaponKey(id)
		if key == "" {
			key = id
		}
		return handState{key: key, id: id, from: "held", emplacement: k}
	}
	key, from, _ := b.zoomWeapon(hand, t, start, end, float64(frame), float64(frame))
	if from == "" || from == "held" {
		return handState{}
	}
	return handState{key: key, id: key, from: from, emplacement: -1, inferred: true}
}

// handChangeFrames lists the frames of a life [start, end] where the hand rule's answer can change.
func (b *ledgerBuilder) handChangeFrames(hand *handReader, t *replay.Track, start, end int) []int {
	seen := map[int]bool{}
	var out []int
	note := func(f int) {
		for _, g := range []int{f - 1, f, f + 1} {
			if g >= start && g <= end && !seen[g] {
				seen[g] = true
				out = append(out, g)
			}
		}
	}
	near := func(slot uint32, f int) bool { return slot == t.Slot && f >= start-2 && f <= end+2 }
	note(start)
	note(end)
	doc := b.doc
	for _, d := range doc.DrawnWeapons {
		if near(d.Slot, d.T) {
			note(d.T)
		}
	}
	for _, r := range doc.AmmoReads {
		if r.Slot != t.Slot {
			continue
		}
		f := float64(r.Ms) / float64(max(1, b.interval))
		if b.interval <= 0 {
			f = float64(r.Ms) * ledgerFallbackFPS / 1000
		}
		if near(r.Slot, int(math.Floor(f))) {
			note(int(math.Floor(f)))
			note(int(math.Ceil(f)))
		}
	}
	for _, l := range doc.Loadouts {
		if near(l.Slot, l.T) {
			note(l.T)
		}
	}
	for _, inv := range doc.Inventory {
		if near(inv.Slot, inv.T) {
			note(inv.T)
		}
	}
	for _, c := range doc.WeaponChanges {
		if near(c.Slot, c.T) {
			note(c.T)
		}
	}
	for _, c := range hand.changes {
		if near(c.Slot, c.T) {
			note(c.T)
		}
	}
	for _, p := range doc.Pickups {
		if near(p.Slot, p.T) {
			note(p.T)
		}
	}
	if t.XUID != "" {
		for _, c := range doc.SkullCarries {
			if c.XUID == t.XUID {
				note(c.T0)
				note(c.T1)
			}
		}
		for _, fc := range doc.FlagCarries {
			for _, sp := range fc.Spans {
				if sp.XUID != nil && *sp.XUID == t.XUID {
					note(sp.T0)
					note(sp.T1)
				}
			}
		}
	}
	var shots []int
	for _, s := range doc.Shots {
		if s.Slot == t.Slot && s.T >= start && s.T <= end {
			shots = append(shots, s.T)
			note(s.T)
		}
	}
	sort.Ints(shots)
	for i := 0; i+1 < len(shots); i++ {
		note((shots[i] + shots[i+1]) / 2)
	}
	sort.Ints(out)
	return out
}

// handSpansOf cuts a life into spans of one hand state, from the rule's change points.
func (b *ledgerBuilder) handSpansOf(hand *handReader, t *replay.Track) []handSpan {
	start, end := trackWindow(t)
	frames := b.handChangeFrames(hand, t, start, end)
	var reads []handRead
	for i, f := range frames {
		s := b.handStateAt(hand, t, start, end, f)
		if i > 0 {
			prev := reads[len(reads)-1]
			if !prev.state.same(s) {
				// The change is somewhere in (prev.frame, f]: read every frame between.
				for g := prev.frame + 1; g < f; g++ {
					reads = append(reads, handRead{g, b.handStateAt(hand, t, start, end, g)})
				}
			}
		}
		reads = append(reads, handRead{f, s})
	}
	return handSpansFromReads(reads, end)
}

// handSpansSampled is handSpansOf read at every frame of the life (the test's reference).
func (b *ledgerBuilder) handSpansSampled(hand *handReader, t *replay.Track) []handSpan {
	start, end := trackWindow(t)
	var reads []handRead
	for f := start; f <= end; f++ {
		reads = append(reads, handRead{f, b.handStateAt(hand, t, start, end, f)})
	}
	return handSpansFromReads(reads, end)
}

type handRead struct {
	frame int
	state handState
}

// handSpan is one stretch of a life with one hand state: [start, end), end the next span's start
// or the life's last frame.
type handSpan struct {
	start, end int
	state      handState
}

// handSpansFromReads merges frame-ordered reads (each valid until the next) into spans, dropping
// the stretches nothing names.
func handSpansFromReads(reads []handRead, lifeEnd int) []handSpan {
	var out []handSpan
	for i, r := range reads {
		if i > 0 && reads[i-1].state.same(r.state) {
			continue
		}
		if n := len(out); n > 0 && out[n-1].end < 0 {
			out[n-1].end = r.frame
		}
		if r.state.key != "" {
			out = append(out, handSpan{start: r.frame, end: -1, state: r.state})
		}
	}
	if n := len(out); n > 0 && out[n-1].end < 0 {
		out[n-1].end = lifeEnd
	}
	return out
}

// hands lists every life's hand spans.
func (b *ledgerBuilder) hands() {
	hand := b.handReader()
	for i := range b.doc.Tracks {
		t := &b.doc.Tracks[i]
		if len(t.Points) == 0 {
			continue
		}
		lifeStart, lifeEnd := trackWindow(t)
		for _, s := range b.handSpansOf(hand, t) {
			facts := map[string]any{"endFrame": s.end, "endMs": b.frameMs(s.end), "durationMs": b.frameMs(s.end) - b.frameMs(s.start),
				"inferred": s.state.inferred, "weaponFrom": s.state.from, "w": s.state.id, "lifeStart": lifeStart, "lifeEnd": lifeEnd}
			if s.state.emplacement >= 0 && !s.state.inferred {
				facts["emplacement"] = s.state.emplacement
			}
			e :=b.add(fmt.Sprintf("hand/%d/%d", t.Slot, s.start), "hand", s.start, b.player(t.Slot, s.start), nil, s.state.key, facts)
			e.Type = s.state.key
		}
	}
}
