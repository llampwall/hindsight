// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

// reticle.go reads each weapon's red-reticle range from its `weap` tag (weaponicons.ReadAimAssist:
// the autoaim range and the zoom magnifications) for the library index. A weapon whose tag gives no
// range has no entry: the view never turns its reticle red.

import (
	"context"
	"fmt"
	"log/slog"
	"math"

	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"

	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
)

// ReticleRange is the distance within which a weapon's reticle turns red on an enemy, read from its
// `weap` tag: the autoaim range, and the magnification the tag gives each zoom level. World units
// (1 wu = 3.048 m) for the ranges.
type ReticleRange struct {
	// Unscoped is the range at the hip.
	Unscoped float64 `json:"unscoped"`
	// Zoomed is the range at each zoom level the tag declares (index = level - 1): Unscoped times
	// that level's magnification, or Unscoped when the tag sets "do not scale for magnification".
	// Empty for a weapon without a zoom level: zoomed, it keeps Unscoped.
	Zoomed []float64 `json:"zoomed"`
	// Magnifications is the magnification the tag gives each zoom level (index = level - 1), the
	// field the first-person view zooms to. Empty for a weapon without a zoom level. It is a field
	// of this entry rather than a sibling map because the range and the magnification are read from
	// the same tag: the entries are written and absent together, and the view reads the two of a
	// weapon from one place.
	Magnifications []float64 `json:"magnifications"`
	// Sight is the weapon's scope as its sight (`west`) declares it (weaponicons.ReadSight); nil
	// when the weapon's frame grants no sight. When set, Magnifications and Zoomed come from it.
	Sight *SightTiming `json:"sight"`
}

// SightTiming is the scope timing and screen a weapon's sight declares.
type SightTiming struct {
	// West is the sight tag (hex GlobalID).
	West string `json:"west"`
	// AdsIn and AdsOut are the zoom-in and zoom-out times, seconds.
	AdsIn  float64 `json:"adsIn"`
	AdsOut float64 `json:"adsOut"`
	// LevelSeconds is each level's transition time from the level before (index = level - 1).
	LevelSeconds []float64 `json:"levelSeconds"`
	// FovScale is the sight's `weapon fov scale` (0: unset).
	FovScale float64 `json:"fovScale"`
	// HideWeapon is the sight's `hide weapon in ADS` flag: the first-person weapon leaves the screen while aiming.
	HideWeapon bool `json:"hideWeapon"`
	// Screen is the scope's CUI screen (hex GlobalID; "" when none).
	Screen string `json:"screen"`
}

// withSight replaces the tag's magnifications with the sight's: the zoom the game applies.
func withSight(a weaponicons.AimAssist, s weaponicons.Sight) weaponicons.AimAssist {
	a.Magnifications = append([]float64(nil), s.Magnifications...)
	return a
}

// sightTiming is the index form of a sight.
func sightTiming(s weaponicons.Sight) *SightTiming {
	t := &SightTiming{West: fmt.Sprintf("%08x", s.West), AdsIn: roundRange(s.AdsInSeconds), AdsOut: roundRange(s.AdsOutSeconds),
		LevelSeconds: []float64{}, FovScale: roundRange(s.FovScale), HideWeapon: s.HideWeapon}
	for _, v := range s.LevelSeconds {
		t.LevelSeconds = append(t.LevelSeconds, roundRange(v))
	}
	if s.Screen != 0 {
		t.Screen = fmt.Sprintf("%08x", s.Screen)
	}
	// A sight's attachment object is not drawn: the weapon model draws the sight's own region
	// (weaponicons/sight_regions.go).
	return t
}

// rangeSteps is the number of rounding steps per world unit of a written range (0.0001 wu): a
// float32 field read as a float64 carries digits past the tag's own precision.
const rangeSteps = 1e4

// reticleRangeOf turns a weapon's aim-assist data into its index entry; false when the tag gives
// no autoaim range.
func reticleRangeOf(a weaponicons.AimAssist) (ReticleRange, bool) {
	if a.AutoaimRange <= 0 {
		return ReticleRange{}, false
	}
	// mags is an empty (not nil) list when the weapon has no zoom level: it marshals as []
	// rather than null, so a freshly built index is always current (IndexCurrent).
	mags := []float64{}
	for _, mag := range a.Magnifications {
		mags = append(mags, roundRange(mag))
	}
	r := ReticleRange{
		Unscoped:       roundRange(a.AutoaimRange),
		Zoomed:         []float64{},
		Magnifications: mags,
	}
	for _, mag := range a.Magnifications {
		z := a.AutoaimRange
		if a.ScalesWithZoom {
			z *= mag
		}
		r.Zoomed = append(r.Zoomed, roundRange(z))
	}
	return r, true
}

func roundRange(v float64) float64 { return math.Round(v*rangeSteps) / rangeSteps }

// readReticleRanges reads the red-reticle range of every weapon key from the installed modules the
// map module's search path covers (the same modules the weapon models come from). The map is
// never nil. A weapon without a range is logged once and left out.
func readReticleRanges(ctx context.Context, gameRoot, module string, keys []string) (map[string]ReticleRange, error) {
	paths, err := himap.GeometrySearchPathMonde(gameRoot, module)
	if err != nil {
		return nil, err
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		return nil, fmt.Errorf("weapon tag index: %w", err)
	}
	defer func() {
		if err := ix.Close(); err != nil {
			slog.WarnContext(ctx, "closing weapon tag index", "err", err)
		}
	}()
	out := make(map[string]ReticleRange, len(keys))
	for _, key := range keys {
		r, err := reticleRangeOfKey(ix, key)
		if err != nil {
			slog.WarnContext(ctx, "weapon without red reticle range", "weapon", key, "err", err)
			continue
		}
		out[key] = r
	}
	slog.InfoContext(ctx, "red reticle ranges read", "weapons", len(keys), "with_range", len(out))
	return out, nil
}

// reticleRangeOfKey reads one weapon's range; an error says why it has none.
func reticleRangeOfKey(ix *himap.ModuleIndex, key string) (ReticleRange, error) {
	id, err := parseKey(key)
	if err != nil {
		return ReticleRange{}, err
	}
	raw, err := ix.Extract(id)
	if err != nil {
		return ReticleRange{}, err
	}
	a, err := weaponicons.ReadAimAssist(raw)
	if err != nil {
		return ReticleRange{}, err
	}
	// The sight's zoom replaces the weap tag's magnification range (weaponicons/sight.go). A sight
	// that cannot be read is an error for this weapon, never a silent fall back to the weap value.
	s, hasSight, err := weaponicons.ReadSight(raw, ix.Extract)
	if err != nil {
		return ReticleRange{}, fmt.Errorf("sight: %w", err)
	}
	if hasSight {
		a = withSight(a, s)
	}
	r, ok := reticleRangeOf(a)
	if !ok {
		return ReticleRange{}, fmt.Errorf("the tag's autoaim range is 0")
	}
	if hasSight {
		r.Sight = sightTiming(s)
	}
	return r, nil
}
