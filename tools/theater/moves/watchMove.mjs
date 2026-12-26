// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/watchMove.mjs — `watch`: the PC watcher (tools/pcwatch, a hidden Go program): build it, start
// and stop it, register it at logon, and read what it saw (watchLib.mjs has its files).
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { HEAVY_EXIT, holdHeavy } from '../heavyLib.mjs'
import { takeOpt } from '../toolMoves.mjs'
import { activeAlerts, aliveIn, readable, readLog, watchDir } from '../watchLib.mjs'

const TASK = 'Hindsight PC watcher'
const USAGE = 'watch [status] | log [<minutes>] [--all] | wait [--minutes <n>] | build | start | stop | install | uninstall'
const exeOf = (dir) => path.join(dir, 'pcwatch.exe')
const vbsOf = (dir) => path.join(dir, 'pcwatch-hidden.vbs')
const sh = (script) => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference = 'Stop'; ${script}`], { windowsHide: true, encoding: 'utf8', timeout: 30000 })
const registered = () => sh(`[bool](Get-ScheduledTask -TaskName '${TASK}' -ErrorAction SilentlyContinue)`).stdout?.trim() === 'True'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const until = async (test, ms) => { for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(500)) { const v = test(); if (v) return v } return null }

/** The launcher the scheduled task runs: wscript has no console, and the watcher is a program without one. */
export const vbsText = (exe) => `' Starts the PC watcher (tools/pcwatch) with no window. A second copy exits at once.\r\nCreateObject("WScript.Shell").Run """${exe}""", 0, False\r\n`

/** The command that registers the task (pure): at logon, and every 5 minutes in case it ended. */
export const registerScript = (vbs, task = TASK) => [
  `$a = New-ScheduledTaskAction -Execute "$env:SystemRoot\\System32\\wscript.exe" -Argument '//B //Nologo "${vbs}"'`,
  '$t = @((New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\\$env:USERNAME"), (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)))',
  '$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -Priority 7',
  `Register-ScheduledTask -TaskName '${task}' -Action $a -Trigger $t -Settings $s -Force | Out-Null`,
].join('; ')

async function stop(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const was = aliveIn(dir)
  fs.writeFileSync(path.join(dir, 'stop'), '')
  if (!was) return true
  return !!(await until(() => !fs.existsSync(path.join(dir, 'alive.json')), 15000))
}

async function start(dir) {
  if (!fs.existsSync(exeOf(dir))) { console.log('FAIL the watcher is not built: node tools/theater.mjs watch build'); return 2 }
  fs.rmSync(path.join(dir, 'stop'), { force: true })
  const had = aliveIn(dir)
  if (had) { console.log(`already watching, PID ${had.pid}`); return 0 }
  // Detached so it outlives this command. That is safe here only because the watcher is built without
  // a console (-H=windowsgui) and starts its one child with CREATE_NO_WINDOW.
  spawn(exeOf(dir), [], { detached: true, windowsHide: true, stdio: 'ignore', cwd: dir }).unref()
  const now = await until(() => aliveIn(dir), 15000)
  console.log(now ? `watching, PID ${now.pid}; log: ${dir}` : 'FAIL the watcher did not write a reading in 15 s')
  return now ? 0 : 2
}

function status(dir) {
  const a = aliveIn(dir)
  const task = registered()
  console.log(a ? `watching, PID ${a.pid}, last reading ${Math.round((Date.now() - Date.parse(a.at)) / 1000)} s ago` : `NOT watching${fs.existsSync(path.join(dir, 'stop')) ? ' (stopped: watch start)' : fs.existsSync(exeOf(dir)) ? '' : ' (not built: watch build)'}`)
  console.log(task ? 'starts at logon' : 'not registered to start at logon (watch install)')
  const active = activeAlerts(dir)
  for (const t of active) console.log(`NOW ${t}`)
  if (a && !active.length) console.log('nothing is over its limit')
  return 0
}

export default [
  {
    name: 'watch',
    args: USAGE.replace(/^watch /, ''),
    does: 'the hidden watcher of this PC: every 3 s it logs CPU, memory, video memory, who holds the heavy-job lock and which sessions the load belongs to; it names who is over a limit, stops an app\'s leftover processes, and reports one that has ended but will not go; while nobody is at the PC it keeps the heavy job and the open apps on the fast cores (FRAME-RATE.md section 24)',
    verdict: 'start and stop read the watcher\'s own reading back (exit 2 when it does not follow); wait exits 0 on an alert, 4 when its time is up, 2 when nothing is watching',
    detail: [
      '  node tools/theater.mjs watch                        whether it runs, and what is over a limit now',
      '  node tools/theater.mjs watch log [<minutes>]        the last minutes (5) in plain lines: every event, and',
      '                                                      the load every 15 s by session (--all: every 3 s)',
      '  node tools/theater.mjs watch wait [--minutes <n>]   returns at the next alert, with it: run it in the',
      '                                                      background to be told',
      '  node tools/theater.mjs watch stop | start           stop holds until start, over a logon too',
      '  node tools/theater.mjs watch build                  builds it from this checkout and restarts it if it ran',
      '  node tools/theater.mjs watch install | uninstall    registers it to start at logon, or takes that away',
      '      While something is over a limit, every other move prints it first (WATCHER ...).',
    ],
    drill: { needs: 'none', run: async (ctx) => {
      const r = await ctx.tool(['watch', 'status'], { timeoutMs: 40000 })
      return { ok: r.code === 0 && /watching/.test(r.out), detail: r.out.trim().split('\n')[0] }
    } },
    run: async (ctx, argv) => {
      if (process.platform !== 'win32') { console.log('FAIL the watcher runs on Windows only'); return 2 }
      const dir = watchDir()
      const verb = argv.shift() ?? 'status'
      if (verb === 'status') return status(dir)
      if (verb === 'log') {
        const all = takeOpt(argv, 'all', { value: false })
        const minutes = Number(argv[0] ?? 5)
        if (!(minutes > 0)) { console.log(`FAIL usage: ${USAGE}`); return 1 }
        const lines = readLog(dir, minutes)
        for (const l of all ? lines : readable(lines)) console.log(l.line)
        if (!lines.length) console.log(`no lines in the last ${minutes} minute(s)${aliveIn(dir) ? '' : ': nothing is watching (watch start)'}`)
        return 0
      }
      if (verb === 'wait') {
        const minutes = Number(takeOpt(argv, 'minutes') ?? 24 * 60)
        const t0 = Date.now()
        while (Date.now() - t0 < minutes * 60000) {
          if (!aliveIn(dir)) { console.log('FAIL nothing is watching: node tools/theater.mjs watch start'); return 2 }
          const hit = readLog(dir, (Date.now() - t0) / 60000 + 0.02).filter((l) => l.text.startsWith('ALERT'))
          if (hit.length) { for (const l of hit) console.log(l.line); return 0 }
          await sleep(3000)
        }
        console.log(`no alert in ${minutes} minute(s)`)
        return 4
      }
      if (verb === 'start') return start(dir)
      if (verb === 'stop') {
        const ok = await stop(dir)
        console.log(ok ? 'stopped; it stays stopped until: node tools/theater.mjs watch start' : 'FAIL it still writes readings 15 s after it was asked to stop')
        return ok ? 0 : 2
      }
      if (verb === 'build') {
        const got = await holdHeavy({ what: 'watch build', dir: ctx.repoRoot, gpu: false })
        if (!got.ok) { console.log(`FAIL ${got.line}`); return HEAVY_EXIT }
        fs.mkdirSync(dir, { recursive: true })
        const fresh = `${exeOf(dir)}.new`
        const r = spawnSync('go', ['build', '-trimpath', '-ldflags', '-s -w -H=windowsgui', '-o', fresh, './tools/pcwatch'], { cwd: ctx.repoRoot, windowsHide: true, encoding: 'utf8', env: { ...process.env, GOMAXPROCS: '4' } })
        if (r.status !== 0) { console.log(`FAIL go build: ${(r.stderr || r.error?.message || '').trim()}`); return 2 }
        const ran = !!aliveIn(dir)
        if (ran && !(await stop(dir))) { console.log('FAIL the running watcher did not stop; the old build stays'); return 2 }
        fs.renameSync(fresh, exeOf(dir))
        console.log(`built ${exeOf(dir)}`)
        return ran ? start(dir) : 0
      }
      if (verb === 'install') {
        if (!fs.existsSync(exeOf(dir))) { console.log('FAIL the watcher is not built: node tools/theater.mjs watch build'); return 2 }
        fs.writeFileSync(vbsOf(dir), vbsText(exeOf(dir)))
        const r = sh(registerScript(vbsOf(dir)))
        if (r.status !== 0 || !registered()) { console.log(`FAIL the task was not registered: ${(r.stderr ?? '').trim()}`); return 2 }
        console.log(`registered: "${TASK}" starts it at logon; watch uninstall takes it away`)
        return start(dir)
      }
      if (verb === 'uninstall') {
        if (registered()) sh(`Unregister-ScheduledTask -TaskName '${TASK}' -Confirm:$false`)
        const left = registered()
        const ok = await stop(dir)
        console.log(left ? 'FAIL the task is still registered' : ok ? 'the task is gone and the watcher stopped; its log stays' : 'FAIL the task is gone, but the watcher still runs')
        return left || !ok ? 2 : 0
      }
      console.log(`FAIL usage: ${USAGE}`)
      return 1
    },
  },
]
