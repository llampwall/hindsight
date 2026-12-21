// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// sight.go — A WEAPON'S SCOPE, read from its sight (`west`), not its `weap` tag.
//
// The zoom the game applies and prints is the sight's (infinite-library docs/research/
// scope-zoom.md, commits b983a2c5 and dcb8ea0f, CONFIRMED by its TestScopeChain against the layout
// walk of all 55 west tags). The `weap` tag's own `magnification range` is not it: the player's
// Shock Rifle reads [1, 1] there, the S7 [4, 9] against its sight's 5x and 10x.
//
// The chain, field starts (a tag reference is 28 bytes: GlobalID at +0x8, group at +0x14):
//
//	weap root 0xb0 `frame` -> sofd
//	sofd root 0x28 `frame attachments[]` (records 0x20 bytes), record +0x0 -> sofa
//	sofa root 0x90 `grants` -> west (a sight entry is one whose grant is a `west`)
//	west root 0x26c `weapon zoom/zoom[]` (records 260 bytes): +0x0 magnification f32,
//	     +0x8 zoom transition time f32 (between levels);
//	     0x128 `sight flags` (bit 3 `hide weapon in ADS`),
//	     0x148 / 0x154 `ads transition in / out time` Base Value f32, 0x160 `weapon fov scale` f32,
//	     0x1b8 `sight 2D screen reference` -> cusc (the scope's overlay screen);
//	     0x44 `weapon attachment component/attachment object[]` (records 0x24 bytes): +0x0 object
//	     -> bloc (or scen), +0x1c weapon marker StringID, +0x20 attachment marker StringID: the
//	     objects the sight puts on the weapon (the Bandit Evo's Holopoint, the BR75's scope).
//
// Every reference is checked against the group it must name, so a moved field is an error, never
// a misread. A frame granting more than one sight is refused: which one the game uses is not
// established (the generic prop frame 5c8cd7e9 holds 1.2x and 1.4x).

package weaponicons

import (
	"encoding/binary"
	"fmt"
	"math"

	"github.com/JGtm/halo-infinite-map-images/library"
)

const (
	weapOffFrame        = 0xb0
	sofdOffAttachments  = 0x28
	sofdAttachStride    = 0x20
	sofaOffGrants       = 0x90
	westOffZoom         = 0x26c
	westZoomStride      = 260
	westZoomOffMag      = 0x0
	westZoomOffLevelSec = 0x8
	westOffSightFlags   = 0x128
	westFlagHideWeapon  = 1 << 3
	westOffAdsIn        = 0x148
	westOffAdsOut       = 0x154
	westOffFovScale     = 0x160
	westOffScreen       = 0x1b8
	// westOffAdsEnabled is "ads state enabled fraction" and westOffAdsCurve the "ads enabled to
	// complete" function's data reference, both read by the zoom divisor's ADS fraction 0x14049b808.
	westOffAdsEnabled = 0x188
	westOffAdsCurve   = 0x18c
	westOffAttachObj    = 0x44
	westAttachObjStride = 0x24
	westAttachOffWeapon = 0x1c
	westAttachOffOwn    = 0x20

	groupFrame  = "sofd"
	groupSofa   = "sofa"
	groupSight  = "west"
	groupScreen = "cusc"

	// maxAdsSeconds bounds a plausible zoom-in or zoom-out time; beyond it the read is refused.
	maxAdsSeconds = 5
)

// Sight is a weapon's scope as its sight declares it.
type Sight struct {
	// West is the sight tag's GlobalID.
	West uint32
	// Magnifications is each zoom level's magnification (index = level - 1).
	Magnifications []float64
	// LevelSeconds is each level's `zoom transition time` (index = level - 1): the time to reach it
	// from the level before; 0 when the sight sets none.
	LevelSeconds []float64
	// AdsInSeconds and AdsOutSeconds are the zoom-in and zoom-out times.
	AdsInSeconds  float64
	AdsOutSeconds float64
	// FovScale is the sight's `weapon fov scale` (0: unset).
	FovScale float64
	// HideWeapon is the sight flag `hide weapon in ADS`: the first-person weapon leaves the screen
	// while aiming (the S7, BR75, Commando, Bandit Evo, Shock and Stalker Rifles, Skewer, Vestige
	// Carbine; not the plain M392 Bandit nor the smart links).
	HideWeapon bool
	// Screen is the scope's CUI screen (cusc GlobalID; 0: none).
	Screen uint32
	// Attachments are the objects the sight puts on the weapon, in the tag's order.
	Attachments []SightAttachment
	// AdsEnabled (west +0x188 "ads state enabled fraction") and AdsCurve (west +0x18c "ads enabled to
	// complete", nil when the tag holds no data for it) give the zoom divisor's ADS fraction t
	// (CONFIRMED, HaloInfinite.exe 0x14049b808): x = clamp01((s - e) / (1 - e)) of the object's ADS
	// state s (object +0x398) and e = AdsEnabled (|e - 1| < 1e-4: t = 1 when |s - 1| < 1e-4, else
	// 0), then t = the curve's sub-function at x through the generic evaluator 0x140473ba0, clamped to
	// [0, 1] when header byte +1 bit 2 is set (AdsCurveClamp), then Min + (Max - Min) x it when the
	// header's byte +2 is 0 (a mapping function, not a color one).
	AdsEnabled    float64
	AdsCurve      *library.MappingFunction
	AdsCurveClamp bool
}

// readAdsCurve decodes the "ads enabled to complete" function's bytes (nil: none) and its clamp
// flag (header byte +1 bit 2, the test at 0x14049b951).
func readAdsCurve(b []byte) (*library.MappingFunction, bool, error) {
	if len(b) < 2 {
		return nil, false, nil
	}
	f, err := library.DecodeMappingFunction(nil, b)
	if err != nil {
		return nil, false, err
	}
	return &f, b[1]&0x04 != 0, nil
}

// SightAttachment is one object a sight attaches to its weapon (`weapon attachment
// component/attachment object[]`): the object (a `bloc` or `scen` GlobalID) and its group, the
// weapon model's marker it is posed at, and the object's own marker (0: its origin), StringIDs.
type SightAttachment struct {
	Object       uint32
	Group        string
	WeaponMarker uint32
	OwnMarker    uint32
}

// sightTag is a tag opened for the chain: its bytes and its root block's bounds.
type sightTag struct {
	weapTag
	root, abs, size int
}

func openSightTag(tag []byte) (sightTag, error) {
	wt, err := openWeapTag(tag)
	if err != nil {
		return sightTag{}, err
	}
	root, err := wt.rootBlock()
	if err != nil {
		return sightTag{}, err
	}
	abs, size := wt.blockAbs(root)
	if abs < 0 || abs+size > len(tag) {
		return sightTag{}, fmt.Errorf("root block out of bounds")
	}
	return sightTag{wt, root, abs, size}, nil
}

// rootRef reads the reference at root offset off, checked against group.
func (s sightTag) rootRef(off int, group string) (uint32, error) {
	if off+refGroupOff+4 > s.size {
		return 0, fmt.Errorf("%s reference at root %#x past the root (%d bytes)", group, off, s.size)
	}
	return refOfGroup(s.tag, s.abs+off, group)
}

// rootF32 reads the float at root offset off.
func (s sightTag) rootF32(off int) (float64, error) {
	if off+4 > s.size {
		return 0, fmt.Errorf("float at root %#x past the root (%d bytes)", off, s.size)
	}
	return float64(math.Float32frombits(binary.LittleEndian.Uint32(s.tag[s.abs+off:]))), nil
}

// rootRecords returns the tag offsets of the records of the root's block field at off (none for
// an empty block), each stride bytes.
func (s sightTag) rootRecords(off, stride int) ([]int, error) {
	if !s.hasBlockField(s.root, off) {
		return nil, fmt.Errorf("no block field at root %#x", off)
	}
	blk := s.childBlock(s.root, off)
	if blk < 0 {
		return nil, nil
	}
	abs, size := s.blockAbs(blk)
	if abs < 0 || abs+size > len(s.tag) || size%stride != 0 {
		return nil, fmt.Errorf("block at root %#x: %d bytes, not records of %d", off, size, stride)
	}
	out := make([]int, 0, size/stride)
	for o := 0; o < size; o += stride {
		out = append(out, abs+o)
	}
	return out, nil
}

// ReadSight follows a `weap` tag's frame to its sight. extract returns a tag's decompressed bytes
// by GlobalID. ok is false (with a nil error) when the weapon names no frame or its frame grants
// no sight: it does not zoom.
func ReadSight(weap []byte, extract func(uint32) ([]byte, error)) (Sight, bool, error) {
	w, err := openSightTag(weap)
	if err != nil {
		return Sight{}, false, fmt.Errorf("weap: %w", err)
	}
	frameID, err := w.rootRef(weapOffFrame, groupFrame)
	if err != nil || frameID == 0 {
		return Sight{}, false, err
	}
	westID, err := frameSight(frameID, extract)
	if err != nil || westID == 0 {
		return Sight{}, false, err
	}
	raw, err := extract(westID)
	if err != nil {
		return Sight{}, false, fmt.Errorf("west %08x: %w", westID, err)
	}
	s, err := readWest(raw)
	if err != nil {
		return Sight{}, false, fmt.Errorf("west %08x: %w", westID, err)
	}
	s.West = westID
	return s, len(s.Magnifications) > 0, nil
}

// frameSight is the one sight a frame's attachments grant (0: none).
func frameSight(frameID uint32, extract func(uint32) ([]byte, error)) (uint32, error) {
	raw, err := extract(frameID)
	if err != nil {
		return 0, fmt.Errorf("sofd %08x: %w", frameID, err)
	}
	f, err := openSightTag(raw)
	if err != nil {
		return 0, fmt.Errorf("sofd %08x: %w", frameID, err)
	}
	recs, err := f.rootRecords(sofdOffAttachments, sofdAttachStride)
	if err != nil {
		return 0, fmt.Errorf("sofd %08x: %w", frameID, err)
	}
	var sights []uint32
	for _, r := range recs {
		sofaID, err := refOfGroup(raw, r, groupSofa)
		if err != nil {
			return 0, fmt.Errorf("sofd %08x: %w", frameID, err)
		}
		if sofaID == 0 {
			continue
		}
		sraw, err := extract(sofaID)
		if err != nil {
			return 0, fmt.Errorf("sofa %08x: %w", sofaID, err)
		}
		e, err := openSightTag(sraw)
		if err != nil {
			return 0, fmt.Errorf("sofa %08x: %w", sofaID, err)
		}
		if e.abs+sofaOffGrants+refGroupOff+4 > e.abs+e.size {
			return 0, fmt.Errorf("sofa %08x: grants past the root", sofaID)
		}
		// Only a grant of a sight counts; an entry granting anything else is another attachment.
		if g, err := refOfGroup(sraw, e.abs+sofaOffGrants, groupSight); err == nil && g != 0 {
			sights = append(sights, g)
		}
	}
	switch len(sights) {
	case 0:
		return 0, nil
	case 1:
		return sights[0], nil
	}
	return 0, fmt.Errorf("sofd %08x grants %d sights; which one the game uses is not established", frameID, len(sights))
}

// readWest reads a sight's zoom levels, transition times, fov scale and screen.
func readWest(raw []byte) (Sight, error) {
	t, err := openSightTag(raw)
	if err != nil {
		return Sight{}, err
	}
	recs, err := t.rootRecords(westOffZoom, westZoomStride)
	if err != nil {
		return Sight{}, err
	}
	if len(recs) > maxZoomLevels {
		return Sight{}, fmt.Errorf("%d zoom levels", len(recs))
	}
	f32 := func(o int) float64 { return float64(math.Float32frombits(binary.LittleEndian.Uint32(raw[o:]))) }
	var s Sight
	for i, r := range recs {
		mag, sec := f32(r+westZoomOffMag), f32(r+westZoomOffLevelSec)
		if math.IsNaN(mag) || mag < 1 || mag > 100 || (i > 0 && mag < s.Magnifications[i-1]) {
			return Sight{}, fmt.Errorf("zoom level %d: magnification %g", i+1, mag)
		}
		if math.IsNaN(sec) || sec < 0 || sec > maxAdsSeconds {
			return Sight{}, fmt.Errorf("zoom level %d: transition time %g", i+1, sec)
		}
		s.Magnifications = append(s.Magnifications, mag)
		s.LevelSeconds = append(s.LevelSeconds, sec)
	}
	for _, f := range []struct {
		off int
		dst *float64
		max float64
	}{{westOffAdsIn, &s.AdsInSeconds, maxAdsSeconds}, {westOffAdsOut, &s.AdsOutSeconds, maxAdsSeconds}, {westOffFovScale, &s.FovScale, 4}} {
		v, err := t.rootF32(f.off)
		if err != nil {
			return Sight{}, err
		}
		if math.IsNaN(v) || v < 0 || v > f.max {
			return Sight{}, fmt.Errorf("root %#x: %g out of range", f.off, v)
		}
		*f.dst = v
	}
	if westOffSightFlags+1 > t.size {
		return Sight{}, fmt.Errorf("sight flags at root %#x past the root (%d bytes)", westOffSightFlags, t.size)
	}
	s.HideWeapon = t.tag[t.abs+westOffSightFlags]&westFlagHideWeapon != 0
	if s.AdsEnabled, err = t.rootF32(westOffAdsEnabled); err != nil {
		return Sight{}, err
	}
	if math.IsNaN(s.AdsEnabled) || s.AdsEnabled < 0 || s.AdsEnabled > 1 {
		return Sight{}, fmt.Errorf("ads state enabled fraction %g out of [0, 1]", s.AdsEnabled)
	}
	if s.AdsCurve, s.AdsCurveClamp, err = readAdsCurve(t.dataRefs(t.root)[westOffAdsCurve]); err != nil {
		return Sight{}, fmt.Errorf("ads enabled to complete: %w", err)
	}
	if s.Screen, err = t.rootRef(westOffScreen, groupScreen); err != nil {
		return Sight{}, err
	}
	if s.Attachments, err = readSightAttachments(t); err != nil {
		return Sight{}, err
	}
	return s, nil
}

// readSightAttachments reads a sight's attachment objects; a record naming no object is skipped.
func readSightAttachments(t sightTag) ([]SightAttachment, error) {
	recs, err := t.rootRecords(westOffAttachObj, westAttachObjStride)
	if err != nil {
		return nil, fmt.Errorf("attachment objects: %w", err)
	}
	var out []SightAttachment
	for _, r := range recs {
		a := SightAttachment{WeaponMarker: binary.LittleEndian.Uint32(t.tag[r+westAttachOffWeapon:]),
			OwnMarker: binary.LittleEndian.Uint32(t.tag[r+westAttachOffOwn:])}
		for _, g := range []string{"bloc", "scen"} {
			if id, err := refOfGroup(t.tag, r, g); err == nil && id != 0 {
				a.Object, a.Group = id, g
				break
			}
		}
		if a.Object == 0 {
			continue
		}
		out = append(out, a)
	}
	return out, nil
}
