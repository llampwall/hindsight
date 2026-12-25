package grammar

// rev_chronique.go — LA CHRONIQUE DE [Rev], UNE ENTREE PAR RANG.
//
// # POURQUOI CE FICHIER EXISTE (2026-09-18, lot 2.4.1)
//
// La chronique vivait dans le godoc de [Rev]. Au rang `.28` ce fichier passait 500
// lignes, et le ratchet de taille (`archlint/film_file_size_test.go`) le refusait — a juste
// titre : une chronique qui ne peut plus grandir cesse d etre tenue, et c est exactement le
// defaut F5 que `TestChroniqueCouvreLaRevisionCourante` a ete ecrit pour fermer. Elle vit donc
// ici, ou elle peut grandir, et `rev.go` ne garde que la regle et la constante.
//
// # CE FICHIER N EST PAS DE LA GRAMMAIRE
//
// Comme `rev.go`, il est EXCLU de l ensemble hache par l empreinte (cf.
// `fichiersHorsGrammaire`) : il DECRIT la grammaire, il n en fait pas partie. Sans cette
// exclusion, ecrire une entree changerait l empreinte, et la branche « la revision a change
// sans que la grammaire bouge » redeviendrait du code mort (revue R1, P2-3).
//
// # LA CHRONIQUE, A PARTIR DU `.11` : UNE ENTREE PAR RANG, ET RIEN QU UNE
//
// LES TROIS DERNIERES ENTREES ONT ETE REECRITES LE 2026-09-16 (revue de jalon M1, RONDE 2,
// constat F5). Elles etaient EMPILEES et toutes trois annoncaient « `.11` -> `.12` », suivies de
// deux lignes « FUSION ... au rang suivant » qui racontaient une renumerotation que l integration
// n a jamais faite : la chronique s arretait donc a `.12` pendant que la constante valait `.14`,
// et les changements de COMPORTEMENT portes par `.13` et `.14` n avaient AUCUNE entree. Relevee
// commit par commit sur l integration (`git log --first-parent`), la suite reelle est celle-ci —
// un lot, un rang, dans l ordre ou les merges sont tombes.
//
// LES RANGS ANCIENS VIVENT DANS LES ARCHIVES : `.12` a `.28` dans `rev_chronique_archive.go`,
// `.29` a `.42` dans `rev_chronique_archive_2.go`, `grammar-2026-09-18.2` et `.3` dans
// `rev_chronique_archive_3.go`, `grammar-2026-09-20` a `.2` et `grammar-2026-09-21` a `.4` dans
// `rev_chronique_archive_4.go`, `grammar-2026-09-21.5` a `grammar-2026-09-22.6` dans
// `rev_chronique_archive_5.go`, `grammar-2026-09-22.7` a `.12` dans `rev_chronique_archive_6.go`,
// `grammar-2026-09-24` a `grammar-2026-10-02.3` dans `rev_chronique_archive_7.go`,
// `grammar-2026-10-03` a `grammar-2026-10-08` dans `rev_chronique_archive_8.go`, `grammar-2026-10-08.2` a
// `grammar-2026-10-28` dans `rev_chronique_archive_9.go`.
// La chronique se ROTATIONNE quand ce fichier
// atteint 500 lignes ; le geste a ete refait le 2026-09-16 (lot
// 2.5.b, rangs `.21` a `.26`), le 2026-09-18 (lot 5.1.7, rangs `.29` a `.38`, dans une
// SECONDE archive parce que la premiere frolait le meme seuil), le 2026-09-21 (lot 5.9.4,
// rangs `.39` a `.42`, verses dans cette meme seconde archive qui avait la place), puis le
// 2026-09-22 (lot 5.20.1, une CINQUIEME archive), puis le 2026-09-24 (lot M4b, une SIXIEME), puis
// le 2026-10-03 (integration de la vague 1 de la campagne de grammaire, une SEPTIEME), puis le
// 2026-10-06 (lot VA de la campagne, rangs `grammar-2026-09-27` a `.3` verses dans la septieme), puis le
// 2026-10-07 (fusion de `feat/v75` dans le lot des arrets de la vue B, rangs `grammar-2026-10-02` a
// `.3` verses dans la septieme), puis le 2026-10-08 (lot des arrets de la vue B, suite, une
// HUITIEME archive), puis le 2026-11-12 (plan de la marche complete, A2.H, une NEUVIEME).
// C est le
// geste ordinaire que l en-tete des archives annonce, pas un incident. Ce qui suit est la suite
// VIVANTE, a partir du `grammar-2026-11-08`.

// ENTREE `grammar-2026-11-08` (2026-11-08, equipement porte : l identite se lit sur l objet). LE CANAL DE
// L EQUIPEMENT PORTE REND, A LA CREATION DE CHAQUE OBJET ATTACHE, SON IDENTITE : le GlobalID de son tag `eqip`,
// le mot de 32 bits inconditionnel du bloc `object-multiplayer-properties` de son etat par defaut
// ([MPPWord32], relu par [lecteurDIdentite] avec le deserialiseur de production [consumeDefaultStateTI37], a
// `HeaderBit` + [woNewHeaderBits] du record NEW). Aucun bit n est lu autrement : le mot etait lu et jete par la
// marche. Mesure sur 1 448 films : 293 693 objets attaches, 0 sans identifiant, 0 echec de lecture ; 46 505 objets
// actives, 46 478 resolus par le catalogue de l energie des equipements et le manifeste. La creation
// (`CarriedEquipmentRead`) gagne `GlobalID` et `HasGlobalID`, et le rejeu en tire la famille de l objet quelle que
// soit la facon dont le joueur l a obtenu (ramasse, equipement de reapparition, equipement de depart de match) :
// la jointure par le rang de l annonce i48 du meme paquet, qui perdait les deux derniers cas, disparait. Les
// lectures changent de forme (le codec des faits les ecrit avec l identite, `SchemaDesFaits` 18 -> 19) : les faits
// cuits avant se refusent sur cette revision et sur ce numero, par construction.

//
// ENTREE `grammar-2026-11-09` (2026-11-09, lot 8 « actions du film ») : DEUX SORTIES NEUVES, AUCUN BIT LU
// AUTREMENT. (1) La marche des trames rend le JEU D ARMES DESIRE du bipede a chaque changement
// (`MarcheDesTrames.DrawnWeapons`, [canalDuJeuDArmes]) : le crochet d `i42` recoit desormais le slot du
// record (`Observation.DesiredWeaponSetHook`). (2) La lecture de la vue A GARDE les messages
// `damage_aftermath` (genre 0) avec leurs deux premieres references et leur source `R(32)`
// (`lecture.VueA.Actions`, [ScanFilmActions]) : la base 0x200 des domaines 1 et 2 est mesuree a 97 % et
// 100 % de references posees sur un slot bipede vu (512155b9). Les faits d avant ne portent ni l un ni
// l autre : `SchemaDesFaits` monte a 19, et cette revision les refuse.
//
// ENTREE `grammar-2026-11-09.2` (2026-11-09, lot 8 « actions du film », item 3) : la lecture de la vue A
// garde aussi les gestes du joueur, `weapon_reload` (38), `biped_throw_initiate` (39) et
// `biped_melee_initiate` (40), avec leur reference 0 ([genreDAction]) ; AUCUN BIT LU AUTREMENT. Sur
// 512155b9, 766 / 393 / 147 messages, tous poses sous la base 0x200 sur un slot bipede vu. Le format des
// faits ne change pas (le genre y est deja), leur contenu si : cette revision les refuse.
//
// ENTREE `grammar-2026-11-09.3` (2026-11-09, lot 8 « actions du film », item 6) : la visee modale du record
// de tir 36 n est plus lue que sous ses deux drapeaux nuls ([modalAimBitFrom]). Un BIT EST LU AUTREMENT : ces
// deux drapeaux gardent le champ, et sous un drapeau pose les 30 bits lus la sont un autre champ. Mesure sur
// 512155b9, 47535e96, 02eab71d et d297598e contre la visee i21 du tireur dans le meme paquet : drapeaux `00`
// -> 2 384 directions a moins de 1 degre et 3 au-dela de 5 ; `10` -> 0 et 6 342 ; `01` -> 0 et 9. Le format
// des faits ne change pas (`HasAim` y est deja), leur contenu si : cette revision les refuse.
//
// ENTREE `grammar-2026-11-09.4` (2026-11-09, lot 8 « actions du film », accroupi, glissade et saut) : la
// marche des trames rend un canal de plus, les BOUTONS DE CONTROLE ([collecteurDesBoutons],
// `types.ControlInputChange`) : par index de controle, les changements des bits 0 (accroupi et glissade) et 2
// (saut) des drapeaux +0x14 de l entree `kind 0` des vues C fermees, avec le couple analogique du meme bloc,
// et les passages inconnus (silence de plus de 300 ms, fin de marche). AUCUN BIT N EST LU AUTREMENT : le
// collecteur prend les champs que [consumeEntreeControle] lisait deja, au verdict que le canal du tir continu
// recoit. Sur 512155b9 : drapeaux 1 (24 382 entrees), 4 (2 320), 5 (273) sur 374 307. Les faits portent ce
// canal (schema des faits 20) ; cette revision refuse ceux d avant.
//
// ENTREE `grammar-2026-11-10` (2026-11-10, lecture des positions par index de region). LES POSITIONS SONT LUES
// AUX LARGEURS DE LA REGION QUE LE FLUX DESIGNE. LE DECODAGE CHANGE. `FUN_14076e524` lit un index de region
// puis trois axes aux largeurs de la ligne de CET index ; le portage unique ([lireE524Sur]) appliquait a tout
// index la ligne de la region jouee. Il lit desormais la table par index de la carte
// ([profile.MapQuantEntry.Regions], posee par [ProfilDeBalayage.PoserLesRegionsDeLaCarte]) : un index sans
// ligne lit zero bit par axe et se compte ([Observation.IndexSansLigne]) ; une entree sans table garde la lecture
// d avant. Trois sites rejoignent le portage unique et quittent les exceptions datees : flock-position (ti=21
// i16), flock-destination (ti=21 i2 a i11) et world-object i0, branche precHigh = 0 ; seule la branche precHigh = 1
// de world-object i0 reste en exception. Les positions des messages de la vue A (genres 5 et 6, niveaux 0xf et
// 0xc) lisent la meme table, et la position d une detonation se dequantifie dans la region lue. Mesure sur le
// corpus (127 films lus, catalogue regenere) : paquets delta fermes HI_1_13_0 97,60 % -> 99,42 %, HI_1_11_0
// 96,07 % -> 98,29 %, HI_1_10_0 95,41 % -> 95,46 %, HI_1_12_0 inchange ; le desaccord de lecture contre le temoin
// `ti=40` composant 0 disparait (12 087 paquets). Les rejeux et les faits cuits avant se refusent sur cette
// revision : la recuisson est une decision de l utilisateur.

//
// ENTREE `grammar-2026-11-10.2` (2026-11-10, type d une entite lie a son eid complet). LE TYPE D UNE ENTITE EST
// LIE A SON EID COMPLET, SLOT ET GENERATION. LE DECODAGE CHANGE. La garde de delta du jeu (`FUN_1406cbaa0` cas 3,
// `FUN_1406caad8`) compare `*(uint *)(slot * 200 + t)` a l eid entier et ne lit aucun bit de corps quand ils
// different ; la boucle de records de la vue B ne testait que « slot lie » ([rejetDeVue]). Elle consulte
// desormais [World.ArchetypeForEID] : une liaison a generation connue (NEW lu, inference) ne repond qu a son eid,
// une liaison de generation inconnue (image-cle, table de datums) repond a toute generation de son slot, et le repli
// d anticipation ([World.LierParRepliDAnticipation]) traite un slot lie sous une autre generation comme un eid non
// lie. Aucun type n est devine : un delta d une generation dont la creation n a pas ete lue sort de la vue B par
// rejet hors datum, comme chez le jeu. Mesure sur 38 films (30 recents, 8 anciens) : aucun compte de paquets fermes
// ne bouge, la garde se declenche 1 090 fois (marches d essai comprises) ; sur la mini-bobine de 000d5950 des
// records lus sous un type perime ne se lisent plus. Les rejeux et les faits cuits avant se refusent sur cette
// revision : la recuisson est une decision de l utilisateur.

//
// ENTREE `grammar-2026-11-10.3` (2026-11-10, `biped-spartan-ability`, tag 3). LA PORTE DU CORPS PORTE SUR LES 6 BITS
// LUS DANS LE FLUX. LE DECODAGE CHANGE. `FUN_142f262d4` met `dst[2]` a zero en tete, puis `FUN_14297ea84` y range les 6
// bits qu elle lit : le test `dst[2] & 1` porte sur ces bits, et la branche qu il garde est atteignable. Le lecteur
// ([consumeSpartanAbilityTag3]) lit la suite du jeu : a ; si a, flags = R(6) ; si flags & 1, c = R(1), puis la position
// de `FUN_14076e494` (c nul) ou la reference de categorie 0 de `FUN_1406d3140` (13 bits de valeur et 2 de queue, soit 15
// bits) suivie, sous flags & 0x10, du corps de `FUN_142f04664` (c = 1) ; puis b = R(1) et, si b, la seconde position.
// Mesure sur 38 films (30 recents, 8 anciens) : aucun film ne ferme moins de paquets ; HI_1_13_0 98,79 % -> 98,90 %,
// HI_1_12_0 97,70 % -> 97,75 %, et les quatre builds anciens gagnent de 30 a 159 paquets. Les rejeux et les faits cuits
// avant se refusent sur cette revision : la recuisson est une decision de l utilisateur.

//
// ENTREE `grammar-2026-11-12` (2026-11-12, la classe de la vue A vient de la seule table des genres ; trois charges
// de la vue A). LE DECODAGE CHANGE. La classe d un film (EGALE, PREFIXE, ILLISIBLE) se decidait sous la version
// majeure que l executable lu joue (0x29, `FUN_1428e219c`) : un film de table egale sous une autre majeure, ceux
// de HI_1_12_0 (0x28), etait classe PREFIXE, si bien que la fin de sa vue A n etait acceptee que si la marche
// depuis ce bit fermait le paquet ; sinon la marche retombait sur une localisation fausse, perdait les creations
// du paquet, et des rejets hors datum suivaient en cascade. La garde decidait de ce que le jeu joue, pas de ce que
// l ecrivain du film a ecrit ; la decision du 2026-10-06 la posait sur ce principe, sans mesure d un effet sur la
// fermeture (elle avait fait passer le gain de bcb6d393 de +1 239 a +599). La classe ne depend plus que de la table
// declaree ([classeDesGenres]) : [classeSousLaMajeure] et [versionMajeureJouee] sont supprimees. La table des huit
// films HI_1_12_0 de la mesure est identique a la native, genre par genre (123 genres) ; aucun film d une autre
// majeure ne change de classe (les tables des majeures 0x25 a 0x27 et du HI_1_11_0, 122 genres, ne sont pas egales
// a la native). Trois charges de la vue A, de disposition MESUREE contre le temoin et non relue dans le jeu, sont
// portees ([chargeChocDeMelee] genre 12, 112 bits ; [chargeEffetSurObjet] genre 14, 53 bits ;
// [chargeCollisionDObjet] genre 106, 82 bits, `vue_a_charges_mesurees.go`) : les douze paquets de huit films
// HI_1_12_0 que la vue A arretait sur l un d eux se lisent jusqu a leur terminateur. Mesure sous carte, 38 films
// (30 recents, 8 anciens) : paquets fermes HI_1_12_0 220 599 -> 225 278 (97,75 % -> 99,83 %), dont 4 672 pour la
// classe et 7 pour les charges ; HI_1_13_0 822 612 -> 822 680, HI_1_11_0 +5, HI_1_10_0 +3, HI_1_9_0 +1, HI_1_8_0
// inchange ; fermetures fausses (fermes chez nous, position differente du temoin) 57 -> 1 sur les huit films
// HI_1_12_0 et 37 -> 4 sur les dix temoins. Trois films baissent : 6ceaf3b8 de 6, 972cdbc6 et aa00a8cd de 1, des
// paquets que leur fermeture fausse faisait compter fermes ; ils s arretent desormais sur l etat de creation d un
// archetype que le decodeur ne porte pas (ti=13, 47, 10). Les rejeux et les faits cuits avant se refusent sur cette
// revision : la recuisson est une decision de l utilisateur.

//
// ENTREE `grammar-2026-11-12.2` (2026-11-12, la table d entites d une image-cle se retrouve par les invariants de ses en-tetes). LE
// DECODAGE CHANGE. Le jeu lit la table d entites du morceau par `FUN_142e2bfd0` : une entree par emplacement, dans l ordre des
// emplacements, vides compris, dont l en-tete de 108 bits (eid, type, poignee, drapeaux, octet) donne l eid COMPLET et le type que la
// garde de delta de `FUN_1406cbaa0` compare. Le decodeur la retrouvait en cherchant, a chaque bit, un mot `[eid][type]` aux gardes de
// la marche d ancres (generation non nulle, type sous 50) et en gardant la plus longue suite croissante d emplacements : les entites de
// generation 0, ecartees par la garde, manquaient (309 sur 337), un mot pris dans les donnees d une autre entite donnait un faux type
// (13) et 276 liaisons n avaient pas d entree. La recherche est desormais celle des invariants de l en-tete entier ([EntetesDeTable]) :
// emplacement sous 8192, type sous 64, octet sans ses trois bits de poids fort, drapeaux 0 (aucune poignee, n et m nuls) ou 1 et 3 (n
// au plus 256), emplacements strictement croissants ; une premiere passe en generation non nulle, une seconde pour la generation 0 entre
// deux entrees reconnues. Les donnees de creation et d etat des entrees ne se lisent pas. La liaison que la table pose porte
// desormais son eid complet ([World.BindEntreeDeTable]) : elle ne repond qu a cet eid ([World.ArchetypeForEID]), et remplace une
// liaison de la chaine d ancres ou d un NEW qui dit autre chose ; les liaisons de generation inconnue (chaine d ancres, joker,
// anticipation) sont inchangees. La borne de n remplace la taille de creation par type du decodeur tiers, propre a HI_1_12_0 et
// HI_1_13_0 (quatre octets de moins pour sept types jusqu a HI_1_11_0) : sans elle la recherche perdait des entrees sur les builds
// anciens. Mesure contre la table du decodeur tiers (5 films, 102 157 entrees) : 102 155 justes, 2 manquees, 0 fausse ; entrees
// absentes a l ouverture d un morceau 313 -> 0, au faux type 13 -> 0, paquets de mise a jour visant une entite absente 5 743 -> 0 et
// une entite au faux type 1 310 -> 0 (217 431 paquets). Mesure sous carte, 38 films : paquets fermes HI_1_13_0 98,91 % -> 99,85 %,
// HI_1_12_0 99,83 % -> 99,95 %, HI_1_11_0 98,37 % -> 99,85 %, HI_1_10_0 95,72 % -> 96,56 %, HI_1_9_0 92,66 % -> 98,81 %, HI_1_8_0
// 69,71 % -> 73,43 % ; aucun film ne baisse ; fermetures fausses des dix temoins 4 -> 3. La generation connue ne change aucun
// verdict de paquet sur ces films (meme fermeture que la liaison de generation inconnue). `DatumAmbiguous` change de sens : il compte les
// emplacements dont un en-tete valide a ete ecarte par la croissance des emplacements (6 000 a 9 600 par film avec la recherche d avant,
// 200 a 300 avec celle-ci). Les rejeux et les faits cuits avant se refusent sur cette revision : la recuisson est une decision de
// l utilisateur.

//
// ENTREE `grammar-2026-11-12.3` (2026-11-12, infos de match lues dans `chunk_00`). LA LECTURE DE L IDENTITE RENDU DE NOUVEAUX CHAMPS ;
// AUCUN BIT DEJA LU NE CHANGE D INTERPRETATION. Le corps de `chunk_00` porte la variante de partie en Bond CompactBinary : la marche
// du corps ne lisait que trois de ses champs ([lireLaVarianteDePartie]). Une lecture par chemins ([lecteurDuCorps.valeurBond], un
// message Bond parcouru de bout en bout, les valeurs hors chemin enjambees par leur longueur) rend desormais le nom et la description
// (la premiere langue de la table de chaines de la variante, trouvee par son decalage), le score de victoire, la duree, le delai de
// reapparition, la prolongation et la derniere chance, la dotation du premier chargement et les options ([lireLesInfosDeMatch]) ; les
// deux blocs de 16 octets qui ferment la section d identification sont l identifiant d asset et l identifiant de version de la
// variante de carte, et l heure de debut est celle d avant. Un champ que le film n ecrit pas reste absent. Disposition des chemins
// mesuree contre le decodeur tiers, sans cas particulier par build. Mesure sur les 2 123 films du cache : 2 118 identites lues, la
// variante lue sur les 2 118 (HI_1_4_1 a HI_1_13_0), les cinq autres sans section d identification ; accord avec le decodeur tiers sur
// chaque champ des 1 791 films qu il lit (un seul ecart : le nom et la description d un film dont la table de chaines n ecrit qu une
// langue) ; identifiant de carte egal a celui du registre des matchs sur 1 457 films sur 1 457. La section 2 des faits porte ces champs
// (`replay.SchemaDesFaits` 20) : les faits cuits avant se refusent sur ce numero et sur cette revision, la recuisson est une decision
// de l utilisateur. Le document de rejeu ne change pas.

//
// ENTREE `grammar-2026-11-12.4` (2026-11-12, la creation d un record NEW et les charges de la vue A se lisent selon le build ; la
// marche de la vue B ne s arrete plus sur une porte a 0). LE DECODAGE CHANGE. Un record NEW lisait toujours la porte de composants
// puis le masque ([lireLaPorteEtLeMasque]) ; `FUN_1408f1aa4` saute la boucle de composants, masque compris, sous une porte a 0, et
// ne lit pas de porte pour un archetype dont le masque de creation est vide (`vtable[0x30]`, `FUN_1408f2130` : ti=7, 13, 14, 20, 23,
// 28, 29, 46, 47, 49). Une creation de ti=10 sans etat initial (42 bits chez le decodeur tiers) se lisait sur 122, la marche de la
// vue B s arretait trois records plus loin, et la vue C etait lue au mauvais endroit : 35 paquets que v1.0.1 lisait juste ne l etaient
// plus sur cinq films HI_1_12_0 (11, 1, 8, 14 et 1), la fin de leur vue A etant pourtant le debut de leur vue B. L etat de creation de
// ti=13 lit la charge de ses etiquettes ([consumeDefaultStateTI13Creation]) ; les trois charges de la vue A de disposition mesuree
// (genres 12, 14 et 106) ne se lisent que sur un film dont le build les etablit ([chargeDuGenre], [grammaireDeLaVueA.chargesMesurees]) :
// appliquees a HI_1_10_0 et HI_1_9_0 elles lisaient les messages suivants (85, 82, 5, 6, 104) a un mauvais alignement, dont huit
// poussees fausses sur `084a804d` (reference 0 absente). Les trois dispositions viennent du profil du build ([profile.EcritureDuBuild],
// `profile-2026-11-12.2`) : HI_1_11_0, HI_1_12_0 et HI_1_13_0 ; un autre build garde la lecture d avant la porte et la vue A s arrete sur
// le message d un des trois genres, comme avant `grammar-2026-11-12`. Mesure sous carte, 223 films du parc : paquets fermes HI_1_11_0
// 99,498 % -> 99,699 % (38 films), HI_1_12_0 99,917 % -> 99,942 % (96), HI_1_13_0 99,955 % -> 99,985 % (53), les sept pertes etant des
// fermetures fausses (debut de vue B different de celui du decodeur tiers, de 43 bits sur HI_1_12_0 et de plus de 3 600 sur HI_1_11_0) ; HI_1_8_0 et HI_1_4_1 inchanges ; HI_1_10_0
// 96,084 % -> 96,081 % et HI_1_9_0 98,809 % -> 98,803 % : vingt paquets (19 et 1) que la lecture des charges mesurees fermait par la
// fin de leur vue A et que la vue A arretee ne ferme pas, comme v1.0.1. Les cinq films dont v1.0.1 lisait des paquets que v1.2.4 ne lisait
// plus n en perdent plus aucun (35 -> 0), et les sept fermetures fausses de v1.0.1 ne reviennent pas. Les rejeux et les faits cuits
// avant se refusent sur cette revision : la recuisson est une decision de l utilisateur.

// ENTREE `grammar-2026-11-13` (2026-11-13, les passes bit a bit ne tournent plus que derriere la marche des trames). LE DECODAGE
// CHANGE pour deux lectures, et pour elles seules. Jusqu ici, sept passes cherchaient leurs records a chaque bit de chaque paquet
// delta, que la marche l ait lu ou non : creations et pistes des objets du monde, ancrage bipede, visee seule, positions de vehicule,
// creations de bipede, lancers de grenade. Chacune prend desormais les records que la marche a lus, a leur en-tete, par son lecteur
// de toujours, et ne cherche plus que la ou la fermeture de la trame ne prouve pas, pour un slot que la marche n y a pas lu
// ([rendParLAncrage], [finSelonLesTrames]) ; un film sans registre garde la passe entiere. En cuisson, la marche ferme presque toutes
// les trames (26 438 sur 26 439 et, au pire de dix temoins, 40 652 sur 41 019). CE QUI CHANGE : la VISEE SEULE ([ScanBipedAimOnly]) ne
// rend plus une lecture de la passe hors de tout record d une trame fermee — 31 a 281 lectures de moins par film sur dix films de
// l equivalence, toutes sur un slot que la marche n a pas lu dans la trame, la moitie a plus de 90 degres d elevation ; les POSITIONS
// DE VEHICULE ([ScanVehiclePositions]) gagnent les records que la marche lit et que l ancrage manquait, et perdent ses lectures de
// hasard — meme nombre de vehicules sur dix films, 1 a 302 echantillons de plus par film a 1 cm de mediane du trajet deja connu
// (42 cm au plus), 0 ou 1 de moins, echantillons hors de l emprise de la carte 9 -> 0 et 3 -> 0. CE QUI NE CHANGE PAS : creations et
// pistes du monde, ancrage et positions bipedes, creations de bipede, lancers de grenade, motifs de xuid ([source.ChercherMotifs64]),
// table d entites d une image-cle lue une fois par contexte — documents identiques a l octet sur dix temoins et, hors vehicules et
// visee, sur les vingt films de l equivalence. Le canal des lectures bipedes ne juge plus un record pendant la marche : il le porte a
// un journal rejoue a la cloture sous les generations vivantes du film, memes gardes dans le meme ordre (`journal_des_bipedes.go`).
// Les compteurs des passes changent de sens : une ancre de creation de bipede est un record lu, plus un en-tete de hasard (879 ancres
// pour 105 creations -> 105). Duree du decodage seul sur dix temoins : mediane 7,4 s -> 2,5 s, pire 31,8 s -> 7,5 s. Les rejeux et
// les faits cuits avant se refusent sur cette revision : la recuisson est une decision de l utilisateur.
//
//
// ENTREE `grammar-2026-11-13.2` (2026-11-13, port : les deux branches de la grammaire reunies). Le port
// reunit les deux branches de la grammaire (l amont a `grammar-2026-11-12.4`, nous a `grammar-2026-11-09.4`)
// dans cette revision unique, dont la chronique garde les ENTREES des deux series. AUCUN BIT LU N EST NOUVEAU
// par rapport a l une ou l autre des branches : le contenu des faits porte les deux listes du port
// (`drawnWeapons`, `damages`, `killCauses`, `actions`, `stances` de la commande, `ammoReads`) et le schema
// des faits monte (22 -> 23). Les rejeux et les faits cuits avant se refusent sur cette revision : la
// recuisson est une decision de l utilisateur.
//
//
// ENTREE `grammar-2026-12-01` (2026-12-01, LOCAL-CHANGE Installation 08 : pings, grappin vers un objet, records
// de tir apres la tete de la liste). LA SORTIE CHANGE par trois lectures, que `grammar-2026-11-13.2` portait deja
// dans le code sans que la revision monte (l empreinte avait ete recopiee) :
//   - LES PINGS (`60f38a4d`, `3d5c21b5`) : le message `PlayerCalloutRequest` (genre 120) de la vue A, lu jusqu ici
//     pour rester aligne puis jete, est publie tel que lu ([types.PlayerCallout], `vue_a_pings.go`) ; et un ping
//     se lit aussi dans ses evenements de jeu (genre 82 : la ligne du fil qui nomme le pingeur et le lieu, et le
//     marqueur qui porte le point vise, `pings.go`). Le document cuit monte aux schemas 132 puis 133.
//   - LE GRAPPIN VERS UN OBJET (`afcb512e`) : le prefixe du corps d une lecture de grappin porte soit la position
//     de l ancre, soit une reference d objet ; avec une reference, [types.GrappleRead] rend `HasTarget`,
//     `TargetSlot` et `TargetGen` au lieu de quanta de position (`components_biped_anchor.go`,
//     `grapple_state.go`, mesure sur `2b58d3c0`). Les faits montent (`REPLAYINPUTS31`).
//   - LES RECORDS DE TIR APRES LA TETE (`56a9ed73`) : les records de tir qui suivent la tete de la liste des
//     messages sont lus (`fire_events.go`, `fire_events_liste_test.go`) ; ils etaient perdus. Aucun schema n a
//     monte avec ce changement : c est cette revision qui refuse les faits cuits avant lui.
// AUCUN AUTRE BIT LU NE CHANGE. L empreinte figee a ce rang prend aussi le decoupage de `lecture/paquet.go`
// (plafond de 500 lignes) : les types des pings et des evenements courts passent tels quels dans
// `lecture/paquet_pings.go`, sans aucune ligne de code changee. Les rejeux et les faits cuits avant se refusent
// sur cette revision : la recuisson est une decision de l utilisateur.
//
//
// ENTREE `grammar-2026-12-01.2` (2026-12-01, LOCAL-CHANGE Installation 08 : le modificateur de rapport de chaque
// degat). LA SORTIE CHANGE par une lecture : `damage_aftermath` (`chargeDegatsApres`, `vue_a_charges.go`) GARDE le
// modificateur de rapport de degat qu il sautait (`FUN_1406d310c(10)`, l enum a dix valeurs du dead-state), range
// dans les quatre bits hauts de `lecture.MessageDAction.Drapeaux` et publie en `types.FilmActionMessage.Modifier`
// / `HasModifier` (valeurs 0 a 9 seules). AUCUN BIT LU NE CHANGE : la meme largeur etait lue et jetee. Le schema
// des faits monte (25 -> 26) et le document cuit (141 -> 142, `damages[].category`). Les rejeux et les faits cuits
// avant se refusent sur cette revision : la recuisson est une decision de l utilisateur.
//
//
// ENTREE `grammar-2026-12-05` (2026-12-05, LOCAL-CHANGE Installation 08 : genre 30 and object pushes). LA SORTIE
// CHANGE par deux lectures : `biped_equipment_activation` (genre 30) has its payload reader
// (`chargeActivationDEquipement`, `vue_a_charge_activation.go`, ported from 0x142f16ad8 with the widths the
// Library read, film-format research): the rest of the tick's view-A list is no longer dropped after it (it still
// stops on mode 3 with the +0x20 flag set, its cold path unread). And every 105 with no 104 after it is kept as
// an object push ([ObjectKnockback], `poussees.go`). Le schema des faits monte (26 -> 27) et le document
// cuit (145 -> 146, `objectKnockbacks`). Les rejeux et les faits cuits avant se refusent sur cette revision.
//
// ENTREE `grammar-2026-12-05.2` (2026-12-05, LOCAL-CHANGE Installation 08 : genre 30 enum 3 target). LA SORTIE
// CHANGE : `biped_equipment_activation` with enum 3 and its +0x20 bit set reads its target (cold path 0x14234fdf6:
// the 2-bit kind and its category-1 or category-2 handle as `consume140c9e990`, then the +0x2C vector as
// `consume140c9e738` with record state 1; the Library's film-format research), so the view-A list no longer stops
// there. Les rejeux et les faits cuits avant se refusent sur cette revision.
//
// ENTREE `grammar-2026-12-05.3` (2026-12-05, LOCAL-CHANGE Installation 08 : the vitality of records without
// position). LA SORTIE CHANGE : the walk keeps the i4/i5 of biped delta records that carry no i0
// ([canalDesLecturesBipedes.noterLaVitalite], `vitales_sans_position.go`, [ScanBipedVitalsOnly]); it read them
// for their aim and dropped them. The game sends i0 only when the biped moved by more than 1e-4 (gather
// 0x142f0b490, gate 0x142f0b767..7a7; Library film-format research), so a player standing still sends his shield
// there (eb7f2f94 slot 512: the recharge's q 58 to q 64). No bit is read otherwise. Le schema des faits monte
// (27 -> 28) ; les faits cuits avant se refusent sur cette revision.
//
// ENTREE `grammar-2026-12-05.4` (2026-12-05, LOCAL-CHANGE Installation 08 : aims and vitality of records without
// position, round 2). LA SORTIE CHANGE : [canalDesLecturesBipedes.noterLaVisee] reads the aim of a walk-read
// record without i0 through any component the walk ported before i21 (it refused any i6..i20, e.g. the i10
// parent state written at boarding): 000d5950 mini reel 385 -> 392 aims. The bit scan behind the walk keeps the
// i4/i5 it crosses before an aim it accepts ([aimOnlyCursorToI21], [ScanBipedVitalsOnly]): the same gate as the
// aim; a record without i21 behind the walk stays unread (unconditional relaxation refuted,
// equipment_recovery.go). Les rejeux et les faits cuits avant se refusent sur cette revision.
//
// ENTREE `grammar-2026-12-12` (2026-12-12, LOCAL-CHANGE infinite-theater-3d : hit region). LA SORTIE CHANGE :
// `damage_aftermath` keeps its R(4) `FUN_1407f1f24` ([chargeDegatsApres]), the hit part (the victim model's
// runtime damage part of the hit node + 1, 0 for no node), on [lecture.MessageDAction.PartieTouchee] and
// `FilmActionMessage.HitPart`. No bit read changes: the same width was read and skipped.
//
// ENTREE `grammar-2026-12-18` (2026-12-18, LOCAL-CHANGE infinite-theater-3d : batch/decoder-158).
// THE OUTPUT CHANGES by five reads, bundled into one rank because batch/decoder-158 bumped
// SchemaVersion to 158 without bumping this constant:
//   - View-A genre 13 (motor_system_interruption) now has a reader (chargeInterruptionMoteur): a
//     tick carrying it no longer loses every later view-A message. Values are kept on
//     br.interruptionMoteurLue, not yet exported.
//   - View-A genre 93 (activate_spartan_ability) now has a reader (chargeDuGenre, slot/direction
//     forms; slot 2's target sub-struct is refused, unknown form): same effect, a tick carrying it
//     keeps reading. Values are kept on br.activationSpartanLue, not yet exported.
//   - View-A genre 117 (EquipmentTranslocatorTeleportEffects) is now read inside the message list
//     (chargeTeleportationDuTranslocateur) instead of stopping the tick, AND a mid-tick occurrence
//     (rank > 1 in the tick) is now published to FluxVueA.Translocations / types.TranslocatorTeleport
//     (canalDesTeleportations.Tete), deduplicated against the head-of-tick scan by the same rank
//     check.
//   - Genre 36 (action_weapon_fire) hit kind: majors 37-39 (HI_1_8_0 to HI_1_10_0) do not write the
//     3-bit hit kind field (GrammaireBalayage.HitKindAbsent, keyed on major version); reading it
//     unconditionally misaligned every later field of the tick on those builds (1,823 hits misread
//     on two measured films).
//   - Genre 36 fire tail: major 37 (HI_1_8_0) also omits the whole position tail
//     (GrammaireBalayage.FireTailAbsent); with both gates the one stored major-37 film reads 20,898
//     of 20,962 ticks to their end marker with zero desync.
//   - A film's per-genre version table (chunk_00+0xCB208) no longer refuses the whole view A when
//     one entry differs from native (classeDesGenres): only an empty or too-long table stays
//     unreadable. A registered old form (genre 36 at the version HI_1_8_0 declares) is read at that
//     form; any other differing entry becomes that film's exception (genresExceptions), and
//     chargeDuGenre reads no charge for it, stopping the tick there instead of refusing the film.
//     FireTailAbsent is now keyed on the film's own declared version of genre 36 (fireTailAbsent
//     reads the table), not the major-version test.
// Reading further into a tick that previously stopped at genre 13, 93 or an old-build exception can
// surface later messages of that same tick (fire, translocation, damage) that a shorter read lost;
// this is a genuine output change for any consumer of FluxVueA, not only the two reads exported
// directly. `killsource.Rev` hashes this constant's VALUE and is bumped in the same batch
// (killsource/rev_chronique.go, killsource-2026-12-18) because it consumes weapon-fire and hit
// records. `objectives.Rev` is left at a constant revision (objectives/rev.go, COMPLEMENT DU
// 2026-12-18): the objectives package's production imports never reach genres 13, 93, 117 or 36 (no
// file under internal/facts/objectives imports grammar symbols outside its own rev machinery), so
// its output is unchanged by construction. `replay.SchemaVersion` is unchanged here: it already
// moved to 158 earlier on this branch for the ground-weapon-pad and overshield fixes
// (838846531, 3f78c09bc), and the published layer-revision hash (which this bump changes) is what
// keys cached documents apart, not a second schema bump.
//
// ENTREE `grammar-2026-12-18.2` (2026-12-18, LOCAL-CHANGE infinite-theater-3d: round clock
// production scanner). THE OUTPUT CHANGES: `signaux.ScanRoundClock` (new file, roundclock.go) is
// the first production reader of the game engine entity's own record — the archetype 0/2 entity
// that replicates game-engine-round-timer-component (i5) and
// game-engine-sudden-death-time-left-component (i6). It was previously read only by the full
// archetype walk (`vitality.go` decodeGameEngineRoundTimer, consumed by capture.go but published
// nowhere) and by the Library's own `cmd/libtool/filmclock.go`, never by a production walk
// (`traverse.go`'s full walk runs only for killsource and tests). The new file anchors the SAME
// header grammar as the statborg entity record ([matchRecordHeader], [statIDBits], [statGenValue])
// because the game engine entity's generation is CONFIRMED 1 in every stored film, then decodes
// only i5/i6 and skips every other index's known width (i0..i4, i7, i8) to keep the cursor
// aligned. No existing reader's bits move; this is new production coverage of bits the grammar
// could already decode (vitality.go), not a changed decode of bits already published, so
// `facts.Rev` (killsource) and `objectives.Rev` are left unmoved: neither package's production
// imports reach this new file. `replay.SchemaVersion` is unchanged (already 159 on this branch,
// cf. document_round_clock.go): `replay.AttachRoundClock` (build_round_clock.go) is the first
// caller that turns these records into the document's RoundClock layer, wired into
// `BuildFromFilmAvecFaits`.

// ENTREE `grammar-2026-12-22` (2026-12-22, LOCAL-CHANGE infinite-theater-3d, control-spans). THE OUTPUT
// CHANGES: a control input change (`types.ControlInputChange`) also carries bit 3 of the control entry's
// flags +0x14, raw (`types.ControlFlag3`), and the main trigger bit of the first hand in the entry's
// action block (`Trigger`), and a change of either alone is a change. Both were already read by
// [consumeEntreeControle] and dropped; no bit is read differently. A fire
// event carries flag `i`, the bit after its weapon ([FireEvent.SecondBarrel]), read and dropped until now.

// ENTREE `grammar-2026-12-24` (2026-12-24, LOCAL-CHANGE infinite-theater-3d, fix/overtime-slot-names). THE
// OUTPUT CHANGES: a statborg record that lists component i57 (`statborg-entry-index-and-type-component`)
// carries it as `Comps[57]` = {film index, team}, read after walking i0..i56 at their real widths
// (signaux/statborg_entree.go), instead of an i0-type reading of its bits; a record listing i57 alone, or a
// dense record the i0-type reading refuses, is kept as an entry-only record. No other component is read
// differently. `objectives.Rev` rises with it (slotidentity_entries.go names slots from it).

// ENTREE `grammar-2026-12-24.2` (2026-12-24, LOCAL-CHANGE infinite-theater-3d, fix/ping-feed-lines). THE
// OUTPUT CHANGES: the ping feed lines are named by the game's string table (pings.go). `fa73402f`, read
// until now as the location line, is "Enemy at %s" (one enemy) and now publishes `Enemy`; `34078605` is
// "%i Enemies at %s", its sub-type 4 slot the count ([EnemiesOfPingLine]). `5752b16e`, the location line
// (event type 400, sub-type 1 the pinger, sub-type 3 the place, CONFIRMED on f5454b2a), is accepted as a
// location ping, refused before. The no-place variants (`8c756e20`, `52c8978a`) stay refused. No bit is
// read differently.