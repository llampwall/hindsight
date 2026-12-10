// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package build

import (
	"context"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"
	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

// TestFilmKillsUntaggedOnFilm builds the film named by IT3D_FILM_KILLS_FILM (skipped when unset) and,
// for each film kill whose fatal source has no tag, measures the nearest damage on any life of the
// victim's player (any time offset), and splits them by victim and killer kind (human or bot).
func TestFilmKillsUntaggedOnFilm(t *testing.T) {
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
	live := filmKills(&doc, decfilm.StatRecords(film))
	origin, step := int(*doc.OriginMs), doc.FrameIntervalMS
	bidOf := map[string]string{}
	for _, r := range doc.Roster {
		if r.Bot && r.Bid != "" {
			bidOf[r.Name] = r.Bid
		}
	}
	slotsOf := map[string]map[uint32]bool{}
	for _, tr := range doc.Tracks {
		id := tr.XUID
		if id == "" {
			id = bidOf[tr.Bot]
		}
		if slotsOf[id] == nil {
			slotsOf[id] = map[uint32]bool{}
		}
		slotsOf[id][tr.Slot] = true
	}
	kind := func(id string) string {
		switch {
		case id == "":
			return "none"
		case strings.HasPrefix(id, "bid("):
			return "bot"
		}
		return "human"
	}
	hist := map[string]int{}
	split := map[string]int{}
	splitAll := map[string]int{}
	var offs []int
	sgn, lifes, ent := map[string]int{}, map[string]int{}, map[string]int{}
	frags := 0
	blasts := grenadeBlasts(&doc, func(replay.Grenade) string { return "" })
	blastStat := map[string]int{}
	byIdx := map[int]string{}
	for _, r := range doc.Roster {
		if r.XUID != "" {
			byIdx[r.FilmIndex] = r.XUID
		} else {
			byIdx[r.FilmIndex] = r.Bid
		}
	}
	for _, s := range live.Sources {
		if s.Tag == grenadeKillSource[0] {
			frags++
		}
	}
	t.Logf("film kills sourced to a frag %d, by a blast %d", frags, live.ByBlast)
	for i, c := range live.Causes {
		splitAll[kind(c.Victim)+"<-"+kind(c.Killer)]++
		if live.Sources[i].Tag != 0 {
			continue
		}
		split[kind(c.Victim)+"<-"+kind(c.Killer)]++
		best, signed, byKiller, hasBy := -1, 0, false, false
		for _, d := range doc.Damage {
			if !slotsOf[c.Victim][d.Slot] {
				continue
			}
			if dt := abs(origin + d.T*step - c.FeedMs); best < 0 || dt < best {
				best = dt
				signed = origin + d.T*step - c.FeedMs
				byKiller = d.By != 0 && slotsOf[c.Killer][d.By]
				hasBy = d.By != 0
			}
		}
		if best >= 0 {
			b := "after"
			if signed < 0 {
				b = "before"
			}
			who := "by other"
			switch {
			case byKiller:
				who = "by killer"
			case !hasBy:
				who = "no by"
			}
			sgn[b+" "+who]++
			if best <= 1000 {
				lifeEnd := "no life"
				for _, tr := range doc.Tracks {
					if slotsOf[c.Victim][tr.Slot] && tr.StartFrame*step+origin <= c.FeedMs+3000 && tr.EndFrame*step+origin >= c.FeedMs-10000 {
						e := tr.EndFrame*step + origin - c.FeedMs
						switch {
						case e < -5000:
							lifeEnd = "ends >5s before"
						case e < -300:
							lifeEnd = "ends 0.3-5s before"
						case e <= 300:
							lifeEnd = "ends within 300ms"
						default:
							lifeEnd = "ends after"
						}
					}
				}
				lifes[lifeEnd]++
			}
		}
		{
			f := (c.FeedMs - origin) / step
			near, reach, own := false, false, false
			for gi, b := range blasts {
				if b.rank != 0 || !b.pos || b.frame < f-1000/step || b.frame > f+300/step {
					continue
				}
				near = true
				for _, tr := range doc.Tracks {
					id := tr.XUID
					if id == "" {
						id = bidOf[tr.Bot]
					}
					if id != c.Victim || b.frame < tr.StartFrame || b.frame > tr.EndFrame {
						continue
					}
					for _, pt := range tr.Points {
						if pt.T >= b.frame {
							if b.dist(pt) <= 2.5 {
								reach = true
								g := doc.Grenades[gi]
								t.Logf("  reaching frag at %d ms: %.2f from %s, killer %s, thrower idx %d (%q) slot %d, lead %d ms", c.FeedMs, b.dist(pt), c.Victim, c.Killer, g.Idx, byIdx[g.Idx], g.Slot, (f-b.frame)*step)
								if byIdx[doc.Grenades[gi].Idx] == c.Killer {
									own = true
								}
							}
							break
						}
					}
				}
			}
			if near {
				blastStat["frag blast in window"]++
			}
			if reach {
				blastStat["reaching victim"]++
			}
			if own {
				blastStat["reaching, thrown by killer (film index)"]++
			}
		}
		entVictim, entKiller := false, false
		for _, e := range doc.OffUnitDamage {
			if _, tagged := EffectTag(e.Effect); abs(origin+e.T*step-c.FeedMs) > 1000 || !tagged {
				continue
			}
			if slotsOf[c.Victim][e.Slot] {
				entVictim = true
			}
			if e.By != 0 && slotsOf[c.Killer][e.By] {
				entKiller = true
			}
		}
		if entVictim {
			ent["on victim slot"]++
		}
		if entKiller {
			ent["by killer"]++
		}
		switch {
		case best < 0:
			hist["none"]++
		case best <= 300:
			hist["<=300ms"]++
		case best <= 1000:
			hist["<=1s"]++
		case best <= 3000:
			hist["<=3s"]++
		default:
			hist[">3s"]++
		}
		if best >= 0 {
			offs = append(offs, best)
		}
	}
	sort.Ints(offs)
	med := -1
	if len(offs) > 0 {
		med = offs[len(offs)/2]
	}
	t.Logf("untagged film kills: nearest damage on the victim's player %v (median %d ms)", hist, med)
	t.Logf("nearest damage side and author %v; victim's latest life near the death (damage within 1 s) %v", sgn, lifes)
	t.Logf("entity damages within 1 s carrying a src %v (entity damages in the document %d)", ent, len(doc.OffUnitDamage))
	t.Logf("untagged kills with a frag blast: %v", blastStat)
	t.Logf("untagged by victim<-killer kind %v; all film kills %v", split, splitAll)
}
