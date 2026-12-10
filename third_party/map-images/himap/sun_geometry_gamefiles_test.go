//go:build gamefiles

package himap

import (
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

// TestSunGeometryRecharge reports the raw baked sun for comparison with its surroundings.
func TestSunGeometryRecharge(t *testing.T) {
	s := sourcesRecharge(t)
	m, err := himodule.Open(s.ModuleStructure)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	ti, err := tagLumiereStatique(m, s.LumiereStatique)
	if err != nil {
		t.Fatal(err)
	}
	r, err := ti.rootBlockIndex()
	if err != nil {
		t.Fatal(err)
	}
	a, _ := ti.blockAbs(r)
	n := u32(ti.tag, a+stlmOffLumieres+compteTagBlock)
	b := ti.subBlockTarget(r, stlmOffLumieres)
	if b < 0 {
		t.Fatal("missing static light block")
	}
	p, _ := ti.blockAbs(b)
	for i := 0; i < n; i++ {
		o := p + i*lumiereTaille
		// LOCAL-CHANGE (infinite-theater-3d): the sun is the type-4 light (lumieres.go LumiereSoleil).
		if i32(ti.tag, o+lumOffType) != int(LumiereSoleil) || ti.tag[o+lumOffActive] == 0 {
			continue
		}
		t.Logf("orientation=%v color=%v energy=%v cone=%v,%v", [3]float64{f32(ti.tag, o+lumOffOrient), f32(ti.tag, o+lumOffOrient+4), f32(ti.tag, o+lumOffOrient+8)}, [3]float64{f32(ti.tag, o+lumOffCouleur), f32(ti.tag, o+lumOffCouleur+4), f32(ti.tag, o+lumOffCouleur+8)}, f32(ti.tag, o+lumOffEnergie), f32(ti.tag, o+lumOffConeInt), f32(ti.tag, o+lumOffConeExt))
		return
	}
	t.Fatal("no active baked sun")
}
