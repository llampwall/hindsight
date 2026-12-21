// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
)

func ledgerPtr[T any](v T) *T { return &v }

const (
	ledgerKamUz = "2535437204862672"
	ledgerBC0R  = "2535424106554688"
	ledgerShawn = "2535433453438424"
)

// ledgerGameWinner is a small document with the facts of 9220185c's game winner: KamUz starts a
// throw at 13184, BC0R melees at 13191, KamUz's plasma sticks point-blank at 13193 (detonation
// 13222), KamUz's life ends at 13195 and Cobra (team 1) reaches 49, the detonation ends BC0R's
// life at 13222 and Eagle (team 0) reaches 50.
func ledgerGameWinner() (*replay.ReplayDocument, []contextJSON, int64) {
	doc := &replay.ReplayDocument{
		MatchID:         "9220185c-ec61-415f-beff-9723534bac32",
		FrameIntervalMS: 33,
		OriginMs:        ledgerPtr[int64](3598),
		Tracks: []replay.Track{
			{Slot: 613, Team: 0, XUID: ledgerKamUz, StartFrame: 12909, EndFrame: 13195, Points: []replay.Point{{T: 12909}, {T: 13195}}},
			{Slot: 606, Team: 1, XUID: ledgerBC0R, StartFrame: 12195, EndFrame: 13222, Points: []replay.Point{{T: 12195}, {T: 13222}}},
			// Shawn: one life killed with no event the ledger can read, then a survivor to the film's end.
			{Slot: 590, Team: 1, XUID: ledgerShawn, StartFrame: 11000, EndFrame: 11500, Points: []replay.Point{{T: 11000}, {T: 11500}}},
			{Slot: 604, Team: 1, XUID: ledgerShawn, StartFrame: 11875, EndFrame: 13439, Points: []replay.Point{{T: 11875}, {T: 13439}}},
		},
		Roster: []replay.RosterEntry{{XUID: ledgerKamUz, Name: "KamUz 7w7"}, {XUID: ledgerBC0R, Name: "BC0R"}, {XUID: ledgerShawn, Name: "Shawn8"}},
		Shots:  []replay.Shot{{T: 13189, Slot: 606, X: 10.19, Y: 5.91, Weapon: "0x6ACDC44D42C9679F"}, {T: 13230, Slot: 604, Weapon: "0xAAAA0000BBBB0000"}},
		Damages: []replay.Damage{
			{T: 13193, Slot: 606, By: ledgerPtr[uint32](613), Src: ledgerPtr[uint32](1736266058)},
		},
		Actions: []replay.PlayerAction{
			{T: 13167, Ms: 434515, Slot: 606, Kind: "reload"},
			{T: 13184, Ms: 435082, Slot: 613, Kind: "throwStart"},
			{T: 13191, Ms: 435332, Slot: 606, Kind: "melee"},
		},
		Grenades: []replay.Grenade{
			{T: 13193, Slot: 613, Idx: 3, X: 10.15, Y: 5.3, Rank: 1, Src: "biped", Deto: &replay.GrenadeDetonation{T: 13222, X: 9.69, Y: 5.09, Z: 5.02}},
		},
		// A rocket from Shawn's shot 1 (its weapon declares `impact`) and a bullet that does not.
		Projectiles: []replay.Projectile{
			{T0: 13230, P: [][3]float32{{0, 1, 1}, {5, 2, 2}}, DetoT: 13235, DetoX: 2, DetoY: 2, DetoLue: true, Shot: ledgerPtr(1)},
			{T0: 13189, P: [][3]float32{{0, 1, 1}, {1, 2, 2}}, DetoT: 13190, Shot: ledgerPtr(0)},
		},
		WeaponLabels: map[string]replay.WeaponLabel{
			"0x6ACDC44D42C9679F": {Key: "hinf_br75"},
			"0xAAAA0000BBBB0000": {Key: "hinf_rocket_launcher", Impact: true},
			"0x1A22FEE6":         {Key: "hinf_shock_rifle"},
		},
		WeaponChanges: []replay.WeaponChange{{T: 13200, Slot: 604, Kind: replay.WeaponTaken, W: "1a22fee6"}},
		Pickups:       []replay.Pickup{{T: 13201, Slot: 604, XUID: ledgerShawn, W: "caaadcb0", Family: "grenade_plasma", Kind: "grenade"}},
		GrenadeLabels: []replay.Label{{Text: replay.Text{"en": "Frag"}}, {Text: replay.Text{"en": "Plasma"}}},
		ScoreTimeline: &replay.ScoreTimeline{
			Teams: []replay.TeamScore{
				{TeamID: ledgerPtr(1), Rounds: []replay.ScoreRound{{Round: 0, Points: []replay.ScoreTick{{T: 13000, V: 48}, {T: 13195, V: 49}}}}},
				{TeamID: ledgerPtr(0), Rounds: []replay.ScoreRound{{Round: 0, Points: []replay.ScoreTick{{T: 12998, V: 49}, {T: 13222, V: 50}}}}},
			},
			TargetScore: ledgerPtr(50),
		},
	}
	// The context's events, on the match clock: doc ms - (t0 - originMs) = doc ms - 22605.
	t0 := int64(26203)
	events := []contextJSON{
		{"event_type": "kill", "event_time_ms": int64(412869), "actor_xuid": ledgerBC0R, "actor_gamertag": "BC0R", "actor_team_id": 1, "victim_xuid": ledgerKamUz, "victim_gamertag": "KamUz 7w7", "victim_team_id": 0, "assist_state": "named", "assist_gamertag": "Shawn8"},
		{"event_type": "death", "event_time_ms": int64(412869), "actor_xuid": ledgerKamUz},
		{"event_type": "kill", "event_time_ms": int64(413751), "actor_xuid": ledgerKamUz, "actor_gamertag": "KamUz 7w7", "actor_team_id": 0, "victim_xuid": ledgerBC0R, "victim_gamertag": "BC0R", "victim_team_id": 1, "weapon_key": "hinf_plasma_grenade", "headshot": false},
		{"event_type": "death", "event_time_ms": int64(413751), "actor_xuid": ledgerBC0R},
		{"event_type": "medal", "event_time_ms": int64(413752), "actor_xuid": ledgerKamUz, "actor_gamertag": "KamUz 7w7", "actor_team_id": 0, "medal_name": "Stick", "medal_label": "Stick", "medal_image_url": "/static/medals/halo_infinite/3655682764.png", "medal_name_id": 3655682764},
		// A medal with no kill of its actor within 500 ms stands alone; one without a name is not a medal.
		{"event_type": "medal", "event_time_ms": int64(415000), "actor_xuid": ledgerKamUz, "medal_name": "Killjoy"},
		{"event_type": "medal", "event_time_ms": int64(413752), "actor_xuid": ledgerKamUz},
	}
	return doc, events, t0
}

// ledgerLine is an event as "<frame> <kind> <actor>".
func ledgerLine(e ledgerEvent) string {
	who := ""
	if e.Actor != nil {
		who = e.Actor.Gamertag
	}
	return strings.TrimSpace(fmt.Sprintf("%d %s %s", e.Frame, e.Kind, who))
}

func TestLedgerGameWinnerOrder(t *testing.T) {
	doc, events, t0 := ledgerGameWinner()
	out := buildLedger(doc, events, t0)
	from, to := int64(13184*33), int64(13223*33)
	out.window(&from, &to)
	var got []string
	for _, e := range out.Events {
		// The hand spans (serve_ledger_hands.go) start at the weapon changes; the order checked here
		// is the instant events'.
		if e.Kind == "shot" || e.Kind == "damage" || e.Kind == "projectile" || e.Kind == "hand" {
			continue
		}
		got = append(got, ledgerLine(e))
	}
	want := []string{
		"13184 throwStart KamUz 7w7",
		"13191 melee BC0R",
		"13193 grenade KamUz 7w7",
		"13195 death KamUz 7w7",
		"13195 score",
		"13196 kill BC0R",
		"13200 weaponChange Shawn8",
		"13201 pickup Shawn8",
		"13222 detonation KamUz 7w7",
		"13222 death BC0R",
		"13222 score",
		"13223 kill KamUz 7w7",
		"13223 medal KamUz 7w7",
		"13223 medal", // the medal the context could not name (no gamertag in its event)
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("ledger order:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if out.Clock.ContextToDocMs == nil || *out.Clock.ContextToDocMs != 22605 {
		t.Fatalf("context to doc offset = %v, want 22605", out.Clock.ContextToDocMs)
	}
}

func ledgerByID(t *testing.T, out ledgerResponse, id string) ledgerEvent {
	t.Helper()
	for _, e := range out.Events {
		if e.ID == id {
			return e
		}
	}
	t.Fatalf("no event %s", id)
	return ledgerEvent{}
}

func TestLedgerFacts(t *testing.T) {
	doc, events, t0 := ledgerGameWinner()
	out := buildLedger(doc, events, t0)
	out.window(nil, nil)

	// The kill is placed on the document clock and named by its pair's rank.
	k := ledgerByID(t, out, "kill/"+ledgerKamUz+"/"+ledgerBC0R+"/0")
	if k.Ms != 436356 || k.Frame != 13223 || k.Weapon != "hinf_plasma_grenade" || k.Target == nil || k.Target.Gamertag != "BC0R" || *k.Target.Team != 1 {
		t.Fatalf("kill = %+v target %+v", k, k.Target)
	}
	// The point-blank stick: a grenade with no flight, and its detonation from its own `deto`.
	g := ledgerByID(t, out, "grenade/0")
	if g.Facts["pointBlank"] != true || g.Facts["type"] != "Plasma" || g.Facts["detonation"] != 13222 || g.Actor.Gamertag != "KamUz 7w7" || *g.Actor.Team != 0 {
		t.Fatalf("grenade = %+v", g)
	}
	d := ledgerByID(t, out, "detonation/grenade/0")
	if d.Frame != 13222 || d.Facts["z"] != float32(5.02) {
		t.Fatalf("detonation = %+v", d)
	}
	// A shot projectile detonates only when its weapon declares impact.
	ledgerByID(t, out, "detonation/projectile/0")
	for _, e := range out.Events {
		if e.ID == "detonation/projectile/1" {
			t.Fatalf("a bullet has no detonation: %+v", e)
		}
	}
	if p := ledgerByID(t, out, "projectile/0"); p.Weapon != "hinf_rocket_launcher" || p.Facts["shot"] != "shot/1" || p.Actor.Gamertag != "Shawn8" {
		t.Fatalf("projectile = %+v", p)
	}
	// Deaths: by a kill (its killer named); a life that runs to the film's end is not a death.
	// Shawn's first life ends before a later life with no death event, no kill and no neutral
	// death: the film's death events were read (every named death has one), so it is a life end,
	// listed and not counted as a death (docs/EVENT-DROPS.md, L5).
	bc := ledgerByID(t, out, "death/606")
	if bc.Facts["cause"] != "killed" || bc.Facts["kill"] != "kill/"+ledgerKamUz+"/"+ledgerBC0R+"/0" || bc.Facts["killer"].(*ledgerPlayer).Gamertag != "KamUz 7w7" {
		t.Fatalf("BC0R death = %+v", bc)
	}
	if s := ledgerByID(t, out, "lifeEnd/590"); s.Kind != "lifeEnd" || s.Facts["cause"] != "unread" {
		t.Fatalf("Shawn's first life end = %+v", s)
	}
	for _, e := range out.Events {
		if e.ID == "death/604" {
			t.Fatalf("a survivor's life end is not a death: %+v", e)
		}
	}
	// Score: the value after the tick for every team.
	sc := ledgerByID(t, out, "score/0/50")
	if after := sc.Facts["after"].(map[string]int); after["0"] != 50 || after["1"] != 49 || sc.Facts["target"] != 50 {
		t.Fatalf("score = %+v", sc)
	}
	// Weapons resolve bare 8-digit families; melee and throwStart keep the action's own instant.
	if c := ledgerByID(t, out, "weaponChange/0"); c.Weapon != "hinf_shock_rifle" || c.Facts["change"] != "taken" {
		t.Fatalf("weapon change = %+v", c)
	}
	if m := ledgerByID(t, out, "action/2"); m.Kind != "melee" || m.Ms != 13191*33 || m.Facts["eventMs"] != int64(435332) {
		t.Fatalf("melee = %+v", m)
	}
	// A reload is now a ledger kind of its own (it used to stay out).
	if rl := ledgerByID(t, out, "action/0"); rl.Kind != "reload" {
		t.Fatalf("reload = %+v", rl)
	}
	if dm := ledgerByID(t, out, "damage/0"); dm.Actor.Gamertag != "KamUz 7w7" || dm.Target.Gamertag != "BC0R" {
		t.Fatalf("damage = %+v", dm)
	}
	// Medals: placed on the document clock, attached to the actor's kill within 500 ms.
	md := ledgerByID(t, out, "medal/"+ledgerKamUz+"/413752/Stick")
	if md.Ms != 436357 || md.Facts["kill"] != "kill/"+ledgerKamUz+"/"+ledgerBC0R+"/0" || md.Facts["image_url"] != "/static/medals/halo_infinite/3655682764.png" || md.Actor.Gamertag != "KamUz 7w7" {
		t.Fatalf("medal = %+v", md)
	}
	if alone := ledgerByID(t, out, "medal/"+ledgerKamUz+"/415000/Killjoy"); alone.Facts["kill"] != nil {
		t.Fatalf("orphan medal = %+v", alone)
	}
	// The medal the context could not name is still a medal (docs/EVENT-DROPS.md, L3).
	if u := ledgerByID(t, out, "medal/"+ledgerKamUz+"/413752/unknown"); u.Type != "unknown" || u.Actor == nil {
		t.Fatalf("unnamed medal = %+v", u)
	}
	if out.Counts["kill"] != 2 || out.Counts["death"] != 2 || out.Counts["lifeEnd"] != 1 || out.Counts["medal"] != 3 {
		t.Fatalf("counts = %v", out.Counts)
	}
}

// TestLedgerListsEntityDamage: a damage on a vehicle or an object is a ledger damage
// (docs/EVENT-DROPS.md, D1), the vehicle named when one holds the slot at that frame.
func TestLedgerListsEntityDamage(t *testing.T) {
	doc := &replay.ReplayDocument{
		MatchID: "e851e2ad-14e4-4894-bf3b-b25a12085919", FrameIntervalMS: 33, OriginMs: ledgerPtr[int64](4000),
		Tracks:  []replay.Track{{Slot: 902, XUID: "2535418461057593", StartFrame: 0, EndFrame: 900, Points: []replay.Point{{T: 0}, {T: 900}}}},
		Vehicles: []replay.VehicleTrack{{Slot: 800, T0: 100, T1: 500, Family: "warthog",
			Samples: []replay.VehicleSample{{T: 100, X: 1, Y: 2, Z: 3}, {T: 300, X: 4, Y: 5, Z: 6}}}},
		EntityDamages: []replay.EntityDamage{
			{T: 320, Ent: ledgerPtr[uint32](800), By: ledgerPtr[uint32](902), Src: ledgerPtr[uint32](77)},
			{T: 600, Ent: ledgerPtr[uint32](800)},
			{T: 610},
		},
	}
	out := buildLedger(doc, nil, 0)
	out.window(nil, nil)
	if out.Counts["damage"] != 3 {
		t.Fatalf("counts = %v", out.Counts)
	}
	v := ledgerByID(t, out, "entityDamage/0")
	if v.Type != "vehicle" || v.Facts["vehicle"] != "vehicle/0" || v.Actor == nil || *v.Actor.Slot != 902 || v.Pos == nil || v.Pos.X != 4 {
		t.Fatalf("vehicle damage = %+v pos %+v", v, v.Pos)
	}
	if o := ledgerByID(t, out, "entityDamage/1"); o.Type != "entity" || o.Facts["entity"] != uint32(800) {
		t.Fatalf("object damage = %+v", o)
	}
	if u := ledgerByID(t, out, "entityDamage/2"); u.Type != "unnamed" {
		t.Fatalf("unnamed damage = %+v", u)
	}
}

// TestLedgerListsShieldBreaks: a published shield dropping to zero is a shieldBreak on the player,
// until its first rise or the life's end; a life spawned at zero or never broken has none.
func TestLedgerListsShieldBreaks(t *testing.T) {
	sh := func(v float32) *float32 { return &v }
	doc := &replay.ReplayDocument{
		MatchID: "d2d08aa2-6c94-4693-95c3-429b94feeff0", FrameIntervalMS: 33,
		Tracks: []replay.Track{
			{Slot: 3, XUID: "1", StartFrame: 0, EndFrame: 400, Points: []replay.Point{{T: 0, Sh: sh(1)}, {T: 50, Sh: sh(0.4)}, {T: 60, Sh: sh(0)}, {T: 70},
				{T: 200, Sh: sh(0.05)}, {T: 300, Sh: sh(0)}, {T: 400}}},
			{Slot: 4, XUID: "2", StartFrame: 0, EndFrame: 100, Points: []replay.Point{{T: 0, Sh: sh(0)}, {T: 100, Sh: sh(1)}}},
		},
	}
	out := buildLedger(doc, nil, 0)
	out.window(nil, nil)
	if out.Counts["shieldBreak"] != 2 {
		t.Fatalf("counts = %v", out.Counts)
	}
	a := ledgerByID(t, out, "shieldBreak/0")
	if a.Frame != 60 || a.Target == nil || *a.Target.Slot != 3 || a.Facts["until"] != 200 {
		t.Fatalf("first break = %+v", a)
	}
	if b := ledgerByID(t, out, "shieldBreak/1"); b.Frame != 300 || b.Facts["until"] != 400 {
		t.Fatalf("second break = %+v", b)
	}
}

// TestLedgerKeepsEveryDeath is the guard for deaths: every death the film's highlight chunk holds is
// a ledger death, and a bot's death (no xuid, so no death highlight) is read from the kill whose
// victim the killsource could not name. The facts are e851e2ad's Banshee kill of a bot at context
// 387955 ms (a kill cause without a victim xuid) and 7d798138's kill at 330284 ms, whose victim's
// life is not in the document.
func TestLedgerKeepsEveryDeath(t *testing.T) {
	const killer, human, absent = "2535418461057593", "2533274821755933", "2535426934861879"
	doc := &replay.ReplayDocument{
		MatchID: "e851e2ad-14e4-4894-bf3b-b25a12085919", FrameIntervalMS: 33, OriginMs: ledgerPtr[int64](4000),
		Tracks: []replay.Track{
			{Slot: 900, Team: 1, StartFrame: 11000, EndFrame: 12000, Points: []replay.Point{{T: 11000}, {T: 12000}}},
			{Slot: 901, Team: 0, XUID: human, StartFrame: 11000, EndFrame: 12500, Points: []replay.Point{{T: 11000}, {T: 12500}}},
			{Slot: 902, Team: 0, XUID: killer, StartFrame: 10000, EndFrame: 14000, Points: []replay.Point{{T: 10000}, {T: 14000}}},
		},
		Roster: []replay.RosterEntry{{XUID: killer, Name: "Pilot"}, {XUID: human, Name: "Human"}},
	}
	t0 := int64(10000) // context ms + 6000 = doc ms
	events := []contextJSON{
		// The bot's life ends at frame 12000 = 396000 doc ms; its kill is 3 ms later.
		{"event_type": "kill", "event_time_ms": int64(390003), "actor_xuid": killer, "victim_bot": true},
		// The human's kill and death highlights at 412500 doc ms = his life's end.
		{"event_type": "kill", "event_time_ms": int64(406500), "actor_xuid": killer, "victim_xuid": human},
		{"event_type": "death", "event_time_ms": int64(406500), "actor_xuid": human},
		// A death of a player whose life the document does not hold.
		{"event_type": "death", "event_time_ms": int64(420000), "actor_xuid": absent},
		// A mode event of the film.
		{"event_type": "mode", "event_time_ms": int64(421000), "actor_xuid": human, "mode_code": 2},
	}
	out := buildLedger(doc, events, t0)
	out.window(nil, nil)
	if out.Counts["death"] != 3 || out.Counts["kill"] != 2 || out.Counts["modeEvent"] != 1 {
		t.Fatalf("counts = %v, want every film death, kill and mode event", out.Counts)
	}
	bot := ledgerByID(t, out, "death/900")
	if bot.Facts["cause"] != "killed" || bot.Facts["victimBot"] != true || bot.Facts["killer"].(*ledgerPlayer).XUID != killer {
		t.Fatalf("bot death = %+v", bot)
	}
	k := ledgerByID(t, out, "kill/"+killer+"//0")
	if k.Target == nil || k.Target.Slot == nil || *k.Target.Slot != 900 || k.Facts["victimFrom"] != "lifeEnd" || k.Facts["victim_bot"] != true {
		t.Fatalf("bot kill = %+v target %+v", k, k.Target)
	}
	if h := ledgerByID(t, out, "death/901"); h.Facts["cause"] != "killed" {
		t.Fatalf("human death = %+v", h)
	}
	a := ledgerByID(t, out, "death/event/"+absent+"/420000")
	if a.Facts["lifeUnmatched"] != true || a.Ms != 426000 || a.Actor == nil || a.Actor.XUID != absent {
		t.Fatalf("unmatched death = %+v", a)
	}
	if m := ledgerByID(t, out, "mode/"+human+"/421000"); m.Kind != "modeEvent" || m.Type != "code2" {
		t.Fatalf("mode event = %+v", m)
	}
}

func TestLedgerWithoutOriginNamesTheGap(t *testing.T) {
	doc, events, t0 := ledgerGameWinner()
	doc.OriginMs = nil
	out := buildLedger(doc, events, t0)
	out.window(nil, nil)
	if out.Counts["kill"] != 0 || out.Counts["medal"] != 0 || len(out.Notes) != 1 || !strings.Contains(out.Notes[0], "originMs") {
		t.Fatalf("counts %v notes %v", out.Counts, out.Notes)
	}
}

// ledgerPlaces is the game winner with heights on the tracks and a flight, plus the added kinds.
func ledgerPlaces() (*replay.ReplayDocument, []contextJSON, int64) {
	doc, events, t0 := ledgerGameWinner()
	doc.Tracks[0].Points = []replay.Point{{T: 12909, X: 1, Y: 1, Z: 3}, {T: 13190, X: 10.1, Y: 5.2, Z: 4.5}, {T: 13195, X: 10.2, Y: 5.3, Z: 4.6}}
	doc.Tracks[1].Points = []replay.Point{{T: 12195, Z: 1}, {T: 13220, X: 9.7, Y: 5.1, Z: 5}}
	// A Frag (rank 0) thrown by Shawn with a flight (projectile 2).
	doc.Grenades = append(doc.Grenades, replay.Grenade{T: 13300, Slot: 604, X: 3, Y: 4, Rank: 0, Src: "projectile", Proj: ledgerPtr(2)})
	doc.Projectiles = append(doc.Projectiles, replay.Projectile{T0: 13300, P: [][3]float32{{0, 3, 4}, {20, 8, 9}}, Z: []float32{2.5, 0.25}, DetoT: 13390, DetoX: 8.1, DetoY: 9.1, DetoLue: true})
	doc.Objectives = []replay.ObjectiveAction{{T: 13400, XUID: ledgerShawn, Stat: "flag_captures"}}
	doc.SkullCarries = []replay.SkullCarry{{XUID: ledgerKamUz, T0: 13000, T1: 13100, Closed: true}, {XUID: ledgerKamUz, T0: 13150, T1: 13180}}
	doc.Translocations = []replay.Translocation{{T: 13410, Slot: 604, FX: ledgerPtr[float32](1), FY: ledgerPtr[float32](2), FZ: ledgerPtr[float32](3), TX: ledgerPtr[float32](4), TY: ledgerPtr[float32](5), TZ: ledgerPtr[float32](6)}}
	doc.Vehicles = []replay.VehicleTrack{{Family: "mongoose", T0: 13000, T1: 13500, End: "destroyed", TEnd: ledgerPtr(13500),
		Samples: []replay.VehicleSample{{T: 13000, X: 20, Y: 20, Z: 1}, {T: 13450, X: 30, Y: 30, Z: 2}},
		Rides:   []replay.VehicleRide{{T0: 13010, T1: 13460, Slot: 604, XUID: ledgerShawn, Seat: ledgerPtr(0), Src: "event"}}}}
	return doc, events, t0
}

func TestLedgerPlacesEvents(t *testing.T) {
	doc, events, t0 := ledgerPlaces()
	out := buildLedger(doc, events, t0)
	out.window(nil, nil)
	pos := func(id string) ledgerPos {
		t.Helper()
		e := ledgerByID(t, out, id)
		if e.Pos == nil {
			t.Fatalf("%s has no pos: %+v", id, e)
		}
		return *e.Pos
	}
	// The point-blank Plasma's detonation: its own record, typed.
	if p, e := pos("detonation/grenade/0"), ledgerByID(t, out, "detonation/grenade/0"); p != (ledgerPos{X: 9.69, Y: 5.09, Z: 5.02, From: posEvent}) || e.Type != "plasma" {
		t.Fatalf("plasma detonation = %+v type %q", p, e.Type)
	}
	// The thrown Frag: the throw at its record with the flight's first height, the detonation at
	// the read place with the flight's last height.
	if p := pos("grenade/1"); p != (ledgerPos{X: 3, Y: 4, Z: 2.5, From: posEvent}) {
		t.Fatalf("frag throw = %+v", p)
	}
	if p, e := pos("detonation/projectile/2"), ledgerByID(t, out, "detonation/projectile/2"); p != (ledgerPos{X: 8.1, Y: 9.1, Z: 0.25, From: posEvent}) || e.Type != "frag" {
		t.Fatalf("frag detonation = %+v type %q", p, e.Type)
	}
	// The Plasma's point-blank throw has no flight: x and y from the record, z from KamUz's track.
	if p := pos("grenade/0"); p != (ledgerPos{X: 10.15, Y: 5.3, Z: 4.5, From: posEventXY}) {
		t.Fatalf("plasma throw = %+v", p)
	}
	// A kill places its victim: BC0R's last point before frame 13223.
	k := pos("kill/" + ledgerKamUz + "/" + ledgerBC0R + "/0")
	if k.From != posTrack || k.Z != 5 || k.Frame == nil || *k.Frame != 13220 {
		t.Fatalf("kill pos = %+v", k)
	}
	// A death places the life that ended.
	if d := pos("death/613"); d.Z != 4.6 || *d.Frame != 13195 {
		t.Fatalf("death pos = %+v", d)
	}
	// A score tick has no place.
	if s := ledgerByID(t, out, "score/0/50"); s.Pos != nil {
		t.Fatalf("score pos = %+v", s.Pos)
	}
	// The added kinds.
	if o := ledgerByID(t, out, "objective/0"); o.Type != "flag_captures" || o.Actor.Gamertag != "Shawn8" {
		t.Fatalf("objective = %+v", o)
	}
	ledgerByID(t, out, "ball/0/drop")
	for _, e := range out.Events {
		if e.ID == "ball/1/drop" {
			t.Fatalf("an open carry has no drop: %+v", e)
		}
	}
	if tr := ledgerByID(t, out, "translocation/0"); *tr.Pos != (ledgerPos{X: 1, Y: 2, Z: 3, From: posEvent}) || tr.Facts["to"].(map[string]float32)["z"] != 6 {
		t.Fatalf("translocation = %+v", tr)
	}
	if v := ledgerByID(t, out, "vehicle/0/ride/0/exit"); v.Kind != "vehicleExit" || v.Type != "mongoose" || v.Pos.X != 30 || v.Actor.XUID != ledgerShawn {
		t.Fatalf("vehicle exit = %+v", v)
	}
	if v := ledgerByID(t, out, "vehicle/0/destroyed"); v.Pos == nil || *v.Pos.Frame != 13450 {
		t.Fatalf("vehicle destroyed = %+v", v)
	}
}

// TestLedgerEquipmentUses: every carried equipment activation (`carriedEquipment[].uses`) is an
// abilityUse typed by its family (the object's own, else its palette rank's), placed on its user.
func TestLedgerEquipmentUses(t *testing.T) {
	doc, events, t0 := ledgerPlaces()
	doc.AbilityLabels = map[string]replay.Label{"9": {Family: "powerup_overshield"}}
	doc.CarriedEquipment = []replay.CarriedEquipment{
		{Slot: 604, R: 11, Family: "translocator_beacon", T0: 13000, Uses: []int{13040}},
		{Slot: 613, R: 8, Family: "powerup_camo", T0: 13000, Uses: []int{13060}},
		{Slot: 604, R: 9, T0: 13000, Uses: []int{13070}}, // a pre-107 object: its rank names it
		{Slot: 613, R: -1, T0: 13000, Uses: []int{13080}}, // nothing names it: still listed
	}
	out := buildLedger(doc, events, t0)
	out.window(nil, nil)
	want := map[string]string{"ability/use/0/0": "translocator_beacon", "ability/use/1/0": "powerup_camo",
		"ability/use/2/0": "powerup_overshield", "ability/use/3/0": "unknown"}
	for id, typ := range want {
		e := ledgerByID(t, out, id)
		if e.Kind != "abilityUse" || e.Type != typ || e.Actor == nil || e.Actor.Slot == nil || e.Pos == nil {
			t.Fatalf("%s = %+v", id, e)
		}
	}
	if e := ledgerByID(t, out, "ability/use/0/0"); e.Frame != 13040 || e.Actor.Gamertag != "Shawn8" {
		t.Fatalf("translocator use = %+v", e)
	}
}

// TestLedgerEquipmentActivations: every genre 30 message is an equipmentActivation at its own frame,
// typed by its mode, on reference 0 read as a slot; one with no reference is still listed.
func TestLedgerEquipmentActivations(t *testing.T) {
	doc, events, t0 := ledgerPlaces()
	doc.EquipmentActivations = []replay.EquipmentActivation{
		{T: 13040, Refs: [3]*replay.PingRef{{Index: 604}}, Variant: 0x734ac9f4, Mode: 0},
		{T: 13060, Mode: 1},
	}
	out := buildLedger(doc, events, t0)
	out.window(nil, nil)
	e := ledgerByID(t, out, "activation/0")
	if e.Kind != "equipmentActivation" || e.Type != "activation" || e.Frame != 13040 || e.Actor == nil ||
		e.Actor.Gamertag != "Shawn8" || e.Facts["variant"] != "734ac9f4" {
		t.Fatalf("activation/0 = %+v", e)
	}
	if e := ledgerByID(t, out, "activation/1"); e.Type != "translocator" || e.Actor != nil {
		t.Fatalf("activation/1 = %+v", e)
	}
}

func TestLedgerMoreKinds(t *testing.T) {
	doc, events, t0 := ledgerPlaces()
	doc.EquipmentEpisodes = []replay.EquipmentEpisode{{Slot: 604, Fam: "camo", T0: 13020, T1: 13080, EndRead: true, K: 2}, {Slot: 613, Fam: "overshield", T0: 13100, T1: 13195}}
	doc.AbilityImpulses = []replay.AbilityImpulse{{T: 13050, Slot: 604, Family: "thruster"}}
	doc.GrappleLines = []replay.GrappleLine{{Slot: 613, T0: 13190, T1: 13194, AX: 7, AY: 8, AZ: 9},
		{Slot: 613, T0: 13196, T1: 13200, AX: 7, AY: 8, AZ: 9, Item: &replay.GrappleItem{Obj: 1405, W: "1a22fee6", TA: 13197}}}
	doc.Knockbacks = []replay.Knockback{{T: 13192, Slot: 606, By: ledgerPtr[uint32](613)}}
	doc.ObjectKnockbacks = []replay.ObjectKnockback{{T: 13193, Object: 912, Gen: 1, By: ledgerPtr[uint32](613), Effect: "928b27b8"}}
	doc.EquipmentPlacements = []replay.EquipmentPlacement{
		{T0: 13060, T1: 13300, X: 5, Y: 6, Z: 7, Family: "wall", Owner: 604, Origin: "deployed"},
		{T0: 13061, T1: 13300, Family: "sensor", Owner: -1},
		{T0: 13196, T1: 13300, Family: "grenade_frag", Owner: 613, Origin: "dropped"},
	}
	doc.FlagCarries = []replay.FlagCarry{{Team: 1, Spans: []replay.FlagSpan{
		{State: "home", T0: 0, T1: 13000}, {State: "carried", T0: 13001, T1: 13100, XUID: ledgerPtr(ledgerKamUz), X: 10, Y: 5},
		{State: "carried_open", T0: 13101, T1: 13150, XUID: ledgerPtr(ledgerKamUz)}, {State: "dropped", T0: 13151, T1: 13190, X: 10.1, Y: 5.2},
		{State: "home", T0: 13191, T1: 13400},
	}}}
	doc.MapObjectives = &replay.MapObjectives{Zones: []replay.ObjectiveZoneDTO{{X: 40, Y: 41, Z: 42}}}
	doc.ZoneStates = []replay.ZoneState{{ZoneRef: 0, LetterRank: ledgerPtr(1), Spans: []replay.ZoneSpan{
		{T0: 13000, T1: 13050, Active: true}, {T0: 13051, T1: 13100, Owner: ledgerPtr(0), Active: true}, {T0: 13101, T1: 13200, Active: true},
	}}}
	doc.VehicleCycles = nil
	doc.Vehicles[0].Spawn = &replay.VehicleSpawn{X: 19, Y: 19, Z: 0.5}
	doc.Vehicles[0].Destruction = &replay.VehicleDestruction{By: &replay.VehicleDestroyer{XUID: ledgerBC0R}, CauseKey: "hinf_rocket_launcher"}
	doc.NeutralDeaths = []replay.NeutralDeath{{XUID: ledgerShawn, FeedMs: 11500*33 + 3598 + 100, Kind: "DEGAT_GLOBAL"}}
	// KamUz's kill of BC0R (doc ms 436356): its fatal damage came from the world, a knock-off.
	doc.KillCauses = []replay.KillCause{{FeedMs: 436356 + int(*doc.OriginMs) + 40, Killer: ledgerKamUz, Victim: ledgerBC0R, Class: "DEGAT_GLOBAL"}}
	out := buildLedger(doc, events, t0)
	out.window(nil, nil)

	if e := ledgerByID(t, out, "equipment/0/on"); e.Type != "camo" || e.Facts["kills"] != 2 || e.Actor.Gamertag != "Shawn8" {
		t.Fatalf("camo on = %+v", e)
	}
	ledgerByID(t, out, "equipment/0/off")
	for _, e := range out.Events {
		if e.ID == "equipment/1/off" {
			t.Fatalf("an episode closed by the carrier's death has no off: %+v", e)
		}
	}
	if e := ledgerByID(t, out, "ability/0"); e.Type != "thruster" || e.Pos == nil {
		t.Fatalf("thruster = %+v", e)
	}
	if e := ledgerByID(t, out, "grapple/0"); e.Facts["anchor"].(map[string]float32)["z"] != 9 || e.Pos == nil || e.Pos.From != posTrack {
		t.Fatalf("grapple = %+v", e)
	}
	if e := ledgerByID(t, out, "grapple/1"); e.Facts["item"].(map[string]any)["w"] != "1a22fee6" || e.Facts["item"].(map[string]any)["ta"] != 13197 {
		t.Fatalf("item grapple = %+v", e)
	}
	if e := ledgerByID(t, out, "knockback/0"); e.Actor.Gamertag != "KamUz 7w7" || e.Target.Gamertag != "BC0R" {
		t.Fatalf("knockback = %+v", e)
	}
	// A pushed object (schema 146) registers too: by whom, which object, the effect played on it.
	if e := ledgerByID(t, out, "knockback/object/0"); e.Kind != "knockback" || e.Type != "object" || e.Actor.Gamertag != "KamUz 7w7" ||
		e.Facts["effect"] != "928b27b8" || e.Facts["object"] != uint32(912) {
		t.Fatalf("object knockback = %+v", e)
	}
	if e := ledgerByID(t, out, "placement/0"); e.Type != "wall" || *e.Pos != (ledgerPos{X: 5, Y: 6, Z: 7, From: posEvent}) || e.Actor.Gamertag != "Shawn8" {
		t.Fatalf("wall = %+v", e)
	}
	if e := ledgerByID(t, out, "placement/1"); e.Actor != nil {
		t.Fatalf("a world placement has no owner: %+v", e)
	}
	if e := ledgerByID(t, out, "placement/2"); e.Kind != "itemDropped" || e.Type != "grenade_frag" || e.Actor.Gamertag != "KamUz 7w7" {
		t.Fatalf("a dropped grenade = %+v", e)
	}
	// The flag: taken once (carried then carried_open is one carry), dropped, home.
	var flag []string
	for _, e := range out.Events {
		if strings.HasPrefix(e.Kind, "flag") {
			flag = append(flag, fmt.Sprintf("%s %d %s", e.Kind, e.Frame, e.Type))
		}
	}
	if strings.Join(flag, ", ") != "flagTaken 13001 team1, flagDropped 13151 team1, flagHome 13191 team1" {
		t.Fatalf("flag = %v", flag)
	}
	if e := ledgerByID(t, out, "flag/0/3"); e.Actor.Gamertag != "KamUz 7w7" || e.Pos == nil || e.Pos.X != 10.1 || e.Pos.From != posEventXY {
		t.Fatalf("flag drop = %+v pos %+v", e, e.Pos)
	}
	// The zone: activated, captured by team 0, lost; at the zone's own place, named by its letter.
	var zone []string
	for _, e := range out.Events {
		if strings.HasPrefix(e.Kind, "zone") {
			zone = append(zone, fmt.Sprintf("%s %d %s", e.Kind, e.Frame, e.Type))
			if e.Pos == nil || e.Pos.Z != 42 {
				t.Fatalf("zone pos = %+v", e.Pos)
			}
		}
	}
	if strings.Join(zone, ", ") != "zoneActivated 13000 b, zoneCaptured 13051 b, zoneLost 13101 b" {
		t.Fatalf("zone = %v", zone)
	}
	if e := ledgerByID(t, out, "vehicle/0/spawn"); e.Pos.X != 19 || e.Type != "mongoose" {
		t.Fatalf("vehicle spawn = %+v", e)
	}
	if e := ledgerByID(t, out, "vehicle/0/destroyed"); e.Actor == nil || e.Actor.Gamertag != "BC0R" || e.Facts["cause"] != "hinf_rocket_launcher" {
		t.Fatalf("vehicle destroyed = %+v", e)
	}
	// Shawn's first death, no one credited: a suicide, typed by its fatal source (a fall).
	if e := ledgerByID(t, out, "death/590"); e.Type != "environment" || e.Facts["suicide"] != true {
		t.Fatalf("neutral death = %+v", e)
	}
	// A credited kill whose fatal damage came from the world: the killer knocked the victim off.
	if e := ledgerByID(t, out, "kill/"+ledgerKamUz+"/"+ledgerBC0R+"/0"); e.Type != "environment" || e.Facts["source"] != "environment" {
		t.Fatalf("knock-off kill = %+v", e)
	}
	if e := ledgerByID(t, out, "death/606"); e.Type != "environment" || e.Facts["suicide"] != nil {
		t.Fatalf("neutral death = %+v", e)
	}
}

// TestLedgerShotDispenserGrenades: deb8c6b1's plasma dispenser (object 1382). Its first pair is taken
// (no detonation), its second pair is shot: detonations at 3652 and 3663, each at its grenade.
func TestLedgerShotDispenserGrenades(t *testing.T) {
	doc := &replay.ReplayDocument{
		MatchID: "deb8c6b1-4886-4781-bf37-f328478a8880", FrameIntervalMS: 33, OriginMs: ledgerPtr[int64](2805),
		GrenadeLabels: []replay.Label{{Text: replay.Text{"en": "Frag"}}, {Text: replay.Text{"en": "Plasma"}}},
		GrenadeItems: []replay.GrenadeItem{
			{T0: 14, T1: ledgerPtr(2661), X: 11.37, Y: 23.22, Z: 0.41, R: 1, Family: "grenade_plasma", Holder: 1382},
			{T0: 3587, T1: ledgerPtr(3652), X: 11.37, Y: 23.22, Z: 0.41, R: 1, Family: "grenade_plasma", Holder: 1382,
				Deto: &replay.GrenadeDetonation{T: 3652, X: 11.33, Y: 23.17, Z: 0.72}},
			{T0: 3587, T1: ledgerPtr(3663), X: 11.37, Y: 23.22, Z: 0.41, R: 1, Family: "grenade_plasma", Holder: 1382,
				Deto: &replay.GrenadeDetonation{T: 3663, X: 11.45, Y: 23.29, Z: 0.59}},
		},
	}
	out := buildLedger(doc, nil, 15221)
	out.window(nil, nil)
	out.filter(ledgerFilterOf(httptest.NewRequest("GET", "/api/matches/x/ledger?kind=detonation&type=plasma", nil)))
	if len(out.Events) != 2 {
		t.Fatalf("plasma detonations = %+v", out.Events)
	}
	d := out.Events[0]
	if d.ID != "detonation/item/1" || d.Frame != 3652 || d.Ms != 3652*33 || d.Actor != nil || d.Facts["of"] != "grenadeItem/1" ||
		d.Pos == nil || *d.Pos != (ledgerPos{X: 11.33, Y: 23.17, Z: 0.72, From: posEvent}) {
		t.Fatalf("first shot grenade = %+v pos %+v", d, d.Pos)
	}
	if out.Events[1].ID != "detonation/item/2" || out.Events[1].Frame != 3663 {
		t.Fatalf("second shot grenade = %+v", out.Events[1])
	}
}

func TestLedgerFilters(t *testing.T) {
	doc, events, t0 := ledgerPlaces()
	query := func(q string) ledgerResponse {
		out := buildLedger(doc, events, t0)
		out.window(nil, nil)
		out.filter(ledgerFilterOf(httptest.NewRequest("GET", "/api/matches/x/ledger"+q, nil)))
		return out
	}
	if out := query("?kind=detonation&type=Plasma"); len(out.Events) != 1 || out.Events[0].ID != "detonation/grenade/0" || out.Types["detonation/frag"] != 1 {
		t.Fatalf("plasma detonations = %+v types %v", out.Events, out.Types)
	}
	// A type matches the weapon too, and kinds are a comma list.
	if out := query("?kind=kill,death&type=hinf_plasma_grenade"); out.Counts["kill"] != 1 || out.Counts["death"] != 1 {
		t.Fatalf("plasma kills and deaths = %v", out.Counts)
	}
	// A player by gamertag, actor or target.
	for _, e := range query("?player=bc0r&kind=kill").Events {
		if e.Actor.XUID != ledgerBC0R && e.Target.XUID != ledgerBC0R {
			t.Fatalf("player filter kept %+v", e)
		}
	}
	if out := query("?player=bc0r&kind=kill"); len(out.Events) != 2 {
		t.Fatalf("BC0R's kills = %d", len(out.Events))
	}
}

func TestLedgerWindowQuery(t *testing.T) {
	for _, c := range []struct {
		q    string
		ok   bool
		from int64
	}{
		{"", true, -1}, {"?fromMs=434100&toMs=437775", true, 434100}, {"?fromMs=434100.4", true, 434100},
		{"?fromMs=abc", false, 0}, {"?fromMs=5&toMs=4", false, 0},
	} {
		from, _, err := ledgerWindow(httptest.NewRequest("GET", "/api/matches/x/ledger"+c.q, nil))
		if (err == nil) != c.ok {
			t.Fatalf("%q: err %v", c.q, err)
		}
		if c.ok && c.from >= 0 && (from == nil || *from != c.from) {
			t.Fatalf("%q: from %v", c.q, from)
		}
	}
}

// A Bandit kill names the killer's own weapon: the damage source the Bandit and the Bandit Evo share
// maps to hinf_bandit, and the killer's last shot before it says which one fired (BC0R's shot at
// 13189 with family 6acdc44d, the Bandit Evo in the label tables, seven frames before the kill).
// Without such a shot the key stays and the kill says which weapons it may be. The context resolves
// it once (killWeapons) and the ledger lists what the context says.
func TestKillWeaponNamesTheBanditThatFired(t *testing.T) {
	doc, events, t0 := ledgerGameWinner()
	w := newKillWeapons(doc)
	ms := int64Of(events[0]["event_time_ms"])
	if key, shared := w.resolveContext("hinf_bandit", ledgerBC0R, ms, t0); key != "hinf_bandit_evo" || shared != nil {
		t.Fatalf("with the shot: %q %v", key, shared)
	}
	if key, shared := w.resolveContext("hinf_br75", ledgerBC0R, ms, t0); key != "hinf_br75" || shared != nil {
		t.Fatalf("an unshared key changed: %q %v", key, shared)
	}
	// Too long after the shot, or nobody's shot: the key stays with its candidates.
	if key, shared := w.resolveContext("hinf_bandit", ledgerBC0R, ms+5000, t0); key != "hinf_bandit" || len(shared) != 2 {
		t.Fatalf("without a shot: %q %v", key, shared)
	}
	if key, shared := (*killWeapons)(nil).resolveContext("hinf_bandit", ledgerBC0R, ms, t0); key != "hinf_bandit" || len(shared) != 2 {
		t.Fatalf("without a document: %q %v", key, shared)
	}
	// No shot recorded: the killer's loadout in the same life names it when it carries one of them.
	noShot := func(families ...string) (string, []string) {
		d, _, _ := ledgerGameWinner()
		d.Shots = d.Shots[1:]
		d.Loadouts = []replay.Loadout{{T: 12300, Slot: 606, W: families}}
		return newKillWeapons(d).resolveContext("hinf_bandit", ledgerBC0R, ms, t0)
	}
	// A label that names several weapons (no key of its own): the killer's last shot with one
	// of them names it, the same rule.
	pp := &killWeapons{shots: map[string][]killShot{"k": {{ms: 1000, key: "hinf_plasma_pistol"}, {ms: 1500, key: "hinf_br75"}}}}
	if key, shared := pp.resolveAmong("", sharedKillLabels["Needler / Plasma Pistol"], "k", 2000); key != "hinf_plasma_pistol" || shared != nil {
		t.Fatalf("Needler / Plasma Pistol: %q %v", key, shared)
	}
	// Families as the film writes them in a loadout: "0x" and 8 upper-case digits.
	if key, shared := noShot("0x6ACDC44D", "0x1A22FEE6"); key != "hinf_bandit_evo" || shared != nil {
		t.Fatalf("from the loadout: %q %v", key, shared)
	}
	if key, shared := noShot("0x2FB21C87", "0x48C19D2D"); key != "hinf_bandit" || shared != nil {
		t.Fatalf("from the loadout, the Bandit: %q %v", key, shared)
	}
	if key, shared := noShot("0x6ACDC44D", "0x2FB21C87"); key != "hinf_bandit" || len(shared) != 2 {
		t.Fatalf("a loadout with both: %q %v", key, shared)
	}

	events[0]["weapon_key"] = "hinf_bandit"
	events[0]["weapon_shared"] = []string{"hinf_bandit", "hinf_bandit_evo"}
	out := buildLedger(doc, events, t0)
	for _, e := range out.Events {
		if e.Kind == "kill" && e.Actor != nil && e.Actor.XUID == ledgerBC0R {
			if shared, _ := e.Facts["weaponShared"].([]string); e.Weapon != "hinf_bandit" || len(shared) != 2 {
				t.Fatalf("ledger kill: %q %v", e.Weapon, e.Facts["weaponShared"])
			}
			return
		}
	}
	t.Fatal("no kill by BC0R")
}
// TestLedgerDamageCarriesRegion: a hit's body region (schema 155) is a fact of its damage event, and a
// hit without one carries none.
func TestLedgerDamageCarriesRegion(t *testing.T) {
	doc, events, t0 := ledgerGameWinner()
	doc.Damages = append(doc.Damages, replay.Damage{T: 13194, Slot: 606, By: ledgerPtr[uint32](613), Region: "head"})
	var regions []any
	for _, e := range buildLedger(doc, events, t0).Events {
		if e.Kind == "damage" {
			regions = append(regions, e.Facts["region"])
		}
	}
	if len(regions) != 2 || regions[0] != nil || regions[1] != "head" {
		t.Errorf("damage regions %v, want [<nil> head]", regions)
	}
}
