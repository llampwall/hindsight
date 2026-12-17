// Package himap — maillage_monde.go : la MATIERE 3D d'une carte, en repere monde.
//
// Le rendu vu du dessus (rendu.go) projette chaque triangle dans un z-buffer et le jette.
// Ce fichier garde les triangles eux-memes : meme parcours d'instances (`ParcourtInstances`),
// meme transformation (`Instance.LocalToWorld`), donc le MEME repere que les positions
// publiees par le rejeu — unites monde Halo (1 u = 3,048 m), Z vers le haut.
//
// Ce que la collecte ne fait PAS : tranche d'altitude, frontiere de mort, eau, rognage aux
// zones. Ce sont des operations sur la grille du rendu vu du dessus ; une vue 3D montre la
// carte entiere.
package himap

// LOCAL-CHANGE: user-visible strings translated to English.

import (
	"context"
	"fmt"
	"image"
	"log/slog"
)

// MaillageMonde est la geometrie d'une carte en repere monde, en deux groupes : la STRUCTURE
// (ce que le rendu vu du dessus dessine) et le DECOR grossier qu'il ecarte.
type MaillageMonde struct {
	// BSP : le GlobalID du sbsp collecte, cle de sa lumiere dans le scenario (SourcesLumiereDe).
	BSP       uint32
	Structure GroupeMaillage
	Decor     GroupeMaillage
	// Terrain : hauteur issue du scenario, publiee avec la structure.
	Terrain GroupeMaillage
	// Ombre : les maillages que le jeu ne dessine pas a l'ecran (`horsPasseVisible`). Gardes a
	// part plutot que jetes : la vue les masque, un diagnostic peut les montrer.
	Ombre GroupeMaillage
	// HorsBoite compte les triangles ecartes parce qu'un de leurs sommets sort de la boite
	// monde declaree de leur instance (meme garde que `AddMeshBorne`).
	HorsBoite int
	// HorsCadre compte les instances ecartees par `OptionsCuisson.CadreMaillage`.
	HorsCadre int
	// SansStructure : collected with OptionsCuisson.AccepteSansStructure; the GLB writer then writes
	// a scene with no node instead of failing (LOCAL-CHANGE infinite-theater-3d).
	SansStructure bool
	// Materiaux : les materiaux lus, par GlobalID. Un ID de `GroupeMaillage.Indices` absent de
	// la table (illisible, ou 0 = rang hors liste) se dessine comme opaque.
	Materiaux map[uint32]Materiau
	// textureCaps (LOCAL-CHANGE (infinite-theater-3d)): les cotes de lecture du build, posees par
	// la collecte (CollecteMaillageMonde/Variante). Zero = le build n'en donne aucune (armes et
	// autres collectes non monde) : la lecture se fait aux cotes standard, comme avant.
	textureCaps TextureCaps
	// passeBC (LOCAL-CHANGE (infinite-theater-3d, onyx)): OptionsCuisson.PasseBC.
	passeBC bool
	// surfaceCote (LOCAL-CHANGE (infinite-theater-3d)): la cote de lecture des surfaces dures
	// (armes, rig). Zero = coteSurface (256, comme avant). Pose par Arsenal.SurfaceCote avant
	// la collecte de l'arme ou du rig.
	surfaceCote int
	// avecNormales (LOCAL-CHANGE (infinite-theater-3d)): the meshes placed carry the game's vertex
	// normals (geometry_normales.go). Set for a map (CollecteMaillageMonde) and for an object or
	// attachment model; the structure, scenario placements and their mobiles then all read theirs.
	avecNormales bool
	teintesForge map[uint32]materiauTeinte
	// stylesForge (LOCAL-CHANGE (infinite-theater-3d)): the variant's Forge styles by style id.
	stylesForge map[int32]*StyleForge
	// surfacesSombres (LOCAL-CHANGE (infinite-theater-3d)): the stand-in materials of the glass
	// panes the game shows dark (vitres_sombres.go), by their allocated GlobalID.
	surfacesSombres map[uint32]surfaceSombre
	// MateriauxIllisibles compte les GlobalID references que les modules ne resolvent pas.
	MateriauxIllisibles int
	// Masques : les textures des decoupes des materiaux, par GlobalID de bitmap. Un materiau
	// dont le masque est absent d'ici se dessine plein.
	Masques map[uint32]Texture
	// MasquesIllisibles compte les masques references que la lecture n'a pas rendus.
	MasquesIllisibles int
	// TexturesCouches : les textures des couches et masques macro (couches.go) et celles des
	// surfaces dures (surface_dure.go), par GlobalID de bitmap. Une couche dont la texture est
	// absente d'ici n'est pas dessinee.
	TexturesCouches map[uint32]Texture
	// TexturesCouchesIllisibles compte les textures de couche que la lecture n'a pas rendues.
	TexturesCouchesIllisibles int
	// ImagesEmissives (LOCAL-CHANGE (infinite-theater-3d)): the light bitmaps of TexturesCouches
	// read as a strip of all their images (LitBitmapImages, for an Emissif.Images), by GlobalID: their
	// image count.
	ImagesEmissives map[uint32]int
	// SurfacesBrutes : les surfaces dures s'ecrivent en images brutes (glb_surfaces_brutes.go), que
	// le lecteur peint du revetement d'un joueur, et non cuites en gris (glb_surface.go).
	SurfacesBrutes bool
	// SurfacesBrutesDe : les materiaux (GlobalID) dont la surface dure s'ecrit en images brutes
	// meme sans SurfacesBrutes (un rig qui porte des bras peints et une arme au rendu cuit).
	SurfacesBrutesDe map[uint32]bool
	// Soleil : le soleil de la carte (LitSoleil), pose par l'appelant ; la collecte ne le lit
	// pas. Nil = carte sans soleil connu, et le GLB n'en publie aucun.
	Soleil *Soleil
	// Exposition : l'exposition de la camera de la carte (LitExposition), posee par l'appelant ;
	// nil = aucune connue, et le GLB n'en publie aucune.
	Exposition *ReglagesExposition
	// Sondes : la lumiere cuite de la carte (LitSondes), posee par l'appelant comme le soleil.
	// Nil = le GLB n'en publie aucune.
	Sondes *SondesLumiere
	// Reflexions : toutes les sondes de reflexion decodables de la carte (ReflectionProbesOf),
	// posees par l'appelant. Vide = le GLB n'en publie aucune (glb_reflection.go). Chaque groupe de
	// materiau choisit la sienne (probe_assign.go, UsableReflectionProbes pour l'ordre publie).
	// LOCAL-CHANGE (infinite-theater-3d, onyx): ported from The Library (85a64c2).
	Reflexions []ProbeReflexion
	// Grade : les LUT de gradation de couleurs de la carte (LitGrade), posees par l'appelant ; nil =
	// aucune connue, et le GLB n'en publie aucune (lut.go). LOCAL-CHANGE (onyx): from
	// infinite-library 25e63ba.
	Grade *Grade
	// CameraFX : les reglages de camera de la carte au-dela du bloc d'exposition (LitCameraFX),
	// poses par l'appelant ; nil = aucun connu. LOCAL-CHANGE (onyx): infinite-library 0ba73ed.
	CameraFX *ReglagesCameraFX
	// Brouillard : le brouillard volumetrique de la carte (LitBrouillard), pose par l'appelant ;
	// nil = aucun connu, et le GLB n'en publie aucun. LOCAL-CHANGE (onyx): brouillard.go.
	Brouillard *Brouillard
	// CielDwsg : la lumiere du ciel de la carte (LitCielDwsg, ciel_dwsg.go), posee par l'appelant
	// comme le brouillard ; nil = aucun connu, et le GLB n'en publie aucun. LOCAL-CHANGE (onyx).
	CielDwsg *CielDwsg
	// CielObjet (LOCAL-CHANGE (infinite-theater-3d, onyx)): the scenario's sky object, the painted
	// dome (ciel_objet.go), read by the collection; nil = none named or readable, and the GLB
	// publishes none (glb_ciel_objet.go).
	CielObjet *CielObjet
	// HauteursTerrain (LOCAL-CHANGE (infinite-theater-3d, onyx)): the scenario's first terrain's
	// height grid, which the volumetric fog measures height from (terrain_hauteurs.go); nil = no
	// terrain read. Published under the fog's terrainFog when its terrain gate is on.
	HauteursTerrain *HauteursTerrain
	AtmosphereForge *AtmosphereForge // LOCAL-CHANGE: Forge lighting scene extras.
	// ReflexionsForge (LOCAL-CHANGE (infinite-theater-3d, onyx)): the variant's Reflection Volumes
	// (forge_reflections.go), published as `levelupForgeReflections`; nil on a native map.
	ReflexionsForge []ReflectionVolume
	// Lumieres : les lumieres posees de la carte (LitLumieres), posees par l'appelant.
	Lumieres []Lumiere
	// Gobos (LOCAL-CHANGE, onyx, infinite-library 76c8ae9): decoded gobo image per `GobS` for spot
	// lights in Lumieres (LitGobos); a spot whose gobo is absent keeps a plain beam (glb_lumieres.go).
	Gobos map[uint32]*image.NRGBA
	// Cones and ConesDecodes (LOCAL-CHANGE (infinite-theater-3d, onyx)): placed light cones
	// (scenario or Forge light objects) and their decoded `licn` definitions/bitmaps (cones.go).
	Cones        []ConeLumiere
	ConesDecodes ConesDecodes
	// LensFlares and Flocks (LOCAL-CHANGE (infinite-theater-3d, onyx)): the scenario's placed lens
	// flares and creature flocks (lens_scenario.go, flocks_scenario.go), ported from
	// infinite-library. Nil = none placed, or the scenario is unreadable.
	LensFlares []LensFlareScenario
	Flocks     []FlockScenario
	// Objets : les objets poses d'une couche de variante (CollecteMaillageVariante), vide pour une
	// carte. Le GLB les publie (glb_objets.go).
	Objets []ObjetPose
	// Poses (LOCAL-CHANGE (infinite-theater-3d)): a variant layer's objects as shared models
	// placed by transform (maillage_variante_poses.go), nil for a map.
	Poses *PosesVariante
	// Decorateurs (LOCAL-CHANGE (infinite-theater-3d)): the grass clumps a terrain scatters,
	// one carpet per decorator mesh, published as GPU instances (decorateurs_pose.go).
	Decorateurs []TapisDecorateur
	// Mobiles (LOCAL-CHANGE (infinite-theater-3d): infinite-library 48a4c9b): the scenario
	// placements that move on a measured loop (mobiles.go), each posed in its own group instead
	// of the structure.
	Mobiles []Mobile
	// Plantes (LOCAL-CHANGE (infinite-theater-3d, onyx)): the plant placements drawn as instances
	// instead of baked into Structure/Decor (plantes_instanciees.go, glb_plantes.go).
	Plantes      []GroupePlante
	indexPlantes map[string]int
	// niveauxPlante gives a plant mesh's level geometries (RuntimeGeoAsset.NiveauxPlante); nil
	// leaves the plants at their finest level.
	niveauxPlante func(ClePlante) (geo []int, niveaux [][]*Mesh, ok bool)
}

// GroupeMaillage est une soupe indexee : `Sommets` porte x,y,z a la suite, `UV[j]` u,v du jeu
// j pour chaque sommet (0,0 quand son maillage n'a pas ce jeu), `Indices` trois indices par
// triangle, rangés par GlobalID de materiau (0 = materiau inconnu).
type GroupeMaillage struct {
	Sommets []float32
	// Normales : normales des sommets quand elles sont connues, sinon vide.
	Normales []float32
	// Tangentes (LOCAL-CHANGE, infinite-library 276b8a40) : x, y, z, w (signe de la bitangente,
	// B = w x cross(N, T)) par sommet quand elles sont connues (les touffes de decorateurs,
	// decorateurs.go), sinon vide.
	Tangentes []float32
	// PoidsFeuillage (LOCAL-CHANGE (infinite-theater-3d, onyx)): the Forge foliage weight per
	// vertex (poids_feuillage.go), written as `_POIDS`; nil when no mesh carries one.
	PoidsFeuillage []float32
	UV             [NJeuxUV][]float32
	Indices        map[uint32][]uint32
	Instances      int
}

// Triangles rend le nombre de triangles du groupe.
func (g *GroupeMaillage) Triangles() int {
	n := 0
	for _, ix := range g.Indices {
		n += len(ix) / 3
	}
	return n
}

// Borne rend la boite englobante du groupe ; ok=false si le groupe est vide.
func (g *GroupeMaillage) Borne() (lo, hi [3]float32, ok bool) {
	if len(g.Sommets) < 3 {
		return lo, hi, false
	}
	copy(lo[:], g.Sommets[:3])
	copy(hi[:], g.Sommets[:3])
	for i := 3; i+2 < len(g.Sommets); i += 3 {
		for k := 0; k < 3; k++ {
			v := g.Sommets[i+k]
			lo[k] = min(lo[k], v)
			hi[k] = max(hi[k], v)
		}
	}
	return lo, hi, true
}

// capsFor rend les cotes de lecture du build : celles posee par la collecte, ou les cotes
// standard quand le maillage n'en porte aucune (armes, pieces, rig et autres collectes non
// monde, qui lisent comme avant).
func (m *MaillageMonde) capsFor() TextureCaps {
	return textureCapsOf(m.textureCaps)
}

// CollecteMaillageMonde lit la geometrie d'une carte NATIVE (meme module, meme bsp que
// `CuitCarteNative` avec les memes options) et la rend en repere monde.
func CollecteMaillageMonde(ctx context.Context, opts OptionsCuisson) (*MaillageMonde, BilanCuisson, error) {
	b := BilanCuisson{Ancres: len(opts.Ancres)}
	if len(opts.Ancres) == 0 {
		return nil, b, ErrSansAncre
	}
	chemins, err := GeometrySearchPathMonde(opts.RacineDeploy, opts.CheminModule)
	if err != nil {
		return nil, b, fmt.Errorf("geometry paths: %w", err)
	}
	// LOCAL-CHANGE (infinite-theater-3d, onyx): the deported map's own modules go in before the
	// `ds` siblings, whose copies of shared ids are stubs and must never win (dsEnDernier).
	chemins = dsEnDernier(opts.RacineDeploy, append(chemins, opts.modulesCarteDeportee()...))
	idx, bsp, bsps, err := ouvreBSPMonde(&b, opts, chemins)
	if err != nil {
		return nil, b, err
	}
	defer func() { _ = idx.Close() }()
	// LOCAL-CHANGE (infinite-theater-3d, onyx): the dominant loops of the collection are the
	// per-instance structure pass and the per-tile terrain pass; the material and texture
	// resolutions follow. Each gets a share of one whole (one item each, so the count is known
	// up front without a second scan of the game) and the running count only moves forward;
	// the callback is throttled inside (at most every ~1% or 200 ms).
	totalProgres := 1 + len(bsp.Instances) + 1
	for _, autre := range bsps {
		if autre.GlobalID != bsp.GlobalID {
			totalProgres += 1 + len(autre.Instances)
		}
	}
	totalProgres += 1 + collecteTerrainsTuiles(idx, opts)
	totalProgres += 1 // the material resolution
	totalProgres += 1 // the terrain texture resolution
	progres := nouveauProgresCuisson(opts.Progres, totalProgres, nil)
	progresTick := func() { progres.avance() } // LOCAL-CHANGE (infinite-theater-3d, onyx): nil-safe
	// LOCAL-CHANGE (infinite-theater-3d): a map's geometry carries the game's vertex normals
	// (geometry_normales.go) so the view shades it smoothly, not per face.
	out := &MaillageMonde{BSP: bsp.GlobalID, textureCaps: textureCapsOf(opts.TextureCaps), passeBC: opts.PasseBC, SansStructure: opts.AccepteSansStructure, avecNormales: true}
	bsp, out.HorsCadre = bsp.dansCadre(opts.CadreMaillage)
	// LOCAL-CHANGE (infinite-theater-3d, onyx): every mesh placed 16+ times (plantes_instanciees.go)
	// leaves the merge and goes instanced. The category (plants or not) reads each rtgo once.
	categories := map[uint32]uint32{}
	categorie := func(id uint32) uint32 {
		if c, ok := categories[id]; ok {
			return c
		}
		var c uint32
		if g, _, ok := idx.Lookup(id); ok && g == GroupeRtgo {
			if a := ouvreAsset(ctx, idx, id, GroupeRtgo); a != nil {
				c = a.CategorieAsset()
			}
		}
		categories[id] = c
		return c
	}
	out.niveauxPlante = func(c ClePlante) ([]int, [][]*Mesh, bool) {
		if g, _, ok := idx.Lookup(c.RTGO); !ok || g != GroupeRtgo {
			return nil, nil, false
		}
		a := ouvreAsset(ctx, idx, c.RTGO, GroupeRtgo)
		if a == nil {
			return nil, nil, false
		}
		return a.NiveauxPlante(c.Mesh)
	}
	// The heavy-mesh rule (estLourde) sums up each mesh placed fewer than 16 times; ChoisitPlantes
	// asks in rtgo order, so one open asset serves all of an rtgo's meshes.
	var resumeID uint32
	var resumeAsset *RuntimeGeoAsset
	resume := func(c ClePlante) (int, bool, bool) {
		if c.RTGO != resumeID {
			resumeID, resumeAsset = c.RTGO, nil
			if g, _, ok := idx.Lookup(c.RTGO); ok && g == GroupeRtgo {
				resumeAsset = ouvreAsset(ctx, idx, c.RTGO, GroupeRtgo)
			}
		}
		if resumeAsset == nil {
			return 0, false, false
		}
		return resumeAsset.ResumeNiveauxPlante(c.Mesh)
	}
	var plantes TablePlantes
	var sbspCourant uint32
	ajoute := func(m *Mesh, in Instance, estDecor, horsPasse bool) {
		if out.routePlante(plantes, m, in, estDecor, horsPasse, sbspCourant) {
			if estDecor {
				b.EcarteesDecor++
			} else {
				b.Dessinees++
			}
			progresTick()
			return
		}
		g := &out.Structure
		if horsPasse {
			g = &out.Ombre
		} else if estDecor {
			g = &out.Decor
			b.EcarteesDecor++
		} else {
			b.Dessinees++
		}
		if !horsPasse {
			in = out.assombrit(in) // LOCAL-CHANGE (infinite-theater-3d)
		}
		g.Instances++
		out.HorsBoite += g.ajoute(m, in, MargeBornageInstance)
		progresTick() // LOCAL-CHANGE (infinite-theater-3d, onyx)
	}
	plantes, sbspCourant = ChoisitPlantes(bsp, categorie, resume), bsp.GlobalID // LOCAL-CHANGE (onyx)
	ParcourtInstances(ctx, idx, bsp, out.avecNormales, ajoute)                  // LOCAL-CHANGE (infinite-theater-3d): geometry_normales.go
	// Collecter les autres structures nommees par le scenario.
	nommes, err := structuresNommees(ctx, opts)
	if err != nil {
		slog.WarnContext(ctx, "unreadable scenarios: only one bsp collected", "error", err)
		nommes = nil
	}
	for _, autre := range bsps {
		if autre.GlobalID == bsp.GlobalID {
			continue
		}
		if !estNomme(autre.GlobalID, nommes) {
			continue
		}
		autre, _ = autre.dansCadre(opts.CadreMaillage)
		plantes, sbspCourant = ChoisitPlantes(autre, categorie, resume), autre.GlobalID // LOCAL-CHANGE (onyx)
		ParcourtInstances(ctx, idx, autre, out.avecNormales, ajoute)                    // LOCAL-CHANGE (infinite-theater-3d): geometry_normales.go
		progresTick()                                                                   // LOCAL-CHANGE (infinite-theater-3d, onyx)
	}
	out.posePlacements(ctx, idx, opts)
	// LOCAL-CHANGE (infinite-theater-3d, onyx): the scenario's sky dome, ciel_objet.go.
	out.CielObjet = collecteCielObjet(ctx, idx, opts, out.capsFor())
	terrain, matieresTerrain, texturesTerrain, decorateurs, err := collecteTerrains(idx, opts, progresTick, &out.HauteursTerrain) // LOCAL-CHANGE (infinite-theater-3d, onyx)
	if err != nil {
		return nil, b, fmt.Errorf("terrain: %w", err)
	}
	out.Terrain = terrain
	out.Decorateurs = decorateurs
	if out.Structure.Triangles()+out.Terrain.Triangles() == 0 && !opts.AccepteSansStructure { // LOCAL-CHANGE (infinite-theater-3d): AccepteSansStructure
		return nil, b, fmt.Errorf("no structure triangle out of %d instances of the %d structures", len(bsp.Instances), len(bsps))
	}
	if err := out.resoutMateriaux(opts, idx); err != nil {
		return nil, b, err
	}
	progresTick() // LOCAL-CHANGE (infinite-theater-3d, onyx)
	// LOCAL-CHANGE (infinite-theater-3d, onyx): infinite-library a664f8e0 (proxy_atlas.go); the
	// log message is English as in this fork.
	if n := out.retireProxysAtlas(); n > 0 {
		slog.InfoContext(ctx, "baked distance-proxy shells removed (proxy_atlas.go)", "triangles", n)
	}
	out.filtreReperesDecorateurs() // LOCAL-CHANGE (infinite-library 276b8a40): clump vertex frames
	if err := out.resoutTexturesTerrain(ctx, idx, matieresTerrain, texturesTerrain); err != nil {
		return nil, b, err
	}
	progresTick() // LOCAL-CHANGE (infinite-theater-3d, onyx)
	slog.InfoContext(ctx, "world mesh collected", "instances", b.Dessinees, "scenery", b.EcarteesDecor,
		"triangles", out.Structure.Triangles(), "trianglesTerrain", out.Terrain.Triangles(), "tuilesTerrain", out.Terrain.Instances, "trianglesDecor", out.Decor.Triangles(), "trianglesOmbre", out.Ombre.Triangles(),
		"horsBoite", out.HorsBoite, "instancesHorsCadre", out.HorsCadre, "materiaux", len(out.Materiaux), "materiauxIllisibles", out.MateriauxIllisibles,
		"masques", len(out.Masques), "masquesIllisibles", out.MasquesIllisibles,
		"texturesCouches", len(out.TexturesCouches), "texturesCouchesIllisibles", out.TexturesCouchesIllisibles)
	return out, b, nil
}

// structuresNommees lit le scenario (levl) de la carte et rend l'ensemble des GlobalID des
// structures qu'il nomme. Nil quand le scenario est illisible ou ne nomme aucune structure.
func structuresNommees(ctx context.Context, opts OptionsCuisson) (map[uint32]bool, error) {
	// Le scenario vit dans le module de la carte, qui n'est pas celui de la geometrie quand
	// celle-ci est deportee dans un module commun.
	chemin := opts.CheminModuleCarte
	if chemin == "" {
		chemin = opts.CheminModule
	}
	n, err := LitNiveau(chemin)
	if err != nil {
		return nil, err
	}
	if len(n.Structures) == 0 {
		return nil, nil
	}
	out := make(map[uint32]bool, len(n.Structures))
	for _, s := range n.Structures {
		if s.BSP != 0 {
			out[s.BSP] = true
		}
	}
	return out, nil
}

// estNomme dit si la structure `id` est dans l'ensemble des structures nommees par le scenario.
// Un ensemble nil (scenario illisible ou vide) ne nomme aucune structure : on ne collecte
// que le bsp joue.
func estNomme(id uint32, nommes map[uint32]bool) bool {
	if nommes == nil {
		return false
	}
	return nommes[id]
}

// resoutMateriaux lit les tags `mat ` de tous les materiaux references par les groupes ; leurs
// shaders se lisent dans l'index de geometrie `idxGeo`.
func (m *MaillageMonde) resoutMateriaux(opts OptionsCuisson, idxGeo *ModuleIndex) error {
	chemins, err := CheminsMateriaux(opts.RacineDeploy, opts.CheminModule)
	if err != nil {
		return err
	}
	idx, err := NewModuleIndex(append(chemins, opts.modulesCarteDeportee()...)...)
	if err != nil {
		return fmt.Errorf("material module index: %w", err)
	}
	defer func() { _ = idx.Close() }()
	m.lisMateriaux(idx, idxGeo)
	return nil
}

// lisMateriaux lit dans `idxMat` les materiaux references par les groupes, leurs shaders dans `idxGeo`.
func (m *MaillageMonde) lisMateriaux(idxMat, idxGeo *ModuleIndex) {
	vus := map[uint32]bool{}
	var ids []uint32
	groupes := []*GroupeMaillage{&m.Structure, &m.Decor, &m.Ombre}
	for i := range m.Decorateurs {
		groupes = append(groupes, &m.Decorateurs[i].Maillage)
	}
	for i := range m.Mobiles { // LOCAL-CHANGE (infinite-theater-3d): infinite-library 48a4c9b
		groupes = append(groupes, &m.Mobiles[i].Groupe)
	}
	for i := range m.Plantes { // LOCAL-CHANGE (infinite-theater-3d, onyx): plantes_instanciees.go
		groupes = append(groupes, &m.Plantes[i].Maillage)
	}
	for _, g := range groupes {
		for id := range g.Indices {
			_, sombre := m.surfacesSombres[id] // LOCAL-CHANGE (infinite-theater-3d): no `mat ` tag
			if id != 0 && !vus[id] && !sombre {
				vus[id] = true
				ids = append(ids, id)
			}
		}
	}
	m.Materiaux, m.MateriauxIllisibles = LitMateriaux(idxMat, idxGeo, ids)
}

// ajoute place un maillage par son instance et rend le nombre de triangles ecartes hors de la
// boite monde declaree de l'instance (elargie de `marge`).
//
// Garde PAR TRIANGLE ENTIER, pas par pixel comme le rendu vu du dessus : quelques instances des
// modules globaux debordent de leur boite d'un facteur ~40 (cf. `AddMeshBorne`) ; en 3D, un
// triangle a moitie dehors est un triangle aberrant.
func (g *GroupeMaillage) ajoute(m *Mesh, in Instance, marge float64) int {
	lo := [3]float64{in.AABBMin[0] - marge, in.AABBMin[1] - marge, in.AABBMin[2] - marge}
	hi := [3]float64{in.AABBMax[0] + marge, in.AABBMax[1] + marge, in.AABBMax[2] + marge}
	base := uint32(len(g.Sommets) / 3)
	dedans := make([]bool, len(m.Vertices))
	for i, s := range m.Vertices {
		w := in.LocalToWorld(s)
		dedans[i] = dansBoite(w, lo, hi)
		g.Sommets = append(g.Sommets, float32(w[0]), float32(w[1]), float32(w[2]))
		// LOCAL-CHANGE (infinite-theater-3d, onyx): an empty UV slot already carries the stream the
		// game binds in its place (geometry_uv.go uvs); zeros remain only where no stream is readable.
		for j, jeu := range m.UV {
			if jeu != nil {
				g.UV[j] = append(g.UV[j], jeu[i][0], jeu[i][1])
			} else {
				g.UV[j] = append(g.UV[j], 0, 0)
			}
		}
	}
	g.ajouteNormales(m, in, int(base)) // LOCAL-CHANGE (infinite-theater-3d): geometry_normales.go
	g.ajoutePoids(m, int(base))        // LOCAL-CHANGE (infinite-theater-3d, onyx): poids_feuillage.go
	if g.Indices == nil {
		g.Indices = map[uint32][]uint32{}
	}
	mats := materiauxDesTriangles(m, in)
	// Une pose miroir (determinant negatif) retourne les faces : l'ordre des sommets est inverse
	// pour qu'une face vue de face le reste dans le maillage monde.
	b, c := 1, 2
	if in.miroir() {
		b, c = 2, 1
	}
	ecartes := 0
	for k, t := range m.Triangles {
		if !dedans[t[0]] || !dedans[t[1]] || !dedans[t[2]] {
			ecartes++
			continue
		}
		g.Indices[mats[k]] = append(g.Indices[mats[k]], base+uint32(t[0]), base+uint32(t[b]), base+uint32(t[c]))
	}
	return ecartes
}

// miroir dit si la pose retourne l'espace : determinant de (avant.sx, gauche.sy, haut.sz) negatif.
func (in Instance) miroir() bool {
	f, l, u := in.Forward, in.Left, in.Up
	det := f[0]*(l[1]*u[2]-l[2]*u[1]) - f[1]*(l[0]*u[2]-l[2]*u[0]) + f[2]*(l[0]*u[1]-l[1]*u[0])
	return det*in.Scale[0]*in.Scale[1]*in.Scale[2] < 0
}

// materiauxDesTriangles rend le GlobalID de materiau de chaque triangle : celui de sa part, 0
// hors de toute part ou pour un rang hors de la liste de l'instance.
func materiauxDesTriangles(m *Mesh, in Instance) []uint32 {
	out := make([]uint32, len(m.Triangles))
	for _, p := range m.Parts {
		if p.Materiau < 0 || p.Materiau >= len(in.Materiaux) {
			continue
		}
		id := in.Materiaux[p.Materiau]
		for k := p.Debut; k < p.Debut+p.Compte && k < len(out); k++ {
			out[k] = id
		}
	}
	return out
}

// dansCadre rend le bsp reduit aux instances dont la boite monde touche le rectangle `cadre`
// (minX, minY, maxX, maxY), et le nombre d'instances ecartees. Un cadre vide (zero, ou max <= min)
// rend le bsp entier.
func (b BSPInstances) dansCadre(cadre [4]float64) (BSPInstances, int) {
	if cadre[2] <= cadre[0] || cadre[3] <= cadre[1] {
		return b, 0
	}
	gardees := make([]Instance, 0, len(b.Instances))
	for _, in := range b.Instances {
		if in.AABBMax[0] >= cadre[0] && in.AABBMin[0] <= cadre[2] && in.AABBMax[1] >= cadre[1] && in.AABBMin[1] <= cadre[3] {
			gardees = append(gardees, in)
		}
	}
	ecartees := len(b.Instances) - len(gardees)
	b.Instances = gardees
	return b, ecartees
}

func dansBoite(p, lo, hi [3]float64) bool {
	for k := 0; k < 3; k++ {
		if p[k] < lo[k] || p[k] > hi[k] {
			return false
		}
	}
	return true
}
