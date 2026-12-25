// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package footstepsounds

import (
	"fmt"
	"sort"

	"github.com/JGtm/halo-infinite-map-images/library"

	"github.com/llampwall/infinite-theater-3d/internal/announcer"
	"github.com/llampwall/infinite-theater-3d/internal/refdata"
	"github.com/llampwall/infinite-theater-3d/internal/soundtags"
	"github.com/llampwall/infinite-theater-3d/internal/wwise"
)

// charges.go reads the sound a charge weapon makes while its trigger is held: the looping sound its
// weap tag attaches with the scale primary_charged (library.ReadWeaponChargeSound). Its Start event
// plays the build-up layers, its Stop event ends them and plays the wind-down
// (`libtool sound 61056194 -tree`, `libtool sound 31826b4f -tree`).

// ChargeUnreadable counts, in Result.Silent, the weapons whose charge sound tag or bank does not read.
const ChargeUnreadable = "charge_unreadable"

// ChargeSound is one weapon's charge sound: what starts with the charge and what plays when it ends,
// as the world and as the holder hear them. The first-person parts are absent without a player event.
type ChargeSound struct {
	Start            Footstep  `json:"start"`
	Stop             Footstep  `json:"stop"`
	StartFirstPerson *Footstep `json:"startFirstPerson,omitempty"`
	StopFirstPerson  *Footstep `json:"stopFirstPerson,omitempty"`
	// Held and HeldFirstPerson, parallel to the Start layers, mark the ones whose container repeats
	// until the Stop event (Wwise Loop Count 0); the others play one take. Absent when none does.
	Held            []bool `json:"held,omitempty"`
	HeldFirstPerson []bool `json:"heldFirstPerson,omitempty"`
}

// charges extracts the charge sound of every weapon that attaches one.
func (b *builder) charges() error {
	keys := refdata.WeaponKeys()
	ids := make([]uint32, 0, len(keys))
	for id := range keys {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	for _, id := range ids {
		key := keys[id]
		if _, done := b.res.Manifest.Charges[key]; done {
			continue
		}
		raw, err := b.tags.Extract(id)
		if err != nil {
			continue // a weapon this install lacks
		}
		snd, err := library.ReadWeaponChargeSound(id, raw)
		if err != nil {
			b.res.Silent[ChargeUnreadable] = append(b.res.Silent[ChargeUnreadable], fmt.Sprintf("%s:%v", key, err))
			continue
		}
		if snd == 0 {
			continue
		}
		c, err := b.chargeSound(snd)
		if err != nil {
			b.res.Silent[ChargeUnreadable] = append(b.res.Silent[ChargeUnreadable], fmt.Sprintf("%s:%v", key, err))
			continue
		}
		if len(c.Start.Layers) == 0 {
			continue
		}
		if b.res.Manifest.Charges == nil {
			b.res.Manifest.Charges = map[string]ChargeSound{}
		}
		b.res.Manifest.Charges[key] = c
	}
	return nil
}

// chargeSound reads the four events of the looping sound tag `id`.
func (b *builder) chargeSound(id uint32) (ChargeSound, error) {
	tag, err := b.tag(id)
	if err != nil {
		return ChargeSound{}, err
	}
	var c ChargeSound
	if c.Start, c.Held, err = b.chargeEvent(tag, soundtags.LoopEvent); err != nil {
		return ChargeSound{}, err
	}
	if c.Stop, _, err = b.chargeEvent(tag, soundtags.LoopStopEvent); err != nil {
		return ChargeSound{}, err
	}
	fp, held, err := b.chargeEvent(tag, soundtags.LoopFirstPersonEvent)
	if err != nil {
		return ChargeSound{}, err
	}
	if len(fp.Layers) == 0 {
		return c, nil
	}
	c.StartFirstPerson, c.HeldFirstPerson = &fp, held
	stop, _, err := b.chargeEvent(tag, soundtags.LoopFirstPersonStopEvent)
	if err != nil {
		return ChargeSound{}, err
	}
	if len(stop.Layers) > 0 {
		c.StopFirstPerson = &stop
	}
	return c, nil
}

// chargeEvent extracts what one event of the tag plays, a layer per Play action's container, and
// which layers repeat until stopped. A Stop event's stop actions name the containers it ends, which
// EventLayerNodes gathers under the node 0: they are left out.
func (b *builder) chargeEvent(tag *announcer.Tag, eventOf func(*announcer.Tag) (uint32, uint32, bool)) (Footstep, []bool, error) {
	event, bankTag, ok := eventOf(tag)
	if !ok {
		return Footstep{}, nil, nil
	}
	bk, err := b.media.Bank(bankTag)
	if err != nil {
		return Footstep{}, nil, err
	}
	groups, delays, _, roots := b.media.EventLayerNodes(bk, event)
	mix := b.media.EventMediaMix(bk, event)
	var f Footstep
	var held []bool
	anyHeld, delayed := false, false
	for g, group := range groups {
		if roots[g] == 0 {
			continue
		}
		layer := b.appendMediaLayer(&f, bk, group, mix)
		if len(layer) == 0 {
			continue
		}
		f.Layers = append(f.Layers, layer)
		f.Delays = append(f.Delays, delays[g])
		h := repeatsForever(bk, roots[g])
		held = append(held, h)
		anyHeld, delayed = anyHeld || h, delayed || delays[g] != 0
	}
	if !delayed {
		f.Delays = nil
	}
	if !anyHeld {
		held = nil
	}
	return f, held, nil
}

// repeatsForever says whether the container `id` plays again until a Stop action ends it.
func repeatsForever(bk *wwise.Bank, id uint32) bool {
	n, ok := bk.LoopCount(id)
	return ok && n == 0
}
