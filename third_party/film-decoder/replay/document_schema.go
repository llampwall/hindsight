package replay

// SchemaVersion est incrémenté quand la forme de ReplayDocument change d'une façon que le
// client web doit gérer. L'ajout de champs OPTIONNELS (omitempty) ne casse pas le client
// et n'incrémente pas la version ; seul un changement cassant le fait.
//
// EXCEPTION ASSUMÉE AU 2026-09-08 (v49, lot M1b, décision utilisateur ferme) : le champ ajouté
// (`coverage.bridge.deathOffsetMs`) est bien optionnel — le web sait déjà distinguer « connu »
// de « absent » sur le seul pointeur, sans regarder cette version. Le bump n'est donc pas
// exigé par la RÈGLE ci-dessus ; il est posé quand même pour que `backfill-replay` recuise
// tout le parc < 49 en une passe (plutôt que de laisser un artefact ancien répondre « calage
// inconnu » indéfiniment faute de recuisson déclenchée).
//
// LA CHRONIQUE FAIT FOI, ET ELLE EST LA SEULE : `document_chronicle.go` (les notes par version qui
// la recopiaient ici ont ete retirees le 2026-09-14, lot 1.0, revue R1, constat R1-4).
//
// CE QUE LE GARDE-RAIL TIENT, EXACTEMENT (revue R2, constat R2-1) : `document_shape_test.go`
// exige une entree de chronique pour la version COURANTE, au moment ou la forme se refige. Il ne
// balaie PAS les versions passees — c'est `replaybuild/artifact_schema_history_test.go` qui les
// rejoue, sur la liste que la chronique DECLARE. Une version cuite dont l entree manque echappe
// donc aux deux : le retrait de ces notes-ci a fait disparaitre la seule description de la v51,
// restauree a la chronique le meme jour. Une entree de chronique se pose DANS LE COMMIT qui
// monte la version, jamais apres.
// LOCAL-CHANGE (infinite-theater-3d): 130 -> 131 so fire-less films re-decode with the roster-seat
// command fallback (6fe2242a); the document's shape is unchanged.
// LOCAL-CHANGE (infinite-theater-3d): 131 -> 132 for `pings[]`, the `PlayerCalloutRequest` (genre
// 120) messages the decoder used to read only to stay bit-aligned, now published raw; a v131
// artefact has none and reads "a republier" once redecoded.
// LOCAL-CHANGE (infinite-theater-3d): 132 -> 133 for the pings read from their game events (genre
// 82): no stored film writes a genre-120 request.
// LOCAL-CHANGE (infinite-theater-3d): 133 -> 134, the pings' positions read on the played region's
// tables (a 133 artifact holds them 20 units too high).
// LOCAL-CHANGE (infinite-theater-3d): 134 -> 135 for `padCandidatePicks`, the pad candidates'
// completed occupations dated by the native pickups (a 134 artifact has none, and a promoted pad
// taken once kept its weapon drawn).
// LOCAL-CHANGE (infinite-theater-3d): 135 -> 136 for grenadeItems, the dispensers' grenades and the
// detonation of a shot one (Live Fire's also lacked its region tables), and for `grappleLines[].item`,
// the grapple pulls of an object (grapple_items.go): a 135 artifact has neither.
// LOCAL-CHANGE (infinite-theater-3d): 136 -> 137, the shots of a player standing still placed on his
// held position (shots.go, slotTrack.posee): a 136 artifact dropped them as noSlot.
// LOCAL-CHANGE (infinite-theater-3d): 137 -> 138, every fire record is a shot: the records after the
// head of the message list are read, the fill places what neither gate placed (shots_remplissage.go,
// shots[].ps, coverage.shots.position, coverage.shots.aim.lastKnown); a 137 artifact lacks them.
// LOCAL-CHANGE (infinite-theater-3d): 138 -> 139, `entityDamages` (damage on vehicles and objects), every kill
// cause kept, and the grenade throws neither source placed (docs/EVENT-DROPS.md): a 138 artifact dropped them.
// LOCAL-CHANGE (infinite-theater-3d, nit-hud): 139 -> 140, the flag layer opens on the DECLARED mode
// (objectives.DeclareMode), not on three film signals: a 139 artifact of a CTF film without capture
// bursts has no flagCarries (f4a81842 0 -> 6, 70500b45 0 -> 11, 96809be1 0 -> 2).
// LOCAL-CHANGE (infinite-theater-3d, nit-hud): 140 -> 141, `scoreTimeline.targetScore` is the score to win
// the film's own game variant declares, not a name table: 926203c7 and f9a8ab62 none -> 5, 9f9bf071 none -> 3,
// e851e2ad and ef9b4d99 none -> 100, af884b5a none -> 50, a6f5464f (One Flag) 3 -> 1.
// LOCAL-CHANGE (infinite-theater-3d, nit-reticles): 141 -> 142, damages[].category (the damage reporting
// modifier each hit carries: Headshot, HeadshotMultiplier, ...); a 141 artifact has no hit category.
// LOCAL-CHANGE (infinite-theater-3d, pad-weapon-prestate): 142 -> 143, a pad weapon knocked off later rests
// on its pad until it first moves (gwRestUntil): `weaponPads[].presence` gains that occupancy and
// `groundWeapons[].t0` starts at the first move; a 142 artifact draws it at its final place from creation.
// LOCAL-CHANGE (infinite-theater-3d, pad-weapon-knock): 143 -> 144, that occupancy's window is open (tLow
// one frame before the first move, tHigh at it); a 143 artifact collapsed it to tLow == tHigh, the readers'
// "never emptied" sentinel, so the pad drew stocked to the end.
// LOCAL-CHANGE (infinite-theater-3d, ground-weapon-track): 144 -> 145, `groundWeapons[].flight`, a moved
// ground weapon's recorded motion in the projectile encoding (t0, p, z, fullRate); a 144 artifact has none.
// LOCAL-CHANGE (infinite-theater-3d, equipment-use-effects): 145 -> 146, `objectKnockbacks`, the pushes of
// objects that are not players (each 105 with no 104 after it); a 145 artifact dropped them.
// LOCAL-CHANGE (infinite-theater-3d, shield-refill): 146 -> 147, a point's sh/hp come from the frame's
// LAST vitality record (tracks_publication.go); a 146 artifact can end a recharge at 0.984.
// LOCAL-CHANGE (infinite-theater-3d, shield-refill round 2): 147 -> 148, 	racks[].fullRate vitality columns
// (vitT, sq, rc, dl, hp): every i4/i5 record of a life, a seated biped's included; a 147 artifact drops them.
// LOCAL-CHANGE (infinite-theater-3d, stronghold-states): 148 -> 149, zone modes (Strongholds, Total
// Control, Land Grab) name their statborg zone_captures/zone_secures (Installation 08's
// internal/build objectiveFamily read the family from the carrier gates, which have no zone), so the
// zone layer pairs its slots: a 148 Strongholds artifact has no zoneStates (19628ee2: captures 0 -> 61,
// 3 zones, 35 intervals).
// LOCAL-CHANGE (infinite-theater-3d, shot-charge): 149 -> 150, shots carry `charged`: true on the
// release of a held charge (the film's own battery gauge shows a run of at least
// minDrainSteps one-quantum drain reads on the shooter's slot, ending in a multi-quantum release
// jump within shotChargeToleranceMs of the shot — shot_charge.go; the Plasma Pistol's charged
// bolt), so the viewer can draw the charged projectile and play the charged shot sound; a 149
// artifact's shots have no charge mark.
// LOCAL-CHANGE (infinite-theater-3d, shot-pad-grenades): 150 -> 151, a shot dispenser grenade links to its
// detonation when its deletion is read up to 250 ms later (grenade_items.go, grenadeItemEndAfterUS; was
// 66 ms), as a matchmaking film writes it, and ends at its detonation; a 150 artifact leaves a
// matchmaking film's shot dispenser grenades without `deto` (205e48d5: 0 -> 3).
// LOCAL-CHANGE (infinite-theater-3d, flag-fall): 151 -> 152, a `dropped` flag span carries its fall
// (`path`: the free life's samples with height, flag_carries_lives.go flagFallPath) and every
// `objectiveObjects` point its height `z`; a 151 artifact has neither, and its flag jumps to its rest.
// LOCAL-CHANGE (infinite-theater-3d, card-count): 152 -> 153, a skull carry starts at the ball
// weapon's take on the held-weapon channel when the film records one (skull_carries.go,
// skullTakeBefore); a 152 artifact dates every pickup by the tick estimate, 429 ms late on 512155b9.
// LOCAL-CHANGE (infinite-theater-3d, carry-end): 153 -> 154, a skull carry ends at the ball
// weapon's drop on the held-weapon channel when the film records one (skull_carries.go,
// skullDropAfter); a 153 artifact ends every carry by the tick estimate, 66 to 231 ms late on 512155b9.
// LOCAL-CHANGE (infinite-theater-3d, hit-region): 154 -> 155, each hit carries the body region it
// landed on (`damages[].region`, document_actions_joueur.go); a 154 artifact has none.
// LOCAL-CHANGE (infinite-theater-3d, equipment-activation): 155 -> 156, `equipmentActivations`, every
// genre 30 `biped_equipment_activation` the film records, raw; a 155 artifact has none.
// LOCAL-CHANGE (infinite-theater-3d, false-death): 156 -> 157, a named player's replication gap with
// no written death and no new body creation in it stays one life when his slot's creation is read
// (lives_decoupe.go); a 156 artifact cut such a life at the gap (cause unread in the ledger).
// LOCAL-CHANGE (infinite-theater-3d, pad-placeholder): 157 -> 158, a pad's placeholder creation (same
// tag id and position as the real item, created at rest, never taken) no longer starts the pad's
// occupancy (ground_weapon_pads.go, gwDropPlaceholderMembers); a 157 artifact starts the occupancy
// about 30 s early on fixed-schedule pads. The same change publishes each dropped creation as a
// `weaponPads[].previews[]` span (T0 its own creation, T1 the real item's); a 157 artifact has none.
// LOCAL-CHANGE (infinite-theater-3d, overshield-value): 157 -> 158, an overshield episode carries
// `q`, its raw shield quantum over the episode as [frame, quantum] pairs (equipment_episodes.go,
// EquipmentEpisode.Q); a 157 artifact has no overshield values, only the held interval.
// LOCAL-CHANGE (infinite-theater-3d, genre13-reader): 157 -> 158, view-A list readers for genres 13,
// 117 and 93, mid-tick genre 117 teleports published, and genre 36 hits read in films of major
// version 39 and below (no hit kind) and 37 (no position tail); a 157 artifact dropped the rest of a
// tick after those messages.
// LOCAL-CHANGE (infinite-theater-3d, round-clock): 158 -> 159, `roundClock` (document_round_clock.go):
// the film's own round timer (game-engine-round-timer-component, i5) and overtime clock
// (game-engine-sudden-death-time-left-component, i6), published as change points of remaining,
// limit and the raw rate code — the decoder already read and dropped these bits
// (internal/grammar/vitality.go decodeGameEngineRoundTimer); a 158 artifact has no roundClock.
// The field is a layer for a future caller to feed: nothing in this repo's build pipeline wires
// samples into it yet (docs/TODO.md).
// LOCAL-CHANGE (infinite-theater-3d, control-spans): 159 -> 160, `controlSpans` (control_spans.go): the
// spans on foot where a player's control entry has raw flag bit 3 or the main trigger bit; a 159 artifact
// has none.
// LOCAL-CHANGE (infinite-theater-3d, ranked-heatwave): 160 -> 161, a picked-up weapon's `family`
// (pickups[], by the caller's Labels.Keys) names the ranked Heatwave 5ac6cfb2 and the second CQS48
// Bulldog cc7fe33f; 160 artifacts written before the two names exist beside it with none.
// LOCAL-CHANGE (infinite-theater-3d, projectile-links): 161 -> 166.
// A contested projectile can now name its shot when the film's launch
// motion excludes the other candidates. Older documents lack those links.
// LOCAL-CHANGE (infinite-theater-3d, flag stands): 166 -> 168 (167 is reserved by
// another line). Earlier builds never supplied the map's stands to flagCarries, so
// two simultaneous carries could share a single flag with no home or team.
// LOCAL-CHANGE (infinite-theater-3d, body-velocity): 166 -> 169 (167 and 168 are taken), `tracks[].fullRate`
// carries the velocity each position record holds (i1; velT, vx, vy, vz, tracks_plein_debit.go); an older
// artifact has positions only, cells of the map's grid, and a running body drawn from them shakes.
const SchemaVersion = 169
