// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weaponicons

// reticle_screens.go — THE HIP RETICLES, read from the installed game into the HUD set as
// reticle-screens.json, which the viewer lays out and draws (web model/reticleScreens.ts).
//
// Each weapon's `weap` names its hip reticle screen (`player interface/hip fire reticle screen
// reference`, a `cusc`), and every one of those instantiates the shared reticle template cusc
// b12b25bd (over 4efa13cc), which holds the hit ticks (`hit_tick_list`) and the kill marker. The
// screens are read with himap's CUI reader (third_party/map-images/himap/cui_*.go, ported from the
// infinite-library) and expanded with their templates; each element is named "<defining
// screen>:<its id there>", so the template reads the same in every weapon. The file holds the
// template once and, per weapon family, the weapon's reticle fields (aim-assist and bloom
// diameters in pixels, the autoaim angle, the first barrel's error angle, the ui flags) and its own
// screen part: its elements, the template elements its screen overrides, its bindings,
// expressions, states and animations. Values only, read from the user's own install; nothing of
// it is shipped (infinite-library docs/research/hud-reticle.md has the decode).

import (
	"context"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/JGtm/halo-infinite-map-images/bitmapdecode"
	"github.com/JGtm/halo-infinite-map-images/himap"
	"github.com/JGtm/halo-infinite-map-images/library"
)

// ReticleScreensName is the HUD set's file of the reticle screens.
const ReticleScreensName = "reticle-screens.json"

// reticleTemplateScreens are the shared template (b12b25bd) and the screen it instantiates.
var reticleTemplateScreens = map[string]bool{"b12b25bd": true, "4efa13cc": true}

// Offsets in the `weap` root's `player interface` struct, relative to the hip reticle screen
// reference (the live tag: ui flags 0xbe4, screen 0xbfc, bloom 0xc18, aim assist 0xc20, ammo ticker
// 0xc74 on every weap). The screen is found by its group (the root's only `cusc` reference) and
// the ammo ticker's group is checked, so a moved struct is an error, never a misread.
const (
	hipOffFlags       = -0x18
	hipOffBloom       = 0x1c
	hipOffAimAssist   = 0x24
	hipOffAmmoTicker  = 0x78
	maxReticlePixels  = 4000
	groupReticleCusc  = "cusc"
	groupTickerBitmap = "bitm"
)

// ReticleSpecPart is a part of a screen's drawing spec (the shape the web reads).
type ReticleSpecPart struct {
	Nodes  []cuiSpecNode  `json:"nodes"`
	Binds  []cuiSpecBind  `json:"binds"`
	Exprs  []cuiSpecExpr  `json:"exprs"`
	Anims  []cuiSpecAnim  `json:"anims"`
	States []cuiSpecState `json:"states"`
}

func emptySpecPart() ReticleSpecPart {
	return ReticleSpecPart{Nodes: []cuiSpecNode{}, Binds: []cuiSpecBind{}, Exprs: []cuiSpecExpr{}, Anims: []cuiSpecAnim{}, States: []cuiSpecState{}}
}

// HipReticle is one weapon family's hip reticle: its fields and its own screen part.
type HipReticle struct {
	Weap            string     `json:"weap"`
	Screen          string     `json:"screen"`
	AimAssistPixels [2]float64 `json:"aimAssistPixels"`
	BloomPixels     [2]float64 `json:"bloomPixels"`
	AutoaimAngle    float64    `json:"autoaimAngle"`
	ErrorAngle      [2]float64 `json:"errorAngle"`
	// ErrorDecel, FiringPenalty, CrouchedPenalty: barrel 0's live error (BarrelShot): the error
	// fraction lost per second, and the fraction a shot adds as a function of the fraction before it
	// (absent: the weapon's block is empty and a shot adds nothing). The reticle's bloom angle is
	// lerp(ErrorAngle, clamp01(fraction)) (0x1406152a4, read by 0x140613a34 into the reticle's cone).
	ErrorDecel      float64                  `json:"errorDecel,omitempty"`
	FiringPenalty   *library.MappingFunction `json:"firingPenalty,omitempty"`
	CrouchedPenalty *library.MappingFunction `json:"crouchedPenalty,omitempty"`
	UIFlags         int                      `json:"uiFlags"`
	Spec            ReticleSpecPart          `json:"spec"`
	// Scope is the weapon's sight screen (`west` 0x1b8, sight.go), a key of ReticleScreens.Scopes;
	// empty when its sight names none. Mags are the sight's zoom levels (index = level - 1).
	Scope string    `json:"scope,omitempty"`
	Mags  []float64 `json:"mags,omitempty"`
	// AdsEnabled, AdsCurve and AdsCurveClamp are the sight's ADS fraction fields (Sight: west +0x188,
	// +0x18c), which with Mags give the reticle cones' zoom divisor d = 1 + (m - 1) x t (0x14049b57c).
	AdsEnabled    float64                  `json:"adsEnabled,omitempty"`
	AdsCurve      *library.MappingFunction `json:"adsCurve,omitempty"`
	AdsCurveClamp bool                     `json:"adsCurveClamp,omitempty"`
	// AimAssistFlags is weap +0xa40 "aim assist/flags": bit 0 set skips the aim cone's zoom divisor
	// (0x140613c04).
	AimAssistFlags int `json:"aimAssistFlags,omitempty"`
	// Magazine is the rounds the weapon's first magazine holds loaded (ReadMagazineSize); 0 for a
	// weapon without one. A screen's "hudweapon" magazine fill (#fb7c58fa) is the rounds in it over this.
	Magazine int `json:"magazine,omitempty"`
	// NoMagazine says the tag was read and its `magazines` block has no entry (ReadMagazineSize 0):
	// the weapon has no magazine, so the HUD never shows a magazine count for it. Absent with no
	// Magazine: the tag's magazines were not read, the weapon is unknown (the viewer's film rule).
	NoMagazine bool `json:"noMagazine,omitempty"`
	// ChargeSeconds is the charging time of its first charging trigger (`new triggers` +0x20), the time
	// the screen's `charge` takes from 0 to 1; 0 for a weapon that does not charge.
	ChargeSeconds float64 `json:"chargeSeconds,omitempty"`
}

// ReticleScreens is reticle-screens.json. Bitmaps maps each bitmap a screen draws ("eb1ce02e") to its
// file in the HUD set.
type ReticleScreens struct {
	// Version is ReticleScreensVersion when written; an older file makes the HUD set stale (HudSetReady).
	Version  int                   `json:"version"`
	Template ReticleSpecPart       `json:"template"`
	Weapons  map[string]HipReticle `json:"weapons"`
	Bitmaps  map[string]string     `json:"bitmaps"`
	// Scopes are the sights' screens by cusc id, each whole (its templates expanded): the screen the
	// game draws over the zoomed view (several weapons share one, the small arms' 148ef8dc).
	Scopes map[string]ReticleSpecPart `json:"scopes"`
	// Hud are the player HUD's own screens by cusc id, each whole: the shield bar screen 9299c419
	// (hudScreens). Their bitmaps are written and listed in Bitmaps as the reticles' are.
	Hud map[string]ReticleSpecPart `json:"hud"`
	// Strings are the English texts of the text widgets' `prop_text_id` ("#6e748641": "Mag"), read from
	// the string lists (`uslg`) their screens name (readReticleStrings). A text may hold a token naming
	// a formatter of its screen (U+E305 and eight characters, the reticleScreens.ts engine reads it).
	Strings map[string]string `json:"strings,omitempty"`
	// BitmapSizes are each Bitmaps entry's own size [w, h], for a quad that sets none (it draws at
	// its bitmap's size, and a stack lays it out at that size: the S7's zoom tabs).
	BitmapSizes map[string][2]int `json:"bitmapSizes,omitempty"`
	// Warps are the HUD globals' `warp params[]` entries (`uihg 0000397e`, hud_warp.go) by name as 8
	// hex digits: the ellipsoid each screen's `warpdataname` bends it through.
	Warps map[string]HudWarpParams `json:"warps"`
	// Layout is the weapon corner's layout record by screen id ("ecab1ddc"), solved by the Library's
	// CUI layout solver (hud_layout.go).
	Layout map[string]CornerLayout `json:"layout"`
	// stringLists are the `uslg` tags the screens name, gathered while reading them.
	stringLists map[uint32]bool
}

// ReticleBitmapFile is the HUD set's file of a reticle screen's bitmap (the kill burst keeps its
// own name, ReticleKillBurst.png).
func ReticleBitmapFile(id uint32) string {
	if id == reticleKillBurstTag {
		return "ReticleKillBurst.png"
	}
	return fmt.Sprintf("reticle-%08x.png", id)
}

// IsReticleBitmapFile: name is a file ReticleBitmapFile names.
func IsReticleBitmapFile(name string) bool {
	hexID, ok := strings.CutSuffix(strings.TrimPrefix(name, "reticle-"), ".png")
	// A sprite frame's file: reticle-<id>-<frame>.png (writeBitmapFramesSized).
	if id, frame, isFrame := strings.Cut(hexID, "-"); isFrame {
		if n, err := strconv.Atoi(frame); err != nil || n < 1 || n > 255 {
			return false
		}
		hexID = id
	}
	if !ok || len(hexID) != 8 || !strings.HasPrefix(name, "reticle-") {
		return false
	}
	_, err := strconv.ParseUint(hexID, 16, 32)
	return err == nil
}

// readHipFields reads a `weap` tag's hip reticle screen and the fields beside it; ok is false when
// the weapon names no hip reticle screen.
func readHipFields(tag []byte) (h HipReticle, screen uint32, ok bool, err error) {
	w, err := openSightTag(tag)
	if err != nil {
		return h, 0, false, err
	}
	var found []int
	for o := 0; o+refGroupOff+4 <= w.size; o += 4 {
		g := tag[w.abs+o+refGroupOff : w.abs+o+refGroupOff+4]
		if string([]byte{g[3], g[2], g[1], g[0]}) == groupReticleCusc || string(g) == groupReticleCusc {
			found = append(found, o)
		}
	}
	if len(found) == 0 {
		return h, 0, false, nil
	}
	if len(found) > 1 {
		return h, 0, false, fmt.Errorf("%d cusc references in the weap root, one expected", len(found))
	}
	off := found[0]
	if off+hipOffFlags < 0 || off+hipOffAmmoTicker+refGroupOff+4 > w.size {
		return h, 0, false, fmt.Errorf("hip reticle fields past the root")
	}
	screen, err = refOfGroup(tag, w.abs+off, groupReticleCusc)
	if err != nil || screen == 0 {
		return h, 0, false, err
	}
	if _, err := refOfGroup(tag, w.abs+off+hipOffAmmoTicker, groupTickerBitmap); err != nil {
		return h, 0, false, fmt.Errorf("ammo ticker beside the hip reticle: %w (layout moved)", err)
	}
	pair := func(o int) ([2]float64, error) {
		le := binary.LittleEndian
		a := float64(math.Float32frombits(le.Uint32(tag[w.abs+o:])))
		b := float64(math.Float32frombits(le.Uint32(tag[w.abs+o+4:])))
		if math.IsNaN(a) || math.IsNaN(b) || a < 0 || b < a || b > maxReticlePixels {
			return [2]float64{}, fmt.Errorf("reticle diameter [%g, %g] out of range (layout moved)", a, b)
		}
		return [2]float64{roundF32(a), roundF32(b)}, nil
	}
	if h.BloomPixels, err = pair(off + hipOffBloom); err != nil {
		return h, 0, false, err
	}
	if h.AimAssistPixels, err = pair(off + hipOffAimAssist); err != nil {
		return h, 0, false, err
	}
	h.UIFlags = int(tag[w.abs+off+hipOffFlags])
	if h.AimAssistFlags, err = aimAssistFlagsOf(tag[w.abs : w.abs+w.size]); err != nil {
		return h, 0, false, err
	}
	h.Screen = fmt.Sprintf("%08x", screen)
	return h, screen, true, nil
}

// weapOffAimAssistFlags is the weap root's "aim assist/flags" byte (`libtool tag 2b1824d5 -grep
// "aim assist/"`: 0xa40, autoaim angle at 0xa44), the bit 0 the aim cone tests (0x140613c04).
const weapOffAimAssistFlags = 0xa40

// aimAssistFlagsOf reads the aim assist flags byte of a weap root block's bytes.
func aimAssistFlagsOf(root []byte) (int, error) {
	if weapOffAimAssistFlags >= len(root) {
		return 0, fmt.Errorf("aim assist flags at root %#x past the root (%d bytes)", weapOffAimAssistFlags, len(root))
	}
	return int(root[weapOffAimAssistFlags]), nil
}

// penaltyMapping decodes an accuracy penalty's error function (nil bytes: none).
func penaltyMapping(b []byte) (*library.MappingFunction, error) {
	if b == nil {
		return nil, nil
	}
	f, err := library.DecodeMappingFunction(nil, b)
	if err != nil {
		return nil, err
	}
	return &f, nil
}

// roundF32 widens a stored float32 to the shortest float64 that prints the same (0.55, not
// 0.550000011920929), so the file reads as the tag's values.
func roundF32(v float64) float64 {
	r, _ := strconv.ParseFloat(strconv.FormatFloat(v, 'g', -1, 32), 64)
	return r
}

// buildReticleScreens writes reticle-screens.json: the template and every weapon family's hip
// reticle (weaponFamilyTable).
func buildReticleScreens(ctx context.Context, ix *tagIndex, out string) (written, bytes int, err error) {
	extract := func(id uint32) ([]byte, error) {
		ref, ok := pickRef(ix.byID[id])
		if !ok {
			return nil, fmt.Errorf("tag %08x not found", id)
		}
		return ix.extract(ref)
	}
	r := ReticleScreens{Version: ReticleScreensVersion, Template: emptySpecPart(), Weapons: map[string]HipReticle{}, Bitmaps: map[string]string{}, Scopes: map[string]ReticleSpecPart{}}
	var template map[string]string
	for _, fam := range weaponFamilyTable {
		if err := ctx.Err(); err != nil {
			return 0, 0, err
		}
		ref, ok := pickRef(ix.byID[fam.ID])
		if !ok || ref.Group != "weap" {
			continue
		}
		raw, err := ix.extract(ref)
		if err != nil {
			return 0, 0, fmt.Errorf("weap %08x: %w", fam.ID, err)
		}
		h, screen, ok, err := readHipFields(raw)
		if err != nil {
			return 0, 0, fmt.Errorf("%s (weap %08x): %w", fam.Key, fam.ID, err)
		}
		if !ok {
			continue
		}
		a, err := ReadAimAssist(raw)
		if err != nil {
			return 0, 0, fmt.Errorf("%s: aim assist: %w", fam.Key, err)
		}
		h.AutoaimAngle = roundF32(a.AutoaimAngle)
		shot, err := ReadBarrelShot(raw)
		if err != nil {
			return 0, 0, fmt.Errorf("%s: barrel: %w", fam.Key, err)
		}
		h.ErrorAngle = [2]float64{roundF32(float64(shot.ErrorAngle[0])), roundF32(float64(shot.ErrorAngle[1]))}
		h.ErrorDecel = roundF32(float64(shot.ErrorDecelRate))
		// A penalty function of a type the reader refuses leaves that weapon's reticle at rest
		// (said once in the log), never the whole HUD set unbuilt.
		if h.FiringPenalty, err = penaltyMapping(shot.FiringPenalty); err != nil {
			slog.Warn("reticle: firing penalty function not read, the reticle stays at rest", "weapon", fam.Key, "err", err)
		}
		if h.CrouchedPenalty, err = penaltyMapping(shot.CrouchedPenalty); err != nil {
			slog.Warn("reticle: firing crouched penalty function not read", "weapon", fam.Key, "err", err)
		}
		h.Weap = fmt.Sprintf("%08x", fam.ID)
		spec, err := reticleSpecOf(screen, extract)
		if err != nil {
			return 0, 0, fmt.Errorf("%s: cusc %08x: %w", fam.Key, screen, err)
		}
		r.addStringLists(spec)
		own := emptySpecPart()
		if template == nil {
			template = map[string]string{}
			for _, n := range spec.Nodes {
				if reticleTemplateScreens[n.Screen] {
					b, _ := json.Marshal(n)
					template[n.ID] = string(b)
					r.Template.Nodes = append(r.Template.Nodes, n)
				}
			}
		}
		for _, n := range spec.Nodes {
			if !reticleTemplateScreens[n.Screen] {
				own.Nodes = append(own.Nodes, n)
				continue
			}
			// A template element the weapon's screen overrides is stored whole with the weapon.
			if b, _ := json.Marshal(n); template[n.ID] != string(b) {
				own.Nodes = append(own.Nodes, n)
			}
		}
		first := len(r.Weapons) == 0
		pick := func(screenID string) *ReticleSpecPart {
			if reticleTemplateScreens[screenID] {
				if first {
					return &r.Template
				}
				return nil
			}
			return &own
		}
		for _, b := range spec.Binds {
			if p := pick(b.Screen); p != nil {
				p.Binds = append(p.Binds, b)
			}
		}
		for _, e := range spec.Exprs {
			// An expression no element names (left over in a screen) is not kept.
			screenID, _, named := strings.Cut(e.ID, ":")
			if !named {
				continue
			}
			if p := pick(screenID); p != nil {
				p.Exprs = append(p.Exprs, e)
			}
		}
		for _, a := range spec.Anims {
			if p := pick(a.Screen); p != nil {
				p.Anims = append(p.Anims, a)
			}
		}
		for _, s := range spec.States {
			if p := pick(s.Trigger.Screen); p != nil {
				p.States = append(p.States, s)
			}
		}
		h.Spec = own
		if n, err := ReadMagazineSize(raw); err == nil {
			// Format 23: a tag read with no magazines entry is written as NoMagazine.
			if n > 0 {
				h.Magazine = n
			} else {
				h.NoMagazine = true
			}
		}
		if triggers, err := library.ReadWeaponChargingEffects(fam.ID, raw); err == nil {
			h.ChargeSeconds = chargeSecondsOf(triggers)
		}
		if err := r.addScope(&h, raw, extract); err != nil {
			return 0, 0, fmt.Errorf("%s: sight: %w", fam.Key, err)
		}
		r.Weapons[fam.Key] = h
	}
	if len(r.Weapons) == 0 {
		return 0, 0, fmt.Errorf("no weapon names a hip reticle screen")
	}
	r.Hud = map[string]ReticleSpecPart{}
	for _, id := range hudScreens {
		part, err := wholeSpecPart(&r, id, extract)
		if err != nil {
			return 0, 0, fmt.Errorf("hud screen cusc %08x: %w", id, err)
		}
		r.Hud[fmt.Sprintf("%08x", id)] = part
	}
	if r.Warps, err = readHudWarpsFrom(extract); err != nil {
		return 0, 0, err
	}
	corner, err := buildCornerLayout(ix, extract)
	if err != nil {
		return 0, 0, fmt.Errorf("weapon corner layout: %w", err)
	}
	r.Layout = map[string]CornerLayout{weaponCornerKey: corner}
	// The bitmaps the screens draw (textured and two-tone quads), as decoded; the kill burst is
	// written by buildReticleKillBurst.
	parts := []ReticleSpecPart{r.Template}
	for _, w := range r.Weapons {
		parts = append(parts, w.Spec)
	}
	for _, s := range r.Scopes {
		parts = append(parts, s)
	}
	for _, s := range r.Hud {
		parts = append(parts, s)
	}
	// The weapon corner's elements (its layout record's Spec): their bitmaps served, their texts read.
	parts = append(parts, corner.Spec)
	var drawn []string
	for _, p := range parts {
		for _, n := range p.Nodes {
			for _, v := range n.T {
				if hexID, isBitmap := strings.CutPrefix(v, "bitm:"); isBitmap {
					drawn = append(drawn, hexID)
				}
			}
		}
	}
	// And the weapon corner's digit sheets, which the layout record's numeric displays name
	// (served with their frames `<id>#<k>`, whether or not a served screen draws them).
	drawn = append(drawn, cornerDigitBitmaps(corner)...)
	// And the atlases the corner's sprite quads bind at run time (weapon contour, grenade and
	// equipment glyphs), which no spec node names.
	drawn = append(drawn, cornerItemBitmaps()...)
	for _, hexID := range drawn {
		if r.Bitmaps[hexID] != "" {
			continue
		}
		id, err := strconv.ParseUint(hexID, 16, 32)
		if err != nil || id == 0 {
			continue
		}
		name := ReticleBitmapFile(uint32(id))
		if uint32(id) != reticleKillBurstTag {
			n, b, err := writeScreenBitmap(ctx, ix, uint32(id), out, name)
			if err != nil {
				return 0, 0, fmt.Errorf("reticle bitmap: %w", err)
			}
			written += n
			bytes += b
			frames, sizes, fn, fb, err := writeBitmapFramesSized(ctx, ix, uint32(id), out)
			if err != nil {
				return 0, 0, fmt.Errorf("reticle bitmap frames: %w", err)
			}
			for k, v := range frames {
				r.Bitmaps[k] = v
			}
			for k, v := range sizes {
				if r.BitmapSizes == nil {
					r.BitmapSizes = map[string][2]int{}
				}
				r.BitmapSizes[k] = v
			}
			written += fn
			bytes += fb
		}
		r.Bitmaps[hexID] = name
		if w, h, err := bitmapSizeOf(ix, uint32(id)); err == nil {
			if r.BitmapSizes == nil {
				r.BitmapSizes = map[string][2]int{}
			}
			r.BitmapSizes[hexID] = [2]int{w, h}
		}
	}
	if err := r.readReticleStrings(ctx, ix, parts); err != nil {
		return 0, 0, err
	}
	for _, n := range corner.Spec.Nodes {
		if id := n.T["prop_text_id"]; id != "" && r.Strings[id] != "" {
			if corner.Strings == nil {
				corner.Strings = map[string]string{}
			}
			corner.Strings[id] = r.Strings[id]
		}
	}
	r.Layout[weaponCornerKey] = corner
	blob, err := json.Marshal(r)
	if err != nil {
		return 0, 0, err
	}
	blob = append(blob, '\n')
	if err := os.WriteFile(filepath.Join(out, ReticleScreensName), blob, 0o600); err != nil {
		return 0, 0, err
	}
	return written + 1, bytes + len(blob), nil
}

// ReticleScreensVersion is reticle-screens.json's format: 2 adds the sights' screens (Scopes, and each
// weapon's Scope and Mags), 3 the sprite sets' further frames (Bitmaps `<id>#<frame>`) and each weapon's Magazine, 4 the text
// widgets' Strings, 5 each bitmap's own size (BitmapSizes), 6 the HUD's own screens (Hud: the shield
// bar screen and its bitmaps), 7 the grenade slot screen in Hud (the weapon corner's slot backdrop
// and its bitmaps), 8 each weapon's live error fields (ErrorDecel, FiringPenalty, CrouchedPenalty),
// 9 the HUD wires screen 7f222033 in Hud (and its bitmaps 11a040bc, 707fe9a9), 10 each weapon's
// sight ADS fraction fields (AdsEnabled, AdsCurve, AdsCurveClamp) and aim assist flags, for the
// reticle cones' zoom divisor, 11 the HUD globals' warp entries (Warps), 12 the weapon corner's
// layout record (Layout, hud_layout.go) and its cradle screen 869eb7e0 in Hud, 13 the layout record's
// digits (each numeric display's sheet and characters, the ammo: cradle cases with their glyph
// cells in Cases.Digits, DigitGroups, Notes) and the digit sheets served with their frames, 14 what
// each corner widget draws (the layout record's Spec from cuiSpecOf, each widget's Node joining it,
// Parent and Bitmap, the elements' Strings, and the named run-time Bindings), its bitmaps served,
// 15 the weapon slot cases from per-instance solves (Cases.Slots, SlotInstances, each widget's
// Settled, Hidden and Instance, the icon boxes' stowed silhouette per slot) with the rest states
// (the pickup flash hidden at rest), 16 the layout record's color-setting visual states (Spec.States:
// the stowed slot's grey tint, which the solver does not apply), 17 the atlases the corner's sprite
// quads bind at run time served with their frames (cornerItemBitmaps: weapon contour bc17adf1, grenade
// a2dcd69e and baf9c258, equipment c6b7ad41), 18 each binding's comparisons (cuiSpecBind.Cmp: the
// ability slots' empty-state triggers on State and NumberOfDeployments), 19 the LB / RB labels
// (the layout record's Buttons and ButtonGlyphs, the gamepad glyph atlas 1814877d served with its
// frames), 20 a template's later instances as their own elements (ids "<screen>:<local>/<n>": the
// Stalker's four chevrons; 11 on its own branch), 21 frame 0 of a multi-image bitmap from its own resource (the MA40's
// contour, the Thruster; writeScreenBitmap), 22 each weapon's charging time (ChargeSeconds; 11 on
// feat/weapon-charge) with everything of 21; an older file (a file without it reads 0), or one
// whose layout record came from another solver
// revision (himap.CuiLayoutSolverRevision), is rebuilt once. The viewer's RETICLE_SCREENS_VERSION
// (web reticleScreens.ts) must equal it: a page that receives an older file fetches it again until
// the rebuilt one arrives. 23 writes NoMagazine for a weapon whose tag has
// no magazine entry, so "no magazine" and "not read" differ.
const ReticleScreensVersion = 23

// hudScreens are the player HUD's screens served whole in Hud: the shield bar screen `cusc 9299c419`
// (its data context `shieldbardc`; infinite-library docs/research/hud-shield-screen.md), and the
// weapon corner's grenade slot `cusc af8a25b4` (`ecab1ddc` -> abilities `26dfe4da`) over the ability
// slot template `bd9fbb75`, which the equipment slot `0b461a5f` instantiates too. The slot's
// backdrop (fill, dark center, bottom light) is the template's, the same in both (`libtool cui
// af8a25b4`, `cui 0b461a5f`), drawn from its bitmaps dd5dbc0a and 09904c52. And the HUD wires
// `cusc 7f222033` (the shield holder 1a714eb8's subscreen #4a8fbfac, template da5b721e), whose
// meshes are hud-wires.json (hud_wires.go). And the weapon corner's cradle `cusc 869eb7e0` (template
// of `ecab1ddc`, over the cradle `f79ae875`), for its frame rule bitmaps and weapon slot quads, which
// the corner's layout record (hud_layout.go) places.
var hudScreens = []uint32{0x9299c419, 0xaf8a25b4, 0x7f222033, 0x869eb7e0}

// wholeSpecPart reads screen `id` with its templates into one spec part, everything kept (its
// expressions named by an element only, as the scopes').
func wholeSpecPart(r *ReticleScreens, id uint32, extract func(uint32) ([]byte, error)) (ReticleSpecPart, error) {
	spec, err := reticleSpecOf(id, extract)
	if err != nil {
		return ReticleSpecPart{}, err
	}
	r.addStringLists(spec)
	part := emptySpecPart()
	part.Nodes = append(part.Nodes, spec.Nodes...)
	part.Binds = append(part.Binds, spec.Binds...)
	for _, e := range spec.Exprs {
		if strings.Contains(e.ID, ":") {
			part.Exprs = append(part.Exprs, e)
		}
	}
	part.Anims = append(part.Anims, spec.Anims...)
	part.States = append(part.States, spec.States...)
	return part, nil
}

// chargeSecondsOf is the charging time of the first trigger that names a charging effect, 0 without one.
func chargeSecondsOf(triggers []library.TriggerCharging) float64 {
	for _, t := range triggers {
		if t.Effect != 0 && t.Time > 0 {
			return roundF32(float64(t.Time))
		}
	}
	return 0
}

// reticleScreensCurrent says whether dir's reticle-screens.json is at ReticleScreensVersion.
func reticleScreensCurrent(dir string) bool {
	raw, err := os.ReadFile(filepath.Join(dir, ReticleScreensName))
	if err != nil {
		return false
	}
	var v struct {
		Version int `json:"version"`
		Layout  map[string]struct {
			Solver string `json:"solver"`
		} `json:"layout"`
	}
	if json.Unmarshal(raw, &v) != nil || v.Version != ReticleScreensVersion {
		return false
	}
	l, ok := v.Layout[weaponCornerKey]
	return ok && l.Solver == himap.CuiLayoutSolverRevision
}

// addScope reads the weapon's sight (sight.go) and, when it names a screen, records the screen's
// whole spec once in r.Scopes and the screen and zoom levels on h. A weapon without a sight has none,
// nor one whose sight does not read (a frame granting two sights, the Fusion Coil's generic prop frame:
// which one the game uses is not established, sight.go), logged.
func (r *ReticleScreens) addScope(h *HipReticle, weap []byte, extract func(uint32) ([]byte, error)) error {
	s, ok, err := ReadSight(weap, extract)
	if err != nil {
		slog.Warn("reticle screens: no scope", "weap", h.Weap, "err", err)
		return nil
	}
	if !ok {
		return nil
	}
	h.Mags = make([]float64, len(s.Magnifications))
	for i, m := range s.Magnifications {
		h.Mags[i] = roundF32(m)
	}
	h.AdsEnabled, h.AdsCurve, h.AdsCurveClamp = roundF32(s.AdsEnabled), s.AdsCurve, s.AdsCurveClamp
	if s.Screen == 0 {
		return nil
	}
	h.Scope = fmt.Sprintf("%08x", s.Screen)
	if _, done := r.Scopes[h.Scope]; done {
		return nil
	}
	part, err := wholeSpecPart(r, s.Screen, extract)
	if err != nil {
		return fmt.Errorf("cusc %s: %w", h.Scope, err)
	}
	r.Scopes[h.Scope] = part
	return nil
}

// reticleSpecOf reads screen `root` and the templates it instantiates, and the `cure` tables they
// name, into its drawing spec.
func reticleSpecOf(root uint32, extract func(uint32) ([]byte, error)) (cuiSpec, error) {
	tree, screens, err := expandCuiTree(root, extract)
	if err != nil {
		return cuiSpec{}, err
	}
	return reticleSpecOfTree(tree, screens, extract)
}

// expandCuiTree reads screen `root` and the templates it instantiates, expanded into one tree, with
// every screen read.
func expandCuiTree(root uint32, extract func(uint32) ([]byte, error)) (himap.CuiTree, map[uint32]himap.CuiScreen, error) {
	screens := map[uint32]himap.CuiScreen{}
	var readErr error
	lookup := func(id uint32) (himap.CuiScreen, bool) {
		if s, ok := screens[id]; ok {
			return s, true
		}
		raw, err := extract(id)
		if err != nil {
			return himap.CuiScreen{}, false
		}
		s, err := himap.ReadCuiScreen(raw)
		if err != nil {
			readErr = fmt.Errorf("cusc %08x: %w", id, err)
			return himap.CuiScreen{}, false
		}
		screens[id] = s
		return s, true
	}
	tree := himap.ExpandCuiScreen(root, lookup)
	if readErr != nil {
		return himap.CuiTree{}, nil, readErr
	}
	if len(tree.Nodes) == 0 {
		return himap.CuiTree{}, nil, fmt.Errorf("screen not found or empty")
	}
	return tree, screens, nil
}

// reticleSpecOfTree is reticleSpecOf on a tree expandCuiTree read.
func reticleSpecOfTree(tree himap.CuiTree, screens map[uint32]himap.CuiScreen, extract func(uint32) ([]byte, error)) (cuiSpec, error) {
	var cures, lists []uint32
	seen := map[uint32]bool{}
	for _, s := range screens {
		for _, l := range s.StringLists {
			if l.ID != 0 && l.Group == "uslg" {
				lists = append(lists, l.ID)
			}
		}
		for _, r := range s.Resources {
			if r.ID != 0 && !seen[r.ID] {
				seen[r.ID] = true
				cures = append(cures, r.ID)
			}
		}
	}
	sort.Slice(cures, func(i, j int) bool { return cures[i] < cures[j] })
	var tables []himap.CuiProperties
	for _, id := range cures {
		raw, err := extract(id)
		if err != nil {
			continue
		}
		p, err := himap.ReadCuiResources(raw)
		if err != nil {
			return cuiSpec{}, fmt.Errorf("cure %08x: %w", id, err)
		}
		tables = append(tables, p)
	}
	spec := cuiSpecOf(tree, screens, tables)
	spec.StringLists = lists
	return spec, nil
}

type cuiSpec struct {
	// StringLists are the `uslg` tags the screen and its templates name.
	StringLists []uint32
	Nodes       []cuiSpecNode
	Binds       []cuiSpecBind
	Exprs       []cuiSpecExpr
	Anims       []cuiSpecAnim
	States      []cuiSpecState
}

type cuiSpecNode struct {
	ID     string                `json:"id"`
	Parent string                `json:"parent,omitempty"`
	Order  int32                 `json:"order"`
	Type   string                `json:"type"`
	Name   string                `json:"name"`
	Screen string                `json:"screen"`
	R      map[string]float64    `json:"r,omitempty"`
	C      map[string][4]float64 `json:"c,omitempty"`
	T      map[string]string     `json:"t,omitempty"`
}

type cuiSpecBind struct {
	Target string `json:"target"`
	Prop   string `json:"prop"`
	// Source is the data-context property (Ctx) or the source element's property; SourceNode the
	// source element when it is one of the tree's (an expression, a number animator).
	Source     string `json:"source"`
	SourceNode string `json:"sourceNode,omitempty"`
	SourceType string `json:"sourceType,omitempty"`
	Conv       int    `json:"conv,omitempty"`
	// Cmp holds a "compare long" conversion's (operator, value) pairs (conversion 2): the ability
	// slot's states on State (operator 0, values 0, 2, 3, 4, 5) and NumberOfDeployments (operator 3
	// and 5, value 0), `libtool cui bd9fbb75`.
	Cmp    [][2]int32 `json:"cmp,omitempty"`
	Ctx    bool       `json:"ctx,omitempty"`
	Screen string     `json:"screen"`
}

type cuiSpecExpr struct {
	ID   string `json:"id"`
	Text string `json:"text"`
}

type cuiSpecAnim struct {
	Name   string         `json:"name"`
	Input  int            `json:"input"`
	Screen string         `json:"screen"`
	Tracks []cuiSpecTrack `json:"tracks"`
}

// cuiSpecTrack is one animated property: keys [t ms, value] (a color: [t, a, r, g, b]), t absolute
// from the animation's start; Fn holds, per key, the hex of a transition function other than the
// plain ramps (types 0 and 8), "" otherwise.
type cuiSpecTrack struct {
	Node       string      `json:"node"`
	Prop       string      `json:"prop"`
	Color      bool        `json:"color,omitempty"`
	Ending     int         `json:"ending,omitempty"`
	Iterations int32       `json:"iterations,omitempty"`
	Keys       [][]float64 `json:"keys"`
	Fn         []string    `json:"fn,omitempty"`
}

type cuiSpecState struct {
	Group   string      `json:"group"`
	Context string      `json:"context,omitempty"`
	Trigger cuiSpecBind `json:"trigger"`
	Anim    cuiSpecAnim `json:"anim"`
}

// cuiSpecOf turns an expanded screen into its spec: every element with its merged values (named
// resources resolved from the `cure` tables, the first table naming one wins), every binding,
// expression, visual state and overlay animation, keyframe times absolute in milliseconds.
// Ported from the infinite-library's `libtool cui -spec` (cmd/libtool/cui_spec.go).
func cuiSpecOf(t himap.CuiTree, screens map[uint32]himap.CuiScreen, tables []himap.CuiProperties) cuiSpec {
	n := himap.CuiName
	f32 := func(v float32) float64 { return roundF32(float64(v)) }
	reals := map[uint32]float64{}
	colors := map[uint32][4]float64{}
	for _, p := range tables {
		for _, v := range p.Longs {
			if _, ok := reals[v.Name]; !ok {
				reals[v.Name] = float64(v.Value)
			}
		}
		for _, v := range p.Reals {
			if _, ok := reals[v.Name]; !ok {
				reals[v.Name] = f32(v.Value)
			}
		}
		for _, v := range p.Colors {
			if _, ok := colors[v.Name]; !ok {
				colors[v.Name] = [4]float64{f32(v.A), f32(v.R), f32(v.G), f32(v.B)}
			}
		}
	}
	real := func(v float64, res uint32) float64 {
		if r, ok := reals[res]; ok && res != 0 {
			return r
		}
		return v
	}
	color := func(v [4]float64, res uint32) [4]float64 {
		if c, ok := colors[res]; ok && res != 0 {
			return c
		}
		return v
	}
	// instancesOf lists each screen's instances in tree order, and ordinal is an instance's place
	// among its screen's (0 the first). A template can be placed more than once: the Stalker's hip
	// screen 98d726d4 places bf243f01 four times under the reticle body (keys 483109bf74961363,
	// 44a1af52d12014f9, 44f868bf0cda237a, 4bfcd17d9596be8a; `libtool cui 98d726d4`), one chevron
	// each at 225, -45, 135 and 45 degrees.
	instancesOf := map[uint32][]int{}
	ordinal := make([]int, len(t.Instances))
	for i, in := range t.Instances {
		ordinal[i] = len(instancesOf[in.Screen])
		instancesOf[in.Screen] = append(instancesOf[in.Screen], i)
	}
	// id names an element by its defining screen and its id in that screen's own namespace, and
	// an element of a screen's later instance with "/<n>" after it (n = 2 for the second): every
	// instance has its own elements, and named alike they were one element in the viewer, so the
	// Stalker drew one chevron of four. An id that names no element prints as its raw value.
	id := func(v uint64) string {
		if v == 0 {
			return ""
		}
		if nd, ok := t.Node(v); ok {
			s := fmt.Sprintf("%08x:%016x", nd.Screen, t.Local(nd))
			if k := ordinal[nd.Instance]; k > 0 {
				s += fmt.Sprintf("/%d", k+1)
			}
			return s
		}
		return fmt.Sprintf("%016x", v)
	}
	// target names a binding's target: an element, or an animation driven through
	// prop_animation_input ("anim:<name>").
	target := func(raw, key uint64) string {
		if raw>>32 == 0 && raw != 0 {
			if _, ok := t.Node(raw ^ key); !ok {
				return "anim:" + n(uint32(raw))
			}
		}
		return id(raw ^ key)
	}
	var spec cuiSpec
	for _, nd := range t.Nodes {
		sn := cuiSpecNode{ID: id(nd.ID), Parent: id(nd.Parent), Order: nd.Order, Type: n(nd.Type), Name: n(nd.Name), Screen: fmt.Sprintf("%08x", nd.Screen)}
		p := nd.Props
		if len(p.Longs)+len(p.Reals) > 0 {
			sn.R = map[string]float64{}
		}
		for _, v := range p.Longs {
			sn.R[n(v.Name)] = real(float64(v.Value), v.Resource)
		}
		for _, v := range p.Reals {
			sn.R[n(v.Name)] = real(f32(v.Value), v.Resource)
		}
		for _, v := range p.Colors {
			if sn.C == nil {
				sn.C = map[string][4]float64{}
			}
			sn.C[n(v.Name)] = color([4]float64{f32(v.A), f32(v.R), f32(v.G), f32(v.B)}, v.Resource)
		}
		setT := func(k, v string) {
			if sn.T == nil {
				sn.T = map[string]string{}
			}
			sn.T[k] = v
		}
		for _, v := range p.TagRefs {
			setT(n(v.Name), fmt.Sprintf("%s:%08x", v.Value.Group, v.Value.ID))
		}
		for _, v := range p.StringIDs {
			setT(n(v.Name), n(v.Value))
		}
		for _, v := range p.ComponentPtrs {
			setT(n(v.Name), id(v.Component^t.Instances[nd.Instance].Key))
		}
		spec.Nodes = append(spec.Nodes, sn)
	}
	bind := func(b himap.CuiBinding, key uint64, screen uint32) cuiSpecBind {
		out := cuiSpecBind{Target: target(b.TargetID, key), Prop: n(b.TargetProperty), Source: n(b.SourceProperty),
			Conv: b.Conversion, Ctx: b.Flags&1 != 0, Screen: fmt.Sprintf("%08x", screen)}
		if b.SourceType != 0 {
			out.SourceType = n(b.SourceType)
		}
		if b.SourceID != 0 {
			if _, ok := t.Node(b.SourceID ^ key); ok {
				out.SourceNode = id(b.SourceID ^ key)
			} else if !out.Ctx {
				out.SourceType = n(b.SourceName)
			}
		}
		for _, c := range b.Comparisons {
			out.Cmp = append(out.Cmp, [2]int32{int32(c.Operator), c.Value})
		}
		return out
	}
	anim := func(a himap.CuiAnimation, key uint64, screen uint32) cuiSpecAnim {
		out := cuiSpecAnim{Name: n(a.Name), Input: a.Input, Screen: fmt.Sprintf("%08x", screen), Tracks: []cuiSpecTrack{}}
		for _, c := range a.Components {
			for _, kind := range []struct {
				props []himap.CuiAnimatedProperty
				color bool
			}{{c.Reals, false}, {c.Colors, true}} {
				for _, p := range kind.props {
					tr := cuiSpecTrack{Node: id(c.ID ^ key), Prop: n(p.Name), Color: kind.color, Ending: p.Ending, Iterations: p.Iterations, Keys: [][]float64{}}
					at := 0.0
					anyFn := false
					fns := make([]string, len(p.Keys))
					for i, k := range p.Keys {
						at += float64(k.Duration)
						if kind.color {
							c := color([4]float64{f32(k.Color[0]), f32(k.Color[1]), f32(k.Color[2]), f32(k.Color[3])}, k.Resource)
							tr.Keys = append(tr.Keys, []float64{at, c[0], c[1], c[2], c[3]})
						} else {
							tr.Keys = append(tr.Keys, []float64{at, real(f32(k.Real), k.Resource)})
						}
						if len(k.Transition) > 0 && k.Transition[0] != 0 && k.Transition[0] != 8 {
							fns[i] = hex.EncodeToString(k.Transition)
							anyFn = true
						}
					}
					if anyFn {
						tr.Fn = fns
					}
					out.Tracks = append(out.Tracks, tr)
				}
			}
		}
		return out
	}
	ids := make([]uint32, 0, len(screens))
	for sid := range screens {
		ids = append(ids, sid)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	// Each instance of a screen brings its bindings, expressions and states on its own elements. An
	// overlay animation is the screen's, played by name: a later instance's tracks join the first
	// instance's animation of that name, so playing it moves every instance.
	for _, sid := range ids {
		s := screens[sid]
		first := len(spec.Anims)
		for k, inst := range instancesOf[sid] {
			key := t.Instances[inst].Key
			for _, b := range s.Bindings {
				spec.Binds = append(spec.Binds, bind(b, key, sid))
			}
			for _, e := range s.Expressions {
				spec.Exprs = append(spec.Exprs, cuiSpecExpr{ID: id(e.ID ^ key), Text: e.Text})
			}
			for _, g := range s.StateGroups {
				ctx := ""
				if g.ContextID != 0 {
					ctx = id(g.ContextID ^ key)
				}
				for _, st := range g.States {
					spec.States = append(spec.States, cuiSpecState{Group: n(g.Name), Context: ctx, Trigger: bind(st.Trigger, key, sid), Anim: anim(st.Animation, key, sid)})
				}
			}
			o, ok := himap.CuiOverlayFor(s)
			if !ok {
				continue
			}
			for j, a := range o.Animations {
				if k == 0 {
					spec.Anims = append(spec.Anims, anim(a, key, sid))
				} else {
					spec.Anims[first+j].Tracks = append(spec.Anims[first+j].Tracks, anim(a, key, sid).Tracks...)
				}
			}
		}
	}
	return spec
}

// bitmapFrames reads a bitmap's header: the number of images it declares and, when it declares
// a reader of image k, each its own resource (holding the image inline, or a container whose own
// resources are its levels), decoded at its own record's size and format.
func bitmapFrames(ctx context.Context, ix *tagIndex, id uint32) (int, func(k int) (*image.NRGBA, error), error) {
	ref, err := ownedBitmapEntry(ix, id)
	if err != nil {
		return 0, nil, err
	}
	m, err := ix.open(ref.Module)
	if err != nil {
		return 0, nil, err
	}
	f, ok := ix.byEntry[ref.Module][ref.Entry]
	if !ok {
		return 0, nil, fmt.Errorf("bitm %08x: entry %d out of range", id, ref.Entry)
	}
	data, err := m.Extract(f)
	if err != nil {
		return 0, nil, err
	}
	body := data
	if n := f.HeaderSize + f.TagDataSize; n > 0 && n <= len(data) {
		body = data[:n]
	}
	h, err := readBitmHdr(body)
	if err != nil || h.count < 1 {
		return 0, nil, err
	}
	return h.count, func(k int) (*image.NRGBA, error) {
		// The resources are read only when an image is (a single image inline owns none).
		res, err := ownedResources(ctx, ix, id)
		if err != nil {
			return nil, err
		}
		if len(res) < h.count {
			return nil, fmt.Errorf("bitm %08x declares %d images and owns %d resources", id, h.count, len(res))
		}
		rec := h.off + k*40
		w, ht := int(binary.LittleEndian.Uint16(body[rec:])), int(binary.LittleEndian.Uint16(body[rec+2:]))
		fm, ok := bitmapdecode.Lookup(int(binary.LittleEndian.Uint16(body[rec+8:])))
		if !ok {
			return nil, fmt.Errorf("bitm %08x image %d: unsupported format", id, k)
		}
		px, err := resourceLevelPayload(m, res, k)
		if err != nil {
			return nil, fmt.Errorf("bitm %08x image %d: %w", id, k, err)
		}
		if len(px) == 0 {
			// A container: the image's mip levels are its own resources, smallest to largest (the
			// shield screen's hex layer eecc434e); mip 0 is the largest, read with its row layout.
			kids, err := m.Ressources(res[k])
			if err != nil || len(kids) == 0 {
				return nil, fmt.Errorf("bitm %08x image %d: an empty resource with no levels of its own", id, k)
			}
			best := kids[0]
			for _, r := range kids {
				if r.UncompSize > best.UncompSize {
					best = r
				}
			}
			octets, err := m.Extract(best)
			if err != nil {
				return nil, fmt.Errorf("bitm %08x image %d: %w", id, k, err)
			}
			px = best.Donnees(octets)
			return fm.Decode(px, w, ht, fm.ResourceLayout(len(px), w, ht))
		}
		img, err := decodeMip0(px, fm, w, ht)
		if err != nil {
			return nil, fmt.Errorf("bitm %08x image %d: %w", id, k, err)
		}
		return img, nil
	}, nil
}

// writeScreenBitmap writes bitm `id`'s first image as `name`. A bitmap whose header declares several
// images, each its own resource, writes image 0 from resource 0 at record 0's size (bitmapFrames, the
// read frames 1.. take): writeBitmapAsIs takes the resources for one image's levels and decodes the
// largest at record 0's size, which is image 0 only when no other image is larger (the equal-size
// zoom tabs 707a0e95), and noise for the weapon contour atlas bc17adf1 (frame 0 333x117, frame 8
// 366x148) and the equipment atlas c6b7ad41. Otherwise it is written as decoded when its pixels are
// inline or its levels are its resources (writeBitmapAsIs), else, for a container of its levels (the
// shield screen's hex layer eecc434e and red rim 6a4c867b), that image.
func writeScreenBitmap(ctx context.Context, ix *tagIndex, id uint32, out, name string) (int, int, error) {
	if count, frame, ferr := bitmapFrames(ctx, ix, id); ferr == nil && count > 1 {
		if img, ferr := frame(0); ferr == nil {
			return writeHudFile(out, name, img)
		}
	}
	n, b, err := writeBitmapAsIs(ctx, ix, id, out, name)
	if err == nil {
		return n, b, nil
	}
	count, frame, ferr := bitmapFrames(ctx, ix, id)
	if ferr != nil || count < 1 {
		return 0, 0, err
	}
	img, ferr := frame(0)
	if ferr != nil {
		return 0, 0, errors.Join(err, ferr)
	}
	return writeHudFile(out, name, img)
}

// bitmapFrameKey is reticle-screens.json's Bitmaps key of frame k (k >= 1) of a multi-image bitmap: a
// screen's `prop_sprite_frame` picks it ("707a0e95#2"); frame 0 keeps the bare id.
func bitmapFrameKey(hexID string, k int) string { return fmt.Sprintf("%s#%d", hexID, k) }

// writeBitmapFramesSized writes frames 1.. of a bitmap whose header declares several images (a sprite set:
// the S7 scope's zoom tabs 707a0e95 hold five), each its own resource holding the image inline,
// decoded at its own record's size and format (the read the team emblems and the Library's
// textures.CropSprite make). A single-image bitmap writes nothing. It returns each frame's key with
// its file and its size.
func writeBitmapFramesSized(ctx context.Context, ix *tagIndex, id uint32, out string) (map[string]string, map[string][2]int, int, int, error) {
	count, frame, err := bitmapFrames(ctx, ix, id)
	if err != nil || count <= 1 {
		return nil, nil, 0, 0, err
	}
	files := map[string]string{}
	sizes := map[string][2]int{}
	written, bytes := 0, 0
	for k := 1; k < count; k++ {
		img, err := frame(k)
		if err != nil {
			return nil, nil, 0, 0, err
		}
		w, ht := img.Bounds().Dx(), img.Bounds().Dy()
		name := fmt.Sprintf("reticle-%08x-%d.png", id, k)
		n, b, err := writeHudFile(out, name, img)
		if err != nil {
			return nil, nil, 0, 0, err
		}
		written += n
		bytes += b
		key := bitmapFrameKey(fmt.Sprintf("%08x", id), k)
		files[key] = name
		sizes[key] = [2]int{w, ht}
	}
	return files, sizes, written, bytes, nil
}

// addStringLists records the string lists (`uslg`) a screen's spec names.
func (r *ReticleScreens) addStringLists(spec cuiSpec) {
	if r.stringLists == nil {
		r.stringLists = map[uint32]bool{}
	}
	for _, id := range spec.StringLists {
		r.stringLists[id] = true
	}
}

// readReticleStrings fills Strings with the English text of every `prop_text_id` the parts' text
// widgets name, from the string lists their screens name (himap.StringListTexts: the index is the
// root's first TagBlock, the text the block of the first data reference, the languages in the
// tag's own order). The S7, Commando, Bandit Evo and small-arms scopes all name `uslg f4ac6941`.
// An id no list carries is left out (the widget then draws nothing).
func (r *ReticleScreens) readReticleStrings(ctx context.Context, ix *tagIndex, parts []ReticleSpecPart) error {
	want := map[uint32]string{}
	for _, p := range parts {
		for _, n := range p.Nodes {
			v := n.T["prop_text_id"]
			hexID, ok := strings.CutPrefix(v, "#")
			if !ok {
				continue
			}
			if id, err := strconv.ParseUint(hexID, 16, 32); err == nil && id != 0 {
				want[uint32(id)] = v
			}
		}
	}
	if len(want) == 0 {
		return nil
	}
	ids := make([]uint32, 0, len(r.stringLists))
	for id := range r.stringLists {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	r.Strings = map[string]string{}
	for _, id := range ids {
		if err := ctx.Err(); err != nil {
			return err
		}
		ref, ok := pickRef(ix.byID[id])
		if !ok {
			continue
		}
		m, err := ix.open(ref.Module)
		if err != nil {
			return fmt.Errorf("uslg %08x: %w", id, err)
		}
		f, ok := ix.byEntry[ref.Module][ref.Entry]
		if !ok {
			return fmt.Errorf("uslg %08x: entry %d out of range", id, ref.Entry)
		}
		texts, err := himap.StringListTexts(m, f)
		if err != nil {
			return fmt.Errorf("uslg %08x: %w", id, err)
		}
		for key, name := range want {
			if t, ok := texts[key][himap.CodeLangueEN]; ok {
				if _, done := r.Strings[name]; !done {
					r.Strings[name] = t
				}
			}
		}
	}
	return nil
}

// bitmapSizeOf is a bitmap's first image's size, from its header.
func bitmapSizeOf(ix *tagIndex, id uint32) (w, h int, err error) {
	ref, err := ownedBitmapEntry(ix, id)
	if err != nil {
		return 0, 0, err
	}
	m, err := ix.open(ref.Module)
	if err != nil {
		return 0, 0, err
	}
	f, ok := ix.byEntry[ref.Module][ref.Entry]
	if !ok {
		return 0, 0, fmt.Errorf("bitm %08x: entry %d out of range", id, ref.Entry)
	}
	data, err := m.Extract(f)
	if err != nil {
		return 0, 0, err
	}
	body := data
	if n := f.HeaderSize + f.TagDataSize; n > 0 && n <= len(data) {
		body = data[:n]
	}
	hd, err := readBitmHdr(body)
	if err != nil {
		return 0, 0, err
	}
	return hd.w, hd.h, nil
}
