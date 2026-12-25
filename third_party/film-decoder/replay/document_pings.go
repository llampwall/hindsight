// LOCAL-CHANGE (infinite-theater-3d): new layer, publishing a film genre the upstream decoder
// only read to stay bit-aligned before discarding (genre 120, `PlayerCalloutRequest`).
package replay

// document_pings.go — LES PINGS (`PlayerCalloutRequest`, genre 120 de la vue A), PUBLIES RAW.
//
// CE QUE C'EST. Le film écrit un ping comme un message de la vue A (genre 120,
// grammar/vue_a_pings.go) : trois références de message optionnelles, un `R(5)`, une position
// quantifiée au même niveau que les positions de biped, et deux listes comptées de références.
// Ce calque projette le message sur l'axe de frames du document, exactement comme
// document_knockbacks.go projette les poussées — rien avant l'origine, tout le reste publié.
//
// CE QUE ÇA NE DÉCIDE PAS (voir types.PlayerCallout et lecture.MessagePlayerCallout pour la
// discussion complète, Library e44ea03) : lequel des trois handles est le pingeur, lequel est la
// cible marquée, ce qu'encode R5, ce que nomment les deux listes. Rien de tout cela n'est
// établi : ce fichier ne relabelise JAMAIS Ref0/Ref1/Ref2 en "pinger"/"target", et ne résout
// AUCUNE des références vers une Track publiée — le domaine des trois handles (8, 8, 7) n'est pas
// prouvé être celui des slots de biped que Track.Slot nomme. Un recoupement par position de
// joueur par trame (Library 88c15e0) doit trancher ce que ce calque ne tranche pas.

import (
	"context"
	"log/slog"

	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// Ping est UN ping (`PlayerCalloutRequest`), sur l'axe de frames du document.
type Ping struct {
	// T est l'index de frame du paquet qui écrit le message, sur le même axe que Point.T.
	T int `json:"t"`
	// R5 est le champ `R(5)` brut lu en tête de charge, 0-31. Signification NON ÉTABLIE : publié
	// tel que lu, jamais interprété.
	R5 uint8 `json:"r5"`
	// X, Y, Z est la position du ping dequantifiee, repere monde ; absente si le film ne l'a pas
	// écrite (`coverage.pings` le compte).
	X *float32 `json:"x,omitempty"`
	Y *float32 `json:"y,omitempty"`
	Z *float32 `json:"z,omitempty"`
	// Ref0, Ref1, Ref2 sont les trois références de message, DANS L'ORDRE LU par le film (domaines
	// 8, 8, 7) ; absentes quand le message ne les transmet pas. AUCUNE N'EST NOMMÉE "pinger" ou
	// "target" : voir le commentaire du fichier.
	Ref0 *PingRef `json:"ref0,omitempty"`
	Ref1 *PingRef `json:"ref1,omitempty"`
	Ref2 *PingRef `json:"ref2,omitempty"`
	// List1 est la première liste comptée (catégorie var-width 1, sonde) ; List2 la seconde
	// (catégorie 0). Ce qu'elles nomment n'est pas établi.
	List1 []PingRef `json:"list1,omitempty"`
	List2 []PingRef `json:"list2,omitempty"`

	// A ping read from its game events (grammar/pings.go; LOCAL-CHANGE infinite-theater-3d) has
	// `event`, the pinger's participant index (`roster[].filmIndex`), the feed line's location
	// string id and raw text id (which line it is: one enemy, several, or the location line),
	// `enemy` for an enemy line (one enemy or several), and `kind` (the line's raw sub-type 4 slot,
	// the count on the several-enemy line). X, Y, Z are then its marker's pinged spot. In a document
	// written before 2026-12-24 `enemy` marks only the several-enemy line; [Ping.EnemyCount] reads
	// both.
	Event    bool    `json:"event,omitempty"`
	Pinger   *int    `json:"pinger,omitempty"`
	Enemy    bool    `json:"enemy,omitempty"`
	Kind     *uint64 `json:"kind,omitempty"`
	Location *uint32 `json:"location,omitempty"`
	Text     uint32  `json:"text,omitempty"`
}

// The feed line text ids of an event ping (grammar/pings.go), for reading older documents.
const (
	pingTextEnemy   uint32 = 0xfa73402f // "Enemy at %s"
	pingTextEnemies uint32 = 0x34078605 // "%i Enemies at %s"
)

// EnemyCount is how many enemies an event ping's line names, 0 for a location ping: by the text
// id, as grammar.EnemiesOfPingLine reads it; with no text id, by the older rule, under which the
// decoder published only the two enemy lines and set `enemy` on the several-enemy one.
func (p Ping) EnemyCount() int {
	several := 2
	if p.Kind != nil && *p.Kind >= 2 && *p.Kind <= 32 {
		several = int(*p.Kind) //nolint:gosec // bounded above
	}
	switch {
	case p.Text == pingTextEnemy:
		return 1
	case p.Text == pingTextEnemies:
		return several
	case p.Text != 0:
		return 0
	case p.Enemy:
		return several
	}
	return 1
}

// PingRef est une référence d'entité brute portée par un ping : son index var-width et sa
// génération (2 bits), NON dequantifiés, sans base — exactement ce que le flux porte. Le domaine
// (donc ce qu'elle désigne) n'est pas établi ; ce n'est PAS nécessairement un slot de Track.
type PingRef struct {
	Index uint64 `json:"index"`
	Gen   uint64 `json:"gen"`
}

// PingCoverage dit ce que le calque a lu et combien de pings portent chaque champ optionnel.
type PingCoverage struct {
	// Read : messages de genre 120 lus dans les vues A du film.
	Read int `json:"read"`
	// Published : les pings publiés dans le document.
	Published int `json:"published"`
	// BeforeOrigin : pings antérieurs à la première frame — écartés.
	BeforeOrigin int `json:"beforeOrigin"`
	// WithPosition, WithRef0, WithRef1, WithRef2 : parmi les publiés, combien portent chaque champ
	// optionnel.
	WithPosition int `json:"withPosition"`
	WithRef0     int `json:"withRef0"`
	WithRef1     int `json:"withRef1"`
	WithRef2     int `json:"withRef2"`
	// FromEvents: among the published, the pings read from their game events (LOCAL-CHANGE
	// infinite-theater-3d).
	FromEvents int `json:"fromEvents"`
}

// L'IDENTITE DE LA COUVERTURE : read = published + beforeOrigin.

// buildPings projette les pings lus sur l'axe de frames : rien avant l'origine, tout le reste
// publié SANS SEUIL (aucune des trois références ni des deux listes n'est requise) — comme
// document_knockbacks.go le documente pour les poussées, c'est à l'appelant de décider ce qu'il
// fait d'un ping incomplet, jamais à ce calque de le filtrer en silence.
func buildPings(pings []types.PlayerCallout, origin, step uint64) ([]Ping, PingCoverage) {
	cov := PingCoverage{Read: len(pings)}
	if len(pings) == 0 || step == 0 {
		return nil, cov
	}
	out := make([]Ping, 0, len(pings))
	for _, p := range pings {
		if p.TimestampUS < origin {
			cov.BeforeOrigin++
			continue
		}
		pg := Ping{T: int((p.TimestampUS - origin) / step), R5: p.R5}
		if p.HasPosition {
			pg.X, pg.Y, pg.Z = coordPtr(p.X), coordPtr(p.Y), coordPtr(p.Z)
			cov.WithPosition++
		}
		if p.HasRef0 {
			pg.Ref0 = &PingRef{Index: uint64(p.Ref0.Slot), Gen: uint64(p.Ref0.Gen)}
			cov.WithRef0++
		}
		if p.HasRef1 {
			pg.Ref1 = &PingRef{Index: uint64(p.Ref1.Slot), Gen: uint64(p.Ref1.Gen)}
			cov.WithRef1++
		}
		if p.HasRef2 {
			pg.Ref2 = &PingRef{Index: uint64(p.Ref2.Slot), Gen: uint64(p.Ref2.Gen)}
			cov.WithRef2++
		}
		pg.List1 = pingRefsPubliques(p.List1)
		pg.List2 = pingRefsPubliques(p.List2)
		if p.FromEvent {
			pinger := p.Pinger
			pg.Event, pg.Pinger, pg.Enemy, pg.Text = true, &pinger, p.Enemy, p.Text
			if p.HasKind {
				kind := p.Kind
				pg.Kind = &kind
			}
			if p.HasLocation {
				loc := p.Location
				pg.Location = &loc
			}
			cov.FromEvents++
		}
		out = append(out, pg)
		cov.Published++
	}
	if len(out) == 0 {
		return nil, cov
	}
	return out, cov
}

// pingRefsPubliques traduit les entrées de liste du décodeur (types.CalloutRef) en leur forme de
// contrat (PingRef) ; nil reste nil (pas de liste à publier).
func pingRefsPubliques(in []types.CalloutRef) []PingRef {
	if len(in) == 0 {
		return nil
	}
	out := make([]PingRef, len(in))
	for i, r := range in {
		out[i] = PingRef{Index: r.Index, Gen: r.Gen}
	}
	return out
}

// logPingCoverage sort la couverture du calque.
func logPingCoverage(ctx context.Context, cov PingCoverage) {
	slog.InfoContext(ctx, "replay: pings",
		"read", cov.Read, "published", cov.Published, "beforeOrigin", cov.BeforeOrigin,
		"withPosition", cov.WithPosition, "withRef0", cov.WithRef0, "withRef1", cov.WithRef1,
		"withRef2", cov.WithRef2)
}
