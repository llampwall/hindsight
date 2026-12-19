package signaux

import "testing"

// roundclock_test.go — synthetic payloads for [rtMatch] and [rtPlausible], built bit-for-bit in
// the same MSB-first layout [rtMatch] reads (header, sparse list, then i5/i6's own timer
// fields): a running tick, a stopped tick, an i6 (overtime) record, a payload carrying no
// record, and the plausibility gate [ScanRoundClock] applies to drop a chance header match.

// rtWriteBits sets the n low bits of v starting at bit `pos` of buf, MSB first (bit 0 is the
// top bit of buf[0]) — the same convention source.BitsTronques reads.
func rtWriteBits(buf []byte, pos, n int, v uint64) {
	for i := 0; i < n; i++ {
		bit := (v >> uint(n-1-i)) & 1
		byteIdx := (pos + i) / 8
		bitIdx := uint(7 - (pos+i)%8)
		if bit == 1 {
			buf[byteIdx] |= 1 << bitIdx
		}
	}
}

// rtBuildRecord writes one engine delta record at bit 0 of a fresh buffer: the header (slot,
// generation 1/selector 0), a one-component sparse list naming `compIdx` (5 or 6), then its
// timer (quantized limit/remaining `qa`/`qb`, rate `tail`). Mirrors the layout rtMatch expects.
func rtBuildRecord(slot uint64, compIdx int, qa, qb uint64, tail uint64) []byte {
	buf := make([]byte, 8)
	p := 0
	rtWriteBits(buf, p, 1, 1)
	p += 1
	rtWriteBits(buf, p, rtIDBits, slot)
	p += rtIDBits
	rtWriteBits(buf, p, rtGenBits, rtGenValue)
	p += rtGenBits
	rtWriteBits(buf, p, 1, 0) // sparse gate
	p++
	rtWriteBits(buf, p, 3, 1) // one component
	p += 3
	rtWriteBits(buf, p, rtCompIndexBits, uint64(compIdx))
	p += rtCompIndexBits
	rtWriteBits(buf, p, rtTimerBits, qa)
	p += rtTimerBits
	rtWriteBits(buf, p, rtTimerBits, qb)
	p += rtTimerBits
	rtWriteBits(buf, p, rtTailBits, tail)
	return buf
}

// TestRtMatchRunningThenStopped: the round timer (i5) at two ticks, q 547 (the 300 s Oddball/KOTH
// limit, CONFIRMED by the film corpus) running then stopped one step later.
func TestRtMatchRunningThenStopped(t *testing.T) {
	running := rtBuildRecord(2, 5, 547, 547, 6)
	rec, ok := rtMatch(running, 0, rtMaxSlot, 0, false)
	if !ok {
		t.Fatalf("running tick: header not recognized")
	}
	if rec.Timer == nil {
		t.Fatalf("running tick: Timer not decoded")
	}
	if rec.Timer.Tail != 6 {
		t.Errorf("running tick: tail = %d, want 6 (running)", rec.Timer.Tail)
	}
	if got := rtDequant(547); got < 300.0 || got > 300.5 {
		t.Fatalf("rtDequant(547) = %v, want ~300.21 (sanity check on the test's own fixture)", got)
	}
	if rec.Timer.A != rtDequant(547) || rec.Timer.B != rtDequant(547) {
		t.Errorf("running tick: A=%v B=%v, want both %v", rec.Timer.A, rec.Timer.B, rtDequant(547))
	}

	stopped := rtBuildRecord(2, 5, 547, 546, 1)
	rec, ok = rtMatch(stopped, 0, rtMaxSlot, 0, false)
	if !ok {
		t.Fatalf("stopped tick: header not recognized")
	}
	if rec.Timer == nil || rec.Timer.Tail != 1 {
		t.Fatalf("stopped tick: Timer = %+v, want tail 1 (stopped)", rec.Timer)
	}
	if rec.Timer.B >= rec.Timer.A {
		t.Errorf("stopped tick: B %v should be under A %v (remaining counted down one step)", rec.Timer.B, rec.Timer.A)
	}
}

// TestRtMatchOvertime: i6 (game-engine-sudden-death-time-left-component), same reader, same
// shape, decoded into RoundClockRecord.Overtime rather than .Timer.
func TestRtMatchOvertime(t *testing.T) {
	payload := rtBuildRecord(2, 6, 110, 110, 6) // q 110 ~ 60 s, the Oddball overtime limit
	rec, ok := rtMatch(payload, 0, rtMaxSlot, 0, false)
	if !ok {
		t.Fatalf("overtime record: header not recognized")
	}
	if rec.Timer != nil {
		t.Errorf("overtime record: Timer should be nil, got %+v", rec.Timer)
	}
	if rec.Overtime == nil {
		t.Fatalf("overtime record: Overtime not decoded")
	}
	if want := rtDequant(110); rec.Overtime.A != want || rec.Overtime.B != want {
		t.Errorf("overtime record: A=%v B=%v, want both %v", rec.Overtime.A, rec.Overtime.B, want)
	}
}

// TestRtMatchNoRecord: an all-zero payload carries no delta record at all (the presence bit is
// never 1), so every bit position must fail to match.
func TestRtMatchNoRecord(t *testing.T) {
	payload := make([]byte, 16)
	for p := 0; p+1 <= len(payload)*8; p++ {
		if _, ok := rtMatch(payload, p, rtMaxSlot, 0, false); ok {
			t.Fatalf("bit %d matched on an all-zero payload, want no match anywhere", p)
		}
	}
}

// TestRtPlausibleRejectsOutOfRange: [ScanRoundClock]'s plausibility gate — a limit above an hour,
// or a remaining time above the limit, is a chance header match, not a real round clock.
func TestRtPlausibleRejectsOutOfRange(t *testing.T) {
	if !rtPlausible(nil) {
		t.Errorf("nil timer should be plausible (absent)")
	}
	if !rtPlausible(&RoundTimerValue{A: 300, B: 150}) {
		t.Errorf("a normal in-range timer should be plausible")
	}
	if rtPlausible(&RoundTimerValue{A: 4000, B: 10}) {
		t.Errorf("a limit above an hour (4000 s) should be rejected")
	}
	if rtPlausible(&RoundTimerValue{A: 300, B: 400}) {
		t.Errorf("remaining above the limit should be rejected")
	}
}
