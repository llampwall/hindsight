// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * flatDraw3d.ts: OUR OWN DRAW PATH, for every kind of mesh in every pass (the `flatDraw` console knob).
 *
 * WHY. Three r170 works out each draw again each frame: it walks 70 to 120 uniforms per material switch
 * through a setter each, numbers the texture units afresh, and looks up the vertex array. A frame has
 * about 500 draws, so the drawing thread spends most of its time on answers that did not change
 * (docs/RETAINED-RENDERER.md).
 *
 * WHAT IT DOES. Three draws an object the first time. This then keeps what three settled on: the program,
 * the vertex array, and for the program a flat table of its uniforms (`ProgState`). From then on:
 *  - a program's camera, light, fog and shared values go out once per render call and camera, not per material, and a value
 *    many programs share is read once for all of them (`Watch`), and sent only to those that do not hold it yet;
 *  - a material sends only its own values, and of those only the ones the program does not already hold;
 *  - each sampler of a program keeps one texture unit for good, so a texture that is already bound there
 *    costs a comparison;
 *  - the matrices are compared as the 32-bit values the card gets.
 * Values are READ every time a material comes up, by three's own rule for when (`refresh`), so a changed
 * uniform is never missed: what is saved is the walk and the sending.
 *
 * Three stays in charge of the scene, the order of draws, compiling and every texture upload. Whatever a
 * record cannot prove still valid goes to three, which draws it as before and is recorded again.
 *
 * TWO OWNERS. Three keeps its own memory of each program's uniforms (`SingleUniform.cache`). A program is
 * held by one side at a time: taking it over makes the other side's memory stale (`takeForThree`,
 * `takeForFlat`), so neither ever skips a value the other changed.
 *
 * Needs the build-time patch of three (`web/threeInternals.ts`). Without it (the dev server) three draws
 * everything.
 */
import * as THREE from 'three'

import { DrawItem, projectItems, type ListItem } from './drawItems3d'
import { namePieces, pieceStream } from './pieceStream3d'

export interface FlatDrawStats {
  /** Draws taken by this path, and by three, in the last whole frame; three's by reason since `reset`. */
  flat: number
  three: number
  why: Record<string, number>
  /** Materials taken as still whose values moved, by material and uniform (every material under `verify`). */
  moved: Record<string, number>
  /** How often a still material's list of textures was made again because one of them was uploaded anew or disposed. */
  repins: number
  patched: boolean
  reset(): void
}

/** The switch, read at each draw. */
export const flatDrawState = { on: false, verify: false }

declare global {
  interface Window { __it3dFlatDraw?: FlatDrawStats }
}

type DrawOne = (object: THREE.Object3D, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group: ListItem['group']) => void
interface UniformBox { value: unknown; needsUpdate?: boolean }
type Boxes = Record<string, UniformBox>
interface Entry { id: string | number; type?: number; size?: number; addr?: WebGLUniformLocation; cache?: unknown[]; seq?: Entry[]; setValue(gl: WebGL2RenderingContext, v: unknown, t?: unknown): void }
interface Program { id: number; program: WebGLProgram; getUniforms(): { seq: Entry[]; map: Record<string, Entry | undefined> } }
interface Textures {
  setTexture2D(t: THREE.Texture, unit: number): void
  setTexture2DArray(t: THREE.Texture, unit: number): void
  setTexture3D(t: THREE.Texture, unit: number): void
  setTextureCube(t: THREE.Texture, unit: number): void
}
interface Internals {
  readonly renderState: { state: { lights: { state: { version: number } } } } | null
  readonly textures: Textures
  readonly materials: { refreshMaterialUniforms(u: Boxes, m: THREE.Material, pixelRatio: number, height: number, transmission: unknown): void; refreshFogUniforms(u: Boxes, fog: unknown): void }
  /** Three's buffers: `update` puts an attribute (or an index) whose version moved on the card. */
  readonly attributes: { update(a: THREE.BufferAttribute, bufferType: number): void }
  readonly clippingEnabled: boolean
  readonly envMaps: { get(t: unknown): unknown }
  readonly cubeMaps: { get(t: unknown): unknown }
  /** Our own way through a scene's list and through a draw list (`drawItems3d`); null: three's. */
  items: { project: typeof projectItems; draw(list: readonly ListItem[], scene: THREE.Scene, camera: THREE.Camera, one: DrawOne): boolean } | null
  /** Three's current material and camera: unknown, so its next draw sends everything. */
  forget(): void
  /** Empties the stacks of renders begun and not finished; how many there were. */
  unwind(): number
}
type MatProps = Record<string, unknown> & { currentProgram?: Program; uniforms?: Boxes; uniformsList?: Entry[] | null; __version?: number; receiveShadow?: boolean }

const F1 = 0, F2 = 1, F3 = 2, F4 = 3, M3 = 4, M4 = 5, I1 = 6, TEX = 7, OTHER = 8, LAMPS = 9, CLIP = 10
const KIND: Record<number, number> = { 0x1406: F1, 0x8b50: F2, 0x8b51: F3, 0x8b52: F4, 0x8b5b: M3, 0x8b5c: M4, 0x1404: I1, 0x8b56: I1 }
const FLOATS = [1, 2, 3, 4, 9, 16, 1, 0, 0, 0, 0]
/** Sampler types by how three binds them: 0 a 2D texture, 1 an array, 2 a volume, 3 a cube. */
const SAMPLER: Record<number, number> = {
  0x8b5e: 0, 0x8d66: 0, 0x8dca: 0, 0x8dd2: 0, 0x8b62: 0, 0x8dc1: 1, 0x8dcf: 1, 0x8dd7: 1, 0x8dc4: 1, 0x8b5f: 2, 0x8dcb: 2, 0x8dd3: 2, 0x8b60: 3, 0x8dcc: 3, 0x8dd4: 3, 0x8dc5: 3,
}

/** The uniforms three points at the render state's own light arrays: one value for every lit material of a render call. */
const LIGHTS = new Set(['ambientLightColor', 'lightProbe', 'directionalLights', 'directionalLightShadows', 'pointLights', 'pointLightShadows', 'spotLights', 'spotLightShadows', 'rectAreaLights',
  'hemisphereLights', 'ltc_1', 'ltc_2', 'directionalShadowMap', 'directionalShadowMatrix', 'spotShadowMap', 'spotLightMatrix', 'spotLightMap', 'pointShadowMap', 'pointShadowMatrix'])

/** The uniforms three fills from the scene's fog in every material that takes part in it: one value for a program. */
const FOG = ['fogColor', 'fogNear', 'fogFar', 'fogDensity']

/** Values three writes into a material's own uniforms from the scene: a still material's copy still follows them. */
const FOLLOWED = new Set([...LIGHTS, ...FOG, 'envMap', 'envMapIntensity', 'envMapRotation'])

/** The uniforms three fills from a lit material's own fields. */
const BUILT_IN = new Set([...Object.keys(THREE.ShaderLib.physical.uniforms), ...Object.keys(THREE.ShaderLib.basic.uniforms)])

/** One uniform of a program: how it is sent, where its last value sits (`at`), the texture unit of a sampler. */
interface Slot { entry: Entry; id: string; kind: number; at: number; loc: WebGLUniformLocation | null; unit: number; count: number; bind: number }

/** One number, vector or matrix of a light array: which light, which of its fields (null: the array holds the value itself). */
interface Leaf extends Slot { light: number; field: string | null }
/** A light array's numbers as they stood in one epoch, in the order of a program's leaves; `moved` as a `Watch` has it. */
interface Lamps { epoch: number; moved: number; readonly was: Float64Array }
/**
 * THE LIGHT ARRAYS (`pointLights` and its like: 26 numbers, vectors and matrices in each of 175 programs on Live Fire). Three writes
 * them when a render starts and hands every program all of them through a setter each. Here they are read once an epoch, and a
 * program that holds an older one takes the values that differ.
 */
interface LampSlot extends Slot { leaves: Leaf[]; key: string; from: object | null; lamps: Lamps | null; sent: number }
/** leavesOf: a light array's entry taken apart, or null when it holds something else than an array of values or of plain structs. */
function leavesOf(e: Entry): Leaf[] | null {
  const out: Leaf[] = []
  const leaf = (x: Entry, light: number, field: string | null): boolean => {
    const kind = x.type === undefined || x.seq !== undefined || (x.size ?? 1) !== 1 ? undefined : KIND[x.type]
    if (kind === undefined) return false
    out.push({ entry: x, id: `${light}.${field ?? ''}`, kind, at: 0, loc: x.addr ?? null, unit: -1, count: 1, bind: 0, light, field })
    return true
  }
  if (e.seq === undefined) return e.size === 1 && leaf(e, 0, null) ? out : null
  for (const one of e.seq) {
    if (typeof one.id !== 'number' || one.seq === undefined) return null
    for (const x of one.seq) if (!leaf(x, one.id, String(x.id))) return null
  }
  return out
}

/**
 * A material's clip planes as the camera sees them. Three works them out again at every draw and sends them with every material;
 * a map's materials all wear one array, so here it is worked out once a look and goes to each program once. `moved` as a `Watch` has it.
 */
interface Clip { look: number; moved: number; readonly values: Float32Array }

/** A slot the program's materials so far carry no value for. */
const ABSENT = { value: undefined }

/** One look: an epoch of one renderer, between two render hooks that may have changed a shared value. Within it such a value is read once. */
let look = 0
/** Counts the shared values found moved at a look. Both counts are every renderer's, as the watches are. */
let moves = 0
/** One uniform object many programs share, as it stood at its last look: `moved` is when it last differed, on the count of all such moves. */
interface Watch { look: number; moved: number; readonly kind: number; readonly box: UniformBox; readonly was: Float64Array; readonly at: number }
/** The watches by uniform object, one map for each kind of value it may be sent as. */
const watches = Array.from({ length: OTHER }, () => new WeakMap<UniformBox, Watch>())
/** Their last values, side by side: a full run is dropped, and lives as long as the watches that point into it. */
let run = new Float64Array(512)
let runUsed = 0
/** watchOf: the watch of a slot's shared uniform object; null for what three writes itself between draws, and what only its setters can send. */
function watchOf(s: Slot, box: UniformBox): Watch | null {
  if (s.kind === OTHER || s.kind === TEX || FOLLOWED.has(s.id) || BUILT_IN.has(s.id)) return null
  let w = watches[s.kind].get(box)
  if (w === undefined) {
    const n = FLOATS[s.kind]
    if (runUsed + n > run.length) { run = new Float64Array(512); runUsed = 0 }
    w = { look: -1, moved: 0, kind: s.kind, box, was: run, at: runUsed }
    run.fill(NaN, runUsed, runUsed += n)
    watches[s.kind].set(box, w)
  }
  return w
}

class ProgState {
  readonly slots: Slot[] = []
  readonly byId = new Map<string, Slot>()
  /** What the program holds now, as sent: NaN is unknown. */
  readonly held: Float64Array
  /** The shared uniform object of each slot while every material of the program has the same one; null once two differ. */
  readonly shared: (UniformBox | null | typeof ABSENT)[] = []
  gen = 0
  epoch = -1
  /** The look its shared values were last sent in, and the count of moves then. */
  look = -1
  seen = -1
  mine = false
  readonly mv = new Float32Array(16).fill(NaN)
  readonly mm = new Float32Array(16).fill(NaN)
  readonly mn = new Float32Array(9).fill(NaN)
  readonly locMv: WebGLUniformLocation | null
  readonly locMm: WebGLUniformLocation | null
  readonly locMn: WebGLUniformLocation | null
  /** The epoch in which it last took the three matrices of a thing whose own world matrix changes nothing: one set for all of those. */
  unmoved = -1
  /** The slots a draw asks for by name, found once: most draws ask for all of them. */
  readonly projection: Slot | undefined
  readonly view: Slot | undefined
  readonly eye: Slot | undefined
  readonly ortho: Slot | undefined
  readonly bindMat: Slot | undefined
  readonly bindInv: Slot | undefined
  readonly bones: Slot | undefined
  readonly batchMats: Slot | undefined
  readonly batchIds: Slot | undefined
  readonly batchColors: Slot | undefined
  readonly shadowed: Slot | undefined
  readonly exposure: Slot | undefined
  /** The light arrays, and the fog's slots with the fog they hold (`fogNow` in the installer). */
  readonly lamps: LampSlot[] = []
  readonly fogSlots: Slot[]
  fog = -1
  /** The clip planes' slot, and the planes the program holds. */
  readonly clip: Slot | undefined
  clipFrom: Clip | null = null
  clipSent = -1
  /** Why no draw of this program can be taken, or null. */
  readonly refused: string | null
  units = 0

  readonly program: Program

  constructor(program: Program) {
    this.program = program
    const { seq, map } = program.getUniforms()
    let floats = 0
    let refused: string | null = null
    // The object's own textures first, as three hands out units: the bones', then the batch's.
    const first = ['boneTexture', 'batchingTexture', 'batchingIdTexture', 'batchingColorTexture']
    const order = [...first.map((n) => map[n]).filter((e): e is Entry => e !== undefined), ...seq.filter((e) => !first.includes(String(e.id)))]
    const hasSampler = (e: Entry): boolean => (e.seq ? e.seq.some(hasSampler) : e.type !== undefined && SAMPLER[e.type] !== undefined)
    for (const entry of order) {
      const id = String(entry.id)
      const s: Slot = { entry, id, kind: OTHER, at: 0, loc: entry.addr ?? null, unit: -1, count: 1, bind: 0 }
      const leaves = LIGHTS.has(id) && (entry.seq !== undefined || entry.type === 0x8b5c) ? leavesOf(entry) : null
      if (leaves !== null) {
        for (const l of leaves) { l.at = floats; floats += FLOATS[l.kind] }
        const lamp: LampSlot = Object.assign(s, { kind: LAMPS, leaves, key: leaves.map((l) => `${l.id}:${l.kind}`).join(), from: null, lamps: null, sent: -1 })
        this.lamps.push(lamp)
      } else if (id === 'clippingPlanes') s.kind = CLIP
      else if (entry.seq) { if (hasSampler(entry)) refused = 'samplerInStruct' } else if (SAMPLER[entry.type!] !== undefined) {
        s.kind = TEX; s.bind = SAMPLER[entry.type!]; s.count = entry.size ?? 1; s.unit = this.units; this.units += s.count
      } else if (entry.size === undefined && KIND[entry.type!] !== undefined) { s.kind = KIND[entry.type!]; s.at = floats; floats += FLOATS[s.kind] }
      this.slots.push(s)
      this.byId.set(id, s)
    }
    // Two values three sends by the renderer's own settings, which nothing of ours uses.
    if (map.logDepthBufFC || map.logDepthBuf) refused = 'logDepth'
    this.refused = refused ?? (this.units > 32 ? 'units' : null)
    this.held = new Float64Array(floats).fill(NaN)
    this.locMv = map.modelViewMatrix?.addr ?? null
    this.locMm = map.modelMatrix?.addr ?? null
    this.locMn = map.normalMatrix?.addr ?? null
    const by = this.byId
    this.projection = by.get('projectionMatrix'); this.view = by.get('viewMatrix'); this.eye = by.get('cameraPosition'); this.ortho = by.get('isOrthographic')
    this.bindMat = by.get('bindMatrix'); this.bindInv = by.get('bindMatrixInverse'); this.bones = by.get('boneTexture')
    this.batchMats = by.get('batchingTexture'); this.batchIds = by.get('batchingIdTexture'); this.batchColors = by.get('batchingColorTexture')
    this.shadowed = by.get('receiveShadow'); this.exposure = by.get('toneMappingExposure')
    this.fogSlots = FOG.map((id) => by.get(id)).filter((s): s is Slot => s !== undefined)
    this.clip = by.get('clippingPlanes')
  }

  /** forget: the flat memory of the program's values is stale (three drew with it). */
  forget(): void {
    this.held.fill(NaN); this.mv.fill(NaN); this.mm.fill(NaN); this.mn.fill(NaN); this.epoch = this.look = this.seen = this.fog = this.unmoved = -1
    this.clipFrom = null
    for (const l of this.lamps) l.sent = -1
  }
}

const NONE = new Int32Array(0)
/** A still material is read in full once every 512 render calls (about 13 make a frame), each at its own turn. */
const RECHECK = 511

/** One material on one program: the slots its values go to, split into the shared ones and its own. */
class MatState {
  gen = -1
  /** The own slots and their uniform objects. */
  own: Slot[] = []
  ownBox: UniformBox[] = []
  common: Slot[] = []
  commonBox: UniformBox[] = []
  commonWatch: (Watch | null)[] = []
  /** The shared textures: the program keeps the unit's number, but another program may have used the unit since. */
  tex: Slot[] = []
  texBox: UniformBox[] = []
  epoch = -1
  why: string | null = null
  /** Three's own record of the material; null once it was disposed (three then starts a new one). */
  mp: MatProps | null
  /** A still material's own numbers, in one run: `kept[k]` belongs at `held[keptAt[k]]`; `keptSlot[k]` is its slot. */
  kept: Float64Array | null = null
  keptAt: Int32Array = NONE
  keptSlot: Int32Array = NONE
  keptVersion = -1
  /** Its own values kept elsewhere: its textures, and what only three's setters can send. */
  rest: Slot[] = []
  restBox: UniformBox[] = []
  /** The textures those were when kept: one swapped without a new version breaks the promise too. */
  restWas: unknown[] = []
  /** Its own plain textures, as numbers: the unit, the texture's own number (`PINNED`), and what binds it. Good while `pinAt` is `textureMoves`. */
  pinAt = -1
  pinUnit: Int32Array = NONE
  pinId: Int32Array = NONE
  pinTarget: Int32Array = NONE
  pinGl: WebGLTexture[] = []
  pinSlot: Slot[] = []
  pinBox: UniformBox[] = []
  pinWas: unknown[] = []
  readonly material: THREE.Material
  readonly prog: ProgState
  readonly uniforms: Boxes
  readonly list: readonly Entry[]
  /** `lit`: three points this material's light uniforms at the render state's own arrays. */
  constructor(material: THREE.Material, prog: ProgState, uniforms: Boxes, list: readonly Entry[], lit: boolean, mp: MatProps) {
    this.mp = mp
    this.material = material; this.prog = prog; this.uniforms = uniforms; this.list = list
    const sent = new Set(list.map((e) => String(e.id)))
    prog.slots.forEach((s, i) => {
      const box = sent.has(s.id) ? uniforms[s.id] : ABSENT
      const had = prog.shared[i]
      if (had === undefined) prog.shared[i] = box
      else if (had !== null && had !== box && !(lit && had !== ABSENT && box !== ABSENT && LIGHTS.has(s.id))) { prog.shared[i] = null; prog.gen++ }
    })
  }

  split(): void {
    this.gen = this.prog.gen
    this.kept = null
    this.own = []; this.ownBox = []; this.common = []; this.commonBox = []; this.commonWatch = []; this.tex = []; this.texBox = []
    const fog = (this.material as { fog?: boolean }).fog === true
    for (const e of this.list) {
      const s = this.prog.byId.get(String(e.id))!
      // The program gets the scene's fog once (`fogLook`), not each material's copy of it, and the clip planes by themselves.
      if (s.kind === CLIP || (fog && FOG.includes(s.id))) continue
      const own = this.prog.shared[this.prog.slots.indexOf(s)] === null
      ;(own ? this.own : s.kind === TEX ? this.tex : this.common).push(s)
      ;(own ? this.ownBox : s.kind === TEX ? this.texBox : this.commonBox).push(this.uniforms[s.id])
      if (!own && s.kind !== TEX) this.commonWatch.push(watchOf(s, this.uniforms[s.id]))
    }
  }
}

/** What an object is, for the fields a draw reads of it: asked once, for a class never changes. */
const PLAIN = 0, INSTANCED = 1, BATCHED = 2, SKINNED = 3

/** One draw three made once: everything about the object and its geometry that decided it. */
interface Rec {
  kind: number
  material: THREE.Material
  group: unknown
  mat: MatState
  geometry: THREE.BufferGeometry
  attributes: object
  index: THREE.BufferAttribute | null
  indexVersion: number
  type: number
  bytes: number
  vao: WebGLVertexArrayObject | null
  session: number
  /** The geometry's own count of what changed in it, and where it stood. */
  geo: GeoGen
  gen: number
  instances: unknown
  colors: unknown
}

const plainBefore = THREE.Object3D.prototype.onBeforeRender
const batchBefore = THREE.BatchedMesh.prototype.onBeforeRender
const matBefore = THREE.Material.prototype.onBeforeRender
const plainAfter = THREE.Object3D.prototype.onAfterRender

/** A render hook of ours that changes no uniform and binds nothing: `markPure` says so. */
const PURE = Symbol('flatDrawPure')

/**
 * markPure: this render hook changes no uniform value and touches no texture unit or program, so a draw
 * behind it needs no second look at the shared values. A hook not marked is always taken to have changed them;
 * one that binds or uploads only now and then is marked, and calls `noteTouched` when it did.
 */
export function markPure<F extends object>(hook: F): F { (hook as { [PURE]?: true })[PURE] = true; return hook }
/** pureAs: marks a hook that adds nothing of its own to `from`, which it calls, when `from` is quiet itself. */
export function pureAs<F extends object>(hook: F, from: object): F { return quiet(from) ? markPure(hook) : hook }
let touches = 0
/** noteTouched: a hook marked pure bound a texture or changed a shared value this once. */
export function noteTouched(): void { touches++ }
const quiet = (hook: unknown): boolean => hook === plainBefore || hook === batchBefore || hook === matBefore || (hook as { [PURE]?: true })[PURE] === true

/** A material whose own uniform values never change between two bumps of its version: `markStill` says so. */
const STILL = Symbol.for('flatDrawStill')

/**
 * markStill: nothing changes this material's own values after now (its fields, its own uniform objects'
 * contents) without `needsUpdate`. Its values are then read once and kept flat, not gathered from a hundred
 * small objects every frame. Values it shares with every other material of its program, its textures' content
 * and the scene's lights and fog are still followed. The promise is checked in turn all the time (`stats.moved` names what
 * broke it), and for every material at every draw under `flatDrawState.verify`.
 */
export function markStill(material: THREE.Material): void { (material as { [STILL]?: true })[STILL] = true }

/** markStillUnder: `markStill` on every material under `root` that `moves` does not name. */
export function markStillUnder(root: THREE.Object3D, moves: (material: THREE.Material) => boolean): void {
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
    for (const x of Array.isArray(m) ? m : m ? [m] : []) if (!moves(x)) markStill(x)
  })
}

/** drawSpan: the first index and the count a draw covers, by three's own rule; a count below 0 or endless draws nothing. */
export function drawSpan(geometry: THREE.BufferGeometry, group: { start: number; count: number } | null, out: { start: number; count: number }): boolean {
  const range = geometry.drawRange
  let start = range.start, end = range.start + range.count
  if (group !== null) { start = Math.max(start, group.start); end = Math.min(end, group.start + group.count) }
  const all = geometry.index ?? geometry.attributes.position
  if (all !== null && all !== undefined) { start = Math.max(start, 0); end = Math.min(end, all.count) }
  out.start = start; out.count = end - start
  return out.count >= 0 && out.count !== Infinity
}
/** refusal: why a draw of this kind is always three's, or null. Pure. */
export function refusal(object: THREE.Object3D, material: THREE.Material, geometry: THREE.BufferGeometry): string | null {
  if ((object as THREE.Mesh).isMesh !== true) return 'notMesh'
  const m = material as THREE.Material & { wireframe?: boolean; uniformsGroups?: unknown[]; transmission?: number; isMeshPhongMaterial?: boolean; isMeshToonMaterial?: boolean; isMeshLambertMaterial?: boolean; isMeshMatcapMaterial?: boolean }
  if (m.wireframe === true) return 'wireframe'
  if (m.transmission !== undefined && m.transmission > 0) return 'transmission'
  if (m.uniformsGroups !== undefined && m.uniformsGroups.length > 0) return 'uniformGroups'
  const morph = geometry.morphAttributes
  if (morph.position !== undefined || morph.normal !== undefined || morph.color !== undefined) return 'morph'
  const i = object as THREE.InstancedMesh
  if (i.isInstancedMesh === true && i.morphTexture !== null && i.morphTexture !== undefined) return 'instanceMorph'
  return null
}

const RECS = Symbol.for('flatDraws')
/** Counts a drawn geometry's changes (an attribute set or taken away, its disposal): a record holds good while it stands. */
interface GeoGen { n: number }
const GEO = Symbol.for('flatDrawGeometry')
type Counted = THREE.BufferGeometry & { [GEO]?: GeoGen }
for (const name of ['setAttribute', 'deleteAttribute'] as const) {
  const proto = THREE.BufferGeometry.prototype as unknown as Record<string, (...a: unknown[]) => unknown>
  const was = proto[name]
  proto[name] = function (this: Counted, ...a: unknown[]) { const g = this[GEO]; if (g !== undefined) g.n++; return was.apply(this, a) }
}
/** A batch that knows how many indices its list draws (`levelBatch3d`), so nobody adds up its thousands of entries. */
interface Totalled { drawnTotal?: number }
const TEXPROPS = Symbol.for('flatDrawTexture')
type KeptTexture = THREE.Texture & { [TEXPROPS]?: { __version?: number; __webglTexture?: WebGLTexture } | null }
type Marked = THREE.Object3D & { [RECS]?: Rec[] }
/** A texture on some still material's list carries a number; `textureMoves` counts the uploads asked for and disposals of those alone. */
const PINNED = Symbol.for('flatDrawPinned')
type PinnedTexture = KeptTexture & { [PINNED]?: number }
let textureMoves = 0
let pins = 0
const askUpload = Object.getOwnPropertyDescriptor(THREE.Texture.prototype, 'needsUpdate')!.set!
Object.defineProperty(THREE.Texture.prototype, 'needsUpdate', {
  configurable: true,
  set(this: PinnedTexture, on: boolean) { askUpload.call(this, on); if (on && this[PINNED] !== undefined) textureMoves++ },
})
const F32M3 = new Float32Array(9)
const F32M4 = new Float32Array(16)
const _pos = new THREE.Vector3()
const _plane = new THREE.Plane()
const _viewNormal = new THREE.Matrix3()
const UNMOVED = new THREE.Matrix4()

/**
 * dropUnfinished: called at the start of a picture, when no render is under way. Three puts its render state
 * and list on a stack before it draws and takes them off after, so a render that threw left both there: every
 * later one then worked one level deeper on lists of its own, kept for good (34 MB per 400 failed pictures on
 * Aquarius, 2026-12-24). Returns how many were left.
 */
export function dropUnfinished(renderer: THREE.WebGLRenderer): number {
  return (renderer as unknown as { __it3dInternals?: Internals }).__it3dInternals?.unwind() ?? 0
}

/**
 * installFlatDraw wraps the renderer's `render` and `renderBufferDirect`, once; install it last. `drawing`
 * is told what each draw of ours is, for a watch on the context's own draw calls.
 */
export function installFlatDraw(renderer: THREE.WebGLRenderer, drawing: (object: THREE.Object3D | null, material: THREE.Material | null) => void = () => {}): FlatDrawStats {
  const r = renderer as THREE.WebGLRenderer & { __it3dInternals?: Internals; __it3dFlat?: FlatDrawStats }
  if (r.__it3dFlat) return r.__it3dFlat
  const internals = r.__it3dInternals ?? null
  const stats: FlatDrawStats = { flat: 0, three: 0, why: {}, moved: {}, repins: 0, patched: internals !== null, reset() { stats.why = {}; stats.moved = {}; stats.repins = 0 } }
  r.__it3dFlat = stats
  if (typeof window !== 'undefined') window.__it3dFlatDraw = stats
  const inner = renderer.renderBufferDirect
  if (internals === null) {
    renderer.renderBufferDirect = function (this: THREE.WebGLRenderer, camera, scene, geometry, material, object, group) {
      namePieces(object)
      inner.call(this, camera, scene, geometry, material, object, group)
    } as typeof inner
    return stats
  }
  const gl = renderer.getContext() as WebGL2RenderingContext
  const multi = gl.getExtension('WEBGL_multi_draw') as unknown as {
    multiDrawElementsWEBGL(mode: number, counts: Int32Array, co: number, type: number, starts: Int32Array, so: number, n: number): void
    multiDrawArraysWEBGL(mode: number, starts: Int32Array, so: number, counts: Int32Array, co: number, n: number): void
    multiDrawElementsInstancedWEBGL?: unknown
  } | null
  const props = renderer.properties as unknown as { get(o: object): MatProps }
  const state = renderer.state as unknown as { useProgram(p: WebGLProgram | null): boolean; setMaterial(m: THREE.Material, cw: boolean): void; buffers: { depth: { getReversed?(): boolean } } }
  const textures = internals.textures
  const progs = new WeakMap<object, ProgState>()
  /** The same states by the context's program: what three's own `useProgram` hands over. */
  const byGl = new WeakMap<WebGLProgram, ProgState>()
  const mats = new WeakMap<object, MatState[]>()
  const empty2d = new THREE.Texture()
  const emptyArray = new THREE.DataArrayTexture()
  const empty3d = new THREE.Data3DTexture()
  const emptyCube = new THREE.CubeTexture()
  const emptyShadow = new THREE.DepthTexture(1, 1)
  emptyShadow.compareFunction = THREE.LessEqualCompare

  // One epoch is one camera within one render call: a program's camera, light and shared values hold for it.
  let epoch = 0
  let epochCamera: THREE.Camera | null = null
  let boundMaterial = -1

  let seenTouches = touches
  /** The last draw's object had a hook to run after it. */
  let after = false
  /** We drew since three last did: its idea of the current material no longer holds. */
  let since = false
  /** Records made before the knob was last off are not trusted: three rebuilt vertex arrays unseen. */
  let session = 0
  let wasOn = false
  /** Moves whenever the scene's fog does (looked at once an epoch), and the fog as three hands it to a material. */
  let fogNow = 0
  let fogEpoch = -1
  const fogWas = [NaN, NaN, NaN, NaN, NaN, NaN, NaN]
  const fogBoxes: Boxes = { fogColor: { value: new THREE.Color() }, fogNear: { value: 0 }, fogFar: { value: 0 }, fogDensity: { value: 0 } }
  /** The light arrays read in this epoch, by array and by the leaves a program has of it. */
  const lampsOf = new WeakMap<object, Map<string, Lamps>>()
  /** The clip planes by the array a material wears, and the last one asked for. */
  const clips = new WeakMap<readonly THREE.Plane[], Clip>()
  let clipArray: readonly THREE.Plane[] | null = null
  let clipNow: Clip | undefined
  const span = { start: 0, count: 0 }
  // What this path last bound to each unit, good only until three or a render hook touches one.
  const unitTexture: (THREE.Texture | null)[] = new Array<THREE.Texture | null>(32).fill(null)
  const unitVersion = new Int32Array(32)
  /** The same for a still material's textures, by number; 0 where something else was bound. */
  const unitPin = new Int32Array(32)
  /** The program whose shared textures are all on their units, as of this look. */
  let dressed: ProgState | null = null
  const forgetUnits = (): void => { unitTexture.fill(null); unitPin.fill(0); dressed = null }

  /** The instance matrices a vertex array was last pointed at: instanced meshes of one geometry share the array. */
  const vaoOf = new WeakMap<WebGLVertexArrayObject, unknown>()
  const bindVao = gl.bindVertexArray
  let threeVao: WebGLVertexArrayObject | null = null
  let realVao: WebGLVertexArrayObject | null = null
  gl.bindVertexArray = function (this: WebGL2RenderingContext, v: WebGLVertexArrayObject | null) { threeVao = v; realVao = v; bindVao.call(this, v) }
  const restoreVao = () => { if (realVao !== threeVao) { bindVao.call(gl, threeVao); realVao = threeVao } }

  /** takeForThree: three is about to use this program: its memory of our values is stale, and ours of its. */
  const takeForThree = (p: ProgState) => {
    if (p.mine) {
      p.mine = false
      for (const s of p.slots) if (s.kind !== OTHER && s.entry.cache) s.entry.cache.length = 0
      for (const s of p.lamps) for (const l of s.leaves) if (l.entry.cache) l.entry.cache.length = 0
    }
    p.forget()
  }
  // Every program three uses, whichever material or pass asks for it, comes through here.
  const useProgram = state.useProgram.bind(state)
  state.useProgram = (program) => {
    const p = program === null ? undefined : byGl.get(program)
    if (p !== undefined) takeForThree(p)
    return useProgram(program)
  }

  /** store: takes `v` into `held` as the numbers a uniform of this kind gets; false when they stood there already. */
  const store = (kind: number, at: number, held: Float64Array, v: unknown): boolean => {
    switch (kind) {
      case F1: case I1: { const x = Number(v); if (held[at] === x) return false; held[at] = x; return true }
      case F2: {
        const o = v as THREE.Vector2 & ArrayLike<number>
        const x = o.x !== undefined ? o.x : o[0], y = o.x !== undefined ? o.y : o[1]
        if (held[at] === x && held[at + 1] === y) return false
        held[at] = x; held[at + 1] = y
        return true
      }
      case F3: {
        const o = v as THREE.Vector3 & THREE.Color & ArrayLike<number>
        let x: number, y: number, z: number
        if (o.x !== undefined) { x = o.x; y = o.y; z = o.z } else if (o.r !== undefined) { x = o.r; y = o.g; z = o.b } else { x = o[0]; y = o[1]; z = o[2] }
        if (held[at] === x && held[at + 1] === y && held[at + 2] === z) return false
        held[at] = x; held[at + 1] = y; held[at + 2] = z
        return true
      }
      case F4: {
        const o = v as THREE.Vector4 & ArrayLike<number>
        let x: number, y: number, z: number, w: number
        if (o.x !== undefined) { x = o.x; y = o.y; z = o.z; w = o.w } else { x = o[0]; y = o[1]; z = o[2]; w = o[3] }
        if (held[at] === x && held[at + 1] === y && held[at + 2] === z && held[at + 3] === w) return false
        held[at] = x; held[at + 1] = y; held[at + 2] = z; held[at + 3] = w
        return true
      }
      default: {
        const e = ((v as THREE.Matrix4).elements ?? v) as ArrayLike<number>
        let moved = false
        for (let i = 0, n = kind === M3 ? 9 : 16; i < n; i++) if (held[at + i] !== e[i]) { held[at + i] = e[i]; moved = true }
        return moved
      }
    }
  }
  /** upload: the uniform's numbers, as they stand in `held`, to the card. */
  const upload = (s: Slot, held: Float64Array): void => {
    const at = s.at
    switch (s.kind) {
      case F1: gl.uniform1f(s.loc, held[at]); return
      case I1: gl.uniform1i(s.loc, held[at]); return
      case F2: gl.uniform2f(s.loc, held[at], held[at + 1]); return
      case F3: gl.uniform3f(s.loc, held[at], held[at + 1], held[at + 2]); return
      case F4: gl.uniform4f(s.loc, held[at], held[at + 1], held[at + 2], held[at + 3]); return
      case M3: for (let i = 0; i < 9; i++) F32M3[i] = held[at + i]; gl.uniformMatrix3fv(s.loc, false, F32M3); return
      default: for (let i = 0; i < 16; i++) F32M4[i] = held[at + i]; gl.uniformMatrix4fv(s.loc, false, F32M4)
    }
  }
  const send = (s: Slot, held: Float64Array, v: unknown): void => {
    if (s.kind < TEX) { if (store(s.kind, s.at, held, v)) upload(s, held); return }
    if (s.kind === OTHER) { s.entry.setValue(gl, v, textures); return }
    if (s.kind === LAMPS) { sendLamps(s as LampSlot, held, v as readonly unknown[]); return }
    if (s.count === 1 && s.entry.size === undefined) { bind(s.bind, (v as THREE.Texture | null) || (s.entry.type === 0x8b62 ? emptyShadow : null), s.unit); return }
    const list = v as readonly (THREE.Texture | null)[]
    for (let i = 0; i < s.count; i++) bind(s.bind, list[i], s.unit + i)
  }
  /** sendLamps: a light array to a program: the numbers that moved since it last took them, or all that differ after another array. */
  const sendLamps = (s: LampSlot, held: Float64Array, v: readonly unknown[]): void => {
    const leaves = s.leaves
    if (s.from !== v || s.lamps === null) {
      let of = lampsOf.get(v)
      if (of === undefined) lampsOf.set(v, (of = new Map()))
      let known = of.get(s.key)
      if (known === undefined) of.set(s.key, (known = { epoch: -1, moved: 0, was: new Float64Array(leaves.reduce((n, l) => n + FLOATS[l.kind], 0)).fill(NaN) }))
      s.from = v; s.lamps = known; s.sent = -1
    }
    const w = s.lamps, was = w.was
    if (w.epoch !== epoch) {
      w.epoch = epoch
      let moved = false
      for (let i = 0, k = 0, n = leaves.length; i < n; i++) {
        const l = leaves[i], one = v[l.light]
        if (store(l.kind, k, was, l.field === null ? one : (one as Record<string, unknown>)[l.field])) moved = true
        k += FLOATS[l.kind]
      }
      if (moved) w.moved = ++moves
    }
    if (w.moved <= s.sent) return
    s.sent = moves
    for (let i = 0, k = 0, n = leaves.length; i < n; i++) {
      const l = leaves[i], m = FLOATS[l.kind]
      let same = true
      for (let j = 0; j < m; j++) if (held[l.at + j] !== was[k + j]) { held[l.at + j] = was[k + j]; same = false }
      if (!same) upload(l, held)
      k += m
    }
  }
  /** clipOf: `planes` in the camera's space, by three's own sums. */
  const clipOf = (planes: readonly THREE.Plane[], camera: THREE.Camera): Clip => {
    let c = planes === clipArray ? clipNow : clips.get(planes)
    if (c === undefined || c.values.length !== planes.length * 4) clips.set(planes, (c = { look: -1, moved: 0, values: new Float32Array(planes.length * 4).fill(NaN) }))
    clipArray = planes
    clipNow = c
    if (c.look === look) return c
    c.look = look
    const view = camera.matrixWorldInverse, was = c.values
    _viewNormal.getNormalMatrix(view)
    let moved = false
    for (let i = 0, k = 0; i < planes.length; i++) {
      const { normal, constant } = _plane.copy(planes[i]).applyMatrix4(view, _viewNormal)
      for (const x of [normal.x, normal.y, normal.z, constant]) { const y = Math.fround(x); if (was[k] !== y) { was[k] = y; moved = true } k++ }
    }
    if (moved) c.moved = ++moves
    return c
  }
  /** sendShared: the values every material of `p` shares, each read once a look and sent when the program holds an older one. */
  const sendShared = (p: ProgState, ms: MatState, held: Float64Array): void => {
    const { common, commonBox, commonWatch } = ms, seen = p.seen
    for (let i = 0, l = common.length; i < l; i++) {
      const w = commonWatch[i]
      if (w === null) { send(common[i], held, commonBox[i].value); continue }
      if (w.look !== look) { w.look = look; if (store(w.kind, w.at, w.was, w.box.value)) w.moved = ++moves }
      if (w.moved > seen) send(common[i], held, w.box.value)
    }
    p.look = look
    p.seen = moves
  }

  const bindTexture = (renderer.state as unknown as { bindTexture(target: number, t: unknown, slot?: number): void }).bindTexture
  /** texProps: three's own record of a texture, kept on the texture until it is disposed; null where three must look itself. */
  const texProps = (tex: KeptTexture): { __version?: number; __webglTexture?: WebGLTexture } | null => {
    const had = tex[TEXPROPS]
    if (had !== undefined) return had
    if (tex.isRenderTargetTexture || (tex as unknown as THREE.VideoTexture).isVideoTexture === true) return (tex[TEXPROPS] = null)
    const own = props.get(tex) as { __version?: number }
    if (own.__version === undefined) return null
    const gone = () => {
      tex.removeEventListener('dispose', gone)
      tex[TEXPROPS] = undefined
      if ((tex as PinnedTexture)[PINNED] !== undefined) { (tex as PinnedTexture)[PINNED] = undefined; textureMoves++ }
    }
    tex.addEventListener('dispose', gone)
    return (tex[TEXPROPS] = own)
  }
  const TARGETS = [0x0de1, 0x8c1a, 0x806f, 0x8513]
  const bind = (how: number, t: THREE.Texture | null | undefined, unit: number): void => {
    const tex = t || (how === 0 ? empty2d : how === 1 ? emptyArray : how === 2 ? empty3d : emptyCube)
    if (unitTexture[unit] === tex && unitVersion[unit] === tex.version && (tex as THREE.VideoTexture).isVideoTexture !== true) return
    unitPin[unit] = 0
    const known = texProps(tex as KeptTexture)
    if (known !== null && known.__version === tex.version) {
      bindTexture(TARGETS[how], known.__webglTexture, 0x84c0 + unit)
      unitTexture[unit] = tex
      unitVersion[unit] = tex.version
      return
    }
    if (how === 0) textures.setTexture2D(tex, unit)
    else if (how === 1) textures.setTexture2DArray(tex, unit)
    else if (how === 2) textures.setTexture3D(tex, unit)
    else textures.setTextureCube(tex, unit)
    unitTexture[unit] = tex
    unitVersion[unit] = tex.version
  }

  /** pinnable: three's record of the texture in a still material's slot when its number may stand for it: one plain texture, uploaded as it is now. */
  const pinnable = (s: Slot, box: UniformBox): { __webglTexture?: WebGLTexture } | null => {
    if (s.kind !== TEX || s.count !== 1 || s.entry.size !== undefined || FOLLOWED.has(s.id) || !box.value) return null
    const tex = box.value as KeptTexture
    const known = texProps(tex)
    return known !== null && known.__version === tex.version && known.__webglTexture !== undefined ? known : null
  }

  /** pin: the numbers of a still material's plain textures, all of them bound a moment ago; false when one can no longer stand by its number. */
  const pin = (ms: MatState): boolean => {
    const n = ms.pinSlot.length
    ms.pinAt = -1
    ms.pinUnit = new Int32Array(n); ms.pinId = new Int32Array(n); ms.pinTarget = new Int32Array(n); ms.pinGl = []
    ms.pinWas = ms.pinBox.map((b) => b.value)
    for (let i = 0; i < n; i++) {
      const known = pinnable(ms.pinSlot[i], ms.pinBox[i])
      if (known === null) return false
      ms.pinUnit[i] = ms.pinSlot[i].unit
      ms.pinTarget[i] = TARGETS[ms.pinSlot[i].bind]
      ms.pinId[i] = (ms.pinBox[i].value as PinnedTexture)[PINNED] ??= ++pins
      ms.pinGl.push(known.__webglTexture!)
    }
    ms.pinAt = textureMoves
    return true
  }

  /** keep: a still material's own numbers read once, in the order of the program's flat table. */
  const keep = (ms: MatState): void => {
    const held = ms.prog.held
    let n = 0
    ms.rest = []; ms.restBox = []; ms.pinSlot = []; ms.pinBox = []
    const kept = (s: Slot) => s.kind !== TEX && s.kind !== OTHER && !FOLLOWED.has(s.id)
    ms.own.forEach((s, i) => { if (kept(s)) n += FLOATS[s.kind]; else if (pinnable(s, ms.ownBox[i]) !== null) { ms.pinSlot.push(s); ms.pinBox.push(ms.ownBox[i]) } else { ms.rest.push(s); ms.restBox.push(ms.ownBox[i]) } })
    pin(ms)
    ms.kept = new Float64Array(n); ms.keptAt = new Int32Array(n); ms.keptSlot = new Int32Array(n)
    let k = 0
    // Sent a moment ago, so the program holds exactly this material's values.
    ms.own.forEach((s, i) => { if (kept(s)) for (let j = 0; j < FLOATS[s.kind]; j++, k++) { ms.kept![k] = held[s.at + j]; ms.keptAt[k] = s.at + j; ms.keptSlot[k] = i } })
    ms.restWas = ms.rest.map((s, i) => (s.kind === TEX && s.count === 1 && !FOLLOWED.has(s.id) ? ms.restBox[i].value : undefined))
    ms.keptVersion = ms.material.version
  }

  const sendKept = (ms: MatState, held: Float64Array): void => {
    const kept = ms.kept!, at = ms.keptAt
    for (let k = 0, l = kept.length; k < l; k++) {
      if (held[at[k]] === kept[k]) continue
      const s = ms.own[ms.keptSlot[k]]
      // This number differs: its whole uniform goes, and the loop goes on after it.
      const n = FLOATS[s.kind]
      while (at[k] !== s.at) k--
      for (let j = 0; j < n; j++) held[s.at + j] = kept[k + j]
      upload(s, held)
      k += n - 1
    }
    for (let i = 0, l = ms.rest.length; i < l; i++) send(ms.rest[i], held, ms.restBox[i].value)
    if (ms.pinAt !== textureMoves) {
      // One of the pinned textures somewhere was changed or freed: through three once, then numbered again.
      stats.repins++
      for (let i = 0, l = ms.pinSlot.length; i < l; i++) send(ms.pinSlot[i], held, ms.pinBox[i].value)
      if (!pin(ms)) ms.kept = null
      return
    }
    const units = ms.pinUnit, ids = ms.pinId
    for (let i = 0, l = ids.length; i < l; i++) {
      const u = units[i]
      if (unitPin[u] === ids[i]) continue
      bindTexture(ms.pinTarget[i], ms.pinGl[i], 0x84c0 + u)
      unitPin[u] = ids[i]
      unitTexture[u] = null
    }
  }

  /** verifyStill: a kept material read again in full: any number that moved is used, named in `stats.moved`, and the material no longer taken as still. */
  const verifyStill = (ms: MatState, held: Float64Array): void => {
    const kept = ms.kept!
    const moved = (s: Slot) => {
      const name = `${ms.material.name || ms.material.type}.${s.id}`
      stats.moved[name] = (stats.moved[name] ?? 0) + 1
      ;(ms.material as { [STILL]?: true })[STILL] = undefined
    }
    ms.own.forEach((s, i) => send(s, held, ms.ownBox[i].value))
    ms.rest.forEach((s, i) => { if (ms.restWas[i] !== undefined && ms.restWas[i] !== ms.restBox[i].value) moved(s) })
    ms.pinSlot.forEach((s, i) => { if (ms.pinWas[i] !== ms.pinBox[i].value) moved(s) })
    for (let k = 0; k < kept.length; k++) if (!Object.is(held[ms.keptAt[k]], kept[k])) moved(ms.own[ms.keptSlot[k]])
    // Three's own values (its color, roughness) while no second material shares the program: followed with the
    // shared ones, but written from the material's fields only here.
    ms.common.forEach((s, i) => {
      if (s.kind === OTHER || !BUILT_IN.has(s.id) || FOLLOWED.has(s.id)) return
      const was = held.slice(s.at, s.at + FLOATS[s.kind])
      send(s, held, ms.commonBox[i].value)
      if (was.some((x, j) => x === x && x !== held[s.at + j])) moved(s)
    })
    ms.kept = null
  }

  /** takeForFlat: three drew with this program last: every value is unknown, and its samplers point at three's units. */
  const takeForFlat = (p: ProgState) => {
    p.mine = true
    p.forget()
    for (const s of p.slots) {
      if (s.kind !== TEX) continue
      if (s.count === 1 && s.entry.size === undefined) gl.uniform1i(s.loc, s.unit)
      else gl.uniform1iv(s.loc, Int32Array.from({ length: s.count }, (_, i) => s.unit + i))
    }
  }

  /** Three's two matrices of a draw: what `renderObject` works out for each before it. */
  const seenFrom = (camera: THREE.Camera, o: THREE.Object3D): void => {
    o.modelViewMatrix.multiplyMatrices(camera.matrixWorldInverse, o.matrixWorld)
    o.normalMatrix.getNormalMatrix(o.modelViewMatrix)
  }
  /** The view's own two: those of every object that stands where it was made. */
  let viewEpoch = -1
  const viewNormal = new THREE.Matrix3()
  /** The material the context's state was set for last, with its version and the side it turned; null once anything else may have touched it. */
  let stateOf: THREE.Material | null = null
  let stateVersion = 0
  let stateTurned = false

  const matrix = (loc: WebGLUniformLocation | null, held: Float32Array, m: THREE.Matrix4 | THREE.Matrix3, n: number): void => {
    if (loc === null) return
    const e = m.elements
    let same = true
    for (let i = 0; i < n; i++) { const x = Math.fround(e[i]); if (held[i] !== x) { held[i] = x; same = false } }
    if (same) return
    if (n === 16) gl.uniformMatrix4fv(loc, false, held); else gl.uniformMatrix3fv(loc, false, held)
  }

  /** Three's `needsProgramChange`, for what belongs to the material and the render call: asked once an epoch. */
  const materialRefusal = (ms: MatState, scene: THREE.Scene | null): string | null => {
    const m = ms.material as THREE.MeshStandardMaterial
    const mp = ms.mp!
    if (mp.currentProgram !== ms.prog.program) return 'program'
    if (mp.uniforms !== ms.uniforms) return 'uniforms'
    if (mp.needsLights === true && mp.lightsStateVersion !== (internals.renderState?.state.lights.state.version ?? -1)) return 'lights'
    const target = renderer.getRenderTarget() as (THREE.WebGLRenderTarget & { isXRRenderTarget?: boolean }) | null
    const screen = target === null || target.isXRRenderTarget === true
    if (mp.outputColorSpace !== (target === null ? renderer.outputColorSpace : screen ? target.texture.colorSpace : THREE.LinearSRGBColorSpace)) return 'colorSpace'
    if (mp.toneMapping !== (m.toneMapped && screen ? renderer.toneMapping : THREE.NoToneMapping)) return 'toneMapping'
    if (renderer.clippingPlanes.length > 0) return 'clip'
    const real = scene !== null && scene.isScene === true ? scene : null
    const lit = m.isMeshStandardMaterial === true
    if (mp.envMap !== (lit ? internals.envMaps : internals.cubeMaps).get(m.envMap || (lit ? real?.environment ?? null : null))) return 'envMap'
    if ((m as { fog?: boolean }).fog === true && mp.fog !== (real?.fog ?? null)) return 'fog'
    return null
  }

  /** fogLook: has the scene's fog moved since a material last took it? Its color is also given by the target's kind (three's rule). */
  const fogLook = (fog: THREE.Fog & THREE.FogExp2): void => {
    fogEpoch = epoch
    const { r: red, g, b } = fog.color
    const now = [red, g, b, fog.near ?? 0, fog.far ?? 0, fog.density ?? 0, renderer.getRenderTarget() === null ? 1 : 0]
    if (now.every((x, i) => x === fogWas[i])) return
    now.forEach((x, i) => { fogWas[i] = x })
    fogNow++
    internals.materials.refreshFogUniforms(fogBoxes, fog)
  }

  /** recordOf: the object's record for this material and range. */
  const recordOf = (object: THREE.Object3D, material: THREE.Material, group: ListItem['group']): Rec | null => {
    const recs = (object as Marked)[RECS]
    if (recs !== undefined) for (let i = 0; i < recs.length; i++) if (recs[i].material === material && recs[i].group === group) return recs[i]
    return null
  }

  /** take: the draw by our own path, or why it is three's. `item`: the object's kept entry when the draw comes from a list of those; `hooked`: a render hook ran just before that may have changed a shared value or bound something. */
  const take = (camera: THREE.Camera, scene: THREE.Scene | null, geometry: THREE.BufferGeometry, material: THREE.Material, object: THREE.Object3D, group: ListItem['group'], item: DrawItem | null, hooked: boolean): string | null => {
    let rec = item === null ? null : item.rec as Rec | null
    if (rec === null || rec.material !== material) {
      rec = recordOf(object, material, group)
      if (item !== null) item.rec = rec
    }
    if (rec === null || rec.session !== session) return 'new'
    const ms = rec.mat
    const p = ms.prog
    const mp = ms.mp
    if (mp === null) return 'new'
    if (material.version !== mp.__version) return 'version'
    if (mp.currentProgram !== p.program) return 'program'
    // The one refusal a record can grow into without a new version: a debug view's lines.
    if ((material as THREE.MeshStandardMaterial).wireframe === true) return 'wireframe'
    if (rec.geometry !== geometry || rec.index !== geometry.index || rec.attributes !== geometry.attributes || rec.gen !== rec.geo.n) return 'geometry'
    const inst = object as THREE.InstancedMesh, kind = rec.kind
    if (kind === INSTANCED && (inst.instanceMatrix !== rec.instances || inst.instanceColor !== rec.colors || vaoOf.get(rec.vao!) !== rec.instances)) return 'instances'
    const batch = object as unknown as { isBatchedMesh?: boolean; _multiDrawInstances: Int32Array | null; _multiDrawStarts: Int32Array; _multiDrawCounts: Int32Array; _multiDrawCount: number; _matricesTexture: THREE.Texture; _indirectTexture: THREE.Texture; _colorsTexture: THREE.Texture | null }
    if (kind === BATCHED && (batch._multiDrawInstances !== null || multi === null || batch._colorsTexture !== rec.colors)) return 'batch'
    if (ms.epoch !== epoch) { ms.epoch = epoch; ms.why = materialRefusal(ms, scene) }
    if (ms.why !== null) return ms.why
    // The range, by three's rule.
    if (!drawSpan(geometry, group, span)) return 'range'
    const { start, count } = span

    // A render hook ran just before this draw: it may have bound textures or drawn.
    if (after || hooked || seenTouches !== touches) { forgetUnits(); look++; seenTouches = touches }
    after = object.onAfterRender !== plainAfter && (object.onAfterRender as { [PURE]?: true })[PURE] !== true
    // The planes this draw is cut by, by three's rule: a shadow (drawn with no scene) only by its material's leave.
    const planes = internals.clippingEnabled && renderer.localClippingEnabled && (scene !== null || material.clipShadows) ? material.clippingPlanes : null
    const cuts = planes === null ? 0 : planes.length
    if (mp.numClippingPlanes !== cuts || mp.numIntersection !== (material.clipIntersection ? cuts : 0)) return 'clip'
    const switched = useProgram(p.program.program)
    if (!p.mine) takeForFlat(p)
    const held = p.held
    const first = p.epoch !== epoch
    if (first) {
      p.epoch = epoch
      if (p.projection !== undefined) send(p.projection, held, camera.projectionMatrix)
      if (p.view !== undefined) send(p.view, held, camera.matrixWorldInverse)
      if (p.eye !== undefined) send(p.eye, held, _pos.setFromMatrixPosition(camera.matrixWorld))
      if (p.ortho !== undefined) send(p.ortho, held, (camera as THREE.OrthographicCamera).isOrthographicCamera === true)
    }
    const skinned = object as THREE.SkinnedMesh
    if (kind === SKINNED) {
      if (p.bindMat !== undefined) send(p.bindMat, held, skinned.bindMatrix)
      if (p.bindInv !== undefined) send(p.bindInv, held, skinned.bindMatrixInverse)
      if (skinned.skeleton) {
        if (skinned.skeleton.boneTexture === null) skinned.skeleton.computeBoneTexture()
        if (p.bones !== undefined) send(p.bones, held, skinned.skeleton.boneTexture)
      }
    }
    if (kind === BATCHED) {
      if (p.batchMats !== undefined) send(p.batchMats, held, batch._matricesTexture)
      if (p.batchIds !== undefined) send(p.batchIds, held, batch._indirectTexture)
      if (batch._colorsTexture !== null && p.batchColors !== undefined) send(p.batchColors, held, batch._colorsTexture)
    }
    const refresh = first || switched || material.id !== boundMaterial
    if (refresh || mp.receiveShadow !== object.receiveShadow) {
      mp.receiveShadow = object.receiveShadow
      if (p.shadowed !== undefined) send(p.shadowed, held, object.receiveShadow)
    }
    const boxes = ms.uniforms
    const std = material as THREE.MeshStandardMaterial
    const marked = (material as { [STILL]?: true })[STILL] === true || flatDrawState.verify
    const whole = marked && ms.kept !== null && ms.gen === p.gen && ms.keptVersion === material.version
    // Read again in full now and then, in turn: a promise that did not hold is put right and named within a second or two.
    const check = whole && (flatDrawState.verify || ((epoch + material.id) & RECHECK) === 0)
    const still = whole && !check
    if (std.isMeshStandardMaterial === true) {
      if (std.envMap === null) { if (scene !== null && scene.environment) boxes.envMapIntensity.value = scene.environmentIntensity } else if (still) boxes.envMapIntensity.value = std.envMapIntensity
    }
    const again = (material as THREE.ShaderMaterial).isShaderMaterial === true && (material as THREE.ShaderMaterial).uniformsNeedUpdate === true
    if (refresh || again) {
      if (refresh) {
        if (p.exposure !== undefined) send(p.exposure, held, renderer.toneMappingExposure)
        if (scene !== null && scene.fog && (material as { fog?: boolean }).fog === true) {
          if (fogEpoch !== epoch) fogLook(scene.fog as THREE.Fog & THREE.FogExp2)
          if (p.fog !== fogNow) { p.fog = fogNow; for (let i = 0, l = p.fogSlots.length; i < l; i++) send(p.fogSlots[i], held, fogBoxes[p.fogSlots[i].id].value) }
        }
        if (!still) internals.materials.refreshMaterialUniforms(boxes, material, 1, 1, null)
      }
      if (p.clip !== undefined) {
        const clip = clipOf(planes!, camera)
        if (p.clipFrom !== clip || p.clipSent !== clip.moved) { p.clipFrom = clip; p.clipSent = clip.moved; gl.uniform4fv(p.clip.loc, clip.values) }
      }
      if (ms.gen !== p.gen) ms.split()
      if (check && !again) verifyStill(ms, held)
      if (again) look++
      if (p.look !== look) { sendShared(p, ms, held); dressed = null }
      // Each sampler keeps its own unit, so what every material of the program shares stays bound until another one draws.
      if (dressed !== p) { for (let i = 0, l = ms.tex.length; i < l; i++) send(ms.tex[i], held, ms.texBox[i].value); dressed = p }
      if (still && !again) sendKept(ms, held)
      else {
        if (!check || again) for (let i = 0, l = ms.own.length; i < l; i++) send(ms.own[i], held, ms.ownBox[i].value)
        if (!again && ((material as { [STILL]?: true })[STILL] === true || flatDrawState.verify)) keep(ms)
      }
      if (again) (material as THREE.ShaderMaterial).uniformsNeedUpdate = false
    }
    let turned = false
    if (item !== null && item.unmoved) {
      if (p.unmoved !== epoch) {
        p.unmoved = epoch
        if (viewEpoch !== epoch) { viewEpoch = epoch; viewNormal.getNormalMatrix(camera.matrixWorldInverse) }
        matrix(p.locMv, p.mv, camera.matrixWorldInverse, 16)
        matrix(p.locMn, p.mn, viewNormal, 9)
        matrix(p.locMm, p.mm, UNMOVED, 16)
      }
    } else {
      p.unmoved = -1
      if (item === null) turned = object.matrixWorld.determinant() < 0
      else {
        if (item.turned < 0) item.turned = object.matrixWorld.determinant() < 0 ? 1 : 0
        turned = item.turned === 1
        if (p.locMv !== null || p.locMn !== null) seenFrom(camera, object)
      }
      matrix(p.locMv, p.mv, object.modelViewMatrix, 16)
      matrix(p.locMn, p.mn, object.normalMatrix, 9)
      matrix(p.locMm, p.mm, object.matrixWorld, 16)
    }
    if (stateOf !== material || stateVersion !== material.version || stateTurned !== turned) {
      state.setMaterial(material, turned)
      stateOf = material; stateVersion = material.version; stateTurned = turned
    }
    drawing(object, material)
    if (realVao !== rec.vao) { bindVao.call(gl, rec.vao); realVao = rec.vao }
    // Indices written again (a trail's, every picture): three uploads them here too, into the array just bound.
    if (rec.index !== null && rec.index.version !== rec.indexVersion) { internals.attributes.update(rec.index, 0x8893); rec.indexVersion = rec.index.version }
    if (kind === BATCHED) {
      const total = batch._multiDrawCount
      if (total > 0) {
        pieceStream.drawing = object
        // Read once: a map batch answers with a list it checks at every read (`LevelBatch.drawCounts`).
        const counts = batch._multiDrawCounts
        if (rec.index !== null) multi!.multiDrawElementsWEBGL(4, counts, 0, rec.type, batch._multiDrawStarts, 0, total)
        else multi!.multiDrawArraysWEBGL(4, batch._multiDrawStarts, 0, counts, 0, total)
        let sum = (object as Totalled).drawnTotal ?? -1
        if (sum < 0) { sum = 0; for (let i = 0; i < total; i++) sum += counts[i] }
        renderer.info.update(sum, 4, 1)
      }
    } else {
      const ig = geometry as THREE.InstancedBufferGeometry & { _maxInstanceCount?: number }
      const instances = kind === INSTANCED ? inst.count : ig.isInstancedBufferGeometry === true ? Math.min(ig.instanceCount, ig._maxInstanceCount ?? Infinity) : -1
      if (instances >= 0) {
        if (instances > 0) {
          if (rec.index !== null) gl.drawElementsInstanced(4, count, rec.type, start * rec.bytes, instances)
          else gl.drawArraysInstanced(4, start, count, instances)
          renderer.info.update(count, 4, instances)
        }
      } else {
        if (rec.index !== null) gl.drawElements(4, count, rec.type, start * rec.bytes)
        else gl.drawArrays(4, start, count)
        renderer.info.update(count, 4, 1)
      }
    }
    boundMaterial = material.id
    return null
  }

  const remember = (geometry: THREE.BufferGeometry, material: THREE.Material, object: THREE.Object3D, group: unknown): void => {
    const mp = props.get(material)
    const program = mp.currentProgram
    if (!program || !mp.uniforms || !mp.uniformsList) return
    let p = progs.get(program)
    if (!p) { p = new ProgState(program); progs.set(program, p); byGl.set(program.program, p) }
    if (p.refused !== null) return
    let geo = (geometry as Counted)[GEO]
    if (!geo) { const g = { n: 0 }; geo = g; (geometry as Counted)[GEO] = g; geometry.addEventListener('dispose', () => { g.n++ }) }
    let list = mats.get(material)
    if (!list) {
      const made: MatState[] = []
      list = made
      mats.set(material, made)
      const gone = () => { material.removeEventListener('dispose', gone); for (const x of made) x.mp = null; mats.delete(material) }
      material.addEventListener('dispose', gone)
    }
    let ms = list.find((x) => x.prog === p && x.uniforms === mp.uniforms)
    if (!ms) {
      ms = new MatState(material, p, mp.uniforms, mp.uniformsList, mp.needsLights === true, mp)
      list.push(ms)
    }
    if (threeVao !== null) vaoOf.set(threeVao, (object as THREE.InstancedMesh).isInstancedMesh === true ? (object as THREE.InstancedMesh).instanceMatrix : null)
    const index = geometry.index
    const wide = index?.array instanceof Uint32Array
    const o = object as THREE.InstancedMesh & { isBatchedMesh?: boolean; _colorsTexture?: unknown }
    const rec: Rec = {
      kind: o.isInstancedMesh === true ? INSTANCED : o.isBatchedMesh === true ? BATCHED : (object as THREE.SkinnedMesh).isSkinnedMesh === true ? SKINNED : PLAIN, material, group, mat: ms, geometry, attributes: geometry.attributes, index, indexVersion: index?.version ?? 0,
      type: wide ? 0x1405 : index?.array instanceof Uint8Array ? 0x1401 : 0x1403, bytes: wide ? 4 : index?.array instanceof Uint8Array ? 1 : 2,
      vao: threeVao, session, geo, gen: geo.n, instances: o.isInstancedMesh === true ? o.instanceMatrix : null, colors: o.isInstancedMesh === true ? o.instanceColor : o.isBatchedMesh === true ? o._colorsTexture : null,
    }
    const recs = ((object as Marked)[RECS] ??= [])
    // A material the object no longer wears (a repaint) must not be kept alive by its record.
    if (recs.length >= 12) recs.length = 0
    const at = recs.findIndex((x) => x.material === material && x.group === group)
    if (at >= 0) recs[at] = rec; else recs.push(rec)
  }

  let depth = 0
  let flat = 0, byThree = 0
  const newEpoch = (camera: THREE.Camera | null) => { epoch++; look++; epochCamera = camera; boundMaterial = -1; stateOf = null; forgetUnits() }

  /** draw: ours, or three's when `take` says why. */
  const draw = (camera: THREE.Camera, scene: THREE.Scene, geometry: THREE.BufferGeometry, material: THREE.Material, object: THREE.Object3D, group: ListItem['group'], item: DrawItem | null, hooked: boolean): void => {
    if (!wasOn) { wasOn = true; session++ }
    if (camera !== epochCamera) newEpoch(camera)
    const why = take(camera, scene, geometry, material, object, group, item, hooked)
    if (why === null) { flat++; since = true; return }
    if (item !== null) item.rec = null
    byThree++
    // Nothing refused has a record: only a draw without one is asked what it is.
    const refused = refusal(object, material, geometry) ?? (state.buffers.depth.getReversed?.() === true ? 'reversedDepth' : null)
    stats.why[refused ?? why] = (stats.why[refused ?? why] ?? 0) + 1
    // Three's turn: its own view of the bound vertex array, material and program values made true first.
    restoreVao()
    if (since) { internals.forget(); since = false }
    if (after || hooked) look++
    after = object.onAfterRender !== plainAfter && (object.onAfterRender as { [PURE]?: true })[PURE] !== true
    namePieces(object)
    if (item !== null) seenFrom(camera, object)
    inner.call(renderer, camera, scene, geometry, material, object, group as unknown as THREE.Group)
    boundMaterial = material.id
    stateOf = null
    forgetUnits()
    if (refused === null && drawSpan(geometry, group, span)) remember(geometry, material, object, group)
  }

  const direct = function (this: THREE.WebGLRenderer, camera, scene, geometry, material, object, group) {
    if (flatDrawState.on) { stateOf = null; draw(camera, scene as THREE.Scene, geometry, material, object, group as unknown as ListItem['group'], null, !quiet(object.onBeforeRender) || !quiet(material.onBeforeRender)); return }
    if (since) { restoreVao(); internals.forget(); since = false }
    wasOn = false
    namePieces(object)
    inner.call(this, camera, scene, geometry, material, object, group)
  } as typeof inner
  renderer.renderBufferDirect = direct

  /**
   * drawList: a draw list by its entries, as three's `renderObjects` and `renderObject` go through it, with the hooks where they
   * are and the matrices only where the draw asks for them. Not while something else stands around the renderer's draws to
   * watch or count them: then every draw goes the long way, through it.
   */
  const drawList = (list: readonly ListItem[], scene: THREE.Scene, camera: THREE.Camera, one: DrawOne): boolean => {
    if (!flatDrawState.on || renderer.renderBufferDirect !== direct) return false
    for (let i = 0, l = list.length; i < l; i++) {
      const item = list[i], object = item.object
      if ((object.layers.mask & camera.layers.mask) === 0) continue
      const { geometry, material, group } = item
      if (!(item instanceof DrawItem)) { one(object, scene, camera, geometry, material, group); continue }
      const before = object.onBeforeRender, worn = material.onBeforeRender
      let hooked = false
      if (before !== plainBefore) {
        object.onBeforeRender(renderer, scene, camera, geometry, material, group as unknown as THREE.Group)
        stateOf = null
        if (!quiet(before)) hooked = true
        if (!item.stands(object.matrixWorld)) item.move(object.matrixWorld)
      }
      if (worn !== matBefore) {
        seenFrom(camera, object)
        material.onBeforeRender(renderer, scene, camera, geometry, object, group as unknown as THREE.Group)
        stateOf = null
        if (!quiet(worn)) hooked = true
      }
      if (material.transparent === true && material.side === THREE.DoubleSide && material.forceSinglePass === false) {
        seenFrom(camera, object)
        for (const side of [THREE.BackSide, THREE.FrontSide]) {
          material.side = side
          material.needsUpdate = true
          direct.call(renderer, camera, scene, geometry, material, object, group as unknown as THREE.Group)
        }
        material.side = THREE.DoubleSide
      } else draw(camera, scene, geometry, material, object, group, item, hooked)
      if (object.onAfterRender !== plainAfter) { object.onAfterRender(renderer, scene, camera, geometry, material, group as unknown as THREE.Group); stateOf = null }
    }
    return true
  }
  internals.items = { project: projectItems, draw: drawList }

  const render = renderer.render
  renderer.render = function (this: THREE.WebGLRenderer, scene: THREE.Object3D, camera: THREE.Camera) {
    if (depth++ === 0) { flat = 0; byThree = 0 }
    newEpoch(null)
    try { render.call(this, scene, camera) } finally {
      depth--
      restoreVao()
      if (since) { internals.forget(); since = false }
      newEpoch(null)
      stats.flat = flat
      stats.three = byThree
    }
  } as typeof render
  return stats
}
