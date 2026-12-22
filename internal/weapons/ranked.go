// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

// ranked.go — the ranked weapon set: the models of the weapons ranked matches use, the subset
// the first load builds (the JobWeapons setup step) before the full library build
// (JobWeaponsFull) catches up with the rest of the catalog.

import (
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
)

// RankedKeys are the model keys of the weapons ranked matches use (17 of the catalog's ~115).
// Derived 2026-11-23 from Jordan's 26 stored ranked films (weapon pads, spawn loadouts, ground
// weapons and weapon pickups across Aquarius, Empyrean, Fortress, Lattice, Live Fire, Origin,
// Recharge, Serenity, Solitude, Streets, Vacancy), plus Jordan's list (Heatwave is on his list
// but in no stored film), plus the objective items. The first load (JobWeapons) builds these
// models; JobWeaponsFull builds the rest of the catalog after setup.
var RankedKeys = []string{
	"2b1824d5", // BR75
	"6acdc44d", // M392 Bandit
	"71ab0a2c", // M41 SPNKr
	"48c19d2d", // MA40 AR
	"f408190f", // Mk50 Sidekick
	"c3542946", // Plasma Pistol
	"0a1992bc", // S7 Sniper
	"9387a8b9", // Shock Rifle
	"1a22fee6", // Shock Rifle (second model)
	"adb78225", // Stalker Rifle
	"3e070217", // Vestige Carbine
	"fd98554c", // VK78 Commando
	"84bd29ed", // Disruptor
	"2ac9c2ff", // Heatwave (Jordan's list, in no stored film)
	"2a392328", // CTF flag
	"0017592c", // oddball
	"5ac6cfb2", // unnamed, picked up on Aquarius
}

// RankedForCatalog returns the ranked keys the catalog carries, in catalog order. A ranked key
// the catalog does not carry is not built; it is logged once at Info.
func RankedForCatalog(ctx context.Context, catalog []string) []string {
	keys, _ := buildKeysFor(catalog, RankedKeys)
	for _, k := range RankedKeys {
		if !slices.Contains(keys, k) {
			slog.InfoContext(ctx, "ranked weapon is not in the catalog", "weapon", k)
		}
	}
	return keys
}

// WeaponsLibraryPartial reports whether the weapons library's index.json is a partial build
// (the "partial" flag the ranked-only setup build sets): the rest of the catalog's models are
// still due from the full build (the server's JobWeaponsFull). A library whose index is absent
// or unreadable, or that predates the flag (no field), is not partial.
func WeaponsLibraryPartial(dataDir string) bool {
	raw, err := os.ReadFile(filepath.Join(LibraryDir(dataDir), "index.json"))
	if err != nil {
		return false
	}
	var idx struct {
		Partial bool `json:"partial"`
	}
	return json.Unmarshal(raw, &idx) == nil && idx.Partial
}
