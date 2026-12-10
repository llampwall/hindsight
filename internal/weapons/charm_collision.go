// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// charm_collision.go — what a charm's swing collides with, from the charm's own physics model.
// The War Hero's phmo 60512f87 (292 of 305 charm phmos are identical) carries four bodies: the
// charm sphere (body 0, node 2), the link box, a tiny keyframed box, and body 3, a keyframed convex
// hull on node 0 (the root, at the weapon's charm marker) standing in for the gun; all share one
// collision layer, and the self-collision pairs block holds {3, 0} (libtool phmo 60512f87,
// infinite-library phmo-physics.md section 10).

package weapons

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// charmCollision reads the collision data of the charm object `bloc`'s physics model.
func charmCollision(ctx context.Context, gm *library.Game, bloc uint32) (CharmCollision, bool) {
	c, err := gm.ObjectChain(bloc, "bloc")
	if err != nil || c.Model == 0 {
		return CharmCollision{}, false
	}
	id := gm.ModelPhysics(c.Model)
	if id == 0 {
		return CharmCollision{}, false
	}
	pm, err := gm.PhysicsModel(id)
	if err != nil {
		slog.WarnContext(ctx, "charm physics unreadable", "bloc", fmt.Sprintf("%08x", bloc), "phmo", fmt.Sprintf("%08x", id), "err", err)
		return CharmCollision{}, false
	}
	return collisionOfPhysics(pm)
}

// collisionOfPhysics picks the keyframed convex hull and the dynamic sphere of `pm` and writes them
// in GLB axes ((x, y, z) Halo -> (x, z, -y)); ok false when either is missing.
func collisionOfPhysics(pm *library.PhysicsModel) (CharmCollision, bool) {
	hull, sphere := -1, -1
	for i, b := range pm.Bodies {
		if b.Shape == nil {
			continue
		}
		switch {
		case b.ShapeType == 4 && b.Keyframed && hull < 0 && len(b.Shape.Planes) > 0:
			hull = i
		case b.ShapeType == 0 && !b.Keyframed && sphere < 0 && len(b.Shape.Vertices) > 0:
			sphere = i
		}
	}
	if hull < 0 || sphere < 0 {
		return CharmCollision{}, false
	}
	glb := func(v [3]float64) [3]float64 { return [3]float64{v[0], v[2], -v[1]} }
	h, s := pm.Bodies[hull], pm.Bodies[sphere]
	out := CharmCollision{
		HullNode:     h.Node,
		HullRadius:   h.Shape.ConvexRadius,
		SphereNode:   s.Node,
		SphereCenter: glb(s.Shape.Vertices[0]),
		SphereRadius: s.Shape.ConvexRadius,
	}
	for _, p := range h.Shape.Planes {
		n := glb([3]float64{p[0], p[1], p[2]})
		out.Planes = append(out.Planes, [4]float64{n[0], n[1], n[2], p[3]})
	}
	for _, v := range h.Shape.Vertices {
		out.Vertices = append(out.Vertices, glb(v))
	}
	for _, pr := range pm.SelfPairs {
		if (pr[0] == hull && pr[1] == sphere) || (pr[0] == sphere && pr[1] == hull) {
			out.Pair = true
		}
	}
	return out, true
}
