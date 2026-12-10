// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

// pad_items.go — the effects an equipment item carries as its own object attachments while it sits
// on its pad: every base-class `eqip` (Threat Sensor 72b63d69, Repulsor 7ca85adc, Grappleshot
// 273fe0eb, Thruster 430dda48, the Drop Walls, 13 in all) attaches effe 7e955dc0 at its marker
// fx_root (c510bc96): system 0 a bracket reticle, system 1 the thin cyan vertical line (prt3
// dd5be119, billboard style 4), system 2 a floating equipment icon (infinite-library
// docs/research/equipment-pad-line.md Round 2, CONFIRMED by its raw sweep of all 116 eqip).
//
// The effect's root names a scale A override (+0x40): an object function whose value is the effect's
// input 13 in place of the attachment's primary scale. 7e955dc0's is `ground_pickup` (5810c712),
// which the equipment pad's script (hsc* b1cdc4ba, MPEquipmentPlacement) sets to 1, so the brackets'
// alpha2 = 1 - scale A is 0 on a pad. The view feeds that value (padItemEffects3d).

import (
	"context"
	"fmt"
	"log/slog"
	"sort"

	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// effeOffScaleAOverride is an `effe` root's scale A override, a StringID (Z-15 effe.xml; 7e955dc0
// names ground_pickup, 4181207b navpoint_icon: infinite-library equipment-pad-line.md R2.2).
const effeOffScaleAOverride = 0x40

// PadItemShot is what one equipment item carries while it sits on its pad: its attachments (each
// with its scale functions and the effect's own scale A override), the item's object functions, and
// each attachment marker's frame on the item's render model (model space at the rest pose, GLB axes).
type PadItemShot struct {
	Effects   []PadItemEffect      `json:"effects"`
	Functions []IdleFunction       `json:"functions"`
	Markers   map[string]PadOffset `json:"markers"`
	// Flares and Lights: the item's attachments that name a lens flare or a cheap light directly
	// (library.PartAttachment). The Active Camo pickup (eqip e7be9f5c) attaches lens ad46ef83 and
	// gldf edd08e1f, the Overshield (b781197a) lens 9632da23 and gldf ba2753f1, all at marker
	// b3f6c033 and scaled by primary scale 105e91da (the item's function invert(`on`), default 0).
	Flares []PadItemFlare `json:"flares,omitempty"`
	Lights []PadItemLight `json:"lights,omitempty"`
}

// PadItemFlare is a pad item's lens flare attachment: its marker and scale functions (by name) and
// the flare as the pad glow serves one (padFlare; an attachment has no radius modifier: zero).
type PadItemFlare struct {
	Marker string `json:"marker"`
	ScaleA string `json:"scaleA"`
	ScaleB string `json:"scaleB"`
	PadFlare
}

// PadItemLight is a pad item's cheap light attachment: its marker and scale functions (by name), the
// light as a shot effect's (shotLightOf: no event, no offset, both views) and its camera distance
// fade (start, end; gldf +0x94, +0x98).
type PadItemLight struct {
	Marker     string     `json:"marker"`
	ScaleA     string     `json:"scaleA"`
	ScaleB     string     `json:"scaleB"`
	CameraFade [2]float32 `json:"cameraFade"`
	ShotLight
}

// PadItemEffect is one attachment of a pad item: AnchorEffect's fields, plus the function the
// effect's root names as its scale A override ("" when it names none: the attachment's primary
// scale is input 13).
type PadItemEffect struct {
	AnchorEffect
	ScaleAOverride string `json:"scaleAOverride,omitempty"`
}

// readScaleAOverride reads an `effe` tag's scale A override StringID (0 for none).
func readScaleAOverride(raw []byte) (uint32, error) {
	root, err := rootOfSize(raw, effeRootSize)
	if err != nil {
		return 0, err
	}
	return root.StringID(effeOffScaleAOverride)
}

// readPadItems reads, for each equipment model key (an `eqip` pickup object, the Equipment table's
// values), the effects its object attachments name that the view can draw, into out.Effects and
// out.PadItems. A key whose tag, attachments or model do not read is left out (logged).
func readPadItems(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string, keys []string, out *ShotTable) error {
	r, done, err := openShotReader(ctx, a, gameRoot, module, dir)
	if err != nil {
		return err
	}
	defer done()
	sorted := append([]string{}, keys...)
	sort.Strings(sorted)
	if out.PadItems == nil {
		out.PadItems = map[string]PadItemShot{}
	}
	for _, key := range sorted {
		if _, read := out.PadItems[key]; read {
			continue
		}
		item, ok, err := r.padItem(ctx, key, out.Effects)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			slog.WarnContext(ctx, "pad item effects unreadable", "key", key, "err", err)
			continue
		}
		if ok {
			out.PadItems[key] = item
		}
	}
	slog.InfoContext(ctx, "pad item effects read", "items", len(keys), "with_effect", len(out.PadItems))
	return nil
}

// padItem reads one equipment object's pad effects; ok is false when it attaches none the view draws.
func (r shotReader) padItem(ctx context.Context, key string, effects map[string]ShotEffect) (PadItemShot, bool, error) {
	id, err := parseKey(key)
	if err != nil {
		return PadItemShot{}, false, err
	}
	raw, err := r.ix.Extract(id)
	if err != nil {
		return PadItemShot{}, false, err
	}
	scales, err := attachedScales(id, raw)
	if err != nil {
		return PadItemShot{}, false, err
	}
	parsed, err := library.ReadObjectEffects(id, raw)
	if err != nil {
		return PadItemShot{}, false, err
	}
	if scales == nil && len(parsed.Parts) == 0 {
		return PadItemShot{}, false, nil
	}
	out := PadItemShot{Markers: map[string]PadOffset{}}
	markers := map[uint32]bool{}
	if scales == nil {
		fns, err := weaponicons.ReadObjectFunctions(raw)
		if err != nil {
			return PadItemShot{}, false, err
		}
		scales = &AttachedScales{Functions: idleFunctions(fns)}
	}
	out.Functions = scales.Functions
	if err := r.padItemParts(ctx, parsed.Parts, &out, markers); err != nil {
		return PadItemShot{}, false, err
	}
	for _, at := range scales.Effects {
		fid, err := parseKey(at.Effect)
		if err != nil {
			return PadItemShot{}, false, err
		}
		ok, err := r.drawnEffect(ctx, fid, effects)
		if err != nil {
			return PadItemShot{}, false, err
		}
		if !ok {
			continue
		}
		e := PadItemEffect{AnchorEffect: at}
		fraw, err := r.ix.Extract(fid)
		if err != nil {
			return PadItemShot{}, false, err
		}
		over, err := readScaleAOverride(fraw)
		if err != nil {
			return PadItemShot{}, false, fmt.Errorf("effect %s: %w", at.Effect, err)
		}
		if over != 0 {
			e.ScaleAOverride = functionName(over)
		}
		out.Effects = append(out.Effects, e)
		if m, err := parseKey(at.Marker); err == nil {
			markers[m] = true
		}
	}
	if len(out.Effects) == 0 && len(out.Flares) == 0 && len(out.Lights) == 0 {
		return PadItemShot{}, false, nil
	}
	mode, ok := r.w.a.ModeleDeLArme(id)
	if !ok {
		return PadItemShot{}, false, fmt.Errorf("no render model")
	}
	ms, err := r.w.a.MarqueursDuModele(mode, markers)
	if err != nil {
		return PadItemShot{}, false, err
	}
	for _, m := range ms {
		k := fmt.Sprintf("%08x", m.Nom)
		if _, seen := out.Markers[k]; seen {
			continue // the first instance, as readModelMarker reads a marker
		}
		p, q := markerFrame(m.Model)
		out.Markers[k] = PadOffset{P: p, Q: q}
	}
	return out, true, nil
}

// padItemParts reads an item's lens flare and cheap light attachments (`parts`) into out.Flares and
// out.Lights, adding their markers to `markers`. A part whose tag does not read, or a flare with no
// drawn reflection, is left out (logged).
func (r shotReader) padItemParts(ctx context.Context, parts []library.PartAttachment, out *PadItemShot, markers map[uint32]bool) error {
	for _, p := range parts {
		marker, scaleA, scaleB := fmt.Sprintf("%08x", p.Marker), functionName(p.PrimaryScale), functionName(p.SecondScale)
		switch p.Group {
		case "lens":
			f, ok := padFlare(ctx, r.w.a, r.w, himap.EffectPart{Type: p.Tag})
			if !ok || len(f.Reflections) == 0 {
				continue
			}
			out.Flares = append(out.Flares, PadItemFlare{Marker: marker, ScaleA: scaleA, ScaleB: scaleB, PadFlare: f})
		case library.GroupCheapLight:
			raw, err := r.ix.Extract(p.Tag)
			if err != nil {
				return err
			}
			l, err := library.ReadCheapLight(p.Tag, raw)
			if err != nil {
				slog.WarnContext(ctx, "pad item light unreadable", "gldf", fmt.Sprintf("%08x", p.Tag), "err", err)
				continue
			}
			out.Lights = append(out.Lights, PadItemLight{Marker: marker, ScaleA: scaleA, ScaleB: scaleB, CameraFade: l.CameraFade, ShotLight: shotLightOf(p.Tag, l)})
		default:
			continue
		}
		markers[p.Marker] = true
	}
	return nil
}
