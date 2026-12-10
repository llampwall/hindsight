//go:build gamefiles

// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
package weapons

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

func TestVehicleModelsGameFiles(t *testing.T) {
	root, err := resolveGameRoot("")
	if err != nil {
		t.Skip(err)
	}
	module, ok := installedModule(root, "ctf_breaker")
	if !ok {
		t.Skip("Breaker is not installed")
	}
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer a.Close()
	dir := t.TempDir()
	res := Result{}
	if err := buildVehicleModels(context.Background(), a, root, module, dir, &res); err != nil {
		t.Fatal(err)
	}
	// Falcon, Shade, the auto turret and the two fixed turret chassis build too.
	for _, key := range []string{"0000254b", "000df0c4", "038df01a", "3a8060e2", "b857fb95", VehicleVariantKey("fe32c0f4", "unarmed")} {
		if fi, err := os.Stat(filepath.Join(dir, FileOf(key))); err != nil || fi.Size() < 1000 {
			t.Errorf("vehicle %s: not built (%v)", key, err)
		} else {
			t.Logf("vehicle %s: %d bytes", key, fi.Size())
		}
	}
	// The Razorback (the Warthog's unarmed variant) draws fewer sections than the default chassis.
	if base, err := os.Stat(filepath.Join(dir, FileOf("fe32c0f4"))); err == nil {
		fi, err := os.Stat(filepath.Join(dir, FileOf(VehicleVariantKey("fe32c0f4", "unarmed"))))
		if err != nil || fi.Size() >= base.Size() {
			t.Errorf("Warthog unarmed: %v, not smaller than the default chassis (%d bytes)", err, base.Size())
		}
	}
	// Seat 0: the Ghost and Warthog drivers, the Shade's and the fixed turrets' gunner.
	for _, key := range []string{"5b80c406", "fe32c0f4", "000df0c4", "3a8060e2", "b857fb95"} {
		raw, err := os.ReadFile(filepath.Join(dir, FileOf(key)))
		if err != nil || len(raw) < 1000 {
			t.Fatalf("vehicle %s: %v", key, err)
		}
		var doc struct {
			Asset struct {
				Extras struct {
					Seats   map[string][3]float64   `json:"vehicleSeats"`
					Muzzles map[string][][3]float64 `json:"vehicleMuzzles"`
				} `json:"extras"`
			} `json:"asset"`
		}
		n := int(binary.LittleEndian.Uint32(raw[12:16]))
		if n > len(raw)-20 {
			t.Fatalf("vehicle %s: invalid JSON chunk", key)
		}
		if err := json.Unmarshal(raw[20:20+n], &doc); err != nil {
			t.Fatal(err)
		}
		if seat, ok := doc.Asset.Extras.Seats["0"]; !ok {
			t.Errorf("vehicle %s: missing seat 0 marker", key)
		} else {
			t.Logf("vehicle %s: seat 0 at %v", key, seat)
		}
		if key == "fe32c0f4" {
			if _, ok := doc.Asset.Extras.Seats["1"]; !ok {
				t.Error("Warthog: missing passenger marker")
			}
			// The Warthog's gun is a separate turret object, mounted at its chassis' `turret`.
			if m := doc.Asset.Extras.Muzzles; len(m["turret"]) != 1 || len(m["primary_trigger"]) != 0 {
				t.Errorf("Warthog muzzles = %v", m)
			}
		}
		// The Ghost's twin bolts leave from its chassis' primary_trigger.
		if key == "5b80c406" && len(doc.Asset.Extras.Muzzles["primary_trigger"]) == 0 {
			t.Errorf("Ghost muzzles = %v", doc.Asset.Extras.Muzzles)
		}
	}
}
