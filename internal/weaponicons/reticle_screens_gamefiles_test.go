// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

//go:build gamefiles

package weaponicons

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestReticleScreensFromGame builds reticle-screens.json from the install and checks it against
// the infinite-library's read (`libtool cui 9bbb23ec -spec`, docs/research/hud-reticle.md): the
// template's 38 elements with the hit tick list and the kill animation, the BR75's fields and its
// 12 own elements, and every weapon family whose `weap` names a hip reticle screen. RETICLE_OUT
// keeps the file.
func TestReticleScreensFromGame(t *testing.T) {
	out := os.Getenv("RETICLE_OUT")
	if out == "" {
		out = t.TempDir()
	}
	ix := buildIndex("")
	n, _, err := buildReticleScreens(context.Background(), ix, out)
	// 127 before the grenade slot screen; it adds dd5dbc0a, 09904c52, 3b705542, 839cb492, 69c64b2c and
	// 0afb6816 with its six further frames (libtool bitmap: 7 records); db0acc6b was already written.
	// 141 with the HUD wires screen 7f222033 (format 9: its bitmaps 11a040bc and 707fe9a9).
	if err != nil || n != 141 {
		t.Fatalf("build: %d files, %v", n, err)
	}
	blob, err := os.ReadFile(filepath.Join(out, ReticleScreensName))
	if err != nil {
		t.Fatal(err)
	}
	var r ReticleScreens
	if err := json.Unmarshal(blob, &r); err != nil {
		t.Fatal(err)
	}
	t.Logf("%d bytes, %d weapons, template %d elements %d binds %d anims %d states", len(blob), len(r.Weapons), len(r.Template.Nodes), len(r.Template.Binds), len(r.Template.Anims), len(r.Template.States))
	if len(r.Template.Nodes) != 38 {
		t.Errorf("template elements %d, want 38", len(r.Template.Nodes))
	}
	hasList, hasKill := false, false
	for _, n := range r.Template.Nodes {
		hasList = hasList || n.Name == "hit_tick_list"
	}
	for _, a := range r.Template.Anims {
		hasKill = hasKill || (a.Name == "#7735873d" && len(a.Tracks) == 21)
	}
	if !hasList || !hasKill {
		t.Errorf("template: hit tick list %v, kill animation %v", hasList, hasKill)
	}
	br, ok := r.Weapons["hinf_br75"]
	if !ok {
		t.Fatal("no hinf_br75")
	}
	if br.Screen != "9bbb23ec" || br.AimAssistPixels != [2]float64{20, 70} || br.BloomPixels != [2]float64{20, 30} || br.UIFlags != 0x20 || br.AutoaimAngle != 0.038397245 {
		t.Errorf("BR75 fields %+v", br)
	}
	// The ui flags at weap +0xbe4 over the whole class: bit 5 (0x20, Don't animate Aim Assist) and bit
	// 4 (0x10, Don't animate bloom) keep a cone at the unzoomed field (web reticleCones).
	wantAim := map[string]bool{"hinf_br75": true, "hinf_s7_sniper": true, "hinf_energy_sword": true, "hinf_m41_spnkr": true, "hinf_fuel_rod_spnkr": true}
	wantBloom := map[string]bool{"hinf_energy_sword": true, "hinf_m41_spnkr": true, "hinf_fuel_rod_spnkr": true}
	for key, w := range r.Weapons {
		if got := w.UIFlags&0x20 != 0; got != wantAim[key] {
			t.Errorf("%s: aim cone flag %v, want %v (ui flags %#x)", key, got, wantAim[key], w.UIFlags)
		}
		if got := w.UIFlags&0x10 != 0; got != wantBloom[key] {
			t.Errorf("%s: bloom cone flag %v, want %v (ui flags %#x)", key, got, wantBloom[key], w.UIFlags)
		}
	}
	// Format 10: the zoom divisor's sight fields (BR75 west 00395385: enabled fraction 0.3, the
	// clamped multi-spline 0..1 at +0x18c, 2.5x) and the Bandit Evo's 1.6x; the aim assist flags byte
	// (weap +0xa40) per weapon, logged with the census.
	if br.AdsEnabled != 0.3 || br.AdsCurve == nil || br.AdsCurve.Type != 8 || !br.AdsCurveClamp || len(br.Mags) != 1 || br.Mags[0] != 2.5 {
		t.Errorf("BR75 zoom fields: enabled %g curve %+v clamp %v mags %v", br.AdsEnabled, br.AdsCurve, br.AdsCurveClamp, br.Mags)
	}
	if evo := r.Weapons["hinf_bandit_evo"]; len(evo.Mags) == 0 || evo.Mags[0] != 1.6 || evo.AdsCurve == nil {
		t.Errorf("Bandit Evo zoom fields: mags %v curve %+v", evo.Mags, evo.AdsCurve)
	}
	for key, w := range r.Weapons {
		curve := "none"
		if w.AdsCurve != nil {
			b, _ := json.Marshal(w.AdsCurve)
			curve = string(b)
		}
		t.Logf("%s: aim assist flags %#x, ui flags %#x, mags %v, ads enabled %g, curve %s clamp %v, scope %q", key, w.AimAssistFlags, w.UIFlags, w.Mags, w.AdsEnabled, curve, w.AdsCurveClamp, w.Scope)
	}
	if len(br.Spec.Nodes) != 12 {
		t.Errorf("BR75 own elements %d, want 12", len(br.Spec.Nodes))
	}
	// The bitmaps the weapons' hip and scope screens and the shield screen draw (99 written, plus 27
	// further frames of their sprite sets), and the template's kill burst.
	if len(r.Bitmaps) != 141 || r.Bitmaps["707a0e95#3"] != "reticle-707a0e95-3.png" || r.Bitmaps["eb1ce02e"] != "ReticleKillBurst.png" || r.Bitmaps["ea77a829"] != "reticle-ea77a829.png" {
		t.Errorf("bitmaps %v", r.Bitmaps)
	}
	// Every weap family of the registry but the unarmed one (the Fusion Coil included).
	// The sights' screens (sight.go): nine, the small arms sharing 148ef8dc; the S7's 9ff17183 at 5x
	// and 10x. The Fusion Coil's generic frame grants two sights and it gets none: it is carried and
	// thrown, with no aim down sights in play, so those references are leftover data.
	if s7 := r.Weapons["hinf_s7_sniper"]; s7.Scope != "9ff17183" || len(s7.Mags) != 2 || s7.Mags[0] != 5 || s7.Mags[1] != 10 {
		t.Errorf("S7 scope %q %v", s7.Scope, s7.Mags)
	}
	if len(r.Scopes) != 9 || len(r.Scopes["9ff17183"].Nodes) != 45 || r.Weapons["hinf_ma40_ar"].Scope != "148ef8dc" {
		t.Errorf("%d scopes, S7 %d elements, MA40 %q", len(r.Scopes), len(r.Scopes["9ff17183"].Nodes), r.Weapons["hinf_ma40_ar"].Scope)
	}
	// The magazines the screens' "hudweapon" fill is a fraction of (the S7's four-segment meter).
	if m, s := r.Weapons["hinf_ma40_ar"].Magazine, r.Weapons["hinf_s7_sniper"].Magazine; m != 36 || s != 4 {
		t.Errorf("magazines: MA40 %d, S7 %d", m, s)
	}
	// Format 23: a weapon whose tag has no magazine entry says so (the Plasma Pistol, the Library's
	// CONFIRMED case); a magazine weapon never does.
	if pp, ma := r.Weapons["hinf_plasma_pistol"], r.Weapons["hinf_ma40_ar"]; !pp.NoMagazine || pp.Magazine != 0 || ma.NoMagazine {
		t.Errorf("no magazine: Plasma Pistol %v (%d), MA40 %v", pp.NoMagazine, pp.Magazine, ma.NoMagazine)
	}
	// Format 11: the charging time, for the weapons that charge only.
	for key, w := range r.Weapons {
		want := map[string]float64{"hinf_plasma_pistol": 1.2, "hinf_ravager": 1.5}[key]
		if w.ChargeSeconds != want {
			t.Errorf("%s: charging time %g, want %g", key, w.ChargeSeconds, want)
		}
	}
	// The scope screens' labels, from the string list they name (uslg f4ac6941): the Commando's and
	// Bandit Evo's "Mag" and "Ammo", and the magnification: a token naming the screen's number
	// formatter (#9552d18e), then "x".
	if r.Strings["#6e748641"] != "Mag" || r.Strings["#8e7ba2d1"] != "Ammo" || !strings.HasPrefix(r.Strings["#4de2cf6d"], "\ue305") || !strings.HasSuffix(r.Strings["#4de2cf6d"], "x") {
		t.Errorf("strings %q", r.Strings)
	}
	if len(r.Weapons) != 29 {
		t.Errorf("%d weapons, want 29", len(r.Weapons))
	}
	// The shield bar screen, whole (`libtool cui 9299c419`: 57 elements with its template e84a6b22),
	// and the bitmaps it draws: the fill shape 43cb4f34, the hex layer eecc434e and its second frame,
	// the red rim 6a4c867b (resource-backed), the glow f47d743f.
	shield, ok := r.Hud["9299c419"]
	if !ok || len(shield.Nodes) != 57 {
		t.Fatalf("shield screen: %v, %d elements", ok, len(shield.Nodes))
	}
	for _, k := range []string{"43cb4f34", "eecc434e", "eecc434e#1", "6a4c867b", "f47d743f", "56fd7021", "30099cc7"} {
		if r.Bitmaps[k] == "" || r.BitmapSizes[k][0] == 0 {
			t.Errorf("shield bitmap %s: %q %v", k, r.Bitmaps[k], r.BitmapSizes[k])
		}
	}
	t.Logf("shield: %d binds %d anims %d states, %d bitmaps in all", len(shield.Binds), len(shield.Anims), len(shield.States), len(r.Bitmaps))
	// The weapon corner's grenade slot (`libtool cui af8a25b4`, over the template bd9fbb75): the
	// backdrop's three quads by name, and the root @e383dc whose tint and opacity the slot's states
	// set (the viewer's SLOT_ROOT, keyed by id: the installed template names it #79a28502, an
	// earlier one #f6def3be).
	slot, ok := r.Hud["af8a25b4"]
	if !ok {
		t.Fatal("grenade slot screen missing")
	}
	names := map[string]bool{}
	ids := map[string]string{}
	for _, n := range slot.Nodes {
		names[n.Name] = true
		ids[n.ID] = n.Name
	}
	for _, k := range []string{"#a4c50876", "#ce885514", "#02fb24f6"} {
		if !names[k] {
			t.Errorf("grenade slot element %s missing", k)
		}
	}
	if name, ok := ids["bd9fbb75:4de42b6148e383dc"]; !ok || name != "#79a28502" {
		t.Errorf("grenade slot root bd9fbb75:4de42b6148e383dc: %v %q", ok, name)
	}
	for _, k := range []string{"dd5dbc0a", "09904c52", "3b705542"} {
		if r.Bitmaps[k] == "" || r.BitmapSizes[k] != [2]int{160, 104} {
			t.Errorf("slot bitmap %s: %q %v", k, r.Bitmaps[k], r.BitmapSizes[k])
		}
	}
}

// TestStalkerChevronsFromGame reads the Stalker Rifle's hip screen 98d726d4: it places the chevron
// screen bf243f01 four times under the reticle body (`libtool cui 98d726d4`), so the spec holds four
// chevron containers (#79c57078, #3e2e1dc8, #2e9372a6, #a307d376) at 225, -45, 135 and 45 degrees, each
// with its own id and its own height bound to the bloom cone. Before format 11 the four shared one id.
func TestStalkerChevronsFromGame(t *testing.T) {
	ix := buildIndex("")
	extract := func(id uint32) ([]byte, error) {
		ref, ok := pickRef(ix.byID[id])
		if !ok {
			return nil, os.ErrNotExist
		}
		return ix.extract(ref)
	}
	spec, err := reticleSpecOf(0x98d726d4, extract)
	if err != nil {
		t.Fatal(err)
	}
	const local = "bf243f01:43a1a9e94abed340"
	rot := map[string]float64{}
	for _, n := range spec.Nodes {
		if strings.HasPrefix(n.ID, local) {
			rot[n.ID] = n.R["prop_rotation_z"]
		}
	}
	want := map[string]float64{local: 225, local + "/2": -45, local + "/3": 135, local + "/4": 45}
	if len(rot) != 4 {
		t.Fatalf("chevron containers %v, want %v", rot, want)
	}
	for id, r := range want {
		if got, ok := rot[id]; !ok || got != r {
			t.Errorf("%s: rotation %v (%v), want %v", id, got, ok, r)
		}
	}
	heights := map[string]bool{}
	for _, b := range spec.Binds {
		if strings.HasPrefix(b.Target, local) && b.Prop == "prop_height" && b.Source == "fovadjustedbloom_adjustedconeincanvasunitsx" {
			heights[b.Target] = true
		}
	}
	if len(heights) != 4 {
		t.Errorf("bloom-bound chevron heights %v, want all four", heights)
	}
}
