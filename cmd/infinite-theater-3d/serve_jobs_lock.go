// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_jobs_lock.go — every build-runner job (maps, variant layers, weapons, first-person,
// spartan pieces, icons, match document re-decodes) runs under a cross-process lock per job key
// in the data folder (<data>\locks, internal/buildlock), because two build variants of the app
// share one data folder and its caches (variant.go). The runner's own queue and
// variantBuildLocks only serialize within one process. A copy that had to wait for the other's
// build checks the output again and reads the finished cache instead of building it twice.

import (
	"context"
	"log/slog"
	"path/filepath"

	"github.com/llampwall/infinite-theater-3d/internal/buildlock"
	"github.com/llampwall/infinite-theater-3d/internal/meshjobs"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// buildLocksDir is the data folder's lock folder.
func buildLocksDir(root *store.Root) string { return filepath.Join(root.Dir(), "locks") }

// crossProcessBuild wraps a job builder with the cross-process lock of its key (buildLockKey).
func crossProcessBuild(root *store.Root, build meshjobs.Builder) meshjobs.Builder {
	return func(ctx context.Context, key, game, out string) (meshjobs.BuildResult, error) {
		release, waited, err := buildlock.Acquire(ctx, buildLocksDir(root), buildLockKey(key))
		if err != nil {
			return meshjobs.BuildResult{}, err
		}
		defer release()
		if waited && jobModuleReady(root, key) && !jobModuleOutdated(root, key) {
			slog.Info("build finished by another copy of the app; reading its output", "job", key)
			return meshjobs.BuildResult{}, nil
		}
		return build(ctx, key, game, out)
	}
}
