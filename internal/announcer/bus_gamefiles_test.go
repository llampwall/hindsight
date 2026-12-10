// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package announcer

import (
	"context"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestLineBusesFromTheInstalledGame: the announcer's lines name the output bus of their event's
// node chain (the Dialog slider's walk starts there).
func TestLineBusesFromTheInstalledGame(t *testing.T) {
	ctx := context.Background()
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skipf("no installed game: %v", err)
	}
	_, dir, err := DiscoverLanguage(ctx, SoundRoot(root), "English(US)")
	if err != nil {
		t.Skipf("no announcer: %v", err)
	}
	c, err := Discover(ctx, root, dir)
	if err != nil {
		t.Fatal(err)
	}
	buses := map[uint32]int{}
	without := 0
	for _, line := range c.Lines {
		if line.Takes[0].Bus == 0 {
			without++
			continue
		}
		buses[line.Takes[0].Bus]++
	}
	t.Logf("%d lines, %d without a bus; buses %v", len(c.Lines), without, buses)
	if len(buses) == 0 {
		t.Fatal("no announcer line names an output bus")
	}
}
