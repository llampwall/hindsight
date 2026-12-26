// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * mirrorDom.ts — THE SCENE'S HTML LABELS, MADE ON THE DRAW THREAD AND SHOWN ON THE PAGE.
 *
 * The scene's layers build their name tags, pad markers and pings as HTML elements
 * (`labelRenderer3d`). A worker has no document, so there `document.createElement` gives a
 * `MirrorElement`: it keeps what was written to it (the layers read some of it back) and records each
 * write as an operation. The page plays the operations into real elements (`MirrorPage`), so the
 * layers' code is the same on both threads. An element is made on the page when it is first placed
 * there: a label drawn in the picture instead (`labelPaint3d`) never is, and costs the page nothing.
 *
 * Only what the layers use is here: classes, dataset, styles, text, attributes and the child calls.
 * A layout read (`offsetWidth`) asks the page, which answers with the size it laid out (`MirrorSize`);
 * until then it is 0, which its callers already take as "not laid out yet".
 */

/** One write, as a flat tuple: the kind, the element's id, then its arguments. */
export type MirrorOp =
  | readonly ['new', number, string, string | null]
  | readonly ['class', number, string]
  | readonly ['data', number, string, string]
  | readonly ['style', number, string, string]
  | readonly ['attr', number, string, string | null]
  | readonly ['text', number, string]
  /** The element's children, whole and in order: element ids, or text. */
  | readonly ['kids', number, readonly (number | string)[]]
  | readonly ['drop', number]
  /** The page is asked for the element's laid-out size, as of its content number. */
  | readonly ['size', number, number]

/** An element's laid-out size as the page answers it: id, content number, width, height. */
export type MirrorSize = readonly [number, number, number, number]

/** The page's own element the scene's host stands for (id 0) and its `document.body` stage (id 1). */
export const MIRROR_HOST = 0
export const MIRROR_BODY = 1

const camelToKebab = (name: string) => name.startsWith('--') ? name : name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)

/** MirrorLog collects the operations of a frame; an element written twice between two takes is sent once. */
export class MirrorLog {
  private ops: MirrorOp[] = []
  private readonly dirtyKids = new Set<MirrorElement>()
  /** Style writes of this take, by element and property: the last one wins, in place. */
  private readonly styleAt = new Map<string, number>()
  private nextId = MIRROR_BODY + 1
  /** The elements whose size the page was asked for. */
  private readonly asked = new Map<number, MirrorElement>()
  private readonly dropped = typeof FinalizationRegistry === 'undefined'
    ? null
    : new FinalizationRegistry<number>((id) => this.ops.push(['drop', id]))

  newId(): number { return this.nextId++ }

  /** made: a new element of the page, forgotten there once it is collected here. */
  made(el: MirrorElement, tag: string, ns: string | null): void {
    this.ops.push(['new', el.id, tag, ns])
    this.dropped?.register(el, el.id)
  }

  push(op: MirrorOp): void {
    if (op[0] === 'style') {
      const key = `${op[1]}|${op[2]}`
      const at = this.styleAt.get(key)
      if (at !== undefined) {
        this.ops[at] = op
        return
      }
      this.styleAt.set(key, this.ops.length)
    }
    this.ops.push(op)
  }

  kids(el: MirrorElement): void {
    this.dirtyKids.add(el)
  }

  askSize(el: MirrorElement, content: number): void {
    if (this.asked.has(el.id)) return
    this.asked.set(el.id, el)
    this.ops.push(['size', el.id, content])
  }

  /** sized: the page's answers. */
  sized(sizes: readonly MirrorSize[]): void {
    for (const [id, content, width, height] of sizes) {
      this.asked.get(id)?.laidOut(content, width, height)
      this.asked.delete(id)
    }
  }

  /** take: the operations since the last take, each changed child list once at the end. */
  take(): MirrorOp[] {
    for (const el of this.dirtyKids) this.ops.push(['kids', el.id, el.childNodes.map((c) => typeof c === 'string' ? c : c.id)])
    this.dirtyKids.clear()
    this.styleAt.clear()
    const out = this.ops
    this.ops = []
    return out
  }
}

type StyleBag = Record<string, unknown>

/** A style object over `values`: named properties and `setProperty`, each change recorded, the last value read back. */
function mirrorStyle(values: Record<string, string>, record: (name: string, value: string) => void): CSSStyleDeclaration {
  const write = (name: string, value: unknown) => {
    const key = camelToKebab(name)
    const text = value === null || value === undefined ? '' : String(value)
    if ((values[key] ?? '') === text) return
    values[key] = text
    record(key, text)
  }
  const methods: StyleBag = {
    setProperty: write,
    removeProperty: (name: string) => {
      const was = values[camelToKebab(name)] ?? ''
      write(name, '')
      return was
    },
    getPropertyValue: (name: string) => values[camelToKebab(name)] ?? '',
  }
  return new Proxy(methods, {
    get: (target, name) => typeof name !== 'string' ? undefined : name in target ? target[name] : values[camelToKebab(name)] ?? '',
    set: (_target, name, value) => {
      if (name === 'cssText') {
        // Each declaration on its own (the layers' texts hold no url with a semicolon).
        for (const part of String(value).split(';')) {
          const at = part.indexOf(':')
          if (at > 0) write(part.slice(0, at).trim(), part.slice(at + 1).trim())
        }
      } else if (typeof name === 'string') write(name, value)
      return true
    },
  }) as unknown as CSSStyleDeclaration
}

/** MirrorElement — the element a layer gets on the draw thread. */
export class MirrorElement extends EventTarget {
  readonly id: number
  readonly tagName: string
  readonly nodeType = 1
  readonly style: CSSStyleDeclaration
  readonly dataset: Record<string, string>
  parentNode: MirrorElement | null = null
  childNodes: (MirrorElement | string)[] = []
  /** The laid-out box: known for the scene's host only (`setBox`), 0 elsewhere. */
  clientWidth = 0
  clientHeight = 0
  private laid: { width: number; height: number } | null = null
  /** Counts what changes the element's size: its own and its children's text, classes and looks. */
  private content = 0
  readonly ownerDocument: unknown
  private readonly log: MirrorLog
  private readonly tag: string
  private readonly ns: string | null
  private readonly styles: Record<string, string> = {}
  private readonly attributes = new Map<string, string>()
  private classText = ''
  /** Whether the page has this element: from its first place under one that it has. Until then its writes stay here. */
  private sent: boolean

  constructor(log: MirrorLog, tag: string, ns: string | null, ownerDocument: unknown, fixedId?: number) {
    super()
    this.log = log
    this.tag = tag
    this.ns = ns
    this.tagName = tag.toUpperCase()
    this.ownerDocument = ownerDocument
    this.id = fixedId ?? log.newId()
    this.sent = fixedId !== undefined
    this.style = mirrorStyle(this.styles, (name, value) => this.tell(['style', this.id, name, value]))
    this.dataset = new Proxy({} as Record<string, string>, {
      set: (target, name, value) => {
        if (typeof name !== 'string') return true
        const text = String(value)
        if (target[name] === text) return true
        target[name] = text
        this.changed()
        this.tell(['data', this.id, name, text])
        return true
      },
    })
  }

  private tell(op: MirrorOp): void {
    if (this.sent) this.log.push(op)
  }
  private tellKids(): void {
    this.changed()
    if (this.sent) this.log.kids(this)
  }

  /** send: the element made on the page as it stands here, with what is in it. */
  private send(): void {
    if (this.sent) return
    this.sent = true
    const { id, log } = this
    log.made(this, this.tag, this.ns)
    if (this.classText) log.push(['class', id, this.classText])
    for (const [name, value] of Object.entries(this.dataset)) log.push(['data', id, name, value])
    for (const [name, value] of Object.entries(this.styles)) if (value) log.push(['style', id, name, value])
    for (const [name, value] of this.attributes) log.push(['attr', id, name, value])
    for (const c of this.children) c.send()
    if (this.childNodes.length > 0) log.kids(this)
  }

  /** changed: the size known no longer holds, nor its parents'. */
  changed(): void {
    for (let el: MirrorElement | null = this; el; el = el.parentNode) {
      el.content++
      el.laid = null
    }
  }
  laidOut(content: number, width: number, height: number): void {
    if (content === this.content && width > 0) this.laid = { width, height }
  }
  private size(): { width: number; height: number } | null {
    if (!this.laid && this.isConnected) this.log.askSize(this, this.content)
    return this.laid
  }
  get offsetWidth(): number { return this.size()?.width ?? 0 }
  get offsetHeight(): number { return this.size()?.height ?? 0 }

  get className(): string { return this.classText }
  set className(value: string) {
    if (value === this.classText) return
    this.classText = value
    this.changed()
    this.tell(['class', this.id, value])
  }

  get classList(): { add: (...n: string[]) => void; remove: (...n: string[]) => void; toggle: (n: string, on?: boolean) => boolean; contains: (n: string) => boolean } {
    const names = () => this.classText.split(/\s+/).filter(Boolean)
    return {
      add: (...n) => { this.className = [...new Set([...names(), ...n])].join(' ') },
      remove: (...n) => { this.className = names().filter((x) => !n.includes(x)).join(' ') },
      toggle: (n, on) => {
        const next = on ?? !names().includes(n)
        this.className = next ? [...new Set([...names(), n])].join(' ') : names().filter((x) => x !== n).join(' ')
        return next
      },
      contains: (n) => names().includes(n),
    }
  }

  get parentElement(): MirrorElement | null { return this.parentNode }
  get children(): MirrorElement[] { return this.childNodes.filter((c): c is MirrorElement => typeof c !== 'string') }
  get firstChild(): MirrorElement | string | null { return this.childNodes[0] ?? null }
  get isConnected(): boolean {
    let at: MirrorElement = this
    while (at.parentNode) at = at.parentNode
    return at.id === MIRROR_HOST || at.id === MIRROR_BODY
  }

  get textContent(): string { return this.childNodes.map((c) => typeof c === 'string' ? c : c.textContent).join('') }
  set textContent(value: string | null) {
    const text = value ?? ''
    for (const c of this.children) c.parentNode = null
    this.childNodes = text ? [text] : []
    this.changed()
    this.tell(['text', this.id, text])
  }

  setAttribute(name: string, value: unknown): void {
    const text = String(value)
    if (this.attributes.get(name) === text) return
    this.attributes.set(name, text)
    this.tell(['attr', this.id, name, text])
  }
  getAttribute(name: string): string | null { return this.attributes.get(name) ?? null }
  hasAttribute(name: string): boolean { return this.attributes.has(name) }
  removeAttribute(name: string): void {
    if (this.attributes.delete(name)) this.tell(['attr', this.id, name, null])
  }

  private place(nodes: readonly unknown[], at: number): void {
    // Only what the page can show: the renderer's own canvas is placed by the page, never mirrored.
    const added = nodes.filter((n): n is MirrorElement | string => typeof n === 'string' || n instanceof MirrorElement)
    if (added.length === 0) return
    for (const n of added) if (n instanceof MirrorElement) {
      const was = n.parentNode === this ? this.childNodes.indexOf(n) : -1
      if (was >= 0 && was < at) at--
      n.remove()
      n.parentNode = this
      if (this.sent) n.send()
    }
    this.childNodes.splice(at, 0, ...added)
    this.tellKids()
  }

  append(...nodes: unknown[]): void { this.place(nodes, this.childNodes.length) }
  prepend(...nodes: unknown[]): void { this.place(nodes, 0) }
  appendChild<T>(node: T): T {
    this.place([node], this.childNodes.length)
    return node
  }
  insertBefore<T>(node: T, before: unknown): T {
    const at = before instanceof MirrorElement ? this.childNodes.indexOf(before) : -1
    this.place([node], at < 0 ? this.childNodes.length : at)
    return node
  }
  replaceChildren(...nodes: unknown[]): void {
    for (const c of this.children) c.parentNode = null
    this.childNodes = []
    this.tellKids()
    this.append(...nodes)
  }
  removeChild<T>(node: T): T {
    if (node instanceof MirrorElement && node.parentNode === this) node.remove()
    return node
  }
  remove(): void {
    const parent = this.parentNode
    if (!parent) return
    parent.childNodes = parent.childNodes.filter((c) => c !== this)
    this.parentNode = null
    parent.tellKids()
  }

  getBoundingClientRect(): DOMRect {
    const { clientWidth: width, clientHeight: height } = this
    return { x: 0, y: 0, left: 0, top: 0, right: width, bottom: height, width, height, toJSON: () => ({}) }
  }
  /** setBox: the page's size of the element (the host's), which the layers read. */
  setBox(width: number, height: number): void {
    this.clientWidth = width
    this.clientHeight = height
  }
}

/** MirrorPage plays the draw thread's operations into real elements. */
export class MirrorPage {
  private readonly els = new Map<number, HTMLElement | SVGElement>()

  constructor(host: HTMLElement, body: HTMLElement) {
    this.els.set(MIRROR_HOST, host)
    this.els.set(MIRROR_BODY, body)
  }

  /** play: the operations done; the sizes asked for, read once at the end. */
  play(ops: readonly MirrorOp[]): MirrorSize[] {
    const sizes: (readonly ['size', number, number])[] = []
    for (const op of ops) {
      if (op[0] === 'size') { sizes.push(op); continue }
      if (op[0] === 'new') {
        const el = op[3] ? document.createElementNS(op[3], op[2]) : document.createElement(op[2])
        this.els.set(op[1], el as HTMLElement | SVGElement)
        continue
      }
      if (op[0] === 'drop') {
        this.els.delete(op[1])
        continue
      }
      const el = this.els.get(op[1])
      if (!el) continue
      switch (op[0]) {
        case 'class': el.setAttribute('class', op[2]); break
        case 'data': el.dataset[op[2]] = op[3]; break
        case 'style': el.style.setProperty(op[2], op[3]); break
        case 'attr': if (op[3] === null) el.removeAttribute(op[2]); else el.setAttribute(op[2], op[3]); break
        case 'text': el.textContent = op[2]; break
        case 'kids': this.setKids(el, op[2]); break
      }
    }
    return sizes.map(([, id, content]) => {
      const el = this.els.get(id) as Partial<HTMLElement> | undefined
      return [id, content, el?.offsetWidth ?? 0, el?.offsetHeight ?? 0]
    })
  }

  /** The children in order; ones already in place are not touched (a moved element restarts its transitions). */
  private setKids(parent: HTMLElement | SVGElement, ids: readonly (number | string)[]): void {
    const want = ids.map((c) => typeof c === 'string' ? document.createTextNode(c) : this.els.get(c)).filter((n): n is NonNullable<typeof n> => !!n)
    const keep = new Set<Node>(want)
    for (const n of Array.from(parent.childNodes)) if (!keep.has(n)) n.remove()
    let at = parent.firstChild
    for (const n of want) {
      if (n === at) at = at.nextSibling
      else parent.insertBefore(n, at)
    }
  }

  /** The real element of an id (tests, tools). */
  element(id: number): HTMLElement | SVGElement | undefined { return this.els.get(id) }

  dispose(): void {
    for (const id of [MIRROR_HOST, MIRROR_BODY]) this.els.get(id)?.replaceChildren()
    this.els.clear()
  }
}
