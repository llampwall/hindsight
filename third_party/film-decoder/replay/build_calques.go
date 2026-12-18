// LOCAL-CHANGE (infinite-theater-3d): log and error strings translated to English.
package replay

// build_calques.go — LES QUATRE PASSES DE CALQUES DE L ASSEMBLAGE : le grappin et les poses
// d equipement, les prises et les socles, les armes au sol et les vehicules, puis les objectifs
// vivants (drapeau, couronne, crane, bombe, zones).
//
// DEPLACEMENT PUR depuis le corps de `BuildFromPositions` (lot 2.7 volet publication,
// 2026-09-16) : chaque passe est le bloc d instructions qu elle etait, dans le meme ordre, avec
// ses commentaires de mesure ; seule la designation des variables a change (`doc` -> `a.doc`).
// Voir `build.go` pour l ordre des passes et ce qu il protege.

import (
	"cmp"
	"log/slog"
	"slices"

	"github.com/JGtm/halo-infinite-film-decoder/internal/facts/fallback"
)

// poserGrappinEtPoses publie les tractions de grappin (qui exigent les bornes de la carte) et
// les poses d equipement.
func (a *assemblage) poserGrappinEtPoses() {
	// Les TRACTIONS de grappin : fenetre mesuree par vie + ancre en coordonnees monde
	// (cf. grapple_lines.go). L'ancre exige les bornes de la carte : sans MapQuant,
	// aucune traction (regle map_bounds.go — pas de bornes, pas de coordonnee monde).
	switch {
	case a.opt.MapQuant != nil:
		var grapCov *GrappleCoverage
		a.doc.GrappleLines, grapCov = buildGrappleLines(a.opt.GrappleReads, *a.opt.MapQuant, a.origin, a.step, a.doc.Tracks)
		a.doc.Coverage.Grapple = grapCov
		slog.InfoContext(a.ctx, "replay: grapple tugs",
			"shots", grapCov.LightReads, "heavies", grapCov.HeavyReads,
			"pulls", grapCov.Pulls, "lives", grapCov.PullLives,
			"missed", grapCov.UnpairedFires, "brokenBodies", grapCov.BrokenBodies)
	case len(a.opt.GrappleReads) > 0:
		slog.WarnContext(a.ctx, "replay: grapple readings without map bounds — no tug published",
			"reads", len(a.opt.GrappleReads))
	}
	// Les POSES d'equipement : famille par le manifeste du titre, poseur et cap MESURES sur le
	// nuage NON decime (une pose dure quelques dizaines de millisecondes ; la decimation
	// perdrait le record contemporain qui designe le poseur). La FIN OBSERVEE (schema 28)
	// vient du recensement ti=37 deja lu par la chaine des socles (opt.Pads.Powerups).
	a.doc.EquipmentPlacements, a.doc.Coverage.Placements = buildEquipmentPlacements(
		equipmentInputs{
			Raw: a.opt.Placements, Stats: a.opt.PlacementStats, Positions: a.sorted, LastUS: a.lastUS,
			Census: a.opt.Pads.Powerups.Keyframes,
			Spawns: a.opt.SpawnEvents, SpawnStats: a.opt.SpawnStats,
			// LES DEUX SIGNAUX ECRITS DE L'ORIGINE (lot 1.9.1, D13) : la MORT du poseur, que le
			// registre d'identite apparie aux vies (lots 1.6 / 1.8, seul producteur de liens),
			// et sa PRISE d'equipement (`equipmentChanges.taken`). Ni l'une ni l'autre ne se
			// reconstruit ici : on passe la lecture deja faite.
			Lives: a.reg.Vies(), Changes: a.opt.EquipmentChanges, Carried: a.opt.CarriedEquipment,
		},
		replayClock{origin: a.origin, step: a.step, frames: a.doc.FrameCount, fb: a.opt.Fallbacks,
			families: a.opt.Labels.EquipmentFamilies})
	logPlacementCoverage(a.ctx, a.doc.Coverage.Placements)
}

// poserGrappinsSurObjet (LOCAL-CHANGE, infinite-theater-3d, nit-grapple) adds the grapple pulls of
// an OBJECT to `grappleLines` (grapple_items.go). After the pickups and the pads: a pull ends at
// the carrier's pickup, and its object is one of the film's weapon objects.
func (a *assemblage) poserGrappinsSurObjet() {
	cov := a.doc.Coverage.Grapple
	if a.opt.MapQuant == nil || cov == nil {
		return // same gate as the pulls toward a point (poserGrappinEtPoses)
	}
	items := buildItemGrappleLines(a.opt.GrappleReads, a.gwObjs, a.doc.Pickups, a.origin, a.step, a.doc.Tracks, cov)
	if len(items) == 0 {
		return
	}
	a.doc.GrappleLines = append(a.doc.GrappleLines, items...)
	slices.SortStableFunc(a.doc.GrappleLines, func(x, y GrappleLine) int {
		return cmp.Or(cmp.Compare(x.T0, y.T0), cmp.Compare(x.Slot, y.Slot))
	})
	slog.InfoContext(a.ctx, "replay: grapple item pulls",
		"fires", cov.ItemFires, "attaches", cov.ItemAttaches, "pulls", cov.ItemPulls,
		"unresolved", cov.ItemUnresolved, "noPickup", cov.ItemNoPickup)
}

// poserPrisesEtSocles publie les prises et lachers d arme, les ramassages natifs, les socles,
// puis la datation des occupations de socle par l evenement natif.
func (a *assemblage) poserPrisesEtSocles() {
	// LES PRISES ET LES LACHERS d'arme, sur l'axe de frames du document. Les re-annonces d'une
	// arme deja portee au spawn sont ECARTEES ici : ce ne sont pas des ramassages.
	var wcCov WeaponChangeCoverage
	a.doc.WeaponChanges, wcCov = buildWeaponChanges(a.opt.WeaponChanges, a.origin, a.step)
	a.doc.Coverage.WeaponChanges = &wcCov
	slog.InfoContext(a.ctx, "replay: weapon pickups and drops",
		"decoded", wcCov.Decoded, "published", wcCov.Published,
		"pickups", wcCov.Taken, "drops", wcCov.Dropped, "swapped", wcCov.Swapped,
		"reannounced", wcCov.Restated, "beforeOrigin", wcCov.BeforeOrigin)
	// LES RAMASSAGES NATIFS, dates a la milliseconde et ATTRIBUES par le pont slot -> joueur
	// deja construit ci-dessus. Publies AVANT les socles : `attachWeaponPads` s'en sert pour
	// dater les occupations de socle qui restaient en intervalle de vingt secondes.
	var pkCov PickupCoverage
	judge := newPickupOriginJudge(a.opt, a.pos, a.doc.EquipmentPlacements)
	a.doc.Pickups, pkCov = buildPickups(a.opt.Pickups,
		replayClock{origin: a.origin, step: a.step, frames: a.doc.FrameCount, fb: a.opt.Fallbacks,
			families: a.opt.Labels.EquipmentFamilies},
		pickupInputs{occupant: a.reg.XUIDNumAt, st: a.opt.PickupStats,
			weaponKeys: a.opt.Labels.Keys, judge: judge})
	a.doc.Coverage.Pickups = &pkCov
	slog.InfoContext(a.ctx, "replay: native pickups",
		"decoded", pkCov.Decoded, "published", pkCov.Published, "named", pkCov.Named,
		"weapons", pkCov.Weapons, "objects", pkCov.Items,
		"originSpawner", pkCov.OriginSpawner, "originGround", pkCov.OriginGround,
		"originUnknown", pkCov.OriginUnknown, "spawnPointsState", pkCov.SpawnPointsState,
		"mapCatalogPoints", pkCov.MapCatalogPoints,
		"spawnerByPointKind", pkCov.SpawnerByPointKind,
		"unknownFamilies", pkCov.UnknownFamilies,
		"beforeOrigin", pkCov.BeforeOrigin, "multiEvent", pkCov.MultiEvent,
		"refused", pkCov.Refused)
	// Les SOCLES — armes au sol ET power-ups —, sur le meme nuage NON decime (build_ground_weapons.go).
	// LOCAL-CHANGE (infinite-theater-3d): the pad placeholder rule reads each creation against
	// the match's round-reset instants (gwRoundResetInstantsUS) instead of gating off the whole
	// rule for round-mode matches (gwDropPlaceholderMembers, docs/TODO.md).
	a.gwObjs = attachWeaponPads(a.ctx, &a.doc, a.opt.Pads, a.sorted,
		replayClock{origin: a.origin, step: a.step, frames: a.doc.FrameCount, fb: a.opt.Fallbacks}, a.opt.Labels,
		gwRoundResetInstantsUS(a.opt.StatborgIdentity, a.doc.OriginMs, a.origin))
	// DATATION DES OCCUPATIONS DE SOCLE par l'evenement natif : l'intervalle de vingt secondes
	// devient un instant, et `xuid` cesse d'etre `null`, QUAND un ramassage natif de la meme
	// famille tombe seul dans la fenetre (la lecture) — ou, quand plusieurs y tombent, quand la
	// regle de la premiere prise du cycle designe le sien (repli compte). Le releve des socles hors
	// de l emprise s intercale : il ne lit que la lecture, et le repli juge la presence AU SOCLE sur
	// la position relevee. Rien n'est efface : une occupation non couverte garde son intervalle
	// intact (pad_pickup_dating.go).
	datation := lireLesOccupations(a.doc.WeaponPads, a.doc.PadPickups, a.doc.Pickups)
	a.releverLesSocles(judge)
	localiser := localiserParLeCanalNatif(judge.positionDe)
	padDating := datation.trancherParLeCycle(localiser)
	a.opt.Fallbacks.DeclencheN(fallback.NomPriseDeSoclePremiereDuCycle, padDating.FirstOfCycle)
	a.doc.Coverage.PadDating = &padDating
	slog.InfoContext(a.ctx, "replay: dating of pad occupations",
		"occupations", padDating.Occupations, "dated", padDating.Dated, "named", padDating.Named,
		"firstOfCycle", padDating.FirstOfCycle,
		"ambiguous", padDating.Ambiguous, "uncovered", padDating.Uncovered)
	// LOCAL-CHANGE (infinite-theater-3d): the pad candidates' occupations, dated after the pads on
	// the pickups the pads left free (pad_pickup_dating.go, daterLesCandidats).
	candDating := datation.daterLesCandidats(a.doc.PadCandidates, a.doc.PadCandidatePicks, localiser)
	a.opt.Fallbacks.DeclencheN(fallback.NomPriseDeSoclePremiereDuCycle, candDating.FirstOfCycle)
	slog.InfoContext(a.ctx, "replay: dating of pad candidate occupations",
		"occupations", candDating.Occupations, "dated", candDating.Dated, "named", candDating.Named,
		"firstOfCycle", candDating.FirstOfCycle,
		"ambiguous", candDating.Ambiguous, "uncovered", candDating.Uncovered)
}

// releverLesSocles releve les socles d arme hors de l emprise jouee au lieu ou leurs armes sont prises
// (ground_weapon_pads_releve.go). APRES la LECTURE de la datation : ce sont les occupations qu elle
// date qui localisent ; le repli de la premiere prise du cycle vient apres, sur la position relevee.
func (a *assemblage) releverLesSocles(judge *pickupOriginJudge) {
	cov := a.doc.Coverage.GroundWeapons
	if cov == nil {
		return
	}
	n := releverLesSoclesHorsEmprise(a.doc.WeaponPads, a.doc.PadPickups, entreesDuReleve{
		natifs: a.opt.Pickups, position: judge.positionDe, emprise: a.emprise,
		clock: replayClock{origin: a.origin, step: a.step, frames: a.doc.FrameCount},
	}, cov)
	a.opt.Fallbacks.DeclencheN(fallback.NomSocleHorsEmpriseAuLieuDesPrises, n)
	slog.InfoContext(a.ctx, "replay: weapon pads outside the played footprint",
		"outOfBounds", cov.HorsEmprise, "readings", cov.Releves, "multipleLocations", cov.PlusieursLieux)
}

// poserArmesAuSolEtVehicules publie les armes au sol objet par objet, les vehicules, et la
// SECONDE porte des tirs — celle des joueurs embarques, qui exige les deux precedents.
func (a *assemblage) poserArmesAuSolEtVehicules() {
	// LES ARMES AU SOL INDIVIDUELLES (schema 27) : la meme chaine que les socles, publiee objet
	// par objet, LIEE aux lachers et aux prises du flux delta, et bornee par l observation —
	// jamais par une table de durees (document_ground_weapon_items.go).
	var gwiCov GroundWeaponItemsCoverage
	a.doc.GroundWeapons, gwiCov = buildGroundWeaponItems(a.gwObjs, a.opt.WeaponChanges, a.sorted,
		replayClock{origin: a.origin, step: a.step, frames: a.doc.FrameCount, fb: a.opt.Fallbacks})
	a.doc.Coverage.GroundWeaponItems = &gwiCov
	logGroundWeaponItems(a.ctx, gwiCov)
	// LES VEHICULES, sur le MEME nuage NON decime de bipedes (ce sont ses TROUS qui portent les
	// episodes d'occupation) et le MEME pont slot -> xuid que les tirs — cf. build_vehicles.go.
	// Pose APRES la couverture : il publie la sienne.
	// LA PORTE DES POSITIONS S APPLIQUE AUSSI AUX VEHICULES (lot M1 des retours du rejeu) : la
	// MEME emprise que les joueurs, mesuree une fois par `passerLaPorte` (cf.
	// positions_porte_vehicules.go).
	vehicules, horsEmprise, naissancesHorsEmprise := ecarterVehiculesHorsEmprise(a.opt.Vehicles, a.emprise, a.opt.Fallbacks)
	attachVehicles(a.ctx, &a.doc, vehicules, a.sorted, a.reg,
		replayClock{origin: a.origin, step: a.step, frames: a.doc.FrameCount, fb: a.opt.Fallbacks})
	if c := a.doc.Coverage.Vehicles; c != nil {
		c.EchantillonsHorsEmprise, c.SpawnsHorsEmprise = horsEmprise, naissancesHorsEmprise
	}
	// LA DESTRUCTION de chaque vie `destroyed` : destructeur et cause lus, qui etait a bord deduit, qui en est mort lu (vehicle_destruction.go).
	attachVehicleDestructions(a.ctx, &a.doc, vehicleDestructionInputs{
		roster: a.doc.Roster, reads: newOccupantReads(vehicules.Occupancy, vehicules.BipedDeaths)})
	// LES TIRS DES JOUEURS EMBARQUES : la SECONDE porte des tirs, celle que la premiere ne
	// pouvait pas franchir (un occupant attache ne replique plus sa position de bipede, donc
	// `slotFor` n'a rien a poser sur la carte). Elle exige les episodes d'occupation ET les
	// trajectoires de vehicule : elle vient donc APRES `attachVehicles`, et elle met a jour la
	// couverture des tirs deja publiee — cf. vehicle_shots.go.
	restants := attachVehicleShots(a.ctx, &a.doc, a.shotOrphans, a.reg,
		replayClock{origin: a.origin, step: a.step, frames: a.doc.FrameCount, fb: a.opt.Fallbacks})
	// LOCAL-CHANGE (infinite-theater-3d, nit-shots): EVERY FIRE RECORD IS A SHOT. What neither gate
	// placed is placed here from the best source left (shots_remplissage.go), before the projectile
	// link reads the indexes of `doc.Shots`.
	remplirLesTirs(a.ctx, &a.doc, restants, remplissage{
		tracks: indexBySlot(a.sorted), occ: a.reg.Occupants(), vies: a.reg.Vies(),
		pose: poseurDeTirs{origin: a.origin, step: a.step, frames: a.doc.FrameCount, viseur: a.shotOrphans.viseur},
	})
	// LE LIEN TIR -> PROJECTILE : APRÈS la seconde porte, qui insère des tirs et retrie `doc.Shots`
	// (un index posé avant pointerait un autre tir) — cf. projectiles_tirs.go.
	a.lierLesProjectilesAuxTirs()
	// LE TIR CONTINU (schema 71, lot M4b) : les rafales lues dans la vue de controle, posees sur
	// l arme de leur monture ou sur l arme en main. APRES les vehicules (episodes et porteurs), les
	// dotations et les prises (arme en main) et la pose des places (le tireur est l occupant de sa
	// place) — cf. fire_bursts.go.
	a.doc.Bursts, a.doc.Coverage.ContinuousFire = buildFireBursts(a.ctx, &a.doc, entreesDesRafales{
		lues: a.opt.ContinuousFire, stats: a.opt.ContinuousFireStats, places: a.tireursDesPlaces()},
		a.reg.Occupants(),
		replayClock{origin: a.origin, step: a.step, frames: a.doc.FrameCount, fb: a.opt.Fallbacks})
	logFireBursts(a.ctx, a.doc.Coverage.ContinuousFire)
}

// poserObjectifsVivants publie les calques portes par les pistes (drapeau, couronne VIP, crane,
// bombe), les objets d objectif libres, l etat des zones, puis les faits de l Assaut.
func (a *assemblage) poserObjectifsVivants() {
	// La VIE DES DRAPEAUX, sur les pistes PUBLIEES (le drapeau porte est a la position de son
	// porteur, et c'est celle-la que le client dessine) — cf. build_objectives_live.go.
	attachFlagCarries(a.ctx, &a.doc, a.opt, a.reg, replayClock{origin: a.origin, step: a.step, frames: a.doc.FrameCount, fb: a.opt.Fallbacks},
		a.equipes)
	// LA COURONNE VIP, sur les pistes PUBLIEES (la couronne est a la position de son porteur) —
	// gardee de mode par l'appelant (opt.Vip.Scanned), cf. vip_crown.go.
	attachVipCrown(&a.doc, a.opt, a.reg, replayClock{origin: a.origin, step: a.step, frames: a.doc.FrameCount, fb: a.opt.Fallbacks})
	// LE PORTEUR DU CRANE d'Oddball, sur les pistes PUBLIEES (le crane est a la position de son
	// porteur) — garde de mode par l'appelant (opt.Skull.Scanned), cf. skull_carries.go. Le crane
	// LIBRE (attachObjectiveObjects, ci-dessous) reste la couche POSITION ; ce calque-ci est la
	// couche VIVANTE par-dessus.
	attachSkullCarries(a.ctx, &a.doc, a.opt, a.reg, replayClock{origin: a.origin, step: a.step, frames: a.doc.FrameCount, fb: a.opt.Fallbacks},
		a.unnamed.deduced)
	// LE PORTEUR DE LA BOMBE d'Assaut, sur les pistes PUBLIEES (la bombe est a la position de
	// son porteur) — garde de mode par l'appelant (opt.Bomb.CarryScanned, TOUTES les variantes
	// de la famille bomb), source : le canal des armes tenues DEJA balaye (opt.WeaponChanges),
	// cf. bomb_carries.go.
	bombCarry := attachBombCarries(a.ctx, &a.doc, a.opt, a.reg,
		replayClock{origin: a.origin, step: a.step, frames: a.doc.FrameCount, fb: a.opt.Fallbacks}, a.unnamed.deduced)
	// LES OBJETS D'OBJECTIF LIBRES SONT POSÉS HORS DE LA GARDE DE MODE DU DRAPEAU, et c'est
	// délibéré : ce calque ne lit ni le statborg ni le fil des morts, donc rien de ce que cette
	// garde protège. La placer devant l'éteindrait sur Oddball — là où il sert.
	attachObjectiveObjects(a.ctx, &a.doc, a.opt, replayClock{origin: a.origin, step: a.step, frames: a.doc.FrameCount, fb: a.opt.Fallbacks})
	// L'ETAT DES ZONES, sur la MEME horloge que les positions et sur les captures DEJA posees
	// (`doc.Objectives`) — cf. build_zones.go.
	attachZoneStates(a.ctx, &a.doc, a.opt, a.reg, replayClock{origin: a.origin, step: a.step, frames: a.doc.FrameCount, fb: a.opt.Fallbacks})
	// L'ARMEMENT DE LA BOMBE, sur la meme horloge que les actions d'objectif et confronte aux
	// explosions DEJA posees (`doc.Objectives`) — garde de mode par l'appelant
	// (opt.Bomb.Scanned), cf. bomb_armings.go.
	attachBombArmings(a.ctx, &a.doc, a.opt, a.clock)
	// LES CINQ STATISTIQUES D'OBJECTIF DE L'ASSAUT, et les faits datés qui les portent. Elles
	// se calculent ICI parce que c'est le seul endroit où leurs quatre sources vivent en pleine
	// fidélité — la chronologie de portage EN MILLISECONDES (rendue par `attachBombCarries`),
	// les armements DÉJÀ publiés (`attachBombArmings`, juste au-dessus), les actions d'objectif
	// nommées et le recalage d'horloge. Aucun balayage de plus, aucune étape observée de plus
	// (cf. bomb_stats_document.go).
	attachBombStats(a.ctx, &a.doc, a.opt, a.reg, bombCarry)
	slog.InfoContext(a.ctx, "replay: active equipment episodes",
		"publishedLives", a.doc.Coverage.Equipment.TracksTotal,
		"camoLives", a.doc.Coverage.Equipment.CamoLives,
		"camoEpisodes", a.doc.Coverage.Equipment.CamoEpisodes,
		"overshieldLives", a.doc.Coverage.Equipment.OvershieldLives,
		"overshieldEpisodes", a.doc.Coverage.Equipment.OvershieldEpisodes)
}
