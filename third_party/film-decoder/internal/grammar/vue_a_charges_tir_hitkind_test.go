package grammar

import "testing"

// vue_a_charges_tir_hitkind_test.go — tests for the old-build hit-kind gate (LOCAL-CHANGE,
// infinite-theater-3d, 2026-12-18). See the header of vue_a_charges_tir.go for the fact this
// gate corrects: films of major version 37 to 39 omit the 3-bit hit kind field inside a
// single-component weapon-fire hit.

// ecrireTetePhraseTir ecrit la tete commune des cas de ce fichier : tir long (court=0), sans
// bloc (bloc=0), avec les gardes `consumeGate0R`/`consumeID2`/`consumeGateR` toutes fermees (pas
// de bits supplementaires), et le mot d arme/variante a zero. C est exactement le prefixe de
// [chargeTirArme] jusqu a [lireCiblesEtComposantes].
func ecrireTetePhraseTir(w *bitWriter) {
	w.bit(0)          // court
	w.bit(0)          // bloc
	w.bits(0, 7+1)    // FUN_141fcf670 : R(7), R(1)
	w.bit(1)          // consumeGate0R(5) : porte fermee, pas de R(5)
	w.bit(1)          // consumeID2 : porte a 1, pas de R(2)
	w.bit(0)          // consumeGateR(32) : porte fermee
	w.bits(0, 32+1+1) // variant_name, [0x1d], [2]
}

// ecrireComptesUnHitZeroCible ecrit [lireComptesDuTir] pour nComp=1, nCib=0 : le cas "HIT sur un
// objet" du brief (une seule composante, aucune cible a index).
func ecrireComptesUnHitZeroCible(w *bitWriter) {
	w.bit(0) // pas le court-circuit (0,0)
	w.bit(1) // porte nComp : nComp reste 1, pas de R(4)
	w.bit(1) // porte cibles : retour (nComp, 0) -- nCib = 0
}

// ecrireComposanteSeuleApresHitKind ecrit la suite du corps de composante APRES le champ du hit
// kind (deja ecrit ou omis par l appelant) : l entete (4 bits), l index court (nCib < 3, donc
// 1 bit), le poids (16 bits), et les trois champs de [consume140c1e9d4] a 12 bits (w =
// largeurComposanteSeule, puisque nComp == 1 et genreUn[0] est faux).
func ecrireComposanteApresHitKind(w *bitWriter) {
	w.bits(0, largeurIndexCibleCourt)   // idx = 0
	w.bits(0, largeurPoidsDeComposante) // poids
	w.bits(0, 3*largeurComposanteSeule) // consume140c1e9d4(w=12) : 3 x 12 bits
}

// ecrireQueueDuTirSansHorodatageNiBloc ecrit [lireQueueDuTir] pour horodatage=false, bloc=false,
// a2=false et toutes les portes finales fermees -- la queue la plus courte que la grammaire admet.
func ecrireQueueDuTirSansHorodatageNiBloc(w *bitWriter) {
	w.bit(0)     // consumeGateR(6) : porte fermee
	w.bits(0, 6) // Skip(6) inconditionnel
	w.bits(0, 2) // Skip(2), FUN_14080cb98
	w.bit(0)     // a2
	w.bit(0)     // consumeGateR(4) : porte fermee
	w.bits(0, 6) // Skip(6) final
	w.bit(0)     // consumeGateR(7) : porte fermee
	w.bit(0)     // pas de lireE494
}

// buildHitAncienneForme ecrit un message genre-36 HIT (un composant, zero cible) qui n a PAS le
// champ de 3 bits du hit kind -- la forme ecrite par les majeures 37 a 39. Rend le payload du
// CORPS seul (pas d en-tete de message de vue A) et la position de fin attendue.
func buildHitAncienneForme() (pay []byte, fin int) {
	var w bitWriter
	ecrireTetePhraseTir(&w)
	ecrireComptesUnHitZeroCible(&w)
	w.bits(0, largeurEnteteComposante) // entete de composante
	w.bit(1)                           // porte : la composante est presente
	// PAS de 3 bits ici : forme ancienne.
	ecrireComposanteApresHitKind(&w)
	ecrireQueueDuTirSansHorodatageNiBloc(&w)
	return w.buf, w.n
}

// buildHitFormeActuelle ecrit le MEME message, a la forme ACTUELLE : les 3 bits du hit kind sont
// presents (valeur 0, donc pas de bloc composite -- suite == false comme dans la forme ancienne).
func buildHitFormeActuelle() (pay []byte, fin int) {
	var w bitWriter
	ecrireTetePhraseTir(&w)
	ecrireComptesUnHitZeroCible(&w)
	w.bits(0, largeurEnteteComposante)
	w.bit(1)
	w.bits(0, 3) // le hit kind, present et nul : bitLen(6) == 3
	ecrireComposanteApresHitKind(&w)
	ecrireQueueDuTirSansHorodatageNiBloc(&w)
	return w.buf, w.n
}

// lecteurAvecHitKindAbsent rend un lecteur sur `buf` dont le profil porte
// [GrammaireBalayage.HitKindAbsent] a `absent`.
func lecteurAvecHitKindAbsent(buf []byte, absent bool) *Lecteur {
	br := LecteurSur(buf)
	prof := br.Profil()
	prof.Grammaire.HitKindAbsent = absent
	br.PoserProfil(prof)
	return br
}

// TestHitAncienneFormeLueSousMajeureAncienne : un hit ecrit SANS le champ du hit kind (majeures
// 37-39), lu avec le gate leve (HitKindAbsent=true), lit les champs de queue a leur position
// exacte -- le gate traite le hit kind comme 0, donc aucun bloc composite ne suit.
func TestHitAncienneFormeLueSousMajeureAncienne(t *testing.T) {
	pay, fin := buildHitAncienneForme()
	br := lecteurAvecHitKindAbsent(pay, true)
	if !chargeTirArme(br) {
		t.Fatal("chargeTirArme a refuse un hit a l ancienne forme sous le gate")
	}
	if br.BitPos() != fin {
		t.Fatalf("fin %d, attendu %d (le gate doit lire les champs de queue sans les 3 bits du hit kind)",
			br.BitPos(), fin)
	}
}

// TestHitAncienneFormeLueSousMajeureActuelleDesaligne : les MEMES octets, lus SANS le gate (comme
// aujourd hui, HitKindAbsent=false -- le defaut), ne lisent PAS la meme chose : la grammaire
// actuelle consomme 3 bits de plus qu il n y en a, et la fin mesuree s ecarte de celle du test
// precedent. Montre que le gate importe.
func TestHitAncienneFormeLueSousMajeureActuelleDesaligne(t *testing.T) {
	pay, finSousLeGate := buildHitAncienneForme()
	br := lecteurAvecHitKindAbsent(pay, false)
	if !chargeTirArme(br) {
		t.Fatal("chargeTirArme a refuse le payload sans le gate")
	}
	if br.BitPos() == finSousLeGate {
		t.Fatalf("fin %d : identique a la lecture sous le gate, le defaut du jeu actuel ne devrait "+
			"pas lire les memes champs qu avec le gate sur un film ancien", br.BitPos())
	}
}

// TestHitFormeActuelleLueSansLeGate : un hit ecrit a la forme ACTUELLE (3 bits du hit kind
// presents), lu sans le gate (HitKindAbsent=false, le defaut de production), inchange depuis
// aujourd hui -- le comportement courant n est pas touche par ce correctif.
func TestHitFormeActuelleLueSansLeGate(t *testing.T) {
	pay, fin := buildHitFormeActuelle()
	br := lecteurAvecHitKindAbsent(pay, false)
	if !chargeTirArme(br) {
		t.Fatal("chargeTirArme a refuse un hit a la forme actuelle")
	}
	if br.BitPos() != fin {
		t.Fatalf("fin %d, attendu %d : la forme actuelle doit se lire a l identique", br.BitPos(), fin)
	}
}

// TestTickAvecHitAncienSuiviDUnGenreDejaSupporte : une trame dont le premier message est un hit
// genre 36 a l ancienne forme (majeure ancienne, le gate leve), suivi d un genre deja decode
// (genre 3, VIDE -- table [vides] de TestLaTableDesGenresEstCelleDuJeu) : le genre qui suit un
// hit mal aligne doit etre atteint et lu, preuve que le gate ne desynchronise pas le reste de la
// trame.
func TestTickAvecHitAncienSuiviDUnGenreDejaSupporte(t *testing.T) {
	var w bitWriter
	w.bit(1) // bit de configuration
	w.ecrireEnTeteDeMessage(TypeTirArme)
	ecrireTetePhraseTir(&w)
	ecrireComptesUnHitZeroCible(&w)
	w.bits(0, largeurEnteteComposante)
	w.bit(1)
	// PAS de 3 bits : forme ancienne.
	ecrireComposanteApresHitKind(&w)
	ecrireQueueDuTirSansHorodatageNiBloc(&w)
	w.ecrireEnTeteDeMessage(3) // genre 3 : vide, decode par sa seule tete
	w.bit(0)                   // terminateur
	fin := w.n

	bal := ProfilDeBalayageParDefaut()
	bal.Grammaire.HitKindAbsent = true
	a := lireLaVueA(w.buf, 1, bal, grammaireRecente())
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
