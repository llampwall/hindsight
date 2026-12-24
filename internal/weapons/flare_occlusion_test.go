// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
)

// The occlusion box carries the named reflection's radius, intensity and scales, indexed in the
// tag's own list (a "do not render" reflection counts), and the lens's falloff function.
func TestFlareOcclusionOfNamedReflection(t *testing.T) {
	curve := func(v float32) himap.FonctionParticule { return himap.FonctionParticule{Min: v, Max: v} }
	l := &himap.LensFlare{OcclusionReflection: 1, OcclusionInnerRadius: 0.1, OcclusionPixels: [2]float32{4, 100000}, FalloffFunction: 2,
		Reflections: []himap.LensReflection{
			{Radius: curve(9), Intensity: curve(10), ScaleX: curve(1), ScaleY: curve(1)},
			{Radius: curve(0.22), Intensity: curve(1.5), ScaleX: curve(1), ScaleY: curve(0.5), Flags: himap.LensReflectionNoRender},
		}}
	o := flareOcclusionOf(l)
	if o.ReflectionRadius != 0.22 || o.ReflectionIntensity != 1.5 || o.ReflectionScale != [2]float32{1, 0.5} || o.FalloffFunction != 2 {
		t.Fatalf("occlusion = %+v", o)
	}
	l.OcclusionReflection = 5
	if o := flareOcclusionOf(l); o.ReflectionRadius != 0 || o.ReflectionIntensity != 0 || o.ReflectionScale != [2]float32{} {
		t.Fatalf("out of range: %+v", o)
	}
}
