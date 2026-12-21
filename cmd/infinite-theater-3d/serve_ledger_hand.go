// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_ledger_hand.go — THE WEAPON IN HAND, the viewer's rule ported for the ledger.
//
// The viewer's HUD weapon corner, its 3D weapon and its ammo counter all read the hand through ONE
// function, `weaponInHand` (web `features/match-replay/model/weaponInHand.ts`), over the document's
// own fields: the settled selector flips (`drawnWeapons`, cancelled swaps dropped), the per-shot
// magazine reads (`ammoReads` of src `delta`), the keyframe inventory's drawn emplacement
// (`inventory[].d`), the loadout rows refined by the dated weapon changes (`loadoutAt`,
// `rosterLogic.ts` + `changeRefine.ts`), the native pickups no weapon change saw, placed by the
// game's rule (`pickupPlacement.ts`), and the objective carries (skull, flag: no weapon in hand).
// This file is that rule, function for function, under the web's names (`hand*`), so the ledger
// names a scope-in's weapon by what the viewer shows in hand. A change to the web rule is a change
// here: the shared fixture testdata/hand_rule.json (read by TestHandRuleMatchesWebFixture and by the
// web's weaponInHand.fixture.test.ts) fails on whichever side moves alone.
//
// No game fact is new here: every constant (CANCELLED_SWAP_MAX_FRAMES, the spawn emplacement 0,
// the 5-frame pickup cover) is the web's, with the web's measurement behind it.

import (
	"math"
	"regexp"
	"sort"
	"strings"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

// handCancelledSwapMaxFrames is the web's CANCELLED_SWAP_MAX_FRAMES (weaponInHand.ts).
const handCancelledSwapMaxFrames = 8

// handEmplacementBirth is the web's EMPLACEMENT_BIRTH: the spawn weapon's emplacement.
const handEmplacementBirth = 0

// handTrack is the web's HandTrack: one life slot's dated hand reads, sorted by instant.
type handTrack struct {
	ms []float64
	w  []int
}

// handLoadout is the web's LoadoutReading (refined by the weapon changes).
type handLoadout struct {
	weapons []string
	age     int
	src     string
	k       []int // nil: the row does not place its weapons
}

// handInventory is the web's InventoryReading as initialInventory gives it.
type handInventory struct {
	state *replay.Inventory
	age   int
}

// handReader reads the hand on the document with a given list of weapon changes: the document's own
// (`handOn(doc)`, used to place the pickups) or with the placed pickups (`withPlacedPickups`).
type handReader struct {
	doc     *replay.ReplayDocument
	changes []replay.WeaponChange
	tracks  map[uint32]*handTrack
}

// newHandReaders returns the reader on the document itself and the one on the placed pickups.
func newHandReaders(doc *replay.ReplayDocument) (raw, placed *handReader) {
	tracks := handTracks(doc)
	raw = &handReader{doc: doc, changes: doc.WeaponChanges, tracks: tracks}
	placed = &handReader{doc: doc, changes: withPlacedPickups(raw), tracks: tracks}
	return raw, placed
}

// weaponInHand is the web's weaponInHand: the weapon id in hand (a family `0x%08X` or the row's
// spelling) and its emplacement, ok false when the film does not locate the hand.
func (h *handReader) weaponInHand(slot uint32, frame float64) (string, int, bool) {
	return h.handOn(slot, int(math.Floor(frame)))
}

func handFrameToMs(doc *replay.ReplayDocument, frame float64) float64 {
	if doc.FrameIntervalMS > 0 {
		return frame * float64(doc.FrameIntervalMS)
	}
	return frame / ledgerFallbackFPS * 1000
}

func (h *handReader) ms(frame int) float64 { return handFrameToMs(h.doc, float64(frame)) }

// lifeOf is the web's currentLifeOf.
func (h *handReader) lifeOf(slot uint32, frame int) *replay.Track {
	for i := range h.doc.Tracks {
		t := &h.doc.Tracks[i]
		if t.Slot != slot {
			continue
		}
		if s, e := trackWindow(t); frame >= s && frame <= e {
			return t
		}
	}
	return nil
}

// handSettledDrawnWeapons is the web's settledDrawnWeapons: the flips without the cancelled swaps.
func handSettledDrawnWeapons(doc *replay.ReplayDocument) []replay.DrawnWeapon {
	bySlot := map[uint32][]int{}
	var slots []uint32
	for i, d := range doc.DrawnWeapons {
		if d.D == nil {
			continue
		}
		if _, ok := bySlot[d.Slot]; !ok {
			slots = append(slots, d.Slot)
		}
		bySlot[d.Slot] = append(bySlot[d.Slot], i)
	}
	dropped := map[int]bool{}
	for _, slot := range slots {
		list := bySlot[slot]
		sort.SliceStable(list, func(a, b int) bool { return doc.DrawnWeapons[list[a]].T < doc.DrawnWeapons[list[b]].T })
		type change struct {
			flip    int
			repeats []int
		}
		var changes []change
		for _, i := range list {
			if n := len(changes); n > 0 && *doc.DrawnWeapons[changes[n-1].flip].D == *doc.DrawnWeapons[i].D {
				changes[n-1].repeats = append(changes[n-1].repeats, i)
			} else {
				changes = append(changes, change{flip: i})
			}
		}
		for i := 0; i+1 < len(changes); i++ {
			to, back := doc.DrawnWeapons[changes[i].flip], doc.DrawnWeapons[changes[i+1].flip]
			if back.T-to.T > handCancelledSwapMaxFrames {
				continue
			}
			fired := false
			for _, r := range doc.AmmoReads {
				if r.Slot == slot && r.Src == replay.GrenadeSrcDelta && r.W == *to.D && r.T >= to.T && r.T < back.T {
					fired = true
					break
				}
			}
			if fired {
				continue
			}
			dropped[changes[i].flip] = true
			for _, r := range changes[i].repeats {
				dropped[r] = true
			}
			dropped[changes[i+1].flip] = true
			i++
		}
	}
	if len(dropped) == 0 {
		return doc.DrawnWeapons
	}
	out := make([]replay.DrawnWeapon, 0, len(doc.DrawnWeapons)-len(dropped))
	for i, d := range doc.DrawnWeapons {
		if !dropped[i] {
			out = append(out, d)
		}
	}
	return out
}

// handTracks is the web's trackHand: each settled selector flip and each per-shot magazine read
// asserts the in-hand emplacement at its instant.
func handTracks(doc *replay.ReplayDocument) map[uint32]*handTrack {
	type read struct {
		ms float64
		w  int
	}
	found := map[uint32][]read{}
	for _, d := range handSettledDrawnWeapons(doc) {
		if d.D != nil {
			found[d.Slot] = append(found[d.Slot], read{handFrameToMs(doc, float64(d.T)), *d.D})
		}
	}
	for _, l := range doc.AmmoReads {
		if l.Src == replay.GrenadeSrcDelta && l.Mag != nil && (l.W == 0 || l.W == 1) {
			found[l.Slot] = append(found[l.Slot], read{float64(l.Ms), l.W})
		}
	}
	out := map[uint32]*handTrack{}
	for slot, list := range found {
		sort.SliceStable(list, func(a, b int) bool { return list[a].ms < list[b].ms })
		t := &handTrack{}
		for _, r := range list {
			t.ms = append(t.ms, r.ms)
			t.w = append(t.w, r.w)
		}
		out[slot] = t
	}
	return out
}

// handReadsBefore is the web's readsBefore: the number of dated reads at or before ms.
func handReadsBefore(events *handTrack, ms float64) int {
	if events == nil {
		return 0
	}
	return sort.Search(len(events.ms), func(i int) bool { return events.ms[i] > ms })
}

// handNearest is the web's nearestReading over n samples: the index of the nearest past sample of
// the slot inside [start, end], else (allowAhead) the nearest upcoming one; -1 when none.
func handNearest(n int, slotOf func(int) uint32, tOf func(int) int, slot uint32, frame, start, end int, allowAhead bool) (int, int) {
	best, bestAge, ahead, aheadAge := -1, 0, -1, 0
	for i := 0; i < n; i++ {
		if slotOf(i) != slot {
			continue
		}
		t := tOf(i)
		if t < start || t > end {
			continue
		}
		age := frame - t
		if age < 0 {
			if ahead < 0 || age > aheadAge {
				ahead, aheadAge = i, age
			}
			continue
		}
		if best < 0 || age < bestAge {
			best, bestAge = i, age
		}
	}
	if best >= 0 {
		return best, bestAge
	}
	if allowAhead {
		return ahead, aheadAge
	}
	return -1, 0
}

// loadoutAt is the web's loadoutAt (rosterLogic.ts), refined by refineWeaponsReading.
func (h *handReader) loadoutAt(slot uint32, frame int) *handLoadout {
	life := h.lifeOf(slot, frame)
	if life == nil {
		return nil
	}
	start, end := trackWindow(life)
	ls := h.doc.Loadouts
	hasBirth := false
	for _, l := range ls {
		if l.Slot == slot && l.Src == replay.LoadoutSrcBirth && l.T >= start && l.T <= end {
			hasBirth = true
			break
		}
	}
	i, age := handNearest(len(ls), func(i int) uint32 { return ls[i].Slot }, func(i int) int { return ls[i].T }, slot, frame, start, end, !hasBirth)
	if i < 0 {
		return nil
	}
	r := ls[i]
	base := &handLoadout{weapons: r.W, age: age, src: r.Src}
	if len(r.K) > 0 && len(r.K) == len(r.W) {
		base.k = r.K
	}
	return handRefine(base, h.changes, slot, frame)
}

var handHexFamily = regexp.MustCompile(`^[0-9a-fA-F]{1,8}$`)

// handFamilyKey is the web's familyKey (changeRefine.ts): a family's canonical `0x%08X`.
func handFamilyKey(w string) string {
	hex := w
	if strings.HasPrefix(w, "0x") || strings.HasPrefix(w, "0X") {
		hex = w[2:]
	}
	if !handHexFamily.MatchString(hex) {
		return w
	}
	return "0x" + strings.Repeat("0", 8-len(hex)) + strings.ToUpper(hex)
}

// handRefine is the web's refineWeaponsReading: the dated weapon changes since the reading.
func handRefine(base *handLoadout, changes []replay.WeaponChange, slot uint32, frame int) *handLoadout {
	if base.age < 0 || len(changes) == 0 {
		return base
	}
	readFrame := frame - base.age
	var due []replay.WeaponChange
	for _, c := range changes {
		if c.Slot == slot && c.T > readFrame && c.T <= frame {
			due = append(due, c)
		}
	}
	sort.SliceStable(due, func(a, b int) bool { return due[a].T < due[b].T })
	row := &handRow{weapons: append([]string(nil), base.weapons...), placed: base.k != nil}
	if row.placed {
		row.k = append([]int{}, base.k...)
	}
	applied := -1
	for _, c := range due {
		if row.apply(c) {
			applied = c.T
		}
	}
	if applied < 0 {
		return base
	}
	out := &handLoadout{weapons: row.weapons, age: frame - applied}
	if row.placed {
		out.k = row.k
	}
	return out
}

// handRow is the web's Row: a row being refined, `placed` when it carries its emplacements.
type handRow struct {
	weapons []string
	k       []int
	placed  bool
}

func handIndexOf(list []int, v int) int {
	for i, x := range list {
		if x == v {
			return i
		}
	}
	return -1
}

// apply is the web's applyChange.
func (r *handRow) apply(c replay.WeaponChange) bool {
	if c.W != "" && c.From != "" {
		from := handFamilyKey(c.From)
		at := -1
		if r.placed && c.K != nil {
			if f := handIndexOf(r.k, *c.K); f >= 0 && handFamilyKey(r.weapons[f]) == from {
				at = f
			}
		}
		if at < 0 {
			for i, w := range r.weapons {
				if handFamilyKey(w) == from {
					at = i
					break
				}
			}
		}
		if at < 0 {
			return false
		}
		r.weapons[at] = handFamilyKey(c.W)
		return true
	}
	if c.W != "" && c.K != nil {
		at := -1
		if r.placed {
			at = handIndexOf(r.k, *c.K)
		} else if *c.K < len(r.weapons) {
			at = *c.K
		}
		if at >= 0 {
			r.weapons[at] = handFamilyKey(c.W)
			return true
		}
	}
	if !r.placed || c.K == nil {
		return false
	}
	if c.W != "" {
		if handIndexOf(r.k, *c.K) >= 0 || *c.K != len(r.weapons) {
			return false
		}
		for i, e := range r.k {
			if e != i {
				return false
			}
		}
		r.weapons = append(r.weapons, handFamilyKey(c.W))
		r.k = append(r.k, *c.K)
		return true
	}
	at := handIndexOf(r.k, *c.K)
	if at < 0 || at != len(r.weapons)-1 {
		return false
	}
	if c.From != "" && handFamilyKey(r.weapons[at]) != handFamilyKey(c.From) {
		return false
	}
	r.weapons = r.weapons[:at]
	r.k = r.k[:at]
	return true
}

// carriedObjectAt is the web's carriedObjectAt (skull carries, flag spans naming the player).
func (h *handReader) carriedObjectAt(xuid string, frame int) bool {
	if xuid == "" {
		return false
	}
	for _, c := range h.doc.SkullCarries {
		if c.XUID == xuid && frame >= c.T0 && frame <= c.T1 {
			return true
		}
	}
	for _, f := range h.doc.FlagCarries {
		for _, sp := range f.Spans {
			if sp.XUID != nil && *sp.XUID == xuid && (sp.State == replay.FlagStateCarried || sp.State == replay.FlagStateCarriedOpen) && frame >= sp.T0 && frame <= sp.T1 {
				return true
			}
		}
	}
	return false
}

// initialInventory is the web's initialInventory: the nearest reading within one frame before the
// life's start through its end, refused when empty.
func (h *handReader) initialInventory(slot uint32, frame, start, end int) *handInventory {
	inv := h.doc.Inventory
	i, age := handNearest(len(inv), func(i int) uint32 { return inv[i].Slot }, func(i int) int { return inv[i].T }, slot, frame, start-1, end, true)
	if i < 0 || inv[i].Empty != "" {
		return nil
	}
	return &handInventory{state: &inv[i], age: age}
}

// handOn is the web's handOn: weaponInHand on this reader's weapon changes.
func (h *handReader) handOn(slot uint32, frame int) (string, int, bool) {
	life := h.lifeOf(slot, frame)
	if life == nil || h.carriedObjectAt(life.XUID, frame) {
		return "", 0, false
	}
	events := h.tracks[slot]
	start, end := trackWindow(life)
	lo := h.loadoutAt(slot, frame)
	if lo == nil {
		return h.weaponFromShots(slot, frame, start, end, events)
	}
	inv := h.initialInventory(slot, frame, start, end)
	ms := h.ms(frame)
	startMs := h.ms(start)
	count := handReadsBefore(events, ms)
	index := count - 1
	none := math.Inf(-1)
	eventMs := none
	if index >= 0 && events.ms[index] >= startMs-(h.ms(1)-h.ms(0)) {
		eventMs = events.ms[index]
	}
	invMs := none
	if inv != nil {
		invMs = h.ms(inv.state.T)
	}
	invFuture := inv != nil && inv.age < 0
	if eventMs == none && !(inv != nil && inv.age >= 0) {
		if k, ok := h.birthHand(slot, frame, start, lo); ok && k < len(lo.weapons) && lo.weapons[k] != "" {
			return lo.weapons[k], k, true
		}
	}
	d := -1
	if invFuture {
		if eventMs != none {
			d = events.w[index]
		} else if inv != nil && handInBirthLoadout(lo, inv) {
			d = *inv.state.D
		}
	} else if eventMs >= invMs && eventMs != none {
		d = events.w[index]
	} else if inv != nil && inv.state.D != nil {
		d = *inv.state.D
	}
	if d == 0 || d == 1 {
		if id := h.weaponOfEmplacement(slot, frame, lo, d, start); id != "" {
			return id, d, true
		}
		if eventMs == none {
			if k, ok := h.uniqueWeaponEmplacement(slot, frame, start, lo); ok {
				if id := h.weaponOfEmplacement(slot, frame, lo, k, start); id != "" {
					return id, k, true
				}
			}
		}
		if id := h.weaponOfShot(slot, frame, start, d, end, events); id != "" {
			return id, d, true
		}
	}
	if eventMs != none || (inv != nil && inv.age >= 0) {
		return "", 0, false
	}
	nextW, nextMs, hasNext := 0, 0.0, false
	if events != nil && count < len(events.ms) && events.ms[count] <= h.ms(end) {
		nextW, nextMs, hasNext = events.w[count], events.ms[count], true
	}
	k, ok := h.beforeFirstRead(slot, frame, start, lo, hasNext, nextW, nextMs)
	if !ok {
		return "", 0, false
	}
	if id := h.weaponOfEmplacement(slot, frame, lo, k, start); id != "" {
		return id, k, true
	}
	return "", 0, false
}

// changeBetween is the web's changeBetween: a weapon change of the slot in [from, toMs].
func (h *handReader) changeBetween(slot uint32, from int, toMs float64) bool {
	for _, c := range h.changes {
		if c.Slot == slot && c.T >= from && h.ms(c.T) <= toMs {
			return true
		}
	}
	return false
}

// birthHand is the web's birthHand.
func (h *handReader) birthHand(slot uint32, frame, birth int, lo *handLoadout) (int, bool) {
	if lo.src != replay.LoadoutSrcBirth || lo.k == nil {
		return 0, false
	}
	if h.changeBetween(slot, birth, h.ms(frame)) {
		return 0, false
	}
	k := handIndexOf(lo.k, handEmplacementBirth)
	return k, k >= 0
}

// handAt is the web's handAt.
func (h *handReader) handAt(slot uint32, frame, birth int, events *handTrack) (int, bool) {
	ms := h.ms(frame)
	if i := handReadsBefore(events, ms) - 1; i >= 0 && events.ms[i] >= h.ms(birth) {
		return events.w[i], true
	}
	if h.changeBetween(slot, birth, ms) {
		return 0, false
	}
	return handEmplacementBirth, true
}

// weaponFromShots is the web's weaponFromShots: a life no loadout reading covers.
func (h *handReader) weaponFromShots(slot uint32, frame, birth, end int, events *handTrack) (string, int, bool) {
	d, ok := h.handAt(slot, frame, birth, events)
	if !ok || (d != 0 && d != 1) {
		return "", 0, false
	}
	if id := h.weaponOfShot(slot, frame, birth, d, end, events); id != "" {
		return id, d, true
	}
	return "", 0, false
}

var handShotFamily = regexp.MustCompile(`(?i)^0x([0-9a-f]{8})`)

// weaponOfShot is the web's weaponOfShot: the family the closest qualifying on-foot shot names.
func (h *handReader) weaponOfShot(slot uint32, frame, birth, d, end int, events *handTrack) string {
	best, bestGap := "", -1
	for _, s := range h.doc.Shots {
		if s.Slot != slot || s.Vehicle != nil || s.Weapon == "" || s.T < birth || s.T > end {
			continue
		}
		gap := s.T - frame
		if gap < 0 {
			gap = -gap
		}
		if bestGap >= 0 && gap >= bestGap {
			continue
		}
		if w, ok := h.handAt(slot, s.T, birth, events); !ok || w != d {
			continue
		}
		from, to := s.T, frame
		if s.T > frame {
			from, to = frame, s.T
		}
		changed := false
		for _, c := range h.changes {
			if c.Slot == slot && c.K != nil && *c.K == d && c.T > from && c.T <= to {
				changed = true
				break
			}
		}
		if changed {
			continue
		}
		best, bestGap = s.Weapon, gap
		if m := handShotFamily.FindStringSubmatch(s.Weapon); m != nil {
			best = "0x" + strings.ToUpper(m[1])
		}
	}
	return best
}

var handBareFamily = regexp.MustCompile(`(?i)^[0-9a-f]{8}$`)

// weaponOfEmplacement is the web's weaponOfEmplacement.
func (h *handReader) weaponOfEmplacement(slot uint32, frame int, lo *handLoadout, d, birth int) string {
	if d < len(lo.weapons) && lo.weapons[d] != "" {
		return lo.weapons[d]
	}
	latest := -1
	w := ""
	for _, c := range h.changes {
		if c.Slot == slot && c.K != nil && *c.K == d && c.T >= birth && c.T <= frame && c.T > latest {
			latest, w = c.T, c.W
		}
	}
	if w == "" {
		return ""
	}
	if handBareFamily.MatchString(w) {
		return "0x" + strings.ToUpper(w)
	}
	return w
}

// handInBirthLoadout is the web's inBirthLoadout.
func handInBirthLoadout(lo *handLoadout, inv *handInventory) bool {
	if inv.state.D == nil {
		return false
	}
	d := *inv.state.D
	return (d == 0 || d == 1) && lo.src == replay.LoadoutSrcBirth && d < len(lo.weapons) && lo.weapons[d] != ""
}

// beforeFirstRead is the web's beforeFirstRead.
func (h *handReader) beforeFirstRead(slot uint32, frame, birth int, lo *handLoadout, hasNext bool, nextW int, nextMs float64) (int, bool) {
	if hasNext && (nextW == 0 || nextW == 1) && !h.changeBetween(slot, birth, nextMs) {
		return nextW, true
	}
	if k, ok := h.spawnWeaponEmplacement(slot, frame, birth, lo); ok {
		return k, true
	}
	return h.uniqueWeaponEmplacement(slot, frame, birth, lo)
}

// spawnWeaponEmplacement is the web's spawnWeaponEmplacement.
func (h *handReader) spawnWeaponEmplacement(slot uint32, frame, birth int, lo *handLoadout) (int, bool) {
	birthMs := h.ms(birth)
	readMs := h.ms(max(frame, frame-lo.age))
	cand := -1
	n := 0
	for k, id := range lo.weapons {
		if (k != 0 && k != 1) || id == "" {
			continue
		}
		taken := false
		for _, c := range h.changes {
			if c.Slot == slot && c.Kind == replay.WeaponTaken && c.K != nil && *c.K == k && h.ms(c.T) >= birthMs && h.ms(c.T) <= readMs {
				taken = true
				break
			}
		}
		if !taken {
			cand = k
			n++
		}
	}
	if n != 1 {
		return 0, false
	}
	frameMs := h.ms(frame)
	for _, c := range h.changes {
		if c.Slot == slot && c.K != nil && *c.K == cand && c.Kind != replay.WeaponTaken && h.ms(c.T) >= birthMs && h.ms(c.T) <= frameMs {
			return 0, false
		}
	}
	return cand, true
}

// uniqueWeaponEmplacement is the web's uniqueWeaponEmplacement.
func (h *handReader) uniqueWeaponEmplacement(slot uint32, frame, birth int, lo *handLoadout) (int, bool) {
	first, n := "", 0
	for _, w := range lo.weapons {
		if w != "" {
			if n == 0 {
				first = w
			}
			n++
		}
	}
	if n != 1 {
		return 0, false
	}
	k := -1
	for i, w := range lo.weapons {
		if w == first {
			k = i
			break
		}
	}
	readMs := h.ms(max(frame, frame-lo.age))
	if (k == 0 || k == 1) && !h.changeBetween(slot, birth, readMs) {
		return k, true
	}
	return 0, false
}

// handUpperKey is pickupPlacement.ts's weaponKey: one spelling (`0x`, upper case).
var handHexID = regexp.MustCompile(`(?i)^(0x)?[0-9a-f]+$`)

func handUpperKey(id string) string {
	if handHexID.MatchString(id) {
		return "0x" + strings.ToUpper(strings.TrimPrefix(strings.ToLower(id), "0x"))
	}
	return id
}

// handPickupEffect is the web's PickupEffect; emplacement -1 for 'unknown'.
type handPickupEffect struct {
	t           int
	w           string
	effect      string
	emplacement int
}

// pickupEffects is the web's pickupEffects (pickupPlacement.ts) for one life with a birth loadout.
func (h *handReader) pickupEffects(track *replay.Track, weapons map[int]string) []handPickupEffect {
	start, end := trackWindow(track)
	inLife := func(slot uint32, t int) bool { return slot == track.Slot && t >= start && t <= end }
	type event struct {
		t      int
		change *replay.WeaponChange
		pickup *replay.Pickup
	}
	var events []event
	for i := range h.doc.WeaponChanges {
		if c := &h.doc.WeaponChanges[i]; inLife(c.Slot, c.T) {
			events = append(events, event{t: c.T, change: c})
		}
	}
	for i := range h.doc.Pickups {
		p := &h.doc.Pickups[i]
		if p.Kind != replay.PickupWeapon || !inLife(p.Slot, p.T) {
			continue
		}
		covered := false
		for _, c := range h.doc.WeaponChanges {
			if c.Kind != replay.WeaponDropped && c.Slot == p.Slot && c.W == p.W && c.T-p.T <= 5 && p.T-c.T <= 5 {
				covered = true
				break
			}
		}
		if !covered {
			events = append(events, event{t: p.T, pickup: p})
		}
	}
	sort.SliceStable(events, func(a, b int) bool {
		if events[a].t != events[b].t {
			return events[a].t < events[b].t
		}
		return events[a].change != nil && events[b].change == nil
	})
	carried := map[int]string{}
	for _, e := range []int{0, 1} {
		if id := weapons[e]; id != "" {
			carried[e] = id
		}
	}
	followed := true
	var out []handPickupEffect
	for _, ev := range events {
		if c := ev.change; c != nil {
			switch {
			case c.K == nil:
				followed = false
			case *c.K != 0 && *c.K != 1:
			case c.Kind == replay.WeaponDropped:
				delete(carried, *c.K)
			case c.W != "":
				carried[*c.K] = handUpperKey(c.W)
			default:
				followed = false
			}
			continue
		}
		p := ev.pickup
		w := strings.ToLower(strings.TrimPrefix(strings.ToLower(p.W), "0x"))
		if !followed {
			out = append(out, handPickupEffect{t: p.T, w: w, effect: "unknown", emplacement: -1})
			continue
		}
		id := handUpperKey(p.W)
		refilled := false
		for _, e := range []int{0, 1} {
			if carried[e] == id {
				out = append(out, handPickupEffect{t: p.T, w: w, effect: "refill", emplacement: e})
				refilled = true
			}
		}
		if refilled {
			continue
		}
		var empty []int
		for _, e := range []int{0, 1} {
			if _, ok := carried[e]; !ok {
				empty = append(empty, e)
			}
		}
		if len(empty) == 1 {
			carried[empty[0]] = id
			out = append(out, handPickupEffect{t: p.T, w: w, effect: "fill", emplacement: empty[0]})
			continue
		}
		if len(empty) == 0 && p.T-1 >= start {
			if _, hand, ok := h.handOn(p.Slot, p.T-1); ok && (hand == 0 || hand == 1) {
				carried[hand] = id
				out = append(out, handPickupEffect{t: p.T, w: w, effect: "replace", emplacement: hand})
				continue
			}
		}
		followed = false
		out = append(out, handPickupEffect{t: p.T, w: w, effect: "unknown", emplacement: -1})
	}
	return out
}

// withPlacedPickups is the web's withPlacedPickups: the weapon changes plus each placed pickup that
// put a new weapon into an emplacement (an 'unknown' one without an emplacement), sorted by frame.
func withPlacedPickups(raw *handReader) []replay.WeaponChange {
	var extra []replay.WeaponChange
	for i := range raw.doc.Tracks {
		track := &raw.doc.Tracks[i]
		start, end := trackWindow(track)
		var birth *replay.Loadout
		for j := range raw.doc.Loadouts {
			l := &raw.doc.Loadouts[j]
			if l.Slot == track.Slot && l.T >= start && l.T <= end && l.Src == replay.LoadoutSrcBirth {
				birth = l
				break
			}
		}
		if birth == nil {
			continue
		}
		weapons := map[int]string{}
		for j, id := range birth.W {
			k := j
			if j < len(birth.K) {
				k = birth.K[j]
			}
			weapons[k] = handUpperKey(id)
		}
		for _, fx := range raw.pickupEffects(track, weapons) {
			if fx.effect == "refill" {
				continue
			}
			c := replay.WeaponChange{T: fx.t, Slot: track.Slot, Kind: replay.WeaponTaken, W: fx.w}
			if fx.emplacement >= 0 {
				k := fx.emplacement
				c.K = &k
			}
			extra = append(extra, c)
		}
	}
	if len(extra) == 0 {
		return raw.doc.WeaponChanges
	}
	all := append(append([]replay.WeaponChange(nil), raw.doc.WeaponChanges...), extra...)
	sort.SliceStable(all, func(a, b int) bool { return all[a].T < all[b].T })
	return all
}
