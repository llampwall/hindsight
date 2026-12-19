package signaux

import (
	"cmp"
	"slices"

	"github.com/JGtm/halo-infinite-film-decoder/internal/source"
)

// roundclock.go — LOCAL-CHANGE (infinite-theater-3d): the round clock as the game engine entity
// replicates it, read as production code (never a scratch probe).
//
// This is a production port of the Library's `cmd/libtool/filmclock.go`, whose record shape is
// CONFIRMED (`docs/research/lan-film-format.md`, "The round clock in the film"): the game engine
// entity (archetype 0 or 2 of `chunk_00`, generation 1 in every stored film) replicates
// `game-engine-round-timer-component` (i5) and, on the same entity,
// `game-engine-sudden-death-time-left-component` (i6) — same reader, same shape. The vendored
// decoder already reads these bits and drops them (`vitality.go` decodeGameEngineRoundTimer,
// captured by capture.go but published nowhere); no production walk visits this archetype's
// entity otherwise (the full archetype traversal in `traverse.go` runs only for the killsource
// layer and tests), so this file re-derives the same record directly from the delta payload, the
// way [scanFrameForRecords] re-derives a statborg entity record: the header's measured
// constraints are enough to anchor it, no chain traversal needed.
//
// THE HEADER IS THE SAME GRAMMAR AS THE STATBORG ENTITY RECORD ([matchRecordHeader]): a 1-bit
// DELTA marker, a 14-bit identifier field (the 13-bit true identifier plus the 1-bit
// "base state selector", folded together exactly as [statIDBits] folds it, because the selector
// is 0 in every measured record), a 2-bit generation field fixed at [rtGenValue] (generation 1,
// selector 0 — CONFIRMED: "generation 1 in every stored film"), then the sparse component list
// (gate 0: 1 bit + 3-bit count + count x 6-bit ascending indices; the dense gate-1 form is not
// needed here, since a round-timer record never changes more than a handful of components).
//
// ONLY i5 and i6 ARE DECODED. Every other index in the mask (i0..i4, i7, i8) is skipped with its
// own known width (the same widths [decodeComponentsAvecArret]'s neighbor, `vitality.go`'s
// archetype-0 reader, consumes) so the cursor still lands correctly on i5/i6 when one of those
// indices precedes it in the same record; an index this layer does not know the width of (never
// observed in the stored films) stops the record, exactly as [decodeComponentsAvecArret] stops at
// an unhandled index.
const (
	rtIDBits  = statIDBits  // 14: 13-bit identifier + the folded base-state selector bit (0 measured)
	rtGenBits = statGenBits // 2
	// rtGenValue: generation 1, selector 0 — the SAME fixed value [statGenValue] calibrates for
	// the statborg entity record, reused here because the game engine entity's generation is
	// CONFIRMED 1 in every stored film.
	rtGenValue = statGenValue

	rtCompIndexBits = statCompIndexBits // 6
	rtMaxComp       = 26                // archetype 0 has 27 components (indices 0..26)
	rtMaxCompPerRecord = 9              // i0..i8, the highest index this layer ever needs to skip past
	rtMaxSlot       = 63                // R(13) identifier range

	rtTimerBits = 16
	rtTailBits  = 5
	rtMax       = 36000.0 // DequantEndpoint max (exe 0x143cd8a84)
)

// RoundTimerValue is one dequantized reading of a round-timer-shaped component (i5 or i6): two
// R(16) reals on [0, 36000] (endpoint exact, 0.549 s per step) plus the R(5) rate tail (1
// stopped, 6 running at 1.0x; other codes other speeds, not interpreted here).
type RoundTimerValue struct {
	A, B   float64
	QA, QB uint16
	Tail   uint8
}

// RoundClockRecord is one engine delta record that carries i5 (Timer), i6 (Overtime), or both,
// with its film time in milliseconds and the record's own slot/generation (for the census that
// [ScanRoundClock] uses to find the entity).
type RoundClockRecord struct {
	TimeMS   int
	Slot     uint32
	Gen      uint32
	Timer    *RoundTimerValue
	Overtime *RoundTimerValue
}

// rtDequant mirrors the Library's `fcDequant`: DequantEndpoint(q, 0, 36000, 16, endpointExact).
func rtDequant(q uint64) float64 {
	levels := uint64(1) << rtTimerBits
	switch q {
	case 0:
		return 0
	case levels - 1:
		return rtMax
	}
	step := float64(float32(rtMax) / float32(levels-2))
	return float64(q-1)*step + step*0.5
}

// rtPlausible mirrors the Library's `fcPlausible`: an absent timer, or a limit up to an hour with
// the remaining time at or under it (rejects a chance header match inside unrelated bits).
func rtPlausible(t *RoundTimerValue) bool {
	return t == nil || (t.A <= 3600 && t.B <= t.A+1)
}

// rtMatch tests the engine delta record header at bit p and, when it anchors (mirrors the
// Library's `fcMatch`), decodes i5/i6 while skipping every other index's known width. maxSlot
// bounds the identifier field; when haveWant, only `want` is accepted (the second pass, once the
// entity's slot is known).
func rtMatch(pay []byte, p int, maxSlot uint32, want uint32, haveWant bool) (RoundClockRecord, bool) {
	total := len(pay) * 8
	get := func(at, n int) (uint64, bool) {
		if at < 0 || n < 0 || at+n > total {
			return 0, false
		}
		return source.BitsTronques(pay, at, n), true
	}
	if v, ok := get(p, 1); !ok || v != 1 {
		return RoundClockRecord{}, false
	}
	slot, ok := get(p+1, rtIDBits)
	if !ok || slot > uint64(maxSlot) || (haveWant && uint32(slot) != want) {
		return RoundClockRecord{}, false
	}
	gen, ok := get(p+1+rtIDBits, rtGenBits)
	if !ok || gen != rtGenValue {
		return RoundClockRecord{}, false
	}
	m := p + 1 + rtIDBits + rtGenBits
	if v, ok := get(m, 1); !ok || v != 0 { // sparse list gate (the dense form is not read here)
		return RoundClockRecord{}, false
	}
	m++
	n64, ok := get(m, 3)
	n := int(n64)
	if !ok || n < 1 || n > rtMaxCompPerRecord {
		return RoundClockRecord{}, false
	}
	m += 3
	idx := make([]int, 0, n)
	prev := -1
	for i := 0; i < n; i++ {
		v, ok := get(m, rtCompIndexBits)
		if !ok || int(v) <= prev || int(v) > rtMaxComp {
			return RoundClockRecord{}, false
		}
		prev = int(v)
		idx = append(idx, int(v))
		m += rtCompIndexBits
	}
	has56 := false
	for _, v := range idx {
		if v == 5 || v == 6 {
			has56 = true
		}
	}
	if !has56 {
		return RoundClockRecord{}, false
	}
	rec := RoundClockRecord{Slot: uint32(slot), Gen: uint32(gen)}
	bad := false
	rd := func(n int) uint64 {
		v, ok := get(m, n)
		if !ok {
			bad = true
		}
		m += n
		return v
	}
	timer := func() *RoundTimerValue {
		a, b := rd(rtTimerBits), rd(rtTimerBits)
		tail := rd(rtTailBits)
		return &RoundTimerValue{A: rtDequant(a), B: rtDequant(b), QA: uint16(a), QB: uint16(b), Tail: uint8(tail)}
	}
	for _, v := range idx {
		switch v {
		case 0: // i0 team mapping: R8 R9 R9 R8 mask(R8) R8 + up to 8 x R4
			rd(8)
			rd(9)
			rd(9)
			mask := rd(8)
			rd(8)
			rd(8)
			for i := 0; i < 8; i++ {
				if mask>>uint(i)&1 != 0 {
					rd(4)
				}
			}
		case 1: // i1 shared team lives: 8 x R8
			rd(64)
		case 2: // i2 current state
			rd(3)
		case 3: // i3 game finished
			rd(1)
		case 4: // i4 current round
			if rd(1) == 0 {
				rd(5)
			}
		case 5:
			rec.Timer = timer()
		case 6:
			rec.Overtime = timer()
		case 7: // i7 grace period: same reader as i5/i6, not published here
			timer()
		case 8: // i8 round condition flags
			rd(10)
		default:
			// An index this layer has no reader for (never observed carrying i5/i6 alongside it
			// in the stored films): stop, as the companion statborg reader does at an unhandled
			// component — the cursor cannot be trusted past this point.
			return rec, rec.Timer != nil || rec.Overtime != nil
		}
		if bad {
			return RoundClockRecord{}, false
		}
	}
	return rec, true
}

// RoundClockReading is what [ScanRoundClock] renders for a film: the round timer's own records,
// time-ordered, plus a census (gated behind Census) for diagnosis.
type RoundClockReading struct {
	// Records are the matched records of the entity's own slot and generation, time-ordered,
	// with implausible timer reads dropped.
	Records []RoundClockRecord
	// Slot is the entity's record-header slot, found by census (the commonest slot whose
	// plausible-timer vote wins, mirroring the Library's `fcReadFilm`).
	Slot uint32
	// Dropped counts header matches of the entity's slot whose timer read failed [rtPlausible].
	Dropped int
}

// ScanRoundClock walks every FRAME packet of a film already loaded and renders the round timer's
// (and, where present, the overtime clock's) records, mirroring the Library's `fcReadFilm`: a
// one-bit-step header scan per payload (so a chance match of another slot cannot swallow the
// start of a real one), a census to find the entity's slot (the commonest slot among matches
// whose timer plausibly looks like a round clock), then a second pass keeping only that slot's
// plausible records.
func ScanRoundClock(film *source.Film) RoundClockReading {
	var out RoundClockReading
	if film == nil {
		return out
	}
	var all []RoundClockRecord
	for _, c := range manifestChunks(film) {
		frames := framesOf(film, c.pos)
		if len(frames) == 0 {
			continue
		}
		base := frames[0].TS
		for _, f := range frames {
			tMS := c.meta.StartMS + int((f.TS-base)/1000)
			pay := f.Payload
			total := len(pay) * 8
			for p := 0; p+1 <= total; p++ {
				r, ok := rtMatch(pay, p, rtMaxSlot, 0, false)
				if !ok {
					continue
				}
				r.TimeMS = tMS
				all = append(all, r)
			}
		}
	}
	// Census: the commonest slot among plausible-timer votes (a chance match of another slot
	// fails [rtPlausible] far more often than the real entity does).
	bySlot := map[uint32]int{}
	for _, r := range all {
		if rtPlausible(r.Timer) && rtPlausible(r.Overtime) {
			bySlot[r.Slot]++
		}
	}
	best, n := uint32(0), -1
	for s, c := range bySlot {
		if c > n || (c == n && s < best) {
			best, n = s, c
		}
	}
	out.Slot = best
	for _, r := range all {
		if r.Slot != out.Slot {
			continue
		}
		if !rtPlausible(r.Timer) || !rtPlausible(r.Overtime) {
			out.Dropped++
			continue
		}
		out.Records = append(out.Records, r)
	}
	slices.SortStableFunc(out.Records, func(a, b RoundClockRecord) int {
		return cmp.Compare(a.TimeMS, b.TimeMS)
	})
	return out
}
