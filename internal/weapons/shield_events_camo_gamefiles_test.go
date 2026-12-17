// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weapons

// shield_events_camo_gamefiles_test.go — the Active Camo activate effect's shield event
// (shield_events.go ShieldEventCamo), read from the installed game.

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"
)

func TestShieldEventCamoFromGame(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	module := filepath.Join(root, "pc", "levels", "multi", "sgh_blueprint", "sgh_blueprint-rtx-new.module")
	if _, err := os.Stat(module); err != nil {
		t.Skip(err)
	}
	a, err := himap.OuvreArsenal(root, module)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = a.Close() }()
	evs, err := readShieldEvents(context.Background(), a, root, module, t.TempDir())
	if err != nil || evs == nil {
		t.Fatalf("shield events %+v, %v", evs, err)
	}
	e := evs.Events[ShieldEventCamo]
	if e == nil || e.Effect != "b6c254ee" || len(e.Generators) != 1 || e.Generators[0].Generator != "cae7b355" {
		t.Fatalf("camo event %+v", e)
	}
	if n2 := e.Generators[0].Noise2.File; n2 != "fx-00003b45-a8.png" {
		t.Errorf("camo generator noise2 %q, want the a8 view of bitm 00003b45", n2)
	}
	if e.Marker != "fx_root" {
		t.Errorf("camo event marker %q, want fx_root (part location c510bc96)", e.Marker)
	}
	raw, _ := json.MarshalIndent(e, "", " ")
	t.Logf("camo event: %s", raw)
	// The effect's parts: each one's event, group, location and scales.
	paths, err := himap.GeometrySearchPathMonde(root, module)
	if err != nil {
		t.Fatal(err)
	}
	gm, err := library.OpenModules(paths...)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = gm.Close() }()
	fx, _ := gm.ParticleEffect(camoActivateEffect)
	if fx == nil {
		t.Fatal("effect unreadable")
	}
	for _, p := range fx.Parts {
		t.Logf("part event %d %s %08x location %08x secondary %08x camera %d delay %v duration %v scales %08x %08x offset %v", p.Event, p.Group, p.ID, p.Location, p.SecondaryLocation, p.CameraMode, p.Delay, p.Duration, p.ScalesA, p.ScalesB, p.Offset)
	}
}
