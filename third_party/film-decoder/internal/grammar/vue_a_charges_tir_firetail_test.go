package grammar

import "testing"

// vue_a_charges_tir_firetail_test.go — tests for the old-build position-tail gate
// (LOCAL-CHANGE, infinite-theater-3d, 2026-12-18). See the "MAJOR-37 FILMS ALSO OMIT THE
// POSITION TAIL" header of vue_a_charges_tir.go for the fact this gate corrects: major-37
// films (HI_1_8_0) end a genre-36 `action_weapon_fire` message right after
// `consumeGateR(br, 7)`, with neither the 1-bit "position present" gate nor a position after
// it. Majors 38 and 39 omit the hit kind field ([TestHitAncienneFormeLueSousMajeureAncienne])
// but DO write this tail, so [ecrireQueueDuTirSansHorodatageNiBloc] (used by
// [buildHitAncienneForme]) already covers the major-38/39 form read correctly.

// ecrireQueueDuTirSansQueuePosition ecrit [lireQueueDuTir] jusqu a `consumeGateR(br, 7)` inclus,
// PUIS S ARRETE : ni le bit "position presente", ni la position -- la forme major-37.
func ecrireQueueDuTirSansQueuePosition(w *bitWriter) {
	w.bit(0)     // consumeGateR(6) : porte fermee
	w.bits(0, 6) // Skip(6) inconditionnel
	w.bits(0, 2) // Skip(2), FUN_14080cb98
	w.bit(0)     // a2
	w.bit(0)     // consumeGateR(4) : porte fermee
	w.bits(0, 6) // Skip(6) final
	w.bit(0)     // consumeGateR(7) : porte fermee
	// PAS de bit de position ici : la forme major-37 s arrete a ce point exact (+0x314).
}

// buildHitMajeure37SuiviDUnGenre ecrit une trame dont le premier message est un hit genre 36 a
// la forme major-37 (ni hit kind, ni queue de position), suivi du genre `suite` (deja decode
// par sa seule tete, comme le genre 3 utilise ailleurs).
func buildHitMajeure37SuiviDUnGenre(suite uint64) (pay []byte, fin int) {
	var w bitWriter
	w.bit(1) // bit de configuration
	w.ecrireEnTeteDeMessage(TypeTirArme)
	ecrireTetePhraseTir(&w)
	ecrireComptesUnHitZeroCible(&w)
	w.bits(0, largeurEnteteComposante)
	w.bit(1) // porte : la composante est presente
	// PAS de 3 bits de hit kind : forme ancienne (majeures 37-39).
	ecrireComposanteApresHitKind(&w)
	ecrireQueueDuTirSansQueuePosition(&w) // PAS de queue de position : forme major-37 seule.
	w.ecrireEnTeteDeMessage(suite)
	w.bit(0) // terminateur
	return w.buf, w.n
}

// TestHitMajeure37SuiviDUnGenreAvecLaQueueAbsente : un hit a la forme major-37 (ni hit kind, ni
// queue de position), lu sous les DEUX gates (HitKindAbsent et FireTailAbsent leves), atteint et
// lit le genre qui suit -- preuve que le gate ne desynchronise pas le reste de la trame.
func TestHitMajeure37SuiviDUnGenreAvecLaQueueAbsente(t *testing.T) {
	pay, fin := buildHitMajeure37SuiviDUnGenre(3)
	bal := ProfilDeBalayageParDefaut()
	bal.Grammaire.HitKindAbsent = true
	bal.Grammaire.FireTailAbsent = true
	a := lireLaVueA(pay, 1, bal, grammaireRecente())
	if !a.Porte {
		t.Fatalf("vue A non portee : %+v", a)
	}
	if len(a.Genres) != 2 || a.Genres[0] != TypeTirArme || a.Genres[1] != 3 {
		t.Fatalf("genres lus %v, attendu [%d 3]", a.Genres, TypeTirArme)
	}
	if a.Fin != fin {
		t.Fatalf("fin %d, attendu %d", a.Fin, fin)
	}
}

// TestMemesOctetsLusCommeMajeure39NeLisentPasLaMemeChose : les MEMES octets (forme major-37),
// lus comme une majeure 38/39 (HitKindAbsent leve, FireTailAbsent BAS -- le gate de queue
// n est pas leve), ne doivent PAS se lire de la meme facon : la grammaire majeure-39 s attend a
// un bit de position puis, au besoin, une position, qui n existent pas dans ces octets. Montre
// que le gate FireTailAbsent importe independamment de HitKindAbsent.
func TestMemesOctetsLusCommeMajeure39NeLisentPasLaMemeChose(t *testing.T) {
	pay, finMajeure37 := buildHitMajeure37SuiviDUnGenre(3)
	bal := ProfilDeBalayageParDefaut()
	bal.Grammaire.HitKindAbsent = true
	bal.Grammaire.FireTailAbsent = false
	a := lireLaVueA(pay, 1, bal, grammaireRecente())
	if a.Porte && len(a.Genres) == 2 && a.Genres[1] == 3 && a.Fin == finMajeure37 {
		t.Fatalf("lu identique a la lecture major-37 (fin %d) : FireTailAbsent devrait changer "+
			"la lecture sous la grammaire majeure 38/39", a.Fin)
	}
}
