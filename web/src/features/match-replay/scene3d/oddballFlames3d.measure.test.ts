// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.

// A measurement, not a gate: the first-person Oddball flames (bfcde6cd systems 0 and 1, particle
// 029c944c) simulated by the weapon idle layer's own code for 2 s at 30 fps, printed per system.
// It reads the exported weapons library (IT3D_DATA_DIR or the checkout's data folder) and skips
// without it: game-derived data is never committed.
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { effectScales, parseIdleEffects, simulateSystem, type LiveParticle } from './weaponIdleEffects3dModel'
import { spriteRectOf } from './particleDraw3d'

function indexPath(): string | null {
  const dirs = [process.env.IT3D_DATA_DIR, path.resolve(__dirname, '../../../../../data'), path.resolve(__dirname, '../../../../../../../data')]
  for (const d of dirs) {
    if (!d) continue
    const p = path.join(d, 'weapons', 'index.json')
    if (fs.existsSync(p)) return p
  }
  return null
}

const file = indexPath()

describe.skipIf(!file)('Oddball first-person flames, measured', () => {
  it('prints each flame system over 2 s at 30 fps', () => {
    const doc = JSON.parse(fs.readFileSync(file!, 'utf8')) as { idle_effects?: unknown }
    const table = parseIdleEffects(doc)
    const effects = table?.['0017592c'] ?? []
    const e = effects.find((x) => x.effect === 'bfcde6cd')
    expect(e).toBeDefined()
    const scales = effectScales(e!, { ready: true, reloading: false })
    const k = 1 // the skull's own model units: the FP rig scale multiplies skull and flames alike
    const rows: string[] = [`scaleA ${scales.scaleA.toFixed(3)} scaleB ${scales.scaleB.toFixed(3)}`]
    e!.systems.forEach((s, si) => {
      if (s.particle !== '029c944c' || s.cameraMode !== 1) return
      const [rhx, rhy] = spriteRectOf(s, s.emitter.billboard === 0 ? 'facing' : 'perpendicular')
      const out: LiveParticle[] = []
      const alive: number[] = []
      const seen = new Map<string, number>()
      let hx = [Infinity, -Infinity]
      let hy = [Infinity, -Infinity]
      let size = [Infinity, -Infinity]
      let sx = [Infinity, -Infinity]
      let sy = [Infinity, -Infinity]
      let alpha = [Infinity, -Infinity]
      const span = (r: number[], v: number) => { r[0] = Math.min(r[0], v); r[1] = Math.max(r[1], v) }
      for (let f = 0; f < 60; f++) {
        const t = 100 + f / 30
        simulateSystem(s, t, 7, si, { ...scales, cameraDistance: 0 }, out)
        alive.push(out.length)
        for (const p of out) {
          seen.set(`${p.rand0.toFixed(6)}:${p.rand1.toFixed(6)}`, t)
          span(size, p.size)
          span(sx, p.scaleX)
          span(sy, p.scaleY)
          span(alpha, p.alpha)
          span(hx, p.size * p.scaleX * k * rhx)
          span(hy, p.size * p.scaleY * k * rhy)
        }
      }
      const f2 = (r: number[]) => `${r[0].toFixed(4)}-${r[1].toFixed(4)}`
      rows.push(`system ${si} billboard ${s.emitter.billboard}: alive ${Math.min(...alive)}-${Math.max(...alive)}, distinct ${seen.size} in 2 s, size ${f2(size)}, scaleX ${f2(sx)}, scaleY ${f2(sy)}, rect half (${rhx}, ${rhy}), half sides x ${f2(hx)} y ${f2(hy)}, alpha ${f2(alpha)}`)
    })
    // The test setup silences the console: MEASURE_OUT names a file to write the table to.
    if (process.env.MEASURE_OUT) fs.writeFileSync(process.env.MEASURE_OUT, rows.join('\n') + '\n')
  })
})
