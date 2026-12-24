// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"encoding/hex"
	"encoding/json"
	"strconv"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-map-images/library"
)

func TestIdleGeneratorsInIndex(t *testing.T) {
	idx := NewIndex(nil, "test")
	idx.IdleEffects["weapon"] = []IdleEffect{{Effect: "effect", Marker: "root", Systems: []IdleSystem{},
		Generators: []GeneratorEntry{{Kind: "trail", Location: "part", Trail: &GeneratorTrail{TrailMaterial: &library.TrailMaterial{UV: library.TrailUVDistance}, Textures: map[string]IdleTexture{"baseMap": {File: "fx-12345678.png"}}}}}}}
	raw, err := json.Marshal(idx)
	if err != nil {
		t.Fatal(err)
	}
	var decoded Index
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatal(err)
	}
	g := decoded.IdleEffects["weapon"][0].Generators[0]
	if g.Location != "part" || g.Trail == nil || g.Trail.UV != library.TrailUVDistance || g.Trail.Textures["baseMap"].File != "fx-12345678.png" {
		t.Fatalf("generator lost: %+v", g)
	}
}

// TestEffectFile: every name the library writes an effect file under is one the routes serve, and
// nothing else is.
func TestEffectFile(t *testing.T) {
	for _, id := range []uint32{0xa119e9dd, 0x00003b45, 0} {
		for _, name := range []string{effectTextureFile(id), effectAlphaTextureFile(id), effectModelFile(id)} {
			if !EffectFile(name) {
				t.Errorf("the library writes %s, and EffectFile refuses it", name)
			}
		}
	}
	for name, want := range map[string]bool{
		"fx-a119e9dd.png": true, "fx-3c8e80bc.bin": true, "fx-00003b45-a8.png": true,
		"fx-00003b45-a8.bin": false, "fx-00003b45-a9.png": false, "fx-00003b45-a8-a8.png": false,
		"fx-a119e9dd.glb": false, "fx-A119E9DD.png": false, "fx-a119e9d.png": false,
		"banner-a119e9dd-cloth.png": false, "../fx-a119e9dd.png": false,
	} {
		if got := EffectFile(name); got != want {
			t.Errorf("EffectFile(%q) = %v, want %v", name, got, want)
		}
	}
}

// TestIndexStaleWithoutIdleEffects: an index of the current schema without idle_effects predates
// the field and is stale; a new index (the field empty) is current.
func TestIndexStaleWithoutIdleEffects(t *testing.T) {
	old := `{"schema":` + strconv.Itoa(SchemaCurrent) + `,"reticle_ranges":{},"banners":{},"equipment":{},"equipment_rule":` +
		strconv.Itoa(EquipmentRuleCurrent) + `}`
	if IndexCurrent([]byte(old)) {
		t.Fatal("an index without idle_effects is current")
	}
	raw, err := json.Marshal(NewIndex(nil, "test"))
	if err != nil {
		t.Fatal(err)
	}
	if !IndexCurrent(raw) {
		t.Fatalf("a new index is stale: %s", raw)
	}
}

// TestFunctionName: the engine names the Shock Rifle's functions use resolve; another StringID is
// written as #<hex>.
func TestFunctionName(t *testing.T) {
	for v, want := range map[uint32]string{
		0x4e2fc981: "ready", 0x675ab858: "is_reloading", 0x90c79b38: "primary_ammunition", 0x734ac9f4: "camo",
		0xa4878874: "fx_ready", 0x0fe77f9b: "fx_reloading", 0x822d49f9: "fx_ammo", 0x118a9c27: "#118a9c27", 0: "",
		0x8fb04cfa: "fx_reload", 0xb2461bde: "fx_camo_off", 0xa0f2fb11: "animation_event_function_variant_switch", 0xe56b152f: "alt_fire",
	} {
		if got := functionName(v); got != want {
			t.Errorf("functionName(%08x) = %q, want %q", v, got, want)
		}
	}
}

// TestMappingOf: the identity 0..1 reads as no mapping; the Heatwave's `fx_camo_off` mapping
// (2ac9c2ff, function 10: a one-piece multi-spline, -x + 1) decodes to its line; an undecoded kind
// is reported.
func TestMappingOf(t *testing.T) {
	hexBytes := func(s string) []byte {
		b, err := hex.DecodeString(s)
		if err != nil {
			t.Fatal(err)
		}
		return b
	}
	if m, ok := mappingOf(hexBytes("00340000000000000000803f0000000000000000000000000000000000000000")); m != nil || !ok {
		t.Errorf("identity: %+v, %v", m, ok)
	}
	if m, ok := mappingOf(nil); m != nil || !ok {
		t.Errorf("none: %+v, %v", m, ok)
	}
	m, ok := mappingOf(hexBytes("08340000000000000000803f00000000000000006f12833a77be7f3f14000000010000000400003fffff7f7f000080bf0000803f"))
	if !ok || m == nil || m.Type != 8 || m.Min != 0 || m.Max != 1 || len(m.Curves) != 1 || len(m.Curves[0]) != 1 ||
		len(m.Curves[0][0].Coefs) != 2 || m.Curves[0][0].Coefs[0] != -1 || m.Curves[0][0].Coefs[1] != 1 {
		t.Fatalf("fx_camo_off: %+v, %v", m, ok)
	}
	if _, ok := mappingOf(hexBytes("03340000000000000000803f0000000000000000000000000000000000000000")); ok {
		t.Error("a periodic mapping read")
	}
}

func TestIdleEffectVariantsIndex(t *testing.T) {
	e := IdleEffect{Effect: "test"}
	setIdleVariants(&e, []uint32{1, 0x1ec48c7a}, 1)
	b, err := json.Marshal(e)
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]json.RawMessage
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	if string(got["variants"]) != `["00000001","1ec48c7a"]` || string(got["drawnVariant"]) != `"00000001"` {
		t.Fatalf("index: %s", b)
	}
	empty, err := json.Marshal(IdleEffect{})
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(empty, &got); err != nil {
		t.Fatal(err)
	}
	var fields map[string]json.RawMessage
	_ = json.Unmarshal(empty, &fields)
	if _, ok := fields["variants"]; ok {
		t.Fatalf("empty variants: %s", empty)
	}
}

// The location `replace` is the attachment's own marker (the Oddball skull's fx_root c510bc96);
// any other location, and `replace` on an attachment without a marker, stays as it is.
func TestAttachmentLocationReplace(t *testing.T) {
	if got := attachmentLocation(0x54b94882, 0xc510bc96); got != 0xc510bc96 {
		t.Fatalf("replace at fx_root = %08x, want c510bc96", got)
	}
	if got := attachmentLocation(0x69d15ac1, 0xc510bc96); got != 0x69d15ac1 {
		t.Fatalf("a named location moved: %08x", got)
	}
	if got := attachmentLocation(0x54b94882, 0xffffffff); got != 0x54b94882 {
		t.Fatalf("replace without a marker = %08x, want 54b94882", got)
	}
	if attachmentMarkers(0) != nil || len(attachmentMarkers(0xc510bc96)) != 1 {
		t.Fatal("attachmentMarkers")
	}
}

// The Spike detonation ab351e9c's global size scale 0.5 (effe root +0x3c) reaches every exported
// system as effectScale; the Frag 61b3e97b's 1 (and an unread 0) is left out, read as 1.
func TestWithEffectScaleExport(t *testing.T) {
	systems := []IdleSystem{{Event: 1}, {Event: 2}}
	withEffectScale(systems, &library.ParticleEffect{GlobalSizeScale: 0.5})
	for i, s := range systems {
		b, err := json.Marshal(s)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(b), `"effectScale":0.5`) {
			t.Fatalf("system %d: %s lacks effectScale 0.5", i, b)
		}
	}
	for _, scale := range []float32{1, 0, -1} {
		withEffectScale(systems, &library.ParticleEffect{GlobalSizeScale: scale})
		b, _ := json.Marshal(systems[0])
		if strings.Contains(string(b), "effectScale") {
			t.Fatalf("scale %v: %s carries effectScale", scale, b)
		}
	}
	withEffectScale(systems, nil) // no Library read: unchanged
}

// The Oddball effects' levels (bfcde6cd, 1bd5f740): 0 at 0, 1 at 15, 2 at 30 non-rendering, global
// size scale 1: nothing is drawn from 30 on. No non-rendering level past the first: no cutoff.
func TestLodCutoffOf(t *testing.T) {
	skull := &library.ParticleEffect{LodDistances: []float32{0, 15, 30}, LodNonRendering: []bool{false, false, true}, GlobalSizeScale: 1}
	if got := lodCutoffOf(skull); got != 30 {
		t.Fatalf("skull cutoff %v, want 30", got)
	}
	skull.GlobalSizeScale = 2
	if got := lodCutoffOf(skull); got != 60 {
		t.Fatalf("scaled cutoff %v, want 60", got)
	}
	if got := lodCutoffOf(&library.ParticleEffect{LodDistances: []float32{0}, LodNonRendering: []bool{true}}); got != 0 {
		t.Fatalf("one level: %v", got)
	}
}
