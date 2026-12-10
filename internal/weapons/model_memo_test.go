// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"context"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestModelMemoPerKeyOnce — modelMemo reads a key exactly once, even when several goroutines ask
// for it at the same instant: the read function runs once, every caller gets the same value, and
// different keys are each read once. This is the per-key sync.Once contract the seats and muzzle
// memos rely on to keep the read outside the map lock.
func TestModelMemoPerKeyOnce(t *testing.T) {
	const calls = 16
	var reads atomic.Int64
	m := &modelMemo[int]{
		read: func(_ context.Context, _ *himap.Arsenal, _ string, mode uint32) int {
			reads.Add(1)
			return int(mode) // the value identifies the key it was read for
		},
	}
	ctx := context.Background()

	// One key, asked by many goroutines at once: the read must run exactly once and every caller
	// must see the same value.
	const key = 0xdeadbeef
	var wg sync.WaitGroup
	out := make([]int, calls)
	for i := range out {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			out[i] = m.get(ctx, nil, "ignored", key)
		}(i)
	}
	wg.Wait()
	if got := reads.Load(); got != 1 {
		t.Fatalf("read ran %d times for one key, want exactly 1 (the per-key once must hold)", got)
	}
	for i, v := range out {
		if v != int(key) {
			t.Fatalf("caller %d got %d, want %d (every caller must see the read value)", i, v, int(key))
		}
	}

	// A different key is a different memo slot: it is read once too, and not conflated with the
	// first key's value.
	const other = 0x00c0ffee
	if v := m.get(ctx, nil, "ignored", other); v != int(other) {
		t.Fatalf("second key read = %d, want %d", v, int(other))
	}
	if got := reads.Load(); got != 2 {
		t.Fatalf("read ran %d times over two keys, want 2", got)
	}
	// And asking the first key again does not re-read it.
	if v := m.get(ctx, nil, "ignored", key); v != int(key) {
		t.Fatalf("re-read of first key = %d, want %d", v, int(key))
	}
	if got := reads.Load(); got != 2 {
		t.Fatalf("read ran %d times after a cached re-read, want still 2", got)
	}
}
