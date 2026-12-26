// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"context"
	"log/slog"
	"os"
	"time"

	"github.com/llampwall/infinite-theater-3d/internal/awayspeed"
)

// keepSpeedWhileAway keeps the speed of the app and every process it started while nobody is at the
// PC, until ctx ends: people walk away from a first setup or a long export, and Windows would then
// move them to a processor's slow cores (internal/awayspeed).
func keepSpeedWhileAway(ctx context.Context) {
	roots := func() []uint32 { return []uint32{uint32(os.Getpid())} }
	changed := func(on bool, processes int) {
		if on {
			slog.Info("nobody is at the PC: asked Windows to keep the app's speed", "processes", processes)
			return
		}
		slog.Info("the app's speed is Windows' choice again", "processes", processes)
	}
	awayspeed.New(roots, changed).Run(ctx, 2*time.Second)
}
