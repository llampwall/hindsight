//go:build research

package grammar

// explo_touches_armes_research_test.go (LOCAL-CHANGE Installation 08, 2026-12-09) : M7 of the
// explo_touches instrument, PER WEAPON (Disruptor, Cindershot). Question from a stats reader:
// can a film give per-weapon accuracy (shots hit / shots fired) for these two projectile weapons?
//
// For each target weapon W (name from filmshell.NomDArme on the shot's WeaponID):
//   - shots  : 0xD2 t36 shots fired with W.
//   - inWin  : non-biped-responsible damage_aftermath (ref1 present, not a biped: the projectile)
//              with a W shot in the flight window [ts-W, ts]; witness = the same count shifted +3 s.
//   - uniq   : of inWin, how many have exactly ONE distinct W shooter in the window.
//   - tag    : the damage source tag (damagetag label) names W. Counted over ALL damage records
//              by responsibility class, and crossed with inWin / uniq.
//   - hit shots : distinct W shots credited (latest W shot of the unique shooter in the window),
//              over records whose source tag names W ; this is the accuracy numerator estimate.
// EXPLO_CHUNKS (optional) raises the chunk bound above deltaWitnessChunks for a whole film.

import (
	"os"
	"sort"
	"strconv"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/damagetag"
)

var exploM7Weapons = []string{"Disruptor", "Cindershot"}

// exploChunkBound : deltaWitnessChunks, or EXPLO_CHUNKS when set (whole-film runs).
func exploChunkBound() int {
	if v, err := strconv.Atoi(os.Getenv("EXPLO_CHUNKS")); err == nil && v > 0 {
		return v
	}
	return deltaWitnessChunks
}

// exploTagNames : does the damage source tag's label name weapon w?
func exploTagNames(e exploDmg, w string) bool {
	if !e.hasSrc {
		return false
	}
	l, ok := damagetag.Lookup(uint32(e.src))
	return ok && strings.Contains(l.Name, w)
}

// exploM7PerWeapon : shots, window coincidence, unique shooter and source-tag cross-check per weapon.
func exploM7PerWeapon(t *testing.T, shots []exploShot, dmg []exploDmg) {
	t.Helper()
	for _, w := range exploM7Weapons {
		var ws []exploShot
		for _, s := range shots {
			if s.has && exploWeaponName(s.wid) == w {
				ws = append(ws, s)
			}
		}
		sort.Slice(ws, func(a, b int) bool { return ws[a].ts < ws[b].ts })
		tsList := make([]uint64, len(ws))
		for i, s := range ws {
			tsList[i] = s.ts
		}
		// window returns the W shots in [T-W, T].
		window := func(T uint64) []int {
			lo := uint64(0)
			if T > exploFlightW {
				lo = T - exploFlightW
			}
			i := sort.Search(len(tsList), func(i int) bool { return tsList[i] >= lo })
			var out []int
			for ; i < len(ws) && ws[i].ts <= T; i++ {
				out = append(out, i)
			}
			return out
		}
		tagByClass := map[exploClass]int{}
		var nonN, inWin, wit, uniq, tagIn, tagUniq int
		hitShots := map[int]bool{}
		winTags := map[uint64]int{} // source tags of in-window unique-shooter records
		// projectile runs : tag-named records grouped by responsible ref1, a new run after a 2 s gap
		lastByRef := map[int]uint64{}
		runs := 0
		for _, e := range dmg {
			if exploClassify(e) == exploRespNonBiped && exploTagNames(e, w) {
				if last, ok := lastByRef[e.idx1]; !ok || e.ts > last+exploFlightW {
					runs++
				}
				lastByRef[e.idx1] = e.ts
			}
		}
		for _, e := range dmg {
			cls := exploClassify(e)
			named := exploTagNames(e, w)
			if named {
				tagByClass[cls]++
			}
			if cls != exploRespNonBiped {
				continue
			}
			nonN++
			if len(window(e.ts+exploOffWit)) > 0 {
				wit++
			}
			in := window(e.ts)
			if len(in) == 0 {
				continue
			}
			inWin++
			atts := map[uint64]bool{}
			for _, i := range in {
				atts[ws[i].att] = true
			}
			one := len(atts) == 1
			if one {
				uniq++
				if e.hasSrc {
					winTags[e.src]++
				}
			}
			if named {
				tagIn++
				if one {
					tagUniq++
					hitShots[in[len(in)-1]] = true
				}
			}
		}
		t.Logf("M7 %s : %d shots", w, len(ws))
		t.Logf("   source tag names %s : non-biped %d · biped %d · absent %d",
			w, tagByClass[exploRespNonBiped], tagByClass[exploRespBiped], tagByClass[exploRespAbsent])
		t.Logf("   non-biped records %d · in %s flight window %d (%.1f %%) · witness +%ds %d (%.1f %%)",
			nonN, w, inWin, lot1Pct(inWin, nonN), exploOffWit/1_000_000, wit, lot1Pct(wit, nonN))
		t.Logf("   in window : unique %s shooter %d (%.1f %%) · tag names %s %d · tag+unique %d",
			w, uniq, lot1Pct(uniq, inWin), w, tagIn, tagUniq)
		t.Logf("   distinct %s shots credited (tag+unique) %d / %d shots = %.1f %% (accuracy estimate)",
			w, len(hitShots), len(ws), lot1Pct(len(hitShots), len(ws)))
		t.Logf("   tag-named non-biped records grouped by responsible ref1 (2 s gap) : %d projectile runs", runs)
		var tl []string
		for src, n := range winTags {
			name := "?"
			if l, ok := damagetag.Lookup(uint32(src)); ok {
				name = string(l.Class) + ":" + l.Name
			}
			tl = append(tl, strconv.FormatUint(src, 16)+"="+name+" x"+strconv.Itoa(n))
		}
		sort.Strings(tl)
		t.Logf("   tags of in-window unique-shooter records : %s", strings.Join(tl, " · "))
	}
}
