// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package firstperson

// rig_memo.go: one first-person rig read per distinct (model, graph, weapon model) key,
// shared by the weapons that carry it. The rig read is the bulk of a weapon's build (the
// arms model and its skin, the weapon's model, the FP animation graph, its clips); weapons
// that name the same key carry the identical rig, so it is read once and every weapon
// encodes its own clone of it (the encode embeds the weapon's key and mutates the mesh's
// export state).

import (
	"sync"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// rigKey is the identity of a first-person rig: the weapon's FP model and animation graph,
// plus the identity of the weapon model it draws (the 3P render model in its default variant
// when the weapon tag references its own mode, the mode itself otherwise). The arms are one
// shared model (the Spartan's default armor), so two weapons carry the same rig only when
// they draw the same skeleton, triangles and clips — which they do exactly when all three
// fields agree (two weapons on the same mode and graph can still carry different weapon
// models: attachments, scopes).
type rigKey struct {
	mode   uint32
	graphe uint32
	modele himap.IdentiteModele
}

// cleModele is a comparable identity of a first-person rig's weapon model: the model id, the
// region permutations its default variant names, and the regions its sight forces. It is built
// from the himap.IdentiteModele the resolution returns (its unexported fields, copied into this
// type so the memo can keep a comparable map key).
type cleModele struct {
	id           uint32
	permutations [32]uint32
	// forcees: the sight's forced regions (weaponicons/sight_regions.go). Without it the Bandit Evo
	// (6acdc44d, Holopoint) and the M392 (2fb21c87) share one key, so both weapons got whichever
	// rig the parallel build reached first (2026-12-03: the schema 18 rebuild drew the M392 for
	// the Evo).
	forcees uint64
}

// cleModeleDuModele copies the comparable fields of a himap.IdentiteModele into a cleModele.
func cleModeleDuModele(m himap.IdentiteModele) cleModele {
	return cleModele{id: m.ID(), permutations: m.Permutations(), forcees: m.Forcees()}
}

// cle returns the comparable key the memo stores under: the rig's (mode, graphe, modele).
func (k rigKey) cle() cleFull {
	return cleFull{mode: k.mode, graphe: k.graphe, modele: cleModeleDuModele(k.modele)}
}

// cleFull is the comparable map key the memo stores under.
type cleFull struct {
	mode   uint32
	graphe uint32
	modele cleModele
}

// rigInFlight is one key's build: its result (or error) and the gate the other callers of
// the key wait on until the build is done.
type rigInFlight struct {
	rig  *himap.RigPremierePersonne
	err  error
	done chan struct{}
}

// rigMemo returns one built rig per key: the first caller to ask for a key builds it (and
// prepares it for export, PreparerExport, so the shared mesh is read-only for the encodes),
// the rest wait on that build and share the result. A failed build drops its entry, so the
// next caller retries.
type rigMemo struct {
	mu    sync.Mutex
	entry map[cleFull]*rigInFlight
}

// get returns the rig of key, building it with build when no caller is building it yet.
func (m *rigMemo) get(key rigKey, build func() (*himap.RigPremierePersonne, error)) (*himap.RigPremierePersonne, error) {
	k := key.cle()
	m.mu.Lock()
	e, ok := m.entry[k]
	if !ok {
		e = &rigInFlight{done: make(chan struct{})}
		m.entry[k] = e
	}
	m.mu.Unlock()
	if !ok {
		e.rig, e.err = build()
		if e.err == nil {
			e.rig.PreparerExport()
		}
		close(e.done)
		if e.err != nil {
			m.mu.Lock()
			if m.entry[k] == e {
				delete(m.entry, k)
			}
			m.mu.Unlock()
		}
	}
	<-e.done
	return e.rig, e.err
}
