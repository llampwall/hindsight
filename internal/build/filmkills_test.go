// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package build

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/damagetag"
	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/JGtm/halo-infinite-film-decoder/filmcache"
	"github.com/JGtm/halo-infinite-film-decoder/killicon"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/JGtm/halo-infinite-film-decoder/types"
)

func rec(t, slot int, kills, deaths int64) types.StatRecord {
	return types.StatRecord{TimeMS: t, Slot: slot, Comps: map[int]types.StatValue{statKillsComp: {A: kills, B: deaths}}}
}

func TestStatborgKillsPairsSteps(t *testing.T) {
	recs := []types.StatRecord{
		rec(1000, 10, 1, 0), rec(1040, 12, 0, 1), // 10 kills 12
		rec(5000, 14, 0, 1),                                           // 14 dies, nobody credited
		rec(9000, 10, 2, 0), rec(9000, 16, 1, 0), rec(9010, 12, 0, 2), // two killers in the window
		rec(9500, 14, 0, 2), // second death of 14, no kill left
	}
	got := statborgKills(statborgSteps(recs))
	want := []statKill{
		{TimeMS: 1040, Victim: 12, Killer: 10},
		{TimeMS: 5000, Victim: 14, Killer: -1},
		{TimeMS: 9010, Victim: 12, Killer: -1, Ambiguous: true},
		{TimeMS: 9500, Victim: 14, Killer: -1},
	}
	if len(got) != len(want) {
		t.Fatalf("got %d kills, want %d: %+v", len(got), len(want), got)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("kill %d: got %+v, want %+v", i, got[i], want[i])
		}
	}
}

// TestStatborgKillsOnFilm reads a film's chunk folder named by IT3D_FILM_KILLS_FILM (skipped when
// unset; no game data is committed) and logs how its counter steps pair.
func TestStatborgKillsOnFilm(t *testing.T) {
	dir := os.Getenv("IT3D_FILM_KILLS_FILM")
	if dir == "" {
		t.Skip("IT3D_FILM_KILLS_FILM not set")
	}
	raw, err := os.ReadFile(filepath.Join(filepath.Dir(dir), "manifest.json"))
	if err != nil {
		t.Fatal(err)
	}
	chunks, err := filmcache.ParseManifest(raw)
	if err != nil {
		t.Fatal(err)
	}
	film, err := decfilm.LoadDir(dir, filmcache.NewSource(chunks, dir).Meta())
	if err != nil {
		t.Fatal(err)
	}
	recs := decfilm.StatRecords(film)
	steps := statborgSteps(recs)
	kills := statborgKills(steps)
	paired, none, amb := 0, 0, 0
	perSlot := map[int][2]int{}
	for _, k := range kills {
		switch {
		case k.Killer >= 0:
			paired++
		case k.Ambiguous:
			amb++
		default:
			none++
		}
	}
	for _, s := range steps {
		v := perSlot[s.Slot]
		if s.Kill {
			v[0]++
		} else {
			v[1]++
		}
		perSlot[s.Slot] = v
	}
	t.Logf("records %d, steps %d, deaths %d: paired %d, no killer %d, ambiguous %d", len(recs), len(steps), len(kills), paired, none, amb)
	t.Logf("per slot [kills deaths]: %v", perSlot)
	for i, k := range kills {
		if i < 12 {
			t.Logf("  %+v", k)
		}
	}
}

// TestFilmKillsAgainstFeedOnFilm builds the finished film named by IT3D_FILM_KILLS_FILM (its
// chunks folder, manifest.json beside it; skipped when unset) and compares the kills filmKills
// reads from the counters and lives with the decoder's own kill list (killsource), by instant.
func TestFilmKillsAgainstFeedOnFilm(t *testing.T) {
	dir := os.Getenv("IT3D_FILM_KILLS_FILM")
	if dir == "" {
		t.Skip("IT3D_FILM_KILLS_FILM not set")
	}
	in := Input{ChunkDir: dir, ManifestPath: filepath.Join(filepath.Dir(dir), "manifest.json"), MapName: os.Getenv("IT3D_LIVE_KILLS_MAP")}
	doc, _, err := Build(context.Background(), in)
	if err != nil {
		t.Fatal(err)
	}
	entry, err := resolveMapEntry(in)
	if err != nil {
		t.Fatal(err)
	}
	film, _ := loadFilm(context.Background(), in, doc.MatchID)
	ks := decodeKills(context.Background(), doc.MatchID, film, entry)
	if ks == nil {
		t.Fatal("no kill decode")
	}
	live := filmKills(&doc, decfilm.StatRecords(film))
	name := map[string]string{}
	for _, r := range doc.Roster {
		n := strings.TrimSuffix(r.Name, decfilm.BotSuffix)
		if r.XUID != "" {
			name[r.XUID] = n
		}
		if r.Bid != "" {
			name[r.Bid] = n
		}
	}
	t.Logf("feed kills %d; live: deaths %d, victim named %d, killer by counter %d, by damage %d, unknown %d, slots %v",
		len(ks.Kills), live.Deaths, live.Named, live.ByCounter, live.ByDamage, live.Unk, live.Slots)
	used := make([]bool, len(live.Causes))
	match, victimOK, killerOK, killerUnknown, missing := 0, 0, 0, 0, 0
	tagSame, tagDiffer, tagNone := 0, 0, 0
	tagPairs := map[string]int{}
	var dt []int
	for _, k := range ks.Kills {
		fv, fk := strings.TrimSuffix(k.Victim, decfilm.BotSuffix), strings.TrimSuffix(k.Feed.Killer, decfilm.BotSuffix)
		best, bestD := -1, 10001
		for i, c := range live.Causes {
			if d := abs(c.FeedMs - k.TimeMS); !used[i] && d < bestD && name[c.Victim] == fv {
				best, bestD = i, d
			}
		}
		if best < 0 {
			missing++
			if missing <= 5 {
				t.Logf("  feed kill not read from the film: %d ms %s -> %s", k.TimeMS, fk, fv)
			}
			continue
		}
		used[best] = true
		match++
		victimOK++
		switch lt := live.Sources[best].Tag; {
		case lt == 0:
			tagNone++
		case lt == k.Source.Tag:
			tagSame++
		default:
			tagDiffer++
			pair := fmt.Sprintf("feed %08x -> film %08x", k.Source.Tag, lt)
			if tagPairs[pair] == 0 {
				t.Logf("  source differs at %d ms: %s (category feed %s, film %q)", k.TimeMS, pair, categoryOf(k.Source.Category), live.Sources[best].Category)
			}
			tagPairs[pair]++
		}
		dt = append(dt, live.Causes[best].FeedMs-k.TimeMS)
		switch kn := name[live.Causes[best].Killer]; {
		case live.Causes[best].Killer == "":
			killerUnknown++
		case kn == fk:
			killerOK++
		default:
			if killerOK+killerUnknown+match < 400 {
				t.Logf("  killer differs at %d ms: feed %s, film %s (%s)", k.TimeMS, fk, kn, live.Causes[best].Source)
			}
		}
	}
	sort.Ints(dt)
	med := 0
	if len(dt) > 0 {
		med = dt[len(dt)/2]
	}
	t.Logf("matched %d of %d feed kills (same victim, instant within 10 s), killer same %d, killer unknown %d, missing %d; film - feed ms: min %v median %d max %v",
		match, len(ks.Kills), killerOK, killerUnknown, missing, first(dt), med, last(dt))
	t.Logf("fatal damage source against the feed's: same %d, differ %d, no tag %d; differing pairs %v",
		tagSame, tagDiffer, tagNone, tagPairs)
	// Frag kills of the feed: lead of the nearest frag blast before the kill and its distance to the
	// victim (radius and window check for grenadeReach / filmBlastBeforeMS).
	if len(doc.GrenadeLabels) > 0 {
		for r, l := range doc.GrenadeLabels {
			t.Logf("grenade rank %d label %v", r, l.Text)
		}
	}
	blasts := grenadeBlasts(&doc, func(replay.Grenade) string { return "" })
	origin, step := int(*doc.OriginMs), doc.FrameIntervalMS
	posOf := func(name string, frame int) (replay.Point, bool) {
		for _, tr := range doc.Tracks {
			if strings.TrimSuffix(tr.Bot, decfilm.BotSuffix) != name && tr.Name != name || frame < tr.StartFrame || frame > tr.EndFrame {
				continue
			}
			for _, pt := range tr.Points {
				if pt.T >= frame {
					return pt, true
				}
			}
		}
		return replay.Point{}, false
	}
	for _, k := range ks.Kills {
		if k.Source.Tag != 0xda3b5ba4 {
			continue
		}
		f := (k.TimeMS - origin) / step
		bestLead, bestDist := -1, -1.0
		for _, b := range blasts {
			if b.rank != 0 || !b.pos || b.frame > f+filmDamageWindowMS/step || b.frame < f-3000/step {
				continue
			}
			p, ok := posOf(strings.TrimSuffix(k.Victim, decfilm.BotSuffix), b.frame)
			if !ok {
				continue
			}
			if d := b.dist(p); bestDist < 0 || d < bestDist {
				bestDist, bestLead = d, (f-b.frame)*step
			}
		}
		t.Logf("  feed frag kill at %d ms on %s: nearest frag blast %.2f away, %d ms before", k.TimeMS, k.Victim, bestDist, bestLead)
	}
	untagged := 0
	for _, s := range live.Sources {
		if s.Tag == 0 {
			untagged++
		}
	}
	withSrc, withBy := 0, 0
	for _, d := range doc.Damage {
		if _, ok := EffectTag(d.Effect); ok {
			withSrc++
		}
		if d.By != 0 {
			withBy++
		}
	}
	t.Logf("film kills with no fatal source tag: %d of %d; document damages %d, with src %d, with by %d",
		untagged, len(live.Sources), len(doc.Damage), withSrc, withBy)
}

// TestFatalSourceLatestByKiller: the fatal source is the latest damage by the credited killer on the
// victim, its tag the latest one carried; with no killer, any responsible life's.
func TestFatalSourceLatestByKiller(t *testing.T) {
	ls := []lethal{
		{victim: "v", killer: "k", src: 0x11, category: "Headshot"},
		{victim: "v", killer: "o", src: 0x22},
		{victim: "w", killer: "k", src: 0x33},
		{victim: "v", killer: "k", category: "CollisionDamage"},
	}
	if got := fatalSource(ls, "v", "k"); got != (filmSource{Tag: 0x11, Category: "CollisionDamage"}) {
		t.Errorf("by killer: %+v", got)
	}
	if got := fatalSource(ls[:2], "v", ""); got != (filmSource{Tag: 0x22}) {
		t.Errorf("no killer: %+v", got)
	}
	if got := fatalSource(ls, "x", ""); got != (filmSource{}) {
		t.Errorf("no damage: %+v", got)
	}
}

// TestGrenadeKillSourceMatchesType: every grenade kill source is a `jpt!` the decoder's damage tag
// table files under that rank's grenade type (labels.tsv "gggl entree N/4"), and every type with a
// source has a reach.
func TestGrenadeKillSourceMatchesType(t *testing.T) {
	for rank, tag := range grenadeKillSource {
		l, ok := damagetag.Lookup(tag)
		if !ok || l.Class != damagetag.ClassGrenade || !strings.Contains(l.Detail, fmt.Sprintf("gggl entree %d/", rank)) {
			t.Errorf("rank %d: %08x labelled %+v", rank, tag, l)
		}
		if _, ok := grenadeReach[rank]; !ok {
			t.Errorf("rank %d has a source and no reach", rank)
		}
	}
}

// TestFilmKillDetailsSplatter: a film kill keeps its killer id and instant (the kill event's key),
// and a collision kill with no tag gets the splatter sprite.
func TestFilmKillDetailsSplatter(t *testing.T) {
	causes := []replay.KillCause{
		{FeedMs: 1000, Killer: "bid(3.0)", Category: "CollisionDamage"},
		{FeedMs: 2000, Killer: ""},
	}
	got := filmKillDetails(causes, []filmSource{{Category: "CollisionDamage"}, {}})
	if len(got) != 2 || got[0].Killer != "bid(3.0)" || got[0].TimeMS != 1000 || got[0].DecoderRev != decfilm.Rev {
		t.Fatalf("details %+v", got)
	}
	if got[0].KillfeedSprite != killicon.Splatter().Sprite || got[0].SourceTag != "" {
		t.Errorf("splatter: %+v", got[0])
	}
	if got[1].KillfeedSprite != "" || got[1].SourceTag != "" {
		t.Errorf("no source: %+v", got[1])
	}
}

func first(v []int) any {
	if len(v) == 0 {
		return nil
	}
	return v[0]
}

func last(v []int) any {
	if len(v) == 0 {
		return nil
	}
	return v[len(v)-1]
}

// TestLiveScoreOnFilm builds the film named by IT3D_FILM_KILLS_FILM (skipped when unset) and checks
// that every statborg slot the lives name has a score line whose final kills and deaths are the
// slot's own counters, and that a film declaring no team publishes no team curve.
func TestLiveScoreOnFilm(t *testing.T) {
	dir := os.Getenv("IT3D_FILM_KILLS_FILM")
	if dir == "" {
		t.Skip("IT3D_FILM_KILLS_FILM not set")
	}
	in := Input{ChunkDir: dir, ManifestPath: filepath.Join(filepath.Dir(dir), "manifest.json"), MapName: os.Getenv("IT3D_LIVE_KILLS_MAP")}
	doc, _, err := Build(context.Background(), in)
	if err != nil {
		t.Fatal(err)
	}
	film, _ := loadFilm(context.Background(), in, doc.MatchID)
	recs := decfilm.StatRecords(film)
	live := filmKills(&doc, recs)
	want := map[string][3]int{}
	for _, l := range slotLines(recs, live.Slots) {
		want[l.XUID] = [3]int{l.Kills, l.Deaths, l.Assists}
	}
	if doc.ScoreTimeline == nil {
		t.Fatal("no score timeline")
	}
	t.Logf("frames %d, slots named %d, score players %d, teams %d, no-teams declared %v",
		doc.FrameCount, len(live.Slots), len(doc.ScoreTimeline.Players), len(doc.ScoreTimeline.Teams), filmDeclaresNoTeams(&doc))
	lastV := func(s []replay.ScoreTick) int {
		if len(s) == 0 {
			return 0
		}
		return s[len(s)-1].V
	}
	for _, p := range doc.ScoreTimeline.Players {
		got := [3]int{lastV(p.Kills.Total), lastV(p.Deaths.Total), lastV(p.Assists.Total)}
		t.Logf("  %s: curve %v, counters %v", p.XUID, got, want[p.XUID])
		if got != want[p.XUID] {
			t.Errorf("%s: curve %v, counters %v", p.XUID, got, want[p.XUID])
		}
	}
	if len(doc.ScoreTimeline.Players) != len(live.Slots) {
		t.Errorf("%d players on the curve, %d slots named", len(doc.ScoreTimeline.Players), len(live.Slots))
	}
	if filmDeclaresNoTeams(&doc) && len(doc.ScoreTimeline.Teams) > 0 {
		t.Errorf("no team declared, %d team curves", len(doc.ScoreTimeline.Teams))
	}
}
