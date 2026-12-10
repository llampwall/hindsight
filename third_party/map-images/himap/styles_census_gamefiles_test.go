//go:build gamefiles

// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package himap

// LOCAL-CHANGE (infinite-theater-3d): census of a match variant's per-object Forge styles: how
// many objects name a style, whether it is in the variant's style table, whether the game palette
// resolves it, and each common style's layers. IT3D_MVAR names the `.mvar`, IT3D_MODULE the map's
// `pc` module folder name (fo08_wetland for Origin).

import (
	"context"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
)

func TestStylesCensusVariant(t *testing.T) {
	mvar, mod := os.Getenv("IT3D_MVAR"), os.Getenv("IT3D_MODULE")
	if mvar == "" || mod == "" {
		t.Skip("IT3D_MVAR and IT3D_MODULE unset")
	}
	blob, err := os.ReadFile(mvar)
	if err != nil {
		t.Fatal(err)
	}
	v, err := mapvar.Parse(blob)
	if err != nil {
		t.Fatal(err)
	}
	root, err := DeployRoot()
	if err != nil {
		t.Fatal(err)
	}
	mods, _ := filepath.Glob(filepath.Join(root, "pc", "levels", "multi", mod, "*.module"))
	if len(mods) == 0 {
		t.Fatalf("no module for %s", mod)
	}
	chemins, err := GeometrySearchPathMonde(root, mods[0])
	if err != nil {
		t.Fatal(err)
	}
	idx, err := NewModuleIndex(chemins...)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = idx.Close() }()
	styles := lecteurStyles(idx)
	jeu, err := StylesForgeJeu(styles, nil, v.Styles, v.StyleGrimes)
	if err != nil {
		t.Fatal(err)
	}
	pal := echantillonsPaletteJeu(styles)
	t.Logf("objects %d, styles in table %d, resolved by game palette %d", len(v.Objects), len(v.Styles), len(jeu))
	var sans, zero, absent, nonResolu int
	parStyle := map[int32]int{}
	for _, o := range v.Objects {
		switch {
		case o.StyleID == nil:
			sans++
		case *o.StyleID == 0:
			zero++
		default:
			parStyle[*o.StyleID]++
			if _, ok := v.Styles[*o.StyleID]; !ok {
				absent++
			} else if jeu[*o.StyleID] == nil {
				nonResolu++
			}
		}
	}
	t.Logf("no style field %d, style 0 %d, styled %d (absent from table %d, unresolved %d)", sans, zero, len(v.Objects)-sans-zero, absent, nonResolu)
	type cle struct {
		typ int32
		rep int32
	}
	sansStyle := map[cle][2]int{}
	for _, o := range v.Objects {
		k := cle{o.TypeID, 0}
		if o.RepresentationID != nil {
			k.rep = *o.RepresentationID
		}
		c := sansStyle[k]
		if o.StyleID == nil {
			c[0]++
		} else {
			c[1]++
		}
		sansStyle[k] = c
	}
	cles := make([]cle, 0, len(sansStyle))
	for k := range sansStyle {
		cles = append(cles, k)
	}
	sort.Slice(cles, func(i, j int) bool { return sansStyle[cles[i]][0] > sansStyle[cles[j]][0] })
	for _, k := range cles[:min(20, len(cles))] {
		t.Logf("type %d rep %d: unstyled %d styled %d", k.typ, k.rep, sansStyle[k][0], sansStyle[k][1])
	}
	ids := make([]int32, 0, len(parStyle))
	for id := range parStyle {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return parStyle[ids[i]] > parStyle[ids[j]] })
	if ids := os.Getenv("IT3D_RAWSTYLES"); ids != "" {
		racine, err := mapvar.DecodeRoot(blob)
		if err != nil {
			t.Fatal(err)
		}
		voulus := map[int64]bool{}
		for _, s := range strings.Split(ids, ",") {
			var n int64
			fmt.Sscan(s, &n)
			voulus[n] = true
		}
		st, _ := racine.Field(8)
		// Every layer's tint palette index (#10) with the tint (#2) it stores, over all styles.
		parIndice := map[int64]map[string]int{}
		for _, style := range st.Items {
			for n := uint16(3); n <= 6; n++ {
				l, ok := style.Field(n)
				if !ok {
					continue
				}
				i, _ := l.Field(10)
				tint, _ := l.Field(2)
				_, aEch := l.Field(3)
				k := brut(tint) + fmt.Sprintf(" intensity=%v", aEch)
				if parIndice[i.Int] == nil {
					parIndice[i.Int] = map[string]int{}
				}
				parIndice[i.Int][k]++
			}
		}
		for i, m := range parIndice {
			t.Logf("tint index %d: %v", i, m)
		}
		for _, style := range st.Items {
			ident, _ := style.Field(1)
			id, _ := ident.Field(0)
			if !voulus[id.Int] {
				continue
			}
			t.Logf("style %d fields:", id.Int)
			for fid := uint16(0); fid < 16; fid++ {
				f, ok := style.Field(fid)
				if !ok {
					continue
				}
				t.Logf("  #%d %s", fid, brut(f))
			}
		}
	}
	if s := os.Getenv("IT3D_MATS"); s != "" {
		chemins, err := CheminsMateriaux(root, mods[0])
		if err != nil {
			t.Fatal(err)
		}
		im, err := NewModuleIndex(chemins...)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = im.Close() }()
		var mids []uint32
		for _, p := range strings.Split(s, ",") {
			var n uint32
			fmt.Sscanf(p, "%x", &n)
			mids = append(mids, n)
		}
		table, _ := LitMateriaux(im, idx, mids)
		for _, id := range mids {
			mt := table[id]
			t.Logf("mat %08x shader %08x zones=%v surface=%v", id, mt.Shader, mt.Zones != nil, mt.Surface != nil)
			if mt.Couches == nil {
				t.Logf("  no layers")
				continue
			}
			t.Logf("  masque %08x hauteurNiveau %+v traitement %v", mt.Couches.Masque, mt.Couches.HauteurNiveau, mt.Couches.Traitement)
			for i, c := range mt.Couches.Couches {
				t.Logf("  layer %d sorte %v bitmap %08x opacite %.3f teinte %v haut %v mid %v bas %v hauteur %+v", i, c.Sorte, c.Bitmap, c.Opacite, c.Teinte, c.Haut, c.Milieu, c.Bas, c.Hauteur)
			}
		}
	}
	if os.Getenv("IT3D_SURFACES") != "" {
		censusSurfacesPalette(t, root, mods[0], v)
		return
	}
	choisis := ids[:min(25, len(ids))]
	if s := os.Getenv("IT3D_STYLES"); s != "" {
		choisis = nil
		for _, p := range strings.Split(s, ",") {
			var n int32
			fmt.Sscan(p, &n)
			choisis = append(choisis, n)
		}
	}
	for _, id := range choisis {
		t.Logf("style %d x%d grime %+v", id, parStyle[id], v.StyleGrimes[id])
		for z, l := range v.Styles[id] {
			tint := "-"
			if l.Tint != nil {
				tint = fmtVec(*l.Tint)
			}
			k, ok := pal(l.Hash)
			mid := "unknown"
			if ok && k == nil {
				mid = "disabled/blank"
			} else if ok {
				mid = fmtTrio(k.Bas, k.Milieu, k.Haut)
			}
			var out string
			if s := jeu[id]; s != nil && z < 4 && s.Zones[z] != nil {
				out = fmtTrio(s.Zones[z].Bas, s.Zones[z].Milieu, s.Zones[z].Haut)
			}
			t.Logf("   zone %d swatch %d tint %s scalar %.3f | swatch %s -> drawn %s", z, l.Hash, tint, l.Scalar, mid, out)
		}
	}
}

// censusSurfacesPalette (IT3D_NEAR set) lists, for the objects near a Halo point, their Forge
// style layers (swatch, tint, scalar) and every material their types draw: own layers, default
// style zones and the zones in the palette's style. On Origin (2026-12-03) it showed the door
// body's styles carry near-black tints (0.007, 0.072) at scalars 0.1 to 0.5, which teinteTrio
// keeps light.
func censusSurfacesPalette(t *testing.T, root, module string, v *mapvar.Variant) {
	m, _, err := CollecteMaillageVariante(context.Background(), OptionsVariante{RacineDeploy: root, CheminModule: module, Objets: v.Objects})
	if err != nil {
		t.Fatal(err)
	}
	chemins, err := CheminsMateriaux(root, module)
	if err != nil {
		t.Fatal(err)
	}
	idx, err := NewModuleIndex(chemins...)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = idx.Close() }()
	styles := lecteurStyles(idx)
	// Every material the objects near IT3D_NEAR (Halo x,y,z) draw: how it is drawn and in which style.
	types := map[int32]bool{}
	var px, py, pz float64
	if _, err := fmt.Sscanf(os.Getenv("IT3D_NEAR"), "%g,%g,%g", &px, &py, &pz); err == nil {
		for i, o := range v.Objects {
			d := math.Sqrt((o.Pos.X-px)*(o.Pos.X-px) + (o.Pos.Y-py)*(o.Pos.Y-py) + (o.Pos.Z-pz)*(o.Pos.Z-pz))
			if d < 6 {
				types[o.TypeID] = true
				sid := int32(0)
				if o.StyleID != nil {
					sid = *o.StyleID
				}
				s := ""
				for _, l := range v.Styles[sid] {
					tint := "-"
					if l.Tint != nil {
						tint = fmtVec(*l.Tint)
					}
					s += fmt.Sprintf(" [%d tint %s x%.2f]", l.Hash, tint, l.Scalar)
				}
				t.Logf("near: object %d type %d at (%.1f %.1f %.1f) d=%.1f style %d%s", i, o.TypeID, o.Pos.X, o.Pos.Y, o.Pos.Z, d, sid, s)
			}
		}
	}
	type vu struct {
		typ            int32
		source, palette uint32
	}
	vus := map[vu]int{}
	for _, p := range m.Poses.Poses {
		o := v.Objects[p.Objet]
		g := m.Poses.Geometries[p.Geometrie]
		if !types[o.TypeID] || g.Ombre {
			continue
		}
		for c := range g.Maillage.Indices {
			vus[vu{o.TypeID, p.sourceDe(c), p.StylePalette}]++
		}
	}
	var avecStyleInfo, sansZones int
	for k := range vus {
		mt := m.Materiaux[k.source]
		if mt.Zones != nil {
			continue
		}
		sansZones++
		tag, err := idx.Extract(k.source)
		if err != nil {
			continue
		}
		if zs := zonesDeStyleInfo(tag, styles); zs != nil {
			avecStyleInfo++
			if avecStyleInfo <= 12 {
				nc := -1
				if mt.Couches != nil {
					nc = len(mt.Couches.Couches)
				}
				t.Logf("own layers, style_info zones too: type %d mat %08x shader %08x style-info zones=[%d zones] couches %d", k.typ, k.source, mt.Shader, len(zs.zones), nc)
			}
		}
	}
	t.Logf("near materials without zones %d, of which carry a readable style_info %d", sansZones, avecStyleInfo)
	if os.Getenv("IT3D_QUIET") != "" {
		return
	}
	for k, n := range vus {
		mt := m.Materiaux[k.source]
		zp := m.Poses.zonesPalette[cleZonesPalette{k.source, k.palette}]
		desc := func(zs *ZonesStyle) string {
			if zs == nil {
				return "nil"
			}
			s := ""
			for _, z := range zs.zones {
				if z.k != nil {
					s += " z" + string(rune('0'+z.numero)) + " mid(" + f3(z.k.Milieu[0]) + " " + f3(z.k.Milieu[1]) + " " + f3(z.k.Milieu[2]) + ")"
				}
			}
			return s
		}
		var lay string
		if mt.Couches != nil {
			for _, c := range mt.Couches.Couches {
				lay += " mid(" + f3(c.Milieu[0]) + " " + f3(c.Milieu[1]) + " " + f3(c.Milieu[2]) + ")"
			}
		}
		t.Logf("type %d mat %08x shader %08x palette %08x x%d surface=%v couches=[%s] zones=[%s] paletteZones=[%s] emissif=%v",
			k.typ, k.source, mt.Shader, k.palette, n, mt.Surface != nil, lay, desc(mt.Zones), desc(zp), mt.Emissif != nil)
	}
}

// zonesDeStyleInfo reads a material's style_info zones in its default style, whatever its shader
// declares; nil without a readable style_info.
func zonesDeStyleInfo(tag []byte, styles LecteurStyles) *ZonesStyle {
	for _, ti := range tagCandidates(tag) {
		offs, targets, err := ti.rootBlockRefs()
		if err != nil {
			continue
		}
		rb, err := ti.rootBlockIndex()
		if err != nil {
			continue
		}
		rAbs, rSize := ti.blockAbs(rb)
		if rAbs < 0 || rAbs+rSize > len(tag) {
			continue
		}
		styleAbs, styleSize, params := blocsStyle(ti, offs, targets)
		if styleAbs < 0 {
			return nil
		}
		zs, _ := zonesStyleInfo(ti, rAbs, styleAbs, styleSize, styles, params, 0)
		return zs
	}
	return nil
}

// brut prints a Bond value compactly: a struct's fields by id, recursively.
func brut(v mapvar.Value) string {
	switch {
	case v.Fields != nil:
		s := "{"
		for fid := uint16(0); fid < 32; fid++ {
			if f, ok := v.Fields[fid]; ok {
				s += fmt.Sprintf(" %d:%s", fid, brut(f))
			}
		}
		return s + " }"
	case v.Items != nil:
		s := "["
		for _, it := range v.Items {
			s += " " + brut(it)
		}
		return s + " ]"
	case v.Float != 0:
		return fmt.Sprintf("%.4g", v.Float)
	case v.Str != "":
		return fmt.Sprintf("%q", v.Str)
	case v.Uint != 0:
		return fmt.Sprintf("u%d", v.Uint)
	default:
		return fmt.Sprintf("%d", v.Int)
	}
}

func fmtVec(v mapvar.Vec3) string {
	return "(" + f3(float32(v.X)) + " " + f3(float32(v.Y)) + " " + f3(float32(v.Z)) + ")"
}

func fmtTrio(b, m, h [3]float32) string {
	return "bot(" + f3(b[0]) + " " + f3(b[1]) + " " + f3(b[2]) + ") mid(" + f3(m[0]) + " " + f3(m[1]) + " " + f3(m[2]) + ") top(" + f3(h[0]) + " " + f3(h[1]) + " " + f3(h[2]) + ")"
}

func f3(x float32) string {
	s := []byte{}
	n := int(x*1000 + 0.5)
	if x < 0 {
		s = append(s, '-')
		n = int(-x*1000 + 0.5)
	}
	d := []byte{byte('0' + n/1000%10), '.', byte('0' + n/100%10), byte('0' + n/10%10), byte('0' + n%10)}
	return string(append(s, d...))
}
