// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// translocator_effects.go — what the game draws for the Quantum Translocator, read from the
// `translocator` ability block of its carried `eqip` (Z-15 eqip.xml, "abilities[]/translocator";
// the field order matches the live tag exactly) and from the anchor object that block names.
//
// THE CHAIN (measured on the installed game, 2026-12-01, carried eqip a1344fc2, the pickup 730dc70f's
// pair in sofa 8f1be870; the other pair 10bea582 carries the same block):
//
//	eqip root (0x9f8 bytes) +0x904  abilities[] (0x344 bytes an element)
//	  ability +0x2a4  translocator[] (0x1a4 bytes, one element)
//	    +0x000 anchor object         bloc 8d85ecff (model mode 82d04d34)
//	    +0x01c activation completion time 0.6, +0x020 teleport warmup 0.2, +0x024 cooldown 3
//	    +0x02c telefrag damage effect jpt! a152c0c4
//	    +0x058 teleport tether effect          effe 1b533148 (a generator and a cheap light)
//	    +0x074 owner effect root marker        c510bc96 (the Spartan's at 0.49 u above the feet)
//	    +0x078 active effect                   effe 86f92e61
//	    +0x094 owner initiate teleport effect  effe daae8d7e (a screen effect, a lens flare, a sound)
//	    +0x0b0 owner initiate dissolve type    9 (bamf)
//	    +0x0b4 owner complete teleport effect  effe 3649792e
//	    +0x0d0 owner complete dissolve type    2 (resurrect)
//	    +0x0d4 timeout warning effect          effe 038b258e (a sound only)
//	    +0x0f0 timeout effect                  effe e5d33522 (a sound only)
//	    +0x10c teleport complete local owner   effe 20904df2 (a sound only)
//	    +0x128 anchor initiate teleport marker 794a44d7 (0.498 u above the anchor's origin)
//	    +0x12c portal created effect           effe d9c8cf98 (a sound only)
//	    +0x148 anchor initiate teleport effect effe c0a24219
//	    +0x164 anchor complete teleport effect effe 44dceb44 (a sound only)
//	    +0x180 ready marker                    c510bc96 (fx_root, on the anchor)
//	    +0x184 ready effect (not in Z-15)      effe 6556d75e
//	    +0x1a0 ready owner sound               21f887fe (audio_suit_ability_ready)
//
// WHEN EACH PLAYS (new-decoder-manager, exe 5da518ec, CONFIRMED 2026-12-01): the initiate starts the
// warmup and plays the owner and anchor initiate effects; the completion (0x1409984bc), the film's
// event 117 and the teleport itself, plays the owner complete, local owner complete, anchor complete
// and tether effects (the tether once per teleport, a 2 s beam from the departure to the arrival,
// not a leash: efge 42ac664b's three beam generators, written with their materials, from location
// 66917cbd to the secondary location `child` 4d3e4062). The active effect is made once at activation on the owner, force-looping. A one-shot
// timer plays the ready effect on the anchor at the placement + the activation completion time, and
// at each initiate + warmup + cooldown, while the anchor lives, with the ready sound on the owner.
//
// The anchor object (bloc 8d85ecff) attaches, at its marker c510bc96 (0.5 u above its origin), the
// looping effects 6f791d23 and c225d16f and the looping sound lsnd 16e7d9b6; its six object functions
// are constants (no import), so its attachments' scales are fixed.
//
// What is kept: each role whose effect has something the view draws (a particle system the
// Library's or himap's readers lay out, a particle generator, a cheap light), the anchor's
// attachments likewise, and the two model markers the anchor's effects play at. A sound-only effect
// is left out (the translocator's deploy and teleport sounds are the viewer's own reassembled
// stems, `riftPoseSound.ts`, `translocationSound.ts`).
package weapons

import (
	"context"
	"fmt"
	"log/slog"
	"strconv"

	"github.com/llampwall/infinite-theater-3d/third_party/files-reader/mapvar"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/himap"
	"github.com/llampwall/infinite-theater-3d/third_party/map-images/library"

	"github.com/llampwall/infinite-theater-3d/internal/ekurport"
	"github.com/llampwall/infinite-theater-3d/internal/refdata"
	"github.com/llampwall/infinite-theater-3d/internal/weaponicons"
)

// FamilyTranslocator is the equipment family of the Quantum Translocator's pickup.
const FamilyTranslocator = "translocator_beacon"

// The live layout of the translocator's ability block (see the header).
const (
	eqipRootSize           = 0x9f8
	eqipOffAbilities       = 0x904
	abilityStride          = 0x344
	abilityOffTranslocator = 0x2a4
	translocatorStride     = 0x1a4
	tlOffAnchor            = 0x000
	tlOffOwnerRootMarker   = 0x074
	tlOffAnchorInitMarker  = 0x128
	tlOffActivationTime    = 0x01c
	tlOffWarmup            = 0x020
	tlOffCooldown          = 0x024
	tlOffReadyMarker       = 0x180
	tlOffReadySound        = 0x1a0
)

// translocatorRoles are the translocator block's effect fields (Z-15's names), each at its offset.
var translocatorRoles = []struct {
	name string
	off  int
}{
	{"teleportTether", 0x058},
	{"active", 0x078},
	{"ownerInitiateTeleport", 0x094},
	{"ownerCompleteTeleport", 0x0b4},
	{"timeoutWarning", 0x0d4},
	{"timeout", 0x0f0},
	{"teleportCompleteLocalOwner", 0x10c},
	{"portalCreated", 0x12c},
	{"anchorInitiateTeleport", 0x148},
	{"anchorCompleteTeleport", 0x164},
	{"ready", 0x184},
}

// groupBloc is the group of the anchor object.
const groupBloc = "bloc"

// TranslocatorShot is what the Quantum Translocator plays (see the header).
type TranslocatorShot struct {
	// Equipment: the carried `eqip` the block was read from.
	Equipment string `json:"equipment"`
	// Anchor: the anchor object (`bloc`) the translocator places; AnchorModel its render model.
	Anchor      string `json:"anchor"`
	AnchorModel string `json:"anchorModel,omitempty"`
	// AnchorMarkers: per marker StringID (8 hex digits), its first instance on the anchor's model
	// (model space at the rest pose, GLB axes): the attachments' marker and the anchor initiate
	// teleport marker. A marker the model lacks is absent.
	AnchorMarkers map[string][3]float64 `json:"anchorMarkers"`
	// AnchorMarkerRotations: the same markers' rotations on the anchor's model (quaternions x, y, z,
	// w, GLB axes): the frame an effect played at the marker emits in (c510bc96 a turn about the
	// model's up, 794a44d7 its x turned up).
	AnchorMarkerRotations map[string][4]float64 `json:"anchorMarkerRotations"`
	// AnchorFunctions: the anchor object's functions (its attachments' scales read through them).
	AnchorFunctions []IdleFunction `json:"anchorFunctions"`
	// AnchorEffects: the effects the anchor attaches (ids in ShotTable.Effects), each at its marker
	// with its scale functions, played for as long as the anchor lives.
	AnchorEffects []AnchorEffect `json:"anchorEffects"`
	// OwnerMarker: the marker the owner's effects play at; OwnerMarkerOffset its first instance on
	// the Spartan's render model (GLB axes, model space), absent when the model lacks it.
	OwnerMarker       string      `json:"ownerMarker"`
	OwnerMarkerOffset *[3]float64 `json:"ownerMarkerOffset,omitempty"`
	// OwnerMarkerRotation: that marker's rotation on the Spartan's model (quaternion x, y, z, w, GLB
	// axes; fx_root is within 1.3 degrees of the model's own frame).
	OwnerMarkerRotation *[4]float64 `json:"ownerMarkerRotation,omitempty"`
	// AnchorInitiateMarker: the anchor's marker the anchor initiate teleport effect plays at.
	AnchorInitiateMarker string `json:"anchorInitiateMarker"`
	// ReadyMarker: the anchor's marker the ready effect plays at; ReadySound the owner sound the same
	// timer plays (a StringID, 8 hex digits: audio_suit_ability_ready).
	ReadyMarker string `json:"readyMarker"`
	ReadySound  string `json:"readySound"`
	// The block's times, in seconds: the activation completion time (the first ready effect after
	// the placement), the teleport warmup (from the initiate to the teleport) and the cooldown.
	ActivationTime float32 `json:"activationTime"`
	Warmup         float32 `json:"warmup"`
	Cooldown       float32 `json:"cooldown"`
	// Roles: per role name (translocatorRoles), the effect (an id in ShotTable.Effects) when it has
	// something the view draws.
	Roles map[string]string `json:"roles"`
	// ActiveShell: the active effect's body overlay generator (efge e55a25f8, shader f8c345aa), its
	// material read by the names the shader declares; nil when it cannot be read.
	ActiveShell *TranslocatorShell `json:"activeShell,omitempty"`
	// ActiveScreen: the active effect's screen effect (sefc 0d2f4837, translocator_screen.go), drawn
	// over the owner's own view; nil without one.
	ActiveScreen *TranslocatorScreen `json:"activeScreen,omitempty"`
	// ActiveLocations: for each location the active effect's systems name, the Spartan body marker
	// (body_markers) it plays at on the owner: `replace` (54b94882) is the owner marker (fx_root),
	// another is the body marker of that StringID (9e243f89: fx_leg, four instances). Decoder,
	// CONFIRMED; a location without a body marker is left out (its systems are not drawn).
	ActiveLocations map[string]string `json:"activeLocations,omitempty"`
}

// TranslocatorShell is the active effect's body overlay (infinite-library docs/research/translocator.md):
// a pass that redraws the carrier's mesh pushed along its normals, additive, its color the glitch
// lines texture times the strobe texture through their projections (DXC pixel a855ca20).
type TranslocatorShell struct {
	// Effect: the effect holding it; Generator the efge, Shader its shader, Blend its alpha blend
	// mode (9 additive), Location the part's location (the emitter: `replace`, the marker the effect
	// plays at), Event, Delay and Duration the part's.
	Effect    string     `json:"effect"`
	Generator string     `json:"generator"`
	Shader    string     `json:"shader"`
	Blend     int        `json:"blend"`
	Location  string     `json:"location,omitempty"`
	Event     int        `json:"event"`
	Delay     [2]float32 `json:"delay"`
	Duration  [2]float32 `json:"duration"`
	// Ints, Floats and Properties: the material's declared fields by name (library.ShellOverlayMaterial).
	Ints       map[string]int32                     `json:"ints"`
	Floats     map[string][]float32                 `json:"floats"`
	Properties map[string]library.GeneratorProperty `json:"properties"`
	// Textures: distortTexture, glitchLinesTexture and strobeTexture, written as fx-*.png.
	Textures map[string]IdleTexture `json:"textures"`
}

// shellNeeds are the overlay fields the view's pass reads; a material missing one is not exported.
var shellNeeds = []string{"distortTexture_texture_transform", "glitchLinesTexture_texture_transform", "strobeTexture_texture_transform",
	"distortScrollSpeed", "glitchLinesScrollSpeed", "strobeScrollSpeed", "glitchBrightness", "shieldGlitchColor",
	"strobeFalloff", "strobeBrightness", "shieldStrobeColor", "strobeBase", "shieldEffectsBrightness", "shieldBaseColor"}

// translocatorShell reads the body overlay generator among active effect id's parts; nil (logged)
// without one.
func (r shotReader) translocatorShell(ctx context.Context, id uint32) (*TranslocatorShell, error) {
	if r.gm == nil {
		return nil, nil
	}
	key := fmt.Sprintf("%08x", id)
	fx, err := r.gm.ParticleEffect(id)
	if fx == nil {
		slog.WarnContext(ctx, "translocator active effect unreadable", "effe", key, "err", err)
		return nil, nil
	}
	for _, p := range fx.Parts {
		if p.Group != "efge" {
			continue
		}
		bs, err := r.gm.BeamSystem(p.ID)
		if err != nil {
			slog.WarnContext(ctx, "translocator shell generator unreadable", "efge", fmt.Sprintf("%08x", p.ID), "err", err)
			continue
		}
		for _, g := range bs.Generators {
			if kind, _, err := r.gm.ShaderGeneratorKind(g.Shader); err != nil || kind != library.GeneratorShield {
				continue
			}
			m, err := r.gm.ShellOverlayMaterialOf(g)
			if err != nil {
				slog.WarnContext(ctx, "translocator shell material unreadable", "efge", fmt.Sprintf("%08x", p.ID), "err", err)
				continue
			}
			if miss := missingShellFields(m); len(miss) > 0 || len(m.Textures) != 3 {
				slog.WarnContext(ctx, "translocator shell: not the f8c345aa overlay", "efge", fmt.Sprintf("%08x", p.ID),
					"shader", fmt.Sprintf("%08x", g.Shader), "missing", miss, "textures", len(m.Textures))
				continue
			}
			textures, err := r.w.generatorTextures(m.Textures)
			if err != nil {
				return nil, err
			}
			s := &TranslocatorShell{Effect: key, Generator: fmt.Sprintf("%08x", p.ID), Shader: fmt.Sprintf("%08x", g.Shader),
				Blend: int(g.AlphaBlend), Event: p.Event, Delay: p.Delay, Duration: p.Duration,
				Ints: m.Ints, Floats: m.Floats, Properties: m.Properties, Textures: textures}
			if p.Location != 0 {
				s.Location = fmt.Sprintf("%08x", p.Location)
			}
			return s, nil
		}
	}
	slog.WarnContext(ctx, "translocator active effect: no body overlay generator", "effe", key)
	return nil, nil
}

// missingShellFields lists the fields of shellNeeds that material m lacks.
func missingShellFields(m *library.ShellOverlayMaterial) []string {
	var out []string
	for _, n := range shellNeeds {
		if _, ok := m.Floats[n]; !ok {
			out = append(out, n)
		}
	}
	return out
}

// AnchorEffect is one effect the anchor object attaches: its effect, marker and scale functions.
type AnchorEffect struct {
	Effect string `json:"effect"`
	Marker string `json:"marker"`
	ScaleA string `json:"scaleA"`
	ScaleB string `json:"scaleB"`
}

// translocatorBlock is what the carried eqip's translocator block names.
type translocatorBlock struct {
	anchor               uint32
	ownerMarker          uint32
	anchorInitiateMarker uint32
	readyMarker          uint32
	readySound           uint32
	activation           float32
	warmup               float32
	cooldown             float32
	roles                map[string]uint32
}

// readTranslocatorBlock reads the translocator ability block of the `eqip` tag raw; ok is false when
// the tag carries none (a pickup, another equipment).
func readTranslocatorBlock(raw []byte) (translocatorBlock, bool, error) {
	root, err := rootOfSize(raw, eqipRootSize)
	if err != nil {
		return translocatorBlock{}, false, err
	}
	abilities, err := root.Block(eqipOffAbilities, abilityStride)
	if err != nil || abilities.Len() != 1 {
		return translocatorBlock{}, false, nil //nolint:nilerr // no ability: not the carried object
	}
	tb, err := abilities.At(0).Block(abilityOffTranslocator, translocatorStride)
	if err != nil || tb.Len() != 1 {
		return translocatorBlock{}, false, nil //nolint:nilerr // another ability
	}
	return readTranslocatorElement(tb.At(0))
}

// readTranslocatorElement reads one translocator element (see the header).
func readTranslocatorElement(s ekurport.Struct) (translocatorBlock, bool, error) {
	out := translocatorBlock{roles: map[string]uint32{}}
	var err error
	if out.anchor, err = refOf(s, tlOffAnchor, groupBloc); err != nil {
		return translocatorBlock{}, false, err
	}
	if out.ownerMarker, err = s.StringID(tlOffOwnerRootMarker); err != nil {
		return translocatorBlock{}, false, err
	}
	for _, sid := range []struct {
		off int
		out *uint32
	}{{tlOffAnchorInitMarker, &out.anchorInitiateMarker}, {tlOffReadyMarker, &out.readyMarker}, {tlOffReadySound, &out.readySound}} {
		if *sid.out, err = s.StringID(sid.off); err != nil {
			return translocatorBlock{}, false, err
		}
	}
	for _, f := range []struct {
		off int
		out *float32
	}{{tlOffActivationTime, &out.activation}, {tlOffWarmup, &out.warmup}, {tlOffCooldown, &out.cooldown}} {
		v, err := s.F32(f.off)
		if err != nil {
			return translocatorBlock{}, false, err
		}
		if !(v >= 0 && v < 60) {
			return translocatorBlock{}, false, fmt.Errorf("%w: translocator time %g at +%#x", errLayout, v, f.off)
		}
		*f.out = v
	}
	for _, r := range translocatorRoles {
		id, err := refOf(s, r.off, groupEffect)
		if err != nil {
			return translocatorBlock{}, false, err
		}
		if id != 0 {
			out.roles[r.name] = id
		}
	}
	return out, true, nil
}

// translocator reads the Quantum Translocator's effects into out (out.Translocator); left nil (logged)
// when no carried object of the family carries a readable block.
func (r shotReader) translocator(ctx context.Context, out *ShotTable) error {
	families := refdata.Labels().EquipmentFamilies
	for _, e := range refdata.EquipmentEnergy().Entries {
		pickup, ok := e.PickupID()
		if !ok || families[pickup] != FamilyTranslocator {
			continue
		}
		carried, ok := e.CarriedID()
		if !ok {
			continue
		}
		raw, err := r.ix.Extract(carried)
		if err != nil {
			slog.WarnContext(ctx, "translocator equipment unreadable", "eqip", fmt.Sprintf("%08x", carried), "err", err)
			continue
		}
		b, ok, err := readTranslocatorBlock(raw)
		if err != nil {
			slog.WarnContext(ctx, "translocator block layout", "eqip", fmt.Sprintf("%08x", carried), "err", err)
			continue
		}
		if !ok || b.anchor == 0 {
			continue
		}
		rb := r // the tether's beam generators are written too (shotReader.beams)
		rb.beams = true
		t, err := rb.translocatorShot(ctx, carried, b, out.Effects)
		if err != nil {
			return err
		}
		out.Translocator = t
		slog.InfoContext(ctx, "translocator effects read", "eqip", fmt.Sprintf("%08x", carried), "roles", len(t.Roles), "anchor_effects", len(t.AnchorEffects))
		return nil
	}
	slog.WarnContext(ctx, "translocator effects: no carried object with a translocator block")
	return nil
}

// translocatorShot reads block b's effects and its anchor object into a TranslocatorShot.
func (r shotReader) translocatorShot(ctx context.Context, carried uint32, b translocatorBlock, effects map[string]ShotEffect) (*TranslocatorShot, error) {
	t := &TranslocatorShot{Equipment: fmt.Sprintf("%08x", carried), Anchor: fmt.Sprintf("%08x", b.anchor),
		AnchorMarkers: map[string][3]float64{}, AnchorMarkerRotations: map[string][4]float64{}, AnchorFunctions: []IdleFunction{}, AnchorEffects: []AnchorEffect{},
		OwnerMarker: fmt.Sprintf("%08x", b.ownerMarker), AnchorInitiateMarker: fmt.Sprintf("%08x", b.anchorInitiateMarker),
		ReadyMarker: fmt.Sprintf("%08x", b.readyMarker), ReadySound: fmt.Sprintf("%08x", b.readySound),
		ActivationTime: b.activation, Warmup: b.warmup, Cooldown: b.cooldown, Roles: map[string]string{}}
	for _, role := range translocatorRoles {
		id := b.roles[role.name]
		if id == 0 {
			continue
		}
		ok, err := r.drawnEffect(ctx, id, effects)
		if err != nil {
			return nil, err
		}
		if ok {
			t.Roles[role.name] = fmt.Sprintf("%08x", id)
		}
	}
	if err := r.translocatorAnchor(ctx, b, t, effects); err != nil {
		return nil, err
	}
	if id := b.roles["active"]; id != 0 {
		s, err := r.translocatorShell(ctx, id)
		if err != nil {
			return nil, err
		}
		t.ActiveShell = s
		if t.ActiveScreen, err = r.translocatorScreen(ctx, id); err != nil {
			return nil, err
		}
	}
	if id := b.roles["active"]; id != 0 {
		t.ActiveLocations = activeLocations(effects[fmt.Sprintf("%08x", id)], b.ownerMarker)
	}
	if pos, rot, err := r.w.modelMarkers(himap.ModeSpartan, &himap.EffetParticules{}, b.ownerMarker); err == nil {
		if p := pos[t.OwnerMarker]; len(p) > 0 {
			v := p[0]
			t.OwnerMarkerOffset = &v
		}
		if q := rot[t.OwnerMarker]; len(q) > 0 {
			v := q[0]
			t.OwnerMarkerRotation = &v
		}
	} else {
		slog.WarnContext(ctx, "translocator owner marker unreadable", "err", err)
	}
	return t, nil
}

// translocatorAnchor reads the anchor object's attachments, functions and markers into t. An anchor
// that cannot be read leaves them empty (logged): the view then draws no anchor.
func (r shotReader) translocatorAnchor(ctx context.Context, b translocatorBlock, t *TranslocatorShot, effects map[string]ShotEffect) error {
	raw, err := r.ix.Extract(b.anchor)
	if err != nil {
		slog.WarnContext(ctx, "translocator anchor unreadable", "bloc", t.Anchor, "err", err)
		return nil
	}
	parsed, err := library.ReadObjectEffects(b.anchor, raw)
	if err != nil {
		slog.WarnContext(ctx, "translocator anchor attachments unreadable", "bloc", t.Anchor, "err", err)
		return nil
	}
	fns, err := weaponicons.ReadObjectFunctions(raw)
	if err != nil {
		slog.WarnContext(ctx, "translocator anchor functions unreadable", "bloc", t.Anchor, "err", err)
		return nil
	}
	t.AnchorFunctions = append(t.AnchorFunctions, idleFunctions(fns)...)
	markers := []uint32{b.anchorInitiateMarker, b.readyMarker}
	for _, at := range parsed.Attachments {
		ok, err := r.drawnEffect(ctx, at.Effect, effects)
		if err != nil {
			return err
		}
		if !ok {
			continue
		}
		t.AnchorEffects = append(t.AnchorEffects, AnchorEffect{Effect: fmt.Sprintf("%08x", at.Effect), Marker: fmt.Sprintf("%08x", at.Marker),
			ScaleA: functionName(at.PrimaryScale), ScaleB: functionName(at.SecondScale)})
		markers = append(markers, at.Marker)
	}
	if r.gm == nil {
		return nil
	}
	chain, err := r.gm.ObjectChain(b.anchor, groupBloc)
	if err != nil || chain.RenderModel == 0 {
		slog.WarnContext(ctx, "translocator anchor has no render model", "bloc", t.Anchor, "err", err)
		return nil
	}
	t.AnchorModel = fmt.Sprintf("%08x", chain.RenderModel)
	pos, rot, err := r.w.modelMarkers(chain.RenderModel, &himap.EffetParticules{}, markers...)
	if err != nil {
		slog.WarnContext(ctx, "translocator anchor markers unreadable", "mode", t.AnchorModel, "err", err)
		return nil
	}
	for k, v := range pos {
		if len(v) > 0 {
			t.AnchorMarkers[k] = v[0]
		}
	}
	for k, v := range rot {
		if len(v) > 0 {
			t.AnchorMarkerRotations[k] = v[0]
		}
	}
	return nil
}

// drawnEffect reads effect `id` into `effects` once, through the Library's readers first (most of the
// translocator's particles have shaders himap does not lay out), then himap's; ok says it has
// something the view draws (a system, a generator or a light).
func (r shotReader) drawnEffect(ctx context.Context, id uint32, effects map[string]ShotEffect) (bool, error) {
	key := fmt.Sprintf("%08x", id)
	if _, ok := effects[key]; ok {
		return true, nil
	}
	if r.gm != nil {
		raw, err := r.ix.Extract(id)
		if err != nil {
			return false, err
		}
		delay, err := readDeathDelay(raw)
		if err != nil {
			return false, fmt.Errorf("effect %s: %w", key, err)
		}
		e, ok, err := r.w.libEffect(ctx, r.gm, id, delay)
		if err != nil {
			return false, err
		}
		if ok {
			if e.Generators, err = r.generators(ctx, id); err != nil {
				return false, err
			}
			e.Lights = r.lights(ctx, id)
			effects[key] = e
			return true, nil
		}
	}
	fx, err := r.effect(ctx, id, effects)
	return fx != nil, err
}

// locationReplace is the effect location `replace` (murmur3("replace")): the marker the caller
// passes, for the translocator's active effect the owner marker (fx_root, decoder CONFIRMED).
var locationReplace = uint32(mapvar.LabelHash("replace"))

// activeLocations maps each location the active effect's systems name to the Spartan body marker
// it plays at (spartanBodyMarkers): `replace` to the owner marker's, another to the marker of that
// StringID. Nil when none resolves.
func activeLocations(fx ShotEffect, ownerMarker uint32) map[string]string {
	out := map[string]string{}
	for _, s := range fx.Systems {
		v, err := strconv.ParseUint(s.Location, 16, 32)
		if err != nil {
			continue
		}
		loc := uint32(v)
		if loc == locationReplace {
			loc = ownerMarker
		}
		for name, id := range spartanBodyMarkers {
			if id == loc {
				out[s.Location] = name
			}
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}
