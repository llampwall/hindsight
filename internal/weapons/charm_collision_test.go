// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

import (
	"encoding/binary"
	"math"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// havokBlob builds a Havok tagfile holding one hknpConvexShape: convex radius r, vertices vs,
// planes ps (the layout libtool phmo decodes, phmo-physics.md section 10).
func havokBlob(r float32, vs [][3]float32, ps [][4]float32) []byte {
	vo, po := 0x80, 0x80+12*len(vs)
	d := make([]byte, po+16*len(ps))
	le := binary.LittleEndian
	le.PutUint32(d[0x20:], math.Float32bits(r))
	le.PutUint32(d[0x40:], uint32(int32(vo-0x40)))
	le.PutUint32(d[0x44:], uint32(len(vs)))
	le.PutUint32(d[0x48:], uint32(int32(po-0x48)))
	le.PutUint32(d[0x4c:], uint32(len(ps)))
	for i, v := range vs {
		for a := 0; a < 3; a++ {
			le.PutUint32(d[vo+i*12+a*4:], math.Float32bits(v[a]))
		}
	}
	for i, p := range ps {
		for a := 0; a < 4; a++ {
			le.PutUint32(d[po+i*16+a*4:], math.Float32bits(p[a]))
		}
	}
	item := make([]byte, 24) // entry 0 null, entry 1 {type, offset 0 in DATA, count 1}
	le.PutUint32(item[20:], 1)
	sec := func(tag string, leaf bool, body []byte) []byte {
		h := uint32(8 + len(body))
		if leaf {
			h |= 0x40000000
		}
		out := binary.BigEndian.AppendUint32(nil, h)
		return append(append(out, tag...), body...)
	}
	return sec("TAG0", false, append(sec("DATA", true, d), sec("ITEM", true, item)...))
}

func TestCharmCollisionExport(t *testing.T) {
	hull, err := library.DecodeHavokConvex(havokBlob(0.0072589,
		[][3]float32{{-0.1891, 0.0008, 0.1766}, {0.0264, 0.0008, 0.0442}},
		[][4]float32{{0.7148, 0.0011, -0.6993, 0.0120}, {-0.6225, 0.7712, 0.1333, -0.1419}}))
	if err != nil {
		t.Fatal(err)
	}
	if len(hull.Vertices) != 2 || len(hull.Planes) != 2 || math.Abs(hull.ConvexRadius-0.0072589) > 1e-7 {
		t.Fatalf("hull %+v", hull)
	}
	sphere, err := library.DecodeHavokConvex(havokBlob(0.008, [][3]float32{{-0.0026, 0.0002, -0.0086}}, nil))
	if err != nil {
		t.Fatal(err)
	}
	pm := &library.PhysicsModel{
		Bodies: []library.PhysicsBody{
			{Node: 2, ShapeType: 0, Shape: sphere},
			{Node: 1, ShapeType: 2},
			{Node: 0, Keyframed: true, ShapeType: 2},
			{Node: 0, Keyframed: true, ShapeType: 4, Shape: hull},
		},
		SelfPairs: [][2]int{{3, 0}},
	}
	cc, ok := collisionOfPhysics(pm)
	if !ok || !cc.Pair || cc.HullNode != 0 || cc.SphereNode != 2 {
		t.Fatalf("collision %+v ok %v", cc, ok)
	}
	near := func(a, b float64) bool { return math.Abs(a-b) < 1e-6 }
	// Halo (x, y, z) -> GLB (x, z, -y).
	if p := cc.Planes[0]; !near(p[0], 0.7148) || !near(p[1], -0.6993) || !near(p[2], -0.0011) || !near(p[3], 0.0120) {
		t.Fatalf("plane 0 %v", p)
	}
	if v := cc.Vertices[0]; !near(v[0], -0.1891) || !near(v[1], 0.1766) || !near(v[2], -0.0008) {
		t.Fatalf("vertex 0 %v", v)
	}
	if c := cc.SphereCenter; !near(c[0], -0.0026) || !near(c[1], -0.0086) || !near(c[2], -0.0002) || !near(cc.SphereRadius, 0.008) {
		t.Fatalf("sphere %v r %v", c, cc.SphereRadius)
	}
	pm.SelfPairs = nil
	if cc, _ := collisionOfPhysics(pm); cc.Pair {
		t.Fatal("pair without the self-collision pair")
	}
}
