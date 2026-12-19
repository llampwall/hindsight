// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
package replay

import (
	"context"
	"log/slog"
	"math"

	"github.com/JGtm/halo-infinite-film-decoder/internal/grammar/signaux"
	"github.com/JGtm/halo-infinite-film-decoder/internal/source"
)

// build_round_clock.go — LOCAL-CHANGE (infinite-theater-3d): wires signaux.ScanRoundClock's
// production records into the round clock layer (document_round_clock.go). The scanner is the
// only production reader of the game engine entity's round timer; this file only converts its
// film-ms records onto the document's frame grid, the same conversion replayScoreClock /
// scoreClock.frameOf already does for the score curve.

// AttachRoundClock reads the round clock straight from the film and lays it on the document
// already built. Call after BuildFromFilm/BuildFromPositions, once doc.FrameIntervalMS,
// doc.FrameCount and doc.OriginMs are set — the same precondition AttachScoreTimeline has.
func AttachRoundClock(ctx context.Context, doc *ReplayDocument, film *source.Film, matchID string) {
	c := replayScoreClock(ctx, doc, doc.FrameIntervalMS, matchID, slog.LevelInfo)
	reading := signaux.ScanRoundClock(film)
	var roundSamples, overtimeSamples []RoundClockSample
	for _, r := range reading.Records {
		t, ok := c.frameOf(r.TimeMS)
		if !ok {
			continue
		}
		if r.Timer != nil {
			roundSamples = append(roundSamples, RoundClockSample{
				T: t, RemainingS: rtRoundSeconds(r.Timer.B), LimitS: rtRoundSeconds(r.Timer.A), Rate: int(r.Timer.Tail),
			})
		}
		if r.Overtime != nil {
			overtimeSamples = append(overtimeSamples, RoundClockSample{
				T: t, RemainingS: rtRoundSeconds(r.Overtime.B), LimitS: rtRoundSeconds(r.Overtime.A), Rate: int(r.Overtime.Tail),
			})
		}
	}
	doc.RoundClock = BuildRoundClock(roundSamples, overtimeSamples)
	if reading.Dropped > 0 {
		slog.InfoContext(ctx, "replay: round clock header matches dropped (timer out of range)",
			"match_id", matchID, "dropped", reading.Dropped, "slot", reading.Slot)
	}
}

// rtRoundSeconds rounds a dequantized round-timer field to the nearest whole second (the
// document's RoundClockPoint fields are whole seconds; the component's own quantization step is
// 0.549 s, so the nearest integer is the intended value, not a loss of precision).
func rtRoundSeconds(v float64) int {
	return int(math.Round(v))
}
