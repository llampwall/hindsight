// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// gadget_effects.go: the particle effects an equipment's in-hand gadget object attaches at its
// model's markers (the Active Camo's blue glow), read from the gadget `bloc`/`scen` the ability's
// `sofa` tag depends on, down to the IdleEffect numbers the view draws while the gadget is held.
//
// The gadget object reuses the pickup's own model, so its glow is exported under the family's
// MODEL KEY (the equipment table's value), first entry per key wins. Unlike a weapon, an
// attachment with no scaling function is kept: a gadget's glow has no scaling function (it is
// always on while the gadget is drawn), so unscaled attachments are not dropped.
package weapons

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"

	"github.com/llampwall/infinite-theater-3d/internal/refdata"
	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
)

// gadgetGroups are the tag groups a gadget object is drawn as: the `bloc` and `scen` a `sofa`
// tag depends on (the in-hand gadget is a separate object from the pickup).
var gadgetGroups = map[string]bool{"bloc": true, "scen": true}

// readGadgetEffects reads, per equipment family that maps to a model key, the effects its gadget
// object attaches and writes their files into dir. The map is never nil; a family whose gadget
// reads no effect is left out. First entry per model key wins.
func readGadgetEffects(ctx context.Context, a *himap.Arsenal, gameRoot, module, dir string, equipment map[string]string) (map[string][]IdleEffect, error) {
	ix, gm, err := openEffectModules(ctx, true, gameRoot, module)
	if err != nil {
		return nil, err
	}
	defer closeModuleIndex(ctx, ix)
	if gm == nil {
		return nil, fmt.Errorf("gadget effects: library readers unavailable")
	}
	defer func() { _ = gm.Close() }()
	families := refdata.Labels().EquipmentFamilies
	// A gadget's glow also carries its lens flares (the translocator's five on the forearm).
	w := effectWriter{a: a, dir: dir, written: map[string]bool{}, gm: gm, withFlares: true}
	out := map[string][]IdleEffect{}
	for _, e := range refdata.EquipmentEnergy().Entries {
		pickup, ok := e.PickupID()
		if !ok {
			continue
		}
		family, ok := families[pickup]
		if !ok {
			continue
		}
		modelKey, ok := equipment[family]
		if !ok {
			continue
		}
		if _, done := out[modelKey]; done {
			continue // first entry per model key wins
		}
		sofa, ok := hexID(e.Sofa)
		if !ok {
			slog.InfoContext(ctx, "gadget sofa unreadable", "family", family, "sofa", e.Sofa)
			continue
		}
		sofaRaw, err := ix.Extract(sofa)
		if err != nil {
			slog.InfoContext(ctx, "gadget sofa unreadable", "family", family, "sofa", fmt.Sprintf("%08x", sofa), "err", err)
			continue
		}
		deps, err := library.TagDependencies(sofaRaw)
		if err != nil {
			slog.InfoContext(ctx, "gadget sofa dependencies unreadable", "family", family, "sofa", fmt.Sprintf("%08x", sofa), "err", err)
			continue
		}
		gadget, group, err := singleGadgetDependency(deps)
		if err != nil {
			slog.InfoContext(ctx, "gadget sofa has no single bloc/scen dependency", "family", family, "sofa", fmt.Sprintf("%08x", sofa), "why", err.Error())
			continue
		}
		gadgetRaw, err := ix.Extract(gadget)
		if err != nil {
			slog.InfoContext(ctx, "gadget object unreadable", "family", family, "gadget", fmt.Sprintf("%08x", gadget), "err", err)
			continue
		}
		chain, err := gm.ObjectChain(gadget, group)
		if err != nil || chain.RenderModel == 0 {
			slog.InfoContext(ctx, "gadget object has no render model", "family", family, "gadget", fmt.Sprintf("%08x", gadget), "err", err)
			continue
		}
		// With the attachments' variant names: the view draws the family's own (held_equipment variant).
		parsed, err := library.ReadObjectEffectsWithVariants(gadget, gadgetRaw)
		if err != nil || len(parsed.Attachments) == 0 {
			slog.InfoContext(ctx, "gadget object has no readable attachments", "family", family, "gadget", fmt.Sprintf("%08x", gadget), "err", err)
			continue
		}
		fns, err := weaponicons.ReadObjectFunctions(gadgetRaw)
		if err != nil {
			slog.WarnContext(ctx, "gadget functions unreadable", "family", family, "gadget", fmt.Sprintf("%08x", gadget), "err", err)
			continue
		}
		effects, err := w.idleEffects(ctx, gadget, parsed, chain.RenderModel, fns, false, nil, 0)
		if err != nil {
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			slog.WarnContext(ctx, "gadget effects unreadable, skipped", "family", family, "gadget", fmt.Sprintf("%08x", gadget), "err", err)
			continue
		}
		if len(effects) > 0 {
			out[modelKey] = effects
		}
	}
	slog.InfoContext(ctx, "gadget effects read", "families", len(equipment), "with_effect", len(out))
	return out, nil
}

// singleGadgetDependency picks the single dependency of group `bloc` or `scen` from a `sofa` tag's
// dependency table; none, or more than one, is an error (the caller logs and skips).
func singleGadgetDependency(deps []library.TagDependency) (id uint32, group string, err error) {
	count := 0
	for _, d := range deps {
		if gadgetGroups[d.Group] {
			count++
			id, group = d.ID, d.Group
		}
	}
	switch count {
	case 1:
		return id, group, nil
	case 0:
		return 0, "", fmt.Errorf("no bloc or scen dependency")
	default:
		return 0, "", fmt.Errorf("%d bloc or scen dependencies", count)
	}
}
