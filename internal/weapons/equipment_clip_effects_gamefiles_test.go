// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

import (
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestEquipmentClipEffectsFromGame pins equipment_clip_effects.go on the installed game: the
// translocator device's two activation clips (rifle: burst at frame 99; any: at 96, both 60 Hz)
// fire fbe195c5 at frame 10 and 22e2ca4b, each with its locations on device model 7a8925a1.
func TestEquipmentClipEffectsFromGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	module := filepath.Join(root, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = a.Close() })
	tab, err := readShotEffects(t.Context(), a, root, module, t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	for family, clips := range tab.EquipmentClipEffects {
		for _, c := range clips {
			for _, e := range c.Events {
				t.Logf("%s %s (%d frames, %d fps): frame %d %s locations %v", family, c.Class, c.Frames, c.FPS, e.Frame, e.Body.Effect, e.Body.Locations)
			}
		}
	}
	clips := tab.EquipmentClipEffects["translocator_beacon"]
	burst := map[string]int{}
	classes := []string{}
	for _, c := range clips {
		classes = append(classes, c.Class)
		if c.Class != "rifle" && c.Class != "any" {
			if len(c.Events) != 0 {
				t.Errorf("clip %s fires %d events, want none", c.Class, len(c.Events))
			}
			continue
		}
		if c.FPS != 60 || len(c.Events) != 2 {
			t.Errorf("clip %s: fps %d, %d events", c.Class, c.FPS, len(c.Events))
			continue
		}
		charge, last := c.Events[0], c.Events[1]
		if charge.Frame != 10 || charge.Body.Effect != "fbe195c5" || len(charge.Body.GadgetMarkers) == 0 {
			t.Errorf("clip %s charge %+v", c.Class, charge.Body)
		}
		if last.Body.Effect != "22e2ca4b" || len(last.Body.GadgetMarkers) == 0 {
			t.Errorf("clip %s burst %+v", c.Class, last.Body)
		}
		burst[c.Class] = last.Frame
	}
	t.Logf("activation clip classes %v", classes)
	if burst["rifle"] != 99 || burst["any"] != 96 {
		t.Errorf("bursts by class %v, want rifle 99 and any 96", burst)
	}
}
