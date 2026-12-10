// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package audiomix

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"os"
	"sort"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/wwise"
)

// Options says where the game is and where the manifest goes.
type Options struct {
	// GameRoot is the deploy root; Module a module whose search path holds the game's banks (the
	// same module the foot step and reload extractions read).
	GameRoot string
	Module   string
	OutDir   string
}

// Result is a build's manifest.
type Result struct {
	Manifest *Manifest
}

// ErrNoInitBank is returned when no bank of the module index carries an STMG chunk.
var ErrNoInitBank = errors.New("audiomix: no init bank (no bank with an STMG chunk)")

func rtpcParamName(p int) string { return wwise.RTPCParamName(p) }

// Build reads the init bank (the bank with the STMG chunk) and writes the mix manifest.
func Build(ctx context.Context, opts Options) (*Result, error) {
	if err := os.MkdirAll(opts.OutDir, 0o755); err != nil {
		return nil, err
	}
	paths, err := himap.GeometrySearchPathMonde(opts.GameRoot, opts.Module)
	if err != nil {
		return nil, fmt.Errorf("audiomix: %w", err)
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		return nil, fmt.Errorf("audiomix: %w", err)
	}
	defer func() {
		if err := ix.Close(); err != nil {
			slog.WarnContext(ctx, "audiomix: closing module index", "err", err)
		}
	}()
	bank, others, err := initBank(ix)
	if err != nil {
		return nil, err
	}
	m, err := FromBank(bank, others...)
	if err != nil {
		return nil, err
	}
	if err := writeManifest(opts.OutDir, m); err != nil {
		return nil, err
	}
	slog.InfoContext(ctx, "audio mix extracted", "buses", len(m.Buses), "params", len(m.Params))
	return &Result{Manifest: m}, nil
}

// bankSource is the module index the build reads bank tags from.
type bankSource interface {
	Extract(id uint32) ([]byte, error)
	EntreesDuGroupe(group string) []uint32
}

// initBank finds the init bank (the one bank of the game with an STMG chunk) and the other banks
// that hold buses of their own (a map's zone reverb aux buses live outside the init bank).
func initBank(ix bankSource) (*wwise.Bank, []*wwise.Bank, error) {
	var init *wwise.Bank
	var others []*wwise.Bank
	for _, tag := range ix.EntreesDuGroupe(announcer.GroupBank) {
		raw, err := ix.Extract(tag)
		if err != nil {
			continue
		}
		at := wwise.IndexBKHD(raw)
		if at < 0 {
			continue
		}
		b, err := wwise.ParseBank(raw[at:])
		if err != nil {
			continue
		}
		if b.STMG != nil && init == nil {
			init = b
			continue
		}
		if len(b.ByType[wwise.HircBus])+len(b.ByType[wwise.HircAuxBus]) > 0 {
			others = append(others, b)
		}
	}
	if init == nil {
		return nil, nil, ErrNoInitBank
	}
	return init, others, nil
}

// FromBank builds the manifest from a parsed init bank, plus the buses of other banks the init
// bank does not hold (each read at its own bank's version; the init bank's copy wins).
func FromBank(bank *wwise.Bank, others ...*wwise.Bank) (*Manifest, error) {
	params, err := wwise.ParseSTMG(bank.STMG)
	if err != nil {
		return nil, fmt.Errorf("audiomix: %w", err)
	}
	defaults := map[uint32]float32{}
	for _, p := range params {
		defaults[p.ID] = p.Default
	}
	m := &Manifest{Version: ManifestVersion, Buses: []Bus{}}
	names := map[uint32]string{}
	for _, s := range Settings {
		id := wwise.NameID(s.Param)
		names[id] = s.Param
		d, ok := defaults[id]
		m.Params = append(m.Params, Param{Name: s.Param, ID: hex(id), Setting: s.Key, Default: round6(float64(d)), HasDefault: ok})
	}
	buses, err := bank.Buses()
	if err != nil {
		return nil, fmt.Errorf("audiomix: %w", err)
	}
	have := map[uint32]bool{}
	for _, b := range buses {
		have[b.ID] = true
	}
	for _, o := range others {
		more, err := o.Buses()
		if err != nil {
			slog.Warn("audiomix: buses of a bank skipped", "bank", hex(o.ID), "err", err)
			continue
		}
		for _, b := range more {
			if !have[b.ID] {
				have[b.ID] = true
				buses = append(buses, b)
			}
		}
	}
	sort.Slice(buses, func(i, j int) bool { return buses[i].ID < buses[j].ID })
	all := append([]*wwise.Bank{bank}, others...)
	for _, b := range buses {
		out := Bus{ID: hex(b.ID), VolumeDB: round6(b.VolumeDB()), IsMaster: b.Parent == 0, Aux: b.Type == wwise.HircAuxBus}
		if b.Parent != 0 {
			out.Parent = hex(b.Parent)
		}
		for _, fx := range b.FX {
			e := FX{Index: int(fx.Index), ID: hex(fx.FX)}
			for _, bk := range append([]*wwise.Bank{bank}, others...) {
				if p, ok := bk.FXPlugin(fx.FX); ok {
					e.Plugin = hex(p)
					break
				}
			}
			out.FX = append(out.FX, e)
		}
		for _, r := range b.RTPCs {
			name, ok := names[r.ID]
			if !ok || r.Type != 0 {
				continue
			}
			bd := Binding{Param: name, ParamID: hex(r.ID), Property: propertyName(r.Param), PropertyID: r.Param, Scaling: r.Scaling, Accum: r.Accum, Points: [][3]float64{}}
			for _, p := range r.Points {
				bd.Points = append(bd.Points, [3]float64{round6(float64(p.X)), round6(float64(p.Y)), float64(p.Interp)})
			}
			out.RTPCs = append(out.RTPCs, bd)
		}
		out.States = busStates(all, b)
		m.Buses = append(m.Buses, out)
	}
	return m, nil
}

func hex(id uint32) string { return fmt.Sprintf("%08x", id) }

func round6(v float64) float64 { return math.Round(v*1e6) / 1e6 }

// busStates resolves a bus's state chunk against the first bank that holds its State objects.
func busStates(banks []*wwise.Bank, b wwise.Bus) []State {
	var out []State
	for _, bk := range banks {
		offs := bk.BusStates(b)
		if len(offs) == 0 {
			continue
		}
		for _, o := range offs {
			out = append(out, State{Group: hex(o.Group), State: hex(o.State), Property: wwise.StateParamName(o.Param), PropertyID: o.Param, Value: round6(float64(o.Value))})
		}
		return out
	}
	return out
}
