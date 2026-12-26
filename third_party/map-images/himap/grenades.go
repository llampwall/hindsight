// Package himap — grenades.go : le projectile lance de chaque type de grenade, pour le rejeu 3D.
//
// L'identifiant de type de grenade que le film ecrit n'est le GlobalID d'aucun tag des modules
// installes : le type se lit par son RANG (l'ordre des types, celui du film et de l'inventaire). Le
// tag des reglages des grenades (`gggl`, une seule instance, dans `globals`) porte un bloc d'un
// element par type, dans cet ordre ; chaque element reference ses `eqip` (l'objet ramassable) et ses
// `proj` (l'objet lance), en deux paires de meme modele. Le projectile d'un rang est la premiere
// reference `proj` de son element.
package himap

// LOCAL-CHANGE: user-visible strings translated to English.

import (
	"context"
	"fmt"
)

// GroupeReglagesGrenades : le groupe du tag des reglages des grenades.
const GroupeReglagesGrenades = "gggl"

// GroupeProjectile : le groupe des tags de projectile.
const GroupeProjectile = "proj"

// Grenade rend le maillage du projectile de la grenade de rang `rang` ; ErrSansModele quand le rang
// n'a pas de projectile lisible.
func (a *Arsenal) Grenade(ctx context.Context, rang int) (*MaillageMonde, error) {
	projs, err := a.projectilesDeGrenade()
	if err != nil {
		return nil, err
	}
	if rang < 0 || rang >= len(projs) {
		return nil, fmt.Errorf("%w: grenade of rank %d of %d types", ErrSansModele, rang, len(projs))
	}
	return a.objet(ctx, projs[rang], GroupeProjectile)
}

// ProjectilesDeGrenade rend le projectile de chaque type de grenade, par rang.
// LOCAL-CHANGE: exported for the effects the projectile carries (infinite-theater-3d, weapons library).
func (a *Arsenal) ProjectilesDeGrenade() ([]uint32, error) { return a.projectilesDeGrenade() }

// grenadeItemRangs : les StringID d'item de pad de recharge vers leur rang de type (l'ordre du
// bloc `gggl`, le même que Arsenal.Grenade). LOCAL-CHANGE (infinite-theater-3d, onyx), CONFIRMÉ le
// 2026-11-24 sur Recharge contre l'observation de terrain de Jordan (film de jeu) : les quatre
// pads portent 0x1d97FF3E (Sneaky, Whirlpool : FRAG) et 0x02602F9D (Elevator, Hydro : PLASMA),
// et ces StringID sont les items nommés en ASCII « Frag Grenade » et « Plasma Grenade » dans les
// tags fosp du jeu (probes 8/9), rang 0 et 1 dans l'ordre des types du film.
var grenadeItemRangs = map[uint32]int{
	0x1d97ff3e: 0, // Frag Grenade
	0x02602f9d: 1, // Plasma Grenade
	// Spike Grenade (rank 3), CONFIRMED 2026-12-03 against the films: Live Fire's pad 178
	// (deb8c6b1) and Streets' pad 152 (6b7e3adc, d2d08aa2) carry 0xa0c7f064, and each film
	// creates its grenade_spike items (rank 3) on that pad. It was missing, so those pads drew
	// Frag grenades. The Dynamo's item (rank 2) is in no stored map: unknown, its pad draws none.
	0xa0c7f064: 3,
}

// RangGrenadeItem rend le rang de type (Arsenal.Grenade) de l'item de StringID `id` porté par un
// pad de recharge ; false quand l'item est inconnu. LOCAL-CHANGE (infinite-theater-3d, onyx).
// de recharge ; false quand l'item est inconnu. LOCAL-CHANGE (infinite-theater-3d, onyx).
func RangGrenadeItem(id uint32) (int, bool) {
	r, ok := grenadeItemRangs[id]
	return r, ok
}

// projectilesDeGrenade rend le projectile de chaque type de grenade, par rang.
func (a *Arsenal) projectilesDeGrenade() ([]uint32, error) { return GrenadeProjectiles(a.geo) }

// GrenadeProjectiles is Arsenal.ProjectilesDeGrenade read from a geometry module index alone.
// LOCAL-CHANGE (infinite-theater-3d, projectile-loops): the sound extraction has the index, not an
// Arsenal (the grenades' flight loops, internal/footstepsounds/projloops.go).
func GrenadeProjectiles(geo *ModuleIndex) ([]uint32, error) {
	ids := geo.EntreesDuGroupe(GroupeReglagesGrenades)
	if len(ids) != 1 {
		return nil, fmt.Errorf("%w: %d %q tags", ErrSansModele, len(ids), GroupeReglagesGrenades)
	}
	raw, err := geo.Extract(ids[0])
	if err != nil {
		return nil, fmt.Errorf("grenade settings: %w", err)
	}
	projs := map[uint32]bool{}
	for _, d := range dependancesDuGroupe(raw, GroupeProjectile) {
		projs[d] = true
	}
	for _, ti := range tagCandidates(raw) {
		if out := ti.projectilesParElement(projs); len(out) > 0 {
			return out, nil
		}
	}
	return nil, fmt.Errorf("%w: grenade types block not found", ErrSansModele)
}

// projectilesParElement cherche, parmi les blocs du bloc racine, le premier dont chaque element
// reference un projectile de `projs`, et rend la premiere reference de chaque element.
func (ti tagInfo) projectilesParElement(projs map[uint32]bool) []uint32 {
	ri, err := ti.rootBlockIndex()
	if err != nil {
		return nil
	}
	rAbs, _ := ti.blockAbs(ri)
	offs, targets, err := ti.rootBlockRefs()
	if err != nil {
		return nil
	}
	for i, off := range offs {
		n := u32(ti.tag, rAbs+off+tagBlockCountOffset)
		abs, size := ti.blockAbs(targets[i])
		if n <= 0 || size <= 0 || size%n != 0 || abs+size > len(ti.tag) {
			continue
		}
		if out := premiersProjectiles(ti.tag[abs:abs+size], n, projs); out != nil {
			return out
		}
	}
	return nil
}

// premiersProjectiles rend la premiere reference de `projs` de chacun des `n` elements de `bloc`,
// nil quand un element n'en a pas.
func premiersProjectiles(bloc []byte, n int, projs map[uint32]bool) []uint32 {
	pas := len(bloc) / n
	out := make([]uint32, 0, n)
	for e := 0; e < n; e++ {
		trouve := false
		for o := e * pas; o+4 <= (e+1)*pas; o += 4 {
			if v := uint32(u32(bloc, o)); projs[v] {
				out = append(out, v)
				trouve = true
				break
			}
		}
		if !trouve {
			return nil
		}
	}
	return out
}
