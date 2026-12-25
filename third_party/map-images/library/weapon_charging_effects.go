// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// LOCAL-CHANGE (Installation 08, new file): the charging effect of each of a weapon's triggers, the
// part of infinite-library's weapon_trigger_fields.go (ReadWeaponTriggerFields, ChargingEffect) the
// held-charge glow needs. weap root +0xcc0 "new triggers" (268-byte records), record +0x30
// "charging/charging effect" (effe reference). CONFIRMED (libtool tag c3542946 -grep charging):
// the Plasma Pistol's trigger 0 names effe 3515e05a, its charging time +0x20 reads 1.2 s;
// the Ravager c30d87c7 names f2f07715 (reticle-states.md section 3).
package library

import "fmt"

const (
	weapOffTriggers          = 0xcc0
	weapTriggerRecordSize    = 268
	triggerOffChargingTime   = 0x20
	triggerOffChargingEffect = 0x30
)

// TriggerCharging is one trigger's charging effect (0: none) and charging time (seconds).
type TriggerCharging struct {
	Effect uint32
	Time   float32
}

// ReadWeaponChargingEffects reads every "new triggers" record's charging effect and time of an
// already decompressed `weap` tag (GlobalID id); nil for a weapon without triggers.
func ReadWeaponChargingEffects(id uint32, tag []byte) ([]TriggerCharging, error) {
	n, err := newTagNavigator(tag)
	if err != nil {
		return nil, fmt.Errorf("library: weapon %08x: %w", id, err)
	}
	r, err := n.root()
	if err != nil {
		return nil, fmt.Errorf("library: weapon %08x: %w", id, err)
	}
	if size := len(n.bytes(r)); size != weapRootSize {
		return nil, fmt.Errorf("library: weapon %08x: root of %d bytes, %d measured", id, size, weapRootSize)
	}
	recs, nb, err := n.records(r, weapOffTriggers, weapTriggerRecordSize)
	if err != nil || nb == 0 {
		return nil, nil //nolint:nilerr // a weapon without a readable trigger block charges nothing
	}
	out := make([]TriggerCharging, 0, nb)
	for k := 0; k < nb; k++ {
		o := k * weapTriggerRecordSize
		c := TriggerCharging{Time: finite(f32At(recs, o+triggerOffChargingTime))}
		if x, g := tagRef(recs, o+triggerOffChargingEffect); g == groupEffect {
			c.Effect = x
		}
		out = append(out, c)
	}
	return out, nil
}

// ChargeScale is StringID "primary_charged", the object import that carries the first trigger's
// charge. Its evaluator (exe 0x143214170 -> 0x140613234) answers 1 - time left / charging time while
// the trigger charges and 1 once charged, 0 otherwise.
const ChargeScale uint32 = 0x2be313e6

// ReadWeaponChargeSound returns the looping sound (`lsnd`) the decompressed `weap` tag (GlobalID id)
// attaches with [ChargeScale] as its primary scale: the sound it makes while it charges (the Plasma
// Pistol's 61056194, the Ravager's 31826b4f). 0 for a weapon without one.
func ReadWeaponChargeSound(id uint32, tag []byte) (uint32, error) {
	n, err := newTagNavigator(tag)
	if err != nil {
		return 0, fmt.Errorf("library: weapon %08x: %w", id, err)
	}
	r, err := n.root()
	if err != nil {
		return 0, fmt.Errorf("library: weapon %08x: %w", id, err)
	}
	if size := len(n.bytes(r)); size < weapOffAttachments+weapAttachmentSize {
		return 0, fmt.Errorf("library: weapon %08x: root of %d bytes, too short for the shared object base", id, size)
	}
	att, na, err := n.records(r, weapOffAttachments, weapAttachmentSize)
	if err != nil {
		return 0, fmt.Errorf("library: weapon %08x attachments: %w", id, err)
	}
	for k := 0; k < na; k++ {
		o := k * weapAttachmentSize
		if s, g := tagRef(att, o+weapAttachOffType); s != 0 && g == groupSoundLoop && uint32(u32(att, o+weapAttachOffPrimary)) == ChargeScale {
			return s, nil
		}
	}
	return 0, nil
}
