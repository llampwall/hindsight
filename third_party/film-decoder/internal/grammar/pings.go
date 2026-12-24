package grammar

// pings.go — LES PINGS (`PlayerCalloutRequest`, genre 120) D UN FILM : l instant, le R(5), la
// position dequantifiee et les trois references de message de chaque message lu dans la vue A
// (vue_a_pings.go). LOCAL-CHANGE (infinite-theater-3d) : genre lu depuis toujours pour rester
// aligne, jamais collecte avant ce lot.
//
// LECTURE SEULE, sans seuil : ce balayage rend ce que la vue A ecrit, dans l ordre du film. Une
// liste dont la lecture s arrete avant un message de ping ne le rend pas ; une reference, une
// position ou une entree de liste non lues sortent comptees (PlayerCalloutStats), jamais devinees.
// MEME PATRON QUE [ScanProjectileDetonations] (detonations.go).

import (
	"cmp"
	"slices"

	"github.com/JGtm/halo-infinite-film-decoder/internal/grammar/lecture"
	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// ScanPlayerCallouts lit les pings d un film DEJA CHARGE, dans la passe des tetes, tries par
// instant.
func ScanPlayerCallouts(fc *FilmContext) ([]types.PlayerCallout, types.PlayerCalloutStats) {
	c := &canalDesPings{}
	distribuerLesTetesSeules(fc, []Canal{c})
	return c.out, c.st
}

// canalDesPings recueille les messages PlayerCalloutRequest de la vue A de chaque trame.
type canalDesPings struct {
	out []types.PlayerCallout
	st  types.PlayerCalloutStats
}

func (*canalDesPings) Interets() []Interet { return nil }

func (c *canalDesPings) Tete(p *lecture.Paquet) {
	c.pingsDesEvenements(p)
	for _, m := range p.VueA.Pings {
		c.st.Read++
		ping := types.PlayerCallout{TimestampUS: p.TS, R5: m.R5}
		if m.Drapeaux&lecture.CalloutPositionLue != 0 {
			ping.X, ping.Y, ping.Z, ping.HasPosition = m.X, m.Y, m.Z, true
			c.st.WithPosition++
		}
		if m.Drapeaux&lecture.CalloutRef0 != 0 {
			ping.Ref0, ping.HasRef0 = types.LifeKey{Slot: uint32(m.Ref[0]), Gen: uint32(m.RefGen[0])}, true
			c.st.WithRef0++
		}
		if m.Drapeaux&lecture.CalloutRef1 != 0 {
			ping.Ref1, ping.HasRef1 = types.LifeKey{Slot: uint32(m.Ref[1]), Gen: uint32(m.RefGen[1])}, true
			c.st.WithRef1++
		}
		if m.Drapeaux&lecture.CalloutRef2 != 0 {
			ping.Ref2, ping.HasRef2 = types.LifeKey{Slot: uint32(m.Ref[2]), Gen: uint32(m.RefGen[2])}, true
			c.st.WithRef2++
		}
		ping.List1 = calloutRefsPubliques(m.List1)
		ping.List2 = calloutRefsPubliques(m.List2)
		c.out = append(c.out, ping)
	}
}

// THE PINGS AS GAME EVENTS. LOCAL-CHANGE (infinite-theater-3d), 2026-11-27. No film of the 43
// stored here carries a genre-120 request (f5454b2a, 36 callout assists: every view A read to its
// terminator, genre 120 never listed). A ping is written as two `PlayerGameEventSmall` (genre 82)
// in one packet, each sent to the pinger and again to each teammate:
//   - the feed line: text [pingTexteEnnemi] ("<pinger> Enemy at <location>", one enemy),
//     [pingTexteEnnemis] ("<pinger> <n> Enemies at <location>") or [pingTexteLieu] (the location
//     line), slots: sub-type 1 the pinger's participant index, sub-type 4 the number of enemies on
//     the several-enemy line, sub-type 3 the location's string id;
//   - the marker: properties [pingProprieteProprietaire] (tag 6) and [pingProprietePosition]
//     (the pinged spot, a level-0x10 position).
//
// CONFIRMED on f5454b2a: 110 feed lines to their pingers and 330 to teammates (one per teammate,
// team of four), each with a marker at the same instant to the same recipient. The words of the
// three text ids are CONFIRMED from the game's string table (Library `awareness.md` 2.2, corrected
// 2026-12-24: until then this file called the one-enemy line the location line). The location
// line's layout is CONFIRMED on f5454b2a (38 lines to their pingers): event type 400 (the enemy
// lines are 372), sub-type 1 the pinger, sub-type 3 the place, no sub-type 4. The one-enemy text
// also occurs as type 373 with a sub-type 4 slot on copies not sent to the pinger (24 lines),
// which are not pings here. A line with no marker is still a ping (no position). The no-place
// variants (`8c756e20` one enemy, `52c8978a` several) occur in no stored film read here and are
// not accepted.
const (
	pingTexteEnnemi           uint32 = 0xfa73402f // callout_message_enemy_player, "Enemy at %s"
	pingTexteEnnemis          uint32 = 0x34078605 // callout_message_enemies_player, "%i Enemies at %s"
	pingTexteLieu             uint32 = 0x5752b16e // callout_message_location_player
	pingProprieteProprietaire uint32 = 0x436d4d78
	pingProprietePosition     uint32 = 0x907156d5
)

// EnemiesOfPingLine says how many enemies a ping's feed line names, from its text id: 1 for the
// one-enemy line, the sub-type 4 slot for the several-enemy line (2 when it was not read), 0 for
// the location line or any other text.
func EnemiesOfPingLine(p types.PlayerCallout) int {
	switch p.Text {
	case pingTexteEnnemi:
		return 1
	case pingTexteEnnemis:
		if p.HasKind && p.Kind >= 2 && p.Kind <= ParticipantsDuFil {
			return int(p.Kind) //nolint:gosec // bounded above
		}
		return 2
	}
	return 0
}

// Text slot sub-types of a ping's feed line.
const (
	pingSlotJoueur = 1
	pingSlotLieu   = 3
	pingSlotGenre  = 4
)

// pingsDesEvenements reads the pings of one packet's game events: each feed line sent to its own
// pinger (one per ping), with that recipient's marker of the same packet, in order.
func (c *canalDesPings) pingsDesEvenements(p *lecture.Paquet) {
	used := 0
	for _, e := range p.VueA.Evenements {
		ping, ok := ligneDePing(e)
		if !ok {
			continue
		}
		c.st.Events++
		for i := used; i < len(p.VueA.Evenements); i++ {
			m := p.VueA.Evenements[i]
			if m.Destinataires != e.Destinataires {
				continue
			}
			if x, y, z, ok := positionDeMarqueur(m); ok {
				ping.X, ping.Y, ping.Z, ping.HasPosition = x, y, z, true
				c.st.WithPosition++
				used = i + 1
				break
			}
		}
		ping.TimestampUS = p.TS
		c.out = append(c.out, ping)
	}
}

// ligneDePing reads a game event as a ping's feed line sent to its own pinger; false for any other
// event (another text, including the two no-place variants, a copy sent to a teammate, a malformed
// slot list).
func ligneDePing(e lecture.EvenementCourt) (types.PlayerCallout, bool) {
	// No event type is checked: the location line is type 400 where the enemy lines are 372.
	if !e.TextePresent || (e.Texte != pingTexteLieu && e.Texte != pingTexteEnnemi && e.Texte != pingTexteEnnemis) {
		return types.PlayerCallout{}, false
	}
	// Enemy: one enemy or several (EnemiesOfPingLine reads the count from the text id).
	ping := types.PlayerCallout{FromEvent: true, Pinger: -1, Enemy: e.Texte != pingTexteLieu, Text: e.Texte}
	for _, en := range e.Entrees {
		if !en.AValeur {
			continue
		}
		switch en.SousType {
		case pingSlotJoueur:
			ping.Pinger = int(en.Valeur) //nolint:gosec // participant index R(5)
		case pingSlotLieu:
			ping.Location, ping.HasLocation = uint32(en.Valeur), true //nolint:gosec // string id R(32)
		case pingSlotGenre:
			ping.Kind, ping.HasKind = en.Valeur, true
		}
	}
	if ping.Pinger < 0 || ping.Pinger >= ParticipantsDuFil {
		return types.PlayerCallout{}, false
	}
	if !DestineA(lecture.EvenementDeFil{Destinataires: e.Destinataires}, ping.Pinger) {
		return types.PlayerCallout{}, false
	}
	return ping, true
}

// positionDeMarqueur reads a ping marker event's pinged spot; false for any other event.
func positionDeMarqueur(e lecture.EvenementCourt) (x, y, z float32, ok bool) {
	proprietaire := false
	for _, pr := range e.Proprietes {
		switch {
		case pr.Nom == pingProprieteProprietaire:
			proprietaire = true
		case pr.Nom == pingProprietePosition && pr.Position:
			x, y, z, ok = pr.X, pr.Y, pr.Z, true
		}
	}
	return x, y, z, ok && proprietaire
}

// calloutRefsPubliques traduit les entrees de liste de la grammaire (lecture.CalloutRef) en leur
// forme de contrat (types.CalloutRef) ; nil reste nil (pas de liste a publier).
func calloutRefsPubliques(in []lecture.CalloutRef) []types.CalloutRef {
	if len(in) == 0 {
		return nil
	}
	out := make([]types.CalloutRef, len(in))
	for i, r := range in {
		out[i] = types.CalloutRef{Index: r.Index, Gen: r.Gen}
	}
	return out
}

func (c *canalDesPings) Clore(BilanDeMarche) { trierLesPings(c.out) }

// trierLesPings range les pings dans un ordre TOTAL : instant, puis l ordre du film pour les ex
// aequo restants (meme principe que trierLesDetonations, detonations.go).
func trierLesPings(out []types.PlayerCallout) {
	slices.SortStableFunc(out, func(a, b types.PlayerCallout) int {
		return cmp.Compare(a.TimestampUS, b.TimestampUS)
	})
}
