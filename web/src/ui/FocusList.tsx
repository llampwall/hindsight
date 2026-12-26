// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * FocusList — the game-menu row list (docs/UI-DESIGN.md 5): one row per item, exactly one
 * focused. It owns the row rendering (a row is its `name`, an optional `sub` line and an
 * optional right-side `aside`), the aria listbox contract (`role="listbox"`, rows are
 * `role="option"` with `aria-selected`), hover-to-focus, click-to-select, and scrolling
 * the focused row into view. Key handling is `useFocusList`'s.
 *
 * Above LONG_LIST rows only the ones near the view are in the page (`useDrawnRows`). An empty box
 * above them and one below stand for the others, as tall as those rows are, so the scroll bar and
 * every position are the whole list's.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { flushSync } from 'react-dom'

import { useFocusList } from './useFocusList'

/** Above this many rows only the ones near the view are in the page. */
const LONG_LIST = 150
/** The rows drawn past the view on each side, and how few may be left there before other rows are
 *  drawn: the slack between the two keeps a scroll from drawing again at every row. */
const MARGIN = 10
const SPARE = 5

/** One row; its text comes from `name` and `sub`. */
export interface FocusListItem {
  /** The row's stable key when names can repeat (two matches on one map). */
  id?: string
  name: string
  sub?: string
  aside?: ReactNode
  /** Small badges shown after the name (the match list's map-ready marks). */
  marks?: ReactNode
  unavailable?: boolean
  /** A row that is a command, not a pick (the match list's "Load older matches"): a single click
   *  selects it even when `clickFocuses` is on. */
  action?: boolean
}

/** Rows made as they are drawn, so a list of thousands costs only the ones near the view. */
export interface LazyItems {
  count: number
  at: (index: number) => FocusListItem
}

export interface FocusListProps {
  /** One entry per row: all of them, or each made on demand. */
  items: FocusListItem[] | LazyItems
  /** Selects the focused row (Enter or a click). */
  onSelect?: (index: number) => void
  /** Back action on Escape, when given. */
  onBack?: () => void
  /** An extra class for the list element (pages size the list from there). */
  className?: string
  /** The focused row, when the page owns it; see useFocusList. */
  index?: number
  /** Called when a key or a hover asks for another row. */
  onIndexChange?: (index: number) => void
  /** Click and hover as a picker (the match library): hover does not move the focus, a click
   *  focuses the row and a double-click selects it (Enter still selects). */
  clickFocuses?: boolean
}

export function FocusList(props: FocusListProps) {
  const { items, onSelect, onBack, className } = props
  const count = Array.isArray(items) ? items.length : items.count
  const { index, onHover, onClick } = useFocusList({
    count,
    onSelect,
    onBack,
    index: props.index,
    onIndexChange: props.onIndexChange,
  })
  const listRef = useRef<HTMLDivElement>(null)
  const long = count > LONG_LIST
  const { first, last, above, below, onScroll } = useDrawnRows(listRef, count, index)

  useEffect(() => {
    if (long) return // useDrawnRows does it: the row may not be in the page yet
    const row = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')
    row?.scrollIntoView({ block: 'nearest' })
  }, [index, count, long])

  const row = (i: number) => {
    const item = Array.isArray(items) ? items[i] : items.at(i)
    return (
      <div
        key={item.id ?? item.name}
        role="option"
        aria-selected={i === index}
        aria-disabled={item.unavailable || undefined}
        aria-setsize={long ? count : undefined}
        aria-posinset={long ? i + 1 : undefined}
        className={'bc-row' + (i === index ? ' bc-focus' : '') + (item.unavailable ? ' bc-unavailable' : '')}
        onMouseEnter={props.clickFocuses ? undefined : () => onHover(i)}
        onClick={() => (props.clickFocuses && !item.action ? onHover(i) : onClick(i))}
        onDoubleClick={props.clickFocuses && !item.action ? () => onClick(i) : undefined}
      >
        <div>
          <div className="bc-name">
            {item.name}
            {item.marks}
          </div>
          {item.sub ? <div className="bc-sub">{item.sub}</div> : null}
        </div>
        {item.aside}
      </div>
    )
  }

  return (
    <div
      ref={listRef}
      role="listbox"
      aria-orientation="vertical"
      className={'bc-list' + (className ? ' ' + className : '')}
      onScroll={onScroll}
    >
      {above > 0 ? <div className="bc-list-rest" aria-hidden="true" style={{ height: above }} /> : null}
      {Array.from({ length: last - first + 1 }, (_, k) => row(first + k))}
      {below > 0 ? <div className="bc-list-rest" aria-hidden="true" style={{ height: below }} /> : null}
    </div>
  )
}

/** A long list's row heights as far as they are known, each with the gap under the row: what most
 *  rows take (0 until some are measured), and by row how much more or less an odd one takes. */
interface RowSizes {
  usual: number
  gap: number
  odd: Map<number, number>
}

const unmeasured = (): RowSizes => ({ usual: 0, gap: 0, odd: new Map() })

/** The top of row `i` in the list's content; for `i` = the number of rows, the end of the last. */
function topOf({ usual, odd }: RowSizes, i: number): number {
  let top = i * usual
  for (const [row, more] of odd) if (row < i) top += more
  return top
}

/** The row at `y` in the list's content. */
function rowAt(sizes: RowSizes, y: number, count: number): number {
  let low = 0
  let high = count - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (topOf(sizes, middle) <= y) low = middle
    else high = middle - 1
  }
  return low
}

/** Where showing row `i` leaves the scroll position (scrollIntoView's `block: 'nearest'`). */
function scrollToShow(list: HTMLElement, sizes: RowSizes, i: number): number {
  const top = topOf(sizes, i)
  if (top < list.scrollTop) return top
  const bottom = topOf(sizes, i + 1) - sizes.gap
  return Math.max(list.scrollTop, bottom - list.clientHeight)
}

/** Takes the heights of the rows in the page, the first of which is row `first`. */
function measureRows(list: HTMLElement, sizes: RowSizes, first: number): void {
  const boxes = Array.from(list.querySelectorAll('[role="option"]'), (row) => row.getBoundingClientRect())
  if (!sizes.usual) {
    // The middle one of the heights, so a few odd rows do not stand for thousands.
    const height = boxes.map((box) => box.height).sort((a, b) => a - b)[boxes.length >> 1]
    if (!height || boxes.length < 2) return // not laid out, or no two rows to read the gap from
    sizes.gap = boxes[1].top - boxes[0].bottom
    sizes.usual = height + sizes.gap
  }
  boxes.forEach((box, k) => {
    const more = box.height + sizes.gap - sizes.usual
    if (Math.abs(more) < 0.5) sizes.odd.delete(first + k) // rounding
    else sizes.odd.set(first + k, more)
  })
}

/**
 * useDrawnRows — the rows of the list that are in the page (`first` to `last`) and the height of the
 * ones above and below them. A short list has them all. A long one follows the scroll position, and
 * brings the focused row into the page and into view when the focus or the number of rows changes.
 *
 * Rows need not be equally high. A row that was drawn is remembered at its own height, so leaving
 * the page it moves nothing; one drawn for the first time above the view can push the rows in view
 * by what it differs from the usual, and there the browser's scroll anchoring holds them in place.
 */
function useDrawnRows(listRef: RefObject<HTMLDivElement | null>, count: number, index: number) {
  const long = count > LONG_LIST
  const [drawn, setDrawn] = useState<{ first: number; last: number } | null>(null)
  const sizesRef = useRef(unmeasured())
  const sizes = sizesRef.current
  // The focus last asked for, and whether its row is still to be scrolled to.
  const asked = useRef('')
  const toShow = useRef(false)

  // The first draw, before anything is measured: some rows around the focused one. A short list that
  // has grown long keeps the rows it had, and with them its scroll position.
  const around = { first: Math.max(0, index - MARGIN), last: Math.min(count - 1, index + 3 * MARGIN) }
  const start = listRef.current ? { first: 0, last: LONG_LIST - 1 } : around
  const rows = long ? (drawn ?? start) : { first: 0, last: count - 1 }
  const last = Math.min(rows.last, count - 1)
  const first = Math.max(0, Math.min(rows.first, last))

  /** The rows to draw at scroll position `top`: the ones in the page while they reach SPARE rows past
   *  the view, else those in view and MARGIN more on each side. */
  const rowsAt = (list: HTMLElement, top: number) => {
    if (!sizes.usual) return around
    const from = rowAt(sizes, top, count)
    const to = rowAt(sizes, top + list.clientHeight, count)
    if (drawn && first <= Math.max(0, from - SPARE) && last >= Math.min(count - 1, to + SPARE)) return drawn
    return { first: Math.max(0, from - MARGIN), last: Math.min(count - 1, to + MARGIN) }
  }

  /** Draws `next`; false when those are the rows in the page. */
  const draw = (next: { first: number; last: number }): boolean => {
    if (drawn && next.first === drawn.first && next.last === drawn.last) return false
    setDrawn(next)
    return true
  }

  // The view has moved, or changed size.
  const look = useRef(() => {})
  look.current = () => {
    const list = listRef.current
    if (!list) return
    measureRows(list, sizes, first)
    draw(rowsAt(list, list.scrollTop))
  }

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    if (!long) {
      if (drawn) {
        // Short again: the next long list starts anew.
        setDrawn(null)
        sizesRef.current = unmeasured()
        asked.current = ''
      }
      return
    }
    const before = topOf(sizes, index)
    measureRows(list, sizes, first)
    const show = () => list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
    const focus = `${index}/${count}`
    if (asked.current !== focus) {
      asked.current = focus
      // The rows the view will need there are drawn first; the scroll follows once they are in the page.
      toShow.current = draw(rowsAt(list, scrollToShow(list, sizes, index)))
      if (!toShow.current) show()
    } else if (toShow.current && drawn) {
      toShow.current = false
      // Rows of another height drawn just now above the focused one have moved it. The view moves
      // along, so the nearest edge is still the one the row comes from.
      list.scrollTop += topOf(sizes, index) - before
      show()
    }
  })

  useEffect(() => {
    const list = listRef.current
    if (!long || !list || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => look.current())
    observer.observe(list)
    return () => observer.disconnect()
  }, [long, listRef])

  return {
    first,
    last,
    above: first > 0 ? topOf(sizes, first) - sizes.gap : 0,
    below: last < count - 1 ? topOf(sizes, count) - topOf(sizes, last + 1) - sizes.gap : 0,
    // Drawn within the scroll event, so the frame that shows the new position has its rows.
    onScroll: long ? () => flushSync(() => look.current()) : undefined,
  }
}
