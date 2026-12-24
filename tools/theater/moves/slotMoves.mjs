// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/slotMoves.mjs — the SLOT letter's registry moves with their own run: `who` (every running
// Hindsight app, the read side of the app slot, gap 13) and `slot` (take, give, show: the write
// side; slotLib.mjs has the file and the rules). moves/slot.mjs lists them after its legacy moves.
import os from 'node:os'
import path from 'node:path'
import { peekPage } from '../cdp.mjs'
import { buildOf } from '../appInfo.mjs'
import { dataRoot } from '../gaps.mjs'
import { appOnPort, appsOf, readProcesses } from '../procs.mjs'
import { giveSlot, holderOf, holderPhrase, readSlot, slotFile, takeSlot, writeSlot } from '../slotLib.mjs'
import { takeOpt } from '../toolMoves.mjs'
import { rigWho } from '../rigMoves.mjs'

const dataOf = (ctx) => dataRoot({ flag: ctx.data, start: path.dirname(ctx.toolPath) })
const laneOf = (argv) => takeOpt(argv, 'lane') ?? process.env.THEATER_LANE ?? null

/** One app's line for `who` (pure). */
export function whoLine(a) {
  const ports = `cdp ${a.devPorts.join(',') || '-'} server ${a.serverPorts.join(',') || '-'}`
  const match = a.page ? `${a.page.route}${a.page.matchId ? ` ${a.page.matchId}` : ''}${a.page.match?.stage && a.page.match.stage !== 'ready' ? ` (${a.page.match.stage})` : ''}` : 'page -'
  const build = a.build ? `commit ${a.build.commit || '-'} exe ${a.build.exe || '-'}${a.build.from !== 'server' ? ` (${a.build.from})` : ''}` : 'build -'
  return `pid ${a.pid}  ${a.priority}  started ${a.start ?? '-'}  ${ports}  ${build}  ${match}  held by ${a.holder ? holderPhrase(a.holder) : 'nobody'}\n    ${a.exe}`
}

export default [
  {
    name: 'who',
    args: '[--json]',
    does: 'every running Hindsight app (hindsight.exe, installation-08.exe): PID, exe, priority, start, CDP and server ports, build commit, the open match, and who holds the app slot (a match\'s players: `roster`)',
    verdict: 'reads the live process table (one hidden pwsh call), each app\'s server and page; exit 2 when the process table cannot be read; 0 apps is a line, not an error',
    detail: [
      '  node tools/theater.mjs who [--json]                 every running app: PID, exe path, priority class, start',
      '                                                      time, CDP port (a WebView2 child listens on it) and server',
      '                                                      port (the host listens on it), build commit and exe hash',
      '                                                      (its server\'s /api/system), the open match (its page\'s',
      '                                                      __it3dState) and the slot holder (<data>/logs/slot.json)',
    ],
    drill: { needs: 'none', run: async (ctx) => {
      const r = await ctx.tool(['who'])
      const ok = r.code === 0 && /^\d+ app\(s\) running/m.test(r.out)
      return { ok, detail: ok ? r.last : `exit ${r.code}: ${r.last}` }
    } },
    run: async (ctx, argv) => {
      const json = takeOpt(argv, 'json', { value: false })
      // A rig target: its control status and the app as its server and page report it, never this PC's processes.
      if (ctx.rig) return rigWho(ctx, { json })
      const read = readProcesses()
      if (read.error) { console.log(`FAIL ${read.error}`); return 2 }
      const apps = appsOf(read)
      let slot = { lane: null }
      try { slot = readSlot(slotFile(dataOf(ctx))) } catch (e) { console.log(`WARN ${e.message}`) }
      const holder = holderOf(slot)
      const onPort = appOnPort(apps, ctx.port)
      for (const a of apps) {
        const [page, build] = await Promise.all([
          a.devPorts.length ? peekPage(a.devPorts[0], 'window.__it3dState ?? null') : undefined,
          a.serverPorts.length ? buildOf(`http://127.0.0.1:${a.serverPorts[0]}`) : null,
        ])
        a.page = page ?? null
        a.build = build
        // The slot names the app it was taken on by PID; a slot taken with no app named holds the one on the port.
        a.holder = holder && (holder.pid ? holder.pid === a.pid : a === onPort) ? holder : null
      }
      if (json) console.log(JSON.stringify({ apps, slot: holder }))
      else {
        for (const a of apps) console.log(whoLine(a))
        if (holder && !apps.some((a) => a.holder)) console.log(`slot: held by ${holderPhrase(holder)} (no running app matches it)`)
        console.log(`${apps.length} app(s) running`)
      }
      return 0
    },
  },
  {
    name: 'slot',
    args: '[take <lane> [--note <text>] [--steal <reason>] | give [<lane>]]',
    does: 'the app slot (<data>/logs/slot.json): who holds the app on the port; take it for a lane, give it back; every driving move checks it',
    verdict: 'take and give read the file back and exit 2 unless it says what was written; take exits 9 naming the holder while another lane holds it (unless --steal, logged in the history); give exits 9 unless the caller holds it',
    detail: [
      '  node tools/theater.mjs slot                         who holds the app slot, since when, and its last history',
      '  node tools/theater.mjs slot take <lane> [--note <text>] [--steal <reason>]',
      '                                                      take it for <lane> (or --lane, or $env:THEATER_LANE), on the',
      '                                                      app on the dev port (its host PID and start kept: it frees itself',
      '                                                      when that app exits); refuses while another lane holds it',
      '  node tools/theater.mjs slot give [<lane>]           give it back (only the holder)',
      '  Every move marked `drives` exits 9 naming the holder while another lane holds the slot, and',
      '  warns once when nobody does; the lane comes from --lane or $env:THEATER_LANE.',
    ],
    drill: { needs: 'none', run: async (ctx) => {
      const data = path.join(os.tmpdir(), 'theater-drill-slot')
      const t = (args) => ctx.tool([...args, '--data', data])
      await t(['slot', 'give', 'drill-a'])
      await t(['slot', 'give', 'drill-b'])
      const a = await t(['slot', 'take', 'drill-a', '--note', 'drill', '--no-app'])
      const b = await t(['slot', 'take', 'drill-b', '--no-app'])
      const c = await t(['slot', 'give', 'drill-b'])
      const d = await t(['slot', 'take', 'drill-b', '--steal', 'drill steal', '--no-app'])
      const e = await t(['slot', 'give', 'drill-b'])
      const f = await t(['slot'])
      const ok = a.code === 0 && b.code === 9 && /held by lane drill-a/.test(b.out) && c.code === 9 && d.code === 0 && e.code === 0 && /^free/m.test(f.out) && /steal drill-b from drill-a: drill steal/.test(f.out)
      return { ok, detail: ok ? 'take, refused take, refused give, steal (logged), give, free' : `exits ${[a, b, c, d, e, f].map((x) => x.code).join(' ')}: ${b.last} / ${f.last}` }
    } },
    run: async (ctx, argv) => {
      const file = slotFile(dataOf(ctx))
      const [sub] = argv
      let slot
      try { slot = readSlot(file) } catch (e) { console.log(`FAIL ${e.message}`); return 2 }
      if (!sub) {
        const h = holderOf(slot)
        console.log(h ? `held by ${holderPhrase(h)}` : `free${slot.lane ? ` (lane ${slot.lane} held it on app pid ${slot.pid}, which is gone)` : ''}`)
        for (const x of (slot.history ?? []).slice(-5)) console.log(`  ${x.at}  ${x.what} ${x.lane}${x.from ? ` from ${x.from}` : ''}${x.reason ? `: ${x.reason}` : ''}`)
        console.log(`(${file})`)
        return 0
      }
      if (sub === 'take') {
        const note = takeOpt(argv, 'note')
        const steal = takeOpt(argv, 'steal')
        // --no-app: take without looking up the app on the port (the drill's own file).
        const noApp = takeOpt(argv, 'no-app', { value: false })
        const lane = argv[1] ?? laneOf(argv)
        let app = null
        if (ctx.rig) console.log(`slot on rig ${ctx.rig.name}: taken with no app PID (the rig app frees it when close --rig stops it)`)
        else if (!noApp) {
          const read = readProcesses()
          app = read.error ? null : appOnPort(appsOf(read), ctx.port)
          if (!app) console.log(`WARN no app on CDP port ${ctx.port}: the slot is taken with no app PID`)
        }
        const r = takeSlot(slot, { lane, pid: app?.pid ?? null, start: app?.start ?? null, note, steal })
        if (r.error) { console.log(`FAIL ${r.error}`); return lane ? 9 : 1 }
        writeSlot(file, r.slot)
        const back = holderOf(readSlot(file))
        if (back?.lane !== lane) { console.log(`FAIL ${file} does not read back lane ${lane}`); return 2 }
        console.log(`slot taken: ${holderPhrase(back)}${steal ? ` (stolen: ${steal})` : ''}`)
        return 0
      }
      if (sub === 'give') {
        const lane = argv[1] ?? laneOf(argv)
        const r = giveSlot(slot, lane)
        if (r.error) { console.log(`FAIL ${r.error}`); return 9 }
        writeSlot(file, r.slot)
        if (holderOf(readSlot(file))) { console.log(`FAIL ${file} still names a holder`); return 2 }
        console.log(`slot given back by lane ${lane}`)
        return 0
      }
      console.log('FAIL slot [take <lane> [--note <text>] [--steal <reason>] | give [<lane>]]')
      return 1
    },
  },
]
