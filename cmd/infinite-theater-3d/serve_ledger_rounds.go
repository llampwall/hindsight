// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_ledger_rounds.go — kind `round`: where each round ends and where the match ends, by the
// viewer's own rules ported line for line.
//
// ROUND ENDS (type `end`): the viewer's round break is `roundTransitions(scoreTimelineOf(doc))`
// (web `model/roundsLogic.ts`). `scoreTimelineOf` (web `lib/replay/scoreTimeline.ts`) gives the
// score layer only when the film clock is trusted (`filmClockTrusted`: NOT
// coverage.originResolved === false with no originMs). `orderedRounds` gathers, per round number
// of every team's `rounds[]`, the first and last point frame (rounds with no points do not exist);
// `roundTransitions` gives one break per round after the first, at the previous round's LAST
// point, with `endedIndex` the 1-based rank of the round that ended. The last round gives none:
// its end is the match end. No computation beyond that min/max: the round end IS the frame where
// the film's per-round score series stops (see roundsLogic.ts's header for the measurement).
//
// MATCH END (type `match`): the end screen shows at `playWindow.endFrame` (web
// `export/exportOverlayPanels.ts`, `useReplayPlayback`'s end bound), from `replayWindow` (web
// `model/replayWindow.ts`): the header's `t0_ms + playable_duration_seconds x 1000 - originMs`,
// capped at the film's last frame, on the frame grid rounded; none without an established clock
// (`matchClock`: originMs, frameIntervalMs, two frames), without a playable duration, or when the
// window's end is not after its start (start: `t0FilmMs ?? t0_ms`, minus originMs, floored at 0).
//
// The shared fixture testdata/round_transitions.json pins both sides: this file's test and
// roundsLogic.test.ts assert the same round-end frames from the same document fragment.

import (
	"fmt"
	"math"
	"sort"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

// A round or match end comes last in its frame: after the score step that closes the round.
func init() { ledgerKindRank["round"] = 50 }

// ledgerRoundEnd is one round break: the round that ended (1-based, the HUD's `endedIndex`),
// the film's round number, and the ended round's first and last point frames.
type ledgerRoundEnd struct {
	Index, Round, Start, End int
}

// filmClockTrusted is the web's filmClockTrusted: the score layer's clock is usable unless the
// producer refused the origin (coverage.originResolved false) and none is published.
func filmClockTrusted(doc *replay.ReplayDocument) bool {
	return !(doc.Coverage != nil && !doc.Coverage.OriginResolved && doc.OriginMs == nil)
}

// roundEnds is the web's roundTransitions(scoreTimelineOf(doc)), with each ended round's start.
func roundEnds(doc *replay.ReplayDocument) []ledgerRoundEnd {
	if !filmClockTrusted(doc) || doc.ScoreTimeline == nil {
		return nil
	}
	type span struct{ start, last int }
	byRound := map[int]*span{}
	for _, team := range doc.ScoreTimeline.Teams {
		for _, r := range team.Rounds {
			if len(r.Points) == 0 {
				continue
			}
			first, last := r.Points[0].T, r.Points[len(r.Points)-1].T
			if cur, ok := byRound[r.Round]; ok {
				cur.start = min(cur.start, first)
				cur.last = max(cur.last, last)
			} else {
				byRound[r.Round] = &span{first, last}
			}
		}
	}
	nums := make([]int, 0, len(byRound))
	for n := range byRound {
		nums = append(nums, n)
	}
	sort.Ints(nums)
	var out []ledgerRoundEnd
	for i := 1; i < len(nums); i++ {
		prev := byRound[nums[i-1]]
		out = append(out, ledgerRoundEnd{Index: i, Round: nums[i-1], Start: prev.start, End: prev.last})
	}
	return out
}

// matchEndFrame is the web's replayWindow(doc, header).endFrame, ok false when the window is not
// established. `t0` is the header's t0_ms, `playableS` its playable_duration_seconds (nil: none).
func matchEndFrame(doc *replay.ReplayDocument, t0 int64, playableS *float64) (frame int, endMs float64, ok bool) {
	interval := doc.FrameIntervalMS
	if doc.OriginMs == nil || interval <= 0 || doc.FrameCount <= 1 || playableS == nil {
		return 0, 0, false
	}
	origin := float64(*doc.OriginMs)
	lastFrame := doc.FrameCount - 1
	frameOf := func(ms float64) int {
		f := int(math.Max(0, math.Round(ms/float64(interval))))
		return min(max(f, 0), lastFrame)
	}
	startT0 := float64(t0)
	if doc.T0FilmMs != nil {
		startT0 = float64(*doc.T0FilmMs)
	}
	startMs := math.Max(0, startT0-origin)
	endMs = math.Min(float64(t0)+*playableS*1000-origin, float64(lastFrame*interval))
	start, end := frameOf(startMs), frameOf(endMs)
	if end <= start {
		return 0, 0, false
	}
	return end, endMs, true
}

// rounds lists kind `round`: `round/end/<i>` at each round break (facts: round, the 1-based
// round that ended; filmRound, its 0-based number in the score layer; startFrame/startMs, its
// first point), and `round/match` at the match end (facts: declaredEndMs, the window's end before
// it is put on the frame grid).
func (b *ledgerBuilder) rounds() {
	for i, r := range roundEnds(b.doc) {
		facts := map[string]any{"round": r.Index, "filmRound": r.Round, "startFrame": r.Start, "startMs": b.frameMs(r.Start)}
		b.add(fmt.Sprintf("round/end/%d", i), "round", r.End, nil, nil, "", facts).Type = "end"
	}
	if frame, endMs, ok := matchEndFrame(b.doc, b.headerT0, b.playableS); ok {
		b.add("round/match", "round", frame, nil, nil, "", map[string]any{"declaredEndMs": int64(math.Round(endMs))}).Type = "match"
	}
}
