// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package ambience

import (
	"context"
	"fmt"
	"math"
	"os"
	"sort"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// TestForgeAmbientCatalog builds one Forge canvas and reads the Forge ambient catalog the build
// extracts with it: Base Air "Spire Collector Room" (e030798e) is lsnd d31abc09, whose one take is
// media 313602d4 at the chain sum the bank gives, and reverb "Exterior Open" (8f0ce31d) is snde
// a519ed76. With IT3D_ORIGIN_MVAR naming a copy of Origin's map.mvar, it also applies Origin's
// override to the canvas layout.
func TestForgeAmbientCatalog(t *testing.T) {
	root, err := himap.DeployRoot()
	if err != nil {
		t.Skipf("no installed game: %v", err)
	}
	dir := t.TempDir()
	res, err := Build(context.Background(), Options{GameRoot: root, OutDir: dir, Maps: []string{"fo09_academy", "fo08_wetland", "sgh_streets", "sgh_interlock"}})
	if err != nil {
		t.Fatal(err)
	}
	cat := res.Manifest.Forge
	if cat == nil {
		t.Fatalf("no forge catalog (skipped %v)", res.Skipped)
	}
	t.Logf("catalog: %d base air, %d sweeteners, %d reverbs, %d loops", len(cat.BaseAir), len(cat.Sweeteners), len(cat.Reverbs), len(cat.Loops))
	if got := cat.BaseAir["e030798e"]; got != "d31abc09" {
		t.Fatalf("Spire Collector Room -> %q, want d31abc09", got)
	}
	takes := cat.Loops["d31abc09"]
	if len(takes) != 1 || takes[0].Media != 0x313602d4 || takes[0].Channels != 4 {
		t.Fatalf("d31abc09 takes %+v, want one quad take of media 313602d4", takes)
	}
	bus := 0.0
	if takes[0].BusDB != nil {
		bus = *takes[0].BusDB
	}
	t.Logf("d31abc09: media %08x gainDb %v (normalizeDb %v) busDb %v total %v", takes[0].Media, takes[0].GainDB, takes[0].NormalizeDB, bus, takes[0].GainDB+bus)
	// Version 9: the Spire bed's chain normalizes (root actor-mixer 1a6c3e49) and its take's akd gain
	// is 2.3589 (+7.454 dB), on top of the -19 dB node chain; the bus path adds -5.
	if math.Abs(takes[0].NormalizeDB-7.4539) > 0.01 || math.Abs(takes[0].GainDB-(-11.546)) > 0.01 || math.Abs(bus-(-5)) > 0.01 {
		t.Errorf("d31abc09: gainDb %v normalizeDb %v busDb %v, want -11.55, +7.45, -5", takes[0].GainDB, takes[0].NormalizeDB, bus)
	}
	keys := make([]string, 0, len(res.Manifest.Maps))
	for k := range res.Manifest.Maps {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		bed := res.Manifest.Maps[k]
		for _, tk := range bed.Takes {
			b := 0.0
			if tk.BusDB != nil {
				b = *tk.BusDB
			}
			t.Logf("%s bed %s: media %08x gainDb %v (normalizeDb %v) busDb %v", k, bed.Loop, tk.Media, tk.GainDB, tk.NormalizeDB, b)
		}
	}
	if got := cat.Reverbs["8f0ce31d"]; got != "a519ed76" {
		t.Fatalf("Exterior Open -> %q, want a519ed76", got)
	}
	if _, ok := cat.BaseAir["bbb9960b"]; ok {
		t.Error("<default> names a loop")
	}
	path := os.Getenv("IT3D_ORIGIN_MVAR")
	if path == "" {
		return
	}
	mv, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	lay, ok, err := res.Manifest.VariantLayout("fo09_academy", mv)
	if err != nil || !ok {
		t.Fatalf("variant layout: %v %v", ok, err)
	}
	if lay.Fallback != "d31abc09" || lay.Sweetener != "" || lay.FallbackReverb != "a519ed76" {
		t.Fatalf("Origin layout: fallback %s sweetener %q reverb %s", lay.Fallback, lay.Sweetener, lay.FallbackReverb)
	}
	t.Logf("Origin: fallback %s gain %v mix state %s", lay.Fallback, lay.Gains[lay.Fallback], lay.MixState)
	// The placed looping-sound objects (forge_fx.go): the catalog's totals, the loops with no
	// attenuation, and each of Origin's emitters with its chain.
	noAtten := []string{}
	for _, loop := range cat.FXObjects {
		if _, ok := cat.FXFalloffs[loop]; !ok {
			noAtten = append(noAtten, loop)
		}
	}
	sort.Strings(noAtten)
	t.Logf("fx catalog: %d object types with a loop, %d loops, %d without attenuation %v", len(cat.FXObjects), len(cat.FXFalloffs)+len(noAtten), len(noAtten), noAtten)
	types := map[string]int{}
	for _, e := range lay.Emitters {
		var typeID string
		for food, loop := range cat.FXObjects {
			if loop == e.Loop {
				typeID += food + " "
			}
		}
		types[e.Loop]++
		tk := cat.Loops[e.Loop]
		media := []string{}
		for _, x := range tk {
			media = append(media, fmt.Sprintf("%08x", x.Media))
		}
		b := "none"
		if tk[0].BusDB != nil {
			b = fmt.Sprintf("%v", *tk[0].BusDB)
		}
		rng := "none"
		if f, ok := cat.FXFalloffs[e.Loop]; ok && len(f.Volume) > 0 {
			rng = fmt.Sprintf("%v .. %v (lp %d hp %d pts)", f.Volume[0], f.Volume[len(f.Volume)-1], len(f.LowPass), len(f.HighPass))
		}
		t.Logf("emitter obj %d types [%s] pos %.2f lsnd %s media %v (%d takes) gainDb %v (normalizeDb %v) busDb %s bus %s atten %s absentIn %v",
			e.Object, typeID, e.Position, e.Loop, media, len(tk), tk[0].GainDB, tk[0].NormalizeDB, b, tk[0].Bus, rng, e.AbsentIn)
	}
	// 35 emitters (CONFIRMED 2026-12-07): beyond the Insect Swarm, Butterflies and the Energy
	// Spirals, Origin places more FX objects whose effect starts a loop (libtool tag: Holograms
	// Pillar Glow 5623af3c effe 4247fe1b -> lsnd f61cea94, Energy Barrier 32x64 aa607b04 effe
	// aae1d7a2 -> d330df4e, Plasma Beam Full 8x16 ecc96178 effe 6a59a8f1 -> 3c2611e7, Energy Stream
	// Long/Short 02, Rear Thrusters Extra Large, Covenant Thrusters), plus food 7e88be6f (effe
	// 2d5688c1 -> lsnd 519d0a33, "Spire Collector Room"), missed until forgeModules' search path
	// included common-rtx-new.module (its sbnk a6f69bda lives only there, `libtool where 519d0a33
	// a6f69bda`).
	want := map[string]int{"54dfd450": 1, "f017ac99": 1, "9575e618": 2, "0e17e492": 3, "f61cea94": 4, "d330df4e": 10,
		"3c2611e7": 4, "8ab50b42": 4, "33977c18": 3, "8aa85f4e": 1, "b8108905": 1, "519d0a33": 1}
	if len(lay.Emitters) != 35 || len(types) != len(want) {
		t.Errorf("Origin emitters %d by loop %v, want 35 %v", len(lay.Emitters), types, want)
	}
	for l, n := range want {
		if types[l] != n {
			t.Errorf("loop %s: %d emitters, want %d", l, types[l], n)
		}
	}
}
