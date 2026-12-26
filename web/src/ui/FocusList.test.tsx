// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * FocusList.test.tsx — what the row list puts in the page: every row of a short list, and of a long
 * one only the rows near the view, each where the whole list would have it. jsdom lays nothing out,
 * so the tests stack a list's children themselves: a row is as high as `rowHeight` says, an empty
 * box as high as its style.
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FocusList, type FocusListItem } from './FocusList'

const MANY = 14_200
const VIEW = 600
const GAP = 6
let rowHeight: (row: number) => number = () => 72

const numberOf = (row: Element) => Number(/Row (\d+)/.exec(row.textContent ?? '')?.[1])
const drawnRows = (list: Element) => Array.from(list.querySelectorAll('[role="option"]'))
const focusedRow = (list: Element) => list.querySelector('[aria-selected="true"]')!

function heightOf(child: Element): number {
  return child.matches('[role="option"]') ? rowHeight(numberOf(child)) : parseFloat((child as HTMLElement).style.height)
}

/** Where a list's child starts, from the top of the view. */
function topOf(child: Element): number {
  const list = child.parentElement!
  let top = 0 - list.scrollTop
  for (const other of list.children) {
    if (other === child) break
    top += heightOf(other) + GAP
  }
  return top
}

/** Every row in the page stands where it would with all the others there, and they fill the view. */
function expectInPlace(list: Element): void {
  const placeOf = (n: number) => {
    let top = 0
    for (let row = 0; row < n; row++) top += rowHeight(row) + GAP
    return top
  }
  const rows = drawnRows(list)
  expect(rows.map(topOf)).toEqual(rows.map((row) => placeOf(numberOf(row)) - list.scrollTop))
  expect(topOf(rows[0])).toBeLessThanOrEqual(0)
  expect(rows[rows.length - 1].getBoundingClientRect().bottom).toBeGreaterThanOrEqual(VIEW)
}

/** `count` rows made on demand, and the ones asked for so far. */
function lazyRows(count: number) {
  const asked: number[] = []
  const at = (i: number): FocusListItem => {
    asked.push(i)
    return { id: `r${i}`, name: `Row ${i}`, sub: 'Slayer' }
  }
  return { asked, items: { count, at } }
}

beforeEach(() => {
  rowHeight = () => 72
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(VIEW)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const top = topOf(this)
    const height = heightOf(this)
    return { top, height, bottom: top + height } as DOMRect
  })
  // What the browser does for `block: 'nearest'`.
  vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
    const { top, bottom } = this.getBoundingClientRect()
    if (top < 0) this.parentElement!.scrollTop += top
    else if (bottom > VIEW) this.parentElement!.scrollTop += bottom - VIEW
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('a long FocusList', () => {
  it('has only the rows near the view in the page, at the height and with the row numbers of the whole list', () => {
    const { asked, items } = lazyRows(MANY)
    render(<FocusList items={items} />)
    const list = screen.getByRole('listbox')
    const rows = drawnRows(list)
    expect(rows.length).toBeLessThan(80)
    expect(Math.max(...asked)).toBeLessThan(80) // no other row was made either
    expect(rows[3]).toHaveAttribute('aria-setsize', String(MANY))
    expect(rows[3]).toHaveAttribute('aria-posinset', '4')
    expect(list.lastElementChild!.getBoundingClientRect().bottom).toBe(MANY * (72 + GAP) - GAP)
    expectInPlace(list)
  })

  it('brings a far row into the page and into view when a key moves the focus to it', () => {
    render(<FocusList items={lazyRows(MANY).items} />)
    const list = screen.getByRole('listbox')
    fireEvent.keyDown(window, { key: 'End' })
    expect(numberOf(focusedRow(list))).toBe(MANY - 1)
    expect(focusedRow(list).getBoundingClientRect().bottom).toBe(VIEW)
    expect(drawnRows(list).length).toBeLessThan(80)
    fireEvent.keyDown(window, { key: 'Home' })
    expect(numberOf(focusedRow(list))).toBe(0)
    expect(list.scrollTop).toBe(0)
    expectInPlace(list)
  })

  it('follows a focus the page owns, and scrolls no further than the row needs', () => {
    const { items } = lazyRows(MANY)
    const withFocus = (index: number) => <FocusList items={items} index={index} onIndexChange={() => {}} />
    const { rerender } = render(withFocus(0))
    const list = screen.getByRole('listbox')
    rerender(withFocus(9000))
    expect(numberOf(focusedRow(list))).toBe(9000)
    expect(focusedRow(list).getBoundingClientRect().bottom).toBe(VIEW)
    const { scrollTop } = list
    rerender(withFocus(8999)) // in view already
    expect(list.scrollTop).toBe(scrollTop)
    rerender(withFocus(9001)) // the next row under the view
    expect(list.scrollTop).toBe(scrollTop + 72 + GAP)
  })

  it('draws the rows a scroll brings into view, and nothing for a step within the drawn ones', () => {
    const { asked, items } = lazyRows(MANY)
    render(<FocusList items={items} />)
    const list = screen.getByRole('listbox')
    fireEvent.scroll(list, { target: { scrollTop: 500_000 } })
    expectInPlace(list)
    expect(drawnRows(list).length).toBeLessThan(80)
    asked.length = 0
    fireEvent.scroll(list, { target: { scrollTop: 500_100 } })
    expect(asked).toEqual([])
    expectInPlace(list)
  })

  it('keeps rows of different heights in place while scrolling down and back up', () => {
    rowHeight = (row) => (row % 7 === 3 ? 100 : 72)
    render(<FocusList items={lazyRows(MANY).items} />)
    const list = screen.getByRole('listbox')
    const down = Array.from({ length: 40 }, (_, step) => step * 200)
    for (const scrollTop of [...down, ...down.toReversed()]) {
      fireEvent.scroll(list, { target: { scrollTop } })
      expectInPlace(list)
    }
  })

  it('shows the next row at the edge it comes from, even when taller rows are first drawn above it', () => {
    rowHeight = (row) => (row % 7 === 3 ? 160 : 72)
    render(<FocusList items={lazyRows(MANY).items} />)
    const list = screen.getByRole('listbox')
    fireEvent.keyDown(window, { key: 'End' })
    expect(focusedRow(list).getBoundingClientRect().bottom).toBe(VIEW)
    for (let step = 1; step <= 60; step++) {
      fireEvent.keyDown(window, { key: 'ArrowUp' })
      expect(numberOf(focusedRow(list))).toBe(MANY - 1 - step)
      if (step > 5) expect(topOf(focusedRow(list))).toBe(0) // the first five were in view
    }
  })

  it('focuses and selects a row by its number in the whole list', () => {
    const onSelect = vi.fn()
    const onIndexChange = vi.fn()
    render(<FocusList items={lazyRows(MANY).items} index={0} clickFocuses onSelect={onSelect} onIndexChange={onIndexChange} />)
    const list = screen.getByRole('listbox')
    fireEvent.scroll(list, { target: { scrollTop: 500_000 } })
    const row = drawnRows(list).find((r) => numberOf(r) === 6413)!
    fireEvent.click(row)
    expect(onIndexChange).toHaveBeenCalledWith(6413)
    expect(onSelect).not.toHaveBeenCalled()
    fireEvent.doubleClick(row)
    expect(onSelect).toHaveBeenCalledWith(6413)
  })

  it('keeps its place when a short list grows into it, and has every row again when it is cut short', () => {
    const { rerender } = render(<FocusList items={lazyRows(150).items} />)
    const list = screen.getByRole('listbox')
    expect(list.children).toHaveLength(150)
    fireEvent.keyDown(window, { key: 'End' })
    const { scrollTop } = list
    rerender(<FocusList items={lazyRows(175).items} />)
    expect(numberOf(focusedRow(list))).toBe(149)
    expect(list.scrollTop).toBe(scrollTop)
    expect(drawnRows(list).length).toBeLessThan(80)
    expectInPlace(list)
    rerender(<FocusList items={lazyRows(3).items} />)
    expect(list.children).toHaveLength(3)
    expect(focusedRow(list)).not.toHaveAttribute('aria-setsize')
  })
})

describe('a FocusList of 100 rows', () => {
  it('is the plain rows and nothing else, given as an array or on demand', () => {
    const items: FocusListItem[] = Array.from({ length: 100 }, (_, i) => ({ id: `r${i}`, name: `Row ${i}`, sub: 'Slayer' }))
    items[1] = { name: 'Row 1', unavailable: true }
    items[2] = { name: 'Row 2', marks: <i>Ready</i>, aside: <b>50 - 49</b> }
    const rows = items.map(
      (_, i) =>
        `<div role="option" aria-selected="false" class="bc-row"><div><div class="bc-name">Row ${i}</div><div class="bc-sub">Slayer</div></div></div>`,
    )
    rows[0] =
      '<div role="option" aria-selected="true" class="bc-row bc-focus"><div><div class="bc-name">Row 0</div><div class="bc-sub">Slayer</div></div></div>'
    rows[1] =
      '<div role="option" aria-selected="false" aria-disabled="true" class="bc-row bc-unavailable"><div><div class="bc-name">Row 1</div></div></div>'
    rows[2] =
      '<div role="option" aria-selected="false" class="bc-row"><div><div class="bc-name">Row 2<i>Ready</i></div></div><b>50 - 49</b></div>'
    for (const given of [items, { count: items.length, at: (i: number) => items[i] }]) {
      const { container } = render(<FocusList items={given} />)
      expect(container.innerHTML).toBe(`<div role="listbox" aria-orientation="vertical" class="bc-list">${rows.join('')}</div>`)
    }
  })
})
