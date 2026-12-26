// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** replayCamera3d.ts — tracked state, camera placement, and measuring the map's floor. */
import * as THREE from 'three'
import { EYE_HEIGHT } from './body3d'
import { DEATH_CAM, deathCameraBlend, deathCameraPose, povSubject, type DeathCameraPose } from './deathCamera3d'
import { aimDirThree, toThree, type PlayerState3d, type Tracks3d } from './tracks3d'
import { evaluateCameraScript, type CameraScript, type ScriptPose, type ScriptSubjects } from './cameraScript3d'
import { springArmLength } from './springArm3d'
import type { Lens3d } from './dof3d'
import type { ActionScene3d } from './actionScene3d'
import type { CameraMode3d, PovStatus } from './replayScene3d'
import type { PovApplied } from './scriptPov3d'
import { motionNodeOf } from './mapMotion3d'
import { PROP_KEY } from './forgeProps3d'

const TP_DISTANCE = 1.05
const TP_RISE = 0.2
const FLOOR_SAMPLES = 400

/** The default distance `goto` (tools/theater.mjs) puts the free camera from its target, GAME units. */
export const GOTO_DEFAULT_DIST = 4

/**
 * gotoFramePose: for `theater.mjs goto <x y z>` without `--look`, the free camera's pose (GAME
 * coordinates, z up) that frames `target` from `dist` away, raised by half that distance, looking
 * at it. The horizontal direction (x, y: z is up) runs from `target` toward `cameraPos` (the free
 * camera's current place), so the jump does not flip the view; `cameraPos` lying straight above or
 * below `target` (no horizontal component) falls back to +x.
 */
export function gotoFramePose(
  target: readonly [number, number, number],
  cameraPos: readonly [number, number, number],
  dist: number = GOTO_DEFAULT_DIST,
): { position: [number, number, number]; target: [number, number, number] } {
  const dx = cameraPos[0] - target[0]
  const dy = cameraPos[1] - target[1]
  const len = Math.hypot(dx, dy)
  const ux = len > 1e-9 ? dx / len : 1
  const uy = len > 1e-9 ? dy / len : 0
  return {
    position: [target[0] + ux * dist, target[1] + uy * dist, target[2] + dist / 2],
    target: [target[0], target[1], target[2]],
  }
}

/** The data needed to place the camera at a frame. */
interface CameraState {
  tracks: Tracks3d | null
  povXuid: string | null
  mode: CameraMode3d
  action: ActionScene3d | null
  originAboveFloor: number
  /** The film's frames per second: the death camera's transition counts seconds since the death. */
  framesPerSecond?: number
  /** The players' feet in GAME coordinates for a camera script's player anchors. */
  subjects: ScriptSubjects
  /** The game's FOV setting (horizontal degrees at 16:9): a camera script's base field. */
  gameFov: number
  camera: THREE.PerspectiveCamera
  /** The surfaces the spring arm ray tests against: the map structure, then the attached layer. */
  pickables: () => THREE.Mesh[]
  raycaster: THREE.Raycaster
  /**
   * Receives the lens at every placement: the playing script pose's focus distance and f-number,
   * or null (no script, a tracked camera, or a script without depth of field).
   */
  setLens?: (lens: Lens3d | null) => void
}

/** Computes the tracked state and places the camera without changing the chosen mode. */
export class ReplayCamera3d {
  private readonly state: CameraState
  private readonly tmpFeet = new THREE.Vector3()
  private readonly tmpPose: DeathCameraPose = { position: new THREE.Vector3(), look: new THREE.Vector3() }
  private readonly tmpDesired = new THREE.Vector3()
  private readonly tmpArm = new THREE.Vector3()
  private readonly tmpHead = new THREE.Vector3()
  private readonly tmpDir = new THREE.Vector3()
  private readonly rise = new THREE.Vector3(0, TP_RISE, 0)
  /** The death camera's orbit after its transition: the death it belongs to and its center (`orbitDead`). */
  private deathOrbit: { death: number | null; center: THREE.Vector3 } | null = null
  private deathOrbitPrev: { death: number | null; center: THREE.Vector3 } | null = null
  /** The spring arm's broadphase over the current pickables (rebuilt when the array changes) and its picks. */
  private broadphase: MeshBroadphase | null = null
  private readonly armMeshes: THREE.Mesh[] = []
  /** The third-person spring arm length in u; -1 until the first placement, which starts at full length. */
  private armLength = -1
  private lastClock = 0
  /** The match step of the current placement (export), or null on screen (wall clock). */
  private matchDt: number | null = null
  private script: CameraScript | null = null
  povSegment: PovApplied | null = null
  private scriptMs = 0
  /** The pose of the last scripted placement, null until the script places a camera. */
  lastScriptPose: ScriptPose | null = null
  /**
   * The playing script pose's `near` (u), the depth the map is cut at (`mapCut3d`), or null (no
   * script pose, a run without one, a tracked camera). The camera's own near plane never moves.
   */
  private cutNear: number | null = null

  constructor(state: CameraState) {
    this.state = state
    if (typeof window !== 'undefined') (window as { __it3dSpringArmStats?: unknown }).__it3dSpringArmStats = springArmStats
  }

  /**
   * povState: the tracked player's state at frame `f`. Dead, the position where they fell; not
   * yet spawned, that of their first spawn.
   */
  povState(f: number): { state: PlayerState3d | null; status: PovStatus } {
    const { tracks, povXuid } = this.state
    if (!tracks || !povXuid) return { state: null, status: 'none' }
    const alive = tracks.sample(povXuid, f)
    if (alive) return { state: alive, status: 'alive' }
    const fallen = tracks.lastLifeBefore(povXuid, f)
    if (fallen) return { state: fallen, status: 'dead' }
    return { state: tracks.firstLifeAfter(povXuid, f), status: 'unspawned' }
  }

  /** setScript sets the camera script driving the free camera, or null to stop it. */
  setScript(script: CameraScript | null): void {
    this.script = script
    if (!script) {
      this.povSegment = null
      this.lastScriptPose = null
      this.state.setLens?.(null)
      this.cutNear = null
    }
  }

  /**
   * mapCutNear: the depth (u, along the view axis) the map is cut at for the frame just placed,
   * the playing script pose's `near`; null when nothing is cut (no scripted placement, or a run
   * without a `near`). Only the map is cut (`mapCut3d`): never players or effects.
   */
  mapCutNear(): number | null { return this.scripted() ? this.cutNear : null }

  /**
   * saveMotion: what a placement carries into the next one (the spring arm's length, the death
   * orbit, the clocks, the script's pose and segment) and the camera's
   * own pose, with the function that puts them all back. The export poses the camera over its
   * frames once without drawing (the sound listener's track) and restores this before it draws.
   */
  saveMotion(): () => void {
    const camera = this.state.camera
    const s = {
      deathOrbit: this.deathOrbit, deathOrbitPrev: this.deathOrbitPrev, armLength: this.armLength,
      lastClock: this.lastClock, matchDt: this.matchDt, povSegment: this.povSegment, scriptMs: this.scriptMs,
      lastScriptPose: this.lastScriptPose, cutNear: this.cutNear,
      position: camera.position.clone(), quaternion: camera.quaternion.clone(), fov: camera.fov,
    }
    return () => {
      Object.assign(this, {
        deathOrbit: s.deathOrbit, deathOrbitPrev: s.deathOrbitPrev, armLength: s.armLength, lastClock: s.lastClock,
        matchDt: s.matchDt, povSegment: s.povSegment, scriptMs: s.scriptMs, lastScriptPose: s.lastScriptPose,
        cutNear: s.cutNear,
      })
      camera.position.copy(s.position)
      camera.quaternion.copy(s.quaternion)
      camera.fov = s.fov
      camera.updateProjectionMatrix()
      camera.updateMatrixWorld()
    }
  }

  /** setScriptTime sets the script's current time (script ms). */
  setScriptTime(sMs: number): void { this.scriptMs = sMs }

  /** scripted: a script is set and the camera is free (a script never moves a tracked camera). */
  scripted(): boolean { return this.script !== null && this.state.mode === 'free' }

  /** activeScript: the script driving the free camera or an applied POV segment. */
  activeScript(): CameraScript | null { return this.script !== null && (this.state.mode === 'free' || this.povSegment !== null) ? this.script : null }

  currentScript(): CameraScript | null { return this.script }

  /** scriptTime: the script's current time (script ms). */
  scriptTime(): number { return this.scriptMs }

  /**
   * placeCamera places the camera on the tracked player (see povState); a set script drives the
   * free camera (see placeScripted), else the free camera stays where it is. `dt`: the seconds of
   * MATCH since the previous placement, given by the video export; absent, the wall clock (the
   * screen plays in real time).
   */
  placeCamera(f: number, dt?: number): PovStatus {
    this.matchDt = dt ?? null
    const { state: s, status } = this.povState(f)
    // The death camera hides the body's head only while it starts inside it (`placeDead`).
    this.state.action?.hideCorpseHead?.(null)
    // The death orbit holds only while placeDead keeps it (`orbitDead`).
    this.deathOrbitPrev = this.deathOrbit
    this.deathOrbit = null
    if (this.scripted()) { this.placeScripted(); return status }
    this.state.setLens?.(null)
    this.cutNear = null
    if (!s || this.state.mode === 'free' || this.state.mode === 'orbit') return status
    // In first person, a dead player follows their ragdoll in third person, or keeps their last eye.
    if (this.state.mode === 'fp' && status === 'dead') { this.placeDead(f, s); return status }
    // Mounted, the biped no longer replicates: the eye follows the vehicle and looks where it goes.
    const rider = this.state.povXuid ? this.state.action?.riderAt(this.state.povXuid, f) ?? null : null
    const [x, y, z] = toThree(s.x, s.y, s.z)
    const eye = rider
      ? rider.clone().setY(rider.y + EYE_HEIGHT)
      : new THREE.Vector3(x, y - this.state.originAboveFloor + EYE_HEIGHT - s.dropOeil, z)
    // On foot in first person, the eye looks along the film's own aim at its full rate
    // (`Tracks3d.viewAim`, linear between the aim samples): the game's per-shot view kick is in
    // that recorded aim, so nothing adds a kick here. Without a full-rate aim, the track's aim.
    const own = this.state.mode === 'fp' && !rider && status === 'alive' && this.state.povXuid ? this.state.tracks?.viewAim?.(this.state.povXuid, f) ?? null : null
    const heading = rider && this.state.povXuid ? this.state.action?.riderHeadingAt(this.state.povXuid, f) ?? s.h : own?.h ?? s.h
    const d = new THREE.Vector3(...aimDirThree(heading, rider ? 0 : own?.p ?? s.p))
    this.state.camera.position.copy(eye)
    if (this.state.mode === 'tp' || rider) this.springArm(eye, d)
    this.state.camera.lookAt(eye.clone().addScaledVector(d, 10))
    return status
  }

  /**
   * placeScripted poses the camera from the script at the current script time; a null pose
   * leaves the camera as it is. The pose is stored in `lastScriptPose` (its target is what the
   * free orbit should keep when the script stops). The pose's shake turns the camera about its
   * own axes after the roll; its lens goes to `setLens`; its `near` is the depth the map is cut
   * at (`mapCutNear`), the camera's own near plane untouched.
   */
  private placeScripted(): void {
    const script = this.script
    if (!script) return
    const pose = evaluateCameraScript(script, this.scriptMs, this.state.subjects, this.state.gameFov)
    if (!pose) { this.state.setLens?.(null); this.cutNear = null; return }
    this.cutNear = pose.near
    const camera = this.state.camera
    camera.position.set(pose.position[0], pose.position[1], pose.position[2])
    camera.lookAt(pose.target[0], pose.target[1], pose.target[2])
    camera.rotateZ((-pose.rollDeg * Math.PI) / 180) // a positive roll turns the frame clockwise
    const { yawDeg, pitchDeg, rollDeg } = pose.shake
    if (yawDeg !== 0 || pitchDeg !== 0 || rollDeg !== 0) {
      const rad = Math.PI / 180
      camera.rotateY(yawDeg * rad) // a positive yaw turns the view left
      camera.rotateX(pitchDeg * rad) // a positive pitch turns it up
      camera.rotateZ(-rollDeg * rad) // a positive roll turns the frame clockwise, like the key's
    }
    this.lastScriptPose = pose
    const { focusDistance, aperture } = pose
    this.state.setLens?.(focusDistance !== null && aperture !== null ? { focusDistance, aperture } : null)
  }

  /** springArm: the third-person camera, pulled in by the map when the arm from the head hits it. */
  private springArm(eye: THREE.Vector3, d: THREE.Vector3): void {
    this.tmpDesired.copy(eye).addScaledVector(d, -TP_DISTANCE).add(this.rise)
    this.castArm(eye, this.tmpDesired)
  }

  /** castArm: the camera on the arm from `eye` to `desired` (`tmpDesired` may be passed), pulled in by the map. */
  private castArm(eye: THREE.Vector3, desired: THREE.Vector3): void {
    if (desired !== this.tmpDesired) this.tmpDesired.copy(desired)
    const fullLength = eye.distanceTo(this.tmpDesired)
    this.tmpArm.copy(this.tmpDesired).sub(eye).normalize()
    let hit: number | null = null
    const pickables = this.state.pickables()
    if (pickables.length > 0) {
      // Only the meshes whose world boxes the arm crosses, in their order among the pickables: the
      // same nearest hit as a raycast over them all.
      if (!this.broadphase || this.broadphase.meshes !== pickables) this.broadphase = new MeshBroadphase(pickables)
      const tested = this.broadphase.candidates(eye, this.tmpArm, fullLength, this.armMeshes)
      springArmStats.casts++
      springArmStats.lastTested = tested.length
      springArmStats.tested += tested.length
      const raycaster = this.state.raycaster
      raycaster.firstHitOnly = true
      raycaster.far = fullLength
      raycaster.set(eye, this.tmpArm)
      const first = tested.length > 0 ? raycaster.intersectObjects(tested, false)[0] : undefined
      hit = first ? first.distance : null
    }
    const prev = this.armLength < 0 ? fullLength : this.armLength
    this.armLength = springArmLength(eye, this.tmpDesired, hit, prev, this.deltaTime())
    this.state.camera.position.copy(eye).addScaledVector(this.tmpArm, this.armLength)
  }

  /**
   * deltaTime: seconds since the previous placement, clamped so a pause does not skip the ease.
   * During an export, the match step it was given: the wall clock there measures render cost.
   */
  private deltaTime(): number {
    if (this.matchDt !== null) {
      // The screen's clock restarts from zero after the export instead of seeing one long step.
      this.lastClock = 0
      return Math.min(Math.max(this.matchDt, 0), 0.1)
    }
    const now = performance.now()
    const dt = this.lastClock === 0 ? 0 : (now - this.lastClock) / 1000
    this.lastClock = now
    return Math.min(Math.max(dt, 0), 0.1)
  }

  /**
   * placeDead: in first person, a dead player's camera goes to the game's death camera on their
   * body (`deathCameraPose`), or keeps their last eye without a body. It leaves the eye they died
   * with and blends to the death camera over the game's 2 s transition (`deathCameraBlend`): the
   * position along the line between them, the gaze turning from the last aim to the body. The
   * death camera's eye hangs on an arm from its look-at point, so a wall between the body and the
   * eye pulls it in (the spring arm's clearance), the blend running toward that pulled-in eye.
   */
  private placeDead(f: number, s: PlayerState3d): void {
    const xuid = this.state.povXuid
    const body = xuid ? this.state.action?.corpseFeet(xuid, f, this.tmpFeet) ?? null : null
    const subject = povSubject(false, body, s.h)
    if (subject.kind !== 'corpse') { this.holdEye(s); return }
    const pose = deathCameraPose(subject.feet, subject.heading, this.tmpPose)
    const cam = this.state.camera
    const death = xuid ? this.state.tracks?.lifeEndBefore?.(xuid, f) ?? null : null
    const fps = this.state.framesPerSecond ?? 0
    const w = death === null || fps <= 0 ? 1 : deathCameraBlend((f - death) / fps)
    if (w >= 1) { this.orbitDead(pose, death); return }
    this.castArm(pose.look, pose.position)
    // Still near the eye the player died with, inside the body's helmet: the head is hidden until the
    // transition ends (the game's first-person view never draws its own head; INFERRED for the game's
    // transition).
    if (xuid) this.state.action?.hideCorpseHead?.(xuid)
    // The eye they died with (`holdEye`'s), and its aim.
    const [x, y, z] = toThree(s.x, s.y, s.z)
    this.tmpHead.set(x, y - this.state.originAboveFloor + EYE_HEIGHT - s.dropOeil, z)
    const fromDir = this.tmpDir.set(...aimDirThree(s.h, s.p))
    const toDir = this.tmpArm.copy(pose.look).sub(cam.position).normalize()
    cam.position.lerpVectors(this.tmpHead, cam.position, w)
    fromDir.lerp(toDir, w).normalize()
    cam.lookAt(this.tmpHead.copy(cam.position).add(fromDir))
  }

  /**
   * orbitDead: once the transition has ended, the death camera is the viewer's to turn: it stays
   * at the death camera's distance from its center, the direction the user's orbit left it in
   * (`deathOrbitCenter` hands the scene the center, the orbit controls turn the camera about it
   * between placements). The first placement of a death starts from the game's pose.
   */
  private orbitDead(pose: DeathCameraPose, death: number | null): void {
    const cam = this.state.camera
    const center = pose.look
    const prev = this.deathOrbitPrev
    if (prev === null || prev.death !== death) {
      this.deathOrbit = { death, center: center.clone() }
      this.castArm(center, pose.position)
    } else {
      this.deathOrbit = prev
      prev.center.copy(center)
      const dir = this.tmpDir.copy(cam.position).sub(center)
      if (dir.lengthSq() > 1e-8) pose.position.copy(center).addScaledVector(dir.normalize(), DEATH_CAM.orbit)
      this.castArm(center, pose.position)
    }
    cam.lookAt(center)
  }

  /**
   * deathOrbitCenter: the point the dead player's camera turns about at the frame just placed (the
   * viewer's orbit controls take it as their target), null outside a death's orbit.
   */
  deathOrbitCenter(): THREE.Vector3 | null {
    return this.deathOrbit?.center ?? null
  }
  /** holdEye: without a known body, the eye stays at the player's last frame alive, looking where they were looking. */
  private holdEye(s: PlayerState3d): void {
    const [x, y, z] = toThree(s.x, s.y, s.z)
    const eye = new THREE.Vector3(x, y - this.state.originAboveFloor + EYE_HEIGHT - s.dropOeil, z)
    const d = new THREE.Vector3(...aimDirThree(s.h, 0))
    this.state.camera.position.copy(eye)
    this.state.camera.lookAt(eye.addScaledVector(d, 10))
  }
}

/**
 * measureOriginAboveFloor: the published origin's median height above the floor, measured by
 * raycasting downward under the player's points. It sets where to place the eye and the capsule.
 * Measured against the nearest of the given surfaces, the map's structure and the posed layer's:
 * a Forge map's floor lives in the layer, not the canvas, so the layer must be included or a spawn
 * near the canvas's ground would be dropped to it (the map alone is passed before the layer arrives).
 */
export function measureOriginAboveFloor(pts: readonly { x: number; y: number; z: number }[], down: FloorCast | null): number {
  if (!down) return 0
  const step = Math.max(1, Math.floor(pts.length / FLOOR_SAMPLES))
  const gaps: number[] = []
  const from = new THREE.Vector3()
  for (let i = 0; i < pts.length; i += step) {
    const [x, y, z] = toThree(pts[i].x, pts[i].y, pts[i].z)
    const hitY = down(from.set(x, y + FLOOR_CAST_ABOVE, z), FLOOR_CAST_LENGTH)
    if (hitY !== null) gaps.push(y - hitY)
  }
  if (gaps.length === 0) return 0
  gaps.sort((a, b) => a - b)
  return gaps[Math.floor(0.5 * (gaps.length - 1))]
}

/** The floor cast starts this far above a point and reaches this far down (world units). */
const FLOOR_CAST_ABOVE = 0.1
const FLOOR_CAST_LENGTH = 2

/**
 * FloorCast: the height (world y) of the first surface straight down from `from` within `length`,
 * null when none. `from` is the caller's scratch vector, only read.
 */
export type FloorCast = (from: THREE.Vector3, length: number) => number | null

/**
 * raycasterFloorCast: a `FloorCast` over `pickables` with `raycaster` (each mesh's own side, first
 * hit only); null without pickables. Every pickable whose bounding sphere meets the downward line
 * is tested, whatever its distance: the scene measures through its broadphase instead
 * (`ReplayScene3d.floorCast`); 400 casts this way over Outlook's surfaces allocated 2 GB.
 */
export function raycasterFloorCast(pickables: readonly THREE.Mesh[], raycaster: THREE.Raycaster): FloorCast | null {
  if (pickables.length === 0) return null
  const list = [...pickables]
  const DOWN = new THREE.Vector3(0, -1, 0)
  return (from, length) => {
    raycaster.firstHitOnly = true
    raycaster.near = 0
    raycaster.far = length
    raycaster.set(from, DOWN)
    const hit = raycaster.intersectObjects(list, false)[0]
    return hit ? hit.point.y : null
  }
}

/**
 * The spring arm's costs (`window.__it3dSpringArmStats`): `casts` arms cast, `tested` the meshes
 * raycast over them all and `lastTested` on the last one, of `meshes` pickables (`gridded` filed in
 * the grid's `cells`, `big` box-tested every cast, `moving` raycast every cast).
 */
export const springArmStats = { casts: 0, tested: 0, lastTested: 0, meshes: 0, gridded: 0, big: 0, moving: 0, cells: 0, builds: 0 }

/** The broadphase's cell edge (world units), and the most cells one mesh is filed in (a bigger box is box-tested every cast). */
const GRID_CELL = 4
const GRID_MAX_CELLS = 64
/** Boxes are grown by this much (world units) before the segment test: a conservative test only adds meshes. */
const BOX_EPS = 1e-4

/**
 * movingMesh: a mesh whose world box may change after load, so the broadphase raycasts it every
 * time: skinned, instanced, batched or morphed geometry, a map motion node's subtree
 * (`mapMotion3d`), or a Forge prop's (`forgeProps3d`, its nodes animated).
 */
export function movingMesh(m: THREE.Mesh): boolean {
  if ((m as THREE.SkinnedMesh).isSkinnedMesh || (m as THREE.InstancedMesh).isInstancedMesh || (m as { isBatchedMesh?: boolean }).isBatchedMesh) return true
  if (m.geometry.morphAttributes?.position?.length) return true
  if (motionNodeOf(m)) return true
  for (let o: THREE.Object3D | null = m; o; o = o.parent) if (o.userData?.[PROP_KEY]) return true
  return false
}

/**
 * MeshBroadphase — a static uniform grid over meshes' world boxes, built once, that answers which
 * meshes a segment may hit: those whose box (grown by BOX_EPS) the segment crosses, and every
 * moving mesh (`movingMesh`). A hit lies on the segment and on a triangle, so inside the mesh's world
 * box: a raycast over the answer finds the same nearest hit as one over every mesh. The answer keeps
 * the meshes' order, so ties between meshes resolve as before.
 */
export class MeshBroadphase {
  readonly meshes: readonly THREE.Mesh[]
  /** Per mesh, its world box as [minX, minY, minZ, maxX, maxY, maxZ] (grown by BOX_EPS). */
  private readonly boxes: Float64Array
  private readonly cells = new Map<number, number[]>()
  private readonly big: number[] = []
  private readonly moving: number[] = []
  private readonly seen: Uint32Array
  private readonly picked: number[] = []
  private tick = 0
  private readonly origin = [0, 0, 0]
  private readonly dims = [0, 0, 0]

  constructor(meshes: readonly THREE.Mesh[]) {
    this.meshes = meshes
    this.boxes = new Float64Array(meshes.length * 6)
    this.seen = new Uint32Array(meshes.length)
    const box = new THREE.Box3()
    const lo = [Infinity, Infinity, Infinity]
    const hi = [-Infinity, -Infinity, -Infinity]
    const fixed: number[] = []
    meshes.forEach((m, n) => {
      if (movingMesh(m)) { this.moving.push(n); return }
      m.updateWorldMatrix(true, false)
      const g = m.geometry
      if (g.boundingBox) box.copy(g.boundingBox)
      else if (g.boundsTree) g.boundsTree.getBoundingBox(box)
      else { g.computeBoundingBox(); box.copy(g.boundingBox!) }
      box.applyMatrix4(m.matrixWorld)
      const v = [box.min.x - BOX_EPS, box.min.y - BOX_EPS, box.min.z - BOX_EPS, box.max.x + BOX_EPS, box.max.y + BOX_EPS, box.max.z + BOX_EPS]
      if (box.isEmpty() || !v.every(Number.isFinite)) { this.moving.push(n); return }
      this.boxes.set(v, n * 6)
      for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], v[a]); hi[a] = Math.max(hi[a], v[a + 3]) }
      fixed.push(n)
    })
    if (fixed.length > 0) {
      for (let a = 0; a < 3; a++) {
        this.origin[a] = lo[a]
        this.dims[a] = Math.floor((hi[a] - lo[a]) / GRID_CELL) + 1
      }
    }
    for (const n of fixed) {
      const b = n * 6
      const r = [0, 1, 2].map((a) => [this.cellOf(a, this.boxes[b + a]), this.cellOf(a, this.boxes[b + a + 3])])
      if ((r[0][1] - r[0][0] + 1) * (r[1][1] - r[1][0] + 1) * (r[2][1] - r[2][0] + 1) > GRID_MAX_CELLS) { this.big.push(n); continue }
      for (let i = r[0][0]; i <= r[0][1]; i++) for (let j = r[1][0]; j <= r[1][1]; j++) for (let k = r[2][0]; k <= r[2][1]; k++) {
        const key = this.keyOf(i, j, k)
        const list = this.cells.get(key)
        if (list) list.push(n)
        else this.cells.set(key, [n])
      }
    }
    springArmStats.builds++
    springArmStats.meshes = meshes.length
    springArmStats.moving = this.moving.length
    springArmStats.big = this.big.length
    springArmStats.gridded = fixed.length - this.big.length
    springArmStats.cells = this.cells.size
  }

  /**
   * candidates: into `out` (cleared), the meshes the segment from `from` along the unit `dir` for
   * `length` may hit, in their order among `meshes`; returns `out`.
   */
  candidates(from: THREE.Vector3, dir: THREE.Vector3, length: number, out: THREE.Mesh[]): THREE.Mesh[] {
    out.length = 0
    const picked = this.picked
    picked.length = 0
    if (++this.tick === 0xffffffff) { this.seen.fill(0); this.tick = 1 }
    const tick = this.tick
    const ex = from.x + dir.x * length, ey = from.y + dir.y * length, ez = from.z + dir.z * length
    if (this.cells.size > 0) {
      const i0 = Math.max(0, this.cellOf(0, Math.min(from.x, ex))), i1 = Math.min(this.dims[0] - 1, this.cellOf(0, Math.max(from.x, ex)))
      const j0 = Math.max(0, this.cellOf(1, Math.min(from.y, ey))), j1 = Math.min(this.dims[1] - 1, this.cellOf(1, Math.max(from.y, ey)))
      const k0 = Math.max(0, this.cellOf(2, Math.min(from.z, ez))), k1 = Math.min(this.dims[2] - 1, this.cellOf(2, Math.max(from.z, ez)))
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) for (let k = k0; k <= k1; k++) {
        const list = this.cells.get(this.keyOf(i, j, k))
        if (!list) continue
        for (const n of list) {
          if (this.seen[n] === tick) continue
          this.seen[n] = tick
          if (this.crosses(n, from, dir, length)) picked.push(n)
        }
      }
    }
    for (const n of this.big) if (this.crosses(n, from, dir, length)) picked.push(n)
    for (const n of this.moving) picked.push(n)
    picked.sort((a, b) => a - b)
    for (const n of picked) out.push(this.meshes[n])
    return out
  }

  private cellOf(axis: number, v: number): number {
    return Math.floor((v - this.origin[axis]) / GRID_CELL)
  }

  private keyOf(i: number, j: number, k: number): number {
    return i + this.dims[0] * (j + this.dims[1] * k)
  }

  /** crosses: the segment meets mesh `n`'s grown world box (inclusive slab test). */
  private crosses(n: number, from: THREE.Vector3, dir: THREE.Vector3, length: number): boolean {
    const b = this.boxes
    const o = n * 6
    let t0 = 0, t1 = length
    for (let a = 0; a < 3; a++) {
      const p = a === 0 ? from.x : a === 1 ? from.y : from.z
      const d = a === 0 ? dir.x : a === 1 ? dir.y : dir.z
      const lo = b[o + a], hi = b[o + a + 3]
      if (d === 0) {
        if (p < lo || p > hi) return false
        continue
      }
      let u = (lo - p) / d, w = (hi - p) / d
      if (u > w) { const s = u; u = w; w = s }
      if (u > t0) t0 = u
      if (w < t1) t1 = w
      if (t0 > t1) return false
    }
    return true
  }
}
