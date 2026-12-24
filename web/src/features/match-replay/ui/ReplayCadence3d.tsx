// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { useEffect, useRef, type RefObject } from 'react'
import { tokenCssVar } from '@/lib/accessibility/semantic-tokens'

import { readPlayback, type PlaybackMeter, type PlaybackReading } from '../model/playbackMeter_logic'
import { PROFILE_STEPS, PASS_COST_NAMES, type PassCostName, type RenderProfile } from '../scene3d/renderProfile3d'
import { setPerfMeterShown } from '../scene3d/perfMeasure3d'
import type { ReplayLocale } from '../i18n/i18n'
import { SCENE3D_TEXT } from '../i18n/scene3dText'
import { useReplay3dMeter } from '../settings/useReplay3dMeter'

/** The key that shows or hides the meter (the drawer's "Show playback FPS" toggle flips the same flag). */
const METER_KEY_STROKE = '`'
/** How often the meter is read (ms): four times a second. */
const READ_EVERY_MS = 250

/** typing: the keystroke goes to an input field, the key belongs to it. */
function typing(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
}

/** The snapshot published on `window.__it3dPerf` at each reading (console reads, A/B measurements). */
export interface PerfSnapshot {
  at: number
  playbackFps: number
  filmFps: number
  realtime: number
  frameMsAvg: number
  frameMsWorst: number
  /** The 95th and 99th percentile frame time of the last second (ms): the slow frames the average hides. */
  frameMsP95: number
  frameMsP99: number
  /** Frames over the 16.7 ms (60 fps) budget in the last second, as a count and a fraction of it. */
  slowFrames: number
  slowShare: number
  scriptMs: number
  /** Average frame time of frames the auto exposure meter also drew during; null without any in the window. */
  meterFrameMs: number | null
  /** Average frame time of the other frames; null without any in the window. */
  otherFrameMs: number | null
  stagesMs: Record<(typeof PROFILE_STEPS)[number], number>
  calls: number
  triangles: number
  geometries: number
  textures: number
  pixelRatio: number
  width: number
  height: number
  /** The GPU time of the frame's draws (ms, smoothed); null without the timer extension. */
  gpuMs: number | null
  /** The GPU time of the bloom pass alone (ms, smoothed); null with bloom off or without the timer extension. */
  bloomGpuMs: number | null
  /**
   * What each pass drew at the last frame (the scene pass without the shadow updates), and its own
   * GPU time (`gpuMs`, ms to 0.01, smoothed, nested passes excluded), absent without the timer extension.
   */
  passes: Record<PassCostName, { calls: number; triangles: number; gpuMs?: number; cpuMs?: number }>
}

declare global {
  interface Window {
    __it3dPerf?: Readonly<PerfSnapshot>
  }
}

/** snapshotOf: the reading and the render profile as one plain object. */
export function snapshotOf(r: PlaybackReading, filmFps: number, p: RenderProfile | null, at: number): PerfSnapshot {
  const stagesMs = Object.fromEntries(PROFILE_STEPS.map((name, i) => [name, round1(p?.ms[i] ?? 0)])) as PerfSnapshot['stagesMs']
  return {
    at,
    playbackFps: round1(r.displayedFps),
    filmFps: round1(filmFps),
    realtime: Math.round(r.realtime * 100) / 100,
    frameMsAvg: round1(r.frameMsAvg),
    frameMsWorst: round1(r.frameMsWorst),
    frameMsP95: round1(r.frameMsP95),
    frameMsP99: round1(r.frameMsP99),
    slowFrames: r.slowFrames,
    slowShare: Math.round(r.slowShare * 1000) / 1000,
    scriptMs: round1(r.scriptMs),
    meterFrameMs: r.meterFrameMs === null ? null : round1(r.meterFrameMs),
    otherFrameMs: r.otherFrameMs === null ? null : round1(r.otherFrameMs),
    stagesMs,
    calls: p?.calls ?? 0,
    triangles: p?.triangles ?? 0,
    geometries: p?.geometries ?? 0,
    textures: p?.textures ?? 0,
    pixelRatio: p?.pixelRatio ?? 1,
    width: p?.width ?? 0,
    height: p?.height ?? 0,
    gpuMs: p?.gpuMs == null ? null : round1(p.gpuMs),
    bloomGpuMs: p?.bloomGpuMs == null ? null : round1(p.bloomGpuMs),
    passes: Object.fromEntries(PASS_COST_NAMES.map((n) => [n, passOf(p?.passes[n])])) as PerfSnapshot['passes'],
  }
}

function passOf(pass: RenderProfile['passes'][PassCostName] | undefined): PerfSnapshot['passes'][PassCostName] {
  const out: PerfSnapshot['passes'][PassCostName] = { calls: pass?.calls ?? 0, triangles: pass?.triangles ?? 0 }
  if (pass?.gpuMs !== undefined) out.gpuMs = Math.round(pass.gpuMs * 100) / 100
  if (pass?.cpuMs !== undefined) out.cpuMs = Math.round(pass.cpuMs * 100) / 100
  return out
}

function round1(v: number): number {
  return Math.round(v * 10) / 10
}

/** meterLines: the headline (« 13 fps · 1.00x ») and the smaller lines (frame time and render cost, stages, passes).
 *  The document's sample rate is not shown next to the fps: it is not a target (playback interpolates
 *  between samples) and not the game's own recording rate. */
export function meterLines(s: PerfSnapshot, t: (typeof SCENE3D_TEXT)[ReplayLocale]): [string, string, string, string] {
  const ratio = s.realtime > 0 ? `${s.realtime.toFixed(2)}x` : t.cadencePaused
  const head = `${Math.round(s.playbackFps)} ${t.cadenceIps} · ${ratio}`
  const slowPct = Math.round(s.slowShare * 100)
  const cost = `${s.frameMsAvg.toFixed(1)} ms · ${t.cadencePire} ${s.frameMsWorst.toFixed(1)} ms · p95 ${s.frameMsP95.toFixed(1)} ms · p99 ${s.frameMsP99.toFixed(1)} ms · slow ${s.slowFrames} (${slowPct}%) · js ${s.scriptMs.toFixed(1)} ms${s.gpuMs === null ? '' : ` · gpu ${s.gpuMs.toFixed(1)} ms`}${s.bloomGpuMs === null ? '' : ` (bloom ${s.bloomGpuMs.toFixed(1)} ms)`} · ${s.calls} calls · ${(s.triangles / 1e6).toFixed(2)}M tri · ${s.geometries} geo · ${s.textures} tex`
  const meterSplit = `${s.meterFrameMs === null ? '' : ` · mtr ${s.meterFrameMs.toFixed(1)}`}${s.otherFrameMs === null ? '' : ` · oth ${s.otherFrameMs.toFixed(1)}`}`
  const stages = `${PROFILE_STEPS.map((name) => `${name} ${s.stagesMs[name].toFixed(1)}`).join(' · ')}${meterSplit} · x${s.pixelRatio} ${s.width}x${s.height}`
  const passes = PASS_COST_NAMES.filter((n) => s.passes[n].calls > 0 || (s.passes[n].gpuMs ?? 0) >= 0.05).map((n) => {
    const { calls, triangles, gpuMs } = s.passes[n]
    const draws = calls > 0 ? ` ${(triangles / 1e6).toFixed(2)}M/${calls}` : ''
    return `${n}${draws}${gpuMs === undefined ? '' : ` ${gpuMs.toFixed(1)}ms`}`
  }).join(' · ')
  return [head, cost, stages, passes]
}

/**
 * ReplayCadence3d — the playback meter, read from the 3D view's render loop: film frames displayed
 * per second against the film's native rate, the real-time ratio, then frame time and render cost.
 * Hidden by default: the drawer's toggle or the ` key shows it, and the choice is kept.
 *
 * The meter ref is filled by the loop (one sample per frame, no allocation); this component reads
 * it four times a second and writes the lines straight into the DOM: no React state per frame or
 * per reading. Each reading is also published on `window.__it3dPerf`, shown or not. It sits on the
 * right under the corner minimap: clear of the camera selector (top left) and the minimap.
 */
export function ReplayCadence3d({ meterRef, profile, filmFps, locale }: { meterRef: RefObject<PlaybackMeter | null>; profile: () => RenderProfile | null; filmFps: number; locale: ReplayLocale }) {
  const t = SCENE3D_TEXT[locale]
  const [shown, toggle] = useReplay3dMeter()
  const toggleRef = useRef(toggle)
  toggleRef.current = toggle
  // The render loop's GPU timers (gpuTimer3d, passGpuTimer3d) only run while they are read: shown
  // here, or the lead's console tools forcing `window.__it3dPerfOn` (`perfMeasure3d`). A module
  // flag, not React state: the scene reads it per frame without a re-render.
  useEffect(() => {
    setPerfMeterShown(shown)
    return () => setPerfMeterShown(false)
  }, [shown])
  const boxRef = useRef<HTMLDivElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const costRef = useRef<HTMLDivElement>(null)
  const stagesRef = useRef<HTMLDivElement>(null)
  const passesRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== METER_KEY_STROKE || e.ctrlKey || e.altKey || e.metaKey || typing(e.target)) return
      toggleRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  useEffect(() => {
    const read = () => {
      const m = meterRef.current
      const now = performance.now()
      const r = m ? readPlayback(m, filmFps, now) : null
      const box = boxRef.current
      if (!r) {
        if (box) box.style.visibility = 'hidden'
        return
      }
      const snap = snapshotOf(r, filmFps, profile(), now)
      window.__it3dPerf = Object.freeze(snap)
      if (!box || !headRef.current || !costRef.current || !stagesRef.current || !passesRef.current) return
      const [head, cost, stages, passes] = meterLines(snap, t)
      headRef.current.textContent = head
      costRef.current.textContent = cost
      stagesRef.current.textContent = stages
      passesRef.current.textContent = passes
      box.style.visibility = 'visible'
    }
    read()
    const timer = setInterval(read, READ_EVERY_MS)
    return () => clearInterval(timer)
  }, [meterRef, profile, filmFps, t, shown])
  if (!shown) return null
  return (
    <div
      ref={boxRef}
      className="pointer-events-none absolute select-all text-right font-mono"
      style={{
        right: 16,
        // Under the minimap (`minimapRect`: chrome top + 8 px, side 24 % of the view's height).
        top: 'calc(var(--bc-chrome-top, 0px) + 16px + 24cqh)',
        visibility: 'hidden',
        color: tokenCssVar('replay-hud-on-dark'),
        fontVariantNumeric: 'tabular-nums',
        textShadow: '0 1px 2px var(--replay-hud-shadow)',
      }}
    >
      <div ref={headRef} className="text-sm font-semibold" />
      <div ref={costRef} className="text-[10px] opacity-90" />
      <div ref={stagesRef} className="text-[10px] opacity-75" />
      <div ref={passesRef} className="text-[10px] opacity-75" />
    </div>
  )
}
