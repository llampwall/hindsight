// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weaponicons

// sight_regions.go: the model region a weapon's sight draws. A sight that carries an attachment
// object (`weapon attachment component/attachment object[]`) draws the weapon model's own `scope`
// region in its `scope` permutation, not the attachment object.
//
// Evidence (2026-12-02): the Bandit Evo (weap 6acdc44d) and the plain M392 (2fb21c87) share the
// hlmt fd84e103 and its `default` variant, which leaves region `scope` unresolved (permutation name
// 0, runtime index -1): the model alone draws no sight for either. Only the Evo's sight (west
// 9b219167) carries an attachment. Its object, bloc 0000c1f5 (a round grey hood on the non-coating
// surface shader 60d8819f), is the same object the Commando, Plasma Pistol, Needler, Disruptor and
// Bulldog sights name, so it is no particular weapon's sight. The model's region `scope` holds three
// permutations; drawn on the Evo in the viewer, `scope` (sections 230-231: a boxy housing with a
// square holographic window and a rear block with a knob, on the coating shader a12c98fe) matches
// the game's first-person Bandit Evo (Jordan's capture, 2026-12-02), and 3e62c641 and ee971fba are
// iron sights. INFERRED: the engine path from the attachment record to the permutation is not
// traced (its `Attachment Name` 4f19dc10 resolves to no name tried). The BR75's model has no
// `scope` permutation in that region (its default variant already draws its coated scope), so the
// rule leaves it as it is.

import (
	"context"
	"fmt"
	"log/slog"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// ForceSightRegions sets on arsenal `a`, for each weapon of `weaps`, the regions its sight draws
// (SightRegions), before the arsenal builds any of them; a weapon whose sight cannot be read keeps
// its variant's (logged).
func ForceSightRegions(ctx context.Context, a *himap.Arsenal, weaps []uint32) {
	for _, w := range weaps {
		raw, err := a.TagArme(w)
		if err != nil {
			continue
		}
		regions, err := SightRegions(raw, a.ExtraitTag)
		if err != nil {
			slog.WarnContext(ctx, "weapon sight unreadable: its model keeps its variant's regions", "weap", fmt.Sprintf("%08x", w), "err", err)
			continue
		}
		if len(regions) > 0 {
			a.ForceRegions(w, himap.VarianteModele(regions))
			slog.InfoContext(ctx, "weapon sight draws its model's scope region", "weap", fmt.Sprintf("%08x", w))
		}
	}
}

// regionScope is the StringID "scope": the region and the permutation the rule draws.
const regionScope uint32 = 0x8b65b2f8

// SightRegions returns the region -> permutation (StringIDs) weapon tag `weap`'s sight draws on its
// model: region `scope` in permutation `scope` when the sight carries an attachment object; nil
// otherwise, or when the weapon has no readable sight.
func SightRegions(weap []byte, extract func(uint32) ([]byte, error)) (map[uint32]uint32, error) {
	s, ok, err := ReadSight(weap, extract)
	if err != nil || !ok || len(s.Attachments) == 0 {
		return nil, err
	}
	return map[uint32]uint32{regionScope: regionScope}, nil
}
