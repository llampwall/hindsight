// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// shot.go — what a weapon's barrel fires: its projectile and its firing effect.
//
// The `barrels` block of a weap tag describes each barrel: its rate of fire, its error, the
// projectile it fires (`proj`) and its firing effects (a block whose element's first reference is
// the firing effect, `effe`, played at the weapon's markers on each shot). The Shock Rifle's barrel
// fires proj 96555d72 and plays effe 136580d8.
//
// The block field is located like the other root blocks (weaplayout.go: the run of the root block
// fields around it). The element offsets are the live tag's, not the reference layout's: the live
// barrel is 928 bytes where the reference lays out 908, its fields shifted after the first block
// fields. They were measured on the installed game (2026-11-20) by aligning the reference layout's
// block and reference fields on the live tag's own struct and tag-reference tables (every Shock
// Rifle variant: 1a22fee6, 9387a8b9, 9ee5ff15), and every read checks the group of what it reads,
// refusing anything else.
//
// THE FIRING (measured 2026-11-20 on the same tags, raw barrel bytes against the reference order):
//
//	+0    flags (int32)                          0x200
//	+4    firing/rounds per second (real bounds) 60, 60
//	+56   firing/shots per fire (short bounds)   3, 3: a trigger pull fires a burst of three
//	+60   firing/fire recovery time (s)          1
//	+90   rounds per shot (short)                1 (one round of the magazine per projectile)
//	+140  projectile distribution/function       0 "point"
//	+142  projectile distribution/projectiles per shot (short)  1
//	+144  projectile distribution/direction offset (block, empty)   anchors
//	+164  projectile distribution/position offsets (block, empty)
//	+216  projectile error/error angle (angle bounds, radians)  0, 0: no spread
//
// The fields from +0 to +80 follow the reference order with no field added; the reference's
// first four fields after +80 sit four bytes later (a field was added at +84); the distribution
// and error fields are placed from the two block fields the struct table names at +144 and +164
// (checked on every read: a barrel without them is refused).

package weaponicons

import (
	"encoding/binary"
	"fmt"
	"math"
	"sync"
)

// Names of the barrel fields read.
const (
	pathBarrels = "barrels"
	// barrelStride: a live barrel's size; barrelOffProjectile: its projectile reference;
	// barrelOffFiringEffects: its firing effects block (784 bytes an element, the firing effect's
	// reference at +4, after the shot count bounds).
	barrelStride           = 928
	barrelOffProjectile    = 460
	barrelOffFiringEffects = 768
	firingEffectStride     = 784
	firingOffEffect        = 4
	groupProjectile        = "proj"
	// The firing fields (see the header).
	barrelOffRoundsPerSecond    = 4
	barrelOffShotsPerFire       = 56
	barrelOffFireRecovery       = 60
	barrelOffProjectilesPerShot = 142
	barrelOffDirectionOffsets   = 144
	barrelOffPositionOffsets    = 164
	barrelOffErrorAngle         = 216
	// The live error (bloom) fields, HaloInfinite.exe (infinite-library docs/research/hud-reticle.md
	// "The live error"): the barrel's runtime error state's error fraction decays each tick by
	// dt x `runtime error deceleration rate` (+0xc8, 1 / `deceleration time` +0xc0; 0x14060ccdc) and
	// grows on each shot by its accuracy penalty block's error function (0x1408e1e04, from the
	// projectile spawn 0x14202f3a0): `firing penalty function` +0x110, `firing crouched penalty
	// function` +0x124 (single wield; 0x1406d2e48 indexes barrel +0x110 + 0x14 x index).
	barrelOffErrorDecelRate  = 0xc8
	barrelOffFiringPenalty   = 0x110
	barrelOffCrouchedPenalty = 0x124
	penaltyOffErrorFunction  = 0x18
	// An element of the direction offsets block is one `angle offset` (two f32, radians).
	directionOffsetStride = 8
)

var loadBarrelLayout = sync.OnceValues(func() (*blockLayout, error) { return weapBlockLayout(pathBarrels) })

// BarrelShot is what a weapon's first barrel fires: its projectile and its firing effect (tag
// GlobalIDs; 0: none).
type BarrelShot struct {
	Projectile   uint32
	FiringEffect uint32
	// RoundsPerSecond: the barrel's rate of fire bounds (the spacing of a burst's shots);
	// ShotsPerFire: the shots one trigger pull fires (bounds); FireRecovery: seconds before the
	// next pull; ProjectilesPerShot: projectiles per shot; ErrorAngle: the projectile error bounds
	// (radians).
	RoundsPerSecond    [2]float32
	ShotsPerFire       [2]int
	FireRecovery       float32
	ProjectilesPerShot int
	ErrorAngle         [2]float32
	// DirectionOffsets: the angles each projectile of a shot leaves at off the aim (radians, [yaw, pitch]),
	// the barrel's own fixed pattern; nil without one. The Heatwave's two barrels are its two spreads.
	DirectionOffsets [][2]float32
	// ErrorDecelRate: the error fraction lost per second (`runtime error deceleration rate`);
	// FiringPenalty, CrouchedPenalty: the error fraction a shot adds, as a mapping function of the
	// fraction before it (its bytes; nil: the block is empty and a shot adds nothing).
	ErrorDecelRate  float32
	FiringPenalty   []byte
	CrouchedPenalty []byte
}

// refOfGroup reads the tag reference at abs when it names a tag of group `group` (0: a null
// reference); an error for a reference of another group.
func refOfGroup(tag []byte, abs int, group string) (uint32, error) {
	if abs < 0 || abs+refGroupOff+4 > len(tag) {
		return 0, fmt.Errorf("reference at %d out of bounds", abs)
	}
	id := refGID(tag, abs)
	if id == 0xffffffff || id == 0 {
		return 0, nil
	}
	// The FourCC lies reversed (a little-endian word); a group of four distinct letters reads backwards.
	g := tag[abs+refGroupOff : abs+refGroupOff+4]
	if got := string([]byte{g[3], g[2], g[1], g[0]}); got != group && string(g) != group {
		return 0, fmt.Errorf("reference at %d names a %q, %q expected", abs, got, group)
	}
	return id, nil
}

// ReadBarrelShot reads what the first barrel of one `weap` tag fires. A weapon without barrels
// answers a zero BarrelShot.
//
// Kept exactly as it read before the further barrels were added (LOCAL-CHANGE, infinite-theater-3d,
// fix/charged-shot): existing consumers that want only the first barrel are unchanged.
func ReadBarrelShot(tag []byte) (BarrelShot, error) {
	barrels, err := ReadBarrels(tag)
	if err != nil {
		return BarrelShot{}, err
	}
	if len(barrels) == 0 {
		return BarrelShot{}, nil
	}
	return barrels[0], nil
}

// ReadBarrels reads what EVERY barrel of one `weap` tag fires, in barrel order (barrels[0] is what
// ReadBarrelShot alone used to return). A weapon without barrels answers nil. LOCAL-CHANGE
// (infinite-theater-3d, fix/charged-shot): added so the view can tell a weapon's un-charged barrel
// from its charged one (the Plasma Pistol's barrel[1], proj 38f12438) instead of only ever seeing
// barrel[0] (proj 90827fa2).
func ReadBarrels(tag []byte) ([]BarrelShot, error) {
	l, err := loadBarrelLayout()
	if err != nil {
		return nil, err
	}
	wt, err := openWeapTag(tag)
	if err != nil {
		return nil, err
	}
	root, err := wt.rootBlock()
	if err != nil {
		return nil, err
	}
	shift, err := l.shift(wt.rootBlockFields(root))
	if err != nil {
		return nil, fmt.Errorf("barrels: %w", err)
	}
	blk := wt.childBlock(root, l.field+shift)
	if blk < 0 {
		return nil, nil
	}
	abs, size := wt.blockAbs(blk)
	if abs < 0 || abs+size > len(tag) || size%barrelStride != 0 {
		return nil, fmt.Errorf("barrels: block of %d bytes, not a multiple of %d", size, barrelStride)
	}
	n := size / barrelStride
	out := make([]BarrelShot, 0, n)
	for i := 0; i < n; i++ {
		b, err := readBarrelElement(tag, wt, blk, abs+i*barrelStride, i)
		if err != nil {
			return nil, fmt.Errorf("barrel %d: %w", i, err)
		}
		out = append(out, b)
	}
	return out, nil
}

// readBarrelElement reads barrel element `i` of the barrels block `blk`, whose element `i` starts
// at absolute offset `eAbs` in `tag`. The struct table's nested-block fields (the firing effects
// block, the distribution-offset blocks checked for layout) are found by `blk`'s field offset of
// element `i`: `i*barrelStride + <element-0 offset>` (the struct table names each element's own
// nested block this way; see `childBlock`/`hasBlockField`).
func readBarrelElement(tag []byte, wt weapTag, blk, eAbs, i int) (BarrelShot, error) {
	var out BarrelShot
	var err error
	if out.Projectile, err = refOfGroup(tag, eAbs+barrelOffProjectile, groupProjectile); err != nil {
		return BarrelShot{}, fmt.Errorf("projectile: %w", err)
	}
	eOff := i * barrelStride
	if !wt.hasBlockField(blk, eOff+barrelOffDirectionOffsets) || !wt.hasBlockField(blk, eOff+barrelOffPositionOffsets) {
		return BarrelShot{}, fmt.Errorf("no distribution offset blocks at +%d and +%d (layout moved)", barrelOffDirectionOffsets, barrelOffPositionOffsets)
	}
	le := binary.LittleEndian
	f32 := func(o int) float32 { return math.Float32frombits(le.Uint32(tag[eAbs+o:])) }
	i16 := func(o int) int { return int(int16(le.Uint16(tag[eAbs+o:]))) }
	out.RoundsPerSecond = [2]float32{f32(barrelOffRoundsPerSecond), f32(barrelOffRoundsPerSecond + 4)}
	out.ShotsPerFire = [2]int{i16(barrelOffShotsPerFire), i16(barrelOffShotsPerFire + 2)}
	out.FireRecovery = f32(barrelOffFireRecovery)
	out.ProjectilesPerShot = i16(barrelOffProjectilesPerShot)
	out.ErrorAngle = [2]float32{f32(barrelOffErrorAngle), f32(barrelOffErrorAngle + 4)}
	for _, v := range []float32{out.RoundsPerSecond[0], out.RoundsPerSecond[1], out.FireRecovery, out.ErrorAngle[0], out.ErrorAngle[1]} {
		if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) || v < 0 || v > 1e4 {
			return BarrelShot{}, fmt.Errorf("firing: %g out of range (layout moved)", v)
		}
	}
	if out.ShotsPerFire[0] < 0 || out.ShotsPerFire[1] < out.ShotsPerFire[0] || out.ShotsPerFire[1] > 64 {
		return BarrelShot{}, fmt.Errorf("shots per fire %v out of range (layout moved)", out.ShotsPerFire)
	}
	if out.DirectionOffsets, err = readDirectionOffsets(tag, wt, blk, eOff+barrelOffDirectionOffsets); err != nil {
		return BarrelShot{}, fmt.Errorf("direction offsets: %w", err)
	}
	out.ErrorDecelRate = f32(barrelOffErrorDecelRate)
	if v := out.ErrorDecelRate; math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) || v < 0 || v > 1e6 {
		return BarrelShot{}, fmt.Errorf("error deceleration rate %g out of range (layout moved)", v)
	}
	if out.FiringPenalty, err = readPenaltyFunction(wt, blk, eOff+barrelOffFiringPenalty); err != nil {
		return BarrelShot{}, fmt.Errorf("firing penalty: %w", err)
	}
	if out.CrouchedPenalty, err = readPenaltyFunction(wt, blk, eOff+barrelOffCrouchedPenalty); err != nil {
		return BarrelShot{}, fmt.Errorf("firing crouched penalty: %w", err)
	}
	fx := wt.childBlock(blk, eOff+barrelOffFiringEffects)
	if fx < 0 {
		return out, nil
	}
	fAbs, fSize := wt.blockAbs(fx)
	if fAbs < 0 || fAbs+fSize > len(tag) || fSize%firingEffectStride != 0 {
		return BarrelShot{}, fmt.Errorf("firing effects: block of %d bytes, not a multiple of %d", fSize, firingEffectStride)
	}
	if fSize > 0 {
		if out.FiringEffect, err = refOfGroup(tag, fAbs+firingOffEffect, groupEffect); err != nil {
			return BarrelShot{}, fmt.Errorf("firing effect: %w", err)
		}
	}
	return out, nil
}

// readDirectionOffsets reads the direction offsets block at field `fieldOff` of barrels block `blk`: one
// angle pair a projectile, nil when the block is empty.
func readDirectionOffsets(tag []byte, wt weapTag, blk, fieldOff int) ([][2]float32, error) {
	ob := wt.childBlock(blk, fieldOff)
	if ob < 0 {
		return nil, nil
	}
	abs, size := wt.blockAbs(ob)
	if abs < 0 || abs+size > len(tag) || size%directionOffsetStride != 0 {
		return nil, fmt.Errorf("block of %d bytes, not a multiple of %d", size, directionOffsetStride)
	}
	var out [][2]float32
	for o := abs; o < abs+size; o += directionOffsetStride {
		var a [2]float32
		for k := range a {
			a[k] = math.Float32frombits(binary.LittleEndian.Uint32(tag[o+4*k:]))
			if v := float64(a[k]); math.IsNaN(v) || math.Abs(v) > math.Pi {
				return nil, fmt.Errorf("angle %g out of range (layout moved)", v)
			}
		}
		out = append(out, a)
	}
	return out, nil
}

// readPenaltyFunction reads the error ("function") mapping function of element 0 of the accuracy
// penalty block at field `fieldOff` of barrels block `blk`: its bytes, nil when the block is empty
// (the exe then adds nothing, 0x1406d2e48 returns false on a count of 0). An element holds the "min
// error function" at +0x00 and the "function" at +0x18 (0x140ee7374 evaluates [elem] and [elem+0x18]
// with the barrel's min error and error as inputs).
func readPenaltyFunction(wt weapTag, blk, fieldOff int) ([]byte, error) {
	if !wt.hasBlockField(blk, fieldOff) {
		return nil, fmt.Errorf("no block field at +%d (layout moved)", fieldOff)
	}
	pb := wt.childBlock(blk, fieldOff)
	if pb < 0 {
		return nil, nil
	}
	if _, size := wt.blockAbs(pb); size == 0 {
		return nil, nil
	}
	return wt.dataRefs(pb)[penaltyOffErrorFunction], nil
}
