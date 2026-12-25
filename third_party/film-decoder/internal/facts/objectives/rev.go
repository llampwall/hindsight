package objectives

// rev.go — LA REVISION DE LA SORTIE DES OBJECTIFS, ET SA CHRONIQUE.
//
// # POURQUOI ELLE NAIT
//
// Jusqu au lot J3.3 (2026-09-26, PLAN_SUITE_AUDIT_DECODEUR_FILM_2026-09-25, decision DU-2 (c)) une
// seule revision datait tout l arbre `facts/` : `facts.Rev`, celle que chaque ligne de kill porte
// en base. Une correction de ce paquet — le statborg, les actions d objectif, les manches, le
// drapeau — la faisait monter, donc rouvrait le backlog killsource pour une sortie que
// `killsource` ne produit pas (il n importe pas ce paquet ; mesure de l audit du 2026-09-24).
// Il y a desormais UNE REVISION PAR CONSOMMATEUR DE FAITS : [killsource.Rev] pour le kill-feed,
// celle-ci pour les objectifs.
//
// # CE QU ELLE DATE, ET CE QU UNE MONTEE COMMANDE
//
// Les calques du document qui sortent de ce paquet (`identity`, `objectives`, `scoreTimeline`, le
// drapeau, la couronne, le crane, l armement de la bombe — table `couchesDesCalques` de
// `film/replay/layers.go`) et les faits persistes, dont l en-tete la porte. Une montee les rend
// PERIMES : le verdict de recuisson dit `redecoder`, et les faits sont refuses a la relecture. Elle
// n ouvre AUCUN backlog killsource — c est tout l objet de sa naissance.
//
// # CE QUE L EMPREINTE HACHE
//
// La fermeture des imports de production du paquet (lot J3.2), figee par
// `testdata/objectives_perimetre.golden`, et la VALEUR de `source.Rev`, la seule couche revisee
// qu il importe. Ce fichier est EXCLU : il DECRIT la couche.
//
// # LA FORME, ET LA CHRONIQUE
//
// `objectives-AAAA-MM-JJ[.N]`, `N >= 2` ; le premier rang du jour s ecrit sans suffixe.
//
// ENTREE `objectives-2026-09-26` (2026-09-26, lot J3.3) : NAISSANCE DE LA REVISION DES OBJECTIFS.
// AUCUNE SORTIE NE CHANGE : ce rang pose la constante, son golden et son gate. Les calques qu elle
// date portaient jusqu ici la valeur de `facts.Rev` (`killsource-2026-09-24`) dans `layers` : ils
// portent desormais la sienne, et c est ce que la montee de schema du meme lot publie.
//
// ENTREE `objectives-2026-09-27` (2026-09-27, lot J8.5 du plan de suite d audit, constat FO-3) :
// LE PONT PAR INSTANTS DE MORT DEROULE LA SERIE PUBLIEE DU COMPTEUR DE MORTS. `deathProgressions`
// et sa version par manche appliquaient leurs propres gardes (slot de joueur, valeur dans
// [0, 1000]) ; ils deroulent desormais `SeriesTotal` / `SeriesByRound` de `DeathsComponent` — la
// manche confrontee au temps, les manches fantomes ecartees, la plus longue sous-suite non
// decroissante, la borne par pas. LA SORTIE CHANGE : l identite statborg par instants de mort
// (donc `identity.statborgSlots`, les calques d objectif, `scoreTimeline.players`) cesse de se
// taire sur un slot qu une emission aberrante noyait, et le pont PLAT d un film multi-manche (hors
// production : outils `statnames-sweep`, `zone-attribution`) voit toutes ses manches. Les faits
// persistes de la couche deviennent `redecoder` ; aucun backlog killsource ne s ouvre. Le MEME
// rang porte le lot J8.6 (constat FO-4), neutre : les deux gardes `len(kept) == 0` de
// `cumulateRounds` et de `SeriesByRound`, inatteignables, sont retirees.
//
// COMPLEMENT DU 2026-09-27 (lot J10.1, REVISION CONSTANTE : serie nee sur cette branche, jamais
// publiee) : le tri du pied de film (`scanTh10Events`) devient TOTAL (instant, puis position du
// XUID dans le chunk, DT-9). Deux evenements th=10 de la meme milliseconde ordonnent les actions
// publiees (numero `Seq` dense) et `captureScorer` garde le premier du plus grand instant : leur
// rang tenait au tri. Ecrit sur J10 sous `objectives-2026-09-26`, il rejoint ce rang a la fusion
// de J10 dans la branche de suite d audit (J8 l avait deja monte) ; golden regenere a revision
// constante. A la meme fusion, le tri de `roundStartsOfCompte` (ne de J8) s ecrit en `cmp.Or` :
// son comparateur etait deja total, aucune sortie ne change.
//
// COMPLEMENT DU 2026-09-28 (lot J8.7-bis, REVISION CONSTANTE) : les deux replis qui se declenchent a
// la LECTURE (`repli_emission_hors_domaine_jetee`, `repli_instant_sur_la_premiere_manche`) se notent
// dans un enregistreur par document ([ReplisALaConsultation]) passe aux lectures publiques ; le filtre
// des deux marches des series devient une fonction ([emissionHorsDomaine]). Aucune serie, aucune
// identite, aucune action ne change (`replay-equiv` sur les 20 films de reference : seul
// `coverage.fallbacks` bouge, et il est publie par `replay`) ; golden regenere a revision constante.
//
// COMPLEMENT DU 2026-09-28 (lot R1 du plan de suite d audit, constat C1 du rapport G-corpus J11,
// REVISION CONSTANTE : rang ne sur cette branche, jamais publie) : LE SIEGE RECYCLE PORTE UN LIEN PAR
// OCCUPATION (slotidentity_occupations.go). Un slot statborg dont les compteurs de base retombent a
// zero puis reprennent (un joueur part, un autre prend son siege) est decoupe en occupations, chacune
// nommee par les instants de mort de SON segment (meme regle que le pont plat) ou, pour la derniere,
// par le triplet de son segment ; une occupation que rien ne prouve reste vide et le pont s y
// abstient. LA SORTIE CHANGE, sur les seuls films a siege recycle (68 changements de siege sur 128
// films du parc) : `RoundIdentity.At` rend l occupant de l INSTANT — donc les actions d objectif et
// les portages de drapeau —, `identity.statborgSlots` publie une ligne bornee par occupation (non
// resolue quand elle n est pas nommee). `AtRound` et la courbe de score ne bougent pas, sauf
// qu aucune completion de manche entiere (triplet, elimination, residu) ne donne plus un occupant de
// siege recycle a un second slot. Mesure : 7 temoins objectifs + 11de8353 + 4f77afc1, seuls les films
// a siege recycle bougent, et seulement sur ces deux sorties. `bcb6d393` : le frag de 70 706 ms revient a son auteur (2701236422544437) au lieu du
// remplacant arrive 2 min 30 plus tard.
//
// COMPLEMENT DU 2026-10-02 (retrait des replis nuls, decision DU-7, REVISION CONSTANTE) : deux replis
// a compte NUL sur le parc sortent de la couche (1 227
// artefacts de la vague J11.4). `repli_instant_sur_la_premiere_manche` : un instant anterieur a toute
// manche connue n est plus range dans la premiere — [RoundIdentity.RoundAt] rend faux et
// [RoundIdentity.At] ne nomme personne ; `repli_mort_sans_xuid_ignoree` : la mort sans xuid reste hors
// du fil, son compte disparait. Les deux champs de [ComptesDesReplis] et la note d instant de
// [ReplisALaConsultation] partent avec eux. LA SORTIE NE CHANGE SUR AUCUN FILM DU PARC (les deux
// conditions y comptent zero) : les faits persistes et les calques dates `objectives-2026-09-27`
// restent frais, aucune recuisson. Golden regenere a revision constante.
//
// COMPLEMENT DU 2026-10-03 (lot 2.6 de la representation intermediaire, REVISION CONSTANTE) : LA
// LECTURE DU STATBORG, DU PIED DE FILM ET DES RAFALES DE CAPTURE DESCEND DANS LA GRAMMAIRE
// (`grammar/signaux`, ADR 0037 : D-2 amende). Ce paquet ne lit plus d octet : ses points d entree
// passent le film a la grammaire et portent ce qu elle rend (enregistrements, comptes des deux
// replis du statborg, constats). LE PERIMETRE CHANGE DE FORME : la couche entre desormais `grammar`
// par sa VALEUR (`amont grammar`), et une montee de `grammar.Rev` demande la decision de ce gate —
// golden regenere a revision constante quand la lecture des signaux ne change pas, montee sinon.
// AUCUNE SORTIE NE CHANGE (`replay-equiv` sur les 20 films de reference, faits et killsource
// identiques a l octet) ; golden regenere a revision constante.
//
// COMPLEMENT DU 2026-10-04 (vague 2 de la campagne de grammaire apres sa revue adverse : lots LU et
// LT, REVISION CONSTANTE) : `grammar.Rev` monte a `grammar-2026-10-03.5` (la chaine de tete d une
// liste d evenements refuse un masque ou un ordre que l ecrivain n ecrit pas ; largeur de la
// signature du localisateur derivee du cadre). `grammar/signaux` ne change pas, et l etape
// `objectives` de `replay-equiv` est IDENTIQUE sur les 20 films de reference (binaire de `6fa631df0`
// contre binaire de la tete) : la lecture des signaux ne change pas. Golden regenere a revision
// constante. Mesures : `campagne_grammaire_2026-10-01/vague2_tsv/revue/`.
//
// COMPLEMENT DU 2026-10-05 (lot VA de la campagne de grammaire, etape V1 : la vue A lue message par
// message par une seule lecture ; REVISION CONSTANTE) : `grammar.Rev` monte a `grammar-2026-10-06`.
// `grammar/signaux` ne change pas, et l etape `objectives` de `replay-equiv` est IDENTIQUE sur les 20
// films de reference (binaire de `87cdfa761` contre binaire du lot ; seule l etape `artifact`
// diverge, par sa chaine de revision). Golden regenere a revision constante. Mesures :
// `campagne_grammaire_2026-10-01/LOT_VA_V1.md`.
//
// COMPLEMENT DU 2026-10-06 (lot VA de la campagne de grammaire, etapes V2 et V3 : la fin de la vue A
// fixe le debut de la vue B, la variante de partie du film decide les genres 85 et 116 ; fusion de
// `feat/v75` a `fed1efed2` et corrections de la revue ; REVISION CONSTANTE) : `grammar.Rev` monte a
// `grammar-2026-10-06.4` (les rangs `.2` a `.4` que le lot portait sur sa seule branche, jamais
// fusionnes, y sont reunis). `grammar/signaux` ne change pas, et l etape `objectives` de
// `replay-equiv` est IDENTIQUE sur les 20 films de reference (binaire de `fed1efed2` contre binaire du
// lot). Golden regenere a revision constante. Mesures : `campagne_grammaire_2026-10-01/LOT_VA_V2.md`,
// `LOT_VA_V3.md` (§15).
//
// COMPLEMENT DU 2026-10-07 (branche `feat/zones-etat-initial`, REVISION CONSTANTE) : `grammar.Rev`
// monte a `grammar-2026-10-06.6` (voie image-cle de `grammar.ScanManagedProperties`, ti=13).
// `grammar/signaux` ne change pas et n appelle pas ce balayage : la lecture des signaux ne change
// pas. Golden regenere a revision constante.
//
// COMPLEMENT DU 2026-10-07 (branche `feat/zones-proprietaire`, REVISION CONSTANTE) : `grammar.Rev`
// monte a `grammar-2026-10-07` (nom `i0` des proprietes ti=13 lu aux images-cles).
// `grammar/signaux` ne change pas et n appelle pas ce balayage : la lecture des signaux ne change
// pas. Golden regenere a revision constante.
//
// COMPLEMENT DU 2026-10-07 (lot 2.7.c4 de la representation intermediaire, REVISION CONSTANTE) :
// `grammar.Rev` monte a `grammar-2026-10-07.2` (la vue A lit le message de kill sans sa queue ; la
// recherche des kill-events de killsource descend dans la grammaire en rattrapage). `grammar/signaux`
// ne change pas ; l etape `objectives` de `replay-equiv` est IDENTIQUE sur les 20 films de reference
// (binaires de `e9a64d87b` contre ceux du lot). Golden regenere a revision constante.
//
// COMPLEMENT DU 2026-10-08 (lot 2.7.d de la representation intermediaire, REVISION CONSTANTE) :
// `grammar.Rev` monte a `grammar-2026-10-08` (positions bipedes, pistes et creations des objets du
// monde lues par la marche des trames d abord) et le registre des replis gagne deux entrees.
// `grammar/signaux` ne change pas ; l etape `objectives` de `replay-equiv` est IDENTIQUE sur les 20
// films de reference (binaires de `acfe4851a` contre ceux du lot). Golden regenere a revision
// constante.
//
// COMPLEMENT DU 2026-10-09 (lot `assist-film`, REVISION CONSTANTE) : `grammar.Rev` monte a
// `grammar-2026-10-09` (le fil des evenements de la vue A se garde ; aucun bit n est lu autrement).
// `grammar/signaux` ne change pas et les objectifs ne lisent pas le fil : sortie inchangee par
// construction. Golden regenere a revision constante.
//
// COMPLEMENT DU 2026-10-09 (jalon LK,
// REVISION CONSTANTE) : `grammar.Rev` monte a `grammar-2026-10-09.2` (records d image-cle lus sous la
// portee de l etat complet). `grammar/signaux` ne change pas ; l etape `objectives` de `replay-equiv`
// est IDENTIQUE sur les 20 films de reference (binaires de `d429dc517` contre ceux du lot). Golden
// regenere a revision constante.
//
// COMPLEMENT DU 2026-10-09 (lot 2.7.d1,
// REVISION CONSTANTE) : `grammar.Rev` monte a `grammar-2026-10-09.3` (etat complet du bipede aux
// images-cles lu par la grammaire, fenetres de bits derriere la lecture ; la marque de portage, lue
// par la grammaire sur les records admis, reste la configuration de la fenetre, U-2 (b)).
// `grammar/signaux` ne change pas ; les etapes `objectives` et `carrierMarks` de `replay-equiv` sont
// IDENTIQUES sur les 20 films de reference (binaires de `3aa885e37` contre ceux du lot). Golden
// regenere a revision constante. Les deux rangs (`.2`, `.3`) sont renumerotes a la fusion de `feat/v75`
// `54b47a2b8` (chronique de `grammar`) ; l etape `objectives` rejouee contre `54b47a2b8` est identique.
//
// COMPLEMENT DU 2026-10-14 (lot F, branche `feat/aj14-f`,
// REVISION CONSTANTE) : `grammar.Rev` monte a `grammar-2026-10-14` — elle entre PAR VALEUR dans l amont
// de cette couche — : la lecture de la vue A range ses messages de poussee (genres 104 et 105) et
// `film/types` gagne `Knockback` et `KnockbackStats`. Les objectifs ne lisent pas les poussees.
// PREUVE : `replay-equiv` sur les 20 films du corpus, binaires de `feat/v75` `d33f21227` contre ceux du
// lot : etapes `objectives` et `killsource` IDENTIQUES sur les 20, comme toutes les autres etapes hors
// l etape neuve `knockbacks` et l artefact. Golden regenere a revision constante.
//
// COMPLEMENT DU 2026-10-15 (lot « equipement porte », REVISION CONSTANTE) : `grammar.Rev` monte a
// `grammar-2026-10-15` (la pile i28 rend ses handles, le canal date la suppression des objets que
// l equipement engendre). Les objectifs ne lisent pas l equipement porte. PREUVE : `replay-equiv` sur
// les 20 films du corpus, binaires de `027a5bcaf` contre ceux du lot : etapes `objectives` et
// `killsource` IDENTIQUES sur les 20 ; seules `carriedEquipment` (14 films) et l artefact bougent.
// Golden regenere a revision constante.
//
// COMPLEMENT DU 2026-10-15 (branche
// `feat/ri-ecart-108`, REVISION CONSTANTE) : `grammar.Rev` monte a `grammar-2026-10-15.2` (table
// d entrees d image-cle, bloc malleable d i53 sans drapeau final pour la majeure 0x25, world-object i0
// et rigid-body i18 sous la garde) et `killsource.Rev` a `killsource-2026-10-15`. PREUVE :
// `replay-equiv` sur les 20 films du corpus, binaires de `feat/v75` `46bfa5fad` contre ceux de la
// branche fusionnee : etape `objectives` IDENTIQUE sur les 20. Golden regenere a revision constante.
//
// COMPLEMENT DU 2026-10-16 (integration groupee des lots film du 15/10, branche `feat/integ-film`,
// REVISION CONSTANTE) : `grammar.Rev` monte a `grammar-2026-10-16` (lecteur des temps forts deduplique
// par marqueur de fin, equipe des bots lue a la position du build, creation des objets engendres lue
// avec sa position) et `killsource.Rev` a `killsource-2026-10-16`. Les objectifs ne lisent ni les temps
// forts, ni BOT_METADATA, ni l equipement porte. Sur leurs branches, K-B et « faille a la pose » avaient
// chacun ecrit ce complement pour `grammar-2026-10-15.3` (preuve `replay-equiv`, 20 films, etape
// `objectives` identique sur les 20 pour chacun). PREUVE de l integration : `replay-equiv` sur les 20
// films du corpus, binaires de `feat/v75` `15e2e2a04` contre ceux de `feat/integ-film` `3881e58ad`, un
// film par processus : etape `objectives` IDENTIQUE sur les 20 ; seules `killsource`, `carriedEquipment`
// et l artefact bougent. Golden regenere a revision constante.
//
// ENTREE `objectives-2026-10-17` (2026-10-17, branche
// `feat/backlog-2026-10-16`) : LE CANAL B D'UN SLOT D'EQUIPE N'EST PAS UN SCORE. [emissionHorsDomaine]
// jette desormais l'emission du score de mode d'un slot d'EQUIPE dont le canal B est non nul. Avant,
// une emission `A=0 B=5` PASSAIT la borne de domaine et, plus tardive que le dernier point reel,
// GAGNAIT le departage de [longestRun] : `26602661` (registre 3-1) rendait 0 pour le camp qui avait
// marque un point, `7de0b91d` (registre 1-2) rendait 0 pour le camp a un point. LA SORTIE CHANGE :
// `scoreTimeline.teams[]` (courbes par manche et cumulee), donc les intervalles et le seuil de la barre
// de garde (`scoreTimeline.holdTicksPerPoint`). Mesure sur les 237 films du cache de faits du poste
// (section statborg, aucun film decode) : 21 042 emissions d'equipe du composant 0, 20 997 a B = 0, 45
// a B != 0 dans 35 films (`(0, 5)` seize fois, le reste aberrant) ; seuls 6 films changent de serie
// (`03ccbe42`, `21ece4d8`, `26602661`, `4577fcc4`, `7de0b91d`, `7fce3219`), les 231 autres sont
// identiques ; les deux scores finaux faux rejoignent le registre. Les faits persistes et les calques
// dates `objectives-2026-09-27` deviennent `redecoder`. Aucun backlog killsource ne s'ouvre.
// A REVISION CONSTANTE, MEME LOT FILM (E8.1, 2026-10-18, serie non publiee) : la VALEUR de
// `grammar.Rev` monte a `grammar-2026-10-18` (occupation rendue a killsource) ; aucune source de cette
// couche ne change, l empreinte du golden est recopiee au meme rang.
// A REVISION CONSTANTE (controle n° 24 des controles de la v8, 2026-10-21) : la VALEUR de `grammar.Rev`
// monte a `grammar-2026-10-21` (pistes de projectile lues par la marche hors bande) ; aucune source de
// cette couche ne change et aucune de ses lectures n appelle les pistes des objets du monde, l empreinte
// du golden est recopiee au meme rang.
// A REVISION CONSTANTE (images-cles sans vehicule du match 4898d586, 2026-10-25) : la VALEUR de
// `grammar.Rev` monte a `grammar-2026-10-25` (ancre d image-cle prouvee par les entrees libres qui la
// precedent) ; aucune source de cette couche ne change, l empreinte du golden est recopiee au meme rang.
// Le parc n a pas ete re-mesure pour les objectifs lus aux images-cles.
// A REVISION CONSTANTE (plan des durees d effets, 2026-10-28) : la VALEUR de `grammar.Rev` monte a
// `grammar-2026-10-28` (le canal de l equipement porte rend l objet d effet) ; aucune source de cette couche ne
// change et aucune de ses lectures n appelle ce canal, l empreinte du golden est recopiee au meme rang.
//
// COMPLEMENT DU 2026-10-29 (decouplage du decodeur en module `libs/film`, ADR 0041,
// REVISION CONSTANTE) : empreinte regeneree, revision inchangee. Le paquet des evenements d objectif que
// cette couche importe est deplace sous `film/` (`film/objectiveevent`, il vivait dans
// `domain/objectiveevent`) : son chemin d import et sa ligne de perimetre changent, donc l empreinte, sans
// qu aucun bit soit lu autrement. SORTIE IDENTIQUE, prouvee par les digests `replay-equiv` des 20 films de
// reference (egaux au temoin d avant le lot) et par la liste des tests (memes noms, memes verdicts). Golden
// de revision et golden de perimetre regeneres une seule fois.
// A REVISION CONSTANTE (equipement porte, identite lue sur l objet, 2026-11-08) : la VALEUR de `grammar.Rev` monte a
// `grammar-2026-11-08` (le canal de l equipement porte rend le GlobalID de chaque objet attache) et `film/types` gagne deux
// champs de la lecture de l equipement porte ; aucune source de cette couche ne change et aucune de ses lectures n appelle
// ce canal, l empreinte du golden est recopiee au meme rang.

// A REVISION CONSTANTE (lecture des positions par index de region, 2026-11-10) : la VALEUR de `grammar.Rev` monte a
// `grammar-2026-11-10` ; aucune source de cette couche ne change. Sur les 20 films de reference (`replay-equiv`), aucune
// etape d objectifs ne differe (statborg, actions d objectif, manches, drapeau, couronne, crane, bombe) ; l empreinte du
// golden est recopiee au meme rang.

// A REVISION CONSTANTE (type d une entite lie a son eid complet, 2026-11-10) : la VALEUR de `grammar.Rev` monte a
// `grammar-2026-11-10.2` ; aucune source de cette couche ne change. Sur les dix temoins du banc de verite du
// `replay-corpus-gate` les mesures d objectifs (statborg, score personnel, equipes) sont identiques a celles d avant ce
// changement ; l empreinte du golden est recopiee au meme rang.

// A REVISION CONSTANTE (`biped-spartan-ability`, tag 3, 2026-11-10) : la VALEUR de `grammar.Rev` monte a
// `grammar-2026-11-10.3` ; aucune source de cette couche ne change. Sur les 18 temoins du banc de verite du
// `replay-corpus-gate`, les mesures d objectifs (O-K, O-S, O-T) et de vies (O-V, V-) sont identiques a celles d avant ce
// changement ; l empreinte du golden est recopiee au meme rang.

// A REVISION CONSTANTE (classe de la vue A lue sur la seule table des genres, trois charges de la vue A, 2026-11-12) : la VALEUR de
// `grammar.Rev` monte a `grammar-2026-11-12` ; aucune source de cette couche ne change. Les tests de la couche et ses fixtures
// sont ceux d avant ; les mesures du banc de verite du `replay-corpus-gate` ne se lancent pas depuis le depot dedie du decodeur ;
// l empreinte du golden est recopiee au meme rang.

// A REVISION CONSTANTE (table d entites d une image-cle retrouvee par les invariants de ses en-tetes, 2026-11-12) : la VALEUR de
// `grammar.Rev` monte a `grammar-2026-11-12.2` ; aucune source de cette couche ne change. Les tests de la couche et ses fixtures
// sont ceux d avant ; les mesures du banc de verite du `replay-corpus-gate` ne se lancent pas depuis le depot dedie du decodeur ;
// l empreinte du golden est recopiee au meme rang.

// A REVISION CONSTANTE (infos de match lues dans `chunk_00`, 2026-11-12) : les VALEURS de `profile.Rev` (`profile-2026-11-12`) et de
// `grammar.Rev` (`grammar-2026-11-12.3`) montent ; aucune source de cette couche ne change. Les tests de la couche et ses fixtures
// sont ceux d avant ; les mesures du banc de verite du `replay-corpus-gate` ne se lancent pas depuis le depot dedie du decodeur ;
// l empreinte du golden est recopiee au meme rang.

// A REVISION CONSTANTE (creation des records NEW et charges de la vue A selon le build, 2026-11-12) : les VALEURS de `profile.Rev`
// (`profile-2026-11-12.2`) et de `grammar.Rev` (`grammar-2026-11-12.4`) montent ; aucune source de cette couche ne change. Les tests de
// la couche et ses fixtures sont ceux d avant ; les mesures du banc de verite du `replay-corpus-gate` ne se lancent pas depuis le depot
// dedie du decodeur ; l empreinte du golden est recopiee au meme rang.
// A REVISION CONSTANTE (lot 8 « actions du film », 2026-11-09) : la VALEUR de `grammar.Rev` monte a
// `grammar-2026-11-09` (jeu d armes desire par trame, messages `damage_aftermath` gardes) ; aucune source de
// cette couche ne change et aucune de ses lectures n appelle ces canaux, l empreinte du golden est recopiee.
// A REVISION CONSTANTE (lot 8, item 3, 2026-11-09) : `grammar.Rev` monte a `grammar-2026-11-09.2` (la vue A
// garde aussi les genres 38, 39, 40) ; aucune source de cette couche ne change, golden recopie.
// A REVISION CONSTANTE (lot 8, item 6, 2026-11-09) : `grammar.Rev` monte a `grammar-2026-11-09.3` (visee modale
// du tir sous ses deux drapeaux nuls) ; aucune lecture de cette couche ne consomme la visee du tir, golden recopie.
// A REVISION CONSTANTE (lot 8, postures de la commande, 2026-11-09) : `grammar.Rev` monte a
// `grammar-2026-11-09.4` (changements de la commande lus dans la vue C) ; aucune lecture de cette couche ne
// consomme la commande, golden recopie.

// Rev est la revision de la sortie des objectifs.//
// A REVISION CONSTANTE (passes derriere la marche, 2026-11-13) : la VALEUR de `grammar.Rev` (`grammar-2026-11-13`) monte ; aucune
// source de cette couche ne change. L empreinte du golden est recopiee au meme rang.
// COMPLEMENT DU 2026-12-01 (mode declare, REVISION CONSTANTE) : empreinte regeneree, revision inchangee.
// `declared_mode.go` ajoute `DeclareMode` (le mode que le match declare, categorie et options du variant) et
// `flagfilm.go` fait rendre a `IsFlagFilm` le seul mode declare (`FlagFilmSignals.Declared`). Aucune sortie de
// cette couche ne lit l un ou l autre : leurs seuls appelants hors tests sont `replay/flag_carries.go` et
// `decfilm/declared_mode.go`, dont le document cuit monte au schema 140 pour ce changement. L empreinte prend aussi
// les lignes `types` des pings (`60f38a4d`, `3d5c21b5`) et du grappin (`afcb512e`) : des types et champs neufs
// qu aucune lecture de cette couche n appelle.
// A REVISION CONSTANTE (2026-12-01) : la VALEUR de `grammar.Rev` monte a `grammar-2026-12-01` (pings, grappin vers
// un objet, records de tir apres la tete de la liste) ; aucune source de cette couche ne change et aucune de ses
// lectures ne consomme les pings, le grappin ni les records de tir. L empreinte du golden est recopiee au meme rang.
// A REVISION CONSTANTE (2026-12-01, bis) : la VALEUR de `grammar.Rev` monte a `grammar-2026-12-01.2` (le
// modificateur de rapport de chaque degat, `types.FilmActionMessage.Modifier`) ; aucune source de cette couche ne
// change et aucune de ses lectures ne consomme les messages d action. L empreinte du golden est recopiee au meme rang.
// ENTREE `objectives-2026-12-05` (2026-12-05, LOCAL-CHANGE Installation 08, equipment-use-effects) : `grammar.Rev` monte a `grammar-2026-12-05`. Genre 30
// (`biped_equipment_activation`) has its payload reader, so a tick's view-A list no longer stops at it: the
// objective messages after it in that list are read now.
// ENTREE `objectives-2026-12-05.2` (2026-12-05, LOCAL-CHANGE Installation 08, equipment-use-effects) : `grammar.Rev` monte a
// `grammar-2026-12-05.2`. Genre 30 enum 3 with its target set no longer stops a tick's view-A list: the objective
// messages after it are read now.
// A REVISION CONSTANTE (2026-12-05, LOCAL-CHANGE Installation 08, shield-refill) : `grammar.Rev` monte a
// `grammar-2026-12-05.3` (the i4/i5 of biped records without position) ; aucune source de cette couche ne change
// et aucune de ses lectures ne consomme la vitalite. L empreinte du golden est recopiee au meme rang.
// A REVISION CONSTANTE (2026-12-05, LOCAL-CHANGE Installation 08, shield-refill round 2) : `grammar.Rev` monte a
// `grammar-2026-12-05.4` (aims and vitality of records without position) ; aucune source de cette couche ne
// change et aucune de ses lectures ne les consomme. L empreinte du golden est recopiee au meme rang.
// A REVISION CONSTANTE (2026-12-12, LOCAL-CHANGE infinite-theater-3d, hit-region) : `grammar.Rev` monte a
// `grammar-2026-12-12` (the hit part of `damage_aftermath`) ; aucune source de cette couche ne change et aucune
// de ses lectures ne consomme les messages d action. L empreinte du golden est recopiee au meme rang.
//
// COMPLEMENT DU 2026-12-18 (LOCAL-CHANGE infinite-theater-3d, batch/decoder-158, REVISION CONSTANTE) :
// `grammar.Rev` monte a `grammar-2026-12-18` (view-A genres 13 and 93 ported, genre 117 read in the
// message list and its mid-tick occurrences published, genre 36 hit kind and fire tail read on
// old-build films). No source of this package changes, and no production file under
// internal/facts/objectives imports any symbol these reads touch (grammar/signaux, the only grammar
// surface this layer consumes, reads the statborg, foot and burst channels, none of genres 13, 93,
// 117 or 36): the objectives output is unchanged by construction. `ResetStartsMS`
// (slotidentity_rounds.go, same batch) is a pure accessor over round-start instants this package
// already resolves; its only caller is replay/ground_weapon_pads.go (schema 158), and it adds no new
// field to any objectives-published layer or fact. The golden is regenerated at this constant
// revision.
//
// ENTREE `objectives-2026-12-22` (2026-12-22, LOCAL-CHANGE infinite-theater-3d): the output of this layer
// changes (departures.go, slotidentity_seats.go, rounds_opened.go: events that were lost are read, slots that
// had no player get one, a short overtime counts as a round). Stored matches are re-decoded: the revision is
// part of the stored document's name (cmd/infinite-theater-3d/docrev.go).
//
// A REVISION CONSTANTE (2026-12-22, LOCAL-CHANGE infinite-theater-3d, control-spans) : `grammar.Rev` monte a
// `grammar-2026-12-22` (a control input change also carries raw flag bit 3 and the main trigger bit). No source
// of this layer changes and none of its reads consumes the control inputs. Golden regenerated at constant
// revision.
//
// ENTREE `objectives-2026-12-24` (2026-12-24, LOCAL-CHANGE infinite-theater-3d, fix/overtime-slot-names): the
// output of this layer changes (slotidentity_entries.go, with grammar/signaux/statborg_entree.go: each round's
// stat slots are named from the film's own slot-to-player entry, i57, so a short overtime whose slots tie on
// every count gets its players and its captures). Stored matches are re-decoded.
//
// A REVISION CONSTANTE (2026-12-24, LOCAL-CHANGE infinite-theater-3d, fix/ping-feed-lines) : `grammar.Rev` monte a
// `grammar-2026-12-24.2` (the ping feed lines are named by the game's string table). No source of this layer changes and none of its reads consumes the pings. Golden regenerated at
// constant revision.
//
// ENTREE `objectives-2026-12-24.2` (2026-12-24, LOCAL-CHANGE infinite-theater-3d, fix/ghost-flag-steal): the
// output of this layer changes (flag_team_counter.go: a player's flag counter no team counter was written with
// is not read, so a record found where none was written no longer gives a flag event, nor hides a real one
// after it). Stored matches are re-decoded.
const Rev = "objectives-2026-12-24.2"
