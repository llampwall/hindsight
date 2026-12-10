// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// LOCAL-CHANGE: scenario light census ported from Library d992cb0.
//go:build gamefiles

// census_light_gate_gamefiles_test.go — the census of which placed lights a map draws
// (lumieres.go, LitLumieres): per level and structure, the lights its scenario indexes for it, how
// many of them are active (what a stage draws), the structure's `stlm` runtime lights (what the
// stage drew before 2026-11-23), and how the two sets overlap by light guid (+0x00 of a record).
// Every `pc` level module of the installation, read-only, nothing drawn.
package himap

import (
	"io/fs"
	"path/filepath"
	"strings"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

// lightGateRow is one structure of the census.
type lightGateRow struct {
	level                          string
	bsp                            uint32
	indexed, drawn, stlm           int
	common, stlmOnly, scenarioOnly int
}

// guidsActifs returns the guids of the active, non-sun light records of a block of n records at abs.
func guidsActifs(tag []byte, abs, n int, garde func(i int) bool) map[uint32]bool {
	out := map[uint32]bool{}
	for i := 0; i < n; i++ {
		if garde != nil && !garde(i) {
			continue
		}
		o := abs + i*lumiereTaille
		if _, ok := lumiereDe(tag, o); ok {
			out[uint32(u32(tag, o))] = true
		}
	}
	return out
}

// lightGateStructure fills the row of structure bsp of the scenario ti of the module p.
func lightGateStructure(t *testing.T, p string, ti tagInfo, bsp uint32) (lightGateRow, bool) {
	row := lightGateRow{level: strings.TrimSuffix(filepath.Base(p), "-rtx-new.module"), bsp: bsp}
	indices, err := indicesLumieresStructure(ti, bsp)
	if err != nil {
		t.Errorf("%s sbsp %08x: %v", row.level, bsp, err)
		return row, false
	}
	row.indexed = len(indices)
	src, err := SourcesLumiereDe(p, p, bsp)
	if err != nil {
		t.Errorf("%s sbsp %08x: %v", row.level, bsp, err)
		return row, false
	}
	drawn, err := LitLumieres(src)
	if err != nil {
		t.Errorf("%s sbsp %08x: LitLumieres: %v", row.level, bsp, err)
		return row, false
	}
	row.drawn = len(drawn)
	scenario := map[uint32]bool{}
	if len(indices) > 0 {
		racine, _ := ti.rootBlockIndex()
		rabs, _ := ti.blockAbs(racine)
		abs, _ := ti.blockAbs(ti.subBlockTarget(racine, levlOffLumieres))
		total := u32(ti.tag, rabs+levlOffLumieres+compteTagBlock)
		pris := map[int]bool{}
		for _, i := range indices {
			pris[i] = true
		}
		scenario = guidsActifs(ti.tag, abs, total, func(i int) bool { return pris[i] })
	}
	stlm := map[uint32]bool{}
	if src.LumiereStatique != 0 {
		m, err := himodule.Open(src.ModuleStructure)
		if err != nil {
			t.Fatal(err)
		}
		sti, err := tagLumiereStatique(m, src.LumiereStatique)
		_ = m.Close()
		if err != nil {
			// academy_tutorial and sgh_interlock name structures of pc/globals/common (niveau.go).
			t.Logf("%s sbsp %08x: stlm %08x: %v", row.level, bsp, src.LumiereStatique, err)
			return row, false
		}
		racine, _ := sti.rootBlockIndex()
		rabs, _ := sti.blockAbs(racine)
		if n := u32(sti.tag, rabs+stlmOffLumieres+compteTagBlock); n > 0 {
			abs, _ := sti.blockAbs(sti.subBlockTarget(racine, stlmOffLumieres))
			stlm = guidsActifs(sti.tag, abs, n, nil)
		}
	}
	row.stlm = len(stlm)
	for g := range stlm {
		if scenario[g] {
			row.common++
		}
	}
	row.stlmOnly, row.scenarioOnly = row.stlm-row.common, len(scenario)-row.common
	return row, true
}

// TestCensusLightGate logs, per structure, the lights placed and drawn, and holds the measures of
// lumieres.go's header (2026-11-23).
func TestCensusLightGate(t *testing.T) {
	deploy, err := DeployRoot()
	if err != nil {
		t.Skip(err)
	}
	var rows []lightGateRow
	_ = filepath.WalkDir(filepath.Join(deploy, "pc", "levels"), func(p string, de fs.DirEntry, err error) error {
		if err != nil || de.IsDir() || !strings.HasSuffix(p, ".module") {
			return nil
		}
		m, err := himodule.Open(p)
		if err != nil {
			t.Errorf("open %s: %v", p, err)
			return nil
		}
		levls := m.Files(groupeScenario)
		if len(levls) != 1 {
			_ = m.Close()
			return nil
		}
		ti, err := tagDeEntree(m, levls[0])
		_ = m.Close()
		if err != nil {
			t.Errorf("%s: %v", p, err)
			return nil
		}
		n, err := litNiveau(ti)
		if err != nil {
			t.Errorf("%s: %v", p, err)
			return nil
		}
		for _, st := range n.Structures {
			if row, ok := lightGateStructure(t, p, ti, st.BSP); ok {
				rows = append(rows, row)
			}
		}
		return nil
	})
	t.Logf("%-20s %-8s %7s %6s %5s %6s %9s %13s", "level", "sbsp", "indexed", "drawn", "stlm", "common", "stlm only", "scenario only")
	both, same, totalStlm, totalDrawn := 0, 0, 0, 0
	var menu *lightGateRow
	for i, r := range rows {
		t.Logf("%-20s %08x %7d %6d %5d %6d %9d %13d", r.level, r.bsp, r.indexed, r.drawn, r.stlm, r.common, r.stlmOnly, r.scenarioOnly)
		totalStlm += r.stlm
		totalDrawn += r.drawn
		if r.indexed > 0 && r.stlm > 0 && r.drawn > 0 {
			both++
			if r.stlmOnly == 0 && r.scenarioOnly == 0 {
				same++
			}
		}
		if r.level == "mainmenu_sn05" && r.bsp == 0x7ad1b28b {
			menu = &rows[i]
		}
	}
	t.Logf("%d structures, %d lit by both the scenario and the stlm, the same lights on %d; %d stlm lights, %d drawn",
		len(rows), both, same, totalStlm, totalDrawn)
	if both != 26 || same != 18 {
		t.Errorf("%d structures lit on both sides, %d the same; lumieres.go measured 26 and 18", both, same)
	}
	if menu == nil || menu.drawn != 229 || menu.common != 122 || menu.stlmOnly != 81 || menu.scenarioOnly != 107 {
		t.Errorf("main menu hall: %+v; lumieres.go measured 229 drawn, 122 common, 81 stlm only, 107 scenario only", menu)
	}
}
