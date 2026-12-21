// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_ledger_zooms.go — THE SCOPE-INS OF THE LEDGER: kind "zoom", one event per scoped span.
//
// The level is the viewer's (web `model/scopeLogic.ts`), ported rule for rule: the film's scope
// notch rides the track points (`Point.S`, 1 or 2; absent = no notch) and is read with the shared
// age rule (`levelAt`): the last notch counts while it is no older than the last aim reading
// (`Point.H`) and both are within the gaze hold (`REPLAY_TIMING_MS.aimHold`, 5 s, in fractional
// frames as the web's `msToFrames` gives it). The level changes only at a point's arrival, at the
// end of a point's hold window (t + hold + 1) and at the life start (`levelChangesOf`), and a
// life's changes are those within (start, end] (`scopeLevelChanges`). A change frame can be
// fractional (the hold is); the event's `ms` is that instant rounded, its frame the nearest one.
//
// A span starts where the level leaves 0 and ends where it returns to 0 (or at the life's end);
// its `facts.level` is the highest level reached and `facts.levels` each level step.
//
// THE WEAPON (`type`) IS THE VIEWER'S HAND at the span's start frame: the web's `weaponInHand`
// (selector flips, magazine reads, loadout rows, placed pickups), ported in serve_ledger_hand.go,
// the rule the HUD weapon corner shows (`weaponFrom: "held"`). The life's next shot does not name
// it: a player who scopes the Bandit Evo, swaps while the scope's hold runs out and fires the M41
// next was typed as the M41 by the old shot rule (Empyrean, 491c8ccc at 362 s).
//
// When the film does not locate the hand there (no reading of the life does), the span falls back
// to the shots of the same life, each of which names the weapon in hand at its instant: the on-foot
// shots fired inside the span (`weaponFrom: "shotsInSpan"`), else the nearest on-foot shot before
// the span start or after its end with no selector flip and no weapon change of the life between
// it and the span (`"shotBefore"` / `"shotAfter"`), with `facts.typeInferred: true` (INFERRED: a
// shot and a scope without a hand event between them share a weapon). A span neither names has no
// type.

import (
	"fmt"
	"math"
	"sort"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

// zoomAimHoldMs is the web's REPLAY_TIMING_MS.aimHold (useReplayTiming.ts): the gaze hold window.
const zoomAimHoldMs = 5000

// zoomSearchWindowFrames is scopeLogic's SEARCH_WINDOW_FRAMES (a change's reach; kept for the port).
const zoomSearchWindowFrames = 300

func init() {
	ledgerKindRank["zoom"] = 40
}

// zoomHoldFrames is the web's msToFrames(aimHold): fractional frames.
func zoomHoldFrames(interval int) float64 {
	if interval > 0 {
		return float64(zoomAimHoldMs) / float64(interval)
	}
	return float64(zoomAimHoldMs) / 1000 * ledgerFallbackFPS
}

// zoomLastIndexAt is the web's lastIndexAt: the last point with t <= frame, -1 when none.
func zoomLastIndexAt(points []replay.Point, frame float64) int {
	return sort.Search(len(points), func(i int) bool { return float64(points[i].T) > frame }) - 1
}

// zoomHeld is the web's heldReading: the last value at or before frame within maxAge, with its age.
// present says whether a point carries the value (H and S are omitempty: 0 is "not transmitted").
func zoomHeld(points []replay.Point, frame, maxAge float64, present func(replay.Point) (float64, bool)) (value, age float64, ok bool) {
	for i := zoomLastIndexAt(points, frame); i >= 0; i-- {
		a := frame - float64(points[i].T)
		if a > maxAge {
			return 0, 0, false
		}
		if v, has := present(points[i]); has {
			return v, a, true
		}
	}
	return 0, 0, false
}

func zoomAim(p replay.Point) (float64, bool)   { return float64(p.H), p.H != 0 }
func zoomNotch(p replay.Point) (float64, bool) { return float64(p.S), p.S != 0 }

// zoomLevelAt is the web's levelAt.
func zoomLevelAt(points []replay.Point, frame, hold float64) int {
	_, aimAge, ok := zoomHeld(points, frame, hold, zoomAim)
	if !ok {
		return 0
	}
	notch, notchAge, ok := zoomHeld(points, frame, hold, zoomNotch)
	if !ok || notchAge > aimAge {
		return 0
	}
	if notch > 0 {
		return int(math.Min(2, notch))
	}
	return 0
}

// zoomLevelChange is the web's ScopeLevelChange.
type zoomLevelChange struct {
	T        float64
	From, To int
}

// zoomLevelChanges is the web's scopeLevelChanges over a life [start, end] (levelChangesOf's
// candidates, sorted, kept where the level differs from the frame before, within (start, end]).
func zoomLevelChanges(points []replay.Point, start, end int, hold float64) []zoomLevelChange {
	seen := map[float64]bool{}
	var cands []float64
	note := func(c float64) {
		if !seen[c] {
			seen[c] = true
			cands = append(cands, c)
		}
	}
	for _, p := range points {
		note(float64(p.T))
		note(float64(p.T) + hold + 1)
	}
	note(float64(start))
	sort.Float64s(cands)
	level := func(f float64) int {
		if f < float64(start) {
			return 0
		}
		return zoomLevelAt(points, f, hold)
	}
	// A change to the level the raw change before it already reached is that change seen again
	// (a fractional window end compared with a frame before a point that arrived in between): dropped,
	// over the whole life's candidates, as the web's levelChangesOf drops it.
	var out []zoomLevelChange
	reached := -1
	for _, c := range cands {
		from, to := level(c-1), level(c)
		if from == to {
			continue
		}
		repeat := to == reached
		reached = to
		if repeat || c <= float64(start) || c > float64(end) {
			continue
		}
		out = append(out, zoomLevelChange{T: c, From: from, To: to})
	}
	return out
}

// zoomSpan is one scope-in: [start, end] in fractional frames, its level steps.
type zoomSpan struct {
	start, end float64
	endAtLife  bool
	atLife     bool
	steps      []map[string]any
	maxLevel   int
}

// zoomSpansOf cuts a life's level changes into scoped spans.
func zoomSpansOf(points []replay.Point, start, end int, hold float64, msOf func(float64) int64) []zoomSpan {
	var spans []zoomSpan
	var cur *zoomSpan
	open := func(t float64, level int, atLife bool) {
		spans = append(spans, zoomSpan{start: t, atLife: atLife, maxLevel: level})
		cur = &spans[len(spans)-1]
		cur.steps = append(cur.steps, map[string]any{"level": level, "ms": msOf(t)})
	}
	if lv := zoomLevelAt(points, float64(start), hold); lv > 0 {
		open(float64(start), lv, true)
	}
	// The span follows the level as it stands (`now`); zoomLevelChanges already drops a repeated
	// change, so `c.To == now` is only a guard.
	now := 0
	if cur != nil {
		now = cur.maxLevel
	}
	for _, c := range zoomLevelChanges(points, start, end, hold) {
		switch {
		case c.To == now:
		case cur == nil && c.To > 0:
			open(c.T, c.To, false)
		case c.To == 0 && cur != nil:
			cur.end = c.T
			cur = nil
		case c.To > 0:
			cur.steps = append(cur.steps, map[string]any{"level": c.To, "ms": msOf(c.T)})
			cur.maxLevel = max(cur.maxLevel, c.To)
		}
		now = c.To
	}
	if cur != nil {
		cur.end, cur.endAtLife = float64(end), true
	}
	return spans
}

// zooms lists every life's scoped spans.
func (b *ledgerBuilder) zooms() {
	hold := zoomHoldFrames(b.interval)
	msOf := func(f float64) int64 {
		if b.interval > 0 {
			return int64(math.Round(f * float64(b.interval)))
		}
		return int64(math.Round(f * 1000 / ledgerFallbackFPS))
	}
	_, hand := newHandReaders(b.doc)
	named, unnamed := 0, 0
	for i := range b.doc.Tracks {
		t := &b.doc.Tracks[i]
		if len(t.Points) == 0 {
			continue
		}
		start, end := trackWindow(t)
		for _, s := range zoomSpansOf(t.Points, start, end, hold, msOf) {
			startMs, endMs := msOf(s.start), msOf(s.end)
			frame := b.msFrame(startMs)
			facts := map[string]any{"level": s.maxLevel, "levels": s.steps, "endMs": endMs, "endFrame": b.msFrame(endMs),
				"durationMs": endMs - startMs, "t": s.start, "endT": s.end, "lifeStart": start}
			if s.atLife {
				facts["fromLifeStart"] = true
			}
			if s.endAtLife {
				facts["toLifeEnd"] = true
			}
			weapon, from, all := b.zoomWeapon(hand, t, start, end, s.start, s.end)
			if from != "" {
				facts["weaponFrom"] = from
				if from != "held" {
					facts["typeInferred"] = true
				}
				named++
			} else {
				unnamed++
			}
			if len(all) > 1 {
				facts["weapons"] = all
			}
			id := fmt.Sprintf("zoom/%d/%d", t.Slot, int64(math.Round(s.start*1000)))
			e := ledgerEvent{ID: id, Kind: "zoom", Frame: frame, Ms: startMs, Actor: b.player(t.Slot, frame), Weapon: weapon, Type: weapon, Facts: facts}
			b.events = append(b.events, e)
		}
	}
	if unnamed > 0 {
		b.notes = append(b.notes, fmt.Sprintf("zoom: %d of %d scoped spans have no weapon type (the film does not locate the hand at the span start, and no shot of the life names it without a hand event between)", unnamed, named+unnamed))
	}
}

// zoomWeapon names a span's weapon by the hand at its start, else by the shots of the life (file
// header): the weapon key, where it came from ("" when nothing names it) and every key the span's
// own shots name.
func (b *ledgerBuilder) zoomWeapon(hand *handReader, t *replay.Track, lifeStart, lifeEnd int, s0, s1 float64) (key, from string, all []string) {
	onFoot := func(s replay.Shot) bool {
		return s.Slot == t.Slot && s.Vehicle == nil && s.Weapon != "" && s.T >= lifeStart && s.T <= lifeEnd
	}
	// handEvent says whether the life has a selector flip or a weapon change in [lo, hi].
	handEvent := func(lo, hi int) bool {
		for _, d := range b.doc.DrawnWeapons {
			if d.Slot == t.Slot && d.D != nil && d.T >= lo && d.T <= hi {
				return true
			}
		}
		for _, c := range b.doc.WeaponChanges {
			if c.Slot == t.Slot && c.T >= lo && c.T <= hi {
				return true
			}
		}
		return false
	}
	count := map[string]int{}
	var order []string
	for _, s := range b.doc.Shots {
		if !onFoot(s) || float64(s.T) < s0 || float64(s.T) > s1 {
			continue
		}
		k := b.weaponKey(s.Weapon)
		if k == "" {
			continue
		}
		if count[k] == 0 {
			order = append(order, k)
		}
		count[k]++
	}
	if id, _, ok := hand.weaponInHand(t.Slot, s0); ok {
		if k := b.weaponKey(id); k != "" {
			return k, "held", order
		}
	}
	if len(order) > 0 {
		best := order[0]
		for _, k := range order {
			if count[k] > count[best] {
				best = k
			}
		}
		return best, "shotsInSpan", order
	}
	before, after := -1, -1
	for i, s := range b.doc.Shots {
		if !onFoot(s) || b.weaponKey(s.Weapon) == "" {
			continue
		}
		if float64(s.T) < s0 && (before < 0 || s.T > b.doc.Shots[before].T) {
			before = i
		}
		if float64(s.T) > s1 && (after < 0 || s.T < b.doc.Shots[after].T) {
			after = i
		}
	}
	if before >= 0 && !handEvent(b.doc.Shots[before].T+1, int(math.Ceil(s0))) {
		return b.weaponKey(b.doc.Shots[before].Weapon), "shotBefore", nil
	}
	if after >= 0 && !handEvent(int(math.Floor(s1)), b.doc.Shots[after].T) {
		return b.weaponKey(b.doc.Shots[after].Weapon), "shotAfter", nil
	}
	return "", "", nil
}
