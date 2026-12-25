// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"log/slog"
	"math"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"

	"github.com/JGtm/halo-infinite-film-decoder/damagetag"
	"github.com/JGtm/halo-infinite-film-decoder/killicon"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/build"
	"github.com/llampwall/infinite-theater-3d/internal/store"
	"github.com/llampwall/infinite-theater-3d/internal/weapons"
)

// sharedKillWeapons are the kill keys whose damage source several weapons share, with the
// weapons sharing it. The film names a kill's cause by its damage tag, and the Bandit and the
// Bandit Evo fire one: damage tag f3c1f9a8, "Bandit Evo / M392 Bandit", shared by its carriers
// (film-decoder damagetag/data/labels.tsv), mapped to hinf_bandit by the kill feed rule for
// killfeed-73 (killicon/data/rules.tsv). So the cause alone cannot tell them apart.
var sharedKillWeapons = map[string][]string{"hinf_bandit": {"hinf_bandit", "hinf_bandit_evo"}}

// sharedKillLabels are the damage tags whose label names several weapons with different kill
// feed icons ("A / B" in damagetag/data/labels.tsv), so the killicon rules give them no icon and
// no key (killicon/data/rules.tsv, "NOMS ALTERNATIFS ECARTES"): the weapons each label names.
// The killer's own shots name the one that fired, as for sharedKillWeapons.
var sharedKillLabels = map[string][]string{
	"Needler / Plasma Pistol":                        {"hinf_needler", "hinf_plasma_pistol"},
	"Disruptor / Shock Rifle / Shock Rifle (Ranked)": {"hinf_disruptor", "hinf_shock_rifle"},
	"CQS48 Bulldog / Mutilator":                      {"hinf_cqs48_bulldog", "hinf_mutilator"},
	"Gravity Hammer / Mutilator":                     {"hinf_gravity_hammer", "hinf_mutilator"},
	"Mangler / Ravager / Shock Rifle / Skewer":       {"hinf_mangler", "hinf_ravager", "hinf_shock_rifle", "hinf_skewer"},
}

// killSource is what a kill's stored details say about its damage source, read again with the
// current tables: the weapon key and kill feed sprite, and the weapons a shared source may be.
// A detail that carries its damage tag (build.KillDetail.SourceTag) is resolved from the tag
// with today's killicon rules, so a rule added after the match was stored applies to it; the
// sprites the build chose without a rule (splatter, environment) stay. A detail without a tag
// keeps what the build wrote.
func killSource(d build.KillDetail) (key, sprite string, candidates []string) {
	key, sprite = d.WeaponKey, d.KillfeedSprite
	tag, err := strconv.ParseUint(d.SourceTag, 16, 32)
	if err != nil || tag == 0 {
		return key, sprite, sharedKillWeapons[key]
	}
	if icon, ok := killicon.Lookup(uint32(tag)); ok {
		return icon.WeaponKey, icon.Sprite, sharedKillWeapons[icon.WeaponKey]
	}
	if l, ok := damagetag.Lookup(uint32(tag)); ok && sharedKillLabels[l.Name] != nil {
		return "", sprite, sharedKillLabels[l.Name]
	}
	return key, sprite, nil
}

// killWeaponWindowMs is how far before a kill the killer's last shot with one of the sharing
// weapons is looked for: the round that killed was fired at most this long before.
const killWeaponWindowMs = 3000

// killShot is one shot of a player: its instant on the document clock and its weapon key.
type killShot struct {
	ms  int64
	key string
}

// killLoadout is one loadout record of a life: from ms (document clock) until the life ends at
// ndMs, the weapon keys it carries.
type killLoadout struct {
	ms, endMs int64
	keys      []string
}

// killWeapons resolves kill keys for one match: each player's shots, by xuid, in time order.
// It is the one place a kill's weapon is resolved: the kill feed's events take it
// (decorateContextKills), and the ledger and its deaths read those events.
type killWeapons struct {
	shots map[string][]killShot
	// loadouts are each player's loadout records (the film's keyframes and birth loadouts):
	// the weapon keys carried from an instant, within one life.
	loadouts map[string][]killLoadout
	// originMs is the document's originMs: a context instant (ms after t0) is on the document
	// clock at context + t0 - originMs. Nil when the document has none (nothing resolves).
	originMs *int64
}

// resolve is a kill's weapon key. A key whose damage source several weapons share
// (sharedKillWeapons) is resolved by the killer's own shots: the film records each shot with
// the weapon that fired it, and the last one the killer fired with a sharing weapon at or
// before the kill (docMs, within killWeaponWindowMs) names it. When no shot does (the film did
// not record the killer's shots then), the killer's latest loadout record in the same life names
// it when it carries exactly one of the sharing weapons. Otherwise the key stays and `shared`
// lists the weapons it may be.
func (w *killWeapons) resolve(key, killer string, docMs int64) (resolved string, shared []string) {
	return w.resolveAmong(key, sharedKillWeapons[key], killer, docMs)
}

// resolveAmong is resolve with the sharing weapons given: those of a shared key, or those a
// shared label names (sharedKillLabels, where the key is empty).
func (w *killWeapons) resolveAmong(key string, candidates []string, killer string, docMs int64) (resolved string, shared []string) {
	if candidates == nil {
		return key, nil
	}
	if w != nil {
		shots := w.shots[killer]
		// The last shot at or before the kill.
		i := sort.Search(len(shots), func(i int) bool { return shots[i].ms > docMs })
		for j := i - 1; j >= 0 && shots[j].ms >= docMs-killWeaponWindowMs; j-- {
			if slices.Contains(candidates, shots[j].key) {
				return shots[j].key, nil
			}
		}
		var last *killLoadout
		for i := range w.loadouts[killer] {
			lo := &w.loadouts[killer][i]
			if lo.ms <= docMs && docMs <= lo.endMs && (last == nil || lo.ms >= last.ms) {
				last = lo
			}
		}
		if last != nil {
			var carried []string
			for _, k := range last.keys {
				if slices.Contains(candidates, k) && !slices.Contains(carried, k) {
					carried = append(carried, k)
				}
			}
			if len(carried) == 1 {
				return carried[0], nil
			}
		}
	}
	return key, candidates
}

// familyKeys maps a weapon family (8 lowercase hex digits) to its weapon_key, from the same
// tables the served document's labels use (weapons.LabelCatalog).
var familyKeys = sync.OnceValue(func() map[string]string {
	cat, err := weapons.LoadLabelCatalog()
	if err != nil {
		slog.Error("weapon label catalog for kill weapons", "err", err)
		return map[string]string{}
	}
	return cat.FamilyToKey
})

// weaponFamily is the family (8 lowercase hex digits) of a film weapon id: a shot's "0x" plus 16
// digits (family then variant) or a loadout's "0x" plus the 8-digit family.
func weaponFamily(id string) string {
	family := strings.TrimPrefix(strings.ToLower(id), "0x")
	if len(family) > 8 {
		family = family[:8]
	}
	return family
}

// newKillWeapons indexes a document's shots by the xuid of the life that fired them.
func newKillWeapons(doc *replay.ReplayDocument) *killWeapons {
	keys := familyKeys()
	w := &killWeapons{shots: map[string][]killShot{}, loadouts: map[string][]killLoadout{}, originMs: doc.OriginMs}
	interval := doc.FrameIntervalMS
	if interval <= 0 {
		interval = replay.DefaultFrameIntervalMS
	}
	bySlot := map[uint32][]*replay.Track{}
	for i := range doc.Tracks {
		t := &doc.Tracks[i]
		if t.XUID != "" {
			bySlot[t.Slot] = append(bySlot[t.Slot], t)
		}
	}
	for _, s := range doc.Shots {
		xuid := ""
		for _, t := range bySlot[s.Slot] {
			if s.T >= t.StartFrame && (t.EndFrame == 0 || s.T <= t.EndFrame) {
				xuid = t.XUID
				break
			}
		}
		if xuid == "" && len(bySlot[s.Slot]) == 1 {
			xuid = bySlot[s.Slot][0].XUID
		}
		key := keys[weaponFamily(s.Weapon)]
		if xuid == "" || key == "" {
			continue
		}
		w.shots[xuid] = append(w.shots[xuid], killShot{ms: int64(s.T) * int64(interval), key: key})
	}
	ms := func(frame int) int64 { return int64(frame) * int64(interval) }
	for _, lo := range doc.Loadouts {
		for _, t := range bySlot[lo.Slot] {
			if lo.T < t.StartFrame || (t.EndFrame != 0 && lo.T > t.EndFrame) {
				continue
			}
			end := int64(math.MaxInt64)
			if t.EndFrame != 0 {
				end = ms(t.EndFrame)
			}
			var carried []string
			for _, fam := range lo.W {
				if k := keys[weaponFamily(fam)]; k != "" {
					carried = append(carried, k)
				}
			}
			w.loadouts[t.XUID] = append(w.loadouts[t.XUID], killLoadout{ms: ms(lo.T), endMs: end, keys: carried})
			break
		}
	}
	for x := range w.shots {
		sort.SliceStable(w.shots[x], func(i, j int) bool { return w.shots[x][i].ms < w.shots[x][j].ms })
	}
	return w
}

// killWeaponsCache holds each match's resolver with the stamp of the files its document is made
// from (servedDocInputsStamp), so the document is decoded once per change.
var killWeaponsCache = struct {
	sync.Mutex
	byID map[string]killWeaponsEntry
}{byID: map[string]killWeaponsEntry{}}

type killWeaponsEntry struct {
	stamp string
	w     *killWeapons
}

// matchKillWeapons is the match's resolver from its document: doc when the caller has it decoded, else the
// stored one; nil when that cannot be read (kills then keep their keys).
func matchKillWeapons(root *store.Root, id string, doc *replay.ReplayDocument) *killWeapons {
	stamp := servedDocInputsStamp(root, id)
	killWeaponsCache.Lock()
	// Keyed by the store too: the stamp is sizes and times, which two stores can share.
	cacheKey := root.Dir() + "|" + id
	cached, ok := killWeaponsCache.byID[cacheKey]
	killWeaponsCache.Unlock()
	if ok && cached.stamp == stamp {
		return cached.w
	}
	var w *killWeapons
	if doc != nil {
		w = newKillWeapons(doc)
	} else if raw, err := root.LoadReplay(id); err == nil {
		if doc, err := decodeReplayDocument(raw); err == nil {
			w = newKillWeapons(doc)
		} else {
			slog.Warn("decode replay for kill weapons", "id", id, "err", err)
		}
	}
	killWeaponsCache.Lock()
	killWeaponsCache.byID[cacheKey] = killWeaponsEntry{stamp, w}
	killWeaponsCache.Unlock()
	return w
}

// resolveContext resolves a kill event of the context clock (ms after t0).
func (w *killWeapons) resolveContext(key, killer string, contextMs, t0 int64) (string, []string) {
	return w.resolveContextAmong(key, sharedKillWeapons[key], killer, contextMs, t0)
}

// resolveContextAmong is resolveContext with the sharing weapons given (resolveAmong).
func (w *killWeapons) resolveContextAmong(key string, candidates []string, killer string, contextMs, t0 int64) (string, []string) {
	if w == nil || w.originMs == nil {
		// No clock to place the kill on the shots: the key stays, with its candidates.
		return (*killWeapons)(nil).resolveAmong(key, candidates, killer, 0)
	}
	return w.resolveAmong(key, candidates, killer, contextMs+t0-*w.originMs)
}
