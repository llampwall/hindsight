package grammar

// activations.go — LOCAL-CHANGE (infinite-theater-3d, 2026-12-16): the equipment activations
// (`biped_equipment_activation`, genre 30) of a film, each message view A reads, in film order.
//
// READ ONLY, no threshold, no filter: every genre 30 message a view-A list reads to is returned. A
// list that stops before one does not return it. Same pattern as [ScanPlayerCallouts] (pings.go).

import (
	"cmp"
	"slices"

	"github.com/JGtm/halo-infinite-film-decoder/internal/grammar/lecture"
	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// ScanEquipmentActivations reads the equipment activations of an ALREADY LOADED film, in the heads
// pass, sorted by instant.
func ScanEquipmentActivations(fc *FilmContext) ([]types.EquipmentActivation, types.EquipmentActivationStats) {
	c := &canalDesActivations{}
	distribuerLesTetesSeules(fc, []Canal{c})
	return c.out, c.st
}

// canalDesActivations collects each frame's genre 30 messages of view A.
type canalDesActivations struct {
	out []types.EquipmentActivation
	st  types.EquipmentActivationStats
}

func (*canalDesActivations) Interets() []Interet { return nil }

func (c *canalDesActivations) Tete(p *lecture.Paquet) {
	for _, g := range p.VueA.Genres {
		if g == GenreActivationDEquipement {
			c.st.Listed++
		}
	}
	c.st.Read += len(p.VueA.Activations)
	for _, m := range p.VueA.Activations {
		c.out = append(c.out, activationDuMessage(p.TS, m))
	}
}

func (c *canalDesActivations) Clore(BilanDeMarche) {
	slices.SortStableFunc(c.out, func(a, b types.EquipmentActivation) int {
		return cmp.Compare(a.TimestampUS, b.TimestampUS)
	})
}

// activationDuMessage turns a read genre 30 message into its published form: each reference as a
// life under its domain's base ([vieDeReference]), the payload raw.
func activationDuMessage(ts uint64, m lecture.MessageDActivation) types.EquipmentActivation {
	domaines, _ := descripteurDuGenre(GenreActivationDEquipement)
	out := types.EquipmentActivation{
		TimestampUS: ts,
		Handle:      m.Handle, HasHandle: m.HasHandle,
		Variant: m.Variant, Mode: m.Mode,
		Value10: m.Valeur10, Flag16: m.Drapeau16, Value17: m.Valeur17,
		Value0C: m.Valeur0C, Value15: m.Valeur15,
		HasTarget: m.Cible,
		PositionQ: m.Position, HasPosition: m.HasPosition,
	}
	for i := range out.Refs {
		if m.RefPresente&(1<<uint(i)) != 0 {
			out.Refs[i], out.HasRef[i] = vieDeReference(domaines[i], m.Ref[i], m.RefGen[i]), true
		}
	}
	return out
}
