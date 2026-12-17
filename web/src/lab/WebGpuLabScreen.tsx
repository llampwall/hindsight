// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * WebGpuLabScreen — the WebGPU measurement lab (`webgpuLab.ts`) at
 * `#/lab/webgpu?match=<matchId>&renderer=webgl|webgpu&seconds=10&textures=on|off` (textures off
 * by default). Reached only by that hash
 * (`tools/theater.mjs lab`), linked from no UI, and loaded lazily by `App.tsx`.
 */
import { useEffect, useRef, useState } from 'react'

import { meshUrl } from '../lib/api/standalone'
import { useTextureQuality } from '../features/match-replay/settings/useTextureQuality'
import { runLab, type LabRenderer, type LabResult } from './webgpuLab'

export interface LabParams { matchId: string; renderer: LabRenderer; seconds: number; textures: boolean }

/** parseLabQuery reads the lab's query (the part of the hash after `?`). */
export function parseLabQuery(query: string): LabParams {
  const q = new URLSearchParams(query)
  const renderer: LabRenderer = q.get('renderer') === 'webgpu' ? 'webgpu' : 'webgl'
  const seconds = Number(q.get('seconds'))
  return { matchId: q.get('match') ?? '', renderer, textures: q.get('textures') === 'on', seconds: Number.isFinite(seconds) && seconds > 0 ? Math.min(120, seconds) : 10 }
}

export default function WebGpuLabScreen({ query }: { query: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [result, setResult] = useState<LabResult | null>(null)
  const { quality } = useTextureQuality()
  const params = parseLabQuery(query)
  const key = `${params.matchId}|${params.renderer}|${params.seconds}|${params.textures}|${quality}`
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    if (!params.matchId) {
      const r: LabResult = { renderer: params.renderer, stage: 'failed', done: true, error: 'no match= in the lab route' }
      window.__it3dLab = r
      setResult(r)
      return
    }
    window.__it3dLab = { renderer: params.renderer, stage: 'starting', done: false }
    const abort = new AbortController()
    void runLab({ ...params, meshPath: meshUrl(params.matchId, quality), canvas, signal: abort.signal }).then((r) => {
      if (!abort.signal.aborted) setResult(r)
    })
    return () => abort.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  return (
    <div style={{ position: 'fixed', inset: 0, background: '#000' }}>
      {/* A fresh canvas per run: a canvas keeps the first context type it was given. */}
      <canvas key={key} ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />
      <pre style={{ position: 'absolute', top: 8, left: 8, margin: 0, color: '#9f9', font: '12px monospace', pointerEvents: 'none' }}>
        {result ? JSON.stringify(result, null, 2) : `lab: ${params.renderer} ${params.matchId} running`}
      </pre>
    </div>
  )
}
