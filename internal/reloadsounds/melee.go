// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package reloadsounds

// melee.go extracts the Energy Sword's and the Gravity Hammer's swing: the weapon's own
// first-person rig posts its "melee_strike_1"/"melee_strike_2" clip (resolved through the
// graph's mode tree, `ClipRank`, never a stored (group, member)), and the clip's own
// weapon-tagged sound events — never the generic melee hit or the shared armor foley, both
// sourced elsewhere — become the swing's layered gesture, the same take-writing `reloadOf`
// already does for a reload.
//
// CONFIRMED (gamefiles, 2026-12-07): both weapons resolve melee_strike_1/_2 to their own graph,
// group 13, member 16/17 (no inherited parent in the installed game); the sword's strike_1 posts
// b84ba66e/7a0afded (frame 0), c754230d/25c91a9c (frame 0), the shared foley 42c713a2 (frame 25,
// excluded), the swing whoosh 26750db8 (frame 0), af64b18d/80934da4 (frame 20) - strike_2 swaps
// c754230d/25c91a9c for b5994fb8/907b90. The hammer's strike_1/_2 both post d5a9b517/d286880
// (frame 0), the generic hit 8042fd3c (frame 25, excluded), 862a3a51 (frame 99), the whoosh
// 26750db8 (frame 0).

import (
	"fmt"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// meleeWeapons names the two swing weapons whose jmad carries melee_strike clips with no reload:
// weapon tag -> its own first-person jmad.
var meleeWeapons = map[uint32]uint32{
	0x4ff3937e: 0xeda1ecbe, // Energy Sword
	0x841ac5e5: 0x8d3a2954, // Gravity Hammer
}

// meleeStrikeClips are the rig's two takes of a melee weapon's swing.
var meleeStrikeClips = []string{"melee_strike_1", "melee_strike_2"}

const (
	// meleeGenericHit is the shared melee hit every melee weapon's strike clip also posts
	// (census row "Melee swing (shared)", i08-sound-audit.md): sourced by the shooter's hit
	// sounds (hits.go), never here.
	meleeGenericHit = 0x8042fd3c
	// meleeSharedFoley is the throw/ready/melee rig's frame-18 armor foley (tags.go's
	// throwFoley18), shared across clips: sourced by footstepsounds, never here.
	meleeSharedFoley = 0x42c713a2
)

// excludeMeleeShared drops the generic hit and the shared armor foley from a strike clip's
// posted sounds, keeping its own weapon-tagged gesture (the swing whoosh included).
func excludeMeleeShared(s uint32) bool {
	return s != meleeGenericHit && s != meleeSharedFoley
}

// meleeFirstPerson reads one melee weapon's two strike takes from each sound's first-person event
// ("SFX Player Event Name"): what the swinging player himself hears. The world events play -5 dB
// where the player events play -16/-17 (the sword), and the sword's af64b18d and 80934da4 have a
// player event only (CONFIRMED with libtool, 2026-12-09). Nil when no strike posts a playable
// first-person sound.
func (b *builder) meleeFirstPerson(key string, jmad uint32) (map[string]Reload, error) {
	out, err := b.firstPersonClips(jmad, meleeStrikeClips, excludeMeleeShared)
	if err != nil {
		return nil, fmt.Errorf("reloadsounds: melee %s first person: %w", key, err)
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}

// melee reads one melee weapon's two strike takes into the manifest's Melee entry; nil when the
// installed game names neither clip.
func (b *builder) melee(key string, jmad uint32) (map[string]Reload, error) {
	raw, err := b.tags.Extract(jmad)
	if err != nil {
		return nil, fmt.Errorf("reloadsounds: melee %s: jmad %08x: %w", key, jmad, err)
	}
	g, err := himap.LitGrapheAnimation(jmad, raw)
	if err != nil {
		return nil, fmt.Errorf("reloadsounds: melee %s: %w", key, err)
	}
	out := map[string]Reload{}
	for _, clip := range meleeStrikeClips {
		rang, parent, ok := ClipRank(g, clip)
		if !ok {
			continue
		}
		gg := g
		if parent != 0 {
			praw, err := b.tags.Extract(parent)
			if err != nil {
				return nil, fmt.Errorf("reloadsounds: melee %s %s: parent %08x: %w", key, clip, parent, err)
			}
			if gg, err = himap.LitGrapheAnimation(parent, praw); err != nil {
				return nil, fmt.Errorf("reloadsounds: melee %s %s: %w", key, clip, err)
			}
		}
		r, err := b.reloadOf(gg, rang, clip, excludeMeleeShared, false)
		if err != nil {
			return nil, fmt.Errorf("reloadsounds: melee %s %s: %w", key, clip, err)
		}
		if len(r.Sounds) > 0 {
			out[clip] = r
		}
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}
