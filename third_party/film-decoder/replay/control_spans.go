// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
package replay

// control_spans.go (LOCAL-CHANGE infinite-theater-3d) publishes two facts of a player's control entry,
// on foot, as spans: bit 3 of its flags and the main trigger bit of its first hand.
//
// `altMode` (bit 3) is CONFIRMED to be the weapon's alternate mode, left on: the Heatwave's vertical fan,
// the Hydra's lock-on. On 12 films it agrees with the fire record's own second-barrel flag on 250 of 251
// Heatwave shots and 613 of 626 Hydra shots. It keeps its value after a weapon swap, so a consumer reads
// it only while such a weapon is in hand.
//
// `trigger` says what is RECORDED. It is INFERRED to be a held charge (Plasma Pistol, Ravager) with the
// shot at the release; some spans have no shot, and ordinary guns leave no entry.
//
// A span opens at the first tick that has the bit and closes at the first that does not, or at the last
// entry read before a silence. It is cut to the published life that holds the control place, and the
// time in a vehicle is taken out: there bit 3 is the boost.

import (
	"cmp"
	"slices"

	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// The kinds of a [ControlSpan].
const (
	controlSpanAltMode = "altMode"
	controlSpanTrigger = "trigger"
)

// ControlSpan is one span of a raw control fact in one life.
type ControlSpan struct {
	// Slot names the Track, so a life, not a player (the slot moves at a respawn).
	Slot uint32 `json:"slot"`
	// Kind is `altMode` or `trigger`.
	Kind string `json:"kind"`
	// T0 and T1 bound the span on the axis of `Point.T`; Ms0 and Ms1 in milliseconds from the grid's
	// origin, the axis of `fullRate.t`.
	T0  int   `json:"t0"`
	T1  int   `json:"t1"`
	Ms0 int64 `json:"ms0"`
	Ms1 int64 `json:"ms1"`
}

// ControlSpanCoverage counts what the control view gave to `controlSpans[]`.
type ControlSpanCoverage struct {
	// Read: the control view was scanned and the control places are known. False makes an empty list
	// mean nothing.
	Read bool `json:"read"`
	// Recorded counts the spans read by kind, before they are put on lives; Published, after.
	Recorded  map[string]int `json:"recorded,omitempty"`
	Published map[string]int `json:"published,omitempty"`
}

// controlRun is one span of one control place, in film microseconds.
type controlRun struct {
	place    int
	kind     string
	from, to uint64
}

// controlRuns folds the changes (sorted by time) into spans per place and kind, in a total order.
func controlRuns(ch []types.ControlInputChange) []controlRun {
	type key struct {
		place int
		kind  string
	}
	var out []controlRun
	open := map[key]uint64{}
	set := func(k key, on bool, ts uint64) {
		from, held := open[k]
		switch {
		case on && !held:
			open[k] = ts
		case !on && held:
			out = append(out, controlRun{place: k.place, kind: k.kind, from: from, to: ts})
			delete(open, k)
		}
	}
	for _, c := range ch {
		set(key{c.Index, controlSpanAltMode}, !c.Unknown && c.Buttons&types.ControlFlag3 != 0, c.TimestampUS)
		set(key{c.Index, controlSpanTrigger}, !c.Unknown && c.Trigger, c.TimestampUS)
	}
	// Nothing stays open: the scan closes every known index with an unknown passage.
	slices.SortFunc(out, func(a, b controlRun) int {
		return cmp.Or(cmp.Compare(a.from, b.from), cmp.Compare(a.place, b.place), cmp.Compare(a.kind, b.kind))
	})
	return out
}

// poserLesPlagesDeControle publishes `controlSpans[]` and its coverage.
func (a *assemblage) poserLesPlagesDeControle() {
	cov := &ControlSpanCoverage{Read: a.opt.ControlInputStats.Scanned && a.places.cov.Read}
	a.doc.Coverage.ControlSpans = cov
	if !cov.Read {
		return
	}
	// The stance pass has its own counters: this pass must not add to them.
	p := a.contexteDesPostures(&ControlStanceCoverage{})
	runs := controlRuns(a.opt.ControlInputs)
	a.doc.ControlSpans = p.controlSpans(runs)
	for _, r := range runs {
		cov.Recorded = countKind(cov.Recorded, r.kind)
	}
	for _, s := range a.doc.ControlSpans {
		cov.Published = countKind(cov.Published, s.Kind)
	}
}

// countKind adds one to a count that is nil until its first entry.
func countKind(m map[string]int, kind string) map[string]int {
	if m == nil {
		m = map[string]int{}
	}
	m[kind]++
	return m
}

// controlSpans puts each run on the lives of the player who holds its place, on foot.
func (p *posturesDeControle) controlSpans(runs []controlRun) []ControlSpan {
	var out []ControlSpan
	for _, r := range runs {
		for ti := range p.tracks {
			out = append(out, p.controlSpansOfLife(r, ti)...)
		}
	}
	slices.SortStableFunc(out, func(a, b ControlSpan) int {
		return cmp.Or(cmp.Compare(a.Ms0, b.Ms0), cmp.Compare(a.Slot, b.Slot), cmp.Compare(a.Kind, b.Kind))
	})
	return out
}

// controlSpansOfLife cuts the run to the life `ti`, and takes the vehicle rides out of it.
func (p *posturesDeControle) controlSpansOfLife(r controlRun, ti int) []ControlSpan {
	c := p.cinematiqueDe(ti)
	if len(c.t) == 0 || r.to <= p.horloge.origin {
		return nil
	}
	from, to := max(p.ms(max(r.from, p.horloge.origin)), c.t[0]), min(p.ms(r.to), c.fin())
	if to <= from || !p.placeHeldBy(r.place, ti, from) {
		return nil
	}
	rides := slices.Clone(p.montees[p.tracks[ti].Slot])
	slices.SortFunc(rides, func(a, b [2]int) int { return cmp.Compare(a[0], b[0]) })
	frameMS := func(fr int) int64 { return int64(fr) * int64(p.horloge.step) / fullRateTimeUnitUS } //nolint:gosec // grid step
	var out []ControlSpan
	add := func(a, b int64) {
		// An occupant whose ride was not read sends no biped position: the span is not on foot.
		if b > a && c.presDe(a, presencePositionMS) {
			out = append(out, ControlSpan{Slot: p.tracks[ti].Slot, Kind: r.kind, T0: p.frameDeMs(a, ti),
				T1: p.frameDeMs(b, ti), Ms0: a, Ms1: b})
		}
	}
	for _, m := range rides {
		in, off := frameMS(m[0]), frameMS(m[1]+1)
		if off <= from || in >= to {
			continue
		}
		add(from, in)
		from = off
	}
	add(from, to)
	return out
}

// placeHeldBy says whether the player of the life `ti` holds the control place at `ms`: by the places
// read from the shots, else by the roster seat, the rule of [posturesDeControle.commandeDe].
func (p *posturesDeControle) placeHeldBy(place, ti int, ms int64) bool {
	ts := p.horloge.origin + uint64(ms)*fullRateTimeUnitUS //nolint:gosec // ms >= 0
	pi, ok := p.occ.indexA(p.tracks[ti].Slot, int64(ts))   //nolint:gosec // film clock
	if !ok {
		return false
	}
	fr := p.horloge.frame(ts)
	held, ok := p.places.placeDe(pi, fr)
	if !ok {
		held, ok = p.sieges.placeDe(pi, fr)
	}
	return ok && held == place
}
