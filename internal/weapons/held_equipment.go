// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

package weapons

// held_equipment.go: where held equipment sits on the player. The game hangs an equipment's
// gadget (the pickup's own model) on a marker of the Spartan body while it is carried, and on
// another marker while it is in use (docs/EQUIPMENT-HELD.md). This reads the two facts the view
// needs: the Spartan's equipment markers (their frames in their bones' local spaces, with the
// region/permutation each instance is bound to) and, per equipment family, which markers it is
// carried on and used at. The marker and ability names are the game's own murmur3 StringIDs
// (`mapvar.LabelHash`), matched exactly; no viewer code is added here.

import (
	"context"
	"encoding/binary"
	"fmt"
	"log/slog"
	"sort"
	"strconv"

	"github.com/llampwall/infinite-theater-3d/internal/ekurport"
	"github.com/llampwall/infinite-theater-3d/internal/refdata"
	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"
)

// spartanBodyMarkers are the marker names the game hangs held equipment on, on the Spartan render
// model (himap.ModeSpartan): name -> its StringID.
var spartanBodyMarkers = map[string]uint32{
	"equipment":        uint32(mapvar.LabelHash("equipment")),
	"backpack":         uint32(mapvar.LabelHash("backpack")),
	"left_grip":        uint32(mapvar.LabelHash("left_grip")),
	"left_hand":        uint32(mapvar.LabelHash("left_hand")),
	"grapple_attach":   uint32(mapvar.LabelHash("grapple_attach")),
	"fx_back_lower":    uint32(mapvar.LabelHash("fx_back_lower")),
	"knockback_attach": uint32(mapvar.LabelHash("knockback_attach")),
	"quantum_attach":   uint32(mapvar.LabelHash("quantum_attach")),
	// The Grappleshot's device sits here: its sofa's attached object names l_lower_arm as its
	// default parent marker (sofa ec68a5d8 and 8a7a9190, `readSofaHeld`).
	"l_lower_arm": uint32(mapvar.LabelHash("l_lower_arm")),
	// The translocator's active effect (86f92e61) plays its systems at these two (decoder,
	// CONFIRMED): location `replace` is fx_root (one instance, on b_pelvis), location 9e243f89 is
	// fx_leg (four instances, one on each thigh and calf, x along the limb).
	"fx_root": uint32(mapvar.LabelHash("fx_root")),
	"fx_leg":  uint32(mapvar.LabelHash("fx_leg")),
	// A navpoint parented to the Spartan (the objective carrier's) stands at chud_nav_point (on
	// b_pedestal), never more than 0.125 above head (on b_head): the exe's 0x1414723d0
	// (navpoint_markers.go).
	"chud_nav_point": uint32(mapvar.LabelHash("chud_nav_point")),
	"head":           uint32(mapvar.LabelHash("head")),
}

// markerGadgetAttach is the StringID (name not in the dictionary) of the marker every gadget model
// carries (camo, repulsor, translocator, sensor gadgets, read 2026-11-29): its attach point, lined
// up with the body marker the gadget hangs on.
const markerGadgetAttach = 0x14ac4d3b

// carriedMarkerNames are the body marker names a carried `eqip` tag names (name -> StringID):
// the marker the gadget hangs on while carried.
var carriedMarkerNames = map[uint32]string{
	uint32(mapvar.LabelHash("equipment")): "equipment",
	uint32(mapvar.LabelHash("backpack")):  "backpack",
}

// useMarkerNames are the body marker names a `sofa` tag names (name -> StringID): the marker the
// gadget sits at while in use.
var useMarkerNames = map[uint32]string{
	uint32(mapvar.LabelHash("left_grip")):        "left_grip",
	uint32(mapvar.LabelHash("knockback_attach")): "knockback_attach",
	uint32(mapvar.LabelHash("quantum_attach")):   "quantum_attach",
	uint32(mapvar.LabelHash("l_lower_arm")):      "l_lower_arm",
	uint32(mapvar.LabelHash("grapple_attach")):   "grapple_attach",
	uint32(mapvar.LabelHash("secondary_weapon")): "secondary_weapon",
	uint32(mapvar.LabelHash("left_hand")):        "left_hand",
}

// readBodyMarkers reads the Spartan body's equipment markers (Index.BodyMarkers) from its render
// model (himap.ModeSpartan): per marker name, each instance's position and rotation in its bone's
// local frame (GLB axes, like the effects' markers), with the region and permutation the instance
// is bound to (the left forearm's armor permutation, one instance each for knockback_attach and
// quantum_attach) as StringIDs in 8 lowercase hex digits ("" when the instance is bound to none,
// rank -1 = all).
//
// extra adds markers spartanBodyMarkers does not name (key -> StringID: the shield's depleted loop,
// depletedMarkers), exported under their key.
func readBodyMarkers(ctx context.Context, gameRoot, module string, extra map[string]uint32) (map[string][]BodyMarker, error) {
	ix, err := moduleIndex(ctx, gameRoot, module)
	if err != nil {
		return nil, fmt.Errorf("body markers: %w", err)
	}
	defer closeModuleIndex(ctx, ix)
	raw, err := ix.Extract(himap.ModeSpartan)
	if err != nil {
		return nil, fmt.Errorf("spartan mode: %w", err)
	}
	nodes, err := himap.ModeNodes(raw)
	if err != nil {
		return nil, fmt.Errorf("spartan nodes: %w", err)
	}
	regions, err := himap.ModeRegions(raw)
	if err != nil {
		return nil, fmt.Errorf("spartan regions: %w", err)
	}
	groups, err := himap.MarqueursDuMode(raw)
	if err != nil {
		return nil, fmt.Errorf("spartan markers: %w", err)
	}
	out := map[string][]BodyMarker{}
	wanted := map[string]uint32{}
	for name, id := range spartanBodyMarkers {
		wanted[name] = id
	}
	for key, id := range extra {
		wanted[key] = id
	}
	for name, id := range wanted {
		for _, g := range groups {
			if g.Nom != id {
				continue
			}
			for _, in := range g.Instances {
				out[name] = append(out[name], bodyMarker(in, nodes, regions))
			}
		}
	}
	// A marker the Spartan lacks may be the first-person arms' (the repulsor's activate effect plays
	// at 4223c819, one instance on the arms' node 6 only): read from the arms' render model, its bone
	// named as the rig's (NomDuNoeud), so it resolves on the first-person rig and on no body.
	missing := map[string]uint32{}
	for key, id := range extra {
		if _, ok := out[key]; !ok {
			missing[key] = id
		}
	}
	if len(missing) > 0 {
		if err := readArmsMarkers(ix, missing, out); err != nil {
			slog.WarnContext(ctx, "first-person arms markers unreadable", "err", err)
		}
	}
	slog.InfoContext(ctx, "spartan body markers read", "names", len(out))
	return out, nil
}

// bodyMarker turns one marker instance into its index entry: its bone's name (as the Spartan GLB
// names it), its position and rotation in the bone's local frame (GLB axes), and the region and
// permutation it is bound to ("" when bound to none).
func bodyMarker(in himap.InstanceMarqueur, nodes []himap.Noeud, regions []himap.Region) BodyMarker {
	bm := BodyMarker{Position: axesHaloToGLB(in.Translation), Rotation: quatHaloToGLB(in.Rotation)}
	if in.Noeud >= 0 && in.Noeud < len(nodes) {
		bm.Bone = himap.NomDuNoeud(nodes[in.Noeud].Name)
	}
	if in.Region >= 0 && in.Region < len(regions) {
		bm.Region = fmt.Sprintf("%08x", regions[in.Region].Name)
		if in.Permutation >= 0 && in.Permutation < len(regions[in.Region].Permutations) {
			bm.Permutation = fmt.Sprintf("%08x", regions[in.Region].Permutations[in.Permutation].Name)
		}
	}
	return bm
}

// readHeldEquipment reads the per-family held equipment (Index.HeldEquipment) from the equipment
// energy catalog: per family whose pickup maps to one, the marker the carried `eqip` names
// (Carried) and the marker the `sofa` names (Use). Only a family with a model in equipment and at
// least one marker read is written; a field no entry reads stays empty. When several entries of
// a family read one field, the first is kept; a disagreeing later one is logged and dropped.
func readHeldEquipment(ctx context.Context, gameRoot, module string, equipment map[string]string) (map[string]HeldEquipment, error) {
	ix, err := moduleIndex(ctx, gameRoot, module)
	if err != nil {
		return nil, fmt.Errorf("held equipment: %w", err)
	}
	defer closeModuleIndex(ctx, ix)
	families := refdata.Labels().EquipmentFamilies
	out := map[string]HeldEquipment{}
	warned := map[string]bool{}
	for _, e := range refdata.EquipmentEnergy().Entries {
		pickup, ok := e.PickupID()
		if !ok {
			continue
		}
		family, ok := families[pickup]
		if !ok {
			continue
		}
		model, ok := equipment[family]
		if !ok {
			continue
		}
		var carried, use string
		if carriedID, ok := e.CarriedID(); ok {
			carried, _ = markerNameIn(ctx, ix, carriedID, carriedMarkerNames, "carried")
		}
		var variant string
		if sofa, ok := hexID(e.Sofa); ok {
			use, _ = markerNameIn(ctx, ix, sofa, useMarkerNames, "use")
			variant = sofaVariant(ctx, ix, sofa)
			// A gadget the sofa parents on its use marker with no secondary parent marker never
			// moves (heldFromSofa): it is on that marker while carried too, not at the carried
			// `eqip`'s marker. The Repulsor's sofa 6845f2b3 parents scen 547e170b on
			// knockback_attach (4573f4c3, the left forearm) with secondary 0 and visibility 0
			// (always), so its gadget is on the forearm from pickup, not on the belt `equipment`.
			// The Threat Sensor's sofa a0ed8dfc parents on left_grip with visibility 1 (shown by its
			// animation): it does not stay, it keeps its carried `eqip`'s marker (sofaStaysOn).
			if use != "" && sofaStaysOn(ctx, ix, sofa, use) {
				carried = use
			}
		}
		if carried == "" && use == "" {
			continue // this entry names neither marker
		}
		// A family keeps whatever its entries read: the drop wall names no use marker (it is
		// deployed, not held) and the translocator's carried object names neither carried marker.
		kept := out[family]
		kept.Model = model
		if kept.Variant == "" {
			kept.Variant = variant
		}
		for _, f := range []struct {
			have *string
			read string
		}{{&kept.Carried, carried}, {&kept.Use, use}} {
			switch {
			case f.read == "":
			case *f.have == "":
				*f.have = f.read
			case *f.have != f.read && !warned[family]:
				slog.WarnContext(ctx, "held equipment entries disagree; keeping the first",
					"family", family, "kept", *f.have, "later", f.read)
				warned[family] = true
			}
		}
		out[family] = kept
	}
	// The families the energy catalog does not pair (the Grappleshot and the Thruster spend
	// charges, not energy, so no carried `eqip` is paired with their pickup): their pickup's own
	// `sofa` says where the gadget sits (readSofaHeld).
	for _, family := range sortedFamilies(equipment) {
		if _, done := out[family]; done {
			continue
		}
		for _, pickup := range pickupsOf(families, family) {
			held, ok := readSofaHeld(ctx, ix, pickup)
			if !ok {
				continue
			}
			held.Model = equipment[family]
			out[family] = held
			break
		}
	}
	slog.InfoContext(ctx, "held equipment read", "families", len(out))
	return out, nil
}

// Layout of a `sofa` (sandbox entry) root, as the Library measured it on all 337 `sofa` tags of
// the installed game (infinite-library sofa_attachments.go, 2026-11-26) and as the Z-15 layout
// names its fields: the pickup `eqip` reference, and the attached objects block, whose records
// name the attached object, its default parent marker (the body marker it hangs on) and its
// secondary parent marker (where it moves when the ability switches it; 0 when it never moves).
const (
	sofaOffPickup                = 0x0e4
	sofaOffAttachedObjects       = 0x044
	sofaAttachedObjectSize       = 0xac
	sofaAttachedOffVariant       = 0x8c
	sofaAttachedOffParent        = 0x94
	sofaAttachedOffSecondaryPrnt = 0x9c
	sofaAttachedOffVisibility    = 0xa9
)

// sofaVisibleByAnimation is the attached object's "visibility behavior" (u8 at +0xa9, Z-15
// sofa.xml: 0 always visible, 1 visibility controlled by animation (not visible by default), 2
// controlled by animation (visible by default), 3 visible when implementation active, 4 hidden
// when implementation active, 5 visible when in input slot) that hides the object until its
// animation shows it. CONFIRMED (`libtool tag a0ed8dfc`, 2026-12-09): the Threat Sensor's sofa
// a0ed8dfc parents scen c533613f on left_grip (b9358677), no secondary, visibility 1; every other
// equipment sofa that stays on its marker reads 0 (Repulsor 6845f2b3, translocator 8f1be870,
// repair field 0e1febf8, Grappleshot ec68a5d8, Thruster 97621f35).
const sofaVisibleByAnimation = 1

// sofaAttach is what a `sofa` root says about its gadget: the pickup it belongs to, and its first
// attached object's default and secondary parent markers (StringIDs, 0 when none), its variant
// (+0x8c, the Library's sofa_attachments.go, CONFIRMED: `camo` 734ac9f4 in sofa 2bfccb4a and
// `over_charge` 8f36d97b in sofa 06e8fb6c pick between the two glows of their shared bloc d2939254)
// and its visibility behavior (+0xa9, sofaVisibleByAnimation).
type sofaAttach struct {
	pickup            uint32
	parent, secondary uint32
	variant           uint32
	visibility        uint8
}

// readSofaAttach reads a decompressed `sofa` tag's pickup and its first attached object's parent
// markers; an error when the tag does not parse or has no attached object.
func readSofaAttach(raw []byte) (sofaAttach, error) {
	tag, err := ekurport.ParseTag(raw)
	if err != nil {
		return sofaAttach{}, err
	}
	root, err := tag.Root()
	if err != nil {
		return sofaAttach{}, err
	}
	var out sofaAttach
	if id, group, ok := root.TagRef(sofaOffPickup); ok && group == "eqip" {
		out.pickup = uint32(id)
	}
	objects, err := root.Block(sofaOffAttachedObjects, sofaAttachedObjectSize)
	if err != nil {
		return sofaAttach{}, err
	}
	if objects.Len() == 0 {
		return sofaAttach{}, fmt.Errorf("no attached object")
	}
	first := objects.At(0)
	if out.parent, err = first.StringID(sofaAttachedOffParent); err != nil {
		return sofaAttach{}, err
	}
	if out.secondary, err = first.StringID(sofaAttachedOffSecondaryPrnt); err != nil {
		return sofaAttach{}, err
	}
	if out.variant, err = first.StringID(sofaAttachedOffVariant); err != nil {
		return sofaAttach{}, err
	}
	if out.visibility, err = first.U8(sofaAttachedOffVisibility); err != nil {
		return sofaAttach{}, err
	}
	return out, nil
}

// modeFirstPersonArms is the first-person arms' render model (premiere_personne SourcesBras, CONFIRMED
// by TestSourcesBras: mode 00003a73).
const modeFirstPersonArms = 0x00003a73

// readArmsMarkers adds to out each marker of wanted (key -> StringID) the first-person arms' model
// carries, as body markers on the arms' bones.
func readArmsMarkers(ix *himap.ModuleIndex, wanted map[string]uint32, out map[string][]BodyMarker) error {
	raw, err := ix.Extract(modeFirstPersonArms)
	if err != nil {
		return err
	}
	nodes, err := himap.ModeNodes(raw)
	if err != nil {
		return err
	}
	regions, err := himap.ModeRegions(raw)
	if err != nil {
		return err
	}
	groups, err := himap.MarqueursDuMode(raw)
	if err != nil {
		return err
	}
	for key, id := range wanted {
		for _, g := range groups {
			if g.Nom != id {
				continue
			}
			for _, in := range g.Instances {
				out[key] = append(out[key], bodyMarker(in, nodes, regions))
			}
		}
	}
	return nil
}

// sofaVariant is the variant (8 hex digits) `sofa` id's first attached object is drawn in; "" when
// the tag does not read or names none.
func sofaVariant(ctx context.Context, ix *himap.ModuleIndex, id uint32) string {
	raw, err := ix.Extract(id)
	if err != nil {
		return ""
	}
	s, err := readSofaAttach(raw)
	if err != nil || s.variant == 0 {
		if err != nil {
			slog.InfoContext(ctx, "sofa attached object unreadable", "sofa", fmt.Sprintf("%08x", id), "err", err)
		}
		return ""
	}
	return fmt.Sprintf("%08x", s.variant)
}

// sofaStaysOn reports whether `sofa` id's first attached object hangs on body marker `use` and
// never moves (no secondary parent marker, heldFromSofa's "carried and used alike").
func sofaStaysOn(ctx context.Context, ix *himap.ModuleIndex, id uint32, use string) bool {
	raw, err := ix.Extract(id)
	if err != nil {
		return false
	}
	s, err := readSofaAttach(raw)
	if err != nil {
		return false
	}
	held, ok := heldFromSofa(s)
	return ok && held.Carried == use && held.Use == use
}

// heldFromSofa turns a sofa's parent markers into a placement: a gadget with no secondary parent
// marker stays on its default one for as long as it is attached (carried and used alike); with
// one, it is carried on the default and used at the secondary. A gadget its animation shows
// (sofaVisibleByAnimation, the Threat Sensor) is hidden while carried: it is on its marker only
// in use (no Carried). False when the default marker is not one of the body markers the view knows.
func heldFromSofa(s sofaAttach) (HeldEquipment, bool) {
	parent, ok := useMarkerNames[s.parent]
	if !ok {
		parent, ok = carriedMarkerNames[s.parent]
	}
	if !ok {
		return HeldEquipment{}, false
	}
	if s.secondary == 0 {
		if s.visibility == sofaVisibleByAnimation {
			return HeldEquipment{Use: parent}, true
		}
		return HeldEquipment{Carried: parent, Use: parent}, true
	}
	use, ok := useMarkerNames[s.secondary]
	if !ok {
		return HeldEquipment{Carried: parent}, true
	}
	return HeldEquipment{Carried: parent, Use: use}, true
}

// readSofaHeld reads where pickup `pickup`'s gadget sits from the `sofa` tags the pickup depends
// on (its frame attachment): the one whose pickup reference is this pickup, through heldFromSofa.
// False (logged at Info) when none reads.
func readSofaHeld(ctx context.Context, ix *himap.ModuleIndex, pickup uint32) (HeldEquipment, bool) {
	raw, err := ix.Extract(pickup)
	if err != nil {
		slog.InfoContext(ctx, "held pickup unreadable", "pickup", fmt.Sprintf("%08x", pickup), "err", err)
		return HeldEquipment{}, false
	}
	deps, err := library.TagDependencies(raw)
	if err != nil {
		slog.InfoContext(ctx, "held pickup dependencies unreadable", "pickup", fmt.Sprintf("%08x", pickup), "err", err)
		return HeldEquipment{}, false
	}
	for _, d := range deps {
		if d.Group != "sofa" {
			continue
		}
		sofaRaw, err := ix.Extract(d.ID)
		if err != nil {
			continue
		}
		s, err := readSofaAttach(sofaRaw)
		if err != nil || s.pickup != pickup {
			continue
		}
		held, ok := heldFromSofa(s)
		if !ok {
			slog.InfoContext(ctx, "held sofa names no known marker", "sofa", fmt.Sprintf("%08x", d.ID), "parent", fmt.Sprintf("%08x", s.parent))
			continue
		}
		return held, true
	}
	slog.InfoContext(ctx, "held pickup has no readable sofa", "pickup", fmt.Sprintf("%08x", pickup))
	return HeldEquipment{}, false
}

// sortedFamilies is the families of equipment, sorted (a deterministic read order).
func sortedFamilies(equipment map[string]string) []string {
	out := make([]string, 0, len(equipment))
	for f := range equipment {
		out = append(out, f)
	}
	sort.Strings(out)
	return out
}

// pickupsOf is the pickup objects of family `family` (families: pickup -> family), sorted.
func pickupsOf(families map[uint32]string, family string) []uint32 {
	var out []uint32
	for id, f := range families {
		if f == family {
			out = append(out, id)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// markerNameIn extracts the tag id and returns the single distinct marker name it names among
// wanted ("" with false when it names none or more than one, logged at Info with the ids).
func markerNameIn(ctx context.Context, ix *himap.ModuleIndex, id uint32, wanted map[uint32]string, what string) (string, bool) {
	if id == 0 {
		return "", false
	}
	raw, err := ix.Extract(id)
	if err != nil {
		slog.InfoContext(ctx, what+" marker unreadable", "id", fmt.Sprintf("%08x", id), "err", err)
		return "", false
	}
	names := scanMarkerNames(raw, wanted)
	if len(names) != 1 {
		slog.InfoContext(ctx, what+" marker not a single name", "id", fmt.Sprintf("%08x", id), "names", names)
		return "", false
	}
	return names[0], true
}

// scanMarkerNames scans every 4-byte-aligned little-endian uint32 of data and returns the distinct
// names of the wanted StringIDs it finds, in order of first occurrence.
func scanMarkerNames(data []byte, wanted map[uint32]string) []string {
	seen := map[string]bool{}
	var out []string
	for off := 0; off+4 <= len(data); off += 4 {
		if name, ok := wanted[binary.LittleEndian.Uint32(data[off:])]; ok && !seen[name] {
			seen[name] = true
			out = append(out, name)
		}
	}
	return out
}

// moduleIndex opens the module index the equipment marker reads use: the map's module plus the
// game's globals (the Spartan render model and the equipment tags live there).
func moduleIndex(ctx context.Context, gameRoot, module string) (*himap.ModuleIndex, error) {
	paths, err := himap.GeometrySearchPathMonde(gameRoot, module)
	if err != nil {
		return nil, err
	}
	ix, err := himap.NewModuleIndex(paths...)
	if err != nil {
		return nil, fmt.Errorf("module index: %w", err)
	}
	return ix, nil
}

// closeModuleIndex closes the index, logging a failure.
func closeModuleIndex(ctx context.Context, ix *himap.ModuleIndex) {
	if err := ix.Close(); err != nil {
		slog.WarnContext(ctx, "closing module index", "err", err)
	}
}

// hexID parses a GlobalID in 0x%08x form, false when unreadable.
func hexID(s string) (uint32, bool) {
	v, err := strconv.ParseUint(s, 0, 32)
	return uint32(v), err == nil
}

// axesHaloToGLB: (x, y, z) Halo -> (x, z, -y) glTF (the Spartan GLB's own axes mapping, like the
// effects' markers).
func axesHaloToGLB(v [3]float64) [3]float32 {
	return [3]float32{float32(v[0]), float32(v[2]), float32(-v[1])}
}

// quatHaloToGLB: a quaternion (x, y, z, w) in Halo axes -> glTF axes, (x, z, -y, w); a zero
// quaternion (no rotation read) is the identity.
func quatHaloToGLB(q [4]float64) [4]float32 {
	if q == [4]float64{} {
		return [4]float32{0, 0, 0, 1}
	}
	return [4]float32{float32(q[0]), float32(q[2]), float32(-q[1]) + 0, float32(q[3])}
}
