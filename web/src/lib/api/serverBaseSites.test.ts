// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/** The converted address makers follow the server base: a few representatives of each kind. */
import { afterEach, describe, expect, it } from 'vitest'

import { isLibraryFile, libraryEntryOf } from '@/features/match-replay/scene3d/meshFetchBatcher'
import { shieldQuadUrl } from '@/features/match-replay/model/shieldHud'
import { teamEmblemUrl } from '@/features/match-replay/model/teamEmblem'
import { announcerManifestUrl } from '@/features/match-replay/sound/announcerVoice'
import { staticAssetURL } from '@/lib/staticAssets'

import { setServerBase } from './client'
import { meshUrl } from './standalone'

afterEach(() => setServerBase(''))

describe('address makers under a server base', () => {
  it('are unchanged with no base', () => {
    expect(meshUrl('m1')).toBe('/api/matches/m1/mesh.glb')
    expect(shieldQuadUrl()).toBe('/static/weapons-assets/halo_infinite/hud/ShieldQuad.png')
    expect(teamEmblemUrl(2)).toBe('/static/weapons-assets/halo_infinite/hud/TeamEmblem2.png')
    expect(announcerManifestUrl()).toBe('/static/sounds/halo_infinite/announcer.json')
    expect(staticAssetURL('sound', 'a', '.ogg')).toBe('/static/sounds/halo_infinite/a.ogg')
  })

  it('move under the base', () => {
    setServerBase('/s')
    expect(meshUrl('m1', 'high')).toBe('/s/api/matches/m1/mesh.glb?quality=high')
    expect(shieldQuadUrl()).toBe('/s/static/weapons-assets/halo_infinite/hud/ShieldQuad.png')
    expect(teamEmblemUrl(2)).toBe('/s/static/weapons-assets/halo_infinite/hud/TeamEmblem2.png')
    expect(announcerManifestUrl()).toBe('/s/static/sounds/halo_infinite/announcer.json')
    expect(staticAssetURL('sound', 'a', '.ogg')).toBe('/s/static/sounds/halo_infinite/a.ogg')
  })

  it('keep the library batcher reading its entries, with or without the base on the path', () => {
    setServerBase('/s')
    expect(isLibraryFile('/s/api/weapons/a.glb')).toBe(true)
    expect(isLibraryFile('/api/weapons/a.glb')).toBe(true)
    expect(isLibraryFile('/s/api/matches/m1/mesh.glb')).toBe(false)
    expect(libraryEntryOf('/s/api/weapons/a.glb')).toBe('weapons/a.glb')
    expect(libraryEntryOf('/api/first-person/b.glb')).toBe('first-person/b.glb')
  })
})
