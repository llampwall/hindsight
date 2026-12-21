// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'
import { povReadOf } from './povRead'

const nameOf = (x: string) => (x === 'x1' ? 'Player One' : null)

describe('povReadOf', () => {
  it('names the camera as the transport buttons do', () => {
    expect(povReadOf({ mode: 'fp', followed: 'x1', view: '3d', map: 'Live Fire', nameOf }).camera).toBe('1st')
    expect(povReadOf({ mode: 'tp', followed: 'x1', view: '3d', map: null, nameOf }).camera).toBe('3rd')
    expect(povReadOf({ mode: 'free', followed: null, view: '3d', map: null, nameOf }).camera).toBe('free')
    expect(povReadOf({ mode: 'orbit', followed: null, view: 'top', map: null, nameOf }).camera).toBe('orbit')
  })
  it('names the followed player, falling back to the xuid, and nobody in free', () => {
    expect(povReadOf({ mode: 'fp', followed: 'x1', view: '3d', map: 'Recharge', nameOf })).toEqual({ camera: '1st', followed: 'x1', name: 'Player One', view: '3d', map: 'Recharge', exposure: null })
    expect(povReadOf({ mode: 'tp', followed: 'x2', view: '3d', map: null, nameOf }).name).toBe('x2')
    expect(povReadOf({ mode: 'free', followed: null, view: '3d', map: null, nameOf }).name).toBeNull()
  })
})
describe('povReadOf view', () => {
  it('reads the top-down view as 2d', () => {
    expect(povReadOf({ mode: 'free', followed: null, view: 'top', map: null, nameOf }).view).toBe('2d')
    expect(povReadOf({ mode: 'free', followed: null, view: '3d', map: null, nameOf }).view).toBe('3d')
  })
})
describe('povReadOf exposure', () => {
  it('carries the renderer exposure, null without a 3D view', () => {
    const r = povReadOf({ mode: 'free', followed: null, view: '3d', map: null, nameOf, exposure: 0.25 })
    expect(r.exposure?.exposure).toBe(0.25)
    expect(r.exposure).toEqual({ exposure: 0.25 })
    expect(povReadOf({ mode: 'free', followed: null, view: '3d', map: null, nameOf, exposure: null }).exposure).toBeNull()
  })
})
