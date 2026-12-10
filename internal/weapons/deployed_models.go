// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// deployed_models.go — the models of the equipment a player throws and leaves in the world, read
// from the thrown `proj` object as a barrel projectile's (buildProjectileModel): the Threat Sensor
// (`proj 149cabec` -> hlmt aea7f3df -> `mode f01a41d3`) and the Threat Seeker (its own equipment,
// eqip 2f3f467b: `proj 452c58b1` -> hlmt d9359448 -> `mode ec4d0507`). Each is written under its
// ProjectileKey and published in Index.DeployedModels by the placement family the film names
// (replay_labels.json: `sensor`, `threat_seeker`), which the view draws in place of a puck.
package weapons

import (
	"context"
	"errors"
	"fmt"
	"log/slog"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// deployedProjectiles: per placement family, the thrown device's `proj` tag (docs/TODO.md, "Threat
// Sensor and Threat Seeker": the chains read with libtool tree).
var deployedProjectiles = []struct {
	family string
	proj   uint32
}{
	{"sensor", 0x149cabec},
	{"threat_seeker", 0x452c58b1},
}

// buildDeployedModels writes each deployed device's GLB and answers family -> model key. A device
// whose chain or model does not read is absent (logged): the view then draws no device, never a
// guessed one.
func buildDeployedModels(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string, res *Result) (map[string]string, error) {
	out := map[string]string{}
	paths, err := himap.GeometrySearchPathMonde(gameRoot, module)
	if err != nil {
		return out, fmt.Errorf("deployed model chain: %w", err)
	}
	gm, err := library.OpenModules(paths...)
	if err != nil {
		slog.WarnContext(ctx, "library readers unavailable: no deployed equipment models", "err", err)
		return out, nil
	}
	defer func() { _ = gm.Close() }()
	for _, d := range deployedProjectiles {
		n, err := buildProjectileModel(ctx, a, gm, d.proj, dir)
		switch {
		case errors.Is(err, himap.ErrSansModele):
			slog.WarnContext(ctx, "deployed equipment has no model", "family", d.family, "proj", fmt.Sprintf("%08x", d.proj), "err", err)
			if res != nil {
				res.Skipped++
			}
			continue
		case err != nil:
			slog.WarnContext(ctx, "deployed equipment model unreadable", "family", d.family, "proj", fmt.Sprintf("%08x", d.proj), "err", err)
			continue
		}
		if res != nil {
			res.Built++
			res.Bytes += n
		}
		out[d.family] = ProjectileKey(d.proj)
	}
	return out, nil
}
