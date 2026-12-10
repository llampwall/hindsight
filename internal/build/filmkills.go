// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package build

// filmkills.go — the kills a film declares when its highlights chunk is missing or refused, so it
// has no kill feed and no death feed. What the film does carry throughout is each player's
// statborg counters (comp 2 A kills, comp 2 B deaths). A kill is one slot's kills counter stepping
// up at the same instant another slot's deaths counter steps up; a death step with no kill step
// beside it is a death nobody is credited with (a suicide, a fall), published with no killer. This
// file only reads the steps; naming the slots is the open part.

import (
	"context"
	"log/slog"
	"math"
	"sort"
	"strconv"

	"github.com/JGtm/halo-infinite-film-decoder/damagetag"
	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// statStep is one unit gained by a slot's kills or deaths counter, at the record's film-clock ms.
type statStep struct {
	TimeMS int
	Slot   int
	Kill   bool // true: comp 2 A stepped (a kill); false: comp 2 B stepped (a death)
}

// statborgSteps unrolls every slot's kills and deaths counters into one step per unit gained,
// per round (a counter restarts at zero each round). A counter that goes down (a suicide takes
// a kill back) yields no step.
func statborgSteps(recs []types.StatRecord) []statStep {
	type key struct{ slot, round int }
	ordered := append([]types.StatRecord(nil), recs...)
	sort.SliceStable(ordered, func(i, j int) bool { return ordered[i].TimeMS < ordered[j].TimeMS })
	last := map[key][2]int64{}
	var out []statStep
	for _, r := range ordered {
		c, ok := r.Comps[statKillsComp]
		if !ok {
			continue
		}
		k := key{r.Slot, r.Round}
		prev := last[k]
		for n := prev[0]; n < c.A && c.A-prev[0] <= 50; n++ {
			out = append(out, statStep{TimeMS: r.TimeMS, Slot: r.Slot, Kill: true})
		}
		for n := prev[1]; n < c.B && c.B-prev[1] <= 50; n++ {
			out = append(out, statStep{TimeMS: r.TimeMS, Slot: r.Slot})
		}
		last[k] = [2]int64{c.A, c.B}
	}
	return out
}

// statKill is a death step paired with the kill step that credits it: Killer is -1 when no other
// slot's kills counter stepped within the pairing window (no killer is guessed), and Ambiguous is
// set when more than one did (the killer is then left unknown too).
type statKill struct {
	TimeMS    int
	Victim    int
	Killer    int
	Ambiguous bool
}

// statPairWindowMS bounds how far apart the killer's and the victim's counter records may be
// dated and still be one kill.
const statPairWindowMS = 150

// statborgKills pairs every death step with the kill steps of other slots inside the window. Each
// kill step credits at most one death.
func statborgKills(steps []statStep) []statKill {
	var kills, deaths []statStep
	for _, s := range steps {
		if s.Kill {
			kills = append(kills, s)
		} else {
			deaths = append(deaths, s)
		}
	}
	used := make([]bool, len(kills))
	out := make([]statKill, 0, len(deaths))
	for _, d := range deaths {
		k := statKill{TimeMS: d.TimeMS, Victim: d.Slot, Killer: -1}
		var cands []int
		for i, s := range kills {
			if used[i] || s.Slot == d.Slot || abs(s.TimeMS-d.TimeMS) > statPairWindowMS {
				continue
			}
			cands = append(cands, i)
		}
		switch {
		case len(cands) == 1:
			used[cands[0]] = true
			k.Killer = kills[cands[0]].Slot
		case len(cands) > 1:
			k.Ambiguous = true
		}
		out = append(out, k)
	}
	return out
}

// Pairing a counter step with the document: the damage that killed is dated within
// filmDamageWindowMS of the victim's deaths step, and the victim's life ends (its last point,
// tracks_fin_de_vie.go: 0 to several seconds before the death while the death feed is absent)
// within filmLifeEndBeforeMS before it, or filmDamageWindowMS after.
//
// When no damage on a life ending there names the source (the life runs on past the death), the
// fatal source is the latest damage by the killer on any life of the victim's player from
// filmSourceBeforeMS before the death to filmDamageWindowMS after it (fatalSource, playerDamages).
const (
	filmDamageWindowMS  = 300
	filmLifeEndBeforeMS = 5000
	filmSourceBeforeMS  = 1000
	filmBlastBeforeMS   = 1000
)

// filmKillResult is what the film kill reading publishes: the causes, the statborg slot names
// (for the score lines), and the tallies the build logs.
type filmKillResult struct {
	Causes                                  []replay.KillCause
	Sources                                 []filmSource // Sources[i] is the fatal damage of Causes[i]
	Slots                                   map[int]string
	Deaths, Named, ByCounter, ByDamage, Unk int
	ByBlast                                 int // sources named by the killer's grenade blast
}

// filmKills reads the kills of a document whose film has no kill feed. Each statborg deaths
// step is a death; its victim slot is named by the lives the film declares: the damage dated at
// that instant on a life that ends there names the life's player (xuid, or the bot's `bid(N.0)`
// from the document's roster), and a slot takes the player most of its deaths name (twice the
// next; at least two unless no other player is named for it). The killer is the slot whose kills counter stepped with it (statborgKills); when
// none or several did, the same damage's responsible life (`by`) names it, as a second source;
// otherwise the killer stays empty. A death whose victim slot is not named is not published.
func filmKills(doc *replay.ReplayDocument, recs []types.StatRecord) filmKillResult {
	var out filmKillResult
	if doc == nil || doc.OriginMs == nil || doc.FrameIntervalMS <= 0 || len(recs) == 0 {
		return out
	}
	origin, step := int(*doc.OriginMs), doc.FrameIntervalMS
	bidOf := map[string]string{}
	for _, r := range doc.Roster {
		if r.Bot && r.Bid != "" {
			bidOf[r.Name] = r.Bid
		}
	}
	idOf := func(t *replay.Track) string {
		if t.XUID != "" {
			return t.XUID
		}
		return bidOf[t.Bot]
	}
	bySlot := map[uint32][]int{}
	for i := range doc.Tracks {
		bySlot[doc.Tracks[i].Slot] = append(bySlot[doc.Tracks[i].Slot], i)
	}
	lifeAt := func(slot uint32, frame int) *replay.Track {
		for _, i := range bySlot[slot] {
			t := &doc.Tracks[i]
			if t.StartFrame <= frame && frame <= t.EndFrame+filmDamageWindowMS/step {
				return t
			}
		}
		return nil
	}
	dmg := append([]replay.Damage(nil), doc.Damage...)
	sort.SliceStable(dmg, func(i, j int) bool { return dmg[i].T < dmg[j].T })
	// toLethal reads one damage on life t: its player, its responsible life's, its source.
	toLethal := func(d replay.Damage, t *replay.Track) lethal {
		l := lethal{victim: idOf(t), category: d.Category, frame: d.T}
		l.src, _ = EffectTag(d.Effect)
		if d.By != 0 && d.By != d.Slot {
			if k := lifeAt(d.By, d.T); k != nil {
				l.killer = idOf(k)
			}
		}
		return l
	}
	// lethalAt lists, per death instant, the damages on a life that ends there.
	lethalAt := func(ms int) []lethal {
		f := (ms - origin) / step
		w := filmDamageWindowMS / step
		lo := sort.Search(len(dmg), func(i int) bool { return dmg[i].T >= f-w })
		var res []lethal
		for i := lo; i < len(dmg) && dmg[i].T <= f+w; i++ {
			t := lifeAt(dmg[i].Slot, dmg[i].T)
			if t == nil || t.EndFrame < f-filmLifeEndBeforeMS/step || t.EndFrame > f+w {
				continue
			}
			if l := toLethal(dmg[i], t); l.victim != "" {
				res = append(res, l)
			}
		}
		return res
	}
	// playerDamages lists the damages dated from fromMs to toMs on any life of one player, whatever
	// that life's end: a bot's life on a film whose kill feed is missing is often not cut at its
	// death (aa631d34: 253 of the 255 deaths whose fatal damage lethalAt missed, with a damage
	// within 1 s, are on a life that runs on past the death), so lethalAt sees none of its hits.
	playerDamages := func(id string, fromMs, toMs int) []lethal {
		lo := sort.Search(len(dmg), func(i int) bool { return origin+dmg[i].T*step >= fromMs })
		var res []lethal
		for i := lo; i < len(dmg) && origin+dmg[i].T*step <= toMs; i++ {
			if t := lifeAt(dmg[i].Slot, dmg[i].T); t != nil && idOf(t) == id {
				res = append(res, toLethal(dmg[i], t))
			}
		}
		return res
	}
	// grenadeAfter says whether a grenade the killer threw (or one whose thrower is not named)
	// explodes in (from, to], frames: its flight's explosion, its detonation without flight, else
	// its throw. The thrower is the life on the throw's slot, else the roster entry of its film index.
	byIndex := map[int]string{}
	for _, r := range doc.Roster {
		if r.XUID != "" {
			byIndex[r.FilmIndex] = r.XUID
		} else if r.Bid != "" {
			byIndex[r.FilmIndex] = r.Bid
		}
	}
	blasts := grenadeBlasts(doc, func(g replay.Grenade) string {
		if g.Slot != 0 {
			if t := lifeAt(g.Slot, g.T); t != nil && idOf(t) != "" {
				return idOf(t)
			}
		}
		return byIndex[g.Idx]
	})
	lives := map[string][]int{}
	for i := range doc.Tracks {
		if id := idOf(&doc.Tracks[i]); id != "" {
			lives[id] = append(lives[id], i)
		}
	}
	// posAt is the player's position at a frame: the nearest point of the life covering it.
	posAt := func(id string, frame int) (replay.Point, bool) {
		for _, i := range lives[id] {
			t := &doc.Tracks[i]
			if frame < t.StartFrame || frame > t.EndFrame || len(t.Points) == 0 {
				continue
			}
			j := sort.Search(len(t.Points), func(j int) bool { return t.Points[j].T >= frame })
			if j == len(t.Points) || (j > 0 && frame-t.Points[j-1].T < t.Points[j].T-frame) {
				j--
			}
			return t.Points[j], true
		}
		return replay.Point{}, false
	}
	// reaches says whether a blast reaches the victim at its frame: false only when its grenade's
	// damage radius, its position and the victim's are all known and the victim is beyond it.
	reaches := func(b grenadeBlast, victim string) bool {
		r, ok := grenadeReach[b.rank]
		if !ok || !b.pos {
			return true
		}
		p, ok := posAt(victim, b.frame)
		if !ok {
			return true
		}
		return b.dist(p) <= r
	}
	grenadeAfter := func(killer, victim string, from, to int) bool {
		for _, b := range blasts {
			if (b.owner == "" || b.owner == killer) && b.frame > from && b.frame <= to && reaches(b, victim) {
				return true
			}
		}
		return false
	}
	// grenadeKill is the source of the latest grenade, thrown by the killer or by a thrower the film
	// does not name (a bot's throw carries film index 28 or 29, which no roster entry holds: aa631d34),
	// whose blast in [from, to] frames is known to reach the victim (radius, blast and victim positions
	// all read), and whose type's kill source is known (grenadeKillSource); 0 when none. A throw named
	// for another player is never taken.
	grenadeKill := func(killer, victim string, from, to int) uint32 {
		var tag uint32
		for _, b := range blasts {
			src, ok := grenadeKillSource[b.rank]
			r, rok := grenadeReach[b.rank]
			if !ok || !rok || !b.pos || (b.owner != "" && b.owner != killer) || b.frame < from || b.frame > to {
				continue
			}
			if p, ok := posAt(victim, b.frame); ok && b.dist(p) <= r {
				tag = src
			}
		}
		return tag
	}
	kills := statborgKills(statborgSteps(recs))
	votes := map[int]map[string]int{}
	seen := make([][]lethal, len(kills))
	for i, k := range kills {
		seen[i] = lethalAt(k.TimeMS)
		once := map[string]bool{}
		for _, l := range seen[i] {
			if once[l.victim] {
				continue
			}
			once[l.victim] = true
			if votes[k.Victim] == nil {
				votes[k.Victim] = map[string]int{}
			}
			votes[k.Victim][l.victim]++
		}
	}
	out.Slots = map[int]string{}
	taken := map[string]int{}
	for slot, v := range votes {
		best, second, who := 0, 0, ""
		for id, n := range v {
			switch {
			case n > best || (n == best && id < who):
				best, second, who = n, best, id
			case n > second:
				second = n
			}
		}
		// One death named by its hit is enough while no other player is named for the slot (early in
		// the match a player has died once); otherwise the best must be at least two and twice the next.
		if best >= 2*second && (best >= 2 || second == 0) {
			out.Slots[slot] = who
			taken[who]++
		}
	}
	for slot, who := range out.Slots {
		if taken[who] > 1 {
			delete(out.Slots, slot) // two slots claim one player: neither is named
		}
	}
	out.Deaths = len(kills)
	prevDeath := map[int]int{}
	for i, k := range kills {
		// The fatal damage is looked for back to filmSourceBeforeMS before the death, never before the
		// victim's previous death (that death's own window).
		from := k.TimeMS - filmSourceBeforeMS
		if p, ok := prevDeath[k.Victim]; ok && p+filmDamageWindowMS > from {
			from = p + filmDamageWindowMS
		}
		prevDeath[k.Victim] = k.TimeMS
		victim := out.Slots[k.Victim]
		if victim == "" {
			continue
		}
		out.Named++
		c := replay.KillCause{FeedMs: k.TimeMS, Victim: victim, Class: "unknown", Source: "statborg"}
		if k.Killer >= 0 && out.Slots[k.Killer] != "" {
			c.Killer = out.Slots[k.Killer]
			out.ByCounter++
		} else if by := damageKiller(seen[i], victim); by != "" {
			c.Killer, c.Source = by, "statborg+damage"
			out.ByDamage++
		} else {
			out.Unk++
		}
		src := fatalSource(seen[i], victim, c.Killer)
		if src.Tag == 0 && c.Killer != "" {
			// Only with a credited killer, and never when one of the killer's grenades may have
			// exploded after that hit: the film writes no damage message for a grenade's blast
			// (aa631d34: a frag kill took the Bandit hit before it), so the hit is not the fatal one.
			ls := playerDamages(victim, from, k.TimeMS+filmDamageWindowMS)
			if s := fatalSource(ls, victim, c.Killer); s.Tag != 0 &&
				!grenadeAfter(c.Killer, victim, lastHitFrame(ls, victim, c.Killer), (k.TimeMS-origin)/step+filmDamageWindowMS/step) {
				src = s
			}
		}
		if src.Tag == 0 && c.Killer != "" {
			// No hit names the source: the killer's grenade whose blast reached the victim just before
			// the death (the film writes no damage message for a blast).
			death := (k.TimeMS - origin) / step
			if tag := grenadeKill(c.Killer, victim, death-filmBlastBeforeMS/step, death+filmDamageWindowMS/step); tag != 0 {
				src = filmSource{Tag: tag}
				out.ByBlast++
			}
		}
		c.Category = src.Category
		if l, ok := damagetag.Lookup(src.Tag); ok && src.Tag != 0 {
			c.Class = string(l.Class)
		}
		out.Causes = append(out.Causes, c)
		out.Sources = append(out.Sources, src)
	}
	return out
}

// grenadeReach is the outer damage radius of each grenade type, by its rank (GrenadeLabels, the
// order of the grenade settings `gggl` types: 0 frag, 1 plasma, 2 shock, 3 spike): the largest
// outer `radius` bound (libtool `tag <id> -grep radius`, world units, the axes of the document's
// positions) among the type's `jpt!` the kill feed's dead-states carry (damagetag labels.tsv
// "gggl entree N/4"; counted over the 77 stored matches' kill-details.json, 2026-12-06):
//
//	frag   da3b5ba4 [0.525, 2.5] 309 kills, 000162eb [0.525, 2.7] 1 kill   -> 2.7
//	plasma 0000d627 [0.3, 1.8] 78 kills,    00404748 [0.62, 2.07] 33 kills -> 2.07
//	shock  59255106 [0, 0] 21 kills,        fca02b3c [0.25, 2] 1 kill      -> 2
//	spike  119861b4 [0.35, 1.5], c8681ecf [0, 0], ee2d686d [0.5, 2], 3 kills each -> 2
//
// A rank not listed reaches everywhere (the guard stays conservative) and names no kill.
var grenadeReach = map[int]float64{0: 2.7, 1: 2.07, 2: 2, 3: 2}

// grenadeKillSource is the kill feed source of each grenade type, by rank: the type's `jpt!` the
// feed's dead-states carry most often (counts above; the frag's da3b5ba4 checked on aa631d34's
// feed). The spike's three kill `jpt!` tie in the feed; it takes ee2d686d, the damage of its
// projectile 49097214's own explosion (labels.tsv "effet proj 49097214 #0/5", the radius its reach
// uses; 119861b4 is that projectile's effect #1, c8681ecf an effect four objects share), which the
// kill feed draws with the spike grenade's sprite (killfeed-49).
var grenadeKillSource = map[int]uint32{0: 0xda3b5ba4, 1: 0x0000d627, 2: 0x59255106, 3: 0xee2d686d}

// grenadeBlast is one grenade's explosion: its thrower (empty when not named), frame, grenade
// type rank and position (pos false when the film places it nowhere; hasZ when its height is read).
type grenadeBlast struct {
	owner     string
	frame     int
	rank      int
	x, y, z   float64
	pos, hasZ bool
}

// dist is the distance from the blast to a point: 3D when both heights are read, else horizontal.
func (b grenadeBlast) dist(p replay.Point) float64 {
	dx, dy := float64(p.X)-b.x, float64(p.Y)-b.y
	if b.hasZ && p.Z != 0 {
		dz := float64(p.Z) - b.z
		return math.Sqrt(dx*dx + dy*dy + dz*dz)
	}
	return math.Hypot(dx, dy)
}

// grenadeBlasts lists every grenade throw's explosion: its flight's (the read detonation, else the
// flight's last point), its detonation without flight, else the throw itself (no position).
func grenadeBlasts(doc *replay.ReplayDocument, owner func(replay.Grenade) string) []grenadeBlast {
	out := make([]grenadeBlast, 0, len(doc.Grenades))
	for _, g := range doc.Grenades {
		b := grenadeBlast{owner: owner(g), frame: g.T, rank: g.Rank}
		switch {
		case g.Proj != nil && *g.Proj >= 0 && *g.Proj < len(doc.Projectiles):
			pr := doc.Projectiles[*g.Proj]
			b.frame, b.x, b.y, b.pos = pr.DetoT, float64(pr.DetoX), float64(pr.DetoY), true
			if n := len(pr.Z); n > 0 {
				b.z, b.hasZ = float64(pr.Z[n-1]), true
			}
		case g.Deto != nil:
			b.frame, b.x, b.y, b.z, b.pos, b.hasZ = g.Deto.T, float64(g.Deto.X), float64(g.Deto.Y), float64(g.Deto.Z), true, true
		}
		out = append(out, b)
	}
	return out
}

// lethal is a damage on a life that ends at a death instant: its player, its responsible life's,
// and the damage's `jpt!` source and reporting category.
type lethal struct {
	victim, killer string
	src            uint32
	category       string
	frame          int
}

// lastHitFrame is the frame of the damage fatalSource takes its tag from (-1 when none).
func lastHitFrame(ls []lethal, victim, killer string) int {
	f := -1
	for _, l := range ls {
		if l.victim == victim && (killer == "" || l.killer == killer) && l.src != 0 {
			f = l.frame
		}
	}
	return f
}

// filmSource is the fatal damage of a film-derived kill: its `jpt!` tag (0 when no damage names one) and
// its reporting category ("" for None).
type filmSource struct {
	Tag      uint32
	Category string
}

// fatalSource is the source of the latest damage on the victim's dying life by the credited killer
// (any responsible life when the killer is unknown), in film order (lethalAt's damages are sorted
// by frame). Its category is that damage's; its tag is the latest such damage that carries one.
func fatalSource(ls []lethal, victim, killer string) filmSource {
	var s filmSource
	for _, l := range ls {
		if l.victim != victim || (killer != "" && l.killer != killer) {
			continue
		}
		s.Category = l.category
		if l.src != 0 {
			s.Tag = l.src
		}
	}
	return s
}

// damageKiller is the one responsible life the damages on the victim's dying life name; empty
// when they name none or more than one.
func damageKiller(ls []lethal, victim string) string {
	who := ""
	for _, l := range ls {
		if l.victim != victim || l.killer == "" || l.killer == victim {
			continue
		}
		if who != "" && who != l.killer {
			return ""
		}
		who = l.killer
	}
	return who
}

func abs(v int) int {
	if v < 0 {
		return -v
	}
	return v
}

// withFilmKills publishes, on a document whose film has no published kill cause, the kills its
// counters and lives declare (filmKills). On a film without match stats it also lays the score
// curve on every statborg slot named: the death-feed bridge's names (filmLines) first, and the
// slots it leaves unnamed from the lives (a film with no kill feed has no death feed either; the
// finished aa631d34 named 7 of 9 through it). When the film declares no team (every team designator it
// writes is "no team"), no team curve is published.
//
// It returns the kill-details lines of the kills it published (filmKillDetails: each kill's fatal
// damage source, so the kill feed shows its weapon), nil when it published none.
func withFilmKills(ctx context.Context, matchID string, doc *replay.ReplayDocument, opts replay.Options,
	live liveInputs, deaths []types.Death, ks *decfilm.Result) []KillDetail {
	if len(doc.KillCauses) > 0 && live.haveStats {
		return nil
	}
	res := filmKills(doc, live.recs)
	tagged := 0
	for _, s := range res.Sources {
		if s.Tag != 0 {
			tagged++
		}
	}
	slog.InfoContext(ctx, "kills read from the statborg counters and the lives", "match_id", matchID,
		"deaths", res.Deaths, "victim_named", res.Named, "killer_by_counter", res.ByCounter,
		"killer_by_damage", res.ByDamage, "killer_unknown", res.Unk, "slots_named", len(res.Slots),
		"source_tagged", tagged, "source_by_blast", res.ByBlast)
	var details []KillDetail
	if len(doc.KillCauses) == 0 && len(res.Causes) > 0 {
		doc.KillCauses = res.Causes
		details = filmKillDetails(res.Causes, res.Sources)
	}
	if live.haveStats {
		return details
	}
	slots := mergedSlots(decfilm.SlotIdentityByDeaths(live.recs, append(deathInstants(deaths), botDeathInstants(ks)...)), res.Slots)
	if len(slots) == 0 {
		return details
	}
	opts.Score = scoreInput(live.recs, slotLines(live.recs, slots), nil, Stats{}, live.target, live.hill)
	if opts.Score == nil {
		return details
	}
	opts.Score.Slots = slots
	opts.Score.NoTeams = filmDeclaresNoTeams(doc)
	replay.AttachScoreTimeline(ctx, doc, opts, matchID)
	slog.InfoContext(ctx, "score lines from the named statborg slots", "match_id", matchID,
		"slots", len(slots), "no_teams", opts.Score.NoTeams)
	return details
}

// mergedSlots keeps every slot the death-feed bridge names, and adds each slot it leaves unnamed
// whose player the lives name and the bridge has not given to another slot.
func mergedSlots(feed, lives map[int]string) map[int]string {
	out := make(map[int]string, len(feed)+len(lives))
	claimed := map[string]bool{}
	for slot, id := range feed {
		out[slot] = id
		claimed[id] = true
	}
	for slot, id := range lives {
		if _, ok := out[slot]; !ok && !claimed[id] {
			out[slot] = id
			claimed[id] = true
		}
	}
	return out
}

// filmDeclaresNoTeams is true when the film writes at least one player's team designator and every
// one it writes is "no team" (coverage.teams: film > 0, noTeam == film). A designator not read is
// not counted either way.
func filmDeclaresNoTeams(doc *replay.ReplayDocument) bool {
	t := doc.Coverage.Teams
	return t != nil && t.Read && t.Film > 0 && t.NoTeam == t.Film
}

// EffectTag reads a damage effect as the published document names it (eight hex digits) back into the
// tag number the build and the ledger carry; ok is false when the effect is absent or not a tag.
func EffectTag(effect string) (tag uint32, ok bool) {
	n, err := strconv.ParseUint(effect, 16, 32)
	if err != nil || n == 0 {
		return 0, false
	}
	return uint32(n), true
}
