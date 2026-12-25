// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shieldEventShell3d.ts — THE SHIELD'S EVENTS ON THE BODY: the break, the recharge, the overshield
 * and the despawn, each drawn by its effect's own shield generator over the Spartan's meshes.
 * PORTED from infinite-library c8fdc47 (`internal/viewer/web/shield.js`, docs/SOLVED.md "Shield
 * overlay", the trigger table); the generators come from the weapon library's `shield_events`
 * (Go `weapons.ShieldEvents`).
 *
 * The pass doubles the body's meshes, as the hit's shell does (`bodyShell3d`, `shellSources3d`:
 * skinned pieces and rigid accessories alike), with the
 * generator's traced programs: the vertex program (66fd2829) pushes each vertex along its world
 * normal by the extrusion, then by the oscillation (two noise reads at the extruded point's Halo
 * coordinates); the pixel program (f863791a) is the hit's (`shieldGenerator3d`), with one hit
 * centered on the event's point and the hit blob (`useHitBlob`) sampled at (u, distance / radius).
 * The 13 properties are evaluated on the CPU each frame from the engine's inputs (`eventInputs`).
 *
 * The play's age is a function of the frame (`BodyFx3d` reads it from the film: the time since the
 * shield reached 0, since its rise began, since the overshield's episode began): stepping or
 * seeking draws the same look at the same frame.
 *
 * INFERRED (The Library's stand-ins, kept): impactTime in seconds, systemAge normalized; the shield
 * vitality fed per event (0 at the break and the recharge's start, 1 otherwise; no event generator on
 * the Spartan reads it, only the impact efge 70e04608 does, `bodyShell3d`); damage inputs 0;
 * effect scales 1; the event's point: the body's center for fx_root (the break; the marker is not
 * in the view's Spartan models), else the biped's origin.
 */
import * as THREE from 'three'

import {
  colorAt,
  propertyAt,
  shieldExposure,
  termColor,
  type GeneratorColor,
  type GeneratorProperty,
  type ShieldEventLook,
  type ShieldEventName,
  type ShieldGenerator,
  type ShieldHealthLook,
} from './shieldGenerator3d'
import { CAMO_OVERLAY_ORDER } from './activeCamo3d'
import { particleBlendOf } from './particleDraw3d'
import { shellDouble, shellSources } from './shellSources3d'
import { drawOnce } from './singlePass3d'

/**
 * The events' pass draws after a cloaking body's camo overlay (`CAMO_OVERLAY_ORDER`), which writes the
 * scene copy taken before any transparent pass over the body at alpha = the camo amount: drawn
 * before it, the camo activate effect's flood (effe b6c254ee event 3, played while the cloak ramps
 * in) was covered by it. In the game the flood shows over the cloaking body (the 2026-12-16 clip);
 * that the game's generator pass draws after its camo pass is INFERRED from that.
 */
export const EVENT_SHELL_ORDER = CAMO_OVERLAY_ORDER + 1

/** One event playing on a body: its look and its age (s) since the event began. */
export interface ShieldEventPlay {
  look: ShieldEventLook
  age: number
  /** The body's life slot (the camo readout's key; absent in tests that do not need it). */
  slot?: number
}

/**
 * One body in the camo activate effect's shield event, on `window.__it3dCamoShield` for the theater
 * tool (as `__it3dPings`; never infer it from pixels): its slot, the age (s) since the camo use, the
 * shell's visibility, and what the pass sent the shader: each color term's largest channel (before
 * the exposure term) and the generator's exposure amount.
 */
export interface CamoShieldRow {
  slot: number
  age: number
  visible: boolean
  edge: number
  flat: number
  center: number
  plasmaEdge: number
  hit: number
  exposureAmount: number
  /** What else decides whether the pass reaches the screen: its noise inputs, hit sphere and draw state. */
  pass: Record<string, unknown>
}

const loaded = (t: unknown): boolean => Boolean((t as THREE.Texture | null)?.image)

/** passReadout: the pass's noise, hit and draw state, for the `__it3dCamoShield` row. */
function passReadout(shell: ShieldEventShell): Record<string, unknown> {
  const u = shell.material.uniforms
  const first = shell.meshes[0]
  const at = new THREE.Vector3()
  if (first) new THREE.Box3().setFromObject(first).getCenter(at)
  let shown = true
  for (let o: THREE.Object3D | null = first ?? null; o; o = o.parent) shown &&= o.visible
  return {
    blendMode: u.uBlendMode.value,
    noise1: loaded(u.uNoise1.value), noise2: loaded(u.uNoise2.value),
    hitBlob: loaded(u.uHitBlob.value), useHitBlob: u.uUseHitBlob.value,
    plasma: (u.uPlasma.value as THREE.Vector4).toArray(),
    plasmaShape: (u.uPlasmaShape.value as THREE.Vector4).toArray(),
    plasmaBand: (u.uPlasmaBand.value as THREE.Vector4).toArray(),
    hitRadius: u.uHitRadius.value, hitPos: (u.uHitPos.value as THREE.Vector3).toArray(),
    exposure: u.uExposure.value, extrude: u.uExtrude.value,
    meshes: shell.meshes.length, meshCenter: at.toArray(), shownWithParents: shown,
    renderOrder: first?.renderOrder, layers: first?.layers.mask, inScene: Boolean(first?.parent),
  }
}

const camoRows = new Map<ShieldEventShell, CamoShieldRow>()

/** publishCamoRows: the bodies in a camo shield event now, on `window.__it3dCamoShield`. */
function publishCamoRows(): void {
  if (typeof window === 'undefined') return
  ;(window as { __it3dCamoShield?: CamoShieldRow[] }).__it3dCamoShield = [...camoRows.values()]
}

const peak = (c: THREE.Color): number => Math.max(c.r, c.g, c.b)

/** noteCamo: records (a camo play) or drops (anything else) `shell`'s readout row. */
function noteCamo(shell: ShieldEventShell, play: ShieldEventPlay | null): void {
  if (play?.look.name !== 'camo') {
    if (camoRows.delete(shell)) publishCamoRows()
    return
  }
  const u = shell.material.uniforms
  camoRows.set(shell, {
    slot: play.slot ?? -1,
    age: play.age,
    visible: shell.meshes.some((m) => m.visible),
    edge: peak(u.uEdgeCol.value as THREE.Color),
    flat: peak(u.uFlatCol.value as THREE.Color),
    center: peak(u.uCenterCol.value as THREE.Color),
    plasmaEdge: peak(u.uPlasmaEdgeCol.value as THREE.Color),
    hit: peak(u.uHitCol.value as THREE.Color),
    exposureAmount: (shell.material.userData.exposureAmount as number | undefined) ?? 1,
    pass: passReadout(shell),
  })
  publishCamoRows()
}

export interface ShieldEventShell {
  /** The doubles, index-aligned with the copy's shell sources (`shellSources3d`): skinned and rigid. */
  meshes: THREE.Mesh[]
  material: THREE.ShaderMaterial
  root: THREE.Object3D
  /** The body's center in the root's frame (its rest bounds): fx_root's stand-in on a copy with no `b_pelvis`. */
  center: THREE.Vector3
  /**
   * The copy's `b_pelvis` bone, null without one: the Spartan's fx_root marker (infinite-library
   * equipment-activate-effects.md section 7, CONFIRMED), where an event placed at fx_root centers
   * its hit, following the animated pose.
   */
  pelvis?: THREE.Object3D | null
}

/** The bone the Spartan's fx_root marker sits on. */
export const FX_ROOT_BONE = 'b_pelvis'

const VERTEX = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
uniform float uExtrude;
uniform float uOscillation;
uniform float uOscScale;
uniform float uOscScroll;
uniform sampler2D uNoise1;
uniform sampler2D uNoise2;
varying vec3 vWorld;
varying vec2 vUv;
varying float vFacing;
void main() {
  #include <beginnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>
  vec4 wp = modelMatrix * vec4(transformed, 1.0);
  vec3 n = normalize(mat3(modelMatrix) * objectNormal);
  // The distance to the hit point is taken before the extrusion (TEXCOORD1.w).
  vWorld = wp.xyz;
  // The extrusion along the world normal, then the oscillation: two noise reads at the extruded
  // point's Halo coordinates (x, y, z) = (x, -z, y) (66fd2829 lines 1267-1297).
  vec3 p = wp.xyz + n * uExtrude;
  vec3 h = vec3(p.x, -p.z, p.y);
  float s1 = textureLod(uNoise1, vec2(uOscScale * h.x + uOscScroll, uOscScroll + uOscScale * h.y), 0.0).r;
  float s2 = textureLod(uNoise2, vec2(uOscScale * h.y - uOscScroll * 1.07, uOscScroll * 1.08 + uOscScale * h.z), 0.0).r;
  p += n * ((s1 - 1.0 + s2) * uOscillation);
  // TEXCOORD0.w: N.V, 1 facing the camera, 0 at the silhouette.
  vFacing = -dot(normalize(p - cameraPosition), n);
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`

const FRAGMENT = /* glsl */ `
uniform sampler2D uNoise1;
uniform sampler2D uNoise2;
uniform sampler2D uHitBlob;
uniform float uTime;
uniform vec4 uEdgeBand;
uniform vec4 uPlasmaBand;
uniform vec4 uNoiseScale;
uniform vec4 uPlasma;
uniform vec4 uPlasmaShape;
uniform int uBlendMode;
uniform bool uUseHitBlob;
uniform vec3 uHitPos;
uniform float uHitRadius;
uniform vec3 uHitCol;
uniform vec3 uEdgeCol;
uniform vec3 uCenterCol;
uniform vec3 uPlasmaEdgeCol;
uniform vec3 uFlatCol;
uniform float uExposure;
varying vec3 vWorld;
varying vec2 vUv;
varying float vFacing;
float band(float nv, vec4 b) {
  return clamp(min(b.z * (nv - b.x), b.w * (nv - b.y)), 0.0, 1.0);
}
// The game's pow is exp2(log2(b) * e) (f863791a:606-608, 655-657): a black base stays exactly 0
// at any exponent, so the noise's black texels never draw (infinite-library shield-break.md).
float spow(float b, float e) {
  return b <= 0.0 ? 0.0 : pow(b, e);
}
void main() {
  float nv = vFacing;
  float edge = pow(band(nv, uEdgeBand), 4.0);
  float pmask = band(nv, uPlasmaBand);
  float d = distance(vWorld, uHitPos) / max(uHitRadius, 1e-6);
  float near = clamp(1.0 - d, 0.0, 1.0);
  float s = uTime * uPlasmaShape.y;
  vec2 uv1 = vec2(uPlasmaShape.x * vUv.x * uNoiseScale.x + s / 12.0, uPlasmaShape.x * vUv.y * uNoiseScale.y + s / 13.0);
  vec2 uv2 = vec2(uPlasmaShape.x * vUv.x * uNoiseScale.z - s / 11.0, uPlasmaShape.x * vUv.y * uNoiseScale.w + s / 17.0);
  float p1 = spow(texture2D(uNoise1, uv1).r, uPlasma.y) * uPlasma.x;
  float p2 = spow(texture2D(uNoise2, uv2).r, uPlasma.w) * uPlasma.z;
  float plasma = 0.0;
  if (uBlendMode == 0) plasma = spow(clamp(1.0 - abs(p1 - p2), 0.0, 1.0), mix(uPlasmaShape.z, uPlasmaShape.w, pmask));
  else if (uBlendMode == 1) plasma = clamp(p1 + p2, 0.0, 1.0);
  else if (uBlendMode == 2) plasma = clamp(p1 - p2, 0.0, 1.0);
  else if (uBlendMode == 3) plasma = clamp(p1 * p2, 0.0, 1.0);
  else if (uBlendMode == 4) plasma = clamp(p1, 0.0, 1.0);
  vec3 hit = uHitCol * near;
  if (uUseHitBlob) hit *= texture2D(uHitBlob, vec2(vUv.x, d)).rgb;
  vec3 col = edge * uEdgeCol + uFlatCol + (mix(uCenterCol, uPlasmaEdgeCol, pmask) + hit) * plasma;
  // The HDR color times the exposure term (shieldExposure); the output pass exposes and tone maps it.
  gl_FragColor = vec4(col * uExposure, 1.0);
}`

/**
 * passMaterial: a generator pass's material (the events' and the health pass's: one
 * program, the generator shader a1a016e3's traced vertex and pixel programs).
 */
function passMaterial(side: THREE.Side = THREE.FrontSide): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    uniforms: {
      uExtrude: { value: 0 }, uOscillation: { value: 0 }, uOscScale: { value: 0 }, uOscScroll: { value: 0 },
      uNoise1: { value: null }, uNoise2: { value: null }, uHitBlob: { value: null }, uTime: { value: 0 },
      uEdgeBand: { value: new THREE.Vector4() }, uPlasmaBand: { value: new THREE.Vector4() },
      uNoiseScale: { value: new THREE.Vector4() }, uPlasma: { value: new THREE.Vector4() },
      uPlasmaShape: { value: new THREE.Vector4() }, uBlendMode: { value: 0 }, uUseHitBlob: { value: false },
      uHitPos: { value: new THREE.Vector3() }, uHitRadius: { value: 1 }, uHitCol: { value: new THREE.Color() },
      uEdgeCol: { value: new THREE.Color() }, uCenterCol: { value: new THREE.Color() },
      uPlasmaEdgeCol: { value: new THREE.Color() }, uFlatCol: { value: new THREE.Color() }, uExposure: { value: 1 },
    },
    transparent: true,
    side,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthFunc: THREE.LessEqualDepth,
    // Over the armor, at the same depth (bodyShell3d's own shell carries the same offset): without
    // it this pass and the body's other additive shell can tie on depth and z-fight.
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    toneMapped: false,
  })
  material.onBeforeRender = (renderer) => {
    material.uniforms.uExposure.value = shieldExposure(material.userData.exposureAmount ?? 1, renderer.toneMappingExposure)
  }
  return drawOnce(material)
}

/**
 * The events whose generator is single sided (the tag's "Double sided" flag, `libtool shieldgen`):
 * the overshield's 5567ff61; the break, the recharge and the camo activation draw both sides. Fixed
 * when the pass is made, before the library is read: a side set at the first play would link then.
 */
const SINGLE_SIDED_EVENTS: ReadonlySet<BodyEventName> = new Set<BodyEventName>(['overshield'])

/** eventSide: the faces event `name`'s pass draws. */
export function eventSide(name: BodyEventName): THREE.Side {
  return SINGLE_SIDED_EVENTS.has(name) ? THREE.FrontSide : THREE.DoubleSide
}

/** makeEventShell doubles `root`'s meshes (a Spartan copy, `shellSources3d`) with event `name`'s pass, hidden. */
export function makeEventShell(root: THREE.Object3D, name: BodyEventName = 'break'): ShieldEventShell {
  const material = passMaterial(eventSide(name))
  const sources = shellSources(root)
  const bounds = new THREE.Box3()
  for (const src of sources) {
    src.geometry.computeBoundingBox()
    if (src.geometry.boundingBox) bounds.union(src.geometry.boundingBox)
  }
  const meshes = sources.map((src) => shellDouble(src, material))
  for (const m of meshes) m.renderOrder = EVENT_SHELL_ORDER
  return {
    meshes, material, root,
    center: bounds.isEmpty() ? new THREE.Vector3() : bounds.getCenter(new THREE.Vector3()),
    pelvis: root.getObjectByName(FX_ROOT_BONE) ?? null,
  }
}

/** releaseEventShell removes the pass and disposes its material (the geometry belongs to the source). */
export function releaseEventShell(shell: ShieldEventShell): void {
  if (camoRows.delete(shell)) publishCamoRows()
  for (const m of shell.meshes) m.removeFromParent()
  shell.material.dispose()
}

/**
 * The events a living body draws a pass for, one pass each. In the game every shield effect is its
 * own pass (docs/research/player-shield-effects.md), so a break under a running camo activation or
 * overshield draws both. The despawn (Rez Out, effe 12ee4054) has no pass here: the living body is
 * hidden at death and the corpse copy (`corpses3d`) carries no shell (docs/TODO.md).
 */
export const BODY_EVENTS = ['break', 'recharge', 'overshield', 'camo'] as const satisfies readonly ShieldEventName[]
export type BodyEventName = (typeof BODY_EVENTS)[number]

/** The events' passes over one body: one `ShieldEventShell` per `BODY_EVENTS` entry, index-aligned. */
export interface ShieldEventShells {
  root: THREE.Object3D
  passes: ShieldEventShell[]
}

/**
 * makeEventShells: one hidden events pass per `BODY_EVENTS` entry over `root` (a Spartan copy).
 * Made with the body, so the warm-up links their one program (CLAUDE.md, "Anything new that
 * draws"); each pass doubles only the body's own pieces (the others' doubles carry noOutline).
 */
export function makeEventShells(root: THREE.Object3D): ShieldEventShells {
  return { root, passes: BODY_EVENTS.map((name) => makeEventShell(root, name)) }
}

/** releaseEventShells releases every pass of `shells`. */
export function releaseEventShells(shells: ShieldEventShells): void {
  for (const p of shells.passes) releaseEventShell(p)
}

/**
 * showEventShells draws each live play of `plays` on its kind's pass, at the same time; a pass whose
 * kind has no play is hidden. At most one play per kind is expected (`BodyFx3d.eventsAt`); a second
 * of the same kind is ignored.
 */
export function showEventShells(shells: ShieldEventShells, plays: readonly ShieldEventPlay[], team: THREE.Color, gameTime: number): void {
  for (let i = 0; i < BODY_EVENTS.length; i++) {
    let play: ShieldEventPlay | null = null
    for (const p of plays) if (p.look.name === BODY_EVENTS[i]) { play = p; break }
    showEventShell(shells.passes[i], play, team, gameTime)
  }
}

/** The engine's generator inputs (Go `generatorInputs` order) by name. */
export interface EventInputs {
  shieldVitality: number
  gameTime: number
  impactTime: number
  systemAge: number
}

/**
 * eventInputs: the inputs the generator's properties read `age` seconds into the event (The
 * Library's shieldInputs): no damage, the event's shield vitality, impactTime the age times
 * inverseHitTime, systemAge the age over the event's duration (0 to 1; INFERRED, infinite-library
 * shield-break.md port bug #2: in seconds the break's fade ran 33% long).
 */
export function eventInputs(g: ShieldGenerator, name: string, age: number, gameTime: number, duration: number): EventInputs {
  return {
    shieldVitality: name === 'break' || name === 'recharge' ? 0 : 1,
    gameTime,
    impactTime: age * (g.inverseHitTime || 0),
    systemAge: duration > 0 ? age / duration : age,
  }
}

/** inputOf: the value of the input a property names (0 for damage, 1 for the effect scales). */
export function inputOf(p: GeneratorProperty, inputs: EventInputs): number {
  switch (p.input) {
    case 'shieldVitality': return inputs.shieldVitality
    case 'gameTime': return inputs.gameTime
    case 'impactTime': return inputs.impactTime
    case 'systemAge': return inputs.systemAge
    case 'effectScaleA':
    case 'effectScaleB': return 1
    default: return 0
  }
}

/** eventLive: the play draws at its age (past its delay, within its duration). */
export function eventLive(play: ShieldEventPlay): boolean {
  const t = play.age - play.look.delay
  return t >= 0 && t < play.look.duration
}

const OWN = new THREE.Color()
const FLAT = new THREE.Color()
const POINT = new THREE.Vector3()

const PASS_COLOR_TERMS = ['uEdgeCol', 'uFlatCol', 'uCenterCol', 'uPlasmaEdgeCol', 'uHitCol'] as const

/**
 * passDark: every color term the pass's fragment writes (edge, flat, plasma center, plasma edge,
 * hit) is zero, so its output is zero whatever the plasma and bands compute — an additive draw of
 * nothing. A pass in that state is not shown (a pure skip, no look change).
 */
function passDark(material: THREE.ShaderMaterial): boolean {
  const u = material.uniforms
  for (const name of PASS_COLOR_TERMS) {
    const c = u[name].value as THREE.Color
    if (c.r !== 0 || c.g !== 0 || c.b !== 0) return false
  }
  return true
}

/**
 * showEventShell draws `play` on the body (hidden for null or a play past its time): its
 * properties at its age, its hit centered on its point, `team` in the team color's slot.
 */
export function showEventShell(shell: ShieldEventShell, play: ShieldEventPlay | null, team: THREE.Color, gameTime: number): void {
  const on = play !== null && eventLive(play)
  for (const m of shell.meshes) m.visible = on
  if (!on || !play) {
    noteCamo(shell, null)
    return
  }
  const { look } = play
  const g = look.gen
  const age = play.age - look.delay
  const inputs = eventInputs(g, look.name, age, gameTime, look.duration)
  const at = (p: GeneratorProperty) => propertyAt(p, inputOf(p, inputs)) ?? 0
  const u = setPass(shell.material, g, look, at, (c) => inputOf(c, inputs), team, gameTime)
  if (look.marker === 'fx_root' && shell.pelvis) {
    // fx_root is the pelvis bone: its posed world position (ancestors updated, children not).
    shell.pelvis.updateWorldMatrix(true, false)
    POINT.setFromMatrixPosition(shell.pelvis.matrixWorld)
  } else {
    shell.root.updateWorldMatrix(true, false)
    if (look.marker === 'fx_root') POINT.copy(shell.center)
    else POINT.set(0, 0, 0)
    POINT.applyMatrix4(shell.root.matrixWorld)
  }
  ;(u.uHitPos.value as THREE.Vector3).copy(POINT)
  if (passDark(shell.material)) for (const m of shell.meshes) m.visible = false
  noteCamo(shell, play)
}

/**
 * generatorBlend sets `material`'s blend to generator `g`'s alpha blend mode (efge generator +0x64;
 * an older library's `additive` stands for mode 1), using the game's own per-rank table
 * (`particleBlendOf`, particleDraw3d.ts) rather than a hand-picked pair of ranks: the census found 63
 * shield generators at rank 1 (additive, One / One, Add) and one armor shield shell at rank 4
 * (double_multiply, DestColor / SrcColor, Add). A generator with no known mode (`g.alphaBlendMode`
 * undefined and `g.additive` false) keeps the material's existing blend untouched — unknown is not
 * the same as opaque. Blending is draw state, not part of the program: no new link.
 *
 * Rank 1 unchanged from before this table: the prior code already used One / One for mode 1 (its
 * only documented factors; no SrcAlpha term was ever used here for rank 1). Rank 4 is the one real
 * change this table makes to a shield generator: before, any mode other than 1 or 9 fell through and
 * kept the material's additive (One / One) blend, so the armor shield shell's rank 4 generator drew
 * additive instead of its own DestColor / SrcColor multiply. The pixel program (shbc f863791a, the
 * shader's only one) stores alpha 1.0 as a constant, so no alpha-channel fade term is lost by this
 * change; rank 1 and 9 draw identically either way since SrcAlpha == 1 there too.
 */
export function generatorBlend(material: THREE.Material, g: ShieldGenerator): void {
  const mode = g.alphaBlendMode ?? (g.additive ? 1 : -1)
  if (mode < 0) return
  const entry = particleBlendOf(mode)
  material.blending = THREE.CustomBlending
  material.blendEquation = entry.equation
  material.blendSrc = entry.src
  material.blendDst = entry.dst
}

/**
 * setPass sets the generator `g`'s uniforms on a pass `material`: its textures, bands, noise and
 * plasma, its extrusion and oscillation, and its color terms, each property's value from `at`, each
 * color property's input from `colorInput`. Answers the uniforms (the caller places the hit).
 */
function setPass(material: THREE.ShaderMaterial, g: ShieldGenerator, look: { noise1: THREE.Texture; noise2: THREE.Texture; hitBlob: THREE.Texture | null },
  at: (p: GeneratorProperty) => number, colorInput: (c: GeneratorColor) => number, team: THREE.Color, gameTime: number): Record<string, THREE.IUniform> {
  const table = g.colors ?? []
  const own = (c: GeneratorColor | undefined) => (c ? colorAt(c, table, colorInput(c), OWN) : null)
  const u = material.uniforms
  material.userData.exposureAmount = g.exposureAmount
  generatorBlend(material, g)
  u.uExtrude.value = at(g.extrusionDistance)
  u.uOscillation.value = at(g.oscillationAmplitude)
  u.uOscScale.value = g.oscillationTextureScale ?? 0
  // A fixed offset: the vertex program adds oscillationScrollSpeed itself, with no time factor (66fd2829 %605-%614).
  u.uOscScroll.value = g.oscillationScrollSpeed ?? 0
  u.uNoise1.value = look.noise1
  u.uNoise2.value = look.noise2
  u.uHitBlob.value = look.hitBlob
  u.uUseHitBlob.value = g.useHitBlob === true && look.hitBlob !== null
  u.uTime.value = gameTime
  ;(u.uEdgeBand.value as THREE.Vector4).set(g.edgeOuterFadeRadius, g.edgeInnerFadeRadius, g.edgeScaleOuter, g.edgeScaleInner)
  ;(u.uPlasmaBand.value as THREE.Vector4).set(g.plasmaOuterFadeRadius, g.plasmaInnerFadeRadius, g.plasmaEdgeScaleOuter, g.plasmaEdgeScaleInner)
  ;(u.uNoiseScale.value as THREE.Vector4).set(g.noise1UScale, g.noise1VScale, g.noise2UScale, g.noise2VScale)
  ;(u.uPlasma.value as THREE.Vector4).set(g.plasma0Intensity, g.plasma0Sharpness, g.plasma1Intensity, g.plasma1Sharpness)
  ;(u.uPlasmaShape.value as THREE.Vector4).set(g.plasmaTileScale, g.plasmaScrollSpeed, g.plasmaCenterSharpness, g.plasmaEdgeSharpness)
  u.uBlendMode.value = g.noiseBlendMode
  u.uHitRadius.value = Math.max(1e-6, at(g.hitRadius))
  const desat = at(g.colorOverrideDesaturation)
  termColor(g, g.edgeColorMode, at(g.edgeGlowIntensity), team, u.uEdgeCol.value as THREE.Color, own(g.edgeGlowColor), desat)
  termColor(g, g.plasmaCenterColorMode, at(g.plasmaCenterIntensity), team, u.uCenterCol.value as THREE.Color, own(g.plasmaColor), desat)
  termColor(g, g.plasmaEdgeColorMode, at(g.plasmaEdgeIntensity), team, u.uPlasmaEdgeCol.value as THREE.Color, own(g.plasmaEdgeColor), desat)
  termColor(g, g.hitColorMode, at(g.hitIntensity), team, u.uHitCol.value as THREE.Color, own(g.impactColor), desat)
  termColor(g, g.flatColorMode, at(g.flatColorIntensity), team, u.uFlatCol.value as THREE.Color, FLAT.fromArray(g.flatColor), desat)
  return u
}

/**
 * The biped's health pass (Go `weapons.ShieldHealth`; infinite-library shield-break.md, "The +0x30
 * writer, found"): the Spartan's `health` attachment's shield generator (efge 89f05d91) over the
 * body's meshes, or over the first-person rig's arm meshes. Its effect scales are the biped
 * functions the attachment names (`healthScales`): A of shield_effects_vitality, the shield at the
 * frame, 0 on an empty and on a full shield; B = fx_camo, 1 - active_camouflage. Every intensity is
 * its curve of A times A, the extrusion a curve of A, the colors curves of B: the hex net shows while
 * the shield is partly down, strongest near a tenth of it. Its hit intensity is a constant 0: it
 * places no hit.
 */
export interface HealthPlay {
  look: ShieldHealthLook
  /** The effect scales A and B (0..1). */
  a: number
  b: number
}

/** A pass of the health generator over a body's or a rig's meshes. */
export interface HealthShell {
  /** The doubles, index-aligned with the sources (`shellSources3d`): skinned and rigid. */
  meshes: THREE.Mesh[]
  material: THREE.ShaderMaterial
}

/**
 * makeHealthShell doubles `root`'s meshes that `keep` accepts (`shellSources3d`: skinned pieces and
 * rigid accessories, the other passes' doubles, which carry noOutline, excepted) with the health
 * pass, hidden: made with the body or the rig, so the warm-up links its program (CLAUDE.md,
 * "Anything new that draws").
 */
export function makeHealthShell(root: THREE.Object3D, keep: (m: THREE.Mesh) => boolean = () => true): HealthShell {
  const material = passMaterial()
  const meshes = shellSources(root, keep).map((src) => shellDouble(src, material))
  return { meshes, material }
}

/** releaseHealthShell removes the pass and disposes its material (the geometry belongs to the source). */
export function releaseHealthShell(shell: HealthShell): void {
  for (const m of shell.meshes) m.removeFromParent()
  shell.material.dispose()
}

/** healthInput: the value of the input a health property names (the effect scales; 0 otherwise). */
function healthInput(name: string | undefined, play: HealthPlay): number {
  return name === 'effectScaleA' ? play.a : name === 'effectScaleB' ? play.b : 0
}

/** showHealthShell draws `play` on the pass (hidden for null or a scale A of 0: the attachment is off). */
export function showHealthShell(shell: HealthShell, play: HealthPlay | null, team: THREE.Color, gameTime: number): void {
  const on = play !== null && play.a > 0
  for (const m of shell.meshes) m.visible = on
  if (!on || !play) return
  const at = (p: GeneratorProperty) => propertyAt(p, healthInput(p.input, play), p.combineInput !== undefined ? healthInput(p.combineInput, play) : undefined) ?? 0
  setPass(shell.material, play.look.gen, play.look, at, (c) => healthInput(c.input, play), team, gameTime)
  // Camo (B = 0) colors every term black: the pass outputs nothing and is not shown (a pure skip).
  if (passDark(shell.material)) for (const m of shell.meshes) m.visible = false
}