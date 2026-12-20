// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"context"
	"errors"
	"testing"
	"time"
)

// TestFetchPlayerPauses: a throttled failure is retried after each pause and the retries are
// counted; a refusal a retry will not change (404, or no status) returns at once.
type statusError int

func (e statusError) Error() string { return "status" }

func TestFetchPlayerPauses(t *testing.T) {
	prev, prevStatus := fetchPlayerPauses, serviceStatus
	t.Cleanup(func() { fetchPlayerPauses, serviceStatus = prev, prevStatus })
	fetchPlayerPauses = []time.Duration{time.Millisecond, time.Millisecond}
	serviceStatus = func(err error) int {
		var s statusError
		if errors.As(err, &s) {
			return int(s)
		}
		return 0
	}
	say := func(string, ...any) {}

	calls, retries := 0, 0
	err := withPauses(context.Background(), say, "x", func() error {
		calls++
		if calls < 3 {
			return statusError(429)
		}
		return nil
	}, &retries)
	if err != nil || calls != 3 || retries != 2 {
		t.Fatalf("throttled then ok: err=%v calls=%d retries=%d", err, calls, retries)
	}

	calls = 0
	err = withPauses(context.Background(), say, "x", func() error { calls++; return statusError(404) }, nil)
	if err == nil || calls != 1 {
		t.Fatalf("404: err=%v calls=%d, want one call", err, calls)
	}

	calls = 0
	err = withPauses(context.Background(), say, "x", func() error { calls++; return errors.New("network") }, nil)
	if err == nil || calls != 1 {
		t.Fatalf("no status: err=%v calls=%d, want one call", err, calls)
	}

	if !throttled(429) || !throttled(503) || throttled(403) || throttled(0) {
		t.Fatal("throttled")
	}
}
