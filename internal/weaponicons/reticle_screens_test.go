// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weaponicons

import (
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"
)

// A reticle-screens.json from before the sights' screens (no version) is stale; the current one is not.
func TestReticleScreensCurrent(t *testing.T) {
	dir := t.TempDir()
	if reticleScreensCurrent(dir) {
		t.Fatal("no file reads current")
	}
	path := filepath.Join(dir, ReticleScreensName)
	if err := os.WriteFile(path, []byte(`{"template":{},"weapons":{},"bitmaps":{}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if reticleScreensCurrent(dir) {
		t.Fatal("a file without a version reads current")
	}
	write := func(solver string) {
		t.Helper()
		body := `{"version":` + strconv.Itoa(ReticleScreensVersion) + `,"scopes":{},"layout":{"ecab1ddc":{"solver":"` + solver + `"}}}`
		if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(himap.CuiLayoutSolverRevision)
	if !reticleScreensCurrent(dir) {
		t.Fatal("a current file reads stale")
	}
	// A layout record from another solver revision is stale: a solver sync rebuilds the file.
	write("0000000")
	if reticleScreensCurrent(dir) {
		t.Fatal("a file from another solver revision reads current")
	}
}

// The HUD route serves a sprite frame's file (reticle-<id>-<frame>.png) and nothing looser.
func TestIsReticleBitmapFileFrames(t *testing.T) {
	for name, want := range map[string]bool{
		"reticle-707a0e95.png": true, "reticle-707a0e95-3.png": true, "reticle-707a0e95-0.png": false,
		"reticle-707a0e95-x.png": false, "reticle-707a0e9-3.png": false, "reticle-707a0e95-3.jpg": false,
	} {
		if got := IsReticleBitmapFile(name); got != want {
			t.Errorf("%s: %v, want %v", name, got, want)
		}
	}
}

// The weap root's aim assist flags byte at 0xa40 (bit 0 skips the aim cone's zoom divisor); a root
// too short to hold it is an error, never a zero.
func TestAimAssistFlagsOf(t *testing.T) {
	root := make([]byte, weapOffAimAssistFlags+4)
	root[weapOffAimAssistFlags] = 0x01
	if f, err := aimAssistFlagsOf(root); err != nil || f != 1 {
		t.Fatalf("flags %d, %v", f, err)
	}
	if _, err := aimAssistFlagsOf(root[:weapOffAimAssistFlags]); err == nil {
		t.Fatal("a short root read")
	}
}

// The BR75 sight's (west 00395385) "ads enabled to complete" bytes at +0x18c, as `libtool tag
// 00395385 -grep ads` prints them: a multi-spline (type 8), header byte +1 0x34 (bit 2: clamped),
// range 0..1. No data is no curve.
func TestReadAdsCurveBR75(t *testing.T) {
	b, err := hex.DecodeString("08340000000000000000803f00000000000000006f12833a6f12033b1c0000000100000007000000ffff7f7ff032493f789924c0bc4c324000000000")
	if err != nil {
		t.Fatal(err)
	}
	f, clamp, err := readAdsCurve(b)
	if err != nil || f == nil {
		t.Fatalf("curve %v, %v", f, err)
	}
	if f.Type != 8 || !clamp || f.Min != 0 || f.Max != 1 || len(f.Curves) != 1 || len(f.Curves[0]) == 0 {
		t.Fatalf("curve %+v clamp %v", *f, clamp)
	}
	blob, _ := json.Marshal(f)
	t.Logf("BR75 ads curve %s", blob)
	if f, _, err := readAdsCurve(nil); f != nil || err != nil {
		t.Fatalf("no data: %v, %v", f, err)
	}
}

// The zoom divisor's fields reach the viewer under the names reticleScreens.ts reads.
func TestHipReticleZoomFieldsJSON(t *testing.T) {
	h := HipReticle{Mags: []float64{1.6}, AdsEnabled: 0.3, AdsCurve: &library.MappingFunction{Type: 0, Max: 1}, AdsCurveClamp: true, AimAssistFlags: 1}
	blob, err := json.Marshal(h)
	if err != nil {
		t.Fatal(err)
	}
	for _, k := range []string{`"mags":[1.6]`, `"adsEnabled":0.3`, `"adsCurve":{`, `"adsCurveClamp":true`, `"aimAssistFlags":1`} {
		if !strings.Contains(string(blob), k) {
			t.Errorf("%s missing from %s", k, blob)
		}
	}
}

// A template placed twice (the Stalker's hip screen 98d726d4 places its chevron bf243f01 four
// times) gives each instance its own elements, bindings and animation tracks: the first keeps the
// plain "<screen>:<local>" id, the second "/2" after it. Named alike, the viewer kept one of them.
func TestCuiSpecOfKeepsEveryInstance(t *testing.T) {
	const top, chevron = 0xaaaa0001, 0xbbbb0002
	const container, line, prop, anim = 0x10, 0x20, 0x1234, 0x77
	screens := map[uint32]himap.CuiScreen{
		top: {
			Components: []himap.CuiComponent{{ID: container}},
			Templates: []himap.CuiTemplate{
				{InstanceID: 0x1000, Screen: himap.CuiTagRef{ID: chevron, Group: "cusc"}, ParentID: container},
				{InstanceID: 0x2000, Screen: himap.CuiTagRef{ID: chevron, Group: "cusc"}, ParentID: container, ChildOrder: 1},
			},
		},
		chevron: {
			Components: []himap.CuiComponent{{ID: line}},
			Bindings:   []himap.CuiBinding{{Flags: 1, SourceProperty: prop, TargetID: line, TargetProperty: prop}},
			Overlays: []himap.CuiOverlay{{Animations: []himap.CuiAnimation{{Name: anim, Components: []himap.CuiAnimatedComponent{
				{ID: line, Reals: []himap.CuiAnimatedProperty{{Name: prop, Keys: []himap.CuiKeyframe{{Duration: 100, Real: 1}}}}},
			}}}}},
		},
	}
	tree := himap.ExpandCuiScreen(top, func(id uint32) (himap.CuiScreen, bool) { s, ok := screens[id]; return s, ok })
	spec := cuiSpecOf(tree, screens, nil)
	first, second := "bbbb0002:0000000000000020", "bbbb0002:0000000000000020/2"
	var nodes []string
	for _, n := range spec.Nodes {
		if n.Screen == "bbbb0002" {
			nodes = append(nodes, n.ID)
			if n.Parent != "aaaa0001:0000000000000010" {
				t.Errorf("%s under %q", n.ID, n.Parent)
			}
		}
	}
	if len(nodes) != 2 || nodes[0] != first || nodes[1] != second {
		t.Fatalf("chevron elements %v, want [%s %s]", nodes, first, second)
	}
	if len(spec.Binds) != 2 || spec.Binds[0].Target != first || spec.Binds[1].Target != second {
		t.Fatalf("binds %+v", spec.Binds)
	}
	if len(spec.Anims) != 1 || len(spec.Anims[0].Tracks) != 2 || spec.Anims[0].Tracks[0].Node != first || spec.Anims[0].Tracks[1].Node != second {
		t.Fatalf("anims %+v", spec.Anims)
	}
}

// The viewer re-fetches a file older than its RETICLE_SCREENS_VERSION while the HUD set rebuilds, so
// the two versions must move together.
func TestReticleScreensVersionMatchesTheViewer(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "..", "web", "src", "features", "match-replay", "model", "reticleScreens.ts"))
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`export const RETICLE_SCREENS_VERSION = (\d+)`).FindSubmatch(src)
	if m == nil {
		t.Fatal("RETICLE_SCREENS_VERSION not found in reticleScreens.ts")
	}
	if v, _ := strconv.Atoi(string(m[1])); v != ReticleScreensVersion {
		t.Fatalf("viewer expects version %d, the build writes %d", v, ReticleScreensVersion)
	}
}
