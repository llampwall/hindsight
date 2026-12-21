// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it, vi } from 'vitest'

import { createPageSwitch } from './pageSwitch'

describe('pageSwitch', () => {
  it('starts on its initial value, sets, notifies only on a change, resets', () => {
    const sw = createPageSwitch(true)
    const fn = vi.fn()
    const off = sw.subscribe(fn)
    expect(sw.get()).toBe(true)
    sw.set(true)
    expect(fn).not.toHaveBeenCalled()
    sw.set(false)
    expect(sw.get()).toBe(false)
    expect(fn).toHaveBeenCalledTimes(1)
    sw.reset()
    expect(sw.get()).toBe(true)
    expect(fn).toHaveBeenCalledTimes(2)
    off()
    sw.set(false)
    expect(fn).toHaveBeenCalledTimes(2)
  })
})
