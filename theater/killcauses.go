// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package theater

import (
	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/JGtm/halo-infinite-film-decoder/replay"

	"github.com/llampwall/infinite-theater-3d/internal/build"
)

// KillCause is the cause of one kill: the nature of the fatal damage source (Class) and its
// damage modifier (Category), dated on the kill feed's clock (FeedMs). Killer and Victim are xuids,
// or a bot's `bid(N.0)`; Victim is empty when the film names none.
type KillCause = build.KillCause

// KillCauses resolves the kill causes of a match from the killsource decode the host already
// ran and the replay document it holds, without decoding the film again. A kill line names its
// players by gamertag; the document's roster gives their xuid. It returns nothing when there is
// no decode or the decoder's line-by-line gate is closed.
func KillCauses(res *decfilm.Result, doc replay.ReplayDocument) []KillCause {
	return build.KillCausesOfDocument(res, doc)
}
