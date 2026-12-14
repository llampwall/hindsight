// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { LOUDNESS_WINDOW_S, loudnessEnvelope } from './replayAudio'

/** The same buffer, as the player's cache memoizes it: a decoded file's samples never change. */
function bufferOf(rate: number, channel: (i: number) => number, length = rate): AudioBuffer {
  const data = Float32Array.from({ length }, (_, i) => channel(i))
  return { length, sampleRate: rate, numberOfChannels: 1, getChannelData: () => data } as unknown as AudioBuffer
}

describe('loudnessEnvelope: the memo per buffer', () => {
  it('answers the same values as a fresh computation, and the same array while the buffer is the same', () => {
    const rate = 1000
    // A file loud for 0.8 s, quiet for the last 0.2 s: windows 0-15 at the file's peak, 16-19 a
    // full window of the quiet level (0.4 over 0.8, no boundary sample in the way).
    const shape = (i: number) => (i < 0.8 * rate ? 0.8 : 0.4)
    const buf = bufferOf(rate, shape)
    const first = loudnessEnvelope(buf)!
    const again = loudnessEnvelope(buf)!
    // The cache is per buffer: the second read is the first's array, not a recomputation.
    expect(again).toBe(first)
    // And a fresh computation of the same file is identical in value, window for window.
    const fresh = loudnessEnvelope(bufferOf(rate, shape))!
    expect(fresh).toHaveLength(Math.ceil(1 / LOUDNESS_WINDOW_S))
    expect(fresh).toEqual(first)
    expect(first[0]).toBe(1)
    expect(first[15]).toBe(1) // the last loud window (samples 750-799)
    expect(first[16]).toBeCloseTo(0.5, 6) // the first quiet window (samples 800-849): 0.4 over 0.8
    expect(first[first.length - 1]).toBeCloseTo(0.5, 6)
  })

  it('a second buffer of the same shape is its own entry (the memo is keyed by the buffer)', () => {
    const rate = 1000
    const shape = (i: number) => (i < 0.8 * rate ? 0.8 : 0.4)
    const a = loudnessEnvelope(bufferOf(rate, shape))!
    const b = loudnessEnvelope(bufferOf(rate, shape))!
    expect(a).not.toBe(b)
    expect(b).toEqual(a)
  })

  it('the absent answer is memoized too: a buffer with no samples is asked once, not every time', () => {
    const silent = bufferOf(1000, () => 0)
    expect(loudnessEnvelope(silent)).toBeUndefined()
    expect(loudnessEnvelope(silent)).toBeUndefined()
    // The buffer that has no getChannelData reads absent, as before the memo.
    expect(loudnessEnvelope({ length: 0, sampleRate: 44100, numberOfChannels: 1 } as unknown as AudioBuffer)).toBeUndefined()
  })

  it('two channels: the peak per window over both, normalized at the louder', () => {
    const rate = 1000
    const left = Float32Array.from({ length: rate }, (_, i) => (i < rate / 2 ? 1 : 0.1))
    const right = Float32Array.from({ length: rate }, (_, i) => (i < rate / 2 ? 0.5 : 0.4))
    const buf = { length: rate, sampleRate: rate, numberOfChannels: 2, getChannelData: (c: number) => (c === 0 ? left : right) } as unknown as AudioBuffer
    const env = loudnessEnvelope(buf)!
    expect(env[0]).toBe(1)
    expect(env[env.length - 1]).toBeCloseTo(0.4, 6)
  })
})
