// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

// effect_scales.go — an effect's own scale A and B sources. The `effe` root names two object
// functions, its "scale A override" (+0x40) and "scale B override" (+0x44). When the effect is
// created with no scale function named by its creator (a weapon's firing effect: the barrel's
// caller names none; an object attachment names its own primary and secondary scale, and those
// win), the effect creator (exe 0x1404e0128 -> 0x1404dfc64) evaluates the two names on the object
// that owns the effect and stores them as the creation scales, inputs 13 and 14. With no override
// the scale stays the caller's 1. Read once, at creation. CONFIRMED (infinite-library
// docs/research/firing-effect-scales.md): the BR75's and MA40's 54e44bf4 names B = a7442a48, which
// both rifles export from zoom_level as min(1, 40 x zoom_level), and A = 8a55b5c9, from
// precision_aim_percent.
//
// The bake keeps the names on every shot effect, and, for a weapon whose firing effect names one,
// the weapon's object functions and its magnification levels (zoom_level's denominator); the view
// evaluates them at the shot (gameShotEffects3d `firingScales`).

import (
	"context"
	"fmt"
	"log/slog"
	"sort"

	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
)

// effeOffScaleBOverride is an `effe` root's scale B override, a StringID (Z-15 effe.xml; the scale A
// override is effeOffScaleAOverride, pad_items.go).
const effeOffScaleBOverride = 0x44

// readScaleOverrides reads an `effe` tag's scale A and scale B override StringIDs (0 for none).
func readScaleOverrides(raw []byte) (a, b uint32, err error) {
	root, err := rootOfSize(raw, effeRootSize)
	if err != nil {
		return 0, 0, err
	}
	if a, err = root.StringID(effeOffScaleAOverride); err != nil {
		return 0, 0, err
	}
	if b, err = root.StringID(effeOffScaleBOverride); err != nil {
		return 0, 0, err
	}
	return a, b, nil
}

// scaleOverrides fills every effect of `out` with its root's scale overrides, then gives each
// weapon whose firing effect names one its object functions and magnification levels. A tag that
// does not read leaves its effect or weapon without them (logged): the view keeps the scales at 1.
func (r shotReader) scaleOverrides(ctx context.Context, out *ShotTable) {
	keys := make([]string, 0, len(out.Effects))
	for k := range out.Effects {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	named := 0
	for _, k := range keys {
		e := out.Effects[k]
		id, err := parseKey(k)
		if err != nil {
			continue
		}
		raw, err := r.ix.Extract(id)
		if err != nil {
			continue
		}
		a, b, err := readScaleOverrides(raw)
		if err != nil {
			slog.DebugContext(ctx, "effect scale overrides unreadable", "effect", k, "err", err)
			continue
		}
		if a == 0 && b == 0 {
			continue
		}
		e.ScaleAOverride, e.ScaleBOverride = functionName(a), functionName(b)
		out.Effects[k] = e
		named++
	}
	weapons := 0
	for key, ws := range out.Weapons {
		fx, ok := out.Effects[ws.Firing]
		if ws.Firing == "" || !ok || (fx.ScaleAOverride == "" && fx.ScaleBOverride == "") {
			continue
		}
		fns, levels, err := r.weaponScaleSources(key)
		if err != nil {
			slog.WarnContext(ctx, "weapon functions unreadable: firing scales stay 1", "weapon", key, "err", err)
			continue
		}
		ws.Functions, ws.ZoomLevels = fns, levels
		out.Weapons[key] = ws
		weapons++
	}
	slog.InfoContext(ctx, "effect scale overrides read", "effects", named, "weapons", weapons)
}

// weaponScaleSources reads weapon `key`'s object functions and its magnification levels (0 when its
// aim assist block does not read: a vehicle weapon; the engine's zoom_level is then 0, its value
// with no level).
func (r shotReader) weaponScaleSources(key string) ([]IdleFunction, int, error) {
	id, err := parseKey(key)
	if err != nil {
		return nil, 0, err
	}
	raw, err := r.ix.Extract(id)
	if err != nil {
		return nil, 0, err
	}
	fns, err := weaponicons.ReadObjectFunctions(raw)
	if err != nil {
		return nil, 0, fmt.Errorf("object functions: %w", err)
	}
	levels := 0
	if aim, err := weaponicons.ReadAimAssist(raw); err == nil {
		levels = len(aim.Magnifications)
	}
	return idleFunctions(fns), levels, nil
}
