// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * drawnState.ts: what the graphics card would hold at each draw, replayed from a recorded call list
 * (`glStub.record`): the program and every uniform it has, the texture behind each sampler, the vertex
 * array and the fixed state. Two draw paths may send different calls; they draw the same picture when
 * these are equal at every draw.
 */
const DRAW = /^(drawElements|drawArrays|multiDraw)/
const FIXED = new Set(['depthMask', 'depthFunc', 'cullFace', 'frontFace', 'colorMask', 'blendEquation', 'blendFunc', 'blendFuncSeparate', 'blendEquationSeparate', 'polygonOffset', 'stencilMask', 'stencilFunc', 'stencilOp', 'bindFramebuffer', 'viewport', 'scissor'])

export class CardState {
  private program = 'none'
  private vao = 'null'
  private unit = 0
  private readonly uniforms = new Map<string, Map<string, string>>()
  private readonly units = new Map<string, string>()
  private readonly fixed = new Map<string, string>()
  private arrayBuffer = 'null'
  /** Each vertex array's attributes and index buffer, as last pointed. */
  private readonly arrays = new Map<string, Map<string, string>>()
  private uploads = 0
  private readonly samplers: ReadonlySet<string>

  /** `samplers`: the `program.name` of every sampler uniform, whose value is a unit and not a number to compare. */
  constructor(samplers: ReadonlySet<string>) { this.samplers = samplers }

  private array(): Map<string, string> {
    let a = this.arrays.get(this.vao)
    if (!a) this.arrays.set(this.vao, (a = new Map()))
    return a
  }

  /** draws: one line of full state per draw in `calls`; the state carries on from the last call. */
  draws(calls: readonly string[]): string[] {
    const out: string[] = []
    for (const call of calls) {
      const at = call.indexOf('(')
      const name = call.slice(0, at)
      const args = call.slice(at + 1, -1)
      if (name === 'bufferData' || name === 'bufferSubData' || /^tex(Sub)?Image|^texStorage/.test(name)) this.uploads++
      if (name === 'bindBuffer') {
        const [target, buffer] = args.split(', ')
        if (target === '34963') this.array().set('index', buffer)
        else if (target === '34962') this.arrayBuffer = buffer
      } else if (/^vertexAttribI?Pointer$/.test(name)) this.array().set(`attribute ${args.split(', ')[0]}`, `${this.arrayBuffer} ${args}`)
      else if (/VertexAttribArray$|^vertexAttribDivisor$/.test(name)) this.array().set(`${/Divisor/.test(name) ? 'divisor' : 'on'} ${args.split(', ')[0]}`, `${name} ${args}`)
      else if (name === 'useProgram') this.program = args
      else if (name === 'bindVertexArray') this.vao = args
      else if (name === 'activeTexture') this.unit = Number(args) - 0x84c0
      else if (name === 'bindTexture') { const [target, tex] = args.split(', '); this.units.set(`${this.unit}/${target}`, tex) } else if (name === 'enable' || name === 'disable') this.fixed.set(args, name)
      else if (FIXED.has(name)) this.fixed.set(name, args)
      else if (name.startsWith('uniform')) {
        const cut = args.indexOf(', ')
        const loc = cut < 0 ? args : args.slice(0, cut)
        let held = this.uniforms.get(this.program)
        if (!held) this.uniforms.set(this.program, (held = new Map()))
        if (!loc.startsWith(`${this.program}.`)) throw new Error(`${call} sent while ${this.program} is in use`)
        const value = args.slice(cut + 2).replace(/^false, /, '').replace(/[[\],]/g, '').replace(/\btrue\b/g, '1').replace(/\bfalse\b/g, '0')
        held.set(loc, value)
      } else if (DRAW.test(name)) {
        const values = [...(this.uniforms.get(this.program) ?? [])].sort(([a], [b]) => (a < b ? -1 : 1)).map(([loc, v]) => {
          if (!this.samplers.has(loc)) return `${loc}=${v}`
          return `${loc}=${v.split(' ').map((u) => [...this.units].filter(([k]) => k.startsWith(`${u}/`)).map(([k, x]) => `${k.split('/')[1]}:${x}`).sort().join('+')).join(',')}`
        })
        out.push([call, this.program, this.vao, `uploads so far ${this.uploads}`, ...[...this.array()].map(([k, v]) => `${k}: ${v}`).sort(), ...[...this.fixed].map(([k, v]) => `${k}:${v}`).sort(), ...values].join('\n'))
      }
    }
    return out
  }
}
