// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package himap — animations_ik.go (LOCAL-CHANGE (infinite-theater-3d)): a graph's IK points, its
// IK sets, and the `ik set` each node of its mode tree selects. Layout from The Library's
// coverage-jmad-ik-sets.md (graph 6514a7e3, libtool tag), same root frame as jmadOffModes:
//
//	root +0x174 ik point (40 bytes): name +0, source marker +4, attach to +8 (0 parent, 1 any child,
//	            2 primary weapon, 3 secondary weapon), destination marker +12, pole marker
//	            f32x3 +16 (a literal point, not a marker), chain to use +28, weight source object
//	            function +32, priority source object function +36
//	root +0x188 ik sets (28 bytes): name +0, flags +4, ik points TagBlock +8 (4 bytes: point i16
//	            +0, flags u16 +2, bit 0 disable)
//	mode tree   every level's record (mode, class, type, set, action): ik set i16 +6 (-1 none)
package himap

const (
	jmadOffPointsIK   = 0x174
	jmadPointIKStride = 40
	jmadOffJeuxIK     = 0x188
	jmadJeuIKStride   = 28
	jeuIKOffPoints    = 8
	jeuIKPointStride  = 4
	noeudOffJeuIK     = 6
)

// AttacheArmePrimaire is an IK point's `attach to` value for the primary weapon.
const AttacheArmePrimaire = 2

// NoeudIK is one node of the mode tree (a record at level Niveau: 0 mode, 1 class, 2 type, 3 set,
// 4 action) and the `ik set` it selects (-1 none). Etiquettes holds the labels down to Niveau,
// zero below it.
type NoeudIK struct {
	Niveau     int
	Etiquettes [NiveauxModes]uint32
	Jeu        int
}

// PointIK is one IK point of the graph.
type PointIK struct {
	Nom, Source     uint32
	Attache         int
	Destination     uint32
	Pole            [3]float64
	Chaine          int
	Poids, Priorite uint32
}

// JeuIK is one IK set: its name, flags and the points it holds (index into PointsIK, and whether
// the set disables that point).
type JeuIK struct {
	Nom, Drapeaux uint32
	Points        []PointJeuIK
}

// PointJeuIK is one of an IK set's points.
type PointJeuIK struct {
	Point     int
	Desactive bool
}

// noteIK keeps the `ik set` of each record of a mode tree level (records of `pas` bytes in `b`).
func (g *GrapheAnimation) noteIK(b []byte, nb, pas, niv int, chemin *[NiveauxModes]uint32) {
	if pas < noeudOffJeuIK+2 {
		return
	}
	for k := 0; k < nb; k++ {
		o := k * pas
		var e [NiveauxModes]uint32
		copy(e[:niv], chemin[:niv])
		e[niv] = uint32(u32(b, o))
		g.NoeudsIK = append(g.NoeudsIK, NoeudIK{Niveau: niv, Etiquettes: e, Jeu: int(int16(u16(b, o+noeudOffJeuIK)))})
	}
}

// litIK reads the graph's IK points and sets. A block whose size is not its records' (another
// layout) is left unread: the graph still reads, with no IK.
func (g *GrapheAnimation) litIK(n *navigateurTag, r int) error {
	b, nb, err := n.enregistrements(r, jmadOffPointsIK, jmadPointIKStride)
	if err != nil {
		return nil
	}
	for k := 0; k < nb; k++ {
		o := k * jmadPointIKStride
		g.PointsIK = append(g.PointsIK, PointIK{
			Nom: uint32(u32(b, o)), Source: uint32(u32(b, o+4)), Attache: u32(b, o+8),
			Destination: uint32(u32(b, o+12)), Pole: vec3F32(b, o+16), Chaine: int(int32(uint32(u32(b, o+28)))),
			Poids: uint32(u32(b, o+32)), Priorite: uint32(u32(b, o+36)),
		})
	}
	bloc := n.tagBlock(r, jmadOffJeuxIK)
	b, nb, err = n.enregistrements(r, jmadOffJeuxIK, jmadJeuIKStride)
	if err != nil || bloc < 0 {
		return nil
	}
	for k := 0; k < nb; k++ {
		o := k * jmadJeuIKStride
		j := JeuIK{Nom: uint32(u32(b, o)), Drapeaux: uint32(u32(b, o+4))}
		pb, pn, perr := n.enregistrements(bloc, o+jeuIKOffPoints, jeuIKPointStride)
		if perr == nil {
			for i := 0; i < pn; i++ {
				po := i * jeuIKPointStride
				j.Points = append(j.Points, PointJeuIK{Point: int(int16(u16(pb, po))), Desactive: u16(pb, po+2)&1 != 0})
			}
		}
		g.JeuxIK = append(g.JeuxIK, j)
	}
	return nil
}
