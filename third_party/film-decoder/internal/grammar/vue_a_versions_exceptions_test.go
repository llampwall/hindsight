package grammar

import (
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/internal/profile"
)

// vue_a_versions_exceptions_test.go — tests for per-genre readability exceptions and the
// table-sourced fire-tail gate (LOCAL-CHANGE, infinite-theater-3d, 2026-12-18). See the header of
// vue_a_versions.go ([genresDeFormeAncienneConnue], [genresExceptions]) and vue_a_charges_tir.go
// ([fireTailAbsent]).

// tableHI180 rend la table des 121 genres que le film HI_1_8_0 declare : native partout sauf le
// genre 35 (3, native 4 : forme ancienne NON enregistree) et le genre 36 (2, native 3 : forme
// ancienne CONNUE, [versionTirArmeFormeAncienne]). CONFIRMED par la Library (lan-film-format.md).
func tableHI180() []uint32 {
	t := tableNative()[:121]
	t[35] = 3
	t[TypeTirArme] = versionTirArmeFormeAncienne
	return t
}

// TestGenresExceptions : sur la table HI_1_8_0, seul le genre 35 (forme non enregistree) devient
// une exception ; le genre 36, dont la forme ancienne est enregistree, n en est pas une. Une
// deuxieme table, qui differe a un AUTRE genre non enregistre (40, au lieu de 35), se comporte de
// la meme facon : son genre devient l exception, pas le 36 (toujours a sa forme ancienne connue).
func TestGenresExceptions(t *testing.T) {
	if got := genresExceptions(tableHI180()); len(got) != 1 || !got[35] {
		t.Fatalf("exceptions %v, attendu seulement {35: true}", got)
	}
	autre := tableNative()[:121]
	autre[40]++ // genre differe, non enregistre : devient l exception, comme le 35 ci-dessus
	if got := genresExceptions(autre); len(got) != 1 || !got[40] {
		t.Fatalf("exceptions %v, attendu seulement {40: true} (genre 35 natif ici)", got)
	}
}

// TestChargeDuGenreRefuseUnGenreException : [chargeDuGenre] ne rend aucune charge pour un genre
// marque exception, meme quand ce genre a une charge normalement portee (40 : chargeCorpsACorps) —
// preuve directe que l exception coupe l aiguillage avant son switch.
func TestChargeDuGenreRefuseUnGenreException(t *testing.T) {
	g := grammaireRecente()
	if chargeDuGenre(40, g) == nil {
		t.Fatal("genre 40 sans exception : charge attendue (chargeCorpsACorps)")
	}
	g.genresIllisibles = map[int]bool{40: true}
	if chargeDuGenre(40, g) != nil {
		t.Fatal("genre 40 marque exception : aucune charge attendue")
	}
}

// TestFireTailAbsentVientDeLaTableDuFilm : [fireTailAbsent] lit la version du genre 36 dans la
// table du film, jamais sa version majeure : forme ancienne connue (2) -> vrai ; forme actuelle
// (3, native) -> faux ; identite non lue -> faux (jamais devine).
func TestFireTailAbsentVientDeLaTableDuFilm(t *testing.T) {
	if !fireTailAbsent(profilDeTable(tableHI180(), 37, true)) {
		t.Error("genre 36 a sa forme ancienne (2) : FireTailAbsent attendu vrai")
	}
	actuelle := tableNative()[:121]
	if fireTailAbsent(profilDeTable(actuelle, 39, true)) {
		t.Error("genre 36 a sa forme actuelle (3) : FireTailAbsent attendu faux")
	}
	sansIdentite := profile.Resoudre(profile.ClesDuFilm{RegistrePresent: true}, nil)
	if fireTailAbsent(sansIdentite) {
		t.Error("identite non lue : FireTailAbsent attendu faux, jamais devine")
	}
}

// TestLectureSArreteSurUnGenreExceptionSansLireLaSuite : sur la table HI_1_8_0, un message de
// genre 35 (l exception) arrete sa trame juste apres son genre -- le genre qui suit (3, deja
// decode) n est pas atteint, et rien n est devine.
func TestLectureSArreteSurUnGenreExceptionSansLireLaSuite(t *testing.T) {
	var w bitWriter
	w.bit(1)          // bit de configuration
	w.bit(1)           // continuation du premier message
	w.bits(35, LargeurGenreVueA) // genre 35
	finAttendu := w.n
	w.bits(0, 3) // les trois gardes de reference, fermees (lues puis jetees au rembobinage)
	w.ecrireEnTeteDeMessage(3) // jamais atteint
	w.bit(0)                   // terminateur, jamais atteint

	p := profilDeTable(tableHI180(), 37, true)
	g := grammaireDeLaVueASousFilm(p)
	if g.classe == vueAIllisible {
		t.Fatalf("table HI_1_8_0 (121 genres, 2 exceptions) : illisible, attendu PREFIXE")
	}
	a := lireLaVueA(w.buf, 1, ProfilDeBalayageParDefaut(), g)
	if a.Porte {
		t.Fatalf("vue A portee : %+v, attendue arretee au genre 35", a)
	}
	if len(a.Genres) != 1 || a.Genres[0] != 35 {
		t.Fatalf("genres lus %v, attendu [35] seul", a.Genres)
	}
	if a.Fin != finAttendu {
		t.Fatalf("fin %d, attendu %d (juste apres le genre, les gardes de reference rembobinees)", a.Fin, finAttendu)
	}
}

// TestLectureSArreteSurUnGenreAuDelaDuCardinal : un film de 121 genres (HI_1_8_0) ne connait pas le
// genre 121 : le rencontrer arrete la trame des sa tete, avant toute lecture de son corps.
func TestLectureSArreteSurUnGenreAuDelaDuCardinal(t *testing.T) {
	var w bitWriter
	w.bit(1) // bit de configuration
	w.bit(1)
	w.bits(121, LargeurGenreVueA) // 121 : au-dela du cardinal (121 genres, rangs 0-120)
	finAttendu := w.n
	w.ecrireEnTeteDeMessage(3) // jamais atteint
	w.bit(0)

	p := profilDeTable(tableHI180(), 37, true)
	g := grammaireDeLaVueASousFilm(p)
	a := lireLaVueA(w.buf, 1, ProfilDeBalayageParDefaut(), g)
	if a.Porte {
		t.Fatalf("vue A portee : %+v, attendue arretee au genre 121", a)
	}
	if len(a.Genres) != 1 || a.Genres[0] != 121 {
		t.Fatalf("genres lus %v, attendu [121] seul", a.Genres)
	}
	if a.Fin != finAttendu {
		t.Fatalf("fin %d, attendu %d (le genre seul, aucune reference lue)", a.Fin, finAttendu)
	}
}
