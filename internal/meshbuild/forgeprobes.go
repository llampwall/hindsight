// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package meshbuild

// forgeprobes.go reads a Forge map's own baked probes, the lightprobes.blob published beside its
// map variant (himap.LitSondesForge), which the world mesh publishes instead of its canvas's
// `stlm` probes (baked for the empty canvas). Ported from infinite-library ec1b6d8.

import (
	"context"
	"errors"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"strings"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// suffixeSondesForge names the probes file of a variant stored as `<key>.mvar`: `<key>.lightprobes.blob`.
const suffixeSondesForge = "." + himap.FichierSondesForge

// forgeProbesPaths lists where the probes of the variant file `mvar` may sit, in the order they
// are tried: `<name>.lightprobes.blob` beside `<name>.mvar` (a variants folder keyed by map), then,
// for a `map.mvar`, the `lightprobes.blob` of the same folder (a published asset's own layout).
func forgeProbesPaths(mvar string) []string {
	dir, base := filepath.Split(mvar)
	stem := strings.TrimSuffix(base, filepath.Ext(base))
	paths := []string{filepath.Join(dir, stem+suffixeSondesForge)}
	if strings.EqualFold(base, "map.mvar") {
		paths = append(paths, filepath.Join(dir, himap.FichierSondesForge))
	}
	return paths
}

// forgeProbes reads the probes beside the variant file `mvar`. nil when there is none (the mesh
// keeps its canvas's probes) or when it is unreadable (logged, same fallback).
func forgeProbes(ctx context.Context, key, mvar string) *himap.SondesLumiere {
	for _, p := range forgeProbesPaths(mvar) {
		blob, err := os.ReadFile(p) //nolint:gosec // beside the variant file the caller named
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			slog.ErrorContext(ctx, "Forge light probes unreadable, canvas probes kept", "map", key, "path", p, "err", err)
			return nil
		}
		s, err := himap.LitSondesForge(blob)
		if err != nil {
			slog.ErrorContext(ctx, "Forge light probes undecodable, canvas probes kept", "map", key, "path", p, "err", err)
			return nil
		}
		slog.InfoContext(ctx, "Forge light probes read", "map", key, "path", p, "regions", len(s.Regions))
		return &s
	}
	slog.InfoContext(ctx, "no Forge light probes beside the variant, canvas probes kept", "map", key, "mvar", mvar)
	return nil
}
