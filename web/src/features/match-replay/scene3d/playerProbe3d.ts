// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * playerProbe3d.ts — PLAYERS' ENVIRONMENT PROBE: a player's armor (and the first-person rig)
 * carries the reflection at its position (`lighting.reflectionAt`: the level's own probe whose
 * Cubemap Volume holds it, else a captured probe) — reflections off, `envMap` null, like the map.
 *
 * A level probe is the game's reflection only: its intensity is the volume's Intensity Scale, and
 * the material's level-reflection flag is set, so the baked graft neither dims it by the
 * baked-to-view ratio nor lets it into the diffuse where a baked region covers (as on a map
 * surface on a level probe, `bakedLightShader` FRAGMENT_APPLY). A captured probe keeps
 * intensity 1 (the game's own cube scale, `lighting.ts`) and that correction.
 *
 * The assignment repeats every frame, with no write when the probe is already carried: a change
 * between two probes of the same kind does not recompile the material; only the probe <-> no-probe
 * toggle does (`needsUpdate`).
 */
import * as THREE from 'three'

import { bakedLightOf, setLevelReflection } from './bakedLightShader'
import { setProbeSlot } from './probeAtlas3d'

/**
 * A reflection to carry: its prefiltered probe, intensity, and whether it is the level's own.
 * `atlas`: the same probe's slot in the map's probe atlas (`Lighting.reflectionAt`), when the atlas
 * is live. A material with the baked-light graft then draws the level's own deferred reflection, as
 * the map does: the Cubemap Volumes holding each pixel, blended per pixel with box parallax, the
 * game's Fresnel, this probe as the fill where no volume holds the pixel (probeAtlas3d
 * ATLAS_VOLUME_FUNCTIONS; the game's pass 28297e68 gives characters' G-buffer pixels the same pass
 * as the level's). The intensity then comes from the atlas's table, as on the map.
 */
export interface CarriedReflection {
  probe: THREE.Texture
  intensity: number
  level: boolean
  atlas?: { texture: THREE.Texture; slot: number } | null
}

/**
 * assignPlayerProbe gives `material` reflection `r` (a captured probe texture at intensity 1,
 * a `CarriedReflection`, or null: reflections off), without rewriting a material that already
 * carries it. The atlas goes only on a material with the baked-light graft: without the graft's
 * chunk rewrite, three would sample the atlas as one PMREM image.
 */
export function assignPlayerProbe(material: THREE.Material, r: THREE.Texture | CarriedReflection | null): void {
  if (!(material instanceof THREE.MeshStandardMaterial)) return
  const carried = r === null ? null : r instanceof THREE.Texture ? { probe: r, intensity: 1, level: false } : r
  const atlas = carried && !(r instanceof THREE.Texture) && carried.atlas && bakedLightOf(material) ? carried.atlas : null
  const probe = atlas?.texture ?? carried?.probe ?? null
  if (carried) {
    material.envMapIntensity = carried.intensity
    setLevelReflection(material, carried.level)
  }
  // A uniform: a change of slot does not recompile.
  if (atlas) setProbeSlot(material, atlas.slot)
  if (material.envMap === probe) return
  const toggled = material.envMap === null ? probe !== null : probe === null
  material.envMap = probe
  if (toggled) material.needsUpdate = true
}

/** assignPlayerProbes: `assignPlayerProbe` on every material of `materials`. */
export function assignPlayerProbes(materials: readonly THREE.Material[], r: THREE.Texture | CarriedReflection | null): void {
  for (const material of materials) assignPlayerProbe(material, r)
}

/** standardMaterials: the standard (and physical) materials under `roots`, each once. */
export function standardMaterials(roots: readonly THREE.Object3D[]): THREE.MeshStandardMaterial[] {
  const out = new Set<THREE.MeshStandardMaterial>()
  for (const root of roots) root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return
    for (const m of Array.isArray(object.material) ? object.material : [object.material]) if (m instanceof THREE.MeshStandardMaterial) out.add(m)
  })
  return [...out]
}

/**
 * withReflection gives `materials` probe `probe` while `render` (a compile) runs, then puts back
 * each one's own: a compile takes its programs at the call, as the warm-up's camouflage pass does.
 */
export function withReflection<T>(materials: readonly THREE.MeshStandardMaterial[], probe: THREE.Texture | ((material: THREE.MeshStandardMaterial) => THREE.Texture | null), render: () => T): T {
  const own = materials.map((m) => m.envMap)
  try {
    for (const m of materials) m.envMap = typeof probe === 'function' ? (probe(m) ?? m.envMap) : probe
    return render()
  } finally {
    materials.forEach((m, i) => { m.envMap = own[i] ?? null })
  }
}

/**
 * The level probe players draw when its prefiltered size is not the captured probes'
 * (`Lighting.playerReflectionVariant`), read when a player's copy is made: the live scene sets
 * the source, null without one.
 */
let reflectionVariant: (() => THREE.Texture | null) | null = null

let atlasVariant: (() => THREE.Texture | null) | null = null
let compileProbes: PlayerCompileProbes | null = null

/** setPlayerReflectionVariant: the live scene's source of that probe, and of the probe atlas players draw (`Lighting.playerAtlasVariant`). */
export function setPlayerReflectionVariant(source: () => THREE.Texture | null, atlas: (() => THREE.Texture | null) | null = null): void {
  compileProbes = null
  reflectionVariant = source
  atlasVariant = atlas
}

/** clearPlayerReflectionVariant: the scene is gone; only its own source is cleared (a newer scene's stays). */
export function clearPlayerReflectionVariant(source: () => THREE.Texture | null): void {
  if (reflectionVariant !== source) return
  reflectionVariant = null
  atlasVariant = null
  compileProbes = null
}

/** Extra level pass for the original warm-up. A selected copy already compiled with its probe. */
export function playerReflectionVariant(): THREE.Texture | null { return playerCompileProbes() ? null : reflectionVariant?.() ?? null }

/** playerAtlasVariant: the probe atlas players' grafted materials draw under now, or null. */
export function playerAtlasVariant(): THREE.Texture | null { return atlasVariant?.() ?? null }

/**
 * onAtlas: the atlas for a material that draws under it (`assignPlayerProbe`'s rule: the baked-light
 * graft), null for any other (it keeps its own state in a `withReflection` pass).
 */
export function onAtlas(atlas: THREE.Texture): (material: THREE.MeshStandardMaterial) => THREE.Texture | null {
  return (material) => (bakedLightOf(material) ? atlas : null)
}

export interface PlayerCompileProbes {
  level: THREE.Texture
  atlas: THREE.Texture
}

/** A late attach from an old scene cannot replace the live scene's choices. */
export function setPlayerCompileProbes(source: () => THREE.Texture | null, probes: PlayerCompileProbes | null): void {
  if (reflectionVariant !== source) return
  compileProbes = probes
  recipients = new WeakMap()
}

/** Stop specializing if the scene loses the atlas or turns reflections off. */
export function playerCompileProbes(): PlayerCompileProbes | null {
  return compileProbes && playerAtlasVariant() === compileProbes.atlas ? compileProbes : null
}

// Tag only copies that receive assignPlayerProbe. Shared sources, attached gadgets and
// unpainted pieces can live under the same root and still use the scene environment.
type Recipient = 'first' | 'world' | 'held'
let recipients = new WeakMap<THREE.Material, Recipient>()

export function markProbeRecipient(material: THREE.Material, role: Recipient): void {
  if (compileProbes) recipients.set(material, role)
}

export function mirrorProbeRecipient(source: THREE.Material, merged: THREE.Material): void {
  const role = recipients.get(source)
  if (role) recipients.set(merged, role)
}

/**
 * Only the program key matters here. Leave intensity, slot and level flag intact.
 * Restore synchronously, even when the caller returns an outstanding link promise.
 * Held guns keep their base state too. They can double as the first-person fallback.
 */
export function withPlayerCompileProbes<T>(roots: readonly THREE.Object3D[], run: () => T, probes = playerCompileProbes()): T {
  if (!probes) return run()
  const materials = standardMaterials(roots).filter((m) => {
    const role = recipients.get(m)
    return role === 'first' || role === 'world'
  })
  return withReflection(materials, (m) => recipients.get(m) === 'world' && bakedLightOf(m) ? probes.atlas : probes.level, run)
}

/** Also cover a parked gun when taken into a third-person hand, including its merged draw. */
export function withHeldWorldProbes(root: THREE.Object3D, probes: PlayerCompileProbes, run: () => void): void {
  const held = standardMaterials([root]).filter((m) => recipients.get(m) === 'held')
  if (held.length) withReflection(held, (m) => bakedLightOf(m) ? probes.atlas : probes.level, run)
}
