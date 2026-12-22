// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"context"
	"testing"
	"time"
)

func TestGPUReadingOfPicksTheBusyAdapterAndTheAppsShare(t *testing.T) {
	const a, b = "luid_0x00000000_0x0000d5a2_phys_0", "luid_0x00000000_0x0000ffff_phys_0"
	adapter := map[string]float64{a: 12 << 30, b: 1 << 20}
	process := map[string]float64{"pid_10_" + a: 5 << 30, "pid_11_" + a: 1 << 30, "pid_99_" + a: 2 << 30, "pid_10_" + b: 1 << 30}
	engine := map[string]float64{
		"pid_10_" + a + "_eng_0_engtype_3d": 60, "pid_99_" + a + "_eng_0_engtype_3d": 15,
		"pid_10_" + a + "_eng_1_engtype_copy": 30, "pid_10_" + b + "_eng_0_engtype_3d": 99,
	}
	r, ok := gpuReadingOf(engine, adapter, process, []uint32{10, 11})
	if !ok || r.memMiB != 12<<10 || r.appMiB != 6<<10 || r.util != 75 {
		t.Fatalf("reading %+v %v", r, ok)
	}
	if _, ok := gpuReadingOf(engine, nil, process, nil); ok {
		t.Fatal("a reading with no adapter")
	}
}

// The real counters answer in this process, and stop with their context.
func TestStartGPUReadsTheCounters(t *testing.T) {
	c, err := openGPUCounters()
	if err != nil {
		t.Skipf("no GPU counters on this machine: %v", err)
	}
	c.collect()
	n := len(c.values(c.adapter))
	c.close()
	if n == 0 {
		t.Skip("no GPU adapter listed on this machine")
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	read := startGPU(ctx)
	for i := 0; i < 80; i++ {
		if r, ok := read(); ok {
			if r.util < 0 || r.util > 100 || r.memMiB <= 0 || (r.totalMiB > 0 && r.memMiB > r.totalMiB) {
				t.Fatalf("reading %+v", r)
			}
			t.Logf("reading %+v", r)
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("no GPU reading in 8 s")
}
