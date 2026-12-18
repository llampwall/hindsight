// LOCAL-CHANGE (infinite-theater-3d): log and error strings translated to English.
package replay

// ground_weapon_pads.go — LES SOCLES D'ARME du match : où une arme réapparaît, quand elle y est,
// et quand le socle redevient vide.
//
// CE QUE LE CALQUE PUBLIE, ET CE QU'IL REFUSE DE PUBLIER (arbitrages des 2026-08-17) :
//
//	PUBLIÉ    les SOCLES du match — une position où des armes de MÊME famille réapparaissent
//	          (>= 2 fois, à moins d'un mètre) ; leurs apparitions ; l'intervalle de présence
//	          borné par le recensement des images-clés ; le cycle mesuré DEPUIS la disparition
//	          quand il est stable. Et les OCCUPATIONS qui se sont achevées (`padPickups`).
//
//	REFUSÉ    le RAMASSEUR. L'oracle des loadouts a été mesuré deux fois, par slot de vie puis
//	          par joueur (pont `SlotXUID` du constructeur) : 88,1 % puis 79,7 % là où il peut
//	          parler, contre >= 90 % exigé, et le seuil n'a pas été rebaissé. `PadPickup.XUID`
//	          existe et EST RENSEIGNE depuis le schema 30 (2026-08-31) quand l evenement natif
//	          `biped_pickup` date l occupation ; `null` sinon, et le champ dit pourquoi.
//
//	REFUSÉ    les « ramassages » d'armes LÂCHÉES à une mort. La mesure les a séparés des socles :
//	          l'accord de l'oracle y passe SOUS son propre témoin (32,1 % contre 65,0 %), ce qui
//	          est la signature d'un critère qui ne mesure rien — une arme lâchée à une mort
//	          disparaît le plus souvent toute seule (despawn). Elles ne sont pas publiées.
//
//	REFUSÉ    un CATALOGUE de carte. Le critère tranché du plan (>= 80 % de recouvrement, même
//	          famille, < 1 m, dans les deux sens) n'est atteint par aucune des trois paires de
//	          films mesurées (meilleure : 70,0 %). Ce que la mesure dit est plus fin : les DIX
//	          socles de Catalyst sont aux dix mêmes coordonnées AU CENTIMÈTRE dans deux films,
//	          mais trois portent une arme différente. **Le socle appartient à la carte, l'arme
//	          qui y apparaît appartient au match** — d'où une publication PAR MATCH.
//
//	PUBLIÉ    les POWER-UPS de socle, depuis le 2026-08-19 — la voie `ti=37` (`powerup_pads.go`).
//	          LE NÉGATIF DE CORPUS QUI FIGURAIT ICI (« 5 apparitions sur 8 films, toutes lâchées
//	          à une mort, zéro grappe ») ÉTAIT UN ARTEFACT DE LA CHAÎNE QUI LE MESURAIT : il ne
//	          comptait que les poses que `confirmPlacements` retient, c'est-à-dire celles qui ont
//	          une vie DELTA — un socle n'en a aucune. Mesuré sans cet oracle, le socle central de
//	          Catalyst rend 9 et 7 créations au MÊME centimètre sur les deux films KOTH, et zéro
//	          sur les deux films CTF de la même carte (le sous-mode arme le socle).

import (
	"cmp"
	"context"
	"log/slog"
	"slices"

	"github.com/JGtm/halo-infinite-film-decoder/internal/facts/fallback"
	"github.com/JGtm/halo-infinite-film-decoder/internal/facts/objectives"
	"github.com/JGtm/halo-infinite-film-decoder/internal/grammar"
)

// LES QUATRE TYPES PUBLIÉS DU CALQUE (`WeaponPad`, `PadPresence`, `PadCycle`, `PadPickup`)
// vivent dans `document_ground_weapons.go` : c'est la FORME de l'artefact, avec la chronique du
// schéma 11. Ce fichier-ci porte la RÈGLE qui la remplit.

// GroundWeaponCoverage dit ce que le calque a lu, ce qu'il a retenu, et ce qu'il a écarté.
//
// SANS ELLE, ZÉRO SOCLE NE SE LIT PAS. Un film sans arme au sol lisible, un film dont toutes les
// apparitions sont des armes lâchées à une mort (Super Fiesta : 82,3 % de lâchers, zéro socle) et
// un film qu'on n'a pas su balayer rendent tous trois zéro socle — seuls ces compteurs les
// distinguent.
type GroundWeaponCoverage struct {
	// Scanned dit que le film a été balayé jusqu'au bout (cf. WorldObjectScan.Scanned).
	Scanned bool `json:"scanned"`
	// Slots est la largeur de la bande de slots de l'archétype ; Anchors le nombre d'en-têtes
	// de création reconnus (bruit compris) ; Accepted ceux que l'oracle de position a validés.
	Slots    int `json:"slots"`
	Anchors  int `json:"anchors"`
	Accepted int `json:"accepted"`
	// Kept / Rejected : les créations acceptées dont l'identité SE RÉSOUT dans le catalogue
	// d'armes, et les autres. L'invariant `Kept + Rejected == Accepted` est testé, et les deux
	// termes sont COMPTÉS chacun sur son chemin — `Rejected` ne se déduit pas d'`Accepted`,
	// sans quoi la somme se vérifierait elle-même (correctif de revue du 2026-08-17).
	//
	// CE FILTRE EST LE GARDE-FOU DU CALQUE : l'acceptation seule ne discrimine pas (une bande
	// FANTÔME de même cardinalité rendait 398 créations acceptées contre 366 pour la vraie
	// bande sur un film), l'identité si — 13 fantômes croisées contre 1 785 réelles.
	Kept     int `json:"kept"`
	Rejected int `json:"rejected"`
	// Objectives est le SOUS-ENSEMBLE de `Rejected` que le manifeste du titre NOMME : les
	// objets d'objectif (le drapeau de CTF), écartés parce qu'on sait ce qu'ils sont.
	//
	// POURQUOI IL SE PUBLIE. Sans lui, un drapeau reconnu et un octet de bruit sortent par la
	// même porte et se comptent dans le même nombre : « 110 écartées » ne dirait pas que 110
	// d'entre elles sont le drapeau, et le jour où la table d'identité du titre serait vide,
	// rien ne le signalerait. Un film d'un autre mode le laisse à zéro, et c'est la mesure.
	Objectives int `json:"objectives"`
	// Dropped / Spawned : les apparitions retenues, classées par la règle du lâcher (une vie de
	// bipède s'achève à moins de 2 frames et 1,5 m). AtRest en est le sous-ensemble sans vie
	// delta — les candidats « apparus au repos », d'où sortent les socles.
	Dropped int `json:"dropped"`
	Spawned int `json:"spawned"`
	AtRest  int `json:"atRest"`
	// Clusters est le nombre de grappes formées ; Pads celles qui récurrent (>= 2 apparitions)
	// et sont donc publiées comme socles.
	Clusters int `json:"clusters"`
	Pads     int `json:"pads"`
	// Occupancies est le nombre d'apparitions PORTÉES par un socle publié — le dénominateur des
	// trois suivants. Dated : un joueur est passé à moins de 1,5 m dans l'intervalle de
	// disparition. Unknown : personne n'est passé, la disparition reste bornée sans plus.
	// Never : l'arme est encore recensée à la dernière image-clé du film.
	//
	// LA DISTINCTION EST PUBLIÉE MÊME SI L'ARTEFACT NE PUBLIE PAS LA DATATION : c'est elle qui
	// dit sur quelle proportion des occupations le cycle a pu se mesurer.
	Occupancies int `json:"occupancies"`
	Dated       int `json:"dated"`
	Unknown     int `json:"unknown"`
	Never       int `json:"never"`
	// Cycles est le nombre de socles dont le cycle est ÉTABLI, donc publié. Les autres portent
	// `cycle: null`.
	Cycles int `json:"cycles"`
	// LES QUATRE CHAMPS SUIVANTS SONT LA VOIE `ti=37` — les socles de POWER-UP (schéma 17, cf.
	// powerup_pads.go). Tous les compteurs ci-DESSUS restent ceux de la voie `ti=42` : les
	// mélanger aurait rendu illisible le seul chiffre qui compte quand un calque se tait
	// (« combien de créations cette voie-là a-t-elle lues ? »).
	//
	// LES OCCUPATIONS, ELLES, SONT COMMUNES (`Occupancies` et ses trois issues, `Cycles`) : un
	// socle est un socle, quelle que soit sa nature, et l'invariant `Dated + Unknown + Never ==
	// Occupancies` vaut sur les deux voies réunies. `len(weaponPads) == Pads + PowerupPads`.
	//
	// PowerupScanned dit que le film a été balayé pour `ti=37` jusqu'au bout. Sans lui, un film
	// dont l'archétype est absent des images-clés et un film sans aucun power-up de socle
	// rendraient tous deux zéro, et se liraient pareil.
	PowerupScanned bool `json:"powerupScanned"`
	// PowerupAccepted est le nombre de records de création `ti=37` dont le corps s'est déroulé
	// (masque valide, position décodable) ; PowerupKept ceux dont l'identité `eqip` se résout en
	// famille `powerup_*` du manifeste.
	//
	// L'ÉCART ENTRE LES DEUX EST LE GARDE-FOU : l'en-tête NEW n'est pas sélectif (un quart des
	// positions de bit tirées au hasard passent le test de bande sur un film BTB), et c'est
	// l'identité qui discrimine. `PowerupKept == 0` avec `PowerupAccepted > 0` ne veut PAS dire
	// « pas de power-up » : cela peut aussi vouloir dire que la table de familles du titre est
	// vide, ou que les largeurs du bloc MPP n'ont pas été réinstallées.
	PowerupAccepted int `json:"powerupAccepted"`
	PowerupKept     int `json:"powerupKept"`
	// PowerupPads est le nombre de socles de power-up publiés — le sous-ensemble de
	// `weaponPads` que cette voie porte.
	PowerupPads int `json:"powerupPads"`
	// HorsEmprise : les socles d'ARME dont la position tombe hors de l'emprise jouée du film.
	// Releves : ceux que leurs prises datées relèvent au lieu où l'arme est prise ;
	// PlusieursLieux : ceux dont les prises datées tombent en plusieurs lieux. Les autres n'ont pas
	// assez de prises datées pour se localiser (ground_weapon_pads_releve.go).
	HorsEmprise    int `json:"horsEmprise"`
	Releves        int `json:"releves"`
	PlusieursLieux int `json:"plusieursLieux"`
}

// Balanced vérifie les deux invariants du calque : toute création acceptée est retenue ou
// écartée, et toute occupation de socle a l'une des trois issues. Une somme fausse signale une
// fuite — un chemin de rejet non compté.
//
// IL PEUT ÉCHOUER, ET C'EST LE POINT (correctif de revue du 2026-08-17). Les deux sommes étaient
// des tautologies : `Rejected` était posé par différence, et les trois statuts d'occupation
// étaient incrémentés dans le même `switch` que le compteur d'occupations. Aucune des deux ne
// pouvait tomber, donc aucune ne contrôlait rien. `Rejected` se compte désormais sur le chemin
// de rejet, et la première somme tombe dès qu'une création acceptée n'atteint pas l'assemblage.
func (c GroundWeaponCoverage) Balanced() bool {
	return c.Kept+c.Rejected == c.Accepted &&
		c.Dated+c.Unknown+c.Never == c.Occupancies &&
		c.PowerupKept <= c.PowerupAccepted
}

// padChainInputs porte ce qu'une voie de la chaîne des socles consomme en plus de sa lecture de
// film et de sa règle (règle des 5 paramètres — ces trois-là voyagent toujours ensemble).
type padChainInputs struct {
	lives     map[uint32][]equipLife
	positions []grammar.BipedPosition
	clock     replayClock
	// resetsUS (LOCAL-CHANGE (infinite-theater-3d)) are the match's round-reset instants, on the
	// SAME clock as a creation's `Appar.TUS` (built by [gwRoundResetInstantsUS] from
	// `objectives.RoundIdentity.ResetStartsMS`). A round reset re-creates an item on a pad while
	// the previous round's real, untaken item still sits there — [gwDropPlaceholderMembers] reads
	// a creation within [gwRoundResetMarginUS] of one of these instants as that re-creation, not
	// a true placeholder's follower. Empty: mono-round film, or the round boundaries could not be
	// placed on this axis (origin unresolved) — the rule then runs exactly as it did before this
	// change (CONFIRMED by the Library over 84 films that a reset can otherwise be misread).
	resetsUS []uint64
}

// padChainCounts porte les comptes d'UNE voie. La couverture les VENTILE ensuite : les armes
// champ par champ, les power-ups en trois nombres (cf. GroundWeaponCoverage).
//
// POURQUOI ILS NE S'ÉCRIVENT PAS DIRECTEMENT DANS LA COUVERTURE : les deux voies emploient le
// MÊME code, et un code qui écrirait dans des champs nommés « arme » depuis la voie des
// power-ups mélangerait deux dénominateurs — c'est exactement ce que la couverture existe pour
// empêcher.
type padChainCounts struct {
	accepted, kept, rejected, objectives int
	dropped, spawned, atRest             int
	clusters, pads                       int
	// candidates (LOCAL-CHANGE (infinite-theater-3d)): the voie's single-apparition clusters
	// (`gwPadCandidates`), carried out beside the counts; candidatePicks their completed
	// occupations, `Pad` an index into candidates.
	candidates     []WeaponPad
	candidatePicks []PadPickup
}

// buildWeaponPads assemble les socles du match — LES DEUX NATURES — et les occupations achevées.
//
// LES DEUX VOIES ABOUTISSENT AU MÊME TABLEAU, et l'ordre est celui-ci : les ARMES d'abord, les
// POWER-UPS ensuite. Il est arbitraire mais il doit être STABLE, parce que `padPickups[].pad`
// est un index dans ce tableau — et c'est pourquoi les occupations de la seconde voie sont
// décalées du nombre de socles de la première.
//
// `positions` doit être TRIÉ par instant (c'est le cas de `sorted` dans BuildFromPositions) : la
// datation d'une disparition est une recherche dichotomique sur cette suite.
// LE QUATRIÈME RETOUR est la liste des OBJETS INDIVIDUELS de la voie des armes, telle que
// `padObjects` l'a bornée et datée. Les socles n'en publient que les grappes récurrentes ; le
// calque des armes au sol (`document_ground_weapon_items.go`, schéma 27) publie les vies
// individuelles — les deux consommateurs partagent LA MÊME chaîne au lieu d'en dérouler deux.
func buildWeaponPads(
	scans PadScans, positions []grammar.BipedPosition, clock replayClock, cat padCatalogs,
) ([]WeaponPad, []PadPickup, *GroundWeaponCoverage, []gwPickupObject) {
	// `resetsUS=nil`: every existing caller of this single-round-shaped wrapper is a test on
	// a mono-round film; `buildWeaponPadsAndCandidates` carries the real instants for production.
	pads, picks, cov, objs, _, _ := buildWeaponPadsAndCandidates(scans, positions, clock, cat, nil)
	return pads, picks, cov, objs
}

// buildWeaponPadsAndCandidates (LOCAL-CHANGE (infinite-theater-3d)) is buildWeaponPads that also
// returns the two voies' pad candidates (`gwPadCandidates`) and their completed occupations,
// weapons first. `resetsUS` (LOCAL-CHANGE (infinite-theater-3d)) are the match's round-reset
// instants on the creations' TUS axis (padChainInputs.resetsUS); nil runs the placeholder rule
// exactly as on a mono-round film.
func buildWeaponPadsAndCandidates(
	scans PadScans, positions []grammar.BipedPosition, clock replayClock, cat padCatalogs,
	resetsUS []uint64,
) ([]WeaponPad, []PadPickup, *GroundWeaponCoverage, []gwPickupObject, []WeaponPad, []PadPickup) {
	cov := &GroundWeaponCoverage{
		Scanned: scans.Weapons.Scanned, Slots: scans.Weapons.Stats.Slots,
		Anchors: scans.Weapons.Stats.Anchors, Accepted: scans.Weapons.Stats.Accepted,
		PowerupScanned: scans.Powerups.Scanned, PowerupAccepted: scans.Powerups.Stats.Accepted,
	}
	if clock.step == 0 {
		return nil, nil, cov, nil, nil, nil
	}
	in := padChainInputs{
		lives: equipmentLives(positions), positions: positions, clock: clock, resetsUS: resetsUS,
	}
	pads, picks, wc, wObjs := buildPadChain(scans.Weapons, weaponPadRule(cat.ObjectiveObjects), in, cov)
	cov.Kept, cov.Rejected, cov.Objectives = wc.kept, wc.rejected, wc.objectives
	cov.Dropped, cov.Spawned, cov.AtRest = wc.dropped, wc.spawned, wc.atRest
	cov.Clusters, cov.Pads = wc.clusters, wc.pads
	pu, puPicks, pc, _ := buildPadChain(
		scans.Powerups, powerupPadRule(cat.EquipmentFamilies, cat.DeployedEquipment), in, cov) // LOCAL-CHANGE (infinite-theater-3d)
	cov.PowerupKept, cov.PowerupPads = pc.kept, pc.pads
	// L ORIGINE `dropped` DES DEUX VOIES EST DECIDEE PAR LA FENETRE DE FIN DE VIE ([gwPadsClass]) :
	// un repli nomme, compte ici une fois par apparition ainsi classee (lot J8.3, constat RB2-8).
	clock.fb.DeclencheN(fallback.NomOrigineAuSolLacheeParFenetre, wc.dropped+pc.dropped)
	for i := range puPicks {
		puPicks[i].Pad += len(pads)
	}
	cands := append(wc.candidates, pc.candidates...) // LOCAL-CHANGE (infinite-theater-3d)
	// The candidates' occupations are offset the same way: power-ups come after weapons in both
	// lists, so their `Pad` moves by the number of weapon candidates.
	candPicks := append(wc.candidatePicks, pc.candidatePicks...) // LOCAL-CHANGE (infinite-theater-3d)
	for i := range pc.candidatePicks {
		candPicks[len(wc.candidatePicks)+i].Pad += len(wc.candidates)
	}
	out := append(pads, pu...)
	if len(out) == 0 {
		return nil, nil, cov, wObjs, cands, candPicks
	}
	return out, append(picks, puPicks...), cov, wObjs, cands, candPicks
}

// buildPadChain déroule UNE voie : identité, classement, grappes, socles, occupations.
//
// `cov` ne reçoit ici QUE les compteurs d'occupation, qui sont communs aux deux voies ; tout le
// reste sort par `padChainCounts`, que l'appelant ventile.
func buildPadChain(
	scan WorldObjectScan, rule padRule, in padChainInputs, cov *GroundWeaponCoverage,
) ([]WeaponPad, []PadPickup, padChainCounts, []gwPickupObject) {
	var n padChainCounts
	if !scan.Scanned {
		return nil, nil, n, nil
	}
	n.accepted = scan.Stats.Accepted
	// `rejected` est COMPTÉ sur le chemin de rejet, jamais déduit d'`Accepted` : c'est ce qui
	// fait de l'invariant `Kept + Rejected == Accepted` un contrôle et non une tautologie.
	objs, rejected := padObjects(scan, rule, in.lives, in.positions)
	n.kept, n.rejected, n.objectives = len(objs), rejected.total, rejected.objectives
	atRest, src := gwAtRestOf(objs, &n)
	pads, assign := gwPadsClusterAssign(atRest)
	n.clusters = len(pads)
	members := map[int][]int{}
	for j := range atRest {
		members[assign[j]] = append(members[assign[j]], src[j])
	}
	// LE FILTRE « UNE GRAPPE DE >= 2 APPARITIONS EST UN SOCLE » EST CELUI DE `gwPadsKeep`, jamais
	// une seconde écriture du seuil ici (correctif de revue du 2026-08-17). `padSrc` ramène chaque
	// socle retenu à son index d'avant filtre — celui sur lequel ses membres sont indexés.
	keep, padSrc := gwPadsKeep(pads)
	out := make([]WeaponPad, 0, len(keep))
	var picks []PadPickup
	for p := range keep {
		pad, padPicks := gwBuildPad(keep[p], objs, members[padSrc[p]], in.clock, cov, in.resetsUS)
		for i := range padPicks {
			padPicks[i].Pad = len(out)
		}
		out, picks = append(out, pad), append(picks, padPicks...)
	}
	n.pads = len(out)
	n.candidates, n.candidatePicks = gwPadCandidates(pads, objs, members, in.clock, in.resetsUS)
	return out, picks, n, objs
}

// gwPadCandidates (LOCAL-CHANGE (infinite-theater-3d)) rend les grappes a UNE seule apparition au
// repos, que `gwPadsKeep` ecarte : un socle dont l objet n a jamais ete pris (il ne reapparait donc
// jamais) n en a qu une. Elles ne sont PAS des socles : seul le croisement avec la carte (un socle
// ou un point d apparition de la variante a moins d un metre, cote serveur) les promeut. Leur
// couverture est jetee (les compteurs restent ceux des socles publies). Leurs occupations
// achevees sont portees cote a cote (`Pad`, index dans la liste des candidats), datees a la cuisson
// apres celles des socles (`daterLesCandidats`), et le serveur les rattache au candidat qu il
// promeut. Sans elles, un candidat
// promu perdait sa prise et son arme restait dessinee sur son socle (constat du 2026-12-01,
// socles 6 et 9 de deb8c6b1).
func gwPadCandidates(
	clusters []gwPadCluster, objs []gwPickupObject, members map[int][]int, clock replayClock,
	resetsUS []uint64,
) ([]WeaponPad, []PadPickup) {
	var out []WeaponPad
	var picks []PadPickup
	for i, c := range clusters {
		if len(c.TS) >= gwPadMinHits {
			continue
		}
		pad, padPicks := gwBuildPad(c, objs, members[i], clock, &GroundWeaponCoverage{}, resetsUS)
		for j := range padPicks {
			padPicks[j].Pad = len(out)
		}
		out, picks = append(out, pad), append(picks, padPicks...)
	}
	return out, picks
}

// gwAtRestOf sélectionne les apparitions « apparues au repos » — `spawned` SANS vie delta — et
// rend, pour chacune, l'index de l'objet dont elle vient.
//
// POURQUOI CE JEU ET PAS `spawned` TEL QUEL : le témoin du plan (« le nombre de grappes est
// petit et stable, 6 à 12 sur une arène ») tient sur `at_rest` — 6 à 10 socles sur quatre
// cartes — et PAS sur `spawned` littéral, qui va de 1 à 21. La différence est mesurée et
// nommée : 280 apparitions sur 1 790 sont `spawned` tout en ayant bougé, presque toutes des
// `MA40 AR` / `Mk51 Sidekick` — l'arme de départ qu'un joueur lâche en ramassant autre chose.
//
// C'EST AUSSI CE QUI ÉCARTE LE POWER-UP LÂCHÉ À UNE MORT (2026-08-19), et par les DEUX critères
// à la fois : il naît là où son porteur meurt (donc `dropped`) et il tombe (donc vie delta). Il
// reste publié par `equipmentPlacements` avec son origine ; il n'est pas un socle.
func gwAtRestOf(objs []gwPickupObject, n *padChainCounts) ([]gwPadApparition, []int) {
	app, src := make([]gwPadApparition, 0, len(objs)), make([]int, 0, len(objs))
	for i, o := range objs {
		if o.Appar.Class == gwClassDropped {
			n.dropped++
			continue
		}
		n.spawned++
		// LOCAL-CHANGE (infinite-theater-3d): an object that rested at its creation position
		// before it first moved (gwRestUntil) was on its pad for that time, so it is at rest here.
		if o.Appar.HasDelta && o.RestUntilUS == 0 {
			continue
		}
		n.atRest++
		app, src = append(app, o.Appar), append(src, i)
	}
	return app, src
}

// gwRoundResetMarginUS (LOCAL-CHANGE (infinite-theater-3d)) is the window around a round-reset
// instant within which a pad creation is read as that reset re-creating the item, not a true
// placeholder's follower. 1.0 s is a MARGIN over the Library's measured spread between a pad's
// re-creation and the statborg round change (0.17 s across 12 resets in 8 films, CONFIRMED) —
// not a value fitted to any one film.
const gwRoundResetMarginUS = 1_000_000

// gwNearRoundReset (LOCAL-CHANGE (infinite-theater-3d)) dit si `tUS` tombe a moins de
// [gwRoundResetMarginUS] d'un instant de `resetsUS`, et rend cet instant. `resetsUS` est trie,
// mais la liste est courte (un reset par manche) : un parcours simple suffit.
func gwNearRoundReset(tUS uint64, resetsUS []uint64) (uint64, bool) {
	for _, r := range resetsUS {
		d := tUS - r
		if tUS < r {
			d = r - tUS
		}
		if d <= gwRoundResetMarginUS {
			return r, true
		}
	}
	return 0, false
}

// gwHologramPreviewLeadUS (LOCAL-CHANGE (infinite-theater-3d)) is the script's own CONFIRMED
// lead for the item's hologram preview: `parcel_mp_item_placement` (hsc c2cf3cf4)'s
// `DelayedMessagingRoutine` sleeps `incomingDuration - 30`, then `StockContainerPreview` creates
// the hologram; at spawn, `StockContainer` deletes it and creates the REAL item. The 30 is the
// script CONST `defaultNavpointDisplayDuration` / `hologramDisplayDuration` (both 30.0), the same
// for every pad kind and variant — the Library's finding behind this whole rule (see
// [gwDropPlaceholderMembers]'s doc comment).
//
// gwHologramPreviewExtraMaxUS is the measured EXTRA delay past the 30.0 s script constant, over
// the Library's 84-film corpus: weapon pads run 30.06 to 30.16 s (222 of 227 pairs, 911 to 914
// document frames of 33 ms), power-up and equipment pads 30.29 to 30.39 s (209 of 213 pairs, 918
// to 921 frames). CONFIRMED why the two ranges differ (Library, same corpus): power-up and
// equipment dispensers play an opening animation before stocking the item
// (`PlayOpenAnimation`, `CONFIG.stockAnimDelay`), measured about 0.23 s in the films, and the
// preview is created before that animation while weapon pads have none of it — so the preview's
// OWN lead is still exactly 30.0 s on every pad kind, and the extra is this per-kind animation
// delay on the real item's side, not on the preview's. 0.45 s is a margin over the measured
// 0.39 s ceiling, kept well under the grenade dispenser's own 30.5 s respawn (0.05 s of
// clearance) so the window never reads a real item's quick respawn as a hologram.
const (
	gwHologramPreviewLeadUS     = 30_000_000 // 30.0 s, the script's own CONST
	gwHologramPreviewExtraMaxUS = 450_000    // 0.45 s, margin over the measured 0.06-0.39 s extra
)

// gwIsPlaceholderGap (LOCAL-CHANGE (infinite-theater-3d)) reports whether a follower arriving
// `gapUS` after a creation matches the hologram preview's own CONFIRMED window
// ([gwHologramPreviewLeadUS], [gwHologramPreviewExtraMaxUS]) rather than a real item's respawn
// cycle.
//
// WHY THIS MUST OUTRANK THE DATED/UNKNOWN COMPARISON BELOW: a hologram preview is never a
// pickable item (`StockContainerPreview` puts it in hologram state, "cannot be interacted with"
// — the game fact this whole rule stands on), so a biped passing within [originDropMaxDist] of
// it proves nothing about its removal — it is a player standing at the pad waiting for the real
// item, which is exactly where and when a preview sits. That false "proof" previously let a
// preview's `dated` status beat the comparison below and survive (19628ee2-51b3, Live Fire Ranked
// Strongholds, pad 4: the previews at frame 675 and 4315 each had a nearby pass before their
// followers at 1594 and 5234, 919 frames later — the preview's own signature — while the
// 8865→9784 and 13415→14334 pairs of the SAME pad, with no such nearby pass, dropped correctly).
// The gap check runs first and settles the follower-at-reset case first, so it only applies to a
// true pair of the preview's own tag.
func gwIsPlaceholderGap(gapUS uint64) bool {
	if gapUS < gwHologramPreviewLeadUS {
		return false
	}
	return gapUS-gwHologramPreviewLeadUS <= gwHologramPreviewExtraMaxUS
}

// gwIsCensusProvenBeforeFollower (LOCAL-CHANGE (infinite-theater-3d)) reports whether the
// KEYFRAME CENSUS ITSELF — not a proximity pass — already shows `o` gone before `followerUS`.
//
// THE PROOF IS THE CENSUS BOUND ALONE, FOR `unknown` AND `dated` ALIKE: `o.Bounds.HighUS` is the
// first keyframe that no longer lists the object ([gwPickupBoundsFrom]), whatever the status. A
// `dated` object carries that same bound plus a nearby biped pass ([gwPickupNearestPass]); the
// pass (`o.Picker.TUS`) is the false proof [gwIsPlaceholderGap] exists to override (a player
// standing at the pad waiting for the real item), so it is NOT read here, but the bound under it
// is as good as an `unknown` object's. Reading it for `dated` too is what keeps a real weapon
// taken the moment it spawns on a 30 s rack: it is `dated` by its real picker, its follower lands
// 30.0 to 30.45 s after its own creation, and a keyframe (they come about every 20 s) shows it
// gone long before that follower. `never` has no census proof of removal at all. CONFIRMED by the
// Library (84-film check): 431 of 440 hologram previews fall inside the window and a preview stays
// listed until its item is created, so none has this proof; 9 real pairs fall inside the window,
// 8 with an engine pickup record and one (a BR75 on a 30 s rack, gap 30.43 s) without, and a
// keyframe shows that one gone before its follower.
func gwIsCensusProvenBeforeFollower(o gwPickupObject, followerUS uint64) bool {
	return o.Status != gwPickupStatusNever && o.Bounds.HighUS < followerUS
}

// gwDropPlaceholderMembers (LOCAL-CHANGE (infinite-theater-3d)) drops a pad's HOLOGRAM PREVIEW
// creations before anything builds occupancies from `members`, and rends, for the creations it
// keeps ONLY because a round reset explains their follower, the reset instant their occupancy
// must not outlive (`capAtUS`; see [gwBuildPad]).
//
// THE FILM PLACES THE ITEM'S HOLOGRAM PREVIEW ABOUT 30 S BEFORE IT REALLY APPEARS: an at-rest
// creation identical to the real item (same tag id — already guaranteed here, since
// `gwPadsClusterAssign` only clusters apparitions of the same kind and family — same position to
// the millimeter, both created spawned and at rest), that stays listed in the keyframe census
// until the real item is created and is gone by the keyframe after, and is never picked up. The
// placement script, `parcel_mp_item_placement` (hsc c2cf3cf4), names this object itself:
// `StockContainerPreview` creates it in hologram state (cannot be interacted with, opacity fades
// 0 to 0.9 over 30 s, looping sound) `hologramDisplayDuration` (30.0, a script CONST) before
// `StockContainer` deletes it and creates the real item — CONFIRMED by the Library from the
// script and 84 stored films (see [gwHologramPreviewLeadUS]'s doc comment for the measured
// window).
//
// THE RULE IS STRUCTURAL, NOT A TIME WINDOW ALONE: within this pad, a creation A immediately
// followed (by time) by another creation B of the same tag id is a hologram preview UNLESS A's
// removal is PROVEN before B was created, OR B's creation is itself a ROUND RESET (LOCAL-CHANGE
// (infinite-theater-3d), `resetsUS`, gated per creation rather than off for the whole match: a
// round reset re-creates an item on a pad while the previous round's real, untaken item still
// sits there, which B being A's reset — not A's preview — settles without reading A as a
// preview at all). Otherwise: never (status `never`: still listed, or no later keyframe to
// disprove it) is always a hologram preview when a follower exists; dated or bounded (`dated` /
// `unknown`) is compared to B's creation at the best instant the census or a passerby proves,
// including the RestUntilUS override for an object an explosion knocks off its pad before any
// player reaches it. A creation PROVEN removed before its follower (a rack that respawns after a
// real pickup) keeps its occupancy. A creation with no follower is never dropped.
//
// THE WINDOW OVERRIDES A PROXIMITY PROOF, NEVER A CENSUS PROOF (Library, 84-film check): `dated`
// is a PROXIMITY reading only — a creation's `Status`/`Picker` comes from `gwPickupNearestPass`
// (ground_weapon_bounds.go), the first biped to pass within [originDropMaxDist] of it, never a
// native pickup event (the native `Pickup` channel is joined only downstream of this whole chain,
// against the already-built `PadPickup` windows, pad_pickup_dating.go). A preview triggers that
// proximity pass just as readily as a real pickup (a player standing at the pad waiting), so the
// window overrides it. But `unknown`'s `Bounds.HighUS` is the KEYFRAME CENSUS'S OWN bound: a true
// preview stays LISTED in the census until the real item is created, so the census can never show
// one gone before its follower — a creation the census already proves gone before B is a real
// item, in or out of the window. Checked over the Library's 84-film corpus: 431 of 440 previews
// fall in the window with no such census proof; the one exception (a real BR75 on a 30 s rack,
// gap 30.43 s, no proximity pass, census high bound before its follower) needs exactly this
// override to stay kept. See [gwIsCensusProvenBeforeFollower].
//
// KNOWN LIMIT (LOCAL-CHANGE (infinite-theater-3d)): a hologram preview that happens to be waiting
// when a round resets is read as a real item until the reset, not dropped — this rule has no way
// to tell "B is a reset" from "B is a reset AND A was already a preview" apart.
// gwPreviewDrop (LOCAL-CHANGE (infinite-theater-3d)) pairs ONE creation [gwDropPlaceholderMembers]
// drops as a hologram preview with the TUS of the follower creation that proves it — the real
// item replacing it. `idx` is the creation's own index in `objs`.
type gwPreviewDrop struct {
	idx        int
	followerUS uint64
}

func gwDropPlaceholderMembers(objs []gwPickupObject, members []int, resetsUS []uint64) ([]int, map[int]uint64, []gwPreviewDrop) {
	ms := gwMembersByTime(objs, members)
	keep := make(map[int]bool, len(ms))
	capAtUS := map[int]uint64{}
	// previews (LOCAL-CHANGE (infinite-theater-3d)) collects a span for EVERY creation this loop
	// drops: the three `keep[idx] = false` paths below are the function's only drop paths, and its
	// own doc comment names all three the same thing — a hologram preview a follower proves. `ms`
	// is walked in time order, so previews is already sorted by T0 and needs no further sort.
	var previews []gwPreviewDrop
	for i, idx := range ms {
		keep[idx] = true
		if i+1 >= len(ms) {
			continue
		}
		o := objs[idx]
		followerUS := objs[ms[i+1]].Appar.TUS
		if resetUS, ok := gwNearRoundReset(followerUS, resetsUS); ok {
			// B is the round's reset, not A's placeholder's follower: A is real, so no preview
			// publishes here. If nothing else bounds A's removal (status `never`), its occupancy
			// must still end no later than the reset ([gwBuildPad] reads `capAtUS`); a proven
			// removal (dated, bounded, or RestUntilUS) already ends on its own and needs no cap.
			if o.Status == gwPickupStatusNever {
				capAtUS[idx] = resetUS
			}
			continue
		}
		// LOCAL-CHANGE (infinite-theater-3d): the follower arrives at the placeholder's own
		// measured lifetime — its signature, not a removal proof the census or a passerby could
		// contest. This check runs before the Dated/Unknown comparison below for exactly that
		// reason: see [gwIsPlaceholderGap].
		if gwIsPlaceholderGap(followerUS-o.Appar.TUS) && !gwIsCensusProvenBeforeFollower(o, followerUS) {
			keep[idx] = false
			previews = append(previews, gwPreviewDrop{idx: idx, followerUS: followerUS})
			continue
		}
		// `removedUS` is the best-known instant A's occupancy proves ended: the PRECISE dated
		// pickup when one is proven (`Dated`); otherwise the outer census bound (`Unknown`'s
		// `Bounds.HighUS`) — the loosest proof available, used so a removal the census can only
		// bound coarsely (TestBuildWeaponPadsPublieLesEcartsQuIlNAPasPuPrendre's second
		// occupancy) is not mistaken for a placeholder just because nobody was tracked nearby.
		// `Never` has NO such proof at all (still listed, or no later keyframe to disprove it) —
		// it is always a placeholder when a follower exists, independent of this comparison.
		if o.Status == gwPickupStatusNever {
			keep[idx] = false
			previews = append(previews, gwPreviewDrop{idx: idx, followerUS: followerUS})
			continue
		}
		removedUS := o.Bounds.HighUS
		if o.Status == gwPickupStatusDated {
			removedUS = o.Picker.TUS
		}
		if o.RestUntilUS > 0 { // left the pad when it first moved: a real, dated removal
			removedUS = o.RestUntilUS
		}
		if removedUS >= followerUS {
			keep[idx] = false // no removal proven before its follower was created: a placeholder
			previews = append(previews, gwPreviewDrop{idx: idx, followerUS: followerUS})
		}
	}
	out := make([]int, 0, len(members))
	for _, idx := range members {
		if keep[idx] {
			out = append(out, idx)
		}
	}
	return out, capAtUS, previews
}

// gwBuildPad rend UN socle publié et les occupations achevées qui lui appartiennent.
//
// `resetsUS` (LOCAL-CHANGE (infinite-theater-3d)) are the match's round-reset instants, read by
// [gwDropPlaceholderMembers] per creation instead of gating the whole rule off for round-mode
// matches: a round reset re-creates an item on a pad while the previous round's real, untaken
// item still sits there, and a creation within [gwRoundResetMarginUS] of a reset is read as that
// re-creation (CONFIRMED by the Library over 12 resets in 8 films). See docs/TODO.md for the
// known limit this still leaves.
func gwBuildPad(
	pad gwPadCluster, objs []gwPickupObject, members []int, clock replayClock,
	cov *GroundWeaponCoverage, resetsUS []uint64,
) (WeaponPad, []PadPickup) {
	// LOCAL-CHANGE (infinite-theater-3d): drop this pad's placeholder creations before the
	// published weapon id, spawns, presences and cycle are built from `members`. `capAtUS` caps
	// the occupancy of a creation kept only because its follower is a round reset, read below.
	members, capAtUS, previewDrops := gwDropPlaceholderMembers(objs, members, resetsUS)
	out := WeaponPad{X: pad.X, Y: pad.Y, Z: pad.Z, Weapon: gwPadWeaponID(objs, members)}
	// LOCAL-CHANGE (infinite-theater-3d): publish the dropped creations as the pad's hologram
	// preview spans instead of letting them vanish — `previewDrops` is already in T0 order
	// ([gwDropPlaceholderMembers]'s own comment).
	for _, pd := range previewDrops {
		out.Previews = append(out.Previews, PadPreview{
			T0: gwFrameOf(objs[pd.idx].Appar.TUS, clock), T1: gwFrameOf(pd.followerUS, clock),
		})
	}
	picks := make([]PadPickup, 0, len(members))
	ms := gwMembersByTime(objs, members)
	// LE DÉNOMINATEUR SE COMPTE À PART DES TERMES, et le `switch` qui suit n'a PAS de branche
	// attrape-tout : sans ces deux précautions, `Dated + Unknown + Never == Occupancies` était
	// vrai par construction et ne contrôlait rien. Un statut inattendu déséquilibre désormais la
	// couverture au lieu d'être silencieusement compté comme « sans passage ».
	cov.Occupancies += len(ms)
	for _, i := range ms {
		o := objs[i]
		lowUS, highUS, status := o.Bounds.LowUS, o.Bounds.HighUS, o.Status
		resetCapped := false
		if o.RestUntilUS > 0 {
			// LOCAL-CHANGE (infinite-theater-3d): the object left the pad when it first moved
			// (gwRestUntil); the rest of its life is the ground weapon layer's. The window is the
			// frame before that first sample (last proven on the pad) to the sample itself (first
			// proven off it). It must stay open: `tHigh <= tLow` is the readers' "never emptied"
			// sentinel (weaponPadTime.ts padStateAt), and a collapsed window drew the pad stocked
			// for the rest of the film (eb7f2f94, the Shock Rifle pad after the 75.3 s blast).
			lowUS, highUS, status = gwRestLastOnPad(o.Appar.TUS, o.RestUntilUS, clock.step), o.RestUntilUS, gwPickupStatusDated
		} else if capUS, capped := capAtUS[i]; capped {
			// LOCAL-CHANGE (infinite-theater-3d): this creation's follower is a round reset
			// ([gwDropPlaceholderMembers]), so the reset proves it is gone by then even though
			// the keyframe census never caught the removal (`never`): end its occupancy there
			// instead of letting it run past a round boundary it did not survive.
			highUS, status = capUS, gwPickupStatusUnknown
			// `resetCapped` (LOCAL-CHANGE (infinite-theater-3d)): this bound is the reset, not a
			// proven pickup window, so pad_pickup_dating.go must not search it for a native
			// pickup to attribute (fix, see PadPickup.resetCapped).
			resetCapped = true
		}
		low, high := gwFrameOf(lowUS, clock), gwFrameOf(highUS, clock)
		out.Spawns = append(out.Spawns, gwFrameOf(o.Appar.TUS, clock))
		out.Presence = append(out.Presence, PadPresence{
			T0: gwFrameOf(o.Appar.TUS, clock), TLow: low, THigh: high,
			tUS: o.Appar.TUS, tLowUS: lowUS, tHighUS: highUS,
		})
		switch status {
		case gwPickupStatusNever:
			cov.Never++
			continue // le socle ne s'est jamais vidé : aucune occupation achevée
		case gwPickupStatusDated:
			cov.Dated++
		case gwPickupStatusUnknown:
			cov.Unknown++
		}
		picks = append(picks, PadPickup{
			TLow: low, THigh: high, tLowUS: lowUS, tHighUS: highUS, resetCapped: resetCapped,
		})
	}
	// `manques` VOYAGE AVEC LES ÉCARTS : ce sont les réapparitions dont la disparition
	// précédente n'est pas datée, c'est-à-dire les écarts que ce socle offrait et que la mesure
	// n'a pas pu prendre. Les jeter faisait lire « 2 écarts » comme « 2 sur 2 ».
	gaps, manques := gwPickupPadGaps(objs, members)
	if c := gwPadsCycleFromGaps(gaps); c.Established {
		out.Cycle = &PadCycle{
			MedianS: round2(float32(c.MedianS)), P10S: round2(float32(c.P10S)),
			P90S: round2(float32(c.P90S)), Gaps: c.Gaps, Missing: manques,
		}
		cov.Cycles++
	}
	return out, picks
}

// gwMembersByTime rend les membres d un socle dans l ordre de leur apparition, les ex aequo par leur
// INDICE dans `objs` (lot J10.1, 2026-09-27, DT-9) — unique, et lui-meme rang d un ordre total
// ([gwPickupLess]). Le PREMIER membre donne l identifiant publie du socle ([gwPadWeaponID]) : deux
// apparitions au meme instant le laissaient au tri. Seul ordre des membres : les ecarts
// ([gwPickupPadGaps]) le reprennent.
func gwMembersByTime(objs []gwPickupObject, members []int) []int {
	ms := append([]int(nil), members...)
	slices.SortFunc(ms, func(a, b int) int {
		return cmp.Or(cmp.Compare(objs[a].Appar.TUS, objs[b].Appar.TUS), cmp.Compare(a, b))
	})
	return ms
}

// gwPadWeaponID rend l'identifiant de famille publié pour le socle : celui de sa PREMIÈRE
// apparition.
//
// UN SEUL IDENTIFIANT POUR UNE GRAPPE QUI EN PORTE PEUT-ÊTRE DEUX : la grappe est keyée sur le
// NOM CANONIQUE de l'arme (alias repliés), et un même canon apparaît sous deux identifiants
// distincts. Prendre celui de la première apparition rend le choix déterministe — l'ordre des
// membres est total — et les deux identifiants nomment la même arme dans `weaponLabels`.
// UN POWER-UP PUBLIE SA FAMILLE, PAS SON IDENTIFIANT `eqip` (2026-08-19), et ce n'est pas une
// commodité : `weaponPads[].weapon` est la clé que le client joint à `weaponLabels`, une table
// d'ARMES où aucun identifiant d'équipement n'entre. La famille du manifeste
// (`powerup_overshield`) est en revanche le vocabulaire que la règle de taille du calque
// connaît déjà (`POWER_PAD_KEYS`). Publier l'hexadécimal aurait rendu un socle que rien ne
// nomme et que rien n'agrandit.
func gwPadWeaponID(objs []gwPickupObject, members []int) string {
	ms := gwMembersByTime(objs, members)
	if len(ms) == 0 {
		return ""
	}
	if o := objs[ms[0]]; o.Appar.Kind == gwPadKindPowerup {
		return o.Appar.Family
	}
	return formatWeaponFamily(objs[ms[0]].FamilyID)
}

// gwRoundResetInstantsUS (LOCAL-CHANGE (infinite-theater-3d)) converts the round identity's
// reset instants ([objectives.RoundIdentity.ResetStartsMS], milliseconds on the records'/match
// clock) to the replay's TUS axis — the same clock as a pad creation's `Appar.TUS` — so
// [gwDropPlaceholderMembers] can compare them directly.
//
// `originMs` is the frame-0 instant on the records clock (`ReplayDocument.OriginMs`); `originUS`
// is frame 0's own TUS (`replayClock.origin`, `a.origin` in build.go). The two axes agree by
// construction (`frameOfFilmMS`'s `(timeMS - originMs) / frameIntervalMS` and `frameOf`'s
// `(ts - origin) / step` name the SAME frame, and `step == frameIntervalMS * 1000`), so
// `TUS = originUS + (timeMS - originMs) * 1000`.
//
// `originMs` NIL (the origin could not be resolved on this film) rends no reset at all: the
// placeholder rule then runs exactly as it did before this change (CONFIRMED gate, docs/TODO.md)
// rather than guess an offset with nothing to anchor it.
func gwRoundResetInstantsUS(identity objectives.RoundIdentity, originMs *int64, originUS uint64) []uint64 {
	if originMs == nil {
		return nil
	}
	starts := identity.ResetStartsMS()
	if len(starts) == 0 {
		return nil
	}
	out := make([]uint64, 0, len(starts))
	for _, ms := range starts {
		deltaUS := (int64(ms) - *originMs) * 1000
		if deltaUS >= 0 {
			out = append(out, originUS+uint64(deltaUS))
			continue
		}
		back := uint64(-deltaUS)
		if back > originUS {
			continue // before frame 0 on this axis: cannot be expressed as a TUS, drop it
		}
		out = append(out, originUS-back)
	}
	return out
}

// gwFrameOf projette un instant sur l'axe de frames du document, en le RAMENANT dans l'axe.
//
// LE CLAMP EST VOULU, ET IL DIFFÈRE DES POSES : une pose hors de l'axe est un événement qu'on
// n'a rien à dessiner, donc on l'écarte. Un socle est un LIEU : l'écarter parce que sa dernière
// apparition tombe après le dernier paquet de position effacerait un socle que la mesure a bel
// et bien vu. On garde le socle et on ramène l'instant à la borne de l'axe.
func gwFrameOf(atUS uint64, clock replayClock) int {
	return clampFrame(frameOf(atUS, clock.origin, clock.step), clock.frames)
}

// logGroundWeaponCoverage publie au journal ce que le calque a rendu — les mêmes dénominateurs
// que l'artefact, pour qu'un build se juge sans ouvrir le JSON.
func logGroundWeaponCoverage(ctx context.Context, c *GroundWeaponCoverage) {
	if c == nil {
		return
	}
	slog.InfoContext(ctx, "replay: ground weapon pads",
		"swept", c.Scanned, "anchors", c.Anchors, "accepted", c.Accepted,
		"kept", c.Kept, "rejected", c.Rejected, "objetsDObjectif", c.Objectives,
		"dropped", c.Dropped, "spawned", c.Spawned, "auRepos", c.AtRest,
		"clusters", c.Clusters, "bases", c.Pads, "occupations", c.Occupancies,
		"dated", c.Dated, "sansPassage", c.Unknown, "jamaisVidees", c.Never,
		"cyclesEtablis", c.Cycles)
	// LA VOIE `ti=37` A SA PROPRE LIGNE, et il le faut : ses dénominateurs sont ceux d'un AUTRE
	// balayage. Les fondre dans la ligne ci-dessus aurait rendu illisible le seul rapport qui
	// dit si la lecture a réussi — acceptées contre retenues par l'identité.
	slog.InfoContext(ctx, "replay: power-up pads",
		"swept", c.PowerupScanned, "accepted", c.PowerupAccepted,
		"kept", c.PowerupKept, "bases", c.PowerupPads)
	// LE SILENCE QU'IL FAUT ROMPRE : des créations acceptées dont AUCUNE ne résout d'arme n'est
	// pas « un film sans socle », c'est une lecture qui a échoué en bloc — largeurs du bloc MPP
	// non réinstallées, ou grammaire de l'état par défaut qui a bougé. Sans ce warn, un film BTB
	// entier sortait avec zéro socle sans que rien ne le signale.
	if c.Kept == 0 && c.Accepted > 0 {
		slog.WarnContext(ctx, "replay: ti=42 identity unresolved on NO creation — MPP widths?",
			"accepted", c.Accepted, "kept", c.Kept, "anchors", c.Anchors)
	}
}
