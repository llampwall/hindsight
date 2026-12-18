package grammar

import (
	"github.com/JGtm/halo-infinite-film-decoder/internal/profile"
	"github.com/JGtm/halo-infinite-film-decoder/internal/source"
)

// vue_a_charges_tir.go — LA CHARGE DU TIR `action_weapon_fire` (genre 36), PORTEE DEPUIS SON
// LECTEUR `FUN_14080c1f8` (lot LN de la campagne de grammaire).
//
// La tete (jusqu aux deux R(1) qui suivent l arme) est celle que [lireEnteteTir36] lit dans un
// paquet ; ici elle est lue sur le lecteur de la vue A, a la position du message. Les sous-lecteurs
// deja portes sont appeles, jamais recopies : [consume142f26740] (`FUN_140c9e4d8`, troisieme
// argument 0), [consume1408eff64], [consume140c1e9d4], [lireVecteur1431a0cbc], [consumeOpt1431a0abc],
// [lireE494].
//
// # OLD-BUILD FILMS OMIT THE HIT KIND FIELD (LOCAL-CHANGE, infinite-theater-3d, 2026-12-18)
//
// A fire message with one component is a HIT on an object. Inside [lireCiblesEtComposantes],
// the per-component loop reads a 3-bit "hit kind" field (`FUN_1406d310c(6)`, CONFIRMED by the
// Library from the game's exe and a walk over real films, lan-film-format.md) that decides
// whether a composite/aim block follows. Films of major version 37, 38 and 39 (game builds
// HI_1_8_0, HI_1_9_0, HI_1_10_0) do NOT write this field: reading it from their stream misreads
// every field after it (target index, node, offset, tail, position) for the rest of the tick.
// Measured on two such films: 1,823 hits misread, 49 fire messages never reached, 6,492 later
// messages lost, among them 1,748 damage_aftermath and 185 PlayerKilledEvent. Reading those
// films WITHOUT the 3 bits, treating the hit kind as 0 (no composite block), makes every hit
// read clean: the tail fields then match the same film's no-component messages 714 of 714.
//
// The gate is [GrammaireBalayage.HitKindAbsent], derived once per film from its MAJOR VERSION
// ([hitKindAbsent], [maxMajorVersionWithoutHitKind]) — never from the genre's own declared
// version ([versionNative]), which these old builds still write as the current one.
//
// # OLD-BUILD FILMS CAN ALSO OMIT THE POSITION TAIL (LOCAL-CHANGE, infinite-theater-3d, 2026-12-18)
//
// CONFIRMED by the Library (exe read plus a walk of the stored film, lan-film-format.md): by
// major version, [lireQueueDuTir]'s very last fields (the 1-bit "position present" gate after
// [consumeGateR](7), then [lireE494] when it is set) are present or absent as follows:
//
//	37 (HI_1_8_0)  : no hit kind, AND the message ends right after that gate ; no present bit,
//	                 no position.
//	38, 39         : no hit kind, but the present bit and the position tail ARE there.
//	41 (HI_1_13_0) : hit kind present, position tail present (today's form).
//	40             : no film of this major is in the cache.
//
// With this rule the one stored major-37 film reads 20,898 of 20,962 ticks to their end marker
// with zero desync. The previous "known limit" note here (hits followed by genre 30 after 17
// hits, suspected build-specific genre renumbering) was wrong: the cause was this missing tail,
// which misaligned the reader into the next message's bits ("genre 30 after every hit" was that
// artifact), not a renumbering. There is no renumbering.
//
// Unlike [HitKindAbsent], this one IS the film's own signal: genre 36's version table entry is 2
// on a major-37 film (no tail) and 3 on 38, 39 and 41 (tail present) — the table carries no bit for
// the hit kind, which was added without a version bump, but it DOES carry one for the tail. The
// gate is [GrammaireBalayage.FireTailAbsent] ([fireTailAbsent]): the film's own declared version of
// genre 36 ([versionTirArmeFormeAncienne]), never the film's major version.

// largeurTirCourt est l immediat `R9D = 0xa` de `FUN_14076dc04` sur la branche courte du tir
// (14080c465).
const largeurTirCourt = 10

// Les largeurs de la boucle des composantes : `local_98 = 0xc` quand le premier compte vaut 1,
// 4 sinon, et `FUN_14102bd24` les plafonne a 6 quand la cible designee porte le genre 1.
const (
	largeurComposanteSeule    = 12
	largeurComposantesMulti   = 4
	largeurComposanteGenreUn  = 6
	ciblesAIndexCourt         = 3 // en dessous, l index de cible est R(1) ; sinon R(4)
	largeurIndexCibleCourt    = 1
	largeurIndexCibleLong     = 4
	largeurComptesDuTir       = 4  // FUN_14080cc68 : R(4) quand le compte n est pas 0 ou 1
	largeurPoidsDeComposante  = 16 // R(0x10) de la boucle des composantes
	largeurGenreDeCible       = 2  // R(2) de la boucle des cibles
	largeurEnteteComposante   = 4  // R(4) en tete de chaque composante
	versionTirQueueHorodatage = 1  // FUN_141102ed0(0x24) > 1 : FUN_1406d84b4 a quatre bits
	largeurQueueHorodatage    = 4
)

// chargeTirArme porte `FUN_14080c1f8` (`action_weapon_fire`).
func chargeTirArme(br *Lecteur) bool {
	court, bloc := br.ReadBit(), br.ReadBit() // [0], [0x1c]
	br.Skip(largeurNumeroDeTir + 1)           // FUN_141fcf670 : R(7) puis R(1)
	consumeGate0R(br, 5)                      // FUN_1407f2034 -> FUN_1407f2058
	consumeID2(br)                            // FUN_1406d00ec
	consumeGateR(br, 32)                      // FUN_14080d69c
	br.Skip(32 + 1 + 1)                       // FUN_14080dec4 « variant_name », [0x1d], [2]
	horodatage := false
	if bloc {
		br.Skip(1)                // [0x2dc]
		horodatage = br.ReadBit() // [0x2dd]
	}
	if horodatage {
		consumeOpt1431a0abc(br)
	}
	if court {
		br.Skip(largeurTirCourt) // FUN_14076dc04, puis fin du message
		return true
	}
	if lireCiblesEtComposantes(br) {
		ouvert := source.BitAt(br.Octets(), br.BitPos()) == 1 // la garde que FUN_140c9e4d8 rend
		consume142f26740(br)                                  // FUN_140c9e4d8(..., 0, &garde)
		consume1408eff64(br, true)
		if !ouvert {
			br.Skip(int(FireAimBits)) // R(0x1e) : la visee
		}
	}
	lireQueueDuTir(br, bloc, horodatage)
	return true
}

// lireCiblesEtComposantes lit les comptes (`FUN_14080cc68`), la boucle des cibles puis celle des
// composantes, et dit si les deux lecteurs composites et la visee suivent (`bVar14` : vrai sauf
// quand la derniere composante presente porte un R(3) nul).
func lireCiblesEtComposantes(br *Lecteur) bool {
	nComp, nCib := lireComptesDuTir(br)
	var genreUn [1 << largeurComptesDuTir]bool
	for i := range nCib {
		genreUn[i] = br.ReadBits(largeurGenreDeCible) == 1
		br.Skip(1)
		readVarWidthInt(br, varWidthProbeCategory) // FUN_1406d3140(..., 1, ...) : param_5 = 1
	}
	base := largeurComposantesMulti
	if nComp == 1 {
		base = largeurComposanteSeule
	}
	suite := true
	for range nComp {
		br.Skip(largeurEnteteComposante)
		if !br.ReadBit() {
			continue
		}
		if br.p.Grammaire.HitKindAbsent {
			// LOCAL-CHANGE (infinite-theater-3d): old-build films (majors 37-39) do not write
			// this field. Treat the hit kind as 0: no composite block follows.
			suite = false
		} else {
			suite = br.ReadBits(uint(bitLen(6))) != 0 // FUN_1406d310c(6)
		}
		largeurIndex := uint(largeurIndexCibleLong)
		if nCib < ciblesAIndexCourt {
			largeurIndex = largeurIndexCibleCourt
		}
		idx := br.ReadBits(largeurIndex)
		br.Skip(largeurPoidsDeComposante)
		w := base
		if genreUn[idx] {
			w = min(w, largeurComposanteGenreUn) // FUN_14102bd24
		}
		consume140c1e9d4(br, uint(w)) // FUN_140c1e924 -> FUN_140c1e9d4
	}
	return suite
}

// lireComptesDuTir porte `FUN_14080cc68` et rend (premier compte, second compte) : le premier
// compte les composantes, le second les cibles (dont la boucle est lue la premiere).
func lireComptesDuTir(br *Lecteur) (nComp, nCib int) {
	if br.ReadBit() {
		return 0, 0
	}
	nComp = 1
	if !br.ReadBit() {
		nComp = int(br.ReadBits(largeurComptesDuTir))
	}
	if br.ReadBit() {
		return nComp, 0
	}
	nCib = 1
	if !br.ReadBit() {
		nCib = int(br.ReadBits(largeurComptesDuTir))
	}
	return nComp, nCib
}

// lireQueueDuTir lit la fin de `FUN_14080c1f8`, apres l etiquette `LAB_14080c88d`.
func lireQueueDuTir(br *Lecteur, bloc, horodatage bool) {
	if !horodatage {
		consumeGateR(br, 6) // R(1) ; si 1 : R(6)
		br.Skip(6)
	}
	if bloc {
		lireVecteur1431a0cbc(br)
		if versionNative(TypeTirArme) > versionTirQueueHorodatage { // FUN_141102ed0(0x24)
			br.Skip(largeurQueueHorodatage)
		}
	} else {
		br.Skip(2)          // FUN_14080cb98
		a2 := br.ReadBit()  // FUN_14080cb50
		consumeGateR(br, 4) // FUN_14080cb50 : R(1) ; si 1 : FUN_1406d84b4 a 4 bits
		if a2 {
			consumeGateR(br, 12) // FUN_14320c36c : R(1) ; si 1 : deux FUN_1406d84b4 a 6 bits
			consumeGateR(br, 12) // FUN_142a40f18 : idem
		}
	}
	br.Skip(6)
	consumeGateR(br, 7) // R(1) ; si 1 : FUN_1406d84b4 a 7 bits
	if br.p.Grammaire.FireTailAbsent {
		// LOCAL-CHANGE (infinite-theater-3d): major-37 films end the message HERE (+0x314) :
		// no "position present" bit and no position follow.
		return
	}
	if br.ReadBit() {
		lireE494(br, niveauPosition) // FUN_14076e494(..., 0x10, 0, 1, 0)
	}
}

// maxMajorVersionWithoutHitKind is the last film major version CONFIRMED to omit the 3-bit hit
// kind field of a weapon-fire hit component (majors 37, 38, 39 — measured on two films of these
// majors, Library finding lan-film-format.md, 2026-12-18). The installed game (1.13) reader and
// writer carry NO version gate for this field at all: the gate exists only for OLD-BUILD films.
// No film of major 40 is in the cache, so the boundary between 39 (field absent) and the first
// major that writes the field is INFERRED to sit at 40, not measured directly.
//
// LOCAL-CHANGE (infinite-theater-3d, 2026-12-18).
const maxMajorVersionWithoutHitKind = 39

// hitKindAbsent is true when a film's major version is read and is at or below
// [maxMajorVersionWithoutHitKind]. An unread major version (older films without a readable
// `chunk_00` header) reads as present, like the current build, since the gate must not be
// guessed from a version we never saw. Keyed on the major version, NOT on the film's own
// per-genre version table (unlike [fireTailAbsent]): the 3-bit hit kind field was added to
// genre 36 WITHOUT a version bump, so the installed reader carries no version test before it at
// all, and the table cannot say whether a film writes it. LOCAL-CHANGE (infinite-theater-3d,
// 2026-12-18).
func hitKindAbsent(p profile.Profile) bool {
	h := p.Highlight() // same u32 as the film's major version header ([profile.FilmMajorVersion])
	return h.Lue && h.MajorVersion <= maxMajorVersionWithoutHitKind
}

// versionTirArmeFormeAncienne is the version genre 36 (`action_weapon_fire`, [TypeTirArme])
// declares in a film's own per-genre version table when its position tail (the 1-bit "position
// present" gate in [lireQueueDuTir] and the position that follows it) is OMITTED entirely:
// measured on the stored major-37 film (HI_1_8_0). Majors 38 and 39 omit the hit kind field
// ([maxMajorVersionWithoutHitKind]) but declare genre 36 at version 3 (today's tail-bearing form)
// — the table has no bit for the hit kind (added without a version bump) but does have one for
// this tail, which is why [fireTailAbsent] reads the table and [hitKindAbsent] cannot.
//
// LOCAL-CHANGE (infinite-theater-3d, 2026-12-18).
const versionTirArmeFormeAncienne = 2

// fireTailAbsent is true when the film's identity is read and its own per-genre version table
// declares genre 36 at [versionTirArmeFormeAncienne]. False when the table declares genre 36 at
// its native version (today's form, [versionNative]) or when the identity is unread — an unread
// or unknown table must not be guessed, like [hitKindAbsent]'s unread major version. LOCAL-CHANGE
// (infinite-theater-3d, 2026-12-18): replaces the earlier major-version test
// (`maxMajorVersionWithoutFireTail` = 37, removed) now that the table is known to be the game's
// own signal for this tail (CONFIRMED by the Library, lan-film-format.md).
func fireTailAbsent(p profile.Profile) bool {
	if !p.IdentityRead() {
		return false
	}
	tv := p.Identity().TypeVersions
	return TypeTirArme < len(tv) && tv[TypeTirArme] == versionTirArmeFormeAncienne
}
