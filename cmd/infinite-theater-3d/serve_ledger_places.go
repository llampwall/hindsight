// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_ledger_places.go — WHERE each ledger event happened, the kinds the ledger added for
// lookups and camera setups (objective actions, Oddball carries, translocations, vehicles), and
// the query filters (`kind`, `type`, `player`).
//
// SPACE. `pos` is in the document's world units, Halo axes (x and y on the ground plane, z up),
// the same values its tracks and projectiles carry. `pos.from` says where it comes from:
//
//	event     the record's own position (a detonation, a flight's start, a translocation)
//	event-xy  the record's x and y, z from the player's track at that frame (a shot, a throw)
//	track     the subject's last track point at or before the event, at `pos.frame`: a reader
//	          sees how stale it is (a kill and a damage place the TARGET, other kinds the actor)
//
// An event no record or track places (a score tick) has no `pos`.
//
// A query: GET /api/matches/{id}/ledger?kind=detonation&type=plasma (kinds and types are
// comma lists; a type matches `type` or `weapon`, case-insensitive; `player` is a xuid or a
// gamertag, actor or target). `types` in the answer counts the window's events by kind and type
// before those filters, which is the list of what can be asked.

import (
	"fmt"
	"net/http"
	"sort"
	"strings"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

// The sources of a position (ledgerPos.From).
const (
	posEvent   = "event"
	posEventXY = "event-xy"
	posTrack   = "track"
)

// ledgerPos is where an event happened.
type ledgerPos struct {
	X    float32 `json:"x"`
	Y    float32 `json:"y"`
	Z    float32 `json:"z"`
	From string  `json:"from"`
	// Frame is the track point's frame when From is "track".
	Frame *int `json:"frame,omitempty"`
}

// The kinds this file adds, ranked after the original kinds within a frame.
func init() {
	for i, k := range []string{"objective", "ballPickup", "ballDrop", "translocation", "vehicleEnter", "vehicleExit", "vehicleDestroyed"} {
		ledgerKindRank[k] = 13 + i
	}
}

// trackPoint is the last point at or before frame among tracks.
func trackPoint(tracks []*replay.Track, frame int) (replay.Point, bool) {
	var best replay.Point
	found := false
	for _, t := range tracks {
		if t.Points[0].T > frame {
			continue
		}
		i := sort.Search(len(t.Points), func(i int) bool { return t.Points[i].T > frame }) - 1
		if i >= 0 && (!found || t.Points[i].T > best.T) {
			best, found = t.Points[i], true
		}
	}
	return best, found
}

// tracked places a subject at a frame from its tracks (From "track"), nil when none reaches it.
func tracked(tracks []*replay.Track, frame int) *ledgerPos {
	p, ok := trackPoint(tracks, frame)
	if !ok {
		return nil
	}
	f := p.T
	return &ledgerPos{X: p.X, Y: p.Y, Z: p.Z, From: posTrack, Frame: &f}
}

// ground is a record's x and y with z from the tracks at frame (From "event-xy"); nil when no
// track reaches the frame (a height of 0 would be a made-up place).
func (b *ledgerBuilder) ground(x, y float32, tracks []*replay.Track, frame int) *ledgerPos {
	p, ok := trackPoint(tracks, frame)
	if !ok {
		return nil
	}
	return &ledgerPos{X: x, Y: y, Z: p.Z, From: posEventXY}
}

// detonationPos is a flight's explosion: its read x and y (DetoX/DetoY; the flight's last point
// when not read, see Projectile.DetoLue), z from the player it is stuck to, else the flight's last
// height.
func (b *ledgerBuilder) detonationPos(p *replay.Projectile) *ledgerPos {
	if p.Attach != nil {
		if pt, ok := trackPoint(b.slotTracks[p.Attach.ParentSlot], p.DetoT); ok {
			return &ledgerPos{X: p.DetoX, Y: p.DetoY, Z: pt.Z, From: posEventXY}
		}
	}
	if len(p.Z) == 0 {
		return nil
	}
	return &ledgerPos{X: p.DetoX, Y: p.DetoY, Z: p.Z[len(p.Z)-1], From: posEvent}
}

// subjectTracks are the tracks of a player the ledger names: its slot's lives, else its xuid's.
func (b *ledgerBuilder) subjectTracks(p *ledgerPlayer) []*replay.Track {
	if p == nil {
		return nil
	}
	if p.Slot != nil {
		if ts := b.slotTracks[*p.Slot]; len(ts) > 0 {
			return ts
		}
	}
	if p.XUID != "" {
		return b.xuidTracks[p.XUID]
	}
	return nil
}

// place gives each event without a position its subject's track point (a kill and a damage
// place the target, the others the actor), and the medals their type.
func (b *ledgerBuilder) place() {
	for i := range b.events {
		e := &b.events[i]
		if e.Kind == "medal" && e.Type == "" {
			if name, ok := e.Facts["name"].(string); ok {
				e.Type = name
			}
		}
		if e.Pos != nil || e.Kind == "score" || e.Kind == "round" {
			continue
		}
		subject := e.Actor
		if e.Kind == "kill" || e.Kind == "damage" {
			subject = e.Target
		}
		e.Pos = tracked(b.subjectTracks(subject), e.Frame)
	}
}

// xuidPlayer names a player by xuid (no slot): the roster's name and team.
func (b *ledgerBuilder) xuidPlayer(xuid string) *ledgerPlayer {
	if xuid == "" {
		return nil
	}
	p := &ledgerPlayer{XUID: xuid, Gamertag: b.names[xuid]}
	if t, ok := b.teams[xuid]; ok {
		p.Team = &t
	}
	return p
}

// objectives reads the named objective actions (flag captures, zone secures...).
func (b *ledgerBuilder) objectives() {
	for i, o := range b.doc.Objectives {
		b.add(fmt.Sprintf("objective/%d", i), "objective", o.T, b.xuidPlayer(o.XUID), nil, "", map[string]any{"stat": o.Stat, "timeMs": o.TimeMS}).Type = o.Stat
	}
}

// ballCarries reads the Oddball carries: the first and last score tick of each (about a second
// after the real pick-up, see replay.SkullCarry), as a pick-up and, when closed, a drop.
func (b *ledgerBuilder) ballCarries() {
	for i, c := range b.doc.SkullCarries {
		b.add(fmt.Sprintf("ball/%d/pickup", i), "ballPickup", c.T0, b.xuidPlayer(c.XUID), nil, "", nil)
		if c.Closed {
			b.add(fmt.Sprintf("ball/%d/drop", i), "ballDrop", c.T1, b.xuidPlayer(c.XUID), nil, "", nil)
		}
	}
}

// translocations reads the translocator jumps: from where (pos) to where (facts.to).
func (b *ledgerBuilder) translocations() {
	for i, t := range b.doc.Translocations {
		facts := map[string]any{}
		if t.TX != nil && t.TY != nil && t.TZ != nil {
			facts["to"] = map[string]float32{"x": *t.TX, "y": *t.TY, "z": *t.TZ}
		}
		e := b.add(fmt.Sprintf("translocation/%d", i), "translocation", t.T, b.player(t.Slot, t.T), nil, "", facts)
		if t.FX != nil && t.FY != nil && t.FZ != nil {
			e.Pos = &ledgerPos{X: *t.FX, Y: *t.FY, Z: *t.FZ, From: posEvent}
		}
	}
}

// vehicleAt is a vehicle's last sample at or before frame (From "track").
func vehicleAt(v *replay.VehicleTrack, frame int) *ledgerPos {
	var best *replay.VehicleSample
	for i := range v.Samples {
		if v.Samples[i].T <= frame {
			best = &v.Samples[i]
		}
	}
	if best == nil {
		return nil
	}
	f := best.T
	return &ledgerPos{X: best.X, Y: best.Y, Z: best.Z, From: posTrack, Frame: &f}
}

// vehicles reads each vehicle's rides (an occupant getting in and out) and its destruction.
func (b *ledgerBuilder) vehicles() {
	for i := range b.doc.Vehicles {
		v := &b.doc.Vehicles[i]
		typ := v.Family
		if typ == "" {
			typ = v.Chassis
		}
		for j, r := range v.Rides {
			for _, end := range []struct {
				kind, name string
				frame      int
			}{{"vehicleEnter", "enter", r.T0}, {"vehicleExit", "exit", r.T1}} {
				who := b.player(r.Slot, end.frame)
				if r.XUID != "" && who.XUID == "" {
					who.XUID, who.Gamertag = r.XUID, b.names[r.XUID]
				}
				facts := map[string]any{"vehicle": fmt.Sprintf("vehicle/%d", i), "src": r.Src}
				if r.Seat != nil {
					facts["seat"] = *r.Seat
				}
				e := b.add(fmt.Sprintf("vehicle/%d/ride/%d/%s", i, j, end.name), end.kind, end.frame, who, nil, "", facts)
				e.Type, e.Pos = typ, vehicleAt(v, end.frame)
			}
		}
		if v.End == "destroyed" && v.TEnd != nil {
			by, facts := b.vehicleDestroyer(v)
			facts["vehicle"] = fmt.Sprintf("vehicle/%d", i)
			e := b.add(fmt.Sprintf("vehicle/%d/destroyed", i), "vehicleDestroyed", *v.TEnd, by, nil, "", facts)
			e.Type, e.Pos = typ, vehicleAt(v, *v.TEnd)
		}
	}
}

// ledgerFilter is the query's kind, type and player selection.
type ledgerFilter struct {
	kinds, types []string
	player       string
}

// ledgerFilterOf reads `kind`, `type` and `player` (comma lists for the first two).
func ledgerFilterOf(r *http.Request) ledgerFilter {
	list := func(name string) []string {
		var out []string
		for _, v := range strings.Split(r.URL.Query().Get(name), ",") {
			if v = strings.TrimSpace(v); v != "" {
				out = append(out, v)
			}
		}
		return out
	}
	return ledgerFilter{kinds: list("kind"), types: list("type"), player: strings.TrimSpace(r.URL.Query().Get("player"))}
}

func (f ledgerFilter) keeps(e ledgerEvent) bool {
	if len(f.kinds) > 0 && !anyFold(f.kinds, e.Kind) {
		return false
	}
	if len(f.types) > 0 && !anyFold(f.types, e.Type) && !anyFold(f.types, e.Weapon) {
		return false
	}
	if f.player != "" && !playerIs(e.Actor, f.player) && !playerIs(e.Target, f.player) {
		return false
	}
	return true
}

func anyFold(list []string, v string) bool {
	if v == "" {
		return false
	}
	for _, s := range list {
		if strings.EqualFold(s, v) {
			return true
		}
	}
	return false
}

func playerIs(p *ledgerPlayer, who string) bool {
	return p != nil && (p.XUID == who || (p.Gamertag != "" && strings.EqualFold(p.Gamertag, who)))
}

// filter counts the window's types, then keeps the events the filter selects and recounts kinds.
func (l *ledgerResponse) filter(f ledgerFilter) {
	l.Types = map[string]int{}
	for _, e := range l.Events {
		switch {
		case e.Type != "":
			l.Types[e.Kind+"/"+e.Type]++
		case e.Kind == "shot" && e.Weapon != "":
			// A shot's type is its weapon (`type=hinf_br75` keeps them: keeps matches the weapon).
			l.Types["shot/"+e.Weapon]++
		}
	}
	kept := l.Events[:0]
	for _, e := range l.Events {
		if f.keeps(e) {
			kept = append(kept, e)
		}
	}
	l.Events = kept
	l.Counts = map[string]int{}
	for _, e := range l.Events {
		l.Counts[e.Kind]++
	}
}

// pings lists the match's pings (schema 133, read from their game events): the pinger, the type
// "enemy" (with `enemies`, how many the line names) or "location", the location's string id, and
// the pinged spot when the film wrote one.
func (b *ledgerBuilder) pings() {
	byIndex := map[int]*replay.RosterEntry{}
	for i := range b.doc.Roster {
		byIndex[b.doc.Roster[i].FilmIndex] = &b.doc.Roster[i]
	}
	for i, p := range b.doc.Pings {
		if !p.Event || p.Pinger == nil {
			continue
		}
		var actor *ledgerPlayer
		if r := byIndex[*p.Pinger]; r != nil {
			actor = &ledgerPlayer{Gamertag: b.names[r.XUID], XUID: r.XUID, Team: r.Team}
		}
		facts := map[string]any{}
		if p.Location != nil {
			facts["location"] = *p.Location
		}
		enemies := p.EnemyCount()
		if enemies > 0 {
			facts["enemies"] = enemies
		}
		e := b.add(fmt.Sprintf("ping/%d", i), "ping", p.T, actor, nil, "", facts)
		e.Type = "location"
		if enemies > 0 {
			e.Type = "enemy"
		}
		if p.X != nil && p.Y != nil && p.Z != nil {
			e.Pos = &ledgerPos{X: *p.X, Y: *p.Y, Z: *p.Z, From: posEvent}
		}
	}
}
