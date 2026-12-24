// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it, vi } from 'vitest'

import { answered, AnswerMemory } from './answered'

describe('answered', () => {
  it('goes on from each answer, asking each question once', async () => {
    const call = vi.fn(async (_m: string, args: unknown[]) => (args[0] as number) * 2)
    const memory = new AnswerMemory(call)
    // Each question depends on the answer before it, as a pose search's do.
    const out = await answered(() => {
      let v = 1
      for (let i = 0; i < 5; i++) v = memory.ask<number>('double', v)
      return v
    })
    expect(out).toBe(32)
    expect(call).toHaveBeenCalledTimes(5)
  })

  it('runs a step that asks nothing once', async () => {
    const step = vi.fn(() => 7)
    expect(await answered(step)).toBe(7)
    expect(step).toHaveBeenCalledTimes(1)
  })

  it('gives the scene\'s error, and any other error of the step', async () => {
    const memory = new AnswerMemory(async () => { throw new Error('no scene') })
    await expect(answered(() => memory.ask('lookProbe'))).rejects.toThrow('no scene')
    await expect(answered(() => { throw new Error('mine') })).rejects.toThrow('mine')
  })

  it('asks again once the picture changed', async () => {
    let n = 0
    const memory = new AnswerMemory(async () => ++n)
    expect(await answered(() => memory.ask('now'))).toBe(1)
    expect(await answered(() => memory.ask('now'))).toBe(1)
    memory.forget()
    expect(await answered(() => memory.ask('now'))).toBe(2)
  })
})
