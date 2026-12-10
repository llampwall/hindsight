// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package mapmesh

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"path/filepath"
	"testing"

	"github.com/llampwall/infinite-theater-3d/internal/texcompress"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestFrameOf: the frame follows the background's convention (origin at the top-left corner, Y
// descending with the image) and takes an arena's margin below coteCadreGrand, a large map's
// margin from it on.
func TestFrameOf(t *testing.T) {
	cases := []struct {
		name string
		cal  replay.MapBackgroundCalibration
		want [4]float64
	}{
		{"arena", replay.MapBackgroundCalibration{MetersPerPixel: 0.05, OriginX: -100, OriginY: 50, WidthPx: 1000, HeightPx: 1200},
			[4]float64{-100 - frameMargin, -10 - frameMargin, -50 + frameMargin, 50 + frameMargin}},
		{"large map", replay.MapBackgroundCalibration{MetersPerPixel: 0.1, OriginX: 0, OriginY: 0, WidthPx: 900, HeightPx: largeFrameSide * 10},
			[4]float64{-frameMarginLarge, -largeFrameSide - frameMarginLarge, 90 + frameMarginLarge, frameMarginLarge}},
	}
	for _, c := range cases {
		got := FrameOf(c.cal)
		for k := range got {
			if d := got[k] - c.want[k]; d > 1e-9 || d < -1e-9 {
				t.Errorf("%s: %v, want %v", c.name, got, c.want)
				break
			}
		}
	}
}

// TestBuildFormatWritten — a GLB written the way the builds write it carries the current
// build format in asset.extras: the server's readiness check reads it back (header-only) and
// a GLB without the field, or with an older one, is not current. The extras here are merged
// exactly as Build and BuildVariant merge them (commonExtras).
func TestBuildFormatWritten(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "m.glb")
	m := &himap.MaillageMonde{
		Structure: himap.GroupeMaillage{
			Sommets: []float32{1, 2, 3, 4, 5, 6, 7, 8, 9, 7, 8, 9},
			Indices: map[uint32][]uint32{0xA: {0, 1, 2}, 0xB: {1, 2, 3}},
		},
		Materiaux: map[uint32]himap.Materiau{0xA: {ID: 0xA}, 0xB: {ID: 0xB, Melange: himap.MelangeAlpha}},
	}
	extras := map[string]any{"module": "m"}
	for k, v := range commonExtras() {
		extras[k] = v
	}
	if _, err := writeGLB(context.Background(), path, "m", texcompress.FormatPNG, progress{}, func(w io.Writer) error {
		return himap.EcritGLB(w, m, "test", extras)
	}); err != nil {
		t.Fatal(err)
	}
	got, err := texcompress.AssetExtras(path)
	if err != nil {
		t.Fatal(err)
	}
	if fmt.Sprint(got[BuildFormatKey]) != fmt.Sprint(BuildFormat) {
		t.Errorf("written buildFormat = %v, want %d", got[BuildFormatKey], BuildFormat)
	}
	if got[axesGLBKey] != axesGLB {
		t.Errorf("written axes = %v, want %q", got[axesGLBKey], axesGLB)
	}
}

// TestFogWritten — the level's fog goes out in scenes[0].extras.levelupFog as stored when read;
// a mesh without it publishes no such key.
func TestFogWritten(t *testing.T) {
	structure := himap.GroupeMaillage{Sommets: []float32{0, 0, 0, 1, 0, 0, 0, 1, 0}, Indices: map[uint32][]uint32{0: {0, 1, 2}}}
	sceneExtras := func(m *himap.MaillageMonde) map[string]json.RawMessage {
		var buf bytes.Buffer
		if err := himap.EcritGLB(&buf, m, "test", nil); err != nil {
			t.Fatal(err)
		}
		b := buf.Bytes()
		n := int(binary.LittleEndian.Uint32(b[12:]))
		var doc struct {
			Scenes []struct {
				Extras map[string]json.RawMessage `json:"extras"`
			} `json:"scenes"`
		}
		if err := json.Unmarshal(bytes.TrimRight(b[20:20+n], " "), &doc); err != nil {
			t.Fatal(err)
		}
		return doc.Scenes[0].Extras
	}
	raw, ok := sceneExtras(&himap.MaillageMonde{
		Structure: structure,
		Brouillard: &himap.Brouillard{
			Actif: true, Couleur1: [3]float64{0.84, 0.85, 0.86}, Couleur2: [3]float64{0.1, 0.2, 0.3},
			Densite: 0.02, Proche: 0.5, Lointain: 20, Fogg: 0x89a2d9ac, Dwsg: 0xff89ad0c, Remplace: true,
		},
	})[himap.CleBrouillardGLB]
	if !ok {
		t.Fatal("the fog key is not in the scene extras")
	}
	var f struct {
		Enabled  bool
		Color1   [3]float64
		Density  float64
		Near     float64 `json:"nearRange"`
		Far      float64 `json:"farRange"`
		Fogg     uint32
		Dwsg     uint32
		Override bool `json:"dwsgOverride"`
	}
	if err := json.Unmarshal(raw, &f); err != nil {
		t.Fatal(err)
	}
	if !f.Enabled || f.Density != 0.02 || f.Near != 0.5 || f.Far != 20 || f.Fogg != 0x89a2d9ac ||
		f.Dwsg != 0xff89ad0c || !f.Override || f.Color1[0] != 0.84 {
		t.Errorf("fog %+v", f)
	}
	if _, ok := sceneExtras(&himap.MaillageMonde{Structure: structure})[himap.CleBrouillardGLB]; ok {
		t.Error("a mesh without fog publishes the fog key")
	}
	density := 0.0
	off := false
	atmosphere := &himap.AtmosphereForge{VolumetricEnabled: &off, VolumetricDensity: &density, VolumetricNear: &density}
	fog := &himap.Brouillard{Actif: true, Densite: 0.02, Proche: 1, Lointain: 40}
	fog.AppliqueForge(atmosphere)
	extras := sceneExtras(&himap.MaillageMonde{Structure: structure, Brouillard: fog, AtmosphereForge: atmosphere})
	var exported map[string]any
	if err := json.Unmarshal(extras[himap.CleBrouillardGLB], &exported); err != nil {
		t.Fatal(err)
	}
	if exported["enabled"] != false || exported["density"] != float64(0) || exported["nearRange"] != float64(0) || exported["forgeOverride"] != true {
		t.Fatalf("Forge fog: %v", exported)
	}
	if err := json.Unmarshal(extras[himap.CleAtmosphereForgeGLB], &exported); err != nil {
		t.Fatal(err)
	}
	vol, ok := exported["volumetric"].(map[string]any)
	if !ok || vol["enabled"] != false || vol["density"] != float64(0) {
		t.Fatalf("Forge lighting: %v", exported)
	}
}
