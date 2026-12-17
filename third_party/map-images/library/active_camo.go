// LOCAL-CHANGE (infinite-theater-3d, fix/camo-look-curves): new file, ported from The Library's
// active_camo.go (infinite-library ab55a6cf, docs/research/active-camo.md 3.0a and 3.0b), reduced
// to what the viewer's camo draw reads: a glgo "camo levels[]" row's three look curves, a weapon's
// "active camo ding" and a biped's camo level, interpolation time and minimum dinged amount.
package library

import "fmt"

const (
	glgoFieldActiveCamo = 0x24 // root: the "active camo" TagBlock (1 element)
	glgoFieldCamoLevels = 0xa4 // within the active-camo block: the "camo levels[]" TagBlock
	glgoLvlStride       = 196

	// A level's curves, struct-table data references at these level-relative field offsets.
	glgoLvlFieldValueToDistortion   = 0x1c
	glgoLvlFieldValueToTransparency = 0x34
	glgoLvlFieldTextureStrength     = 0x4c

	weapOffCamoDing = 0xb78

	bipdOffCamoLevel               = 0xc18
	bipdOffCamoInterpolationTime   = 0xc28
	bipdOffCamoMinimumDingedAmount = 0xc40
)

// CamoLevelCurves holds one camo level's three look curves, each the raw bytes of its mapping
// function (nil when the level carries none): the exe's camo draw evaluates them on the amount as
// min + (max - min) x f(amount) into activeCamoFactor .x (transparency), .y/.z (distortion) and .w
// (texture strength).
type CamoLevelCurves struct {
	ValueToDistortion   []byte
	ValueToTransparency []byte
	TextureStrength     []byte
}

// ReadCamoLevelCurves reads row `row` of the glgo tag `tag`'s "camo levels[]".
func ReadCamoLevelCurves(tag []byte, row int) (CamoLevelCurves, error) {
	n, err := newTagNavigator(tag)
	if err != nil {
		return CamoLevelCurves{}, fmt.Errorf("library: glgo: %w", err)
	}
	r, err := n.root()
	if err != nil {
		return CamoLevelCurves{}, fmt.Errorf("library: glgo: %w", err)
	}
	ac := n.tagBlock(r, glgoFieldActiveCamo)
	if ac < 0 {
		return CamoLevelCurves{}, fmt.Errorf("library: glgo: no active camo block at root +%#x", glgoFieldActiveCamo)
	}
	lvl := n.tagBlock(ac, glgoFieldCamoLevels)
	nLvl := n.count(ac, glgoFieldCamoLevels)
	if lvl < 0 || row < 0 || row >= nLvl {
		return CamoLevelCurves{}, fmt.Errorf("library: glgo: camo level %d of %d", row, nLvl)
	}
	if got := len(n.bytes(lvl)); got != nLvl*glgoLvlStride {
		return CamoLevelCurves{}, fmt.Errorf("library: glgo: camo levels block of %d bytes for %d records of %d", got, nLvl, glgoLvlStride)
	}
	curve := func(field int) []byte {
		f := row*glgoLvlStride + field
		for _, l := range n.data[lvl] {
			if l.field == f {
				return n.bytes(l.target)
			}
		}
		return nil
	}
	return CamoLevelCurves{
		ValueToDistortion:   curve(glgoLvlFieldValueToDistortion),
		ValueToTransparency: curve(glgoLvlFieldValueToTransparency),
		TextureStrength:     curve(glgoLvlFieldTextureStrength),
	}, nil
}

// rootOf returns the root record's bytes of `tag`, at least `need` bytes long.
func rootOf(tag []byte, need int) ([]byte, error) {
	n, err := newTagNavigator(tag)
	if err != nil {
		return nil, err
	}
	r, err := n.root()
	if err != nil {
		return nil, err
	}
	b := n.bytes(r)
	if len(b) < need {
		return nil, fmt.Errorf("root of %d bytes", len(b))
	}
	return b, nil
}

// ReadWeaponCamoDing reads the weap tag `tag`'s "active camo ding" (root +0xb78): what one shot
// subtracts from the shooter's camo amount.
func ReadWeaponCamoDing(tag []byte) (float32, error) {
	b, err := rootOf(tag, weapOffCamoDing+4)
	if err != nil {
		return 0, fmt.Errorf("library: weapon camo ding: %w", err)
	}
	return finite(f32At(b, weapOffCamoDing)), nil
}

// BipdCamo is a biped's "Active Camouflage Malleable Properties" (root +0xc18) as the camo amount
// reads them: its row of glgo's "camo levels[]", the time the amount takes from 0 to 1 (and back),
// and the least a ding takes.
type BipdCamo struct {
	Level               int
	InterpolationTime   float32
	MinimumDingedAmount float32
}

// ReadBipdCamo reads the bipd tag `tag`'s camo properties.
func ReadBipdCamo(tag []byte) (BipdCamo, error) {
	b, err := rootOf(tag, bipdOffCamoMinimumDingedAmount+4)
	if err != nil {
		return BipdCamo{}, fmt.Errorf("library: biped camo: %w", err)
	}
	return BipdCamo{
		Level:               int(b[bipdOffCamoLevel]),
		InterpolationTime:   finite(f32At(b, bipdOffCamoInterpolationTime)),
		MinimumDingedAmount: finite(f32At(b, bipdOffCamoMinimumDingedAmount)),
	}, nil
}
