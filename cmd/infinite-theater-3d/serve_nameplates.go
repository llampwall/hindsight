// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// serve_nameplates.go — the players' Halo Infinite nameplates:
//
//	GET /api/matches/{id}/nameplates               one row per player (JSON)
//	GET /api/nameplates/{theme}/{palette}/card     the wide nameplate card (PNG)
//	GET /api/nameplates/{theme}/{palette}/emblem   the square emblem (PNG)
//
// The film is the source: each player's customization block holds the nameplate's emblem theme
// StringID and palette ConfigurationId (internal/filmlook). The theme is the Spartan emblem
// item's ThemeName (CONFIRMED on match 00008279: six players' film themes equal their emblem
// items' ThemeName, with the same palette). The stored customization is fetched after the match
// and can name a newer emblem (two players of that match changed theirs later), so its emblem
// stem is used only when its ConfigurationId equals the film's palette and, when the item file
// is readable, its ThemeName equals the film's theme.
//
// The card is the game-file drawer's (nameplateDrawer, nil until it is plugged in), in the
// player's own palette, whenever it can draw it; else Halo's own pre-rendered PNG when Waypoint's
// emblem mapping lists the stem and palette (cached under <data>\gamecms\waypoint, never
// shipped); else 404. Waypoint's card images are drawn in one fixed palette, so a stemmed card
// in another palette came out wrong (white text on a white card). The square emblem still takes
// Waypoint's image first. The X-Nameplate-Source header says which one was served.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/JGtm/halo-infinite-film-decoder/decfilm"

	"github.com/llampwall/infinite-theater-3d/internal/filmlook"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// nameplateDrawer draws a nameplate card and a square emblem from the game files (the
// emblems.Drawer of internal/emblems). theme is the emblem item's ThemeName StringID. An error
// means it cannot draw it.
type nameplateDrawer interface {
	// NameplateInfo says whether the drawer can draw this nameplate, with its text color.
	NameplateInfo(theme, palette uint32) (textColor string, ok bool)
	Nameplate(theme, palette uint32, height int) (png []byte, textColor string, err error)
	Emblem(theme, palette uint32, size int) (png []byte, err error)
}

// Sizes asked of the drawer. The card is drawn at Halo's own image height (196 to 240), so an
// export at 4K stays sharp.
const (
	nameplateCardHeight = 240
	nameplateEmblemSize = 256
)

// waypointMappingPath is Waypoint's emblem mapping, under the GameCMS endpoint:
// { "<emblem stem>": { "<palette as signed decimal>": {emblemCmsPath, nameplateCmsPath, textColor} } }.
const waypointMappingPath = "Waypoint/file/images/emblems/mapping.json"

// waypointMappingMaxAge is how long the cached mapping is used before it is fetched again
// (Waypoint adds emblems over time).
const waypointMappingMaxAge = 7 * 24 * time.Hour

type waypointImages struct {
	Emblem    string `json:"emblemCmsPath"`
	Nameplate string `json:"nameplateCmsPath"`
	TextColor string `json:"textColor"`
}

// nameplateRow is one player's row of GET /api/matches/{id}/nameplates.
type nameplateRow struct {
	Gamertag   string `json:"gamertag"`
	XUID       string `json:"xuid,omitempty"`
	Team       int    `json:"team"`
	Theme      string `json:"theme"`
	Palette    string `json:"palette"`
	ServiceTag string `json:"serviceTag"`
	TextColor  string `json:"textColor"`
	Image      string `json:"image"`
	Emblem     string `json:"emblem"`
}

// nameplateSource holds the drawer, the GameCMS reader and the caches.
type nameplateSource struct {
	// gamecms downloads a file under the GameCMS endpoint (haloapi.Client.GameCMSFile, or
	// ProgressionFile for "progression/file/..."); nil or an error means signed out or offline.
	gamecms func(ctx context.Context, rel string) ([]byte, error)
	drawer  nameplateDrawer

	mu      sync.Mutex
	matches map[string][]nameplateRow
	mapping map[string]map[string]waypointImages
	// mappingTried is when the mapping was last loaded or fetched (a failed fetch is not
	// retried for a minute).
	mappingTried time.Time
}

func newNameplateSource(gamecms func(ctx context.Context, rel string) ([]byte, error)) *nameplateSource {
	return &nameplateSource{gamecms: gamecms, matches: map[string][]nameplateRow{}}
}

func hex8(v uint32) string { return fmt.Sprintf("%08x", v) }

func paletteKey(palette uint32) string { return strconv.Itoa(int(int32(palette))) }

// emblemStem answers the stem of an inventory path "Inventory/Spartan/Emblems/<stem>.json".
func emblemStem(p string) string {
	i := strings.LastIndex(p, "/")
	return strings.TrimSuffix(p[i+1:], ".json")
}

// appearance reads the stored customization's nameplate emblem and service tag.
type appearance struct {
	Stem       string
	Palette    uint32
	ServiceTag string
	ok         bool
}

func readAppearance(root *store.Root, id, xuid string) appearance {
	if !xuidValid(xuid) {
		return appearance{}
	}
	raw, err := os.ReadFile(customizationPath(root, id, xuid))
	if err != nil {
		return appearance{}
	}
	var c struct {
		Appearance struct {
			ServiceTag string `json:"ServiceTag"`
			Emblem     struct {
				EmblemPath      string `json:"EmblemPath"`
				ConfigurationID int64  `json:"ConfigurationId"`
			} `json:"Emblem"`
		} `json:"Appearance"`
	}
	if json.Unmarshal(raw, &c) != nil {
		return appearance{}
	}
	a := c.Appearance
	return appearance{Stem: emblemStem(a.Emblem.EmblemPath), Palette: uint32(int32(a.Emblem.ConfigurationID)), ServiceTag: a.ServiceTag, ok: true}
}

// emblemThemeName answers the ThemeName of Inventory/Spartan/Emblems/<stem>.json from the
// shared GameCMS cache, fetching and caching it when missing; false when it cannot be read.
func (s *nameplateSource) emblemThemeName(ctx context.Context, root *store.Root, stem string) (uint32, bool) {
	inv := "Inventory/Spartan/Emblems/" + stem + ".json"
	path := gamecmsPath(root, inv)
	raw, err := os.ReadFile(path)
	if err != nil && s.gamecms != nil {
		if raw, err = s.gamecms(ctx, "progression/file/"+inv); err == nil {
			_ = root.WriteFile(path, raw)
		}
	}
	if err != nil {
		return 0, false
	}
	var v struct {
		ThemeName *struct {
			ID int64 `json:"m_identifier"`
		} `json:"ThemeName"`
	}
	if json.Unmarshal(raw, &v) != nil || v.ThemeName == nil {
		return 0, false
	}
	return uint32(int32(v.ThemeName.ID)), true
}

// waypointMapping answers Waypoint's emblem mapping: the cached file when fresh, else fetched
// (and cached), else the stale cache; nil when none can be read.
func (s *nameplateSource) waypointMapping(ctx context.Context, root *store.Root) map[string]map[string]waypointImages {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.mapping != nil && time.Since(s.mappingTried) < waypointMappingMaxAge {
		return s.mapping
	}
	if s.mapping == nil && !s.mappingTried.IsZero() && time.Since(s.mappingTried) < time.Minute {
		return nil
	}
	s.mappingTried = time.Now()
	path := gamecmsPath(root, waypointMappingPath)
	parse := func(raw []byte) map[string]map[string]waypointImages {
		var m map[string]map[string]waypointImages
		if json.Unmarshal(raw, &m) != nil || len(m) == 0 {
			return nil
		}
		return m
	}
	var cached map[string]map[string]waypointImages
	if fi, err := os.Stat(path); err == nil {
		if raw, err := os.ReadFile(path); err == nil {
			cached = parse(raw)
		}
		if cached != nil && time.Since(fi.ModTime()) < waypointMappingMaxAge {
			s.mapping = cached
			return cached
		}
	}
	if s.gamecms != nil {
		if raw, err := s.gamecms(ctx, waypointMappingPath); err == nil {
			if m := parse(raw); m != nil {
				_ = root.WriteFile(path, raw)
				s.mapping = m
				return m
			}
		} else {
			slog.Warn("nameplates: Waypoint emblem mapping not fetched", "err", err)
		}
	}
	s.mapping = cached
	return cached
}

// waypointFor answers Halo's images for stem and palette, if the mapping lists them.
func (s *nameplateSource) waypointFor(ctx context.Context, root *store.Root, stem string, palette uint32) (waypointImages, bool) {
	if stem == "" {
		return waypointImages{}, false
	}
	m := s.waypointMapping(ctx, root)
	img, ok := m[stem][paletteKey(palette)]
	return img, ok
}

// filmLooks reads every player's customization block from the stored film.
func filmLooks(root *store.Root, id string) []filmlook.Look {
	dir, err := root.MatchChunksDir(id)
	if err != nil {
		return nil
	}
	var chunks [][]byte
	for i := 0; ; i++ {
		c, err := decfilm.ReadFilmChunk(dir, i)
		if err != nil {
			break
		}
		chunks = append(chunks, c)
	}
	return filmlook.Players(chunks...)
}

// matchNameplates builds the rows of a match: one per film block (the film's ids first), joined
// to the roster by gamertag for the xuid, then the roster players the film has no block for.
func (s *nameplateSource) matchNameplates(ctx context.Context, root *store.Root, id string, players []store.Player) []nameplateRow {
	byTag := map[string]store.Player{}
	for _, p := range players {
		byTag[strings.ToLower(p.Name)] = p
	}
	rows := []nameplateRow{}
	seen := map[string]bool{}
	add := func(gamertag string, p store.Player, team int, theme, palette uint32, fromFilm bool) {
		a := readAppearance(root, id, p.XUID)
		stem := ""
		if a.ok && a.Stem != "" && (!fromFilm || a.Palette == palette) {
			stem = a.Stem
			if fromFilm {
				if tn, ok := s.emblemThemeName(ctx, root, stem); ok && tn != theme {
					stem = "" // the customization names a newer emblem than the film's
				}
			} else {
				palette = a.Palette
				if tn, ok := s.emblemThemeName(ctx, root, stem); ok {
					theme = tn
				}
			}
		}
		r := nameplateRow{Gamertag: gamertag, XUID: p.XUID, Team: team, Theme: hex8(theme), Palette: hex8(palette), ServiceTag: a.ServiceTag}
		base := "/api/nameplates/" + r.Theme + "/" + r.Palette + "/"
		q := ""
		if stem != "" {
			q = "?stem=" + url.QueryEscape(stem)
		}
		img, haloOK := s.waypointFor(ctx, root, stem, palette)
		if haloOK {
			r.TextColor = img.TextColor
		}
		// The card route draws the game-data card in the player's palette whenever the drawer
		// can (cardFromGameData), so its text color is the palette's; Waypoint's color goes with
		// Waypoint's image only.
		canDraw := false
		if s.drawer != nil && theme != 0 {
			var color string
			if color, canDraw = s.drawer.NameplateInfo(theme, palette); canDraw {
				r.TextColor = color
			}
		}
		if (haloOK && img.Nameplate != "") || canDraw {
			// The card's URL carries its revision: the images are served immutable, so a browser
			// cache holding the card from before it was drawn first would keep serving it.
			sep := "?"
			if q != "" {
				sep = "&"
			}
			r.Image = base + "card" + q + sep + "r=" + nameplateCardRevision
		}
		if (haloOK && img.Emblem != "") || canDraw {
			r.Emblem = base + "emblem" + q
		}
		rows = append(rows, r)
	}
	for _, l := range filmLooks(root, id) {
		p, ok := byTag[strings.ToLower(l.Gamertag)]
		if !ok {
			p = store.Player{Name: l.Gamertag}
		}
		seen[strings.ToLower(l.Gamertag)] = true
		add(l.Gamertag, p, l.Team, l.Nameplate.Theme, l.Nameplate.Palette, true)
	}
	for _, p := range players {
		if seen[strings.ToLower(p.Name)] || p.IsBot {
			continue
		}
		add(p.Name, p, p.TeamID, 0, 0, false)
	}
	return rows
}

func (h serverHandlers) handleMatchNameplates(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !store.MatchIDValid(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid match id"})
		return
	}
	s := h.nameplates
	s.mu.Lock()
	rows, ok := s.matches[id]
	s.mu.Unlock()
	if !ok {
		meta, err := h.root.MatchMeta(id)
		if err != nil {
			if errors.Is(err, store.ErrNotFound) {
				writeJSON(w, http.StatusNotFound, map[string]string{"error": "match_not_found", "id": id})
				return
			}
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": err.Error()})
			return
		}
		rows = s.matchNameplates(r.Context(), h.root, id, meta.Players)
		s.mu.Lock()
		s.matches[id] = rows
		s.mu.Unlock()
	}
	writeJSON(w, http.StatusOK, rows)
}

// parseHex8 reads an 8-digit hex path value.
func parseHex8(v string) (uint32, bool) {
	if len(v) != 8 {
		return 0, false
	}
	n, err := strconv.ParseUint(v, 16, 32)
	return uint32(n), err == nil
}

// stemValid accepts an emblem stem: letters, digits, '-' and '_' only. Stems come in both cases
// ("104-001-esports-c9-em-21365e7a", "3626999-SpartanEmblem").
func stemValid(s string) bool {
	if s == "" || len(s) > 128 {
		return false
	}
	for _, c := range s {
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
			return false
		}
	}
	return true
}

// cmsImagePathValid accepts a mapping image path: images/... with plain segments.
func cmsImagePathValid(p string) bool {
	if !strings.HasPrefix(p, "images/") || strings.ContainsAny(p, "\\?#:") {
		return false
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return false
		}
	}
	return true
}

// waypointImage answers Halo's image at a mapping path, from the disk cache or fetched.
func (s *nameplateSource) waypointImage(ctx context.Context, root *store.Root, cmsPath string) ([]byte, bool) {
	if !cmsImagePathValid(cmsPath) {
		return nil, false
	}
	rel := "Waypoint/file/" + cmsPath
	path := gamecmsPath(root, rel)
	if raw, err := os.ReadFile(path); err == nil && len(raw) > 0 {
		return raw, true
	}
	if s.gamecms == nil {
		return nil, false
	}
	raw, err := s.gamecms(ctx, rel)
	if err != nil || len(raw) == 0 {
		return nil, false
	}
	_ = root.WriteFile(path, raw)
	return raw, true
}

func (h serverHandlers) handleNameplateCard(w http.ResponseWriter, r *http.Request) {
	h.serveNameplateImage(w, r, true)
}

func (h serverHandlers) handleNameplateEmblem(w http.ResponseWriter, r *http.Request) {
	h.serveNameplateImage(w, r, false)
}

func (h serverHandlers) serveNameplateImage(w http.ResponseWriter, r *http.Request, card bool) {
	theme, ok1 := parseHex8(r.PathValue("theme"))
	palette, ok2 := parseHex8(r.PathValue("palette"))
	stem := r.URL.Query().Get("stem")
	if !ok1 || !ok2 || (stem != "" && !stemValid(stem)) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid nameplate"})
		return
	}
	s := h.nameplates
	var png []byte
	textColor, source := "", ""
	drew := false
	draw := func() {
		if drew || png != nil || s.drawer == nil || theme == 0 {
			return
		}
		drew = true
		var err error
		if card {
			png, textColor, err = s.drawer.Nameplate(theme, palette, nameplateCardHeight)
		} else {
			png, err = s.drawer.Emblem(theme, palette, nameplateEmblemSize)
		}
		if err != nil {
			png, textColor = nil, ""
			if stem != "" {
				slog.Debug("nameplates: game-file drawing failed, trying Waypoint's image", "card", card, "theme", hex8(theme), "palette", hex8(palette), "stem", stem, "err", err)
			}
			return
		}
		source = nameplateSourceDrawn
	}
	// A card is drawn from the game data in the player's own palette first: Waypoint's card
	// image is drawn in one fixed palette (the esports SSG card in palette e97f57fb is white
	// there, near-black in the game), so it is kept only for a card the drawer cannot draw.
	if card {
		draw()
	}
	if png == nil {
		if img, ok := s.waypointFor(r.Context(), h.root, stem, palette); ok {
			p, c := img.Emblem, ""
			if card {
				p, c = img.Nameplate, img.TextColor
			}
			if p != "" {
				if b, ok := s.waypointImage(r.Context(), h.root, p); ok {
					png, textColor, source = b, c, nameplateSourceWaypoint
				}
			}
		}
	}
	draw()
	if png == nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "nameplate_not_found"})
		return
	}
	slog.Debug("nameplates: image served", "card", card, "theme", hex8(theme), "palette", hex8(palette), "stem", stem, "source", source)
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("X-Nameplate-Source", source)
	if textColor != "" {
		w.Header().Set("X-Nameplate-Text-Color", textColor)
	}
	_, _ = w.Write(png)
}

// nameplateCardRevision is the card route's revision in the cards' URLs. 2: a card is drawn from
// the game data before Waypoint's image is used. The route itself ignores it.
const nameplateCardRevision = "2"

// Where a served nameplate image came from (the X-Nameplate-Source header).
const (
	nameplateSourceDrawn    = "drawn"    // the game-file drawer, in the player's palette
	nameplateSourceWaypoint = "waypoint" // Waypoint's pre-rendered PNG
)
