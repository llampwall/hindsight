package replay

// lives_decoupe_meme_corps_test.go — LOCAL-CHANGE (infinite-theater-3d, schema 157): a named
// player who never dies in the film keeps ONE life across a replication gap when the film writes
// his body's creation before the gap and no new creation inside it.
//
// The shape is e67b8f52 (Live Fire, a solo custom game): the player stands cloaked on a pad, the
// film replicates no position for over 5 s, his shots keep registering at his position, and no
// death of his is written anywhere in the film. Schema 156 cut the life at the gap (the
// no-death fallback) and the ledger listed a death with cause "unread".

import (
	"testing"

	"github.com/JGtm/halo-infinite-film-decoder/internal/facts/fallback"
	"github.com/JGtm/halo-infinite-film-decoder/internal/grammar"
	"github.com/JGtm/halo-infinite-film-decoder/types"
)

// faitsSansMortDuJoueur: the body of slot 100 is created before its first position, nothing is
// created in the gap, and the film writes deaths of another player only (bots die, 111 never).
func faitsSansMortDuJoueur(fb *fallback.Compteur, coupures *[]coupureLue) faitsQuiBornentUneVie {
	return faitsQuiBornentUneVie{
		creations: []grammar.BipedCreation{
			{Slot: 100, Generation: 1, TimestampUS: 900_000, HasIndex: true},
		},
		mortsParJoueur: map[uint64][]int64{222: {trouDebutUS + 1_000_000}},
		fb:             fb,
		coupures:       coupures,
	}
}

// filmDeuxCorpsMortDansLeTrou is `filmDeuxCorps` with a written death of 111 in the gap of slot
// 100: since schema 157 a deathless player's gap no longer cuts his life, so the creation tests
// that need a second life of the same body without its own record get it from a written death.
func filmDeuxCorpsMortDansLeTrou() IdentityInput {
	in := filmDeuxCorps()
	in.Deaths = []types.Death{{XUID: 111, TimeMS: 4_000}}
	return in
}

// TestUnJoueurSansMortGardeSaVieAuTraversDUnTrou: one life, one track, no fallback, and the
// decision is logged as the same body.
//
// MUTATION: drop the creation record (or date it inside the gap) -> two lives, this test red.
func TestUnJoueurSansMortGardeSaVieAuTraversDUnTrou(t *testing.T) {
	fb := fallback.NouveauCompteur()
	var coupures []coupureLue
	vies := decouperAuxFaitsEcrits(deuxSejoursDUnCorps(), faitsSansMortDuJoueur(fb, &coupures))
	if len(vies) != 1 {
		t.Fatalf("%d lives, want 1: no death and no new body is written in the gap", len(vies))
	}
	if vies[0].from != 1_000_000 || vies[0].to != finFilmUS {
		t.Errorf("life = [%d, %d], want [1000000, %d]", vies[0].from, vies[0].to, finFilmUS)
	}
	if n := fb.Compte(fallback.NomVieCoupeeAuTrouDeReplication); n != 0 {
		t.Errorf("fallback fired %d times, want 0: the body's creation is read", n)
	}
	if len(coupures) != 1 || coupures[0].motif != motifLacuneMemeCorps || coupures[0].xuid != 111 {
		t.Errorf("logged decisions = %+v, want one %q of 111", coupures, motifLacuneMemeCorps)
	}
	// The published track: one life, the gap carried by the point that reopens it, so the body is
	// drawn before and after the silence and no life end (no ledger death) sits at 4 s.
	tracks, cov := decimateTracks(positionsAvecTrou(), decoupeDesTraces{
		origin: 1_000_000, step: 100_000, minPoints: 1, vies: vies, fb: fb,
	})
	if len(tracks) != 1 {
		t.Fatalf("%d tracks, want 1 continuous life", len(tracks))
	}
	if tracks[0].StartFrame != 0 || tracks[0].EndFrame != 130 {
		t.Errorf("track frames [%d, %d], want [0, 130]", tracks[0].StartFrame, tracks[0].EndFrame)
	}
	if cov.Gaps != 1 {
		t.Errorf("gaps = %d, want 1 (a lacuna, not a life end)", cov.Gaps)
	}
}

// TestUnJoueurSansMortCoupeQuandUnCorpsNeufEstEcrit: the same figure with a creation record
// inside the gap is a new body, so the life ends there.
func TestUnJoueurSansMortCoupeQuandUnCorpsNeufEstEcrit(t *testing.T) {
	fb := fallback.NouveauCompteur()
	var coupures []coupureLue
	in := faitsSansMortDuJoueur(fb, &coupures)
	in.creations = append(in.creations, grammar.BipedCreation{Slot: 100, Generation: 2,
		TimestampUS: trouFinUS - 200_000, HasIndex: true})
	if got := decouperAuxFaitsEcrits(deuxSejoursDUnCorps(), in); len(got) != 2 {
		t.Fatalf("%d lives, want 2: the film writes a new body in the gap", len(got))
	}
	if len(coupures) != 1 || coupures[0].motif != motifCoupureApparition {
		t.Errorf("logged decisions = %+v, want one %q", coupures, motifCoupureApparition)
	}
}

// TestUneVieSansIdentiteGardeLeRepli: an unnamed life (a bot's) is not touched by this rule; with
// no death of its own to read, the gap still cuts it and the fallback counts.
func TestUneVieSansIdentiteGardeLeRepli(t *testing.T) {
	fb := fallback.NouveauCompteur()
	vies := deuxSejoursDUnCorps()
	vies[0].xuid, vies[1].xuid = 0, 0
	if got := decouperAuxFaitsEcrits(vies, faitsSansMortDuJoueur(fb, nil)); len(got) != 2 {
		t.Fatalf("%d lives, want 2: an unnamed life keeps the counted fallback", len(got))
	}
	if n := fb.Compte(fallback.NomVieCoupeeAuTrouDeReplication); n != 1 {
		t.Errorf("fallback fired %d times, want 1", n)
	}
}
