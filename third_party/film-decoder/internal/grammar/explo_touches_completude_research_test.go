//go:build research

package grammar

// explo_touches_completude_research_test.go (LOCAL-CHANGE Installation 08, 2026-12-09) : M8 and M9
// of the explo_touches instrument.
//   M8 : does the existing direct pairing (PairWeaponHits, ref1 == shooter) credit Cindershot and
//        Disruptor shots? Windows 250 ms and 2 s, witness = the same shots shifted +3 s.
//   M9 : per film shooter index, shots, direct-paired hits (250 ms, production window of the
//        lot1 instruments) and Disruptor projectile hits (M7 rule), for comparison with the match
//        API's ShotsFired / ShotsHit outside the test. Plus the damage_aftermath total.
// Guard LOT1_TRAME_FILM, one film per process ; EXPLO_CHUNKS raises the chunk bound.

import (
	"os"
	"sort"
	"testing"
)

func TestExploCompletude(t *testing.T) {
	dir := os.Getenv(lot1TrameFilmEnv)
	if dir == "" {
		t.Skipf("%s absent", lot1TrameFilmEnv)
	}
	n := min(CountFilmChunks(dir), exploChunkBound())
	shots, err := ScanFilmWeaponShots(dir, n)
	if err != nil {
		t.Fatal(err)
	}
	dmg, err := ScanFilmWeaponDamages(dir, n)
	if err != nil {
		t.Fatal(err)
	}
	withResp := 0
	for _, d := range dmg {
		if d.ResponsibleIdx >= 0 {
			withResp++
		}
	}
	t.Logf("== %d chunks · %d shots · %d damage_aftermath (%d with ref1)", n, len(shots), len(dmg), withResp)

	shift := func(off uint64) []WeaponShot {
		out := make([]WeaponShot, len(shots))
		for i, s := range shots {
			s.TimestampUS += off
			out[i] = s
		}
		return out
	}
	// M8 : direct pairing per target weapon, real vs witness, two windows.
	for _, w := range exploM7Weapons {
		for _, win := range []uint64{250_000, 2_000_000} {
			var sh, hit, wit int
			for _, st := range PairWeaponHits(shots, dmg, win, nil) {
				if exploWeaponName(st.WeaponID) == w {
					sh += st.ShotsPaired
					hit += st.Hits
				}
			}
			for _, st := range PairWeaponHits(shift(exploOffWit), dmg, win, nil) {
				if exploWeaponName(st.WeaponID) == w {
					wit += st.Hits
				}
			}
			t.Logf("M8 %s direct pairing W=%dms : %d shots · %d hits (%.1f %%) · witness +3s %d (%.1f %%)",
				w, win/1000, sh, hit, lot1Pct(hit, sh), wit, lot1Pct(wit, sh))
		}
	}

	// M9 : per film shooter index.
	type row struct{ shots, hits, wit, disr int }
	rows := map[int]*row{}
	get := func(f int) *row {
		if rows[f] == nil {
			rows[f] = &row{}
		}
		return rows[f]
	}
	for _, st := range PairWeaponHits(shots, dmg, 250_000, nil) {
		r := get(st.FilmIndex)
		r.shots += st.ShotsPaired
		r.hits += st.Hits
	}
	for _, st := range PairWeaponHits(shift(exploOffWit), dmg, 250_000, nil) {
		get(st.FilmIndex).wit += st.Hits
	}
	// Disruptor projectile hits (M7 rule) : non-player ref1 (no shot from that index), source tag
	// names the Disruptor, latest Disruptor shot of the single Disruptor shooter within 2 s.
	shooterIdx := map[uint64]bool{}
	var ds []WeaponShot
	for _, s := range shots {
		if !s.HasPair {
			continue
		}
		shooterIdx[s.Attacker] = true
		if exploWeaponName(s.WeaponID) == "Disruptor" {
			ds = append(ds, s)
		}
	}
	sort.Slice(ds, func(a, b int) bool { return ds[a].TimestampUS < ds[b].TimestampUS })
	credited := map[int]bool{}
	for _, d := range dmg {
		if d.ResponsibleIdx < 0 || shooterIdx[uint64(d.ResponsibleIdx)] {
			continue
		}
		if !exploTagNames(exploDmg{src: d.Source, hasSrc: d.HasSource}, "Disruptor") {
			continue
		}
		last, atts := -1, map[uint64]bool{}
		for i, s := range ds {
			if s.TimestampUS <= d.TimestampUS && s.TimestampUS+exploFlightW >= d.TimestampUS {
				last = i
				atts[s.Attacker] = true
			}
		}
		if last >= 0 && len(atts) == 1 {
			credited[last] = true
		}
	}
	for i := range credited {
		get(ds[i].FilmIndex).disr++
	}
	var keys []int
	for f := range rows {
		keys = append(keys, f)
	}
	sort.Ints(keys)
	var ts, th, tw, td int
	for _, f := range keys {
		r := rows[f]
		t.Logf("M9 film idx %2d : shots %5d · direct hits %4d (%.1f %%) · witness %4d · Disruptor proj hits %3d",
			f, r.shots, r.hits, lot1Pct(r.hits, r.shots), r.wit, r.disr)
		ts, th, tw, td = ts+r.shots, th+r.hits, tw+r.wit, td+r.disr
	}
	t.Logf("M9 total : shots %d · direct hits %d · witness %d · Disruptor proj hits %d", ts, th, tw, td)
}
