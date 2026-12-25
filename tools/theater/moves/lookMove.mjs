// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/lookMove.mjs — the `look` move's run and drill case (moves/look.mjs lists it). It points
// the free camera at a subject and proves it is in the frame (`window.__it3dPlayer.look`,
// `cameraLook3d.runLook` and the page's follow-up verdict, `lookSubjects3d`), or exits 7 with the
// reasons. The subject syntax, the times and the verdict's lines are pure (tools/lookLib.mjs).
//
// theater.mjs takes `--at`, `--from`, `--dist`, `--out` and `--dead-ok` off the command line before
// any move runs; they reach this run as `ctx.flags`. `--lens` and `--shooter` stay in `argv`.
import fs from 'node:fs'
import path from 'node:path'

import { awaitPicture, createCdp, fail, writePicture } from '../cdp.mjs'
import { cropTargetOf, hudViewReason, shootCrop } from '../cropLib.mjs'
import { extensionsOf } from '../extend.mjs'
import { clearShots, markedPath, notEvidenceLine, writeMarked } from '../markLib.mjs'
import { aliveRowsJs, drillPlayers, liveMoment, resolvePlayerOnPage } from '../playersLib.mjs'
import { calloutLookPoints, eventLandingFrame, findCallout, guaranteeLine, isSeveral, landingLine, ledgerIdsOf, LOOK_AREA_SHARE, LOOK_LEVEL_DISTS, LOOK_SEVERAL_SAFE, levelRetryOpts, objectLines, parseLensLadder, parseLookAt, parseLookSubject, placeNames, resolveLookSubject, steepReason, subjectKindsLacking, verdictLines } from '../../lookLib.mjs'

const USAGE = 'look <subject> [--at <s|mm:ss|ledger id>] [--from side|above|behind|front|x,y,z] [--dist <u>] [--lens <n>mm|<n>deg[,...]] [--shooter] [--out <file.jpg>] [--dead-ok] | look --places | look --objects'
/** The 3D view's own rect (the largest canvas), CSS px; null when there is none. */
const VIEW_RECT_JS = `(() => { const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0]; if (!c) return null; const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height } })()`

/** The players a subject names that must be alive at the look's time (a path checks its own stretch on the page). */
function livingNames(subject) {
  if (subject.all) return subject.all.flatMap(livingNames)
  for (const k of ['player', 'plate', 'weapon']) if (subject[k] !== undefined) return [subject[k]]
  return []
}

/**
 * runCrop: `look ui:<name|selector> --out <file.jpg>` (and `shot --crop`): the element's crop, or
 * exit 7 naming why it is hidden or covered; exit 2 when nothing matches.
 */
export async function runCrop(ctx, argv, kind, text, out) {
  let target
  try { target = cropTargetOf(kind, text) } catch (e) { fail(1, e.message) }
  if (!out) fail(1, `${kind}:${text} is a crop: give it --out <file.jpg>`)
  const cdp = createCdp({ port: ctx.port, page: ctx.page, cmd: 'look', rest: argv })
  await cdp.connect()
  // A HUD element is the followed player's first-person view's: any other view has none to crop.
  if (target.hud) {
    const why = hudViewReason(await cdp.evaluate('typeof window.__it3dPov === "function" ? window.__it3dPov() : null'))
    if (why) { cdp.close(); console.log(`FAIL crop failed: ${why}`); return 7 }
  }
  const r = await shootCrop(cdp, target, out, { fs, path })
  cdp.close()
  for (const line of r.lines) console.log(line)
  if (r.ok) return 0
  const absent = r.reasons.some((x) => /nothing on the page matches|not found \(|not a CSS selector/.test(x))
  console.log(`FAIL crop failed: ${r.reasons.join('; ')}`)
  return absent ? 2 : 7
}

/** The callout names a subject frames (`place:`), nested two-shots included. */
function placesOf(subject) {
  if (subject.all) return subject.all.flatMap(placesOf)
  return subject.place !== undefined ? [subject.place] : []
}

/** Takes `--<name> <value>` (or a bare `--<name>` when `bare`) out of `words`. */
function take(words, name, bare = false) {
  const i = words.indexOf(`--${name}`)
  if (i < 0) return bare ? false : null
  if (bare) { words.splice(i, 1); return true }
  const v = words[i + 1]
  words.splice(i, 2)
  return v ?? null
}

/** The open match's callouts (`/api/matches/<id>/callouts`, serve_callouts.go): its zones, or exit 2 naming why there are none. */
async function calloutsOf(ctx, evaluate) {
  const matchId = await evaluate('window.__it3dState?.matchId ?? null')
  if (!matchId) fail(2, 'no match open')
  const res = await fetch(`${ctx.server}/api/matches/${matchId}/callouts`, { signal: AbortSignal.timeout(15000) })
  const body = await res.json().catch(() => null)
  if (!res.ok) fail(2, `no callouts for ${matchId}: ${body?.reason ?? body?.error ?? `HTTP ${res.status}`}`)
  return { matchId, zones: body?.zones ?? [] }
}

export async function runLookMove(ctx, argv) {
  const flags = ctx.flags ?? {}
  const words = [...argv]
  // An older picture at the asked name must never pass for this look's, however the look ends.
  if (flags.out) clearShots(flags.out)
  const lensText = take(words, 'lens')
  const shooter = take(words, 'shooter', true)
  // `look --places`: the open match's callouts, the names `place:` takes.
  if (take(words, 'places', true)) {
    const cdp = createCdp({ port: ctx.port, page: ctx.page, cmd: 'look', rest: argv })
    await cdp.connect()
    const { matchId, zones } = await calloutsOf(ctx, cdp.evaluate)
    cdp.close()
    if (zones.length === 0) fail(7, `${matchId}'s map has no named areas`)
    const names = placeNames(zones)
    zones.forEach((z, i) => console.log(`${names[i]}${z.fr ? ` (${z.fr})` : ''}: floor ${Number(z.zBottom).toFixed(2)} to ${Number(z.zTop).toFixed(2)}, ${z.polygon?.length ?? 0} corners`))
    console.log(`${zones.length} places on ${matchId}'s map (look place:<name>)`)
    return 0
  }
  // `look --objects`: the placed objects the page offers (`__it3dPlayer.lookObjects`), the subjects `object:` takes.
  if (take(words, 'objects', true)) {
    const cdp = createCdp({ port: ctx.port, page: ctx.page, cmd: 'look', rest: argv })
    await cdp.connect()
    const matchId = await cdp.evaluate('window.__it3dState?.matchId ?? null')
    if (!matchId) fail(2, 'no match open')
    const rows = await cdp.evaluate('typeof window.__it3dPlayer?.lookObjects === "function" ? window.__it3dPlayer.lookObjects() : null')
    cdp.close()
    if (rows === null) fail(6, 'this build has no __it3dPlayer.lookObjects; package a current build')
    const { lines, code } = objectLines(rows, matchId)
    for (const l of lines) console.log(l)
    return code
  }
  let parsed
  try { parsed = parseLookSubject(words.join(' ')) } catch (e) { fail(1, `${USAGE}: ${e.message}`) }
  // A crop of a page element (`ui:`): found, proven shown and uncovered, shot by its rect (cropLib).
  if (parsed.ui !== undefined) return runCrop(ctx, argv, 'ui', parsed.ui, flags.out)
  if (parsed.hud !== undefined) return runCrop(ctx, argv, 'hud', parsed.hud, flags.out)
  if (shooter) {
    if (!/^shot\/\d+$/.test(parsed.ledgerId ?? '')) fail(1, `--shooter takes a shot/<n> subject: ${words.join(' ')}`)
    parsed = { shooterOf: parsed.ledgerId }
  }
  // `--lens a,b,c`: a lens ladder (`parseLensLadder`); one item is a single lens, as before.
  let lens
  let ladder = null
  if (lensText !== null) {
    let got
    try { got = parseLensLadder(lensText) } catch (e) { fail(1, e.message) }
    if (got.length === 1) lens = got[0]
    else { ladder = got; lens = got[0] }
  }
  let atWant = null
  if (flags.at != null) try { atWant = parseLookAt(flags.at) } catch (e) { fail(1, e.message) }

  const cdp = createCdp({ port: ctx.port, page: ctx.page, cmd: 'look', rest: argv })
  await cdp.connect()
  const { evaluate } = cdp
  if (!(await evaluate('!!window.__it3dPlayer'))) {
    const s = await evaluate('window.__it3dState ?? null')
    fail(2, s ? `no match player on the page (state: route ${s.route}${s.match ? `, ${s.match.stage}` : ''}); run: node tools/theater.mjs open <matchId>` : 'this build has no window.__it3dState either; package a current build')
  }
  // The map intro flythrough would take over the look's camera and seek: skip it.
  // A film that plays runs past the frame the look lands on.
  await evaluate('(() => { window.__it3dIntro?.skip(); window.__it3dPlayer.play?.(false); return true })()')
  if (!(await evaluate('typeof window.__it3dPlayer?.look === "function"'))) fail(6, 'this build has no __it3dPlayer.look; package a current build')

  // Ledger ids (the subject's, a shooter's shot, --at's) are read from the open match's ledger.
  const ids = [...ledgerIdsOf(parsed), ...(atWant?.ledgerId ? [atWant.ledgerId] : [])]
  let events = []
  // The film's frame interval (ms): an event's time lands on the first whole frame at or past it
  // (`eventLandingFrame`), since a seek snaps to a frame and a layer draws an event only from there.
  let frameIntervalMs = null
  if (ids.length > 0) {
    const matchId = await evaluate('window.__it3dState?.matchId ?? null')
    if (!matchId) fail(2, 'no match open')
    const body = await (await fetch(`${ctx.server}/api/matches/${matchId}/ledger`, { signal: AbortSignal.timeout(10000) })).json()
    events = body.events ?? []
    frameIntervalMs = body.clock?.frameIntervalMs ?? null
    for (const id of ids) if (!events.some((e) => e.id === id)) fail(2, `no ledger event ${id} in ${matchId} (list them: theater.mjs events ${matchId} kind=...)`)
  }
  let subject
  let shotAt
  let landing
  let landingEvent
  try { ({ subject, at: shotAt, landing, landingEvent } = resolveLookSubject(parsed, events, frameIntervalMs)) } catch (e) { fail(2, e.message) }
  // A callout (`place:`, also inside a two-shot): its area's points from the served callouts.
  const places = placesOf(subject)
  if (places.length > 0) {
    const { zones } = await calloutsOf(ctx, evaluate)
    const one = (s) => {
      if (s.all) return { all: s.all.map(one) }
      if (s.place === undefined) return s
      const z = findCallout(zones, s.place)
      const { points } = calloutLookPoints(z)
      console.log(`place: ${z.en}, floor ${Number(z.zBottom).toFixed(2)}, ${z.polygon.length} corners framed ${LOOK_AREA_SHARE * 100}% in from the edge`)
      return { points }
    }
    try { subject = one(subject) } catch (e) { fail(2, e.message) }
  }

  const opts = {}
  // `goto --subject`: this pose and no other (theater.mjs hands it over).
  if (flags.pose) {
    if (!(await evaluate('typeof window.__it3dPlayer?.viewProof === "function"'))) fail(6, 'this build cannot judge a pose placed by hand; package a current build')
    opts.pose = flags.pose
  }
  if (atWant?.seconds !== undefined) opts.at = atWant.seconds
  else if (atWant?.ledgerId) {
    landingEvent = events.find((e) => e.id === atWant.ledgerId)
    landing = eventLandingFrame(landingEvent, frameIntervalMs)
    opts.at = landing.seconds
  } else if (shotAt !== null) opts.at = shotAt
  if (opts.at !== undefined && atWant?.seconds === undefined && landing) console.log(landingLine(landingEvent, landing))
  if (flags.dist != null) opts.dist = Number(flags.dist)
  if (flags.from != null) opts.from = /,/.test(flags.from) ? flags.from.split(',').map(Number) : flags.from
  if (opts.from && !Array.isArray(opts.from) && !['side', 'above', 'behind', 'front'].includes(opts.from)) fail(1, '--from side|above|behind|front|x,y,z')
  // A ladder goes to the page's search (`searchPose` lenses), which sets the chosen lens itself.
  if (isSeveral(subject) && !opts.pose) opts.safe = LOOK_SEVERAL_SAFE
  if (ladder) opts.lenses = ladder
  else if (lens !== undefined) opts.lens = lens

  // Every player a subject names (player:, plate:, weapon:, path:, inside a two-shot too) is
  // resolved from the match ledger to his xuid (playersLib.mjs: a gamertag or part of one, a team
  // slot red:2, `followed`), never a page control; an unknown or ambiguous name is exit 2.
  const named = new Map()
  const resolveIn = async (s) => {
    if (s.all) { for (const x of s.all) await resolveIn(x); return }
    for (const k of ['player', 'plate', 'weapon', 'path']) {
      if (typeof s[k] !== 'string') continue
      if (!named.has(s[k])) {
        const r = await resolvePlayerOnPage({ evaluate, server: ctx.server, who: s[k] })
        if (r.error) fail(r.code ?? 2, r.error)
        named.set(s[k], r.player.xuid)
      }
      s[k] = named.get(s[k])
    }
  }
  await resolveIn(subject)

  // A player between lives has no body (nor a plate, nor a weapon in hand): the page's subject falls
  // back to where he fell, and a look there frames an empty floor as if it were him. Refuse it
  // unless --dead-ok asks for it.
  const living = livingNames(subject)
  if (living.length > 0 && !flags.deadOk) {
    if (!(await evaluate('typeof window.__it3dPlayer?.lifeAt === "function"'))) fail(6, 'this build has no __it3dPlayer.lifeAt; package a current build (or pass --dead-ok)')
    const atS = opts.at ?? (await evaluate('window.__it3dPlayer.now()?.seconds ?? null'))
    if (typeof atS !== 'number' || !Number.isFinite(atS)) fail(2, 'cannot read the look\'s time')
    for (const who of living) {
      const life = await evaluate(`window.__it3dPlayer.lifeAt(${JSON.stringify(who)}, ${atS * 1000})`)
      if (!life || life.error) fail(2, life?.error ?? 'lifeAt answered nothing')
      if (!life.alive) {
        const s = (ms) => (ms / 1000).toFixed(2)
        const died = life.diedMs === null ? 'before his first spawn' : `died ${s(life.diedMs)}`
        const respawn = life.respawnMs === null ? 'never' : s(life.respawnMs)
        const spot = life.deathPos ? life.deathPos.map((n) => n.toFixed(2)).join(',') : 'none'
        fail(7, `${life.name} is dead at ${atS.toFixed(2)} s (${died}, respawns ${respawn}); death spot ${spot}; pick a time inside a life (or --dead-ok to frame the death spot)`)
      }
    }
  }

  // `--lens`: the free camera's lens set through the FOV setting's path (`__it3dPlayer.setLens`),
  // read back, and restored after the look and its shot, whatever happens between.
  let lensSet = false
  // A look from above under a roof hid the map over its subject (`v.cutAbove`): shown again with the lens.
  let cut = false
  const restoreLens = async () => {
    if (cut) { cut = false; await evaluate('window.__it3dPlayer.uncut()') }
    if (lensSet) { lensSet = false; await evaluate('window.__it3dPlayer.setLens(null)') }
  }
  const failRestored = async (code, why) => { await restoreLens(); fail(code, why) }
  if (lens !== undefined) {
    if (!(await evaluate('typeof window.__it3dPlayer?.setLens === "function"'))) fail(6, 'this build has no __it3dPlayer.setLens; package a current build')
    const got = await evaluate(`window.__it3dPlayer.setLens(${lens})`)
    if (!got || got.error) fail(2, got?.error ?? 'setLens answered nothing')
    lensSet = true
    if (!(Math.abs(got.vfov - lens) <= 0.5)) await failRestored(7, `the lens did not take: asked ${lens.toFixed(1)} deg, the camera draws ${Number(got.vfov).toFixed(1)} deg`)
    // A ladder: the first lens set proves the path; the page's look sets the one it chooses.
    if (ladder) console.log(`lens ladder: ${ladder.map((d) => d.toFixed(1)).join(', ')} deg vertical, tried in that order at every pose (restored after the look)`)
    else console.log(`lens: ${Number(got.vfov).toFixed(1)} deg vertical (read back; restored after the look)`)
  }
  // The page names the subject kinds its look resolves (`__it3dPlayer.lookSubjects`); a build
  // older than the list resolves the first set. A kind the build lacks is refused by name, never
  // sent: an older page would answer it with a wrong frame or a misleading error.
  const canLook = await evaluate('Array.isArray(window.__it3dPlayer?.lookSubjects) ? window.__it3dPlayer.lookSubjects : null')
  const lacking = subjectKindsLacking(subject, canLook)
  if (lacking.length) await failRestored(6, `this build's look has no ${lacking.join(', ')} subject (the build is older than it); package a current build`)
  // A two-shot or a path is probed more than once (the follow-up verdict): a longer wait.
  const lookWith = (o) => evaluate(`window.__it3dPlayer.look(${JSON.stringify(subject)}, ${JSON.stringify(o)})`, 30000)
  let v = await lookWith(opts)
  // The page raises the camera before it moves it nearer or farther: a side view that ended up
  // looking down is tried again at other distances, and fails when none is level.
  const steep = (x) => (x?.ok && !opts.pose ? steepReason(x, opts.from) : null)
  if (steep(v)) {
    const first = v
    const { position: p, target: t } = v.camera
    const dist = Math.hypot(p[0] - t[0], p[1] - t[1], p[2] - t[2])
    // `distRetry`: these distances are the tool's own, not a typed --dist; the page keeps the size
    // band and prints no override line for them (cameraLook3d `lookAsked`).
    for (const k of opts.dist === undefined ? LOOK_LEVEL_DISTS : []) {
      v = await lookWith(levelRetryOpts(opts, dist * k))
      if (v?.ok && !steep(v)) break
    }
    if (!v?.ok || steep(v)) {
      v = await lookWith(opts)
      const why = steep(v) ?? steepReason(first, opts.from)
      if (v && !v.error) { v.ok = false; v.reasons = [...(v.reasons ?? []), why] }
    }
  }
  cut = typeof v?.cutAbove === 'number'
  if (!v || v.error) await failRestored(2, v?.error ?? 'look answered nothing')
  // A ladder's answer names the chosen lens (`v.lens`), drawn on the camera now: read it back.
  if (ladder) {
    if (typeof v.lens !== 'number') await failRestored(6, "this build's look has no lens ladder (the build is older than it); package a current build")
    const now = await evaluate('window.__it3dPlayer.lensNow ? window.__it3dPlayer.lensNow() : null')
    if (typeof now !== 'number' || !(Math.abs(now - v.lens) <= 0.5)) await failRestored(7, `the chosen lens did not take: chose ${v.lens.toFixed(1)} deg, the camera draws ${now === null ? "the setting's field" : `${Number(now).toFixed(1)} deg`}`)
    console.log(`lens: chose ${v.lens.toFixed(1)} deg vertical (ladder item ${ladder.findIndex((d) => Math.abs(d - v.lens) < 1e-6) + 1} of ${ladder.length}; read back, restored after the look)`)
  }
  // --dead-ok on a page with no corpseAt (no drawn body to frame): the look framed the death spot,
  // and the framed: line says so, never silent.
  if (flags.deadOk && !v.note && !(canLook ?? []).includes('corpse')) v.note = 'the death spot (this page has no corpseAt, so a dead player is framed where he died)'
  for (const line of verdictLines(v)) console.log(line)
  console.log(guaranteeLine(v))
  let marked = null
  if (flags.out) {
    const rect = await evaluate(VIEW_RECT_JS)
    if (!rect || !rect.width || !rect.height) await failRestored(2, 'no 3D canvas on the page to shoot')
    const pic = await awaitPicture(cdp.send)
    const m = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 90, clip: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, scale: 1 } })
    if (!m.result?.data) await failRestored(3, 'no screenshot (page busy?)')
    const jpg = Buffer.from(m.result.data, 'base64')
    if (!pic.proven) {
      // The draw thread never drew the page's frame: whatever the verdict, the picture is not of this moment.
      await restoreLens()
      cdp.close()
      return writePicture(flags.out, jpg, pic).code
    }
    if (v.ok) {
      fs.mkdirSync(path.dirname(path.resolve(flags.out)), { recursive: true })
      fs.writeFileSync(flags.out, jpg)
      console.log(`shot: ${path.resolve(flags.out)}`)
    } else marked = writeMarked(jpg, flags.out, 'FAILED', v.reasons.join('; ')) // never under the asked name
  }
  await restoreLens()
  cdp.close()
  if (!v.ok) {
    // The one verdict's per-point lines (`poseVerdictDetail`): which point's sight failed, and by what.
    for (const line of v.detail ?? []) console.log(`  point: ${line}`)
    console.log(`FAIL look failed: ${v.reasons.join('; ')}`)
    if (flags.out) console.log(notEvidenceLine(path.resolve(flags.out), marked)) // last, so a cut output still shows it
    return 7
  }
  return 0
}

/**
 * The drill's moment: the time nearest the film's own when two players are alive and were for 3 s,
 * from the match ledger's roster (playersLib.mjs, never a page control): { at, players: [xuids], dead: [xuids] },
 * or { error }.
 */
async function lookPlayers(ctx) {
  const t = await ctx.tool(['eval', 'JSON.stringify(window.__it3dPlayer?.now?.()?.seconds ?? null)'], { timeoutMs: 15000 })
  let at = null
  try { at = JSON.parse((t.out ?? '').trim().split(/\r?\n/).at(-1)) } catch {}
  if (typeof at !== 'number') return { error: `no film time (eval exit ${t.code}: ${t.last})` }
  const got = await drillPlayers(ctx)
  if (got.error) return { error: got.error }
  const xuids = got.players.map((p) => p.xuid)
  const r = await ctx.tool(['eval', `JSON.stringify(${aliveRowsJs(xuids, at - 300, at + 300)})`], { timeoutMs: 20000 })
  let rows = null
  try { rows = JSON.parse((r.out ?? '').trim().split(/\r?\n/).at(-1)) } catch {}
  const m = liveMoment(rows, at)
  if (m) return { ...m, dead: xuids.filter((x) => !new Map(rows).get(m.at).includes(x)) }
  return { error: `no second within 300 s of ${at.toFixed(1)} s has two players alive for 3 s` }
}

/** The aim a verdict's first line names (`camera [..] -> [x, y, z]`), null when absent. */
const targetOf = (out) => {
  const m = /-> \[([-\d., ]+)\]/.exec(out ?? '')
  return m ? m[1].split(',').map(Number) : null
}
const cameraOf = (out) => /camera \[[-\d., ]+\] -> \[[-\d., ]+\]/.exec(out ?? '')?.[0] ?? null

/** How many listed callouts the drill's place step tries before it fails. */
const PLACE_TRIES = 6

/** A step that passes when `r` exited 0, or exited 2 with a line matching `refusal` (a match without the subject must name why). */
const zeroOr = (r, refusal) => ({ ...r, code: r.code === 0 || (r.code === 2 && refusal.test(`${r.out ?? ''}\n${r.last ?? ''}`)) ? 0 : r.code || 7 })

/**
 * The drill's area steps: `look --places` lists the map's callouts and one of its first
 * PLACE_TRIES frames (exit 0; a FAIL names each one's reason); `capture:0` frames the first objective (or names that the match has none).
 * Then each step function a module added to the `drill.look.steps` extension point (extend.mjs)
 * adds its own steps: (ctx, at, { zeroOr }) => [[label, { code, last }], ...].
 */
async function areaSteps(ctx, at) {
  const steps = []
  const list = await ctx.tool(['look', '--places'], { timeoutMs: 30000 })
  const names = list.code === 0 ? (list.out ?? '').split(/\r?\n/).map((l) => /^(.+?)(?: \(.*\))?: floor /.exec(l)?.[1]).filter(Boolean) : []
  if (names.length === 0) steps.push(['places', { code: list.code || 7, last: `look --places: ${list.last}` }])
  else {
    // Up to PLACE_TRIES callouts in list order: an indoor callout (a station, a subway) can have no
    // clear pose framing its whole floor; each one tried is judged by the full verdict, and the
    // failures' own lines are kept so a FAIL says why.
    let framed = null
    const why = []
    const tried = names.slice(0, PLACE_TRIES)
    for (const n of tried) {
      const r = await ctx.tool(['look', `place:${n}`, '--at', at], { timeoutMs: 40000 })
      if (r.code === 0) { framed = n; break }
      why.push(`${n}: exit ${r.code}: ${r.last}`)
    }
    steps.push([`place (${names.length} listed)`, { code: framed ? 0 : 7, last: framed ? `framed ${framed}${why.length ? ` (after ${why.length} that did not)` : ''}` : `none of ${tried.length} framed: ${why.join('; ')}` }])
  }
  steps.push(['capture:0', zeroOr(await ctx.tool(['look', 'capture:0', '--at', at], { timeoutMs: 40000 }), /no objectives/)])
  // `look --objects` lists what `object:` names (an arena map has weapon pads), and its first listed subject frames.
  const objs = await ctx.tool(['look', '--objects'], { timeoutMs: 30000 })
  const firstObj = objs.code === 0 ? /^(object:\S+)/m.exec(objs.out ?? '')?.[1] ?? null : null
  if (!firstObj) steps.push(['objects', { code: objs.code || 7, last: `look --objects: ${objs.last}` }])
  else steps.push([`objects (${firstObj} of ${/^(\d+) objects/m.exec(objs.out ?? '')?.[1] ?? '?'} listed)`, await ctx.tool(['look', firstObj, '--at', at], { timeoutMs: 40000 })])
  for (const more of extensionsOf('drill.look.steps')) steps.push(...(await more(ctx, at, { zeroOr })))
  return steps
}

/**
 * The drill case: on the open (arena) match at the moment lookPlayers finds, `look` at its first player, the same look again (the same pose: determinism), a two-shot with the alive
 * player nearest him, his path over the last 3 s; each must exit 0. Then a forced bad look (a
 * point 500 u under the map) must exit 7.
 */
export async function lookDrill(ctx) {
  const read = await lookPlayers(ctx)
  if (read.error) return { ok: false, detail: `no player read: ${read.error}` }
  const at = Number(read.at).toFixed(2)
  const alive = read.players.map((xuid) => ({ xuid }))
  const a = alive[0]
  const steps = []
  const one = await ctx.tool(['look', `player:${a.xuid}`, '--at', at], { timeoutMs: 40000 })
  steps.push(['player', one])
  const again = await ctx.tool(['look', `player:${a.xuid}`, '--at', at], { timeoutMs: 40000 })
  const same = cameraOf(one.out) !== null && cameraOf(one.out) === cameraOf(again.out)
  steps.push(['player again', { ...again, code: again.code === 0 && !same ? 7 : again.code, last: same ? again.last : `pose drifted: ${cameraOf(one.out)} then ${cameraOf(again.out)}` }])
  // The nearest other alive player, by the chest each one's own look aims at.
  const here = targetOf(one.out)
  const others = []
  for (const p of alive) {
    if (p.xuid === a.xuid || !here) continue
    const r = await ctx.tool(['look', `player:${p.xuid}`, '--at', at], { timeoutMs: 40000 })
    const t = targetOf(r.out)
    if (!t) continue
    const d = Math.hypot(t[0] - here[0], t[1] - here[1], t[2] - here[2])
    others.push({ xuid: p.xuid, d })
  }
  // The map can stand between two players: the three nearest are tried, and one pair must hold.
  let pair = null
  for (const o of others.sort((x, y) => x.d - y.d).slice(0, 3)) {
    pair = [`two-shot (${o.d.toFixed(1)} u apart)`, await ctx.tool(['look', `player:${a.xuid}+player:${o.xuid}`, '--at', at], { timeoutMs: 40000 })]
    if (pair[1].code === 0) break
  }
  if (pair) steps.push(pair)
  else steps.push(['two-shot', { code: 7, last: 'no second alive player' }])
  steps.push(['path', await ctx.tool(['look', `path:${a.xuid}@${(Number(at) - 3).toFixed(2)}-${at}`], { timeoutMs: 40000 })])
  steps.push(['lens 30deg', await ctx.tool(['look', `player:${a.xuid}`, '--at', at, '--lens', '30deg'], { timeoutMs: 40000 })])
  // A ladder: the look names the lens it chose, read back on the camera.
  const lad = await ctx.tool(['look', `player:${a.xuid}`, '--at', at, '--lens', '20deg,60deg'], { timeoutMs: 40000 })
  const chose = /^lens: chose ([\d.]+) deg/m.exec(lad.out ?? '')?.[1] ?? null
  steps.push([`lens ladder 20deg,60deg (chose ${chose ?? 'none named'})`, { ...lad, code: lad.code === 0 && !chose ? 7 : lad.code, last: chose ? lad.last : `no "lens: chose" line (exit ${lad.code}: ${lad.last})` }])
  // The lens is restored after the looks: the next plain look draws the setting's field again.
  const after = await ctx.tool(['eval', 'JSON.stringify(window.__it3dPlayer.lensNow ? window.__it3dPlayer.lensNow() : "no lensNow")'], { timeoutMs: 15000 })
  steps.push(['lens restored', { code: /null/.test(after.out ?? '') ? 0 : 7, last: `lens after the look: ${(after.out ?? '').trim()}` }])
  // Its picture is saved marked, with nothing left at the asked name (an older picture put there first).
  const { default: os } = await import('node:os')
  const badOut = path.join(os.tmpdir(), 'theater-drill-bad-look.jpg')
  const badMarked = markedPath(badOut, 'FAILED')
  fs.writeFileSync(badOut, 'an older picture')
  const bad = await ctx.tool(['look', 'point:0,0,-500', '--at', at, '--out', badOut], { timeoutMs: 40000 })
  const badWhy = bad.code !== 7 ? `exit ${bad.code}: ${bad.last}` : fs.existsSync(badOut) ? 'a picture is at the asked name' : !fs.existsSync(badMarked) ? 'no marked picture' : !/^NOT EVIDENCE: /m.test(bad.out ?? '') ? 'no NOT EVIDENCE line' : null
  steps.push(['underground point (must exit 7, its picture marked)', { ...bad, code: badWhy ? 7 : 0, last: badWhy ?? 'exit 7, marked' }])
  // From above: held, or tried again with the roof hidden, and the whole map is back afterward.
  const above = await ctx.tool(['look', `player:${a.xuid}`, '--at', at, '--from', 'above'], { timeoutMs: 40000 })
  steps.push([`from above${/^cut: /m.test(above.out ?? '') ? ' (roof hidden)' : ''}`, above])
  // By hand: a pose far over the player fails its subject; the bare one leaves a view `shot` marks.
  if (here) {
    const [x, y, z] = here.map((n) => n.toFixed(2))
    const pose = [x, y, String(Number(z) + 60), '--look', x, y, z]
    const hand = await ctx.tool(['goto', ...pose, '--subject', `player:${a.xuid}`, '--at', at], { timeoutMs: 40000 })
    steps.push(['goto --subject from 60 u up (must exit 7)', { ...hand, code: hand.code === 7 ? 0 : 7, last: `exit ${hand.code}: ${hand.last}` }])
    const handOut = path.join(os.tmpdir(), 'theater-drill-hand.jpg')
    await ctx.tool(['goto', ...pose], { timeoutMs: 20000 })
    const shot = await ctx.tool(['shot', handOut], { timeoutMs: 20000 })
    const marked = shot.code === 7 && !fs.existsSync(handOut) && fs.existsSync(markedPath(handOut, 'UNPROVEN'))
    steps.push(['shot after a bare goto (must exit 7, marked)', { ...shot, code: marked ? 0 : 7, last: `exit ${shot.code}: ${shot.last}` }])
    const ui = await ctx.tool(['shot', handOut, '--ui'], { timeoutMs: 20000 })
    steps.push(['shot --ui of the same view', ui])
    const good = await ctx.tool(['look', `player:${a.xuid}`, '--at', at], { timeoutMs: 40000 })
    const after = good.code === 0 ? await ctx.tool(['shot', handOut], { timeoutMs: 20000 }) : good
    steps.push(['shot after a look that held', after])
  }
  steps.push(...(await areaSteps(ctx, at)))
  // A UI crop: the follow control ("Followed player: <name>") is shown on the match page; an absent element is exit 2.
  const ui = await ctx.tool(['look', 'ui:followed', '--out', path.join(os.tmpdir(), 'theater-drill-ui.jpg')], { timeoutMs: 20000 })
  steps.push(['ui:followed crop', { ...ui, code: ui.code === 0 && /^crop: \d+x\d+ px/m.test(ui.out ?? '') ? 0 : ui.code || 7 }])
  const gone = await ctx.tool(['look', 'ui:.it3d-drill-no-such-element', '--out', path.join(os.tmpdir(), 'theater-drill-ui.jpg')], { timeoutMs: 20000 })
  steps.push(['ui: absent element (must exit 2)', { ...gone, code: gone.code === 2 ? 0 : 7, last: `exit ${gone.code}: ${gone.last}` }])
  // A HUD crop: in a followed first-person view the grenade slot crops; in any other view it is refused (exit 7).
  const pov = await ctx.tool(['eval', 'JSON.stringify(typeof window.__it3dPov === "function" ? window.__it3dPov() : null)'], { timeoutMs: 15000 })
  let fp = false
  try {
    let p = JSON.parse((pov.out ?? '').trim().split(/\r?\n/).at(-1))
    if (typeof p === 'string') p = JSON.parse(p)
    fp = p?.camera === '1st' && !!p?.followed
  } catch {}
  const hud = await ctx.tool(['look', 'hud:grenades', '--out', path.join(os.tmpdir(), 'theater-drill-hud.jpg')], { timeoutMs: 20000 })
  if (fp) steps.push(['hud:grenades crop (first person)', { ...hud, code: hud.code === 0 && /^crop: /m.test(hud.out ?? '') ? 0 : hud.code || 7 }])
  else steps.push(['hud:grenades outside first person (must exit 7)', { ...hud, code: hud.code === 7 && /first-person/.test(hud.out ?? '') ? 0 : 7, last: `exit ${hud.code}: ${hud.last}` }])
  // A player dead now: --dead-ok frames his drawn body (or names the death spot when he has none).
  const dead = read.dead[0]
  if (dead) {
    const r = await ctx.tool(['look', `player:${dead}`, '--at', at, '--dead-ok'], { timeoutMs: 40000 })
    const said = /framed: .*(drawn body \(corpseAt\)|death spot|older than corpseAt)/.exec(r.out ?? '')?.[1] ?? null
    steps.push([`dead player (${said ?? 'framed nothing named'})`, { ...r, code: said && r.code === 0 ? 0 : r.code || 7, last: said ? r.last : `no framed: line (exit ${r.code}: ${r.last})` }])
  }
  // A subject kind the build's look does not list (exit 6, "older than it") is a skip named in
  // the detail, never a failure: the build predates that subject, the move refused it by name.
  const older = (r) => r.code === 6 && /older than it/.test(`${r.out ?? ''}${r.last ?? ''}`)
  const skipped = steps.filter(([, r]) => older(r))
  const failed = steps.filter(([, r]) => r.code !== 0 && !older(r))
  const skipNote = skipped.length ? `; skipped (the build is older than these subjects): ${skipped.map(([n]) => n).join(', ')}` : ''
  return {
    ok: failed.length === 0,
    detail: failed.length === 0 ? `at ${at} s: ${steps.filter(([, r]) => !older(r)).map(([n]) => n).join(', ')} all held${skipNote}` : failed.map(([n, r]) => `${n}: exit ${r.code}: ${r.last}`).join(' / ') + skipNote,
  }
}
