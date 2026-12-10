// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// vehicle_shields.go — the energy-shield materials a vehicle model draws (the Shade Turret's shield
// plates, mat 80cf223c and cb5263ec on shdv fdae8e4d), read with the drop wall's shield reader
// (dropwall.go decodeShieldMaterial) and published in the vehicle GLB's extras as
// `shieldMaterials` (material id -> the drop wall's parameter set), so the view draws them with the
// shield program (dropWallMaterial3d.ts) instead of the generic non-opaque stand-in color the GLB
// writer gives every blended material (himap glb.go materiauGLTF).
package weapons

import (
	"context"
	"fmt"
	"log/slog"
	"sort"
	"sync"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// shieldBlendAdditive is the material blend add_src_times_srcalpha (9, the drop wall); the Shade's
// plates are blend 3, alpha_blend (CONFIRMED: libtool material cb5263ec -shader "blend 3"; the
// Library's blend enum, beam.go beamGenAlphaBlends index 3).
const shieldBlendAdditive = 9

// vehicleShields reads each shield material once across the parallel vehicle build. Every read
// holds mu: the texture writer's written set and the material index are not shared safely.
type vehicleShields struct {
	gameRoot, module, dir string
	a                     *himap.Arsenal

	mu    sync.Mutex
	idx   *himap.ModuleIndex
	err   error
	w     effectWriter
	cache map[uint32]*DropWall
}

func newVehicleShields(a *himap.Arsenal, gameRoot, module, dir string) *vehicleShields {
	return &vehicleShields{gameRoot: gameRoot, module: module, dir: dir, a: a,
		w: effectWriter{a: a, dir: dir, written: map[string]bool{}}, cache: map[uint32]*DropWall{}}
}

// close releases the material index, if one was opened.
func (s *vehicleShields) close(ctx context.Context) {
	if s.idx != nil {
		closeModuleIndex(ctx, s.idx)
	}
}

// forModel answers the model's shield materials keyed by 8-hex material id (nil when it has none).
// A shield material that cannot be read is logged and left to the stand-in, never guessed.
func (s *vehicleShields) forModel(ctx context.Context, m *himap.MaillageMonde) map[string]*DropWall {
	ids := make([]uint32, 0)
	for id, mat := range m.Materiaux {
		if _, ok := shieldLayouts[mat.Shader]; ok {
			ids = append(ids, id)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	out := map[string]*DropWall{}
	for _, id := range ids {
		if dw := s.read(ctx, id, int(m.Materiaux[id].Melange) == shieldBlendAdditive); dw != nil {
			out[fmt.Sprintf("%08x", id)] = dw
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func (s *vehicleShields) read(ctx context.Context, id uint32, additive bool) *DropWall {
	s.mu.Lock()
	defer s.mu.Unlock()
	if dw, ok := s.cache[id]; ok {
		return dw
	}
	dw, err := s.readLocked(ctx, id, additive)
	if err != nil {
		slog.WarnContext(ctx, "vehicle shield material unreadable", "mat", fmt.Sprintf("%08x", id), "err", err)
		dw = nil
	}
	s.cache[id] = dw
	return dw
}

func (s *vehicleShields) readLocked(ctx context.Context, id uint32, additive bool) (*DropWall, error) {
	if s.idx == nil && s.err == nil {
		paths, err := himap.CheminsMateriaux(s.gameRoot, s.module)
		if err == nil {
			s.idx, err = himap.NewModuleIndex(paths...)
		}
		s.err = err
	}
	if s.err != nil {
		return nil, fmt.Errorf("material index: %w", s.err)
	}
	tag, err := s.idx.Extract(id)
	if err != nil {
		return nil, err
	}
	raw, err := himap.LitMateriauBrut(id, tag)
	if err != nil {
		return nil, err
	}
	return decodeShieldMaterial(ctx, s.a, s.w, id, raw, additive)
}
