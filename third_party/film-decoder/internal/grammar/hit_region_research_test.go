// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
//go:build research

package grammar

// hit_region_research_test.go — LOCAL-CHANGE (infinite-theater-3d, 2026-12-12): looks for the hit
// region of a `damage_aftermath` among the fields [chargeDegatsApres] skips. Each damage message the
// head pass keeps is re-read from its start with a traced copy of the same grammar, and every
// skipped field is tallied against the damage reporting modifier (1 Headshot).
//
//	HIT_REGION_FILM=<repo>/data/matches/<id>/chunks \
//	  go test -tags=research ./internal/grammar/ -run TestHitRegionFields -v

import (
	"fmt"
	"os"
	"sort"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/internal/grammar/lecture"
	"github.com/JGtm/halo-infinite-film-decoder/internal/source"
)

type hrTrace struct {
	f map[string]int64 // field -> value (-1 absent)
	modifier uint64
	source   uint32
	end      int
}

func hrRead(pay []byte, debut int) (hrTrace, bool) {
	t := hrTrace{f: map[string]int64{}}
	br := LecteurSur(pay)
	br.SetBitPos(debut)
	if !br.ReadBit() || int(br.ReadBits(LargeurGenreVueA)) != GenreDegatsApres {
		return t, false
	}
	domaines, _ := descripteurDuGenre(GenreDegatsApres)
	for _, dom := range domaines {
		if br.ReadBit() {
			readVarWidthInt(br, dom)
		}
	}
	gate := func(name string, inv bool, w uint) {
		b := br.ReadBit()
		if b != inv {
			t.f[name] = int64(br.ReadBits(w))
		} else {
			t.f[name] = -1
		}
	}
	if br.ReadBit() {
		t.source = uint32(br.ReadBits(32))
	}
	gate("A_g0r5_f2058", true, 5)
	t.f["B_dir19"] = int64(br.ReadBits(19))
	if br.ReadBit() {
		t.f["C_dir19b"] = int64(br.ReadBits(19))
		t.f["C_r12"] = int64(br.ReadBits(12))
	} else {
		t.f["C_dir19b"], t.f["C_r12"] = -1, -1
	}
	t.f["D_q5a"] = int64(br.ReadBits(5))
	t.f["D_q5b"] = int64(br.ReadBits(5))
	t.f["D_q6"] = int64(br.ReadBits(6))
	gate("E_gr5", false, 5)
	var mask int64
	var last bool
	for i := range 15 {
		last = br.ReadBit()
		if last {
			mask |= 1 << i
		}
	}
	t.f["F_flags15"] = mask
	if last {
		t.f["F_r32"] = int64(br.ReadBits(32))
	} else {
		t.f["F_r32"] = -1
	}
	t.f["G_bit19"] = int64(br.ReadBits(1))
	t.f["G_r3_5c"] = int64(br.ReadBits(3))
	t.f["H_mag5"] = int64(br.ReadBits(5))
	t.f["H_mag5b"] = int64(br.ReadBits(5))
	t.f["I_scale"] = int64(br.ReadBits(1))
	t.f["I_r4_f1f24"] = int64(br.ReadBits(4))
	gate("J_g0r10_f1e4c", true, 10)
	f58 := br.ReadBits(4)
	t.f["K_f58"] = int64(f58)
	gate("L_gr32", false, 32)
	if f58 == degatsF58AvecOctet {
		t.f["M_r8"] = int64(br.ReadBits(8))
	} else {
		t.f["M_r8"] = -1
	}
	t.modifier = br.ReadBits(uint(bitLen(modificateursDeDegats)))
	if br.ReadBit() {
		v, _ := readVarWidthInt(br, 0)
		t.f["O_var0"] = int64(v)
	} else {
		t.f["O_var0"] = -1
	}
	t.end = br.BitPos()
	return t, !br.Deborde()
}

type hrCanal struct{ out []hrTrace }

func (*hrCanal) Interets() []Interet { return nil }
func (c *hrCanal) Tete(p *lecture.Paquet) {
	for _, m := range p.VueA.Actions {
		if int(m.Genre) != GenreDegatsApres {
			continue
		}
		if tr, ok := hrRead(p.Payload, int(m.Debut)); ok {
			if mod, lu := m.Modificateur(); lu && uint64(mod) != tr.modifier {
				continue // the traced copy disagrees with the production read
			}
			c.out = append(c.out, tr)
		}
	}
}
func (*hrCanal) Clore(BilanDeMarche) {}

func hrHist(m map[int64]int) string {
	type kv struct {
		k int64
		v int
	}
	var s []kv
	for k, v := range m {
		s = append(s, kv{k, v})
	}
	sort.Slice(s, func(i, j int) bool { return s[i].v > s[j].v })
	if len(s) > 14 {
		s = s[:14]
	}
	var b strings.Builder
	for _, e := range s {
		fmt.Fprintf(&b, "%d:%d ", e.k, e.v)
	}
	return fmt.Sprintf("(%d distinct) %s", len(m), b.String())
}

func TestHitRegionFields(t *testing.T) {
	dir := os.Getenv("HIT_REGION_FILM")
	if dir == "" {
		t.Skip("HIT_REGION_FILM not set")
	}
	film, err := source.LoadDir(dir, nil)
	if err != nil {
		t.Fatal(err)
	}
	c := &hrCanal{}
	distribuerLesTetesSeules(NewFilmContext(film), []Canal{c})
	t.Logf("%d damage messages traced", len(c.out))
	names := []string{}
	for k := range c.out[0].f {
		names = append(names, k)
	}
	sort.Strings(names)
	for _, n := range names {
		all, head, nonHead := map[int64]int{}, map[int64]int{}, map[int64]int{}
		for _, tr := range c.out {
			v := tr.f[n]
			all[v]++
			if tr.modifier == 1 {
				head[v]++
			} else if tr.modifier == 0 {
				nonHead[v]++
			}
		}
		t.Logf("%-14s all %s", n, hrHist(all))
		t.Logf("%-14s HEADSHOT %s", "", hrHist(head))
		t.Logf("%-14s none %s", "", hrHist(nonHead))
	}
	if src := os.Getenv("HIT_REGION_PAIRS"); src != "" {
		for _, pair := range strings.Split(src, ",") {
			ab := strings.Split(pair, "/")
			joint := map[string]int{}
			for _, tr := range c.out {
				joint[fmt.Sprintf("%d|%d|mod%d", tr.f[ab[0]], tr.f[ab[1]], tr.modifier)]++
			}
			type kv struct {
				k string
				v int
			}
			var s []kv
			for k, v := range joint {
				s = append(s, kv{k, v})
			}
			sort.Slice(s, func(i, j int) bool { return s[i].v > s[j].v })
			if len(s) > 40 {
				s = s[:40]
			}
			t.Logf("joint %s: %v", pair, s)
		}
	}
	if os.Getenv("HIT_REGION_BYSRC") != "" {
		by := map[string]int{}
		for _, tr := range c.out {
			by[fmt.Sprintf("%08x mod%d E%d G%d I%d", tr.source, tr.modifier, tr.f["E_gr5"], tr.f["G_r3_5c"], tr.f["I_r4_f1f24"])]++
		}
		type kv struct {
			k string
			v int
		}
		var s []kv
		for k, v := range by {
			s = append(s, kv{k, v})
		}
		sort.Slice(s, func(i, j int) bool { return s[i].k < s[j].k })
		for _, e := range s {
			t.Logf("%s x%d", e.k, e.v)
		}
	}
}
