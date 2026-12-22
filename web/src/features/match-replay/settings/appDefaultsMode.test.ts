// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const load = async () => {
  vi.resetModules()
  return import('./replayPreferences')
}

describe('measuring on the app defaults (theater.mjs defaults)', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear() })
  afterEach(() => { localStorage.clear(); sessionStorage.clear() })

  it('restores the backed-up settings when a page starts without the session flag', async () => {
    localStorage.setItem('replay-3d-resolution', '1080p')
    localStorage.setItem('replay-3d-fov', '104')
    localStorage.setItem('it3d.prefsBackup', JSON.stringify({ 'replay-3d-fov': '108', 'replay-3d-ui-bloom': 'false' }))
    localStorage.setItem('it3d.other', 'kept')
    await load()
    expect(localStorage.getItem('replay-3d-fov')).toBe('108')
    expect(localStorage.getItem('replay-3d-ui-bloom')).toBe('false')
    expect(localStorage.getItem('replay-3d-resolution')).toBeNull()
    expect(localStorage.getItem('it3d.prefsBackup')).toBeNull()
    expect(localStorage.getItem('it3d.other')).toBe('kept')
  })

  it('keeps the backup and skips the Halo settings while the flag is set', async () => {
    sessionStorage.setItem('it3d.appDefaults', '1')
    localStorage.setItem('replay-3d-resolution', '1080p')
    localStorage.setItem('it3d.prefsBackup', JSON.stringify({ 'replay-3d-fov': '108' }))
    const p = await load()
    p.applyHaloDefaults(new Map([['replay-3d-ui-bloom', 'false']]))
    expect(p.readStoredFlag('replay-3d-ui-bloom', true)).toBe(true)
    expect(localStorage.getItem('it3d.prefsBackup')).not.toBeNull()
    expect(window.__it3dPrefs?.appDefaultsOnly).toBe(true)
    expect(window.__it3dPrefs?.halo()).toEqual({})
    expect(window.__it3dPrefs?.stored()).toEqual({ 'replay-3d-resolution': '1080p' })
  })

  it('applies the Halo settings without the flag', async () => {
    const p = await load()
    p.applyHaloDefaults(new Map([['replay-3d-ui-bloom', 'false']]))
    expect(p.readStoredFlag('replay-3d-ui-bloom', true)).toBe(false)
    p.clearHaloDefaults()
  })

  describe('a setting changed while the player\'s own are set aside', () => {
    const MINE = { 'replay-3d-fov': '120', 'replay-sound-on': 'false' }
    const hand = (isActive: boolean) => vi.stubGlobal('navigator', { ...navigator, userActivation: { isActive, hasBeenActive: true } })
    const aside = async () => {
      sessionStorage.setItem('it3d.appDefaults', '1')
      localStorage.setItem('replay-3d-resolution', '1080p')
      localStorage.setItem('replay-3d-fov', '104')
      localStorage.setItem('it3d.prefsBackup', JSON.stringify(MINE))
      return load()
    }
    const restarted = async () => {
      sessionStorage.clear()
      await load()
      return window.__it3dPrefs?.stored()
    }
    afterEach(() => { vi.unstubAllGlobals(); delete window.__it3dToolInput })

    it('survives the restart when the player changed it by hand, a reset included', async () => {
      const p = await aside()
      hand(true)
      p.persistPreference('replay-3d-resolution', 'native')
      p.persistPreference('replay-3d-fov', '110')
      p.resetPreference('replay-sound-on')
      expect(await restarted()).toEqual({ 'replay-3d-resolution': 'native', 'replay-3d-fov': '110' })
    })

    it('counts a change inside a real event, however long the press has lasted', async () => {
      const p = await aside()
      hand(false)
      vi.stubGlobal('event', { isTrusted: true })
      p.persistPreference('replay-3d-fov', '99')
      expect(await restarted()).toEqual({ ...MINE, 'replay-3d-fov': '99' })
    })

    it('is dropped when a tool made it, by script or by a real click', async () => {
      const p = await aside()
      hand(false)
      window.__it3dPrefs?.set('replay-3d-fov', '90')
      hand(true)
      window.__it3dToolInput = performance.now()
      p.persistPreference('replay-sound-on', 'true')
      p.resetPreference('replay-3d-fov')
      expect(await restarted()).toEqual(MINE)
    })

    it('makes no backup when the player\'s own settings are in use', async () => {
      const p = await load()
      hand(true)
      p.persistPreference('replay-3d-fov', '99')
      expect(localStorage.getItem('it3d.prefsBackup')).toBeNull()
    })
  })
})
