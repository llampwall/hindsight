// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

// serve_ledger.go — THE EVENT LEDGER: every event of a match, in order, as data.
//
// GET /api/matches/{id}/ledger?fromMs=&toMs= answers the match's events between two instants of
// the replay document's clock ("doc ms": frame x frameIntervalMs, the web's `frameToMs`), each
// with its kind, frame, instant, actor, target, weapon and the facts the document gives. It is a
// READ of what the server already serves: the replay document as `/replay` serves it (stored
// document plus the request-time enrichments, so weapon keys resolve the same way) and the kills
// deaths and medals of `/context` (`highlight_events`). Nothing is decoded again.
//
// Every event carries an `id` built from where it lives in the document (`shot/12` is
// `doc.shots[12]`). The render coverage of an export (web `export/renderCoverage.ts`) joins the
// renderer's own draw records to these ids, so an event the render does not draw is named.
//
// THE KILL CLOCK. Context kills, deaths and medals are dated on the match clock (`event_time_ms`, origin the match's
// T0); the document's frame 0 sits `originMs` after the film's zero, on the clock the context
// rebuilds as `event_time_ms + t0_ms`. So a kill's doc ms is `event_time_ms + t0_ms - originMs`
// (`replay.ReplayDocument.OriginMs`, and the web's `matchClock`), and its frame is that instant
// on the frame grid, rounded (`deaths3d.buildDeaths3d` places a kill at the same frame).

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/JGtm/halo-infinite-film-decoder/replay"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// ledgerFallbackFPS is the web's FALLBACK_FPS: the frame rate of a document without frameIntervalMs.
const ledgerFallbackFPS = 60

// ledgerDeathBefore and ledgerDeathAfterMs bound how far a death or kill event may sit from the
// end of the life it closes: the feed trails the end of life by 0.7 to 4.3 frames on 9220185c,
// and the web's own join (`deaths3d.DEATH_LAG_SECONDS`) allows one second.
const (
	ledgerDeathBefore  = 3
	ledgerDeathAfterMs = 1000
)

// ledgerMedalAttachMs is the web's MEDAL_ATTACH_MS: a medal belongs to its actor's kill within it.
const ledgerMedalAttachMs = 500

// ledgerKindRank orders the events of one frame: cause before effect (a throw before its
// grenade, a detonation before the death it causes, a death before its kill line and the score).
var ledgerKindRank = map[string]int{
	"throwStart": 0, "melee": 1, "jump": 1, "reload": 1, "stance": 1, "shot": 2, "grenade": 3, "projectile": 4, "damage": 5,
	"detonation": 6, "death": 7, "lifeEnd": 7, "kill": 8, "medal": 9, "modeEvent": 9, "score": 10, "weaponChange": 11, "pickup": 12,
}

// ledgerPlayer names who did or took an event.
type ledgerPlayer struct {
	Gamertag string  `json:"gamertag,omitempty"`
	XUID     string  `json:"xuid,omitempty"`
	Team     *int    `json:"team,omitempty"`
	Slot     *uint32 `json:"slot,omitempty"`
}

// ledgerEvent is one event of the match.
type ledgerEvent struct {
	ID    string `json:"id"`
	Kind  string `json:"kind"`
	Frame int    `json:"frame"`
	Ms    int64  `json:"ms"`
	// Type narrows the kind for queries (lowercase grenade type, pickup family, medal name,
	// objective stat, vehicle family); a weapon is in Weapon. See serve_ledger_places.go.
	Type   string         `json:"type,omitempty"`
	Pos    *ledgerPos     `json:"pos,omitempty"`
	Actor  *ledgerPlayer  `json:"actor,omitempty"`
	Target *ledgerPlayer  `json:"target,omitempty"`
	Weapon string         `json:"weapon,omitempty"`
	Facts  map[string]any `json:"facts,omitempty"`
}

// ledgerClock says how the instants were placed.
type ledgerClock struct {
	FrameIntervalMs int `json:"frameIntervalMs"`
	// OriginMs is the document's frame 0 on the film clock; T0Ms the match's T0 on it (context
	// header `t0_ms`); ContextToDocMs = T0Ms - OriginMs, added to a context `event_time_ms`.
	OriginMs       *int64 `json:"originMs,omitempty"`
	T0Ms           int64  `json:"t0Ms"`
	ContextToDocMs *int64 `json:"contextToDocMs,omitempty"`
}

// ledgerResponse is the route's answer.
type ledgerResponse struct {
	MatchID string        `json:"matchId"`
	FromMs  *int64        `json:"fromMs,omitempty"`
	ToMs    *int64        `json:"toMs,omitempty"`
	Clock   ledgerClock   `json:"clock"`
	Events  []ledgerEvent `json:"events"`
	// Counts is the number of events of each kind in the answer (window and filters applied).
	Counts map[string]int `json:"counts"`
	// Types counts the window's events by "kind/type" before the kind, type and player filters:
	// what a query could ask for.
	Types map[string]int `json:"types,omitempty"`
	// Notes names what the ledger could not place (never a silent gap).
	Notes []string `json:"notes,omitempty"`
}

// handleLedger answers GET /api/matches/{id}/ledger.
func (h serverHandlers) handleLedger(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !store.MatchIDValid(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid match id"})
		return
	}
	from, to, err := ledgerWindow(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	// A copied match that was never opened (or whose document is behind the decoder) has no
	// document of this revision yet: the open path's own re-code builds it from the film first
	// (handleReplay does the same), so the ledger answers a match nobody opened.
	h.waitForRecode(r.Context(), id)
	// The hand spans (serve_ledger_hands.go) walk every life's weapon in hand, about 70 ms on a
	// whole match: built only for a request that asks for the kind.
	filter := ledgerFilterOf(r)
	hands := false
	for _, k := range filter.kinds {
		if k == "hand" {
			hands = true
		}
	}
	// The built ledger is kept per match file (serve_ledger_cache.go); a match without a replay
	// document has no key and goes to the build, which answers the error.
	start := time.Now()
	// A shared build serves every ask that joins it: the asker leaving does not cancel it.
	build := func() (ledgerResponse, error) {
		return h.buildLedgerFromStore(context.WithoutCancel(r.Context()), id, hands)
	}
	var built ledgerResponse
	var outcome ledgerOutcome
	labelRev := h.labelRev
	if labelRev == "" {
		labelRev = labelCatalogRevision(h.labelCat)
	}
	if key, ok := ledgerInputsKey(h.root, id, labelRev, ledgerRevision); ok {
		rekey := func() string { k, _ := ledgerInputsKey(h.root, id, labelRev, ledgerRevision); return k }
		built, outcome, err = ledgerBuilt.get(r.Context(), id, key, hands, build, rekey)
	} else {
		built, err = build()
	}
	if err != nil {
		var le *ledgerBuildError
		if errors.As(err, &le) {
			writeJSON(w, le.status, le.body)
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
		return
	}
	how := "built"
	if outcome.hit {
		how = "hit"
	}
	if outcome.replaced && !outcome.hit {
		noteRedone("ledger rebuilt", id, "its files changed")
	}
	slog.Info("ledger", "id", id, "cache", how, "ms", time.Since(start).Milliseconds(), "hands", hands)
	writeJSON(w, http.StatusOK, serveLedger(built, id, from, to, filter, hands))
}

// ledgerBuildError is a build failure with the answer the route gives for it.
type ledgerBuildError struct {
	status int
	body   map[string]string
}

func (e *ledgerBuildError) Error() string { return e.body["error"] }

// buildLedgerFromStore builds a match's whole ledger (before window and filters) from the store:
// the replay document as `/replay` serves it, and the context's highlight events and header.
func (h serverHandlers) buildLedgerFromStore(ctx context.Context, id string, hands bool) (ledgerResponse, error) {
	fail := func(status int, body map[string]string) (ledgerResponse, error) {
		return ledgerResponse{}, &ledgerBuildError{status: status, body: body}
	}
	// Where a first ask's time goes, in the server log: one duration per step.
	var steps []any
	last := time.Now()
	step := func(name string) {
		now := time.Now()
		steps = append(steps, name, now.Sub(last).Milliseconds())
		last = now
	}
	raw, err := h.root.LoadReplay(id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			// Copied (its summary is there) but no document could be built: say so, never a bare
			// "not found" that a caller reads as "no such event".
			if _, merr := h.root.MatchMeta(id); merr == nil {
				return fail(http.StatusConflict, map[string]string{"error": "not_decoded: open it first (node tools/open-match.mjs " + id + ")", "id": id})
			}
			return fail(http.StatusNotFound, map[string]string{"error": "match_not_found", "id": id})
		}
		slog.Error("load replay for ledger", "err", err, "id", id)
		return fail(http.StatusInternalServerError, map[string]string{"error": err.Error()})
	}
	step("loadMs")
	enriched, doc := replayEnriched(ctx, h.root, id, h.labelCat, raw)
	step("enrichMs")
	if doc == nil {
		doc, err = decodeReplayDocument(enriched)
	}
	step("decodeMs")
	if err != nil {
		slog.Error("decode replay for ledger", "err", err, "id", id)
		return fail(http.StatusInternalServerError, map[string]string{"error": err.Error()})
	}
	ctxRes, err := buildContextFrom(contextFilmOf(h.root, id, doc), "")
	if err != nil {
		slog.Error("build context for ledger", "err", err, "id", id)
		return fail(http.StatusInternalServerError, map[string]string{"error": "context unavailable"})
	}
	step("contextMs")
	events, _ := ctxRes["highlight_events"].([]contextJSON)
	var t0 int64
	var playable *float64
	if header, ok := ctxRes["header"].(contextJSON); ok {
		t0 = int64Of(header["t0_ms"])
		if v, ok := header["playable_duration_seconds"]; ok && v != nil {
			s := float64(int64Of(v))
			if f, isF := v.(float64); isF {
				s = f
			}
			playable = &s
		}
	}
	built := buildLedgerAsked(doc, events, t0, playable, hands)
	step("eventsMs")
	slog.Info("ledger build", append([]any{"id", id}, steps...)...)
	return built, nil
}

// serveLedger is a request's answer from a built ledger: its own copy (served), the hand note,
// the window and the filters. The cached value is never written.
func serveLedger(built ledgerResponse, id string, from, to *int64, filter ledgerFilter, hands bool) ledgerResponse {
	out := built.served()
	if !hands && len(filter.kinds) == 0 {
		out.Notes = append(out.Notes, "hand: weapon-in-hand spans are built only when asked (kind=hand)")
	}
	out.MatchID = id
	out.window(from, to)
	out.filter(filter)
	return out
}

// ledgerWindow reads the optional fromMs and toMs (doc ms, inclusive).
func ledgerWindow(r *http.Request) (*int64, *int64, error) {
	read := func(name string) (*int64, error) {
		v := strings.TrimSpace(r.URL.Query().Get(name))
		if v == "" {
			return nil, nil
		}
		f, err := strconv.ParseFloat(v, 64)
		if err != nil || math.IsNaN(f) || math.IsInf(f, 0) {
			return nil, fmt.Errorf("invalid %s", name)
		}
		n := int64(math.Round(f))
		return &n, nil
	}
	from, err := read("fromMs")
	if err != nil {
		return nil, nil, err
	}
	to, err := read("toMs")
	if err != nil {
		return nil, nil, err
	}
	if from != nil && to != nil && *to < *from {
		return nil, nil, errors.New("toMs before fromMs")
	}
	return from, to, nil
}

// window keeps the events between from and to (doc ms, inclusive) and counts them by kind.
func (l *ledgerResponse) window(from, to *int64) {
	l.FromMs, l.ToMs = from, to
	kept := l.Events[:0]
	for _, e := range l.Events {
		if (from == nil || e.Ms >= *from) && (to == nil || e.Ms <= *to) {
			kept = append(kept, e)
		}
	}
	l.Events = kept
	l.Counts = map[string]int{}
	for _, e := range l.Events {
		l.Counts[e.Kind]++
	}
}

// int64Of reads a JSON-ish number (int, int64, float64) as int64; anything else is 0.
func int64Of(v any) int64 {
	switch n := v.(type) {
	case int:
		return int64(n)
	case int64:
		return n
	case float64:
		return int64(n)
	}
	return 0
}

// ledgerBuilder holds the document's lookups while the events are read.
type ledgerBuilder struct {
	doc      *replay.ReplayDocument
	interval int
	bySlot   map[uint32]*replay.Track
	names    map[string]string
	events   []ledgerEvent
	notes    []string
	// slotTracks and xuidTracks list every life with points, to place a player at a frame
	// (serve_ledger_places.go); teams is the roster's team by xuid.
	slotTracks map[uint32][]*replay.Track
	xuidTracks map[string][]*replay.Track
	teams      map[string]int
	// t0Doc is the match's T0 on the document clock (doc ms), nil when the context has no T0.
	t0Doc *int64
	// headerT0 and playableS are the context header's t0_ms and playable_duration_seconds (nil:
	// none), what the match end needs (serve_ledger_rounds.go).
	headerT0  int64
	playableS *float64
	// hand is the weapon-in-hand reader on the placed pickups (serve_ledger_hand.go), built once
	// per ledger on first use and shared by the zoom spans and the reloads.
	hand *handReader
}

// handReader returns the ledger's shared weapon-in-hand reader, building it on first use.
func (b *ledgerBuilder) handReader() *handReader {
	if b.hand == nil {
		_, b.hand = newHandReaders(b.doc)
	}
	return b.hand
}

// buildLedger reads every event of the document and of the context's highlight events, in
// order. `t0` is the context header's `t0_ms` (0 when it has none). Without the header's playable
// duration there is no match end (`round/match`); buildLedgerWithHeader takes it.
func buildLedger(doc *replay.ReplayDocument, highlights []contextJSON, t0 int64) ledgerResponse {
	return buildLedgerWithHeader(doc, highlights, t0, nil)
}

// buildLedgerWithHeader is buildLedger with the header's playable_duration_seconds.
func buildLedgerWithHeader(doc *replay.ReplayDocument, highlights []contextJSON, t0 int64, playableS *float64) ledgerResponse {
	return buildLedgerAsked(doc, highlights, t0, playableS, true)
}

// buildLedgerAsked is buildLedgerWithHeader with the hand spans only when hands asks for them.
func buildLedgerAsked(doc *replay.ReplayDocument, highlights []contextJSON, t0 int64, playableS *float64, hands bool) ledgerResponse {
	b := &ledgerBuilder{doc: doc, interval: doc.FrameIntervalMS, bySlot: map[uint32]*replay.Track{}, names: map[string]string{},
		slotTracks: map[uint32][]*replay.Track{}, xuidTracks: map[string][]*replay.Track{}, teams: map[string]int{},
		headerT0: t0, playableS: playableS}
	for i := range doc.Tracks {
		t := &doc.Tracks[i]
		b.bySlot[t.Slot] = t
		if len(t.Points) > 0 {
			b.slotTracks[t.Slot] = append(b.slotTracks[t.Slot], t)
			if t.XUID != "" {
				b.xuidTracks[t.XUID] = append(b.xuidTracks[t.XUID], t)
			}
		}
	}
	for _, p := range doc.Roster {
		if p.Team != nil {
			b.teams[p.XUID] = *p.Team
		}
	}
	for _, p := range doc.Roster {
		if p.Name != "" {
			b.names[p.XUID] = p.Name
		}
	}
	clock := ledgerClock{FrameIntervalMs: doc.FrameIntervalMS, OriginMs: doc.OriginMs, T0Ms: t0}
	var kills, deaths, medals, modes []ledgerContextEvent
	if doc.OriginMs != nil {
		offset := t0 - *doc.OriginMs
		clock.ContextToDocMs = &offset
		if t0 > 0 {
			b.t0Doc = &offset
		}
		kills, deaths, medals, modes = b.contextEvents(highlights, offset)
	} else if len(highlights) > 0 {
		b.notes = append(b.notes, "kills, deaths and medals not placed: the document has no originMs, so the context clock cannot be put on its frames")
	}
	b.shots()
	b.damages()
	b.actions()
	b.stances()
	b.grenadesAndProjectiles()
	b.shotGrenades()
	b.weaponChanges()
	b.pickups()
	b.zooms()
	if hands {
		b.hands()
	}
	b.deaths(kills, deaths)
	b.kills(kills)
	b.medals(medals, kills)
	b.modeEvents(modes)
	b.scores()
	b.rounds()
	b.objectives()
	b.ballCarries()
	b.translocations()
	b.pings()
	b.spawns()
	b.vehicles()
	b.moreEvents()
	b.deathCauses()
	b.place()
	sort.SliceStable(b.events, func(i, j int) bool {
		p, q := b.events[i], b.events[j]
		if p.Frame != q.Frame {
			return p.Frame < q.Frame
		}
		if ledgerKindRank[p.Kind] != ledgerKindRank[q.Kind] {
			return ledgerKindRank[p.Kind] < ledgerKindRank[q.Kind]
		}
		return p.Ms < q.Ms
	})
	return ledgerResponse{MatchID: doc.MatchID, Clock: clock, Events: b.events, Counts: map[string]int{}, Notes: b.notes}
}

// frameMs is the web's `frameToMs`: a frame's instant on the document clock.
func (b *ledgerBuilder) frameMs(frame int) int64 {
	if b.interval > 0 {
		return int64(frame) * int64(b.interval)
	}
	return int64(math.Round(float64(frame) * 1000 / ledgerFallbackFPS))
}

// msFrame is the frame of a document instant, rounded (the web's `Math.round(msToFrames(ms))`).
func (b *ledgerBuilder) msFrame(ms int64) int {
	if b.interval > 0 {
		return int(math.Round(float64(ms) / float64(b.interval)))
	}
	return int(math.Round(float64(ms) * ledgerFallbackFPS / 1000))
}

// trackWindow is the web's trackWindow (replayLogic.ts): the frame span a track is alive.
// A slot is reused across respawns and across players (document_tracks.go), so the window,
// not just the slot, decides which life owns a frame.
func trackWindow(t *replay.Track) (int, int) {
	end := t.EndFrame
	if end == 0 && len(t.Points) > 0 {
		end = t.Points[len(t.Points)-1].T
	}
	return t.StartFrame, end
}

// trackAt is the web's isAliveAt applied to pick a life: the track among candidates whose
// window covers frame, else the one whose window is nearest frame (ties: earliest start).
// candidates share one slot; nil only when there are none.
func trackAt(candidates []*replay.Track, frame int) *replay.Track {
	var best *replay.Track
	bestDist := -1
	for _, t := range candidates {
		start, end := trackWindow(t)
		if frame >= start && frame <= end {
			return t
		}
		d := start - frame
		if frame > end {
			d = frame - end
		}
		if bestDist < 0 || d < bestDist || (d == bestDist && (best == nil || start < best.StartFrame)) {
			best, bestDist = t, d
		}
	}
	return best
}

// player names the biped of a slot AT FRAME: its life's xuid and team, the roster's name.
//
// BUG FIX (infinite-theater-3d, fix/shot-owner): this used to resolve to b.bySlot[slot], the
// LAST track of the document that ever used the slot, regardless of frame. A slot is reused by
// a later life, possibly a different player (document_tracks.go), so a shot, a weapon change or
// any other event at an EARLIER frame was handed to whoever owned the slot LAST in the match.
// Measured on the eb774bea Obituary match: 2005 of 5974 shots (33.6%) landed more than 3 world
// units from their own attributed player's position at that frame under the old lookup; with
// the frame-aware lookup below, 122 (2.0%, mostly vehicle/no-track edge cases already excluded
// elsewhere) remain beyond 3 units.
func (b *ledgerBuilder) player(slot uint32, frame int) *ledgerPlayer {
	s := slot
	p := &ledgerPlayer{Slot: &s}
	t := trackAt(b.slotTracks[slot], frame)
	if t == nil {
		t = b.bySlot[slot]
	}
	if t != nil {
		team := t.Team
		p.Team = &team
		p.XUID = t.XUID
		p.Gamertag = b.names[t.XUID]
		if p.Gamertag == "" && t.Bot != "" {
			p.Gamertag = t.Bot
		}
	}
	return p
}

// add appends an event at a frame of the grid; the pointer is valid until the next add.
func (b *ledgerBuilder) add(id, kind string, frame int, actor, target *ledgerPlayer, weapon string, facts map[string]any) *ledgerEvent {
	b.events = append(b.events, ledgerEvent{ID: id, Kind: kind, Frame: frame, Ms: b.frameMs(frame), Actor: actor, Target: target, Weapon: weapon, Facts: facts})
	return &b.events[len(b.events)-1]
}

// label is the document's weapon label of an identifier: as written (`0x...` keys), or an 8-digit
// family written bare (`1a22fee6`, the weapon changes and pickups).
func (b *ledgerBuilder) label(w string) (replay.WeaponLabel, bool) {
	if w == "" {
		return replay.WeaponLabel{}, false
	}
	if l, ok := b.doc.WeaponLabels[w]; ok {
		return l, true
	}
	l, ok := b.doc.WeaponLabels["0x"+strings.ToUpper(strings.TrimPrefix(strings.ToLower(w), "0x"))]
	return l, ok
}

// weaponKey is a weapon identifier's title key (`hinf_br75`), "" when the label is unknown.
func (b *ledgerBuilder) weaponKey(w string) string {
	l, _ := b.label(w)
	return l.Key
}

func (b *ledgerBuilder) shots() {
	for i, s := range b.doc.Shots {
		facts := map[string]any{"x": s.X, "y": s.Y, "heading": s.H, "pitch": s.P}
		if s.Weapon != "" {
			facts["w"] = s.Weapon
		}
		if s.O != 0 {
			facts["offsetMs"] = s.O
		}
		if s.Vehicle != nil {
			facts["vehicle"] = *s.Vehicle
		}
		if s.SecondBarrel { // the weapon's other firing mode (schema 160)
			facts["secondBarrel"] = true
		}
		e := b.add(fmt.Sprintf("shot/%d", i), "shot", s.T, b.player(s.Slot, s.T), nil, b.weaponKey(s.Weapon), facts)
		e.Pos = b.ground(s.X, s.Y, b.slotTracks[s.Slot], s.T)
	}
}

func (b *ledgerBuilder) damages() {
	for i, d := range b.doc.Damages {
		var actor *ledgerPlayer
		facts := map[string]any{}
		if d.By != nil {
			actor = b.player(*d.By, d.T)
			if *d.By == d.Slot {
				facts["self"] = true
			}
		}
		if d.Src != nil {
			facts["src"] = *d.Src
		}
		if d.Region != "" { // the body region the hit landed on, shields up or down (schema 155)
			facts["region"] = d.Region
		}
		b.add(fmt.Sprintf("damage/%d", i), "damage", d.T, actor, b.player(d.Slot, d.T), "", facts)
	}
	// The damage on an entity without a published life (docs/EVENT-DROPS.md, D1): a vehicle when
	// a vehicle of the document holds that slot at that frame (facts.vehicle), else an object or a
	// life the document does not publish (facts.entity). The type says which.
	for i, d := range b.doc.EntityDamages {
		var actor *ledgerPlayer
		facts := map[string]any{}
		if d.By != nil {
			actor = b.player(*d.By, d.T)
		}
		if d.Src != nil {
			facts["src"] = *d.Src
		}
		typ, veh := "unnamed", -1
		if d.Ent != nil {
			typ = "entity"
			facts["entity"] = *d.Ent
			if veh = b.vehicleOfSlot(*d.Ent, d.T); veh >= 0 {
				facts["vehicle"] = fmt.Sprintf("vehicle/%d", veh)
				typ = "vehicle"
			}
		}
		e := b.add(fmt.Sprintf("entityDamage/%d", i), "damage", d.T, actor, nil, "", facts)
		e.Type = typ
		if veh >= 0 {
			e.Pos = vehicleAt(&b.doc.Vehicles[veh], d.T)
		}
	}
}

// vehicleOfSlot is the index of the document's vehicle that holds slot at frame (its life spans
// it), -1 when none does.
func (b *ledgerBuilder) vehicleOfSlot(slot uint32, frame int) int {
	for i := range b.doc.Vehicles {
		v := &b.doc.Vehicles[i]
		if v.Slot == slot && frame >= v.T0 && frame <= max(v.T1, v.T1Max) {
			return i
		}
	}
	return -1
}

// spawns lists each published life's start (the life window's first frame, trackWindow) as a
// `spawn` event, with the window's end in facts.endFrame and facts.endMs: who is alive when.
func (b *ledgerBuilder) spawns() {
	for i := range b.doc.Tracks {
		t := &b.doc.Tracks[i]
		if len(t.Points) == 0 {
			continue
		}
		start, end := trackWindow(t)
		b.add(fmt.Sprintf("spawn/%d", i), "spawn", start, b.player(t.Slot, start), nil, "", map[string]any{"endFrame": end, "endMs": b.frameMs(end)})
	}
}

func (b *ledgerBuilder) actions() {
	for i, a := range b.doc.Actions {
		// A jump is the jump button's impulse the film's control view records (schema 111,
		// replay.PlayerAction kind `jump`). A reload is listed too (it used to stay out; the
		// screen-edge sweeps need to find reload moments): its type is the weapon in hand at that
		// frame, named the way a zoom span's is (zoomWeapon: the HUD corner's hand rule,
		// `weaponFrom: "held"`; only when the film cannot place the hand, the life's shots at or
		// around that frame, marked `typeInferred`), and none when neither names it.
		if a.Kind != "melee" && a.Kind != "throwStart" && a.Kind != "jump" && a.Kind != "reload" {
			continue
		}
		facts := map[string]any{"eventMs": a.Ms}
		weapon := ""
		if a.Kind == "reload" {
			if t := trackAt(b.slotTracks[a.Slot], a.T); t != nil {
				start, end := trackWindow(t)
				key, from, _ := b.zoomWeapon(b.handReader(), t, start, end, float64(a.T), float64(a.T))
				if from != "" {
					weapon = key
					facts["weaponFrom"] = from
					if from != "held" {
						facts["typeInferred"] = true
					}
				}
			}
		}
		e := b.add(fmt.Sprintf("action/%d", i), a.Kind, a.T, b.player(a.Slot, a.T), nil, weapon, facts)
		if a.Kind == "reload" {
			e.Type = weapon
		}
	}
}

// stances lists each movement-state span of the document (`doc.Stances`: crouch, slide, sprint,
// clamber read from the film, jumpDerived derived) as a `stance` event typed by its kind: `ms` the
// span's start, facts.endMs and facts.endFrame its end (like a zoom span), the millisecond bounds
// the control view gives crouch and slide in facts.ms0 / facts.ms1 when present.
func (b *ledgerBuilder) stances() {
	for i, s := range b.doc.Stances {
		facts := map[string]any{"endFrame": s.T1, "endMs": b.frameMs(s.T1), "durationMs": b.frameMs(s.T1) - b.frameMs(s.T0)}
		if s.Ms0 != nil {
			facts["ms0"] = *s.Ms0
		}
		if s.Ms1 != nil {
			facts["ms1"] = *s.Ms1
		}
		b.add(fmt.Sprintf("stance/%d", i), "stance", s.T0, b.player(s.Slot, s.T0), nil, "", facts).Type = s.Kind
	}
}

// grenadeName is the grenade type's English label (`grenadeLabels`, by rank), "" when unknown.
func (b *ledgerBuilder) grenadeName(rank int) string {
	if rank < 0 || rank >= len(b.doc.GrenadeLabels) {
		return ""
	}
	return b.doc.GrenadeLabels[rank].Text["en"]
}

// grenadesAndProjectiles reads the throws, the flights and their detonations. A throw with a
// flight detonates at its projectile's `detoT`; a point-blank stick (`s` = biped, no flight)
// at its own `deto`; a shot projectile detonates only when its weapon declares `impact`
// (`shotImpactFx.ts` draws the same set).
func (b *ledgerBuilder) grenadesAndProjectiles() {
	grenadeOf := map[int]int{}
	for i, g := range b.doc.Grenades {
		facts := map[string]any{"rank": g.Rank, "surface": g.Src, "x": g.X, "y": g.Y}
		name := b.grenadeName(g.Rank)
		if name != "" {
			facts["type"] = name
		}
		var throwZ *float32
		switch {
		case g.Proj != nil:
			facts["flight"] = fmt.Sprintf("projectile/%d", *g.Proj)
			grenadeOf[*g.Proj] = i
			if *g.Proj >= 0 && *g.Proj < len(b.doc.Projectiles) && len(b.doc.Projectiles[*g.Proj].Z) > 0 {
				throwZ = &b.doc.Projectiles[*g.Proj].Z[0]
			}
		case g.Deto != nil:
			facts["pointBlank"] = true
			facts["detonation"] = g.Deto.T
			d := b.add(fmt.Sprintf("detonation/grenade/%d", i), "detonation", g.Deto.T, b.player(g.Slot, g.Deto.T), nil, "",
				map[string]any{"of": fmt.Sprintf("grenade/%d", i), "rank": g.Rank, "type": name, "x": g.Deto.X, "y": g.Deto.Y, "z": g.Deto.Z, "read": true})
			d.Type = strings.ToLower(name)
			d.Pos = &ledgerPos{X: g.Deto.X, Y: g.Deto.Y, Z: g.Deto.Z, From: posEvent}
		}
		e := b.add(fmt.Sprintf("grenade/%d", i), "grenade", g.T, b.player(g.Slot, g.T), nil, "", facts)
		e.Type = strings.ToLower(name)
		if throwZ != nil {
			e.Pos = &ledgerPos{X: g.X, Y: g.Y, Z: *throwZ, From: posEvent}
		} else {
			e.Pos = b.ground(g.X, g.Y, b.slotTracks[g.Slot], g.T)
		}
	}
	for i, p := range b.doc.Projectiles {
		var actor *ledgerPlayer
		weapon := ""
		facts := map[string]any{"detonation": p.DetoT, "read": p.DetoLue}
		if len(p.P) > 0 {
			facts["end"] = p.T0 + int(p.P[len(p.P)-1][0])
		}
		if p.Attach != nil {
			facts["attach"] = map[string]any{"from": p.Attach.FromFrame, "parentSlot": p.Attach.ParentSlot, "node": p.Attach.Node}
		}
		detonates := false
		typ := ""
		if gi, ok := grenadeOf[i]; ok {
			g := b.doc.Grenades[gi]
			actor = b.player(g.Slot, g.T)
			facts["grenade"] = fmt.Sprintf("grenade/%d", gi)
			typ = b.grenadeName(g.Rank)
			detonates = true
		} else if p.Shot != nil && *p.Shot >= 0 && *p.Shot < len(b.doc.Shots) {
			s := b.doc.Shots[*p.Shot]
			actor = b.player(s.Slot, s.T)
			weapon = b.weaponKey(s.Weapon)
			facts["shot"] = fmt.Sprintf("shot/%d", *p.Shot)
			l, _ := b.label(s.Weapon)
			detonates = l.Impact
		}
		e := b.add(fmt.Sprintf("projectile/%d", i), "projectile", p.T0, actor, nil, weapon, facts)
		e.Type = strings.ToLower(typ)
		if len(p.P) > 0 && len(p.Z) > 0 {
			e.Pos = &ledgerPos{X: p.P[0][1], Y: p.P[0][2], Z: p.Z[0], From: posEvent}
		}
		if detonates {
			df := map[string]any{"of": fmt.Sprintf("projectile/%d", i), "x": p.DetoX, "y": p.DetoY, "read": p.DetoLue}
			if typ != "" {
				df["type"] = typ
			}
			d := b.add(fmt.Sprintf("detonation/projectile/%d", i), "detonation", p.DetoT, actor, nil, weapon, df)
			d.Type = strings.ToLower(typ)
			d.Pos = b.detonationPos(&p)
		}
	}
}

// shotGrenades reads the dispensers' grenades that gunfire blew up (`grenadeItems[].deto`, the film's
// detonation of the grenade, in the packet that deletes it): a detonation of the grenade's type at its
// own place. The film names no shooter, so the event has no actor.
func (b *ledgerBuilder) shotGrenades() {
	for i, it := range b.doc.GrenadeItems {
		if it.Deto == nil {
			continue
		}
		name := b.grenadeName(it.R)
		facts := map[string]any{"of": fmt.Sprintf("grenadeItem/%d", i), "rank": it.R, "family": it.Family,
			"holder": it.Holder, "x": it.Deto.X, "y": it.Deto.Y, "z": it.Deto.Z, "read": true, "shotOnDispenser": true}
		if name != "" {
			facts["type"] = name
		}
		d := b.add(fmt.Sprintf("detonation/item/%d", i), "detonation", it.Deto.T, nil, nil, "", facts)
		d.Type = strings.ToLower(name)
		d.Pos = &ledgerPos{X: it.Deto.X, Y: it.Deto.Y, Z: it.Deto.Z, From: posEvent}
	}
}

func (b *ledgerBuilder) weaponChanges() {
	for i, c := range b.doc.WeaponChanges {
		facts := map[string]any{"change": string(c.Kind), "w": c.W}
		if c.From != "" {
			facts["from"] = b.weaponKey(c.From)
		}
		if c.K != nil {
			facts["weaponSlot"] = *c.K
		}
		b.add(fmt.Sprintf("weaponChange/%d", i), "weaponChange", c.T, b.player(c.Slot, c.T), nil, b.weaponKey(c.W), facts)
	}
}

func (b *ledgerBuilder) pickups() {
	for i, p := range b.doc.Pickups {
		facts := map[string]any{"pickup": string(p.Kind), "w": p.W}
		if p.Family != "" {
			facts["family"] = p.Family
		}
		b.add(fmt.Sprintf("pickup/%d", i), "pickup", p.T, b.player(p.Slot, p.T), nil, b.weaponKey(p.W), facts).Type = p.Family
	}
}

// ledgerContextEvent is a context kill or death placed on the document clock.
type ledgerContextEvent struct {
	ev    contextJSON
	ms    int64
	actor string
	// victim is the kill's victim; "" for a death (its actor is the one who died).
	victim string
	id     string
	// victimSlot is the life a kill without a victim xuid (a bot's) was joined to by its end.
	victimSlot *uint32
}

// contextEvents places the context's kills and deaths on the document clock and names each
// kill by its killer, victim and rank among that pair's kills (`kill/<killer>/<victim>/<n>`,
// stable whatever the window).
func (b *ledgerBuilder) contextEvents(highlights []contextJSON, offset int64) (kills, deaths, medals, modes []ledgerContextEvent) {
	for _, e := range highlights {
		ms := int64Of(e["event_time_ms"]) + offset
		switch e["event_type"] {
		case "kill":
			kills = append(kills, ledgerContextEvent{ev: e, ms: ms, actor: textValue(e["actor_xuid"]), victim: textValue(e["victim_xuid"])})
		case "death":
			deaths = append(deaths, ledgerContextEvent{ev: e, ms: ms, actor: textValue(e["actor_xuid"])})
		case "medal":
			// Every medal the film awarded is listed (docs/EVENT-DROPS.md, L3): one the context could
			// not name is "unknown", never dropped. Its id is what both sides read as is: actor,
			// context instant, English name.
			name := textValue(e["medal_name"])
			if name == "" {
				name = "unknown"
			}
			actor := textValue(e["actor_xuid"])
			id := fmt.Sprintf("medal/%s/%d/%s", actor, int64Of(e["event_time_ms"]), name)
			medals = append(medals, ledgerContextEvent{ev: e, ms: ms, actor: actor, id: id})
		case "mode":
			actor := textValue(e["actor_xuid"])
			id := fmt.Sprintf("mode/%s/%d", actor, int64Of(e["event_time_ms"]))
			modes = append(modes, ledgerContextEvent{ev: e, ms: ms, actor: actor, id: id})
		}
	}
	sort.SliceStable(kills, func(i, j int) bool { return kills[i].ms < kills[j].ms })
	rank := map[string]int{}
	for i := range kills {
		pair := kills[i].actor + "/" + kills[i].victim
		kills[i].id = fmt.Sprintf("kill/%s/%d", pair, rank[pair])
		rank[pair]++
	}
	return kills, deaths, medals, modes
}

// contextPlayer names a player of a context event from its own fields.
func contextPlayer(e contextJSON, prefix string) *ledgerPlayer {
	xuid := textValue(e[prefix+"_xuid"])
	if xuid == "" {
		return nil
	}
	p := &ledgerPlayer{XUID: xuid, Gamertag: textValue(e[prefix+"_gamertag"])}
	if v, ok := e[prefix+"_team_id"]; ok {
		team := int(int64Of(v))
		p.Team = &team
	}
	return p
}

// killWeapon is a kill's weapon key as the context resolved it (decorateContextKills, through
// killWeapons: a key several weapons share is named by the killer's own last shot), with the
// weapons it may be when it could not be resolved.
func (b *ledgerBuilder) killWeapon(k ledgerContextEvent) (key string, shared []string) {
	key = textValue(k.ev["weapon_key"])
	switch v := k.ev["weapon_shared"].(type) {
	case []string:
		shared = v
	case []any:
		for _, s := range v {
			shared = append(shared, textValue(s))
		}
	}
	return key, shared
}
func (b *ledgerBuilder) kills(kills []ledgerContextEvent) {
	for _, k := range kills {
		facts := map[string]any{}
		for _, field := range []string{"headshot", "weapon_label", "assist_state", "assist_gamertag", "killer_damage_pct", "assist_damage_pct"} {
			if v, ok := k.ev[field]; ok {
				facts[field] = v
			}
		}
		// How the context named the victim, when it is not the kill cause (serve_context_film.go
		// fillKillVictims): a bot, a death highlight of the same instant, or not at all.
		for _, field := range []string{"victim_bot", "victim_source", "victim_unread", "before_t0"} {
			if v, ok := k.ev[field]; ok {
				facts[field] = v
			}
		}
		facts["contextMs"] = int64Of(k.ev["event_time_ms"])
		weapon, shared := b.killWeapon(k)
		if shared != nil {
			facts["weaponShared"] = shared
		}
		e := ledgerEvent{ID: k.id, Kind: "kill", Frame: b.msFrame(k.ms), Ms: k.ms, Actor: contextPlayer(k.ev, "actor"), Target: contextPlayer(k.ev, "victim"), Weapon: weapon, Facts: facts}
		if e.Target == nil && k.victimSlot != nil {
			// A bot victim: the life whose end the kill closes names it (deaths).
			e.Target = b.player(*k.victimSlot, e.Frame)
			facts["victimFrom"] = "lifeEnd"
		}
		b.events = append(b.events, e)
	}
}

// modeEvents lists the film's mode highlight events (type hint 10): who, when, and their code.
// Their meaning is not decoded (docs/EVENT-DROPS.md, L4); they are listed so that no event the
// film's highlight chunk holds is missing from the ledger.
func (b *ledgerBuilder) modeEvents(modes []ledgerContextEvent) {
	for _, m := range modes {
		facts := map[string]any{"contextMs": int64Of(m.ev["event_time_ms"])}
		typ := "mode"
		if v, ok := m.ev["mode_code"]; ok {
			facts["code"] = v
			typ = fmt.Sprintf("code%d", int64Of(v))
		}
		b.events = append(b.events, ledgerEvent{ID: m.id, Kind: "modeEvent", Type: typ, Frame: b.msFrame(m.ms), Ms: m.ms, Actor: contextPlayer(m.ev, "actor"), Facts: facts})
	}
}

// medals reads the medals, each attached to its actor's nearest kill within ledgerMedalAttachMs
// (the web's `alignFeedByOrigin` rule), or to none.
func (b *ledgerBuilder) medals(medals, kills []ledgerContextEvent) {
	for _, m := range medals {
		facts := map[string]any{"contextMs": int64Of(m.ev["event_time_ms"])}
		if textValue(m.ev["medal_name"]) == "" {
			facts["name"] = "unknown"
		}
		for _, field := range []string{"medal_name", "medal_label", "medal_description", "medal_image_url", "medal_name_id", "medal_unknown", "medal_code"} {
			if v, ok := m.ev[field]; ok {
				facts[strings.TrimPrefix(field, "medal_")] = v
			}
		}
		var kill *ledgerContextEvent
		for i := range kills {
			k := &kills[i]
			dt := k.ms - m.ms
			if dt < 0 {
				dt = -dt
			}
			if k.actor == m.actor && dt <= ledgerMedalAttachMs && (kill == nil || dt < abs64(kill.ms-m.ms)) {
				kill = k
			}
		}
		if kill != nil {
			facts["kill"] = kill.id
		}
		b.events = append(b.events, ledgerEvent{ID: m.id, Kind: "medal", Frame: b.msFrame(m.ms), Ms: m.ms, Actor: contextPlayer(m.ev, "actor"), Facts: facts})
	}
}

func abs64(n int64) int64 {
	if n < 0 {
		return -n
	}
	return n
}

// deaths reads each life's end that is a death: a kill names its player as victim, or a context
// death event names him, within [end - ledgerDeathBefore frames, end + ledgerDeathAfterMs].
//
// No death the film records is dropped (docs/EVENT-DROPS.md, L1, L2, L5):
//   - a life without a xuid (a bot's) ends in a death when a kill without a victim xuid (the
//     killsource's bot victim) falls in its window: the nearest such kill names it, and the kill
//     gets the life as its target;
//   - a context death event that no life end claims is a death of its own, at its own instant
//     (`facts.lifeUnmatched`);
//   - a life with no such event but a later life of the same player is a death (cause unread) when
//     the film's death events were not read; when they were, every death of a named player has its
//     event, so that life end is a `lifeEnd` (a round reset), listed and not counted as a death;
//     so is a life that ends before the match's T0 (the pre-game spawn, `facts.preGame`). A
//     neutral death of the document in the window keeps it a death in both cases.
//
// A life that ends with none of these is the end of the film for that player, not a death.
func (b *ledgerBuilder) deaths(kills, deaths []ledgerContextEvent) {
	later := map[string]int{}
	for _, t := range b.doc.Tracks {
		start := t.StartFrame
		if start == 0 && len(t.Points) > 0 {
			start = t.Points[0].T
		}
		if t.XUID != "" && start > later[t.XUID] {
			later[t.XUID] = start
		}
	}
	usedKill := make([]bool, len(kills))
	usedDeath := make([]bool, len(deaths))
	for i := range b.doc.Tracks {
		t := &b.doc.Tracks[i]
		end := t.EndFrame
		if end == 0 && len(t.Points) > 0 {
			end = t.Points[len(t.Points)-1].T
		}
		lo, hi := b.frameMs(end-ledgerDeathBefore), b.frameMs(end)+ledgerDeathAfterMs
		endMs := b.frameMs(end)
		// near is the unused event of the list nearest the life's end within its window whose
		// subject is `who`.
		near := func(list []ledgerContextEvent, used []bool, who func(ledgerContextEvent) string, want string) int {
			best, gap := -1, int64(math.MaxInt64)
			for j := range list {
				if used[j] || who(list[j]) != want || list[j].ms < lo || list[j].ms > hi {
					continue
				}
				if d := abs64(list[j].ms - endMs); d < gap {
					best, gap = j, d
				}
			}
			return best
		}
		facts := map[string]any{}
		weapon := ""
		kind := "death"
		victim := func(e ledgerContextEvent) string { return e.victim }
		if t.XUID == "" {
			k := near(kills, usedKill, victim, "")
			if k < 0 {
				continue
			}
			usedKill[k] = true
			slot := t.Slot
			kills[k].victimSlot = &slot
			facts["cause"] = "killed"
			facts["kill"] = kills[k].id
			facts["victimBot"] = true
			if killer := contextPlayer(kills[k].ev, "actor"); killer != nil {
				facts["killer"] = killer
			}
			weapon, _ = b.killWeapon(kills[k])
		} else if k := near(kills, usedKill, victim, t.XUID); k >= 0 {
			usedKill[k] = true
			facts["cause"] = "killed"
			facts["kill"] = kills[k].id
			if killer := contextPlayer(kills[k].ev, "actor"); killer != nil {
				facts["killer"] = killer
			}
			weapon, _ = b.killWeapon(kills[k])
			if d := near(deaths, usedDeath, func(e ledgerContextEvent) string { return e.actor }, t.XUID); d >= 0 {
				usedDeath[d] = true
			}
		} else if d := near(deaths, usedDeath, func(e ledgerContextEvent) string { return e.actor }, t.XUID); d >= 0 {
			usedDeath[d] = true
			facts["cause"] = "died"
		} else if later[t.XUID] > end {
			facts["cause"] = "unread"
			preGame := b.t0Doc != nil && endMs < *b.t0Doc
			if (len(deaths) > 0 || preGame) && !b.neutralDeathNear(t.XUID, lo, hi) {
				kind = "lifeEnd"
				if preGame {
					facts["preGame"] = true
				}
			}
		} else {
			continue
		}
		facts["lifeStart"] = t.StartFrame
		id := fmt.Sprintf("death/%d", t.Slot)
		if kind == "lifeEnd" {
			id = fmt.Sprintf("lifeEnd/%d", t.Slot)
		}
		b.add(id, kind, end, b.player(t.Slot, end), nil, weapon, facts)
	}
	// Every death event no life end claimed is a death at its own instant.
	for j, d := range deaths {
		if usedDeath[j] {
			continue
		}
		facts := map[string]any{"cause": "died", "lifeUnmatched": true, "contextMs": int64Of(d.ev["event_time_ms"])}
		for k := range kills {
			if kills[k].victim == d.actor && kills[k].victim != "" && abs64(kills[k].ms-d.ms) <= ledgerDeathAfterMs {
				facts["cause"] = "killed"
				facts["kill"] = kills[k].id
				if killer := contextPlayer(kills[k].ev, "actor"); killer != nil {
					facts["killer"] = killer
				}
				break
			}
		}
		b.events = append(b.events, ledgerEvent{ID: fmt.Sprintf("death/event/%s/%d", d.actor, int64Of(d.ev["event_time_ms"])),
			Kind: "death", Frame: b.msFrame(d.ms), Ms: d.ms, Actor: contextPlayer(d.ev, "actor"), Facts: facts})
	}
}

// neutralDeathNear says whether the document's neutral deaths (a death no one is credited with, read
// by the decoder itself) hold one of this player within [lo, hi] doc ms: such a life end is a death
// even when the film wrote no death highlight for it.
func (b *ledgerBuilder) neutralDeathNear(xuid string, lo, hi int64) bool {
	if b.doc.OriginMs == nil {
		return false
	}
	for _, n := range b.doc.NeutralDeaths {
		if ms := int64(n.FeedMs) - *b.doc.OriginMs; n.XUID == xuid && ms >= lo && ms <= hi {
			return true
		}
	}
	return false
}

// scores reads each team's score ticks (`scoreTimeline`), with the score of every team after it.
func (b *ledgerBuilder) scores() {
	st := b.doc.ScoreTimeline
	if st == nil {
		return
	}
	type tick struct {
		team, round, t, v int
	}
	var ticks []tick
	for _, team := range st.Teams {
		if team.TeamID == nil {
			continue
		}
		if len(team.Rounds) > 0 {
			for _, r := range team.Rounds {
				for _, p := range r.Points {
					ticks = append(ticks, tick{*team.TeamID, r.Round, p.T, p.V})
				}
			}
			continue
		}
		for _, p := range team.Total {
			ticks = append(ticks, tick{*team.TeamID, -1, p.T, p.V})
		}
	}
	sort.SliceStable(ticks, func(i, j int) bool {
		if ticks[i].t != ticks[j].t {
			return ticks[i].t < ticks[j].t
		}
		return ticks[i].team < ticks[j].team
	})
	now := map[int]int{}
	for _, team := range st.Teams {
		if team.TeamID != nil {
			now[*team.TeamID] = 0
		}
	}
	for _, k := range ticks {
		now[k.team] = k.v
		after := map[string]int{}
		for team, v := range now {
			after[strconv.Itoa(team)] = v
		}
		team := k.team
		facts := map[string]any{"team": team, "value": k.v, "after": after}
		if k.round >= 0 {
			facts["round"] = k.round
		}
		if st.TargetScore != nil {
			facts["target"] = *st.TargetScore
		}
		b.events = append(b.events, ledgerEvent{ID: fmt.Sprintf("score/%d/%d", team, k.v), Kind: "score", Frame: k.t, Ms: b.frameMs(k.t), Actor: &ledgerPlayer{Team: &team}, Facts: facts})
	}
}
