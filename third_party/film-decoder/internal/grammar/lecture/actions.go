package lecture

// MessageDAction est un message de la vue A qu'une action du joueur écrit, avec ses trois
// références et, pour `damage_aftermath` (genre 0, lecteur `FUN_1407f15a4`), la source `R(32)` de
// sa charge, gardée par sa porte ([ActionSourceLue]). Sur le genre 0, la réf. 0 désigne l'entité
// touchée et la réf. 1 le responsable (domaine 1).
//
// Les références sont les index BRUTS de leur domaine (`FUN_1406d3140`), sans base : la base
// appartient au domaine, et c'est le canal qui la pose.
//
// Seize octets : sa taille est gelée par `tailles_test.go`.
type MessageDAction struct {
	// Debut est le premier bit du message : le bit de continuation qui l'annonce.
	Debut uint32
	// Source est le `R(32)` de tête de la charge du genre 0 ([ActionSourceLue]).
	Source uint32
	// Ref sont les index des deux premières références ; Gen leurs générations (2 bits). La
	// troisième (domaine 7 sur les genres gardés) n'est pas gardée.
	Ref [2]uint16
	Gen [2]uint8
	// Genre est le genre du message.
	Genre uint8
	// Drapeaux : [ActionRef0], [ActionRef1], [ActionSourceLue], [ActionModificateurLu] dans les quatre
	// bits bas ; le modificateur de rapport de degat du genre 0 dans les quatre bits hauts
	// ([MessageDAction.Modificateur]). LOCAL-CHANGE (infinite-theater-3d) : le modificateur y loge pour
	// que la taille reste gelee.
	Drapeaux uint8
}

// Les drapeaux d'un [MessageDAction].
const (
	// ActionRef0, ActionRef1 : la porte de la référence est ouverte.
	ActionRef0 uint8 = 1 << iota
	ActionRef1
	// ActionSourceLue : la porte de la source du genre 0 est ouverte et son `R(32)` est lu.
	ActionSourceLue
	// ActionModificateurLu : le modificateur de rapport de degat du genre 0 est lu et dans l enum
	// (LOCAL-CHANGE infinite-theater-3d).
	ActionModificateurLu
)

// decalageDuModificateur : le modificateur occupe les quatre bits hauts de [MessageDAction.Drapeaux].
const decalageDuModificateur = 4

// Modificateur rend le modificateur de rapport de degat du genre 0 (l enum du dead-state : None,
// Headshot, HeadshotMultiplier...) et s il est lu. LOCAL-CHANGE (infinite-theater-3d).
func (m MessageDAction) Modificateur() (uint8, bool) {
	return m.Drapeaux >> decalageDuModificateur, m.ADrapeau(ActionModificateurLu)
}

// LOCAL-CHANGE (infinite-theater-3d, 2026-12-12): the hit's damage part (`FUN_1407f1f24`, R(4) of
// `damage_aftermath`: the victim model's runtime damage part of the hit node plus one, 0 for none) rides
// in the six free high bits of Gen[1] (a generation is two bits), so the size stays frozen.
const (
	masqueDeGeneration = 3
	decalageDeLaPartie = 2
	partieLue          = 0x80
)

// Generation rend la generation (deux bits) de la reference `i`, sans la partie touchee.
func (m MessageDAction) Generation(i int) uint8 { return m.Gen[i] & masqueDeGeneration }

// PartieTouchee rend la partie touchee du genre 0 (0 aucune, sinon partie de degat + 1) et si elle est lue.
func (m MessageDAction) PartieTouchee() (uint8, bool) {
	return m.Gen[1] >> decalageDeLaPartie & 0xF, m.Gen[1]&partieLue != 0
}

// PoserPartieTouchee range la partie touchee `v` (< 16) sans toucher la generation de la reference 1.
func (m *MessageDAction) PoserPartieTouchee(v uint8) {
	m.Gen[1] = m.Gen[1]&masqueDeGeneration | (v&0xF)<<decalageDeLaPartie | partieLue
}

// PoserModificateur range le modificateur `v` (< 16) et pose [ActionModificateurLu].
// LOCAL-CHANGE (infinite-theater-3d).
func (m *MessageDAction) PoserModificateur(v uint8) {
	m.Drapeaux = m.Drapeaux&(1<<decalageDuModificateur-1) | v<<decalageDuModificateur | ActionModificateurLu
}

// ADrapeau dit que le drapeau `d` est posé sur le message.
func (m MessageDAction) ADrapeau(d uint8) bool { return m.Drapeaux&d != 0 }
