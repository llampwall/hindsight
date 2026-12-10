// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package mapmesh

import (
	"context"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// The light-ray catalog is read from the game folder the host chose: a folder with no game in
// it gives no cones, whatever other install the machine has.
func TestForgeRayConesUseTheChosenGameFolder(t *testing.T) {
	lights := []himap.Lumiere{{Rays: &himap.RaysLumiere{}}}
	if cones := forgeRayCones(context.Background(), t.TempDir(), Target{Key: "x"}, lights); cones != nil {
		t.Fatalf("cones from an empty game folder: %d", len(cones))
	}
}
