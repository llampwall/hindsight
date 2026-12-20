// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// kill_effects.go: the weapon kill effects, the game menu's "Kill Effect" a player picks per
// weapon. Each is an `effe` the customization globals list (ocgd root +0x88,
// himap.Arsenal.EffetsDeMort, CONFIRMED by the Library); a player's film weapon table names the
// one he wears on each weapon (filmlook.Weapon.KillEffect, record +0x18). The whole class is read
// at build, every kill effect the game has, so any match's players find theirs in the index.
package weapons

import (
	"context"
	"fmt"
	"log/slog"
)

// killEffects reads every kill effect of the customization globals into out.Effects and
// out.KillEffects (keyed by effe, 8 hex digits). An effect with no particle system is left out
// (logged); the list unreadable leaves KillEffects nil (logged, not an error).
func (r shotReader) killEffects(ctx context.Context, out *ShotTable) error {
	if r.gm == nil || r.w.a == nil {
		return nil
	}
	ids, err := r.w.a.EffetsDeMort()
	if err != nil {
		slog.WarnContext(ctx, "kill effects: customization globals unreadable", "err", err)
		return nil
	}
	table := map[string]*ShieldBodyEffect{}
	for _, id := range ids {
		ok, err := r.drawnEffect(ctx, id, out.Effects)
		if err != nil {
			return err
		}
		key := fmt.Sprintf("%08x", id)
		if !ok || len(out.Effects[key].Systems) == 0 {
			slog.InfoContext(ctx, "kill effect has no particle system drawn", "effe", key)
			continue
		}
		// `replace` plays at the victim's fx_root (INFERRED: the kill effect is created on the dead
		// biped, as the shield's body effects are).
		table[key] = &ShieldBodyEffect{Effect: key, Locations: bodyLocations(out.Effects[key], spartanBodyMarkers["fx_root"])}
	}
	out.KillEffects = table
	slog.InfoContext(ctx, "kill effects read", "listed", len(ids), "drawn", len(table))
	return nil
}
