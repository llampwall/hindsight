// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"errors"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

// TestDecodeStatusRevisions — GET /api/matches/<id>/decode names an older document "outdated"
// with its revision, a current one "current", and a re-code this process failed "failed" with
// the reason; find's summary carries the same docRevision.
func TestDecodeStatusRevisions(t *testing.T) {
	root := newFakeStore(t)
	writeReplayWithSchema(t, root, "abc", replay.SchemaVersion-1)
	s := decodeStatusOf(root, nil, "abc")
	if s.State != "outdated" || s.DocRevision != replay.SchemaVersion-1 || s.Revision != replay.SchemaVersion {
		t.Fatalf("older = %+v", s)
	}
	if got := findSummaryOf(root, "abc").DocRevision; got != replay.SchemaVersion-1 {
		t.Fatalf("find docRevision = %d", got)
	}
	writeReplayWithSchema(t, root, "abc", replay.SchemaVersion)
	if s := decodeStatusOf(root, nil, "abc"); s.State != "current" || s.Pct != 1 {
		t.Fatalf("current = %+v", s)
	}
	writeReplayWithSchema(t, root, "abc", replay.SchemaVersion-1)
	noteRecodeFailed("abc", errors.New("chunk 3 unreadable"))
	defer recodeAttempted.Delete("abc")
	if s := decodeStatusOf(root, nil, "abc"); s.State != "failed" || s.Error != "chunk 3 unreadable" {
		t.Fatalf("failed = %+v", s)
	}
}
