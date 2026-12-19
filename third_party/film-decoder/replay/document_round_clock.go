// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
package replay

// document_round_clock.go — the round clock as the film replicates it, published as the
// smallest series that still lets a client draw a running HUD clock: one change point whenever
// remaining, limit or rate changes.
//
// SOURCE, ALREADY DECODED, PUBLISHED HERE FOR THE FIRST TIME. The game engine entity (ti=0)
// replicates `game-engine-round-timer-component` (i5): two R(16) reals dequantized on
// [0, 36000] (0.549 s per step) plus an R(5) tail. The vendored decoder already reads these
// bits and drops them (internal/grammar/vitality.go:174 decodeGameEngineRoundTimer, captured by
// consumeByNameCapturing/CompResult.RoundTimerOf, internal/grammar/capture.go:59-60 and :97-100).
// This file only republishes a value the decoder already decodes; it reads no new bits. The
// overtime clock (i6, game-engine-sudden-death-time-left-component) is the same shape and reuses
// the same fold, keyed under its own name.
//
// RATE IS PUBLISHED RAW (the R(5) tail): 1 is stopped, 6 is running at 1.0x; other codes are
// other speeds (a table at exe 0x143ce6fa8, per the Library's filmclock.go) that this layer does
// not interpret — the client decides how to show them.

// RoundClockPoint is one change point of a round-clock-shaped component: a frame where
// remaining, limit or rate differs from the previous published point.
type RoundClockPoint struct {
	// T is the document frame (same axis as Point.T).
	T int `json:"t"`
	// RemainingS is the whole-second remaining time (component field B, dequantized).
	RemainingS int `json:"remainingS"`
	// LimitS is the round's time limit in whole seconds (component field A, dequantized).
	LimitS int `json:"limitS"`
	// Rate is the raw R(5) tail code: 1 stopped, 6 running at 1.0x, other codes other speeds
	// (not interpreted here — see the file header).
	Rate int `json:"rate"`
}

// RoundClock is the round clock layer: the round timer's own series, published straight from
// the film's replicated component, never reconstructed from objective carries or any other
// derived signal.
type RoundClock struct {
	// Points is game-engine-round-timer-component's (i5) change points.
	Points []RoundClockPoint `json:"points,omitempty"`
	// Overtime is game-engine-sudden-death-time-left-component's (i6) change points, same shape
	// and encoding. Absent when the caller has not provided overtime samples.
	Overtime []RoundClockPoint `json:"overtime,omitempty"`
}

// RoundClockSample is one record read of a round-clock-shaped component at a document frame —
// the input buildRoundClockSeries folds into change points. The caller supplies one sample per
// record the film carries the component on (every record where it is present), not only the
// frames where it changes: filtering to changes is this layer's job, so a caller does not need
// to track the last-published value itself.
type RoundClockSample struct {
	T int
	// RemainingS and LimitS are already-dequantized whole seconds (the caller rounds the
	// R(16) DequantEndpoint reals — RoundTimer.B and RoundTimer.A, or the sudden-death
	// component's equivalent fields, which share the same reader).
	RemainingS int
	LimitS     int
	// Rate is the raw R(5) tail.
	Rate int
}

// buildRoundClockSeries folds samples (one per record read, non-decreasing T) into change
// points: the first sample, and every later sample whose RemainingS, LimitS or Rate differs
// from the last published point. Empty input returns nil (omitempty keeps the series off the
// document).
func buildRoundClockSeries(samples []RoundClockSample) []RoundClockPoint {
	var out []RoundClockPoint
	for _, s := range samples {
		point := RoundClockPoint{T: s.T, RemainingS: s.RemainingS, LimitS: s.LimitS, Rate: s.Rate}
		if len(out) == 0 {
			out = append(out, point)
			continue
		}
		last := out[len(out)-1]
		if point.RemainingS != last.RemainingS || point.LimitS != last.LimitS || point.Rate != last.Rate {
			out = append(out, point)
		}
	}
	return out
}

// BuildRoundClock assembles the round clock layer from the round timer's samples and, when the
// caller has them, the overtime clock's. Returns nil (omitempty at the document root) when
// roundSamples is empty: a film without the component publishes nothing.
func BuildRoundClock(roundSamples, overtimeSamples []RoundClockSample) *RoundClock {
	if len(roundSamples) == 0 {
		return nil
	}
	return &RoundClock{
		Points:   buildRoundClockSeries(roundSamples),
		Overtime: buildRoundClockSeries(overtimeSamples),
	}
}
