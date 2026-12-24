package replay

// tracks_plein_debit.go — LA VIE AU DEBIT DU FILM : chaque position et chaque visee que le film
// replique pour une vie, a SON instant, a cote des points de la grille de frames.
//
// # POURQUOI A COTE ET PAS A LA PLACE DES POINTS
//
// `Track.Points` garde UN echantillon par frame (le premier observe, cf. `decimateTracks`) : c est
// l axe sur lequel tous les evenements du document sont indexes et que le rejeu 2D interpole. Le
// film, lui, replique la position et la visee a chaque tick serveur (60 ou 30 par seconde selon le
// film), a l instant du paquet. La 3D a besoin de ce debit : une visee interpolee entre deux
// echantillons distants de 100 ms, pris a un decalage inconnu dans leur frame, est en retard et
// fausse des que le joueur tourne. `FullRate` publie donc TOUT ce que la vie porte, sans rien
// reechantillonner : les positions a leurs instants, les visees aux leurs (la visee n arrive pas
// sur chaque record de position).
//
// # L ENCODAGE : DES COLONNES DIFFERENTIELLES D ENTIERS
//
// Un objet par echantillon couterait les noms de champ a chaque ligne, sur des centaines de
// milliers d echantillons. Chaque grandeur est donc une colonne, et chaque colonne est
// DIFFERENTIELLE : sa premiere valeur est absolue, chacune des suivantes est l ecart a la
// precedente. Le lecteur reconstruit par somme cumulee, sans perte : les valeurs sont des
// entiers, aucune erreur ne s accumule.
//
//	t, aimT  instants en MILLISECONDES depuis l ORIGINE DE LA GRILLE, celle de `Point.T` (tronques,
//	         cf. `fullRateTimeUnitUS`) : l image fractionnaire d un echantillon vaut
//	         t / frameIntervalMs, et sa partie entiere est EXACTEMENT l index de frame que la
//	         decimation lui donne (le pas de grille est un multiple de la milliseconde, donc les deux
//	         divisions entieres s emboitent).
//	x, y, z  centiemes d unite monde, entiers : les memes valeurs que `Point.X/Y/Z` (arrondi au
//	         centieme), donc rien de plus fin ni de plus grossier que le contrat existant.
//	h, p     QUANTA BRUTS du composant i21 : cap sur 12 bits (degres = (h + 0,5) * 360 / 4096),
//	         elevation sur 11 bits (degres = (p + 0,5) * 360 / 2048 - 180). C est la precision
//	         reelle du film ; l arrondi au dixieme de degre de `Point.H` fusionne des quanta voisins.
//	         Le cap n est pas replie au tour : un passage 4095 -> 0 s ecrit -4095, et le lecteur
//	         reconstruit le quantum exact.
//	gaps     les INDICES (dans t, x, y, z) des echantillons qu une LACUNE precede : la meme regle
//	         que `Point.G` (silence de replication de plus de `lifeGapUS` DANS une vie). Le lecteur
//	         tient la position jusqu a eux, il n interpole pas au travers.

import (
	"math"

	"github.com/JGtm/halo-infinite-film-decoder/internal/grammar"
)

// fullRateTimeUnitUS est l unite de temps des colonnes `t` et `aimT`, en microsecondes.
//
// LA MILLISECONDE : seize fois plus fine que l ecart le plus court entre deux ticks (16,3 ms a
// 60 Hz), et un diviseur du pas de grille, ce qui rend la conversion vers l image fractionnaire
// exacte. Le microseconde du paquet est une horloge murale gigotee autour du tick : ses trois
// derniers chiffres ne servent ni au rendu ni a l analyse, et ils pesaient. Mesure sur 512155b9 :
// 1,86 Mo gzip a 0,1 ms contre 1,64 Mo a 1 ms, pour un document qui en fait 0,83 sans plein debit.
const fullRateTimeUnitUS = 1000

// FullRateTrack porte, pour UNE vie, tous les echantillons que le film replique (cf. l en-tete).
//
// Les colonnes t, x, y, z ont la meme longueur ; aimT, h, p aussi, et sont absentes quand la vie
// ne porte aucune visee repliquee ; stickT, sx, sy aussi (le stick de deplacement de la commande,
// stick_de_deplacement.go), absentes quand la commande de la vie n est pas lue.
type FullRateTrack struct {
	T      []int64 `json:"t"`
	X      []int32 `json:"x"`
	Y      []int32 `json:"y"`
	Z      []int32 `json:"z"`
	Gaps   []int   `json:"gaps,omitempty"`
	AimT   []int64 `json:"aimT,omitempty"`
	H      []int32 `json:"h,omitempty"`
	P      []int32 `json:"p,omitempty"`
	StickT []int64 `json:"stickT,omitempty"`
	SX     []int32 `json:"sx,omitempty"`
	SY     []int32 `json:"sy,omitempty"`
	// LOCAL-CHANGE (infinite-theater-3d, schema 148): EVERY vitality record of the life, with or
	// without a position (a seated biped sends none; tracks_vitales_seules.go), in stream order. vitT is
	// differential like t; the others are ABSOLUTE, one per record, -1 where the record does not carry
	// the component: sq the shield's raw i5 quantum (fraction = min(q, 64) / 64, q > 64 overshield),
	// rc its +0x66 recharging flag (0/1), dl its +0x64 recharge-delay countdown (60 Hz ticks), hp the
	// body's health fraction (i4) in thousandths.
	VitT []int64 `json:"vitT,omitempty"`
	SQ   []int32 `json:"sq,omitempty"`
	RC   []int32 `json:"rc,omitempty"`
	DL   []int32 `json:"dl,omitempty"`
	HP   []int32 `json:"hp,omitempty"`
	// LOCAL-CHANGE (infinite-theater-3d, schema 162): the body's own velocity (i1), at the instant of each
	// position record that carries it, in thousandths of a world unit per second, differential like x, y, z.
	// A position is a cell of the map's grid (0.0155 u on Live Fire: 0.93 u/s from one tick to the next);
	// this is the game's value to about 0.02 u/s at a run, so it says how the body moves between cells.
	VelT []int64 `json:"velT,omitempty"`
	VX   []int32 `json:"vx,omitempty"`
	VY   []int32 `json:"vy,omitempty"`
	VZ   []int32 `json:"vz,omitempty"`
}

// pleinDebit accumule les echantillons d une vie et en tient les derniers absolus, pour ecrire
// les ecarts.
type pleinDebit struct {
	piste       FullRateTrack
	t, aimT     int64
	x, y, z     int32
	h, p        int32
	velT        int64    // LOCAL-CHANGE (infinite-theater-3d): the last velocity record's instant
	vel         [3]int32 // and its value, thousandths of a unit per second
	n, visees   int
	origineGrid uint64
	// vie : l indice, dans les bornes du slot, de la vie que ce plein debit porte.
	vie int
	// seules : les visees sans position que la vie recoit (tracks_visees_seules.go), fusionnees au rendu.
	seules []grammar.BipedAim
	// vitales: every vitality record of the life, with or without position (LOCAL-CHANGE).
	vitales []grammar.BipedVital
}

// ajouter pose un record de position, et sa visee quand il la porte. `lacune` dit que le record
// rouvre la vie apres un silence de replication (cf. `Point.G`).
func (d *pleinDebit) ajouter(p grammar.BipedPosition, lacune bool) {
	t := int64((p.TimestampUS - d.origineGrid) / fullRateTimeUnitUS)
	x, y, z := centiemes(p.X), centiemes(p.Y), centiemes(p.Z)
	if lacune {
		d.piste.Gaps = append(d.piste.Gaps, d.n)
	}
	d.piste.T = append(d.piste.T, t-d.t)
	d.piste.X = append(d.piste.X, x-d.x)
	d.piste.Y = append(d.piste.Y, y-d.y)
	d.piste.Z = append(d.piste.Z, z-d.z)
	d.t, d.x, d.y, d.z = t, x, y, z
	d.n++
	if p.HasBody || p.HasShield { // LOCAL-CHANGE (infinite-theater-3d)
		v := grammar.BipedVital{Slot: p.Slot, TimestampUS: p.TimestampUS}
		*v.Vitals() = *p.Vitals()
		d.vitales = append(d.vitales, v)
	}
	d.ajouterLaVitesse(p, t) // LOCAL-CHANGE (infinite-theater-3d)
	if !p.HasYaw {
		return
	}
	h, pi := int32(p.YawRaw), int32(p.PitchRaw) //nolint:gosec // quanta de 12 et 11 bits
	d.piste.AimT = append(d.piste.AimT, t-d.aimT)
	d.piste.H = append(d.piste.H, h-d.h)
	d.piste.P = append(d.piste.P, pi-d.p)
	d.aimT, d.h, d.p = t, h, pi
	d.visees++
}

// velScale turns a velocity in world units per second into the integers of the vx, vy, vz columns.
const velScale = 1000

// ajouterLaVitesse adds the record's own velocity (i1), when it carries one, at the instant t (ms).
// LOCAL-CHANGE (infinite-theater-3d, schema 162).
func (d *pleinDebit) ajouterLaVitesse(p grammar.BipedPosition, t int64) {
	v, ok := p.VelocityVector()
	if p.HasVelExact {
		v, ok = [3]float32{math.Float32frombits(p.VelExact[0]), math.Float32frombits(p.VelExact[1]), math.Float32frombits(p.VelExact[2])}, true
	}
	if !ok {
		return
	}
	var q [3]int32
	for k, c := range v {
		m := math.Round(float64(c) * velScale)
		if !(math.Abs(m) < math.MaxInt32/2) { // not a number, or no speed a body has
			return
		}
		q[k] = int32(m)
	}
	d.piste.VelT = append(d.piste.VelT, t-d.velT)
	d.piste.VX = append(d.piste.VX, q[0]-d.vel[0])
	d.piste.VY = append(d.piste.VY, q[1]-d.vel[1])
	d.piste.VZ = append(d.piste.VZ, q[2]-d.vel[2])
	d.velT, d.vel = t, q
}

// rendre rend la piste au plein debit, nil quand la vie n a recu aucun echantillon.
func (d *pleinDebit) rendre() *FullRateTrack {
	if d == nil || d.n == 0 {
		return nil
	}
	out := d.piste
	if len(d.seules) > 0 {
		out.AimT, out.H, out.P = fusionnerLesVisees(d.piste, d.seules, d.origineGrid)
	}
	ecrireLesVitalites(&out, d.vitales, d.origineGrid)
	return &out
}

// centiemes rend la coordonnee en centiemes d unite monde, entiers : la valeur de `round2`, multipliee.
func centiemes(v float32) int32 {
	return int32(math.Round(float64(v) * coordScale))
}
