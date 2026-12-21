// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_decode_status.go — GET /api/matches/{id}/decode: where a match's document decode stands,
// so a caller waiting on a ledger ask (or an open) that re-decodes the film can say what it is
// waiting on instead of sitting silent for minutes. A read only: it never starts a decode (the
// ledger and the open do, through waitForRecode, serve.go).
//
// The answer is the re-code job's own snapshot (recode:<id> on the build runner, the same one
// the viewer's Optimizing assets banner reads through GET /api/builds) plus the stored
// document's revision against the decoder's:
//
//	{ matchId, state, docRevision, revision, pct, step, startedAt, elapsedMs, queuePosition, error }
//
// state is one of:
//   - current   the stored document records the decoder's revision: a ledger ask answers at once;
//   - outdated  it records an older revision (docRevision < revision) and no job runs yet: the
//     next ledger ask or open re-decodes it;
//   - undecoded no document is stored but the film is: the next ask decodes it;
//   - queued / decoding  the re-code job is waiting or running (pct 0..1 and step from its
//     reporter, startedAt and elapsedMs once it started);
//   - failed    this process already failed the re-code (error says why); the stored document,
//     if any, is served as-is;
//   - none      neither a document nor a film: nothing can be decoded.

import (
	"net/http"
	"os"
	"time"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// decodeStatus is the route's answer.
type decodeStatus struct {
	MatchID       string  `json:"matchId"`
	State         string  `json:"state"`
	DocRevision   int     `json:"docRevision,omitempty"` // the stored document's schemaVersion (0: none)
	Revision      int     `json:"revision"`              // the decoder's (replay.SchemaVersion)
	Pct           float64 `json:"pct"`
	Step          string  `json:"step,omitempty"`
	StartedAt     string  `json:"startedAt,omitempty"`
	ElapsedMs     int64   `json:"elapsedMs,omitempty"`
	QueuePosition int     `json:"queuePosition,omitempty"`
	Error         string  `json:"error,omitempty"`
}

// decodeStatusOf reads the stored document's revision and the re-code job's snapshot (jobs nil:
// no build runner, so no job can run).
func decodeStatusOf(root *store.Root, jobs *meshjobs.Runner, id string) decodeStatus {
	s := decodeStatus{MatchID: id, Revision: replay.SchemaVersion}
	sv, hasDoc := storedReplaySchemaVersion(root, id)
	if hasDoc {
		s.DocRevision = sv
	}
	if jobs != nil {
		snap := jobs.Snapshot(recodeJobKey(id))
		switch snap.State {
		case meshjobs.StateQueued:
			s.State, s.QueuePosition = "queued", snap.QueuePosition
			return s
		case meshjobs.StateBuilding:
			s.State, s.Pct, s.Step, s.ElapsedMs = "decoding", snap.Progress, snap.Stage, snap.ElapsedMs
			if !snap.StartedAt.IsZero() {
				s.StartedAt = snap.StartedAt.UTC().Format(time.RFC3339)
			}
			return s
		}
	}
	if v, ok := recodeAttempted.Load(id); ok {
		s.State, s.Error = "failed", v.(string)
		return s
	}
	if hasDoc && sv >= replay.SchemaVersion {
		s.State, s.Pct = "current", 1
		return s
	}
	if hasDoc {
		s.State = "outdated"
		return s
	}
	if p, err := root.MatchReplayPath(id); err == nil {
		if _, err := os.Stat(p); err == nil {
			// A document whose revision cannot be read (not gzip, no schemaVersion): waitForRecode
			// re-decodes it like an older one.
			s.State = "outdated"
			return s
		}
	}
	if chunks, err := root.MatchChunksDir(id); err == nil {
		if _, err := os.Stat(chunks); err == nil {
			s.State = "undecoded"
			return s
		}
	}
	s.State = "none"
	return s
}

// handleDecodeStatus answers GET /api/matches/{id}/decode.
func (h serverHandlers) handleDecodeStatus(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !store.MatchIDValid(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid match id"})
		return
	}
	writeJSON(w, http.StatusOK, decodeStatusOf(h.root, h.jobs, id))
}
