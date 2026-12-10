// LOCAL-CHANGE (infinite-theater-3d, onyx): new file, ported from The Library's
// mapextractor/internal/himap/reflection_probes.go (infinite-library 85a64c2, 2026-11-22).

// Package himap — reflection_probes.go: a level's own reflection cube maps.
//
// SOURCE. The scenario (`levl`) carries, at root +0x650, a TagBlock of 0x120-byte records, one per
// placed reflection cube (a `Cubemap Volumes` record): a tag reference to a `bitm` cube bitmap at
// +0x58 (confirmed: on every record measured, the reference's group fourCC is "bitm"), and a world
// position at +0x44/+0x48/+0x4c, the record's Dumpling center point. On every Recharge and Live Fire
// record it equals the volume center the game's fill builds from the outer points (CONFIRMED,
// The Library's docs/research/reflection-probe-volumes.md); the cube's capture point is that center
// plus Cubemap Origin (+0x78). The volume itself (shape, extents, fade) is reflection_volumes.go's
// ReflectionVolume, read into each probe's Volume. A second, smaller block at
// root +0xf4 (SOLVED: "+21 more") is not read here: its own TagBlock count did not resolve on
// Recharge's tag (measured 2026-11-21), so its shape needs its own probe before a reader is built.
//
// A probe's cube bitmap holds one `bitmaps` record (kind "cube", not six), its six faces packed
// MIP-MAJOR in the resource blob (all six faces' mip 0, then all six faces' mip 1, ...; settled by
// decoding both hypotheses and reading the PNGs, see cube_faces.go's header). Measured on
// Recharge's first probe, `bitm` e726faf2: 128x128 bc6h_uf16, 7 declared mip levels; the chain
// actually runs one level further to 1x1, which is not declared — summing LevelSize(128,128)..
// LevelSize(1,1) gives exactly 1/6th of the blob's ActualResourceSize, confirming the total byte
// count (not, by itself, the layout). cube_faces.go reads them.
package himap

import (
	"fmt"
	"image"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/himodule"
)

const (
	// levlOffReflectionProbes: the TagBlock field of a scenario's reflection probes, root +0x650.
	levlOffReflectionProbes = 0x650
	reflectionProbeStride   = 0x120
	// reflectionProbeOffPos: candidate world position (3 x f32); see the header note above.
	reflectionProbeOffPos = 0x44
	// reflectionProbeOffBitmap: the probe's cube `bitm` reference.
	reflectionProbeOffBitmap = 0x58
)

// ReflectionProbe is one reflection cube map a level places.
type ReflectionProbe struct {
	// Position is the probe's placement, Halo world axes. Measured plausible, not confirmed (see
	// the file header).
	Position [3]float64
	// Bitmap is the GlobalID of the probe's cube `bitm` (confirmed group).
	Bitmap uint32
	// Volume is the region the probe lights and its fade (reflection_volumes.go).
	Volume ReflectionVolume
}

// LitSondesReflexion reads the reflection probes of the `levl` of a native map's `pc` module.
func LitSondesReflexion(cheminModuleCarte string) ([]ReflectionProbe, error) {
	m, err := himodule.Open(cheminModuleCarte)
	if err != nil {
		return nil, err
	}
	defer func() { _ = m.Close() }()
	levls := m.Files(groupeScenario)
	if len(levls) != 1 {
		return nil, fmt.Errorf("himap: %d tags %s dans %s (attendu 1)", len(levls), groupeScenario, cheminModuleCarte)
	}
	ti, err := tagDeEntree(m, levls[0])
	if err != nil {
		return nil, fmt.Errorf("himap: %s: %w", groupeScenario, err)
	}
	return litReflectionProbes(ti)
}

// litReflectionProbes reads the reflection probes block of an already-open `levl` tag. A record
// whose bitmap reference is empty or not a `bitm` is skipped (holds no cube map), not an error.
func litReflectionProbes(ti tagInfo) ([]ReflectionProbe, error) {
	racine, err := ti.rootBlockIndex()
	if err != nil {
		return nil, err
	}
	rabs, rtaille := ti.blockAbs(racine)
	if levlOffReflectionProbes+compteTagBlock+4 > rtaille {
		return nil, fmt.Errorf("himap: %s: root block of %#x bytes", groupeScenario, rtaille)
	}
	n := u32(ti.tag, rabs+levlOffReflectionProbes+compteTagBlock)
	cible := ti.subBlockTarget(racine, levlOffReflectionProbes)
	if n == 0 || cible < 0 {
		return nil, nil
	}
	abs, taille := ti.blockAbs(cible)
	if taille != n*reflectionProbeStride || abs+taille > len(ti.tag) {
		return nil, fmt.Errorf("himap: %s: %d reflection probes over %#x bytes, expected %#x bytes each",
			groupeScenario, n, taille, reflectionProbeStride)
	}
	// LOCAL-CHANGE (infinite-theater-3d, onyx): the record's `Cubemap Volumes` fields (reflection_volumes.go).
	subs := ti.sousBlocsParOffset(cible)
	out := make([]ReflectionProbe, 0, n)
	for i := 0; i < n; i++ {
		o := abs + i*reflectionProbeStride
		// LOCAL-CHANGE (infinite-theater-3d, onyx): the Library's readTagRef (effects.go) is not in
		// this copy; the same read inline: GlobalID at +0x08, reversed group fourCC at +0x08+0x0c.
		id := uint32(u32(ti.tag, o+reflectionProbeOffBitmap+0x08))
		g := o + reflectionProbeOffBitmap + 0x08 + refOffGroupe
		if id == 0xffffffff || id == 0 || groupeInverse(ti.tag[g:g+4]) != GroupeBitmap {
			continue
		}
		p := ReflectionProbe{Bitmap: id, Volume: readReflectionVolume(ti, o, i, subs)}
		p.Position[0] = f32(ti.tag, o+reflectionProbeOffPos)
		p.Position[1] = f32(ti.tag, o+reflectionProbeOffPos+4)
		p.Position[2] = f32(ti.tag, o+reflectionProbeOffPos+8)
		out = append(out, p)
	}
	return out, nil
}

// ReflexionProchaine reads the reflection probes of a native map's scenario and decodes the six
// faces of the one nearest `near` (Halo world axes). ok=false when the level has no reflection
// probe (not an error); an error when the probe block or the chosen probe's cube bitmap do not
// read.
func ReflexionProchaine(cheminModuleCarte string, near [3]float64) (ReflectionProbe, [CubeFaceCount]*image.NRGBA, bool, error) {
	var faces [CubeFaceCount]*image.NRGBA
	m, err := himodule.Open(cheminModuleCarte)
	if err != nil {
		return ReflectionProbe{}, faces, false, err
	}
	defer func() { _ = m.Close() }()
	levls := m.Files(groupeScenario)
	if len(levls) != 1 {
		return ReflectionProbe{}, faces, false, fmt.Errorf("himap: %d tags %s dans %s (attendu 1)", len(levls), groupeScenario, cheminModuleCarte)
	}
	ti, err := tagDeEntree(m, levls[0])
	if err != nil {
		return ReflectionProbe{}, faces, false, fmt.Errorf("himap: %s: %w", groupeScenario, err)
	}
	probes, err := litReflectionProbes(ti)
	if err != nil {
		return ReflectionProbe{}, faces, false, err
	}
	if len(probes) == 0 {
		return ReflectionProbe{}, faces, false, nil
	}
	i := NearestReflectionProbe(probes, near)
	if idx, idxErr := reflectionProbeIndex(cheminModuleCarte); idxErr == nil {
		defer func() { _ = idx.Close() }()
		faces, err = LitFacesCubeIdx(idx, probes[i].Bitmap)
	} else {
		faces, err = LitFacesCube(m, probes[i].Bitmap)
	}
	if err != nil {
		return probes[i], faces, false, err
	}
	return probes[i], faces, true, nil
}

// ReflectionProbesOf reads every reflection probe of a native map's scenario and decodes the cube
// faces of each one that reads (LitFacesCube); a probe whose bitmap does not decode is skipped and
// counted, not an error (docs/SOLVED.md "Reflection cube maps" buckets why). maxFaceSize bounds each
// published face to at most maxFaceSize x maxFaceSize (cube_downscale.go; 0: no downscale) — a level
// placing many probes publishes all of them, so their total size needs a cap. ok=false when the
// level has no reflection probe at all (not an error).
func ReflectionProbesOf(cheminModuleCarte string, maxFaceSize int) (probes []ProbeReflexion, total, failed int, ok bool, err error) {
	m, err := himodule.Open(cheminModuleCarte)
	if err != nil {
		return nil, 0, 0, false, err
	}
	defer func() { _ = m.Close() }()
	levls := m.Files(groupeScenario)
	if len(levls) != 1 {
		return nil, 0, 0, false, fmt.Errorf("himap: %d tags %s dans %s (attendu 1)", len(levls), groupeScenario, cheminModuleCarte)
	}
	ti, err := tagDeEntree(m, levls[0])
	if err != nil {
		return nil, 0, 0, false, fmt.Errorf("himap: %s: %w", groupeScenario, err)
	}
	raw, err := litReflectionProbes(ti)
	if err != nil {
		return nil, 0, 0, false, err
	}
	if len(raw) == 0 {
		return nil, 0, 0, false, nil
	}
	// A probe's own bitm reference does not always live in the map's own module (205 of the 1493
	// probes measured 2026-11-21: moduleindex.go's own finding for geometry, confirmed here for
	// bitmaps too). The index's search path tries the map module first, then every global module, so
	// a map-local bitmap still resolves from the map module alone when a search path cannot be built
	// (deployRoot unreadable): fall back to the single-module reader rather than fail the whole map.
	idx, idxErr := reflectionProbeIndex(cheminModuleCarte)
	if idxErr == nil {
		defer func() { _ = idx.Close() }()
	}
	out := make([]ProbeReflexion, 0, len(raw))
	for _, p := range raw {
		var faces [CubeFaceCount]*image.NRGBA
		var lin [CubeFaceCount]*FaceLineaire
		var ferr error
		if idxErr == nil {
			faces, lin, ferr = LitFacesCubeLineaireIdx(idx, p.Bitmap)
		} else {
			faces, lin, ferr = LitFacesCubeLineaire(m, p.Bitmap)
		}
		if ferr != nil {
			failed++
			continue
		}
		if maxFaceSize > 0 {
			for i, f := range faces {
				if f != nil {
					faces[i] = downscaleNRGBA(f, maxFaceSize)
				}
			}
			// LOCAL-CHANGE (onyx): the linear faces on the same bound (glb_reflection_hdr.go).
			for i, f := range lin {
				if f != nil {
					lin[i] = f.reduit(maxFaceSize)
				}
			}
		}
		out = append(out, ProbeReflexion{Position: p.Position, Faces: faces, Lineaire: lin, Volume: p.Volume})
	}
	return out, len(raw), failed, true, nil
}

// reflectionProbeIndex builds the cross-module search index a reflection probe's bitmap may live
// in (moduleindex.go's GeometrySearchPathMonde: the map module first, then globals, Forge geometry,
// and the scenario's own object modules — the same order already proven for geometry/materials).
func reflectionProbeIndex(cheminModuleCarte string) (*ModuleIndex, error) {
	root, err := DeployRoot()
	if err != nil {
		return nil, err
	}
	chemins, err := GeometrySearchPathMonde(root, cheminModuleCarte)
	if err != nil {
		return nil, err
	}
	return NewModuleIndex(chemins...)
}

// NearestReflectionProbe returns the index of the probe of probes whose Position is closest to p
// (Halo world axes), or -1 when probes is empty. One probe per surface or object, picked by
// straight-line distance (no visibility, no blend between probes).
func NearestReflectionProbe(probes []ReflectionProbe, p [3]float64) int {
	positions := make([][3]float64, len(probes))
	for i, pr := range probes {
		positions[i] = pr.Position
	}
	return nearestPosition(positions, p)
}

// NearestDecodedProbe is NearestReflectionProbe for the decoded probes a GLB publishes
// (ProbeReflexion, glb_reflection.go's levelupReflections): the index into probes nearest p, or -1
// when probes is empty. Used to assign each mesh primitive/material group its own reflection probe
// (mesh/material-group granularity, not per-triangle: cheap — one centroid and one nearest-probe
// lookup per material in a group, instead of splitting every material's own triangle list by region
// the way Installation 08's probes3d.ts splitByProbe does per triangle).
func NearestDecodedProbe(probes []ProbeReflexion, p [3]float64) int {
	positions := make([][3]float64, len(probes))
	for i, pr := range probes {
		positions[i] = pr.Position
	}
	return nearestPosition(positions, p)
}

// nearestPosition returns the index of positions closest to p by squared straight-line distance, or
// -1 when positions is empty.
func nearestPosition(positions [][3]float64, p [3]float64) int {
	best, bestDist := -1, 0.0
	for i, pos := range positions {
		dx, dy, dz := pos[0]-p[0], pos[1]-p[1], pos[2]-p[2]
		d := dx*dx + dy*dy + dz*dz
		if best < 0 || d < bestDist {
			best, bestDist = i, d
		}
	}
	return best
}
