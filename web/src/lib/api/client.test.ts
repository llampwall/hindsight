// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api, getServerBase, serverUrl, setServerBase } from './client'

afterEach(() => {
  setServerBase('')
  vi.unstubAllGlobals()
})

describe('serverUrl', () => {
  it('leaves an address unchanged while the base is empty (the standalone app)', () => {
    expect(getServerBase()).toBe('')
    expect(serverUrl('/api/matches')).toBe('/api/matches')
    expect(serverUrl('/static/sounds/halo_infinite/announcer.json')).toBe('/static/sounds/halo_infinite/announcer.json')
  })

  it('puts the base in front of an address once the host sets it', () => {
    setServerBase('/x')
    expect(serverUrl('/api/a')).toBe('/x/api/a')
    expect(serverUrl('/static/b.png')).toBe('/x/static/b.png')
  })

  it('drops the trailing slashes of the base', () => {
    setServerBase('/x//')
    expect(getServerBase()).toBe('/x')
    expect(serverUrl('/api/a')).toBe('/x/api/a')
  })

  it('accepts an absolute base', () => {
    setServerBase('https://host.example/scene')
    expect(serverUrl('/api/a')).toBe('https://host.example/scene/api/a')
  })

  it('applies the base once: an address already under it is returned as is', () => {
    setServerBase('/api/v1/scene3d')
    const once = serverUrl('/api/matches/m1/mesh.glb')
    expect(once).toBe('/api/v1/scene3d/api/matches/m1/mesh.glb')
    expect(serverUrl(once)).toBe(once)
  })

  it('passes absolute and protocol-relative addresses through', () => {
    setServerBase('/x')
    expect(serverUrl('https://other.example/a')).toBe('https://other.example/a')
    expect(serverUrl('http://other.example/a')).toBe('http://other.example/a')
    expect(serverUrl('//other.example/a')).toBe('//other.example/a')
    expect(serverUrl('blob:abc')).toBe('blob:abc')
    expect(serverUrl('data:text/plain,hi')).toBe('data:text/plain,hi')
  })

  it('moves every call of the api client to the new base', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response('{}', { status: 200 })))
    vi.stubGlobal('fetch', fetchMock)
    setServerBase('/x')
    await api.get('/api/weapons')
    await api.get(serverUrl('/api/weapons'))
    expect(fetchMock.mock.calls.map((c) => (c as unknown[])[0])).toEqual(['/x/api/weapons', '/x/api/weapons'])
  })
})
