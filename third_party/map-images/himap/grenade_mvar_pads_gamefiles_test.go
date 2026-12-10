//go:build gamefiles

package himap

// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

// levlDuModule returns the GlobalID of an installed module's `levl` tag.
func levlDuModule(chemin string) (int32, error) {
	m, err := himodule.Open(chemin)
	if err != nil {
		return 0, err
	}
	defer m.Close()
	for _, f := range m.Files("levl") {
		return int32(f.GlobalID), nil
	}
	return 0, fmt.Errorf("no levl tag in %s", filepath.Base(chemin))
}

// TestGrenadeMvarPads : ground-truth check of the per-placement grenade item field
// (PadGrenadeItemOverrides), Jordan's game footage 2026-11-24. Maps the four dispenser pads
// (objects 184/185/186/190) to the named callout zones of the Recharge variant by position, and
// prints each pad's decoded item id beside the zone it sits in. The field is correct only if it
// reproduces the observed assignment exactly: ELEVATOR plasma, SNEAKY frag, HYDRO plasma,
// WHIRLPOOL frag — checked here by assertion, not just printed.
func TestGrenadeMvarPads(t *testing.T) {
	levels, err := LevelsDir("pc")
	if err != nil {
		t.Skip(err)
	}
	levl, err := levlDuModule(filepath.Join(levels, "sgh_blueprint", "sgh_blueprint-rtx-new.module"))
	if err != nil {
		t.Skip(err)
	}
	var dossiers []string
	for _, motif := range []string{
		filepath.Join(os.Getenv("LOCALAPPDATA"), "The Library", "variants", "*.mvar"),
		"P:\\software\\infinite-theater-3d\\data\\matches\\*\\map.mvar",
	} {
		trouves, _ := filepath.Glob(motif)
		dossiers = append(dossiers, trouves...)
	}
	sort.Strings(dossiers)
	for _, chemin := range dossiers {
		brut, err := os.ReadFile(chemin) //nolint:gosec // read-only probe
		if err != nil {
			continue
		}
		v, err := mapvar.Parse(brut)
		if err != nil || int32(v.LevelID) != levl {
			continue
		}
		t.Logf("variant %s", filepath.Base(chemin))
		pads := map[int][3]float64{}
		for _, i := range []int{184, 185, 186, 190} {
			pads[i] = [3]float64{v.Objects[i].Pos.X, v.Objects[i].Pos.Y, v.Objects[i].Pos.Z}
		}
		root, err := mapvar.DecodeRoot(brut)
		if err != nil {
			t.Fatalf("DecodeRoot: %v", err)
		}
		ov, ok := root.Field(11)
		if !ok {
			t.Fatal("root[11] missing")
		}
		items := map[int]uint64{}
		for _, pair := range ov.Pairs {
			sub, ok := pair.Val.Field(2)
			if !ok {
				continue
			}
			for _, p := range sub.Pairs {
				if p.Key.Uint == 0x78476209 {
					items[int(pair.Key.Uint)] = p.Val.Uint
				}
			}
		}
		racine, err := DeployRoot()
		if err != nil {
			t.Skip(err)
		}
		lex, err := LexiqueLieux(racine)
		if err != nil {
			t.Skip(err)
		}
		zones, err := ReadModuleCallouts(filepath.Join(levels, "sgh_blueprint", "sgh_blueprint-rtx-new.module"))
		if err != nil {
			t.Skip(err)
		}
		nomDe := func(z Callout) string {
			if n, ok := lex[z.StringID][CodeLangueEN]; ok && n != "" {
				return n
			}
			return z.Name
		}
		// The observed assignment the field must reproduce (Jordan, game footage 2026-11-24),
		// grenade StringID per named callout.
		attendu := map[string]uint64{
			"ELEVATOR":  0x02602f9d, // plasma
			"SNEAKY":    0x1d97ff3e, // frag
			"HYDRO":     0x02602f9d, // plasma
			"WHIRLPOOL": 0x1d97ff3e, // frag
		}
		vu := map[string]bool{}
		var libres []int // the pad in no named callout (the Hydro pad sits just outside its polygon)
		t.Logf("%d named zones", len(zones))
		for i, pos := range pads {
			marque := "no item"
			if id, ok := items[i]; ok {
				marque = fmt.Sprintf("0x%08x", id)
			}
			var dans []string
			for _, z := range zones {
				if len(z.Polygon) < 3 {
					continue
				}
				if pasDedans(z.Polygon, pos[0], pos[1]) || pos[2] < z.Pos[2]-z.Bottom || pos[2] > z.Pos[2]+z.Top {
					continue
				}
				nom := strings.ToUpper(nomDe(z))
				dans = append(dans, nom)
				for cible, exp := range attendu {
					// Prefix: the callout reads "Whirlpool Dam", the check names it "Whirlpool".
					if !strings.HasPrefix(nom, cible) {
						continue
					}
					id, ok := items[i]
					if !ok || id != exp {
						t.Fatalf("pad %d in %s: item %s, expected 0x%08x", i, nom, marque, exp)
					}
					vu[cible] = true
				}
			}
			sort.Strings(dans)
			if len(dans) == 0 {
				libres = append(libres, i)
			}
			t.Logf("pad %-3d pos (%7.2f, %7.2f, %6.2f) item=%-12s zones=%v", i, pos[0], pos[1], pos[2], marque, dans)
		}
		// The three contained pads checked their callout; the one free pad is the last callout's.
		var manquant []string
		for cible := range attendu {
			if !vu[cible] {
				manquant = append(manquant, cible)
			}
		}
		if len(libres) != 1 || len(manquant) != 1 {
			t.Fatalf("expected exactly one pad outside the named callouts, got libres=%v manquant=%v", libres, manquant)
		}
		id, ok := items[libres[0]]
		if !ok || id != attendu[manquant[0]] {
			t.Fatalf("pad %d (the %s pad): item %s, expected 0x%08x", libres[0], manquant[0], marqueDe(id, ok), attendu[manquant[0]])
		}
		// The four callouts, with their zones, so the match is visible even for a pad off-polygon.
		for _, cible := range []string{"ELEVATOR", "SNEAKY", "HYDRO", "WHIRLPOOL"} {
			for _, z := range zones {
				nom := nomDe(z)
				if !strings.EqualFold(nom, cible) {
					continue
				}
				t.Logf("callout %-10s pos (%.2f, %.2f, %.2f) z[%.2f..%.2f] %d vertices",
					nom, z.Pos[0], z.Pos[1], z.Pos[2], z.Pos[2]-z.Bottom, z.Pos[2]+z.Top, len(z.Polygon))
			}
		}
		return
	}
	t.Fatal("Recharge variant not found")
}

// marqueDe : the item id for the log, or "no item".
func marqueDe(id uint64, ok bool) string {
	if !ok {
		return "no item"
	}
	return fmt.Sprintf("0x%08x", id)
}

// pasDedans : even-odd test of (x, y) against the ground contour.
func pasDedans(contour [][2]float64, x, y float64) bool {
	inside := false
	for i := 0; i < len(contour); i++ {
		j := (i + len(contour) - 1) % len(contour)
		xi, yi := contour[i][0], contour[i][1]
		xj, yj := contour[j][0], contour[j][1]
		if (yi > y) != (yj > y) && x < ((xj-xi)*(y-yi))/(yj-yi)+xi {
			inside = !inside
		}
	}
	return !inside
}
