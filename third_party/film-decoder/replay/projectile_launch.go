// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package replay

import "math"

// LOCAL-CHANGE (infinite-theater-3d): resolve a contested launch only when
// the film supports one shooter and rules out every competing weapon.
// No new search radius, time window or nearest-player tie break.
func resolveLaunch(p Projectile, candidates []tirCandidat, shots []Shot, labels *LabelCatalog) (int, bool) {
	if labels == nil || len(labels.LaunchSpeeds) == 0 {
		return 0, false
	}
	dx, dy, speed, ok := launchMotion(p.FullRate)
	if !ok {
		return 0, false
	}
	eligible := candidates[:0]
	for _, c := range candidates {
		s := shots[c.index]
		family, known := FamilyOfWeaponID(s.Weapon)
		if !known || s.Vehicle != nil {
			return 0, false
		}
		barrels := labels.LaunchSpeeds[labels.Keys[family]]
		v := barrels[0]
		if s.SecondBarrel || s.Charged {
			v = barrels[1]
		}
		if v <= 0 {
			return 0, false
		}

		// Initial velocity is a scale, not an exact prediction. A launcher
		// can accelerate or slow down, and the first sample can be partial.
		// Rule out only large speed differences. Leave borderline cases open.
		ratio := speed / float64(v)
		if ratio < 1.0/3 || ratio > 3 {
			continue
		}
		if ratio < 0.5 || ratio > 2 || s.H == 0 {
			return 0, false
		}
		// Require the shot to point along the launch (within 45 degrees)
		// and the first point to be ahead of the shooter. A plausible rival
		// with uncertain aim keeps the launch ambiguous.
		heading := float64(s.H) * math.Pi / 180
		sin, cos := math.Sincos(heading)
		along := dx*float64(p.P[0][1]-s.X) + dy*float64(p.P[0][2]-s.Y)
		forward := dx*cos + dy*sin
		cone := planDist(0, 0, float32(dx), float32(dy)) * math.Sqrt2 / 2
		// Crossfire from another slow weapon is only excluded when both
		// its aim and the position of the muzzle contradict the launch.
		if forward < -cone && along < -cone*c.dist {
			continue
		}
		if forward < cone || along <= 0 {
			return 0, false
		}
		eligible = append(eligible, c)
	}
	if len(eligible) == 0 {
		return 0, false
	}
	return pickShot(eligible, shots)
}

// The first two native intervals are deltas in milliseconds and hundredths
// of a world unit. Never use the resampled grid or the end of a bouncing arc.
func launchMotion(f *FullRateFlight) (dx, dy, speed float64, ok bool) {
	if f == nil || len(f.T) < 3 || len(f.X) < 3 || len(f.Y) < 3 || len(f.Z) < 3 ||
		f.T[1] <= 0 || f.T[2] <= 0 || f.T[1] > 50 || f.T[2] > 50 {
		return 0, 0, 0, false
	}
	delta := func(v []int32) float64 { return float64(v[1]) + float64(v[2]) }
	dx, dy, dz := delta(f.X), delta(f.Y), delta(f.Z)
	if dx*dx+dy*dy < 25 {
		return 0, 0, 0, false
	}
	return dx, dy, 10 * dist3([3]float32{float32(dx), float32(dy), float32(dz)}, [3]float32{}) / float64(f.T[1]+f.T[2]), true
}
