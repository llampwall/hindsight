// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { afterEach, describe, expect, it } from 'vitest'

import { forwardTheme } from './themeWire'

const root = document.documentElement
/** The page's own observers answer once the task that wrote is over. */
const told = () => new Promise((resolve) => setTimeout(resolve))

let stop: () => void = () => {}
afterEach(() => {
  stop()
  root.removeAttribute('style')
})

describe('the page end: the colors written on the root are forwarded', () => {
  it('sends the two team colors when the player followed is of the other team', async () => {
    root.style.setProperty('--team-ally', '#ffea00')
    root.style.setProperty('--team-enemy', '#8d3ac4')
    const sent: Record<string, string>[] = []
    stop = forwardTheme((vars) => sent.push(vars))
    root.style.setProperty('--team-ally', '#8d3ac4')
    root.style.setProperty('--team-enemy', '#ffea00')
    await told()
    expect(sent).toEqual([{ '--team-ally': '#8d3ac4', '--team-enemy': '#ffea00' }])
  })

  it('sends only what changed, and nothing for the same value written again or another style', async () => {
    root.style.setProperty('--team-ally', '#ffea00')
    root.style.setProperty('--team-enemy', '#8d3ac4')
    const sent: Record<string, string>[] = []
    stop = forwardTheme((vars) => sent.push(vars))
    root.style.setProperty('--team-ally', '#ffea00')
    root.style.setProperty('overflow', 'hidden')
    await told()
    expect(sent).toEqual([])
    root.style.setProperty('--team-enemy', '#ff0000')
    root.style.setProperty('--replay-hud-waypoint', '#00ff00')
    await told()
    expect(sent).toEqual([{ '--team-enemy': '#ff0000', '--replay-hud-waypoint': '#00ff00' }])
  })

  it('says nothing after the stop', async () => {
    const sent: Record<string, string>[] = []
    stop = forwardTheme((vars) => sent.push(vars))
    stop()
    root.style.setProperty('--team-ally', '#8d3ac4')
    await told()
    expect(sent).toEqual([])
  })
})
