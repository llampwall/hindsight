// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weaponicons

import (
	"encoding/binary"
	"math"
	"reflect"
	"testing"
)

// shotFixture lays out a synthetic `weap` tag: the root's block fields at the table's offsets
// moved by `shift` (fields added before them, as in the installed game), the barrels field
// pointing at one barrel whose projectile and firing effect are the given references.
type shotFixture struct {
	shift        int
	projectile   uint32
	projGroup    string
	firing       uint32
	barrelStride int
	noAnchors    bool
	offsets      [][2]float32 // the barrel's direction offsets
}

func putRef(b []byte, at int, id uint32, group string) {
	binary.LittleEndian.PutUint32(b[at+8:], id)
	g := []byte(group)
	// The FourCC is stored reversed (a little-endian word).
	copy(b[at+refGroupOff:], []byte{g[3], g[2], g[1], g[0]})
}

func (f shotFixture) build(t *testing.T) []byte {
	t.Helper()
	l, err := loadBarrelLayout()
	if err != nil {
		t.Fatal(err)
	}
	le := binary.LittleEndian
	blocks := weapRootBlockFields
	// The root's block fields, the barrel's firing effects, and its two distribution offset blocks.
	// Plus the barrel's two accuracy penalty blocks (firing, firing crouched), empty.
	structs := 1 + len(blocks) + 5
	nBlocks := 4
	header := 0x50 + nBlocks*0x10 + structs*0x20
	rootLen := 0x1200 + f.shift
	stride := f.barrelStride
	if stride == 0 {
		stride = barrelStride
	}
	b := make([]byte, header+rootLen+stride+firingEffectStride+len(f.offsets)*directionOffsetStride)
	le.PutUint32(b[0:], 0x68736375)
	le.PutUint32(b[0x1c:], uint32(nBlocks))
	le.PutUint32(b[0x20:], uint32(structs))
	le.PutUint32(b[0x38:], uint32(header))
	// Blocks: the root, the barrel, the firing effect, the direction offsets (all in the tag data section).
	for i, sz := range []int{rootLen, stride, firingEffectStride, len(f.offsets) * directionOffsetStride} {
		e := 0x50 + i*0x10
		le.PutUint32(b[e:], uint32(sz))
		le.PutUint16(b[e+6:], 1)
		off := []int{0, rootLen, rootLen + stride, rootLen + stride + firingEffectStride}[i]
		le.PutUint64(b[e+8:], uint64(off))
	}
	st := 0x50 + nBlocks*0x10
	for i, off := range blocks {
		e := st + (i+1)*0x20
		le.PutUint16(b[e+0x10:], 1)
		target := uint32(math.MaxUint32)
		if off == l.field {
			target = 1
		}
		le.PutUint32(b[e+0x14:], target)
		le.PutUint32(b[e+0x1C:], uint32(off+f.shift))
	}
	e := st + (len(blocks)+1)*0x20
	le.PutUint16(b[e+0x10:], 1)
	le.PutUint32(b[e+0x14:], 2)
	le.PutUint32(b[e+0x18:], 1)
	le.PutUint32(b[e+0x1C:], barrelOffFiringEffects)
	if !f.noAnchors {
		for i, off := range []int{barrelOffDirectionOffsets, barrelOffPositionOffsets} {
			e := st + (len(blocks)+2+i)*0x20
			le.PutUint16(b[e+0x10:], 1)
			target := uint32(math.MaxUint32)
			if off == barrelOffDirectionOffsets && len(f.offsets) > 0 {
				target = 3
			}
			le.PutUint32(b[e+0x14:], target)
			le.PutUint32(b[e+0x18:], 1)
			le.PutUint32(b[e+0x1C:], uint32(off))
		}
	}
	for i, o := range f.offsets {
		at := header + rootLen + stride + firingEffectStride + i*directionOffsetStride
		le.PutUint32(b[at:], math.Float32bits(o[0]))
		le.PutUint32(b[at+4:], math.Float32bits(o[1]))
	}
	for i, off := range []int{barrelOffFiringPenalty, barrelOffCrouchedPenalty} {
		e := st + (len(blocks)+4+i)*0x20
		le.PutUint16(b[e+0x10:], 1)
		le.PutUint32(b[e+0x14:], math.MaxUint32)
		le.PutUint32(b[e+0x18:], 1)
		le.PutUint32(b[e+0x1C:], uint32(off))
	}
	barrel := header + rootLen
	le.PutUint32(b[barrel+barrelOffRoundsPerSecond:], math.Float32bits(60))
	le.PutUint32(b[barrel+barrelOffRoundsPerSecond+4:], math.Float32bits(60))
	le.PutUint16(b[barrel+barrelOffShotsPerFire:], 3)
	le.PutUint16(b[barrel+barrelOffShotsPerFire+2:], 3)
	le.PutUint32(b[barrel+barrelOffFireRecovery:], math.Float32bits(1))
	le.PutUint16(b[barrel+barrelOffProjectilesPerShot:], 1)
	putRef(b, barrel+barrelOffProjectile, f.projectile, f.projGroup)
	putRef(b, barrel+stride+firingOffEffect, f.firing, groupEffect)
	return b
}

// TestReadBarrelShot — the projectile, the firing effect and the burst are read from the barrel the struct
// table names, with or without fields added to the root before it.
func TestReadBarrelShot(t *testing.T) {
	for _, shift := range []int{0, 64} {
		s, err := ReadBarrelShot(shotFixture{shift: shift, projectile: 0x96555d72, projGroup: "proj", firing: 0x136580d8}.build(t))
		if err != nil {
			t.Fatalf("shift %d: %v", shift, err)
		}
		if s.Projectile != 0x96555d72 || s.FiringEffect != 0x136580d8 || s.ShotsPerFire != [2]int{3, 3} ||
			s.RoundsPerSecond != [2]float32{60, 60} || s.FireRecovery != 1 || s.ProjectilesPerShot != 1 || s.ErrorAngle != [2]float32{} {
			t.Fatalf("shift %d: %+v", shift, s)
		}
	}
}

// TestReadBarrelDirectionOffsets: the barrel's own spread is read angle pair by angle pair, nil without
// one, and an angle past a half turn is an error.
func TestReadBarrelDirectionOffsets(t *testing.T) {
	fan := [][2]float32{{-0.03927, 0}, {0.03927, 0}, {0.0061087, -0.0174533}}
	for _, want := range [][][2]float32{nil, fan} {
		s, err := ReadBarrelShot(shotFixture{projectile: 0xc0ca4bb3, projGroup: "proj", firing: 0x57d43f00, offsets: want}.build(t))
		if err != nil || !reflect.DeepEqual(s.DirectionOffsets, want) {
			t.Errorf("offsets = %v, %v, want %v", s.DirectionOffsets, err, want)
		}
	}
	if _, err := ReadBarrelShot(shotFixture{projectile: 1, projGroup: "proj", firing: 1, offsets: [][2]float32{{40, 0}}}.build(t)); err == nil {
		t.Error("an angle of 40 rad: want an error")
	}
}

// TestReadBarrels — on a weap tag with one barrel (every synthetic fixture this file builds),
// ReadBarrels answers exactly that one barrel, equal to ReadBarrelShot's own read: the refactor
// that factored ReadBarrelShot through ReadBarrels (LOCAL-CHANGE, fix/charged-shot) changes no
// existing consumer's barrel 0. A real multi-barrel fixture (the Plasma Pistol's two) is not built
// here: this synthetic tag builder lays out one barrel element only.
func TestReadBarrels(t *testing.T) {
	tag := shotFixture{projectile: 0x96555d72, projGroup: "proj", firing: 0x136580d8}.build(t)
	one, err := ReadBarrelShot(tag)
	if err != nil {
		t.Fatal(err)
	}
	all, err := ReadBarrels(tag)
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 1 || !reflect.DeepEqual(all[0], one) {
		t.Fatalf("ReadBarrels = %+v, want [%+v]", all, one)
	}
}

// TestReadBarrelShotRefuses — a projectile reference of another group, and a barrel block whose
// size is not a whole number of live barrels, are errors, never values.
func TestReadBarrelShotRefuses(t *testing.T) {
	if _, err := ReadBarrelShot(shotFixture{projectile: 0x1234, projGroup: "effe", firing: 0x1}.build(t)); err == nil {
		t.Error("projectile of group effe: want an error")
	}
	if _, err := ReadBarrelShot(shotFixture{projectile: 0x1234, projGroup: "proj", firing: 0x1, barrelStride: 908}.build(t)); err == nil {
		t.Error("barrel of 908 bytes: want an error")
	}
	if _, err := ReadBarrelShot(shotFixture{projectile: 0x1234, projGroup: "proj", firing: 0x1, noAnchors: true}.build(t)); err == nil {
		t.Error("barrel without its distribution offset blocks: want an error")
	}
}
