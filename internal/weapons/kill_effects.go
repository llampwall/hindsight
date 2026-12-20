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
	listed, err := r.w.a.EffetsDeMort()
	if err != nil {
		slog.WarnContext(ctx, "kill effects: customization globals unreadable", "err", err)
	}
	ids := KillEffectClass(listed)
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

// catalogKillEffects are the GameCMS catalog's 39 Kill Effect items (Inventory/Weapon/FXDeath,
// each item's single FxIds entry, the effect itself), from the Library's item names table
// (infinite-library internal/viewer/itemnames.json, kill_fx:<effe>). Six of them have no ocgd
// +0x88 record (the 2024 HCS team effects among them: 2024 OpTic 66295a3c and 2024 FaZe 9a449882,
// worn in match 343ac86b, each referenced in the game files only by one comp), so the catalog
// completes the class.
var catalogKillEffects = []uint32{
	0x02b4b15d, // Neon End Credits
	0x0d9752e2, // Retopology
	0x0e4b859b, // Eagle Claw
	0x0f6f64b1, // 2024 Complexity
	0x1279322b, // Eminent Privateer
	0x155b1655, // 2024 Spacestation Gaming
	0x18f99077, // Rampant Betrayal
	0x1c1da4e9, // Biohazardous
	0x1d4793e8, // Perfect Decompilation
	0x299292e8, // Enlightened Blossoms
	0x2e3c823d, // The Entropy of Spring
	0x2e4b6058, // Spontaneous Combustion
	0x2faaaf8e, // 2024 Cloud9
	0x38bd3a83, // Revealed Truth
	0x3bfb7f0d, // Composition
	0x4057fd88, // 2024 Sentinels
	0x46a486fa, // Hidden Malignancy
	0x4d519a35, // Birthday Bash
	0x55cb821a, // Dragon's Embrace
	0x586f3537, // Escharum's Regards
	0x60f506b4, // Niflheim Fragmentation
	0x61616ad9, // Retrode Emulator
	0x66295a3c, // 2024 OpTic
	0x68ddc58f, // 2024 Quadrant
	0x80fa893c, // Judgment Phoenix
	0x81da9c1d, // Devilish Debt
	0x85087528, // Access Denied
	0x912a8b97, // Slipstream Endpoint
	0x9a2d435f, // Survival of the Fittest
	0x9a449882, // 2024 FaZe
	0x9a7fbaba, // Meteor Fall
	0xa6189f16, // Whisked Away
	0xcb8724b3, // Chill Out
	0xcd8b8069, // Radio Edit
	0xcdadf430, // Frostbite
	0xce451aa6, // State Collapse
	0xd37da856, // Battle Cross
	0xdd347884, // Synthetic Runtime
	0xfba18f63, // Venomous Harvest
}

// KillEffectClass is every kill effect: the customization globals' list (ocgd +0x88) then the
// catalog's items it lacks, each once.
func KillEffectClass(listed []uint32) []uint32 {
	seen := map[uint32]bool{}
	var out []uint32
	for _, id := range append(append([]uint32{}, listed...), catalogKillEffects...) {
		if !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	return out
}
