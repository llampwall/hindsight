// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import { describe, expect, it } from 'vitest'

import { MIRROR_BODY, MIRROR_HOST, MirrorElement, MirrorLog, MirrorPage, type MirrorOp } from './mirrorDom'

const SVG = 'http://www.w3.org/2000/svg'

/** A recorder with the page playing it, the operations cloned as `postMessage` clones them. */
function pair() {
  const log = new MirrorLog()
  const make = (tag: string, ns: string | null = null) => new MirrorElement(log, tag, ns, null)
  const host = new MirrorElement(log, 'div', null, null, MIRROR_HOST)
  const body = new MirrorElement(log, 'div', null, null, MIRROR_BODY)
  const real = document.createElement('div')
  const page = new MirrorPage(real, document.createElement('div'))
  const sync = (): MirrorOp[] => {
    const ops = structuredClone(log.take()) as MirrorOp[]
    page.play(ops)
    return ops
  }
  /** As `sync`, with the sizes the page answers held back. */
  const play = () => page.play(structuredClone(log.take()) as MirrorOp[])
  return { log, host, body, make, real, sync, play }
}

/** The same label built through either document. */
function label(make: (tag: string, ns?: string | null) => HTMLElement): HTMLElement {
  const el = make('div')
  el.className = 'tag plate'
  el.dataset.labelKind = 'teamMark'
  el.style.borderLeftColor = 'rgb(1, 2, 3)'
  el.style.setProperty('--ink', 'red')
  el.append('Player')
  const svg = make('svg', SVG)
  svg.setAttribute('viewBox', '-8 -8 16 16')
  svg.appendChild(make('path', SVG))
  const box = make('span')
  box.textContent = '12 m'
  el.appendChild(box)
  el.insertBefore(svg, box)
  return el
}

describe('mirrorDom', () => {
  it('shows on the page what the same calls build directly', () => {
    const { host, make, real, sync } = pair()
    host.appendChild(label((t, ns) => make(t, ns ?? null) as unknown as HTMLElement))
    sync()
    const direct = document.createElement('div')
    direct.appendChild(label((t, ns) => (ns ? document.createElementNS(ns, t) : document.createElement(t)) as HTMLElement))
    expect(real.innerHTML).toBe(direct.innerHTML)
  })

  it('sends a value once, and only the last of several writes in a frame', () => {
    const { host, make, real, sync } = pair()
    const el = make('div')
    host.appendChild(el)
    sync()
    el.style.transform = 'translate(1px, 1px)'
    el.style.transform = 'translate(2px, 2px)'
    expect(sync()).toEqual([['style', el.id, 'transform', 'translate(2px, 2px)']])
    el.style.transform = 'translate(2px, 2px)'
    el.className = ''
    expect(sync()).toEqual([])
    expect((real.firstChild as HTMLElement).style.transform).toBe('translate(2px, 2px)')
  })

  it('sends an element once it stands on the page, as it is then, and nothing of one that never does', () => {
    const { log, host, make, real, sync } = pair()
    const [el, name] = [make('div'), make('span')]
    el.className = 'tag'
    el.style.color = 'red'
    name.textContent = 'Player'
    el.append(name)
    expect(sync()).toEqual([])
    el.style.color = 'blue'
    name.textContent = 'P1'
    expect(sync()).toEqual([])
    host.appendChild(el)
    sync()
    expect(real.innerHTML).toBe('<div class="tag" style="color: blue;"><span>P1</span></div>')
    // The page keeps one that was taken off again: what is written meanwhile shows when it is back.
    el.remove()
    el.style.color = 'green'
    sync()
    expect(real.innerHTML).toBe('')
    host.appendChild(el)
    expect(sync()).toEqual([['kids', 0, [el.id]]])
    expect(real.innerHTML).toBe('<div class="tag" style="color: green;"><span>P1</span></div>')
    expect(log.take()).toEqual([])
  })

  it('reads back what was written, and 0 for a layout', () => {
    const { make } = pair()
    const el = make('div')
    el.style.display = 'none'
    el.textContent = '0:30'
    expect(el.style.display).toBe('none')
    expect(el.textContent).toBe('0:30')
    expect(el.offsetWidth).toBe(0)
  })

  it('answers a size with the page\'s own, asked for once and again when the text changes', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return (this.textContent ?? '').length * 10 })
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(16)
    const { log, host, make, play } = pair()
    const [el, name] = [make('div'), make('span')]
    name.textContent = 'Player'
    el.append(name)
    host.appendChild(el)
    expect([el.offsetWidth, el.offsetWidth]).toEqual([0, 0])
    const sizes = play()
    expect(sizes).toHaveLength(1)
    log.sized(sizes)
    expect([el.offsetWidth, el.offsetHeight]).toEqual([60, 16])
    expect(log.take()).toEqual([])

    // A child's text changes the parent's size; an answer to the text before it is not taken.
    name.textContent = 'Player One'
    expect(el.offsetWidth).toBe(0)
    const late = play()
    name.textContent = 'P1'
    log.sized(late)
    expect(el.offsetWidth).toBe(0)
    log.sized(play())
    expect(el.offsetWidth).toBe(20)
  })

  it('keeps the elements that stay when a child list changes', () => {
    const { host, make, real, sync } = pair()
    const [a, b, c] = [make('i'), make('b'), make('u')]
    host.append(a, b)
    sync()
    const kept = real.children[1]
    host.replaceChildren(c, b)
    sync()
    expect(Array.from(real.children, (e) => e.tagName)).toEqual(['U', 'B'])
    expect(real.children[1]).toBe(kept)
    b.remove()
    sync()
    expect(real.children.length).toBe(1)
    expect(b.isConnected).toBe(false)
    expect(c.isConnected).toBe(true)
  })

  it('moves a child within its own parent', () => {
    const { host, make, real, sync } = pair()
    const [a, b, c] = [make('i'), make('b'), make('u')]
    host.append(a, b, c)
    host.insertBefore(a, c)
    host.appendChild(b)
    sync()
    expect(Array.from(real.children, (e) => e.tagName)).toEqual(['I', 'U', 'B'])
  })

  it('leaves a node that is not a mirrored element out (the renderer canvas)', () => {
    const { host, sync } = pair()
    host.appendChild({} as never)
    expect(sync()).toEqual([])
  })
})
