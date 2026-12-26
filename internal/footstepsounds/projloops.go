// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package footstepsounds

// projloops.go reads the sounds a projectile makes for its whole flight: every looping sound
// (`lsnd`) its proj tag attaches (the shared object base's attachments block,
// library.ReadObjectSoundLoops: sound at record +0x04, marker +0xc0, primary scale +0xc8). One path
// for every projectile, never a list of sound ids: each weapon's barrel projectile
// (weaponicons.ReadBarrelShot, as flybys.go finds it) and each grenade type's projectile by rank
// (himap.GrenadeProjectiles, the gggl order the film uses).
//
// CONFIRMED by the Library's tag read (2026-12-25): the SPNKr's rocket (proj 267e2ad4, sibling
// 368ea9f2) attaches lsnd 73d08a7c and 7fef284d (marker audio1, scale alive), both playing on the
// rocket together; the Plasma Grenade's four projectiles attach lsnd f6b7cc8d. INFERRED: the
// `alive` scale is what starts them with the projectile and stops them at its end.
//
// Per loop, from the bank the lsnd names (its Start event, the nodes it plays):
//   - the takes and layers, as every other sound of this manifest (eventTakes);
//   - the falloff with its high-pass and low-pass curves (soundtags.FalloffWithFiltersOf on the
//     attenuation the node chain names, ProjectileLoop.Falloffs);
//   - every RTPC curve of the played node and each of its parents (wwise.Bank.RTPCChain, parallel
//     to the layers, Footstep.RTPCs); DistanceRTPC names the parameter whose curves follow the
//     listener's distance (73d08a7c's pitch and volume, on container 20b3227d);
//   - the lsnd's own maximum radius (+0x58, soundtags.LoopMaxRadius).

import (
	"fmt"
	"sort"

	"github.com/JGtm/halo-infinite-map-images/library"

	"github.com/llampwall/infinite-theater-3d/internal/refdata"
	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
)

// ProjectileLoopUnreadable counts, in Result.Silent, the projectiles whose attachments or loop do
// not read.
const ProjectileLoopUnreadable = "projectile_loop_unreadable"

// distanceRTPC is the Wwise parameter the Library's tool names DISTANCE (FNV id 49f32248): the
// RTPC of 73d08a7c's pitch (property 2) and volume (property 0). INFERRED: the game feeds it the
// distance from the listener to the emitter in world units (what sets it was not traced).
const distanceRTPC uint32 = 0x49f32248

// ProjectileLoop is one looping sound a projectile attaches, played on the projectile from its
// launch to its end (manifest version 31).
type ProjectileLoop struct {
	// Lsnd is the looping sound tag (8 hex digits); Marker and Scale the attachment's marker and
	// primary scale StringIDs (8 hex digits; Scale absent when the record names none).
	Lsnd   string `json:"lsnd"`
	Marker string `json:"marker"`
	Scale  string `json:"scale,omitempty"`
	// Sound is the loop's Start event: its layers (one take of each plays at once), the takes'
	// volumes, and each layer's RTPC curves (RTPCs) up its node's parent chain.
	Sound Footstep `json:"sound"`
	// Falloffs maps each take's Falloff key to the attenuation's falloff WITH its filters
	// (highPass, lowPass); Manifest.Falloffs holds the same keys volume-only.
	Falloffs map[string]soundtags.Falloff `json:"falloffs,omitempty"`
	// DistanceRTPC is the RTPC id (8 hex digits) whose curves in Sound.RTPCs take the listener's
	// distance in world units as x (INFERRED, distanceRTPC).
	DistanceRTPC string `json:"distanceRtpc"`
	// MaxRadius is the lsnd's own maximum radius in world units (+0x58); absent when unreadable.
	MaxRadius float32 `json:"maxRadius,omitempty"`
}

// GrenadeLoopKey is the ProjectileLoops key of the grenade type of rank `rank` (the film's
// grenades[].rank).
func GrenadeLoopKey(rank int) string { return fmt.Sprintf("grenade_%d", rank) }

// projectileLoops extracts the flight loops of every weapon's barrel projectile and every grenade
// type's projectile into Manifest.ProjectileLoops.
func (b *builder) projectileLoops() error {
	keys := refdata.WeaponKeys()
	ids := make([]uint32, 0, len(keys))
	for id := range keys {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	for _, id := range ids {
		key := keys[id]
		if _, done := b.res.Manifest.ProjectileLoops[key]; done {
			continue
		}
		raw, err := b.tags.Extract(id)
		if err != nil {
			continue // a weapon this install lacks
		}
		shot, err := weaponicons.ReadBarrelShot(raw)
		if err != nil || shot.Projectile == 0 {
			continue
		}
		b.addProjectileLoops(key, shot.Projectile)
	}
	if b.grenadeProjs == nil {
		return nil
	}
	projs, err := b.grenadeProjs()
	if err != nil {
		b.res.Silent[ProjectileLoopUnreadable] = append(b.res.Silent[ProjectileLoopUnreadable], fmt.Sprintf("grenades:%v", err))
		return nil
	}
	for rank, proj := range projs {
		b.addProjectileLoops(GrenadeLoopKey(rank), proj)
	}
	return nil
}

// addProjectileLoops reads the loops proj tag `proj` attaches and lists them under `key`; a
// projectile without any is left out, and an unreadable one is counted in Result.Silent.
func (b *builder) addProjectileLoops(key string, proj uint32) {
	raw, err := b.tags.Extract(proj)
	if err != nil {
		return
	}
	atts, err := library.ReadObjectSoundLoops(proj, raw)
	if err != nil {
		b.res.Silent[ProjectileLoopUnreadable] = append(b.res.Silent[ProjectileLoopUnreadable], fmt.Sprintf("%s:%v", key, err))
		return
	}
	var loops []ProjectileLoop
	for _, a := range atts {
		l, err := b.projectileLoop(a)
		if err != nil {
			b.res.Silent[ProjectileLoopUnreadable] = append(b.res.Silent[ProjectileLoopUnreadable], fmt.Sprintf("%s %08x:%v", key, a.Sound, err))
			continue
		}
		if len(l.Sound.Takes) == 0 {
			continue
		}
		loops = append(loops, l)
	}
	if len(loops) == 0 {
		return
	}
	if b.res.Manifest.ProjectileLoops == nil {
		b.res.Manifest.ProjectileLoops = map[string][]ProjectileLoop{}
	}
	b.res.Manifest.ProjectileLoops[key] = loops
}

// projectileLoop reads one attached loop: its Start event's takes with the layers' RTPC curves,
// its filtered falloffs and its own maximum radius.
func (b *builder) projectileLoop(a library.SoundLoopAttachment) (ProjectileLoop, error) {
	l := ProjectileLoop{Lsnd: fmt.Sprintf("%08x", a.Sound), Marker: fmt.Sprintf("%08x", a.Marker), DistanceRTPC: fmt.Sprintf("%08x", distanceRTPC)}
	if a.PrimaryScale != 0 {
		l.Scale = fmt.Sprintf("%08x", a.PrimaryScale)
	}
	b.loops[a.Sound] = true
	// A loop already read (two projectiles attach the same lsnd: the SPNKr's two rockets) is
	// cached with its curves; its filtered falloffs are kept from that first read (loopFalloffs).
	_, cached := b.takes[a.Sound]
	prevCurves, prevFiltered := b.worldCurves, b.filtered
	b.worldCurves, b.filtered = true, map[string]soundtags.Falloff{}
	f, err := b.soundTakes(a.Sound)
	filtered := b.filtered
	b.worldCurves, b.filtered = prevCurves, prevFiltered
	if err != nil {
		return l, err
	}
	l.Sound = f
	if cached {
		filtered = b.loopFalloffs[a.Sound]
	} else {
		if b.loopFalloffs == nil {
			b.loopFalloffs = map[uint32]map[string]soundtags.Falloff{}
		}
		b.loopFalloffs[a.Sound] = filtered
	}
	if len(filtered) > 0 {
		l.Falloffs = filtered
	}
	if tag, err := b.tag(a.Sound); err == nil {
		if mr, ok := soundtags.LoopMaxRadius(tag); ok && mr > 0 {
			l.MaxRadius = mr
		}
	}
	return l, nil
}
