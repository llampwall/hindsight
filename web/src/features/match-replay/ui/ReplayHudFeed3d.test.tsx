// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { PingFeedRow } from '../model/replayPings'
import { ReplayHudFeed3d } from './ReplayHudFeed3d'

const ping = (xuid: string, ms: number): PingFeedRow => ({ ping: { ms, pinger: 0, xuid, enemy: true, enemies: 1, location: null, pos: null }, opacity: 1 })

describe("ReplayHudFeed3d's ping lines", () => {
  it("marks the followed player's own ping line (edge mark, white name) and leaves a teammate's plain", () => {
    const { container } = render(<ReplayHudFeed3d fil={[]} pings={[ping('me', 0), ping('mate', 1)]} followedXuid="me" nameOfXuid={(x) => x} locale="en" />)
    const rows = [...container.querySelectorAll('[role="listitem"]')] as HTMLElement[]
    expect(rows).toHaveLength(2)
    expect(rows[0].hasAttribute('data-it3d-own-line')).toBe(true)
    expect(rows[0].querySelector('[data-it3d-edge-mark]')).not.toBeNull()
    expect(rows[1].hasAttribute('data-it3d-own-line')).toBe(false)
    expect(rows[1].querySelector('[data-it3d-edge-mark]')).toBeNull()
  })

  it('draws no glyph before the built set names it (never a stand-in)', () => {
    const { container } = render(<ReplayHudFeed3d fil={[]} pings={[ping('mate', 0)]} followedXuid="me" locale="en" />)
    expect(container.querySelector('[data-it3d-ping-glyph]')).toBeNull()
  })
})
