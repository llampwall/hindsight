// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package main

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf16"

	"github.com/llampwall/infinite-theater-3d/internal/haloapi"
	"github.com/llampwall/infinite-theater-3d/internal/store"
)

// nameplateBlock builds a synthetic film customization block (internal/filmlook's layout):
// 22 region pairs, the nameplate theme and palette at 1840/1844, the gamertag at 1852 and the
// slot word (team in byte 2) at 1888.
func nameplateBlock(gamertag string, team int, theme, palette uint32) []byte {
	d := make([]byte, 1892)
	put := func(o int, v uint32) { binary.LittleEndian.PutUint32(d[o:], v) }
	put(0, 22)
	for i := range 22 {
		put(8+8*i, 0x10+uint32(i))
		put(8+8*i+4, 0x20+uint32(i))
	}
	put(1840, theme)
	put(1844, palette)
	for i, u := range utf16.Encode([]rune(gamertag)) {
		binary.LittleEndian.PutUint16(d[1852+2*i:], u)
	}
	put(1888, uint32(team)<<16)
	return d
}

type fakeNameplateDrawer struct{}

func (fakeNameplateDrawer) NameplateInfo(theme, palette uint32) (string, bool) {
	return "#123456", theme == 0x33333333
}

func (fakeNameplateDrawer) Nameplate(theme, palette uint32, height int) ([]byte, string, error) {
	if theme == 0x33333333 {
		return []byte("drawn-card"), "#123456", nil
	}
	return nil, "", errors.New("not found")
}

func (fakeNameplateDrawer) Emblem(theme, palette uint32, size int) ([]byte, error) {
	return nil, errors.New("not found")
}

// TestNameplateCardRouting: a stemmed card whose art the drawer draws is served drawn, in the
// player's palette with the palette's text color, even when Waypoint has an image of it; a stemmed
// card the drawer cannot draw is served as Waypoint's image. The square emblem keeps Waypoint's.
func TestNameplateCardRouting(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	cms := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/hi/Waypoint/file/images/emblems/mapping.json":
			w.Write([]byte(`{"104-001-draw-aaaa":{"5":{"emblemCmsPath":"images/emblems/draw_5.png","nameplateCmsPath":"images/nameplates/draw_5.png","textColor":"#FFFFFF"}},` +
				`"104-001-halo-bbbb":{"5":{"emblemCmsPath":"images/emblems/halo_5.png","nameplateCmsPath":"images/nameplates/halo_5.png","textColor":"#ABCDEF"}}}`))
		case "/hi/Waypoint/file/images/nameplates/draw_5.png":
			w.Write([]byte("halo-card-fixed-palette"))
		case "/hi/Waypoint/file/images/emblems/draw_5.png":
			w.Write([]byte("halo-emblem"))
		case "/hi/Waypoint/file/images/nameplates/halo_5.png":
			w.Write([]byte("halo-card"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer cms.Close()
	api := haloapi.New(cms.Client(), haloapi.Endpoints{GameCMS: cms.URL + "/hi"}, "s", "c")
	h := newTestHandlers(root, nil)
	h.nameplates.gamecms = api.GameCMSFile
	h.nameplates.drawer = fakeNameplateDrawer{} // draws theme 33333333 only

	for _, c := range []struct{ url, body, source, color string }{
		// The art decodes: drawn, not Waypoint's fixed-palette image.
		{"/api/nameplates/33333333/00000005/card?stem=104-001-draw-aaaa", "drawn-card", nameplateSourceDrawn, "#123456"},
		// The art does not decode: Waypoint's image, with Waypoint's text color.
		{"/api/nameplates/44444444/00000005/card?stem=104-001-halo-bbbb", "halo-card", nameplateSourceWaypoint, "#ABCDEF"},
		// The square emblem still takes Waypoint's image first.
		{"/api/nameplates/33333333/00000005/emblem?stem=104-001-draw-aaaa", "halo-emblem", nameplateSourceWaypoint, ""},
	} {
		rec := get(t, h, c.url, nil)
		if rec.Code != http.StatusOK || rec.Body.String() != c.body || rec.Header().Get("X-Nameplate-Source") != c.source ||
			rec.Header().Get("X-Nameplate-Text-Color") != c.color {
			t.Errorf("%s: %d %q source %q color %q, want %q %q %q", c.url, rec.Code, rec.Body, rec.Header().Get("X-Nameplate-Source"),
				rec.Header().Get("X-Nameplate-Text-Color"), c.body, c.source, c.color)
		}
	}
}

func TestMatchNameplates(t *testing.T) {
	root, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err = root.SaveMatchMeta("abc", store.Match{MatchID: "abc", MapName: "map", Players: []store.Player{
		{Name: "Alpha", XUID: "123", TeamID: 0},
		{Name: "Bravo", XUID: "456", TeamID: 1},
	}}); err != nil {
		t.Fatal(err)
	}
	chunks, err := root.MatchChunksDir("abc")
	if err != nil {
		t.Fatal(err)
	}
	// Alpha's customization names the film's emblem; Bravo's names a newer one (another palette).
	film := append(nameplateBlock("Alpha", 0, 0x11111111, 0xfffffffe), nameplateBlock("Bravo", 1, 0x33333333, 5)...)
	files := map[string]string{
		filepath.Join(chunks, "chunk_00.bin"):                                "header",
		filepath.Join(chunks, "chunk_01.bin"):                                string(film),
		filepath.Join(root.MatchesDir(), "abc", "customization", "123.json"): `{"Appearance":{"Emblem":{"EmblemPath":"Inventory/Spartan/Emblems/104-001-test-aaaa.json","ConfigurationId":-2},"ServiceTag":"ALPH"}}`,
		filepath.Join(root.MatchesDir(), "abc", "customization", "456.json"): `{"Appearance":{"Emblem":{"EmblemPath":"Inventory/Spartan/Emblems/104-001-test-bbbb.json","ConfigurationId":7},"ServiceTag":"BRAV"}}`,
	}
	for p, body := range files {
		if err = root.WriteFile(p, []byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	requests := 0
	cms := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		switch r.URL.Path {
		case "/hi/Waypoint/file/images/emblems/mapping.json":
			w.Write([]byte(`{"104-001-test-aaaa":{"-2":{"emblemCmsPath":"images/emblems/104-001-test-aaaa_n2.png","nameplateCmsPath":"images/nameplates/104-001-test-aaaa_n2.png","textColor":"#FFFFFF"}}}`))
		case "/hi/Waypoint/file/images/nameplates/104-001-test-aaaa_n2.png":
			w.Write([]byte("halo-card"))
		case "/hi/progression/file/Inventory/Spartan/Emblems/104-001-test-aaaa.json":
			w.Write([]byte(`{"ThemeName":{"m_identifier":286331153}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer cms.Close()
	api := haloapi.New(cms.Client(), haloapi.Endpoints{GameCMS: cms.URL + "/hi"}, "s", "c")

	h := newTestHandlers(root, nil)
	h.nameplates.gamecms = api.GameCMSFile
	h.nameplates.drawer = nil // Halo's images only; the drawer is plugged in below

	rec := get(t, h, "/api/matches/abc/nameplates", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body)
	}
	var rows []nameplateRow
	if err = json.Unmarshal(rec.Body.Bytes(), &rows); err != nil {
		t.Fatal(err)
	}
	want := []nameplateRow{
		{Gamertag: "Alpha", XUID: "123", Team: 0, Theme: "11111111", Palette: "fffffffe", ServiceTag: "ALPH", TextColor: "#FFFFFF",
			Image: "/api/nameplates/11111111/fffffffe/card?stem=104-001-test-aaaa&r=" + nameplateCardRevision, Emblem: "/api/nameplates/11111111/fffffffe/emblem?stem=104-001-test-aaaa"},
		{Gamertag: "Bravo", XUID: "456", Team: 1, Theme: "33333333", Palette: "00000005", ServiceTag: "BRAV"},
	}
	if len(rows) != len(want) || rows[0] != want[0] || rows[1] != want[1] {
		t.Fatalf("rows:\n got %+v\nwant %+v", rows, want)
	}

	card := get(t, h, rows[0].Image, nil)
	if card.Code != http.StatusOK || card.Body.String() != "halo-card" || card.Header().Get("Content-Type") != "image/png" ||
		!strings.Contains(card.Header().Get("Cache-Control"), "max-age") || card.Header().Get("X-Nameplate-Text-Color") != "#FFFFFF" {
		t.Fatalf("card: %d %q %v", card.Code, card.Body, card.Header())
	}
	// The second read comes from the disk cache, not GameCMS.
	before := requests
	if again := get(t, h, rows[0].Image, nil); again.Body.String() != "halo-card" || requests != before {
		t.Fatalf("cached card: %q, %d new requests", again.Body, requests-before)
	}
	// No Halo image and no drawer: 404.
	if rec := get(t, h, "/api/nameplates/33333333/00000005/card", nil); rec.Code != http.StatusNotFound {
		t.Fatalf("undrawable card: %d", rec.Code)
	}
	// With the drawer plugged in, the game-file drawing serves it.
	h.nameplates.drawer = fakeNameplateDrawer{}
	if rec := get(t, h, "/api/nameplates/33333333/00000005/card", nil); rec.Code != http.StatusOK || rec.Body.String() != "drawn-card" ||
		rec.Header().Get("X-Nameplate-Text-Color") != "#123456" {
		t.Fatalf("drawn card: %d %q", rec.Code, rec.Body)
	}
	// The list offers the drawn card, with the palette's text color; Halo's image still wins for Alpha.
	h.nameplates.matches = map[string][]nameplateRow{}
	rec = get(t, h, "/api/matches/abc/nameplates", nil)
	if err = json.Unmarshal(rec.Body.Bytes(), &rows); err != nil {
		t.Fatal(err)
	}
	drawn := nameplateRow{Gamertag: "Bravo", XUID: "456", Team: 1, Theme: "33333333", Palette: "00000005", ServiceTag: "BRAV", TextColor: "#123456",
		Image: "/api/nameplates/33333333/00000005/card?r=" + nameplateCardRevision, Emblem: "/api/nameplates/33333333/00000005/emblem"}
	if len(rows) != 2 || rows[0] != want[0] || rows[1] != drawn {
		t.Fatalf("rows with drawer:\n got %+v", rows)
	}
	if rec := get(t, h, "/api/nameplates/xyz/00000005/card", nil); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad theme: %d", rec.Code)
	}
	if rec := get(t, h, "/api/nameplates/33333333/00000005/card?stem=../x", nil); rec.Code != http.StatusBadRequest {
		t.Fatalf("bad stem: %d", rec.Code)
	}
	// A stem with capitals is a real one ("3626999-SpartanEmblem") and must not be refused.
	if rec := get(t, h, "/api/nameplates/33333333/00000005/card?stem=3626999-SpartanEmblem", nil); rec.Code == http.StatusBadRequest {
		t.Fatalf("mixed-case stem refused: %d", rec.Code)
	}
}
