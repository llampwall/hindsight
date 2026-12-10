// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package build

// kill_causes.go: the cause of each kill, rebuilt for a host that holds the killsource decode
// and the published replay document but not the film's death feed. The decoder publishes the
// same causes in the document (replay.KillCause, built by killRefs); this resolution gives the
// host the same values from the roster names alone, so it can decode the film once.

import (
	"strconv"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

// KillCause is the cause of one kill: the nature of the fatal damage source and its damage
// modifier, read in the victim's dead state. It has the fields a host's own document type
// carries (no Source), so a host converts it field for field.
type KillCause struct {
	// FeedMs is the instant of the kill on the kill feed's clock.
	FeedMs int `json:"feedMs"`
	// Killer is the credited player's xuid, or a bot's `bid(N.0)`; Victim the victim's, empty
	// when the film does not name one.
	Killer string `json:"killer"`
	Victim string `json:"victim,omitempty"`
	// Class is the source's nature as a stable identifier (`weapon`, `melee`, `grenade`, ...).
	Class string `json:"class"`
	// Category is the damage modifier under its engine name; empty when it is `None`.
	Category string `json:"category,omitempty"`
}

// KillCausesOfDocument resolves the kill causes from the killsource decode and the published
// document: a gamertag of a kill line resolves to an xuid through the document's roster (the
// name the film writes beside each human's xuid), and a bot through the decode's own roster.
// A name two xuids share enters no index, as in the death feed. The values are those killRefs
// puts in the document. Without a decode, or with the line-by-line gate closed, there are none.
func KillCausesOfDocument(res *decfilm.Result, doc replay.ReplayDocument) []KillCause {
	if res == nil || !res.LineByLinePublishable() {
		return nil
	}
	byGamertag := rosterXUIDIndex(doc.Roster)
	bots := botBids(res)
	var out []KillCause
	for _, k := range res.Kills {
		killer, human := byGamertag[k.Feed.Killer]
		cause := KillCause{FeedMs: k.TimeMS, Class: string(k.Source.Class), Category: categoryOf(k.Source.Category)}
		if human {
			cause.Killer = formatXUID(killer)
		} else if bid, isBot := bots[k.Feed.Killer]; isBot {
			cause.Killer = bid
		} else {
			continue
		}
		if victim, ok := byGamertag[k.Victim]; ok {
			cause.Victim = formatXUID(victim)
		} else {
			cause.Victim = bots[k.Victim]
		}
		out = append(out, cause)
	}
	return out
}

// rosterXUIDIndex builds the gamertag -> xuid table from the document's roster, with
// gamertagXUIDIndex's rules: a name seen under two xuids enters no table, and an entry without
// a name or an xuid (a bot) is skipped.
func rosterXUIDIndex(roster []replay.RosterEntry) map[string]uint64 {
	out := make(map[string]uint64, len(roster))
	ambiguous := map[string]bool{}
	for _, e := range roster {
		if e.Name == "" || e.XUID == "" || ambiguous[e.Name] {
			continue
		}
		xuid, err := strconv.ParseUint(e.XUID, 10, 64)
		if err != nil {
			continue
		}
		if first, seen := out[e.Name]; seen && first != xuid {
			ambiguous[e.Name] = true
			delete(out, e.Name)
			continue
		}
		out[e.Name] = xuid
	}
	return out
}
