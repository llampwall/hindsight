package replay

// Rattachement des ÉVÉNEMENTS DE TIR (record film type 105) aux trajectoires du rejeu.
//
// L'ÉVÉNEMENT PORTE DÉJÀ SON AUTEUR. Le champ FilmIndex est écrit dans le film ; il n'est ni
// deviné ni voté. Ce fichier ne cherche donc pas QUI a tiré — il cherche OÙ ce joueur se
// trouvait, pour poser le tir sur la carte.
//
// POURQUOI CE N'EST PAS IMMÉDIAT : les positions sont indexées par SLOT de biped, et un slot
// change à chaque réapparition. Rien dans l'événement de tir ne donne le slot. Le pont
// slot -> joueur est construit ailleurs (owners.go, à partir du fil des morts) ; ici on ne fait
// que l'appliquer, en comptant tout ce qu'on écarte.
//
// LE VOTE PAR ÉGALITÉ DES CAPS DE VISÉE A ÉTÉ SUPPRIMÉ le 2026-07-28. Il désignait le tireur en
// comparant la direction du tir aux directions de visée des bipeds — une inférence, lisible dans
// ~44 % des records seulement, et qui contredisait la lecture sur 4 slots. Mesure du retrait :
// 496 -> 475 tirs publiés, et 4 -> 0 désaccords.

import (
	"cmp"
	"math"
	"slices"
	"sort"

	"github.com/JGtm/halo-infinite-film-decoder/internal/grammar"
)

// shotPosToleranceUS : écart temporel maximal entre l'événement et l'échantillon de position
// utilisé (les records de position arrivent à ~60 Hz).
const shotPosToleranceUS = 120_000

// slotTrack est l'index temporel des positions d'un slot, pour la recherche par instant.
type slotTrack struct {
	pts []grammar.BipedPosition // triées par TimestampUS
}

// at renvoie l'échantillon le plus proche de tUS et son écart.
func (s slotTrack) at(tUS uint64) (grammar.BipedPosition, uint64) {
	i := sort.Search(len(s.pts), func(i int) bool { return s.pts[i].TimestampUS >= tUS })
	best, bestD := grammar.BipedPosition{}, uint64(math.MaxUint64)
	for _, j := range []int{i - 1, i} {
		if j < 0 || j >= len(s.pts) {
			continue
		}
		d := absDiffU64(s.pts[j].TimestampUS, tUS)
		if d < bestD {
			bestD, best = d, s.pts[j]
		}
	}
	return best, bestD
}

// LOCAL-CHANGE (infinite-theater-3d): posee, the position a shot is placed on.
//
// A biped replicates its position only when it changes: a player who stands still writes no
// position record, however long he stays. On 2b58d3c0 (Recharge) the three Shock Rifle records
// (chunk 5, packets 1628/1630/1632) fall 134, 150 and 133 ms from the nearest sample of slot 512,
// past [shotPosToleranceUS], while the samples on either side (packets 1612 and 1648) carry the
// SAME quanta [98590 132097 16529]: the player did not move between them, and the film says so.
// posee keeps the tolerance for a moving biped and, past it, places the shot on the held position
// when the samples bracketing the instant are equal. Anything else stays out of the window.
func (s slotTrack) posee(tUS uint64) (grammar.BipedPosition, bool) {
	p, _, ok := s.poseeAvecSource(tUS)
	return p, ok
}

// poseeAvecSource is [slotTrack.posee] with the source of the position: a sample within
// [shotPosToleranceUS] ([SourceEchantillon]) or the held position ([SourceTenue]).
//
// THE 120 MS WINDOW IS NO LONGER A DROP (onyx, nit-shots). It came with the decoder skeleton
// (a360fa0f) and its reasons are written where it is used: two replication quanta bound the clock
// noise WITHOUT allowing an extrapolation (killpos.go), and a shot of a player riding a vehicle has
// no biped sample near it, so it must reach the vehicle gate (vehicle_shots.go) instead of being
// placed on the biped. It still decides, first, which shots are placed on foot here; everything
// it leaves goes to the vehicle gate, then to the fill ([remplirLesTirs]), never out of the
// document.
func (s slotTrack) poseeAvecSource(tUS uint64) (grammar.BipedPosition, string, bool) {
	p, d := s.at(tUS)
	if d <= shotPosToleranceUS {
		return p, SourceEchantillon, p.HasWorld
	}
	i := sort.Search(len(s.pts), func(i int) bool { return s.pts[i].TimestampUS >= tUS })
	if i == 0 || i >= len(s.pts) {
		return grammar.BipedPosition{}, "", false
	}
	avant, apres := s.pts[i-1], s.pts[i]
	if !avant.HasWorld || !apres.HasWorld || avant.Q != apres.Q {
		return grammar.BipedPosition{}, "", false
	}
	return avant, SourceTenue, true
}

// orphanShot est un événement de tir que la porte du BIPÈDE a écarté, avec la cause du rejet.
//
// IL EXISTE PARCE QUE LE REJET N'EST PAS LA FIN DE L'HISTOIRE. Un joueur EMBARQUÉ cesse de
// répliquer la position de son bipède (primitive V1a.4) : ses tirs sortent d'ici sous
// `reasonNoSlot`, non parce que le film ignorerait qui a tiré — l'événement porte son tireur —
// mais parce qu'il n'y a AUCUNE position de bipède à poser sur la carte. La seconde porte, celle
// du VÉHICULE (`vehicle_shots.go`), reprend exactement cette liste et lui donne la position du
// véhicule occupé. LA CAUSE VOYAGE AVEC L'ÉVÉNEMENT : sans elle, la couverture ne saurait pas
// quel compteur décrémenter quand la seconde porte rattache.
type orphanShot struct {
	ev     grammar.FireEvent
	reason rejectReason
}

// orphelinsDesTirs est ce que la porte du vehicule recoit de celle du bipede : les orphelins, et le
// viseur des tirs, dont elle partage les lectures i21 et la couverture.
type orphelinsDesTirs struct {
	tirs   []orphanShot
	viseur *viseurDesTirs
}

// buildShots rattache les events de tir aux slots et produit les tirs publiables, AVEC la
// couverture : combien rattachés sur combien disponibles, et pourquoi le reste est écarté.
//
// AUCUN CHEMIN DE REJET N'EST MUET ICI. C'est l'invariant que le test vérifie :
// rattachés + rejetés = disponibles, exactement.
//
// LE SECOND RETOUR est la liste des ORPHELINS reprenables par la porte du véhicule : les rejets
// « sans slot » et « hors fenêtre », ceux dont la signature est celle d'un tireur embarqué. Les
// AMBIGUS n'y sont PAS, et c'est une mesure : l'ambiguïté naît de DEUX slots du même joueur qui
// répliquent tous deux une position à cet instant — donc d'un joueur qui n'est PAS embarqué.
//
// LA VISEE de chaque tir pose vient de iseur (cf. shots_visee.go), qui en tient la couverture :
// la porte du vehicule la partage, et cov.Aim pointe la meme.
func buildShots(pos []grammar.BipedPosition, events []grammar.FireEvent, clock replayClock,
	occ occupantsDesSlots, viseur *viseurDesTirs) ([]Shot, []orphanShot, LayerCoverage) {
	// LOCAL-CHANGE (infinite-theater-3d, onyx nit-shots): EVERY FIRE RECORD BECOMES A SHOT. A record
	// this gate cannot place on foot is an orphan, counted under its cause (`noSlot`,
	// `outOfWindow`) until the vehicle gate or the fill ([remplirLesTirs]) places it and moves it to
	// `attached`. The early return that counted every record `noSlot` without handing any orphan on
	// (no position, no event, no bridge) is gone: those records go through the same path.
	cov := LayerCoverage{Available: len(events), Aim: viseur.cov, Position: &ShotPositionCoverage{}}
	if len(events) == 0 {
		return nil, nil, cov
	}
	tracks := indexBySlot(pos)
	pose := poseurDeTirs{origin: clock.origin, step: clock.step, frames: clock.frames, viseur: viseur}
	var out []Shot
	var orphans []orphanShot
	for _, e := range events {
		// LA REFERENCE 0 D ABORD (lot M4b.4) : le record NOMME l unite qui a tire. Quand c est un
		// bipede qui replique une position a l instant, le tir est le sien — sans passer par
		// l index de tireur, qui n est pas le tireur sur toutes les builds (HI_1_4_1 : un champ
		// `d` constant d un tireur a l autre, mesure sur a521164d).
		if s, ok := tirParLUnite(tracks, e, pose); ok {
			cov.count(reasonAttached)
			cov.Position.compter(s.Pos)
			cov.ByUnit++
			if pi, connu := occ.indexA(s.Slot, int64(e.TimestampUS)); connu && e.HasShooter && pi != e.FilmIndex {
				cov.UnitOtherIndex++
			}
			out = append(out, s)
			continue
		}
		slot, reason := slotFor(tracks, occ, e.FilmIndex, e.TimestampUS)
		if reason == reasonAmbiguous {
			// LOCAL-CHANGE (infinite-theater-3d): two slots of the shooter replicate near the
			// instant (a bridge defect, never a ride: vehicle_shots.go). The shot was dropped; it
			// now takes the slot whose sample is nearest in time, and is flagged.
			slot = slotLePlusProche(tracks, occ, e.FilmIndex, e.TimestampUS)
			cov.Position.Ambiguous++
			reason = reasonAttached
		}
		if reason != reasonAttached {
			cov.count(reason)
			orphans = append(orphans, orphanShot{ev: e, reason: reason})
			continue
		}
		p, source, ok := tracks[slot].poseeAvecSource(e.TimestampUS) // LOCAL-CHANGE (infinite-theater-3d): held position
		if !ok {
			cov.count(reasonOutOfWindow)
			orphans = append(orphans, orphanShot{ev: e, reason: reasonOutOfWindow})
			continue
		}
		cov.count(reasonAttached)
		s := pose.tir(e, slot, p)
		s.Pos = sourcePubliee(source)
		cov.Position.compter(s.Pos)
		out = append(out, s)
	}
	trierTirs(out)
	return out, orphans, cov
}

// slotLePlusProche rend, parmi les slots que [slotFor] trouve au joueur `pi` a `tUS`, celui dont
// l echantillon est le plus proche de l instant ; a egalite, le plus petit. LOCAL-CHANGE
// (infinite-theater-3d).
func slotLePlusProche(tracks map[uint32]slotTrack, occ occupantsDesSlots, pi int, tUS uint64) uint32 {
	best, bestD, trouve := uint32(0), uint64(math.MaxUint64), false
	for slot, tr := range tracks {
		if idx, ok := occ.indexA(slot, int64(tUS)); !ok || idx != pi {
			continue
		}
		_, d := tr.at(tUS)
		if _, tenue := tr.posee(tUS); d > shotPosToleranceUS && !tenue {
			continue
		}
		if !trouve || d < bestD || (d == bestD && slot < best) {
			best, bestD, trouve = slot, d, true
		}
	}
	return best
}

// tirParLUnite pose un tir sur le bipede que sa reference 0 designe, quand ce bipede replique une
// position assez pres de l instant du tir.
func tirParLUnite(tracks map[uint32]slotTrack, e grammar.FireEvent, pose poseurDeTirs) (Shot, bool) {
	if !e.Unit.Present {
		return Shot{}, false
	}
	tr, ok := tracks[e.Unit.Slot]
	if !ok {
		return Shot{}, false
	}
	p, source, posee := tr.poseeAvecSource(e.TimestampUS) // LOCAL-CHANGE (infinite-theater-3d): held position
	if !posee {
		return Shot{}, false
	}
	s := pose.tir(e, e.Unit.Slot, p)
	s.Pos = sourcePubliee(source)
	return s, true
}

// poseurDeTirs construit les tirs publies a pied : la grille du document et le viseur.
type poseurDeTirs struct {
	origin, step uint64
	// frames borne la frame d un tir a la grille du document (zero : non bornee). LOCAL-CHANGE
	// (infinite-theater-3d).
	frames int
	viseur *viseurDesTirs
}

// tir construit le tir publie d un evenement, pose sur le slot et la position donnes, avec la
// visee du tireur a l instant du tir (cf. shots_visee.go).
func (b poseurDeTirs) tir(e grammar.FireEvent, slot uint32, p grammar.BipedPosition) Shot {
	t, o := b.instant(e.TimestampUS)
	s := Shot{
		T:    t,
		O:    o,
		Slot: slot,
		X:    round2(p.X),
		Y:    round2(p.Y),
		tUS:  e.TimestampUS,

		SecondBarrel: e.SecondBarrel,
	}
	b.viseur.viser(&s, e, slot)
	if e.WeaponID != 0 {
		s.Weapon = formatWeaponID(e.WeaponID)
	}
	return s
}

// indexBySlot regroupe les positions par slot, triées par instant.
func indexBySlot(pos []grammar.BipedPosition) map[uint32]slotTrack {
	m := map[uint32][]grammar.BipedPosition{}
	for _, p := range pos {
		m[p.Slot] = append(m[p.Slot], p)
	}
	out := make(map[uint32]slotTrack, len(m))
	for s, ps := range m {
		// Les ex aequo (deux positions d un slot au meme horodatage) gardent l ORDRE DU FILM (lot J10.1,
		// 2026-09-27, DT-9) : `at` rend la plus proche, donc l une d elles, et c est elle qu un tir recoit.
		slices.SortStableFunc(ps, func(a, b grammar.BipedPosition) int {
			return cmp.Compare(a.TimestampUS, b.TimestampUS)
		})
		out[s] = slotTrack{pts: ps}
	}
	return out
}

// La porte de rattachement vit désormais dans coverage.go sous le nom `slotFor`, et elle
// REND SA CAUSE au lieu d'un booléen. L'ancienne `uniqueSlotFor` est supprimée : elle ne
// distinguait pas « slot introuvable » de « slot ambigu », qui désignent pourtant deux
// chantiers opposés, et ses appelants faisaient `continue` sans rien compter.

func absDiffU64(a, b uint64) uint64 {
	if a > b {
		return a - b
	}
	return b - a
}

// formatWeaponID rend l'identifiant 64 bits en hexadécimal : un entier 64 bits ne survit
// pas au `number` de JavaScript (53 bits de mantisse).
func formatWeaponID(id uint64) string {
	const hexDigits = "0123456789ABCDEF"
	buf := make([]byte, 16)
	for i := 15; i >= 0; i-- {
		buf[i] = hexDigits[id&0xF]
		id >>= 4
	}
	return "0x" + string(buf)
}
