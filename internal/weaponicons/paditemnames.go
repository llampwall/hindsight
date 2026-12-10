// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weaponicons

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// padItemNameIDs are the short names of the pad item table's equipment and powerup entries: slot
// 7 of each item definition in hsc* a35c6ce9, which AssignItemFromDefinitionBase (0xa65d) copies
// into itemStringId and the pad navpoint's name label shows through Navpoint_SetDisplayText
// (hsc* c2cf3cf4 DisplayNavpoint 0xd330). CONFIRMED by the Library's new-decoder-manager,
// 2026-12-03 (pad-navpoint.md Round 7). A key is the murmur3 StringID of the name.
var padItemNameIDs = []string{"active_camo", "overshield", "quantum", "evade", "grapple", "knockback", "loc_sensor", "wall", "shroud", "threat_seeker", "repair_field"}

// padNavpointCurrent says whether dir's pad-navpoint.json carries the item names (itemNames, added
// 2026-12-03): a HUD set built before them is rebuilt once, the other icon sets are not.
func padNavpointCurrent(dir string) bool {
	raw, err := os.ReadFile(filepath.Join(dir, "pad-navpoint.json"))
	if err != nil {
		return false
	}
	var doc struct {
		ItemNames map[string]string `json:"itemNames"`
	}
	return json.Unmarshal(raw, &doc) == nil && doc.ItemNames != nil
}

// readPadItemNames returns the English text of each pad item short name, keyed by the name, read
// from the game's string tables (`uslg`). The first table carrying a key wins. A name no table
// carries is left out.
func readPadItemNames(ctx context.Context, ix *tagIndex) (map[string]string, error) {
	want := make(map[uint32]string, len(padItemNameIDs))
	for _, n := range padItemNameIDs {
		want[himap.CuiID(n)] = n
	}
	out := make(map[string]string, len(want))
	for _, ref := range ix.byGroup["uslg"] {
		if len(out) == len(want) {
			break
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		m, err := ix.open(ref.Module)
		if err != nil {
			return nil, fmt.Errorf("uslg %08x: %w", ref.ID, err)
		}
		f, ok := ix.byEntry[ref.Module][ref.Entry]
		if !ok {
			continue
		}
		texts, err := himap.StringListTexts(m, f)
		if err != nil {
			continue // a table that does not read leaves its keys to the others
		}
		for key, name := range want {
			if _, done := out[name]; done {
				continue
			}
			if t, ok := texts[key][himap.CodeLangueEN]; ok && t != "" {
				out[name] = t
			}
		}
	}
	return out, nil
}
