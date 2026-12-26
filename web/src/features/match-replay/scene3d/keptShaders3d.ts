// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * keptShaders3d.ts: the browser keeps every shader program that takes it time to compile.
 *
 * Chromium writes a compiled program to its shader store on disk at the first look at its link, and
 * only while one of our commands runs. With KHR_parallel_shader_compile on, every link also carries
 * a completion query, and the graphics process looks at those while it switches to our context, one
 * step before its writer is in place (`GLES2DecoderPassthroughImpl::MakeCurrent` runs
 * `ProcessQueries`; `CommandBufferStub` sets the writer after it; read in 159.0.8154.113). A link
 * found finished there is never written and compiles again at every start: of 60 programs linked one
 * after the other 1 reached the disk, and of a match's 446 the first open left 276 there and the
 * fourth 409 (2026-12-25).
 *
 * A context holds at most 128 of these queries and drops the oldest for a new one
 * (`WebGLRenderingContextBase::addProgramCompletionQuery`). So once a link proves to be a real
 * compile, 128 links of empty programs push its query out, and the first look at it is our own
 * (`compileReady`), inside a command: 58 of the same 60 written. A program from the store is linked
 * before that and keeps its query, and so is a small one, which costs as little again at the next
 * start (of the 167 programs timed one by one, the 68 under 60 ms took 1.6 s together, all 548 s).
 *
 * Without its query a program's COMPLETION_STATUS_KHR is a round trip to the graphics process, which
 * is why all waits share one paced look (`compileReady3d`).
 */

/** How many completion queries a context holds (Chromium's `kMaxProgramCompletionQueries`). */
export const LINK_QUERIES_HELD = 128
/** The time between two looks at the links still open. */
export const LINK_LOOK_MS = 15
const COMPLETION_STATUS_KHR = 0x91b1

/**
 * installKeptShaders makes the compiles on `gl` ones the browser writes to its shader store. Before
 * any other wrapper of `linkProgram` (`lateLinks3d`), which then never sees the empty programs'
 * links. Pushing the queries out costs 0.2 ms here and 2 to 6 ms in the graphics process, however
 * many programs compile; with every program from the store it never happens.
 */
export function installKeptShaders(gl: WebGL2RenderingContext, now: () => number = () => performance.now()): void {
  if (!gl.getExtension('KHR_parallel_shader_compile')) return // no query on a link: every program is written
  const { linkProgram, getProgramParameter } = gl
  /** By its completion query, without waiting for the graphics process. */
  const linked = (program: WebGLProgram): boolean => getProgramParameter.call(gl, program, COMPLETION_STATUS_KHR) !== false
  let empty: WebGLProgram[] = []
  const linkEmpty = (i: number): void => { linkProgram.call(gl, (empty[i] ??= gl.createProgram())) }
  /** Linked behind the mark, for the next round. */
  let fresh: WebGLProgram[] = []
  /** Linked ahead of the mark, an empty program: once that is linked, the graphics process has had them all. */
  let marked: WebGLProgram[] = []
  let reached = false
  let lookedAt = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  const look = (): void => {
    clearTimeout(timer)
    timer = undefined
    lookedAt = now()
    if (!marked.length) reached = false
    else if (!reached) reached = linked(empty[0])
    else {
      // A whole look after the graphics process had them: what is not linked now is compiling.
      if (!marked.every(linked)) {
        for (let i = 0; i < LINK_QUERIES_HELD; i++) linkEmpty(i)
        fresh = []
      }
      marked = []
      reached = false
    }
    if (!marked.length && fresh.length) {
      marked = fresh.slice(1 - LINK_QUERIES_HELD) // the ones before these have lost their queries to these
      fresh = []
      linkEmpty(0)
    }
    if (marked.length) timer = setTimeout(look, LINK_LOOK_MS)
  }
  gl.linkProgram = function (this: WebGL2RenderingContext, program: WebGLProgram) {
    linkProgram.call(this, program)
    fresh.push(program)
    if (timer === undefined) {
      lookedAt = now()
      timer = setTimeout(look, LINK_LOOK_MS)
    } else if (now() - lookedAt >= LINK_LOOK_MS) look() // a compile that holds the thread: its timer cannot run
  }
  // The programs of a lost context are not the restored one's.
  gl.canvas.addEventListener('webglcontextlost', () => {
    clearTimeout(timer)
    timer = undefined
    empty = []
    fresh = []
    marked = []
  })
}
