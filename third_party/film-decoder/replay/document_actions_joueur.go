// LOCAL-CHANGE (infinite-theater-3d): log and error strings translated to English.
package replay

// document_actions_joueur.go — LES ACTIONS DU JOUEUR QUE LE FILM ECRIT ET QUE LE DECODEUR LISAIT
// DEJA (schema 107) : l arme desiree a chaque changement (`i42`), les degats non letaux
// (`damage_aftermath`, vue A) et la cause de chaque kill (killsource).
//
// TROIS LISTES D EVENEMENTS, AUCUN CHAMP PAR FRAME : un changement d arme, un degat ou un kill est
// un instant, et le client tient l etat entre deux.

import (
	"context"
	"log/slog"
	"strconv"

	"github.com/JGtm/halo-infinite-film-decoder/internal/facts/killsource"
	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// DrawnWeapon est UN changement du jeu d armes desire d une vie, sur l axe de frames du document.
type DrawnWeapon struct {
	// T est l index de frame du paquet delta qui porte la lecture, sur le meme axe que Point.T.
	T int `json:"t"`
	// Slot designe la Track concernee.
	Slot uint32 `json:"slot"`
	// D est l emplacement d arme DESIRE en main principale, la meme grandeur qu `Inventory.D`
	// (index 0..3, egal a l emplacement degaine hors d un changement en cours) ; a la difference de
	// lui, il est lu a CHAQUE changement et non aux seules images-cles. ABSENT = le film ne designe
	// aucun emplacement a cet instant.
	D *int `json:"d,omitempty"`
	// D2 est l emplacement desire en seconde main ; absent hors ambidextrie.
	D2 *int `json:"d2,omitempty"`
}

// Damage est UN message `damage_aftermath` dont l entite touchee est une vie publiee : un degat
// encaisse, letal ou non, sur l axe de frames.
type Damage struct {
	// T est l index de frame du paquet qui porte le message, sur le meme axe que Point.T.
	T int `json:"t"`
	// Slot designe la Track TOUCHEE (reference 0 du message).
	Slot uint32 `json:"slot"`
	// By designe la Track du responsable (reference 1) ; absent quand le message ne le nomme pas ou
	// que sa piste n est pas publiee (`coverage.playerActions.damagesWithoutAuthor`). Egal a Slot
	// sur un degat auto-inflige.
	By *uint32 `json:"by,omitempty"`
	// Src est l identifiant `jpt!` de la source du degat (le `R(32)` de tete de la charge), la meme
	// quantite brute que la source d un kill ; absent quand la porte du message est fermee.
	Src *uint32 `json:"src,omitempty"`
	// Category is the message's damage reporting modifier under its engine name (`Headshot`,
	// `HeadshotMultiplier`, `WeakSpot`, ...), the enum the victim's dead-state carries for a kill;
	// absent when it is `None` or not read (schema 142). LOCAL-CHANGE (infinite-theater-3d).
	Category string `json:"category,omitempty"`
	// Region is the body region the hit landed on, shields up or down: the Spartan model's damage part
	// of the hit node (hitRegionNames); `part<n>` for a part the Spartan does not have; absent when the
	// hit names no node (an explosion) or it is not read (schema 155). LOCAL-CHANGE (infinite-theater-3d).
	Region string `json:"region,omitempty"`
}

// hitRegionNames names the film's hit part (the victim's runtime damage part + 1) on the Spartan
// (`hlmt 09ab2219` damage info/nodes[n] runtime damage part; each part named by its root node's
// `jmad 6514a7e3` bone usage, "damage root <x>" = usage 11 + part: gut 0 at b_pelvis/b_spine1, chest 1 at
// b_spine3, head 2, left arm 4 at b_l_upperarm, right arm 8; the legs 6 and 10 are rooted at b_l_thigh
// and b_r_thigh, which carry no damage-root usage). LOCAL-CHANGE (infinite-theater-3d, 2026-12-12).
var hitRegionNames = map[uint8]string{
	1: "gut", 2: "chest", 3: "head", 5: "left_arm", 7: "left_leg", 9: "right_arm", 11: "right_leg",
}

// hitRegion names a hit part; "" for none (0) or not read.
func hitRegion(part uint8, read bool) string {
	if !read || part == 0 {
		return ""
	}
	if n, ok := hitRegionNames[part]; ok {
		return n
	}
	return "part" + strconv.Itoa(int(part)-1)
}

// EntityDamage is a `damage_aftermath` message whose damaged entity has no published life track: a
// vehicle, an object, a life the document does not publish, or a message naming no entity
// (LOCAL-CHANGE infinite-theater-3d, docs/EVENT-DROPS.md D1). `damages` keeps its meaning (a hit on
// a published life, which the viewer draws on that life); these are the film's other damage events,
// which buildDamages used to drop as `damagesNoTrack`.
type EntityDamage struct {
	// T is the frame index of the packet that carries the message, on the same axis as Point.T.
	T int `json:"t"`
	// Ent is the damaged entity's slot (reference 0 of the message); absent when the message names
	// none. A vehicle's slot is VehicleTrack.Slot.
	Ent *uint32 `json:"ent,omitempty"`
	// By is the Track of the one responsible (reference 1) when that life is published.
	By *uint32 `json:"by,omitempty"`
	// Src is the damage source's `jpt!` id, as Damage.Src.
	Src *uint32 `json:"src,omitempty"`
}

// KillCause est la CAUSE d un kill : la nature de la source du degat fatal et son modificateur de
// rapport de degat, lus dans le dead-state de la victime (killsource).
type KillCause struct {
	// FeedMs est l instant du kill SUR L HORLOGE DU FIL, comme `NeutralDeath.FeedMs` : le client
	// applique le meme recalage qu a ses lignes de fil.
	FeedMs int `json:"feedMs"`
	// Killer est le xuid du joueur credite ; Victim celui de la victime, absent pour une victime
	// bot (aucun xuid). La paire (Killer, FeedMs) joint la ligne de fil.
	Killer string `json:"killer"`
	Victim string `json:"victim,omitempty"`
	// Class est la nature de la source, en identifiant stable : `weapon`, `melee`, `grenade`,
	// `vehicle`, `explosive`, `environment`, `unknown`.
	Class string `json:"class"`
	// Category est le modificateur de rapport de degat sous son nom moteur (`Headshot`,
	// `SilentMelee` l assassinat, `CollisionDamage` l ecrasement, `AttachedDamage` le collage...) ;
	// absent quand il vaut `None`.
	Category string `json:"category,omitempty"`
	// Source names where the kill was read when it is not the kill feed (LOCAL-CHANGE,
	// infinite-theater-3d): "statborg" (the killer's kills counter and the victim's deaths counter
	// stepped together; the victim named by the damage at that instant), "statborg+damage" (no
	// single killer step, the killer named by that damage's responsible life). Absent: the kill feed.
	// Killer is empty when neither names a killer, never guessed.
	Source string `json:"source,omitempty"`
}

// PlayerActionsCoverage dit ce que les quatre calques ont lu et ce qu ils ont ecarte.
//
// L IDENTITE DE LA COUVERTURE : drawnRead = drawnPublished + drawnNoTrack + drawnBeforeOrigin ;
// damagesRead = damagesPublished + damagesNoTrack + damagesBeforeOrigin ; damagesWithoutAuthor est
// une PARTIE de damagesPublished ; actionsRead = actionsPublished + actionsNoTrack +
// actionsBeforeOrigin.
type PlayerActionsCoverage struct {
	// DrawnRead : lectures du jeu d armes desire rendues par la marche ; DrawnSlotUnbound et
	// DrawnDuplicates : celles qu elle a ecartees (slot non lie au bipede, seconde traversee).
	DrawnRead        int `json:"drawnRead"`
	DrawnSlotUnbound int `json:"drawnSlotUnbound,omitempty"`
	DrawnDuplicates  int `json:"drawnDuplicates,omitempty"`
	// DrawnPublished, DrawnNoTrack (slot sans piste publiee), DrawnBeforeOrigin (avant la premiere
	// frame).
	DrawnPublished    int `json:"drawnPublished"`
	DrawnNoTrack      int `json:"drawnNoTrack"`
	DrawnBeforeOrigin int `json:"drawnBeforeOrigin"`
	// DamagesRead : messages `damage_aftermath` lus dans les vues A ; DamagesNoTrack : entite
	// touchee sans piste publiee (vehicule, objet, vie non publiee).
	DamagesRead          int `json:"damagesRead"`
	DamagesPublished     int `json:"damagesPublished"`
	DamagesNoTrack       int `json:"damagesNoTrack"`
	DamagesBeforeOrigin  int `json:"damagesBeforeOrigin"`
	DamagesWithoutAuthor int `json:"damagesWithoutAuthor"`
	// DamagesToEntities (LOCAL-CHANGE infinite-theater-3d): the damagesNoTrack messages published in
	// `entityDamages`; equal to DamagesNoTrack, so none is lost.
	DamagesToEntities int `json:"damagesToEntities"`
	// KillCauses : causes publiees.
	KillCauses int `json:"killCauses"`
	// ActionsRead : gestes (rechargement, lancer amorce, coup) lus dans les vues A ; ActionsNoTrack :
	// vie sans piste publiee (schema 108, document_gestes.go).
	ActionsRead         int `json:"actionsRead"`
	ActionsPublished    int `json:"actionsPublished"`
	ActionsNoTrack      int `json:"actionsNoTrack"`
	ActionsBeforeOrigin int `json:"actionsBeforeOrigin"`
}

// buildDrawnWeapons projette les lectures du jeu d armes desire sur l axe de frames : rien avant
// l origine, rien dont le slot n a pas de piste publiee.
func buildDrawnWeapons(reads []types.DrawnWeaponRead, st types.DrawnWeaponStats, published map[uint32]bool,
	origin, step uint64, cov *PlayerActionsCoverage) []DrawnWeapon {
	cov.DrawnRead, cov.DrawnSlotUnbound, cov.DrawnDuplicates = st.Read, st.SlotUnbound, st.Duplicates
	if step == 0 {
		return nil
	}
	var out []DrawnWeapon
	for _, r := range reads {
		switch {
		case r.TimestampUS < origin:
			cov.DrawnBeforeOrigin++
		case !published[r.Slot]:
			cov.DrawnNoTrack++
		default:
			out = append(out, DrawnWeapon{T: int((r.TimestampUS - origin) / step), Slot: r.Slot,
				D: emplacementPublie(r.Principal), D2: emplacementPublie(r.Second)})
			cov.DrawnPublished++
		}
	}
	return out
}

// emplacementPublie rend l emplacement lu, nil pour -1 (aucun emplacement designe).
func emplacementPublie(v int8) *int {
	if v < 0 {
		return nil
	}
	e := int(v)
	return &e
}

// buildDamages projette les messages `damage_aftermath` sur l axe de frames : rien avant l origine,
// rien dont l entite touchee n a pas de piste publiee.
func buildDamages(msgs []types.FilmActionMessage, published map[uint32]bool, origin, step uint64,
	cov *PlayerActionsCoverage) []Damage {
	if step == 0 {
		return nil
	}
	var out []Damage
	for _, m := range msgs {
		if m.Genre != types.FilmActionDamage {
			continue
		}
		cov.DamagesRead++
		switch {
		case m.TimestampUS < origin:
			cov.DamagesBeforeOrigin++
		case !m.HasActor || !published[m.Actor.Slot]:
			cov.DamagesNoTrack++
		default:
			d := Damage{T: int((m.TimestampUS - origin) / step), Slot: m.Actor.Slot}
			if m.HasOther && published[m.Other.Slot] {
				by := m.Other.Slot
				d.By = &by
			} else {
				cov.DamagesWithoutAuthor++
			}
			if m.HasSource {
				src := m.Source
				d.Src = &src
			}
			if m.HasModifier && m.Modifier != 0 { // LOCAL-CHANGE (infinite-theater-3d)
				d.Category = killsource.Category(m.Modifier).Name()
			}
			d.Region = hitRegion(m.HitPart, m.HasHitPart) // LOCAL-CHANGE (infinite-theater-3d)
			out = append(out, d)
			cov.DamagesPublished++
		}
	}
	return out
}

// buildEntityDamages publishes the `damage_aftermath` messages that buildDamages leaves out because
// their damaged entity has no published track (LOCAL-CHANGE infinite-theater-3d, docs/EVENT-DROPS.md
// D1): nothing before the origin, everything else.
func buildEntityDamages(msgs []types.FilmActionMessage, published map[uint32]bool, origin, step uint64,
	cov *PlayerActionsCoverage) []EntityDamage {
	if step == 0 {
		return nil
	}
	var out []EntityDamage
	for _, m := range msgs {
		if m.Genre != types.FilmActionDamage || m.TimestampUS < origin || (m.HasActor && published[m.Actor.Slot]) {
			continue
		}
		d := EntityDamage{T: int((m.TimestampUS - origin) / step)}
		if m.HasActor {
			ent := m.Actor.Slot
			d.Ent = &ent
		}
		if m.HasOther && published[m.Other.Slot] {
			by := m.Other.Slot
			d.By = &by
		}
		if m.HasSource {
			src := m.Source
			d.Src = &src
		}
		out = append(out, d)
		cov.DamagesToEntities++
	}
	return out
}

// keepKillCausesOfPublishedTracks garde les causes dont le tueur a une trajectoire publiee : une
// cause sans piste ne rencontrerait aucune ligne de fil a decorer (meme regle que les morts sans
// revendication).
//
// LOCAL-CHANGE (infinite-theater-3d): every cause is kept (docs/EVENT-DROPS.md, D2). The kill
// causes are where the served context reads a kill's victim and, for a film without its highlight
// chunk, the kills themselves: a cause dropped because its killer's life is not published lost a
// kill's victim, or the kill. `published` is no longer read.
func keepKillCausesOfPublishedTracks(causes []KillCause, _ map[string]bool) []KillCause {
	return causes
}

// logPlayerActionsCoverage sort la couverture des quatre calques.
func logPlayerActionsCoverage(ctx context.Context, cov PlayerActionsCoverage, killCausesIn int) {
	slog.InfoContext(ctx, "replay: player actions",
		"weaponsRead", cov.DrawnRead, "weaponsPublished", cov.DrawnPublished, "weaponsNoTrack", cov.DrawnNoTrack,
		"weaponsBeforeOrigin", cov.DrawnBeforeOrigin, "weaponsSlotUnbound", cov.DrawnSlotUnbound,
		"damagesRead", cov.DamagesRead, "damagesPublished", cov.DamagesPublished, "damagesNoTrack", cov.DamagesNoTrack,
		"damagesBeforeOrigin", cov.DamagesBeforeOrigin, "damagesNoAuthor", cov.DamagesWithoutAuthor,
		"damagesToEntities", cov.DamagesToEntities, // LOCAL-CHANGE (infinite-theater-3d)
		"causesReceived", killCausesIn, "causesPublished", cov.KillCauses, "actionsRead", cov.ActionsRead,
		"actionsPublished", cov.ActionsPublished, "actionsNoTrack", cov.ActionsNoTrack,
		"actionsBeforeOrigin", cov.ActionsBeforeOrigin)
}
