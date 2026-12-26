// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// Package soundtags follows a `snd!` tag to the media its events play. A sound tag names two
// Wwise events, each with its bank: the event at +0x14 of the tag data (bank tag at +0x2c) and
// the one at +0x18 (bank tag at +0x48). Measured on the installed game: where a weapon's sound
// has both, the media of the first are mono and those of the second stereo, and some sounds have
// only the second. The first is the third-person event (a positioned voice, what the game plays
// for a player other than the camera's own first-person view); the second is the first-person
// one. The replay hears every player from outside, so it reads the first.
//
// The package is shared by the sound extractions that need it (internal/reloadsounds,
// internal/footstepsounds): the same tag layout, the same banks, the same streamed media.
package soundtags

import (
	"encoding/binary"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/wwise"
)

const (
	// ThirdPersonEventOff is the offset of the third-person event in the tag data.
	ThirdPersonEventOff = 0x14
	// ThirdPersonBankOff is the offset of that event's bank tag in the tag data.
	ThirdPersonBankOff = 0x2c
	// FirstPersonEventOff, FirstPersonBankOff: the first-person event and its bank tag.
	FirstPersonEventOff = 0x18
	FirstPersonBankOff  = 0x48
	// LoopEventOff, LoopBankOff: a looping sound tag's (`lsnd`) third-person play event and its
	// bank tag (the stop event sits at +0x14). LoopFirstPersonEventOff, LoopFirstPersonBankOff:
	// its first-person play event and bank (the stop at +0x1c). Measured on the Shock Rifle's
	// fire loop (7da2a96a, 2026-11-20): +0x10 plays its two near/mid/far shot layers, +0x14 stops
	// them, +0x18 plays the shooter's layers, +0x1c stops those and plays the tail.
	LoopEventOff = 0x10
	LoopBankOff  = 0x28
	// LoopStopEventOff is a looping sound tag's third-person STOP event (same tag, same bank as
	// LoopEventOff/LoopBankOff): the Stop action it posts ends the Start event's held containers
	// and, on weapons shaped like a held beam (CONFIRMED on the Sentinel Beam's fire lsnd,
	// `3c7399ee`, 2026-12-07: Start event `182599fc` at +0x10, Stop event `cc3f1af2` at +0x14),
	// also plays a one-shot tail of its own.
	LoopStopEventOff        = 0x14
	LoopFirstPersonEventOff = 0x18
	LoopFirstPersonBankOff  = 0x44
	// LoopFirstPersonStopEventOff is the shooter's stop event, in the first-person bank.
	LoopFirstPersonStopEventOff = 0x1c
	// MaxRadiusOff is the offset, in a one-shot sound tag's (`snd!`) data, of its maximum radius:
	// the farthest a listener can be from the emitter and still hear it, in world units (0 = no
	// cap). Do NOT read it on a looping sound tag (`lsnd`), which is laid out differently.
	MaxRadiusOff = 0x1c
)

// TagSource is the module index the build reads tags from (himap.ModuleIndex).
type TagSource interface {
	Extract(id uint32) ([]byte, error)
}

// BankLister is a TagSource that can list a module group's tags; himap.ModuleIndex is one. A
// Media given a BankLister can resolve a media against every bank of the game (the pool below).
type BankLister interface {
	TagSource
	EntreesDuGroupe(group string) []uint32
}

// Event returns the third-person event of a sound tag and the tag of its bank; false when the
// sound has no third-person event.
func Event(t *announcer.Tag) (event, bank uint32, ok bool) {
	return eventAt(t, ThirdPersonEventOff, ThirdPersonBankOff)
}

// FirstPersonEvent returns the first-person event of a sound tag (what the camera's own player
// hears) and the tag of its bank; false when the sound has none.
func FirstPersonEvent(t *announcer.Tag) (event, bank uint32, ok bool) {
	return eventAt(t, FirstPersonEventOff, FirstPersonBankOff)
}

// FirstPersonEventID returns a one-shot sound tag's "SFX Player Event Name" (+0x18) as stored,
// whether or not the tag names a bank of its own for it (+0x48): a tag without that bank defines
// the player event in its main bank (the BR75's tails: player event e33301cc in bank 405b8c4f,
// `libtool sound bad15ebd`). 0 when the field is absent or empty.
func FirstPersonEventID(t *announcer.Tag) uint32 {
	data := t.TagData()
	if len(data) < FirstPersonEventOff+4 {
		return 0
	}
	return binary.LittleEndian.Uint32(data[FirstPersonEventOff:])
}

// LoopEvent returns the third-person play event of a looping sound tag (`lsnd`) and the tag of
// its bank; false when it has none.
func LoopEvent(t *announcer.Tag) (event, bank uint32, ok bool) {
	return eventAt(t, LoopEventOff, LoopBankOff)
}

// LoopFirstPersonEvent returns the first-person play event of a looping sound tag and the tag
// of its bank; false when it has none.
func LoopFirstPersonEvent(t *announcer.Tag) (event, bank uint32, ok bool) {
	return eventAt(t, LoopFirstPersonEventOff, LoopFirstPersonBankOff)
}

// LoopStopEvent returns the third-person STOP event of a looping sound tag (`lsnd`) and the tag
// of its bank (the same bank as LoopEvent); false when it has none.
func LoopStopEvent(t *announcer.Tag) (event, bank uint32, ok bool) {
	return eventAt(t, LoopStopEventOff, LoopBankOff)
}

// LoopFirstPersonStopEvent returns the first-person STOP event of a looping sound tag (`lsnd`) and
// the tag of its bank (the same bank as LoopFirstPersonEvent); false when it has none.
func LoopFirstPersonStopEvent(t *announcer.Tag) (event, bank uint32, ok bool) {
	return eventAt(t, LoopFirstPersonStopEventOff, LoopFirstPersonBankOff)
}

// eventAt reads the event at evOff of the tag data and its bank tag at bankOff, the bank one of
// the tag's dependencies.
func eventAt(t *announcer.Tag, evOff, bankOff int) (event, bank uint32, ok bool) {
	data := t.TagData()
	if len(data) < bankOff+4 {
		return 0, 0, false
	}
	event = binary.LittleEndian.Uint32(data[evOff:])
	bank = binary.LittleEndian.Uint32(data[bankOff:])
	for _, d := range t.Deps {
		if d.Group == announcer.GroupBank && d.GlobalID == bank {
			return event, bank, event != 0
		}
	}
	return 0, 0, false
}

// MaxRadius returns a one-shot sound tag's (`snd!`) maximum radius (+0x1c): the farthest a
// listener can be from the emitter and still hear it, in world units. False when the field is
// absent (the tag data is too short), not finite, or negative; 0 reads as true and means "no
// cap" in the game data. Do NOT call this on a looping sound tag (`lsnd`); check b.loops first.
func MaxRadius(t *announcer.Tag) (float32, bool) {
	data := t.TagData()
	if len(data) < MaxRadiusOff+4 {
		return 0, false
	}
	v := math.Float32frombits(binary.LittleEndian.Uint32(data[MaxRadiusOff:]))
	if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) || v < 0 {
		return 0, false
	}
	return v, true
}

// LoopMaxRadiusOff is the offset, in a looping sound tag's (`lsnd`) data, of its own maximum radius
// in world units. CONFIRMED by the Library (2026-12-25): 20 on the SPNKr rocket's two flight loops
// (73d08a7c, 7fef284d), 15 on the Plasma Grenade's (f6b7cc8d), each the end of its falloff curve.
const LoopMaxRadiusOff = 0x58

// LoopMaxRadius reads a looping sound tag's maximum radius (LoopMaxRadiusOff); false when the data
// is too short or the value is not a finite non-negative number.
func LoopMaxRadius(t *announcer.Tag) (float32, bool) {
	data := t.TagData()
	if len(data) < LoopMaxRadiusOff+4 {
		return 0, false
	}
	v := math.Float32frombits(binary.LittleEndian.Uint32(data[LoopMaxRadiusOff:]))
	if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) || v < 0 {
		return 0, false
	}
	return v, true
}

// Media reads banks from the tags on demand and the streamed media from the game's SFX file
// packages, opened the first time a media is not embedded in its bank.
type Media struct {
	tags   TagSource
	lister BankLister
	sfxDir string
	banks  map[uint32]*wwise.Bank
	// akd holds the `akd ` gains of every media Bytes returned (NormalizeDB).
	akd      wwise.AKDs
	streamed map[uint64]streamRef
	pool     map[uint32]uint32 // media id -> the tag of the bank that embeds it
	objPool  map[uint32]uint32 // HIRC object id -> the tag of the bank that has it
	attens   map[uint32]wwise.Attenuation
}

type streamRef struct {
	pack  *wwise.Package
	entry wwise.PackageEntry
}

// NewMedia reads the media whose banks come from tags and whose streams live in the SFX packages
// of the deploy root's sound folder.
func NewMedia(tags TagSource, deployRoot string) *Media {
	m := &Media{tags: tags, sfxDir: filepath.Join(announcer.SoundRoot(deployRoot), "SFX"), banks: map[uint32]*wwise.Bank{}}
	if l, ok := tags.(BankLister); ok {
		m.lister = l
	}
	return m
}

// Bank returns the parsed bank of a bank tag.
func (m *Media) Bank(tag uint32) (*wwise.Bank, error) {
	if b, ok := m.banks[tag]; ok {
		return b, nil
	}
	raw, err := m.tags.Extract(tag)
	if err != nil {
		return nil, fmt.Errorf("soundtags: bank %08x: %w", tag, err)
	}
	at := wwise.IndexBKHD(raw)
	if at < 0 {
		return nil, fmt.Errorf("soundtags: bank %08x has no BKHD", tag)
	}
	b, err := wwise.ParseBank(raw[at:])
	if err != nil {
		return nil, fmt.Errorf("soundtags: bank %08x: %w", tag, err)
	}
	b.SetBusLookup(m.BusObject)
	m.banks[tag] = b
	return b, nil
}

// BusObject finds a bus in the bank of the game that holds it (the buses live in the init bank,
// not in the banks of the sounds routed through them); a wwise.BusLookup.
func (m *Media) BusObject(id uint32) (wwise.HircObject, bool) {
	if m.lister == nil {
		return wwise.HircObject{}, false
	}
	m.ensurePools()
	owner, ok := m.objPool[id]
	if !ok {
		return wwise.HircObject{}, false
	}
	owned, err := m.Bank(owner)
	if err != nil {
		return wwise.HircObject{}, false
	}
	o, ok := owned.Objects[id]
	return o, ok
}

// Bytes returns a media's bytes: embedded in its bank, else streamed from an SFX package, else
// embedded in another bank of the game. An event's media can span banks: the event's own bank
// embeds the first of them, and the rest live in a bank the game loads alongside it (measured on
// the foot step sounds, one shared bank per character). The Wwise runtime resolves media ids
// against the pool of every loaded bank, and so does the pool: on a first miss, the media id of
// every bank tag of the game is indexed, and the owning bank is read on demand (cached in
// m.banks). The media's `akd ` gains are noted for NormalizeDB.
func (m *Media) Bytes(b *wwise.Bank, id uint32) ([]byte, error) {
	raw, err := m.bytes(b, id)
	if err == nil {
		m.akd.Note(id, raw)
	}
	return raw, err
}

// NormalizeDB is the dB the game's loudness normalization gives a media played through mix's
// node chain (wwise.AKDs.NormalizeDB over the media's `akd ` chunk); 0 when the media has no
// chunk or Bytes never returned it. Every family that extracts through Bytes folds it into its
// take's gainDb (wwise.MediaMix.LevelDB).
func (m *Media) NormalizeDB(mix wwise.MediaMix, id uint32) float64 {
	return m.akd.NormalizeDB(mix, id)
}

// bytes is Bytes without the akd note.
func (m *Media) bytes(b *wwise.Bank, id uint32) ([]byte, error) {
	raw, embedded := b.Embedded[id]
	// A bank can embed only the start of a streamed media (Wwise prefetch): its RIFF header
	// announces more bytes than the bank holds, and the whole media is in a package (measured on
	// the weapon shots, 2026-11-19).
	if embedded && !prefetched(raw) {
		return raw, nil
	}
	if m.streamed == nil {
		if err := m.openPackages(); err != nil {
			return nil, err
		}
	}
	if r, ok := m.streamed[uint64(id)]; ok {
		return r.pack.ReadEntry(r.entry)
	}
	if embedded {
		return raw, nil
	}
	if m.lister != nil {
		m.ensurePools()
		if owner, ok := m.pool[id]; ok {
			owned, err := m.Bank(owner)
			if err != nil {
				return nil, err
			}
			if raw, ok := owned.Embedded[id]; ok {
				return raw, nil
			}
		}
	}
	return nil, fmt.Errorf("soundtags: media %d is in no bank and no package", id)
}

// prefetched reports whether a RIFF media is cut short of the size its header announces.
func prefetched(raw []byte) bool {
	if len(raw) < 8 || string(raw[:4]) != "RIFF" {
		return false
	}
	return int(binary.LittleEndian.Uint32(raw[4:]))+8 > len(raw)
}

// ensurePools indexes, the first time they are needed, the media id and the HIRC object id of
// every bank tag of the game; a bank that fails to read is skipped (its ids are simply unowned).
func (m *Media) ensurePools() {
	if m.pool != nil || m.lister == nil {
		return
	}
	m.pool = map[uint32]uint32{}
	m.objPool = map[uint32]uint32{}
	for _, tag := range m.lister.EntreesDuGroupe(announcer.GroupBank) {
		raw, err := m.tags.Extract(tag)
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
		for id := range b.Embedded {
			if _, dup := m.pool[id]; !dup {
				m.pool[id] = tag
			}
		}
		for id := range b.Objects {
			if _, dup := m.objPool[id]; !dup {
				m.objPool[id] = tag
			}
		}
	}
}

// EventMedia returns the media ids an event plays. An event's Play actions can target containers
// that live in a bank the runtime loads alongside the event's own (measured on the foot step
// sounds: every take of a movement sound sits in a bank of its own); the banks that own the
// targets are linked into the event's bank through the game's bank pool, and the walk follows.
func (m *Media) EventMedia(b *wwise.Bank, event uint32) []uint32 {
	m.resolveEvent(b, event)
	return b.EventMedia(event)
}

// EventTargetTypes is EventTargetTypes of the event's bank, with the same cross-bank link.
func (m *Media) EventTargetTypes(b *wwise.Bank, event uint32) []byte {
	m.resolveEvent(b, event)
	return b.EventTargetTypes(event)
}

// Falloff is the part of a Wwise attenuation the viewer applies: the dry volume by distance to
// the listener, in the game's distance units. Each point is (distance, value, interpolation to
// the next point), the value being linear amplitude minus one (0 is 0 dB, -1 silence) and the
// interpolation Wwise's curve shape (wwise.CurvePoint).
type Falloff struct {
	Volume [][3]float64 `json:"volume"`
	// HighPass and LowPass are the attenuation's high-pass and low-pass curves by distance, in the
	// same point form, the value Wwise's filter amount (0 none to 100); absent when the attenuation
	// has none. Only FalloffWithFiltersOf fills them (the event sounds' layers, eventsounds
	// version 23): the foot step and shot manifests keep their volume-only falloffs.
	HighPass [][3]float64 `json:"highPass,omitempty"`
	LowPass  [][3]float64 `json:"lowPass,omitempty"`
	// VolumeScaling is the dry curve's scaling when it is not wwise.ScalingDB: 0 stores dB,
	// interpolated in dB, then 10^(y/20) (Library wwise-runtime-math.md section 6, exe loader
	// 0x1419e3618). Absent for scaling 2 (linear gain minus one).
	VolumeScaling *int `json:"volumeScaling,omitempty"`
	// GameAux is the attenuation's game-defined aux send curve (the zone reverb send by distance,
	// same point form, evaluated like the dry curve), and GameAuxScaling its scaling when not 2.
	// Absent when the attenuation drives no game aux curve: the send is then not attenuated (1.0).
	GameAux        [][3]float64 `json:"gameAux,omitempty"`
	GameAuxScaling *int         `json:"gameAuxScaling,omitempty"`
}

// volumeCurve reads one of an attenuation's volume-type curves (dry, game aux): its points and its
// scaling when not 2. Only scalings 0 and 2 are volume laws the exe's loader converts.
func volumeCurve(a wwise.Attenuation, p int) ([][3]float64, *int, bool) {
	c, ok := a.Curve(p)
	if !ok || len(c.Points) == 0 || (c.Scaling != wwise.ScalingDB && c.Scaling != wwise.ScalingNone) {
		return nil, nil, false
	}
	var sc *int
	if c.Scaling != wwise.ScalingDB {
		v := int(c.Scaling)
		sc = &v
	}
	return pointsOf(c), sc, true
}

// FalloffOf returns the falloff of an attenuation, its game aux send curve included; false when it
// has no dry volume curve.
func FalloffOf(a wwise.Attenuation) (Falloff, bool) {
	vol, sc, ok := volumeCurve(a, wwise.AttenVolumeDry)
	if !ok {
		return Falloff{}, false
	}
	f := Falloff{Volume: vol, VolumeScaling: sc}
	if aux, asc, ok := volumeCurve(a, wwise.AttenAuxGame); ok {
		f.GameAux, f.GameAuxScaling = aux, asc
	}
	return f, true
}

// FalloffWithFiltersOf is FalloffOf plus the attenuation's high-pass and low-pass curves.
func FalloffWithFiltersOf(a wwise.Attenuation) (Falloff, bool) {
	f, ok := FalloffOf(a)
	if !ok {
		return f, false
	}
	if c, ok := a.Curve(wwise.AttenHighPass); ok && len(c.Points) > 0 {
		f.HighPass = pointsOf(c)
	}
	if c, ok := a.Curve(wwise.AttenLowPass); ok && len(c.Points) > 0 {
		f.LowPass = pointsOf(c)
	}
	return f, true
}

// pointsOf writes a curve's points as (distance, value, interpolation) triples.
func pointsOf(c wwise.Curve) [][3]float64 {
	out := make([][3]float64, len(c.Points))
	for i, p := range c.Points {
		out[i] = [3]float64{round6(float64(p.Distance)), round6(float64(p.Value)), float64(p.Interp)}
	}
	return out
}

// round6 keeps six decimals, so a float32 read back as float64 writes short JSON.
func round6(v float64) float64 { return math.Round(v*1e6) / 1e6 }

// EventLayers is EventLayers of the event's bank, with the same cross-bank link.
func (m *Media) EventLayers(b *wwise.Bank, event uint32) [][]uint32 {
	m.resolveEvent(b, event)
	return b.EventLayers(event)
}

// EventLayersTimed is EventLayersTimed of the event's bank, with the same cross-bank link.
func (m *Media) EventLayersTimed(b *wwise.Bank, event uint32) ([][]uint32, []int) {
	m.resolveEvent(b, event)
	return b.EventLayersTimed(event)
}

// EventLayersSpaced is EventLayersSpaced of the event's bank, with the same cross-bank link.
func (m *Media) EventLayersSpaced(b *wwise.Bank, event uint32) ([][]uint32, []int, []*wwise.SpaceSwitch) {
	m.resolveEvent(b, event)
	return b.EventLayersSpaced(event)
}

// EventLayerNodes is EventLayerNodes of the event's bank, with the same cross-bank link.
func (m *Media) EventLayerNodes(b *wwise.Bank, event uint32) ([][]uint32, []int, []*wwise.SpaceSwitch, []uint32) {
	m.resolveEvent(b, event)
	return b.EventLayerNodes(event)
}

// EventMediaMix is EventMediaMix of the event's bank, with the same cross-bank link.
func (m *Media) EventMediaMix(b *wwise.Bank, event uint32) map[uint32]wwise.MediaMix {
	m.resolveEvent(b, event)
	return b.EventMediaMix(event)
}

// Attenuation returns the attenuation id, read from bank b's objects or, failing that, from the
// bank of the game that has it (the shared attenuations live in a bank of their own).
func (m *Media) Attenuation(b *wwise.Bank, id uint32) (wwise.Attenuation, bool) {
	if a, ok := m.attens[id]; ok {
		return a, true
	}
	o, ok := b.Objects[id]
	if !ok && m.lister != nil {
		m.ensurePools()
		if owner, found := m.objPool[id]; found {
			if owned, err := m.Bank(owner); err == nil {
				o, ok = owned.Objects[id]
			}
		}
	}
	if !ok {
		return wwise.Attenuation{}, false
	}
	a, err := wwise.ParseAttenuation(o)
	if err != nil {
		return wwise.Attenuation{}, false
	}
	if m.attens == nil {
		m.attens = map[uint32]wwise.Attenuation{}
	}
	m.attens[id] = a
	return a, true
}

// resolveEvent links the banks that own an event's Play targets into the event's bank. Idempotent:
// the banks are cached and LinkObjects keeps the union.
func (m *Media) resolveEvent(b *wwise.Bank, event uint32) {
	if m.lister == nil {
		return
	}
	m.ensurePools()
	for _, target := range b.PlayTargets(event) {
		owner, ok := m.objPool[target]
		if !ok {
			continue
		}
		owned, err := m.Bank(owner)
		if err != nil {
			continue
		}
		b.LinkObjects(owned.Objects)
	}
}

// openPackages indexes the media of every SFX file package.
func (m *Media) openPackages() error {
	entries, err := os.ReadDir(m.sfxDir)
	if err != nil {
		return fmt.Errorf("soundtags: %w", err)
	}
	m.streamed = map[uint64]streamRef{}
	for _, e := range entries {
		if e.IsDir() || !strings.EqualFold(filepath.Ext(e.Name()), ".pck") {
			continue
		}
		p, err := wwise.ReadPackageFile(filepath.Join(m.sfxDir, e.Name()))
		if err != nil {
			return err
		}
		for _, pe := range p.Entries {
			if _, dup := m.streamed[pe.ID]; !dup && pe.Table != wwise.TableBanks {
				m.streamed[pe.ID] = streamRef{p, pe}
			}
		}
	}
	return nil
}
