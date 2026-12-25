// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"cmp"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"strconv"
	"strings"

	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/refdata"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
)

// weaponIconURLPrefix is the route prefix of the weapon icon set the build writes.
const weaponIconURLPrefix = "/static/weapons-assets/halo_infinite/jeu/"

type contextKillKey struct {
	killer string
	time   int64
}

// decorateContextKills stamps the per-kill facts that only the film decode knows
// (weapon, assist, damage shares) onto the kill events built from the death feed.
func decorateContextKills(film *contextFilm, events, rows []contextJSON, t0 int64) error {
	root, id := film.root, film.id
	var details []build.KillDetail
	if details = readKillDetails(root, id); details == nil {
		// No kill-details file at all. The match was stored before the build learned to
		// write one, or its decode left no publishable kill facts: the events keep their
		// death-feed identity and get no weapon. Rebuilding the match from its film
		// restores the details.
		slog.Info("kill feed details absent, serving kills without weapon", "match_id", id)
		return nil
	}
	details = refreshLegacyKillDetails(root, id, details)
	// The icon files through the built index.json. A set that is not built yet has no
	// index.json: the kills keep their label and get no icon URL, the same fallback as a
	// source the index does not name.
	icons := killIcons{}
	icons.feed, _ = weaponicons.KillfeedFiles(root.Dir())
	icons.contour, _ = weaponicons.WeaponKeyContourFile(root.Dir())
	byKey := map[contextKillKey]build.KillDetail{}
	conflicts := map[contextKillKey]bool{}
	for _, d := range details {
		key := contextKillKey{d.Killer, int64(d.TimeMS) - t0}
		if _, ok := byKey[key]; ok {
			conflicts[key] = true
		}
		byKey[key] = d
	}
	var kw *killWeapons
	for _, event := range events {
		if event["event_type"] != "kill" {
			continue
		}
		key := contextKillKey{textValue(event["actor_xuid"]), event["event_time_ms"].(int64)}
		detail, ok := byKey[key]
		if !ok || conflicts[key] {
			continue
		}
		// The damage source read again with today's tables (killSource), then a source several
		// weapons share named by the killer's own shots (killWeapons): kill_weapon.go is the one
		// place kill weapons are resolved; the ledger and its deaths read these events.
		weapon, sprite, candidates := killSource(detail)
		if candidates != nil {
			if kw == nil {
				kw = matchKillWeapons(root, id, film.full)
			}
			resolved, shared := kw.resolveContextAmong(weapon, candidates, textValue(event["actor_xuid"]), event["event_time_ms"].(int64), t0)
			if shared != nil {
				event["weapon_shared"] = shared
			} else if resolved != weapon {
				// The weapon's own kill feed icon; the Bandit Evo has none and keeps the one
				// it shares with the Bandit.
				weapon = resolved
				if s := killfeedSpriteOfWeaponKey()[resolved]; s != "" {
					sprite = s
				}
			}
		}
		detail.WeaponKey, detail.KillfeedSprite = weapon, sprite
		if weapon != "" {
			event["weapon_key"] = weapon
		}
		// The icon is a white mask carried by the alpha (the build drops the RGB), tinted
		// to the killer's team color client-side: always tinted when served.
		if url := icons.url(detail); url != "" {
			event["weapon_image_url"] = url
			event["weapon_image_tinted"] = true
		}
		// The weapon's one name (refdata.WeaponName). The damage table's own label
		// can name two weapons ("Bandit Evo / M392 Bandit"); it stays only where the film does not
		// settle which one it was, and for a source with no weapon key.
		label := detail.WeaponLabel
		if event["weapon_shared"] == nil {
			label = cmp.Or(refdata.WeaponName(weapon), label)
		}
		if label != "" {
			event["weapon_label"] = label
		}
		if detail.AssistState != "" {
			event["assist_state"] = detail.AssistState
		}
		if detail.AssistGamertag != "" {
			event["assist_gamertag"] = detail.AssistGamertag
			for _, row := range rows {
				if strings.EqualFold(textValue(row["gamertag"]), detail.AssistGamertag) {
					if team, e := strconv.Atoi(strings.TrimPrefix(textValue(row["team_side"]), "t")); e == nil {
						event["assist_team_id"] = team
					}
					break
				}
			}
		}
		if detail.KillerDamagePct != nil {
			event["killer_damage_pct"] = *detail.KillerDamagePct
		}
		if detail.AssistDamagePct != nil {
			event["assist_damage_pct"] = *detail.AssistDamagePct
		}
	}
	return nil
}

// readKillDetails reads the variant's kill-details.json. It returns nil (not an error)
// when the file is absent: that is the documented fallback, not a failure.
func readKillDetails(root *store.Root, id string) []build.KillDetail {
	raw, err := os.ReadFile(variantPath(root, id, "kill-details.json"))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		// An unreadable-but-present file would otherwise serve kills with no weapon and
		// no signal that the details were lost: log it before the degradation.
		slog.Warn("kill details unreadable, serving kills without weapon", "match_id", id, "err", err)
		return nil
	}
	var details []build.KillDetail
	if err := json.Unmarshal(raw, &details); err != nil {
		slog.Warn("kill details invalid, serving kills without weapon", "match_id", id, "err", err)
		return nil
	}
	return details
}
