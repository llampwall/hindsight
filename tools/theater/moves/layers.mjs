// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/layers.mjs — the theater tool's LAYERS: what the view draws on top of the match (aids, defaults).
// One registry entry per move (tools/theater/registry.mjs has the shape). `legacy: true` entries
// still run from theater.mjs's own dispatch; `detail` is their usage text as the old hand usage
// comment at the top of theater.mjs had it, word for word. `verdict: null` means the move does not
// prove its result yet (help and the drill print `no proof yet`); `drill: null` is a NO CASE.
//
// The layer moves (layers, layer, clean, aid, defaults layers, --with) all read and write the
// page's own registry, `window.__it3dLayers` (web/src/features/match-replay/ui/layerRegistry.ts and
// layersHook.ts): names, labels, groups and defaults come from there, never a copy here.
import { createCdp } from '../cdp.mjs'
import { extensionsOf } from '../extend.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { buildLacksLayer, duplicateNames, lacksLayerLine, LAYERS_SOURCE, layerListLines, needsLayerDetail, onOff, registryLayerNames, resolveLayer, switchCaseResult } from '../layersLib.mjs'

/**
 * A page connection for <cmd> <argv> and the layer list: { c, rows }. The registry's dispatch has
 * already checked `window.__it3dLayers` (each entry's needsHooks, hooksLib.mjs: exit 6 by name).
 */
async function openLayers(ctx, cmd, argv) {
  const c = createCdp({ port: ctx.port, page: ctx.page ?? 'main', cmd, rest: argv })
  await c.connect()
  return { c, rows: await c.evaluate('window.__it3dLayers.list()') }
}
const LAYER_HOOKS = ['__it3dLayers']

/** The layer names the registry's source in this checkout declares (layersLib.mjs registryLayerNames); [] when it cannot be read. */
function knownLayers(ctx) {
  try { return registryLayerNames(fs.readFileSync(path.join(ctx.repoRoot ?? process.cwd(), LAYERS_SOURCE), 'utf8')) } catch { return [] }
}

const word = (on) => (on ? 'on' : 'off')

/** The page's layer list over theater.mjs eval (a drill case's read). */
async function pageList(ctx) {
  const r = await ctx.tool(['eval', 'JSON.stringify(window.__it3dLayers?.list() ?? null)'], { timeoutMs: 20000 })
  try { return JSON.parse(r.out.trim().split(/\r?\n/).at(-1)) } catch { return null }
}
const pageEval = (ctx, js) => ctx.tool(['eval', js, '--wake'], { timeoutMs: 20000 })
const statesOf = (rows) => Object.fromEntries((rows ?? []).map((r) => [r.name, r.on]))
const sameStates = (a, b) => JSON.stringify(statesOf(a)) === JSON.stringify(statesOf(b))

/** Sets one resolved layer and prints the read-back; 0, or 7 when it does not hold. */
async function setOne(c, row, on) {
  const got = await c.evaluate(`window.__it3dLayers.set(${JSON.stringify(row.name)}, ${on})`)
  if (got !== on) {
    const why = on && row.onNeeds ? `: ${row.onNeeds}` : ''
    console.log(`FAIL ${row.name} reads back ${word(got)} after set ${word(on)}${why}`)
    return 7
  }
  console.log(`${row.name}  ${word(got)}  (read back; default ${word(row.default)})`)
  return 0
}

/**
 * The layers whose switch is an in-memory page switch, not a stored preference (layersHook.ts):
 * the `layer` drill round-trips each one by its name, since nothing else in the drill sets them.
 * A module may add more through the `drill.layer.switches` extension point (extend.mjs).
 */
const SWITCH_LAYERS = ['scoreboard', 'page-chrome', 'timeline']
const switchLayers = () => [...new Set([...SWITCH_LAYERS, ...extensionsOf('drill.layer.switches')])]

/**
 * One layer flipped with `layer <name> <on|off>`, read back from the page, and put back: null when
 * it held both ways, else the reason. A layer that is off, off by default and needs something
 * (something the open match lacks) is skipped: { skip }. A layer the page does not list but the
 * registry's source knows is { lacks }: the build is older than it (the case SKIPs, never FAILs).
 */
async function roundTrip(ctx, name, known) {
  const list = await pageList(ctx)
  const before = list?.find((l) => l.name === name)
  if (!before) return list && buildLacksLayer(name, list, known) ? { lacks: name } : `${name} not listed`
  if (!before.on && !before.default && before.onNeeds) return { skip: `${name} needs ${before.onNeeds}` }
  const a = await ctx.tool(['layer', name, word(!before.on)])
  const mid = (await pageList(ctx))?.find((l) => l.name === name)
  const b = await ctx.tool(['layer', name, word(before.on)])
  const after = (await pageList(ctx))?.find((l) => l.name === name)
  if (a.code !== 0 || mid?.on !== !before.on) return `${name} ${word(!before.on)}: exit ${a.code} (${a.last}), reads ${word(mid?.on)}`
  if (b.code !== 0 || after?.on !== before.on) return `${name} back ${word(before.on)}: exit ${b.code} (${b.last}), reads ${word(after?.on)}`
  return null
}


export default [
  {
    name: 'layers',
    needsHooks: LAYER_HOOKS,
    args: '',
    does: 'every layer the view draws on top of the match (HUD, overlays, aids, chrome, post), grouped, `name on|off (default ...)`, changed ones marked *',
    verdict: 'read from the page\'s own registry (window.__it3dLayers.list); exit 6 when the page has none, 2 when it lists nothing or a name twice',
    detail: [
      '  node tools/theater.mjs layers                       every layer, grouped (hud, overlay, aid, chrome, post): name, on|off,',
      '                                                      its default, the drawer label; a * marks one not on its default',
    ],
    drill: { needs: 'app', run: async (ctx) => {
      const r = await ctx.tool(['layers'])
      const names = [...r.out.matchAll(/^ {2}[ *] (\S+)\s+(on|off)\s/gm)].map((m) => m[1])
      const ok = r.code === 0 && names.length > 0 && new Set(names).size === names.length
      return { ok, detail: ok ? `${names.length} layers, every name unique` : `exit ${r.code}, ${names.length} names: ${r.last}` }
    } },
    run: async (ctx, argv) => {
      const got = await openLayers(ctx, 'layers', argv)
      if (!got) return 6
      const { c, rows } = got
      c.close()
      for (const l of layerListLines(rows)) console.log(l)
      if (!rows.length) { console.log('FAIL the page lists no layers'); return 2 }
      const dup = duplicateNames(rows)
      if (dup.length) { console.log(`FAIL a name listed twice: ${dup.join(', ')}`); return 2 }
      return 0
    },
  },
  {
    name: 'layer',
    needsHooks: LAYER_HOOKS,
    args: '<name | drawer label words> <on|off>',
    does: 'sets one layer (its kebab name, or the drawer label\'s words: "shot lines", "Team outline") and reads it back',
    verdict: 'reads the layer back from the page\'s registry and exits 7 when it does not hold (a layer that needs something the match lacks cannot be turned on); 6 when the registry knows the name but this build does not list it (the build is older than it); 1 for an unknown name, naming the choices',
    detail: [
      '  node tools/theater.mjs layer <name | label words> <on|off>   set one layer through its own store (the drawer\'s), read it back;',
      '                                                      exit 7 when the read-back differs',
    ],
    drill: { needs: 'app', run: async (ctx) => {
      const before = await pageList(ctx)
      const row = before?.find((l) => l.name === 'shot-lines') ?? before?.find((l) => l.group === 'aid')
      if (!row) return { ok: false, detail: 'no aid layer listed' }
      const a = await ctx.tool(['layer', row.label, word(!row.on)])
      const mid = await pageList(ctx)
      const b = await ctx.tool(['layer', row.name, word(row.on)])
      const after = await pageList(ctx)
      const okAid = a.code === 0 && b.code === 0 && mid?.find((l) => l.name === row.name)?.on === !row.on && sameStates(before, after)
      if (!okAid) return { ok: false, detail: `set exit ${a.code} (${a.last}), back exit ${b.code} (${b.last})` }
      const known = knownLayers(ctx)
      const bad = [], skipped = [], held = [], lacks = []
      for (const name of switchLayers()) {
        const r = await roundTrip(ctx, name, known)
        if (r === null) held.push(name)
        else if (r.lacks) lacks.push(r.lacks)
        else if (r.skip) skipped.push(r.skip)
        else bad.push(r)
      }
      return switchCaseResult({ aid: row.name, held, skipped, lacks, bad })
    } },
    run: async (ctx, argv) => {
      const on = onOff(argv.at(-1))
      if (on === null || argv.length < 2) { console.log('FAIL layer <name | label words> <on|off>'); return 1 }
      const got = await openLayers(ctx, 'layer', argv)
      if (!got) return 6
      const { c, rows } = got
      const words = argv.slice(0, -1).join(' ')
      const r = resolveLayer(words, rows)
      if (r.error) {
        // A name the registry's source knows but this page does not list: an older build, exit 6.
        const lacks = buildLacksLayer(words, rows, knownLayers(ctx))
        console.log(`FAIL ${lacks ? lacksLayerLine(lacks, 'layer') : r.error}`)
        c.close()
        return lacks ? 6 : 1
      }
      const code = await setOne(c, r.row, on)
      c.close()
      return code
    },
  },
  {
    name: 'clean',
    needsHooks: LAYER_HOOKS,
    args: '[restore]',
    does: 'the picture only: every hud, overlay, aid and chrome layer off (post passes kept; the page chrome off is UI hidden: header, buttons and timeline), printing what it turned off; `clean restore` puts back the snapshot it took',
    verdict: 'reads every layer back: exit 7 naming any non-post layer still on; `clean restore` exits 2 when no clean is held (window.__it3dLayers.cleanSnapshot) and 7 when a layer does not read as before the clean',
    detail: [
      '  node tools/theater.mjs clean [restore]              every non-post layer off (HUD, scoreboard, page chrome: UI hidden), the snapshot kept in the page',
      '                                                      (window.__it3dLayers.cleanSnapshot); `clean restore` puts it back',
    ],
    drill: { needs: 'app', run: async (ctx) => {
      const before = await pageList(ctx)
      const a = await ctx.tool(['clean'])
      const mid = await pageList(ctx)
      const b = await ctx.tool(['clean', 'restore'])
      const after = await pageList(ctx)
      const allOff = (mid ?? []).filter((l) => l.group !== 'post').every((l) => !l.on)
      const ok = a.code === 0 && b.code === 0 && allOff && sameStates(before, after)
      return { ok, detail: ok ? 'every non-post layer off, then back as before' : `clean exit ${a.code} (${a.last}), all off ${allOff}, restore exit ${b.code} (${b.last}), same after ${sameStates(before, after)}` }
    } },
    run: async (ctx, argv) => {
      const got = await openLayers(ctx, 'clean', argv)
      if (!got) return 6
      const { c } = got
      if (argv[0] === 'restore') {
        const held = await c.evaluate('window.__it3dLayers.cleanSnapshot !== null')
        if (!held) { console.log('FAIL no clean is held (window.__it3dLayers.cleanSnapshot is null): nothing to restore'); c.close(); return 2 }
        // The states before the clean (kept with its snapshot), read before it is put back, to prove the restore.
        const want = await c.evaluate('window.__it3dLayers.cleanStates ?? {}')
        const after = await c.evaluate('window.__it3dLayers.cleanRestore()')
        c.close()
        const bad = Object.keys(want).filter((k) => want[k] !== after[k])
        const back = Object.entries(after).filter(([, on]) => on).map(([k]) => k)
        if (bad.length) { console.log(`FAIL not as before the clean: ${bad.join(', ')}`); return 7 }
        console.log(`clean restored: on again ${back.join(', ') || 'none'}`)
        return 0
      }
      const r = await c.evaluate('window.__it3dLayers.clean()')
      const rows = await c.evaluate('window.__it3dLayers.list()')
      c.close()
      console.log(`clean: turned off ${r.off.join(', ') || 'nothing (all were off)'}; post passes kept: ${rows.filter((l) => l.group === 'post').map((l) => `${l.name} ${word(l.on)}`).join(', ')}`)
      const still = rows.filter((l) => l.group !== 'post' && l.on).map((l) => l.name)
      if (still.length) { console.log(`FAIL still on: ${still.join(', ')}`); return 7 }
      console.log('clean: every non-post layer reads off; `clean restore` puts them back')
      return 0
    },
  },
  {
    name: 'aid',
    needsHooks: LAYER_HOOKS,
    args: '[name on|off | off]',
    does: "lists the analysis aids' states, sets one by its name or the drawer's label words, or `off` resets all to their defaults",
    verdict: 'reads each aid back from the page\'s layer registry (group aid): exit 7 when a set or the reset does not hold, 1 for an unknown aid',
    detail: [
      "  node tools/theater.mjs aid [name on|off | off]      the analysis aids: list every aid's state, set one by its key or the drawer's label words (\"shot lines\"), or `off` for all (the defaults)",
    ],
    drill: { needs: 'app', run: async (ctx) => {
      const before = await pageList(ctx)
      const row = before?.find((l) => l.name === 'shot-lines') ?? before?.find((l) => l.group === 'aid')
      if (!row) return { ok: false, detail: 'no aid layer listed' }
      const a = await ctx.tool(['aid', ...row.label.split(' '), word(!row.on)])
      const list = await ctx.tool(['aid'])
      const shown = new RegExp(`^${row.name}\\s+${word(!row.on)}\\b`, 'm').test(list.out)
      const b = await ctx.tool(['aid', row.name, word(row.on)])
      const after = await pageList(ctx)
      const ok = a.code === 0 && b.code === 0 && list.code === 0 && shown && sameStates(before, after)
      return { ok, detail: ok ? `${row.name} ${word(!row.on)} by label words, listed so, put back` : `set exit ${a.code} (${a.last}), listed ${shown}, back exit ${b.code} (${b.last})` }
    } },
    run: async (ctx, argv) => {
      const got = await openLayers(ctx, 'aid', argv)
      if (!got) return 6
      const { c, rows } = got
      const aids = () => c.evaluate('window.__it3dLayers.list().filter((l) => l.group === "aid")')
      const print = (list) => { for (const l of list) console.log(`${l.name.padEnd(18)} ${word(l.on)}${l.on !== l.default ? `  (default ${word(l.default)})` : ''}`) }
      if (!argv.length) { print(rows.filter((l) => l.group === 'aid')); c.close(); return 0 }
      if (argv.length === 1 && argv[0] === 'off') {
        await c.evaluate('window.__it3dLayers.defaults("aid")')
        const list = await aids()
        c.close()
        print(list)
        const bad = list.filter((l) => l.on !== l.default)
        if (bad.length) { console.log(`FAIL not on the default: ${bad.map((l) => l.name).join(', ')}`); return 7 }
        return 0
      }
      const on = onOff(argv.at(-1))
      if (on === null || argv.length < 2) { console.log('FAIL aid [name on|off | off]'); c.close(); return 1 }
      const r = resolveLayer(argv.slice(0, -1).join(' '), rows, 'aid')
      if (r.error) { console.log(`FAIL ${r.error}`); c.close(); return 1 }
      const code = await setOne(c, r.row, on)
      c.close()
      return code
    },
  },
  {
    name: "defaults",
    args: "[on|off [--reload]|layers] [--resolution <native|1440p|1080p>] [--fov <deg, 104>]",
    does: "checks the app runs on its own defaults; `on` pins resolution and fov to measurement defaults (reloads), `off` writes the backup back and reads every setting back against it, with no reload unless --reload; `layers` puts every layer back to its default, live",
    verdict: "with no word, one SETTINGS line, exit 7 unless the resolution setting is 1080p (or --resolution), the 3D view no taller, the fov 104 (or --fov), the Halo files skipped and nothing else stored; `on` and `off --reload` take the PC's heavy-job lock before they change anything (exit 10); `off` prints RESTORED, or NOT RESTORED naming each setting that differs from the backup and exits 7, keeping the backup (removed only after a read-back matched it); `layers` reads every layer back and exits 7 naming one not on its default (no reload)",
    detail: [
      "  node tools/theater.mjs defaults [on|off] [--resolution <native|1440p|1080p>] [--fov <deg, 104>]",
      "                                                      every measurement runs on the app's own defaults:",
      "                                                      no word checks it (exit 7, with the command to run). Opening",
      "                                                      a match already does what `on` does; `on` is for a page that",
      "                                                      is open. It backs",
      "                                                      up the stored settings, clears them, sets only the",
      "                                                      resolution (1080p) and fov (104), skips the Halo files for",
      "                                                      the page session, reloads and reopens the match;",
      "                                                      `off` writes the backup back, reads every stored setting",
      "                                                      back against it: RESTORED, or NOT RESTORED (exit 7) naming",
      "                                                      each one and keeping the backup; no reload, so the page",
      "                                                      applies them at its next load (--reload: reload now, bounded)",
      "  node tools/theater.mjs defaults layers              every layer (`layers`) back to its default through its own",
      "                                                      store, live, NO reload; prints each change, exit 7 if one does not hold",
    ],
    drill: { needs: 'app', run: async (ctx) => {
      const snap = await ctx.tool(['eval', 'JSON.stringify(window.__it3dLayers?.snapshot() ?? null)'], { timeoutMs: 20000 })
      const saved = snap.out.trim().split(/\r?\n/).at(-1)
      if (snap.code !== 0 || saved === 'null') return { ok: false, detail: `no layer snapshot: ${snap.last}` }
      const r = await ctx.tool(['defaults', 'layers'])
      const mid = await pageList(ctx)
      await pageEval(ctx, `window.__it3dLayers.restore(${saved})`)
      const ok = r.code === 0 && (mid ?? []).length > 0 && mid.every((l) => l.on === l.default)
      return { ok, detail: ok ? 'every layer read its default, then the snapshot was put back' : `exit ${r.code}: ${r.last}` }
    } },
    legacy: true,
  },
]
