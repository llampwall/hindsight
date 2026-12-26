// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// moves/look.mjs — the theater tool's LOOK: framing and reading what is in the 3D view.
// One registry entry per move (tools/theater/registry.mjs has the shape). `legacy: true` entries
// still run from theater.mjs's own dispatch; `detail` is their usage text as the old hand usage
// comment at the top of theater.mjs had it, word for word. `verdict: null` means the move does not
// prove its result yet (help and the drill print `no proof yet`); `drill: null` is a NO CASE.
import fs from 'node:fs'
import path from 'node:path'
import { lookIsPageCrop } from '../../lookLib.mjs'
import { lookDrill, runLookMove } from './lookMove.mjs'

/**
 * compare's case opens nothing (a compare loads a match at High): it plans the first checked-in key
 * with --match, --at and --follow and checks each override replaced the key's own moment while the
 * game frame stays the key's.
 */
async function compareDrill(ctx) {
  const lib = await import('../../compareLib.mjs')
  const index = lib.loadReferenceIndex(fs.readFileSync(path.join(ctx.repoRoot, 'docs', 'references.json'), 'utf8'))
  const key = lib.listKeys(index)[0]
  if (!key) return { skip: true, detail: 'the reference index has no key' }
  const plan = lib.planCompare({ rest: [key], matchOpt: 'drill-match', atOpt: '1:02', followOpt: 'red:1', index })
  const keyed = lib.resolveReference(index, key)
  const o = plan.ref.ours
  const ok = o.match === 'drill-match' && o.t === 62 && o.follow === 'red:1' && (plan.ref.video ?? plan.ref.image) === (keyed.video ?? keyed.image)
  return { ok, detail: `${key}: ${lib.momentLine(plan)}` }
}

export default [
  {
    name: "look",
    with: true,
    drives: true,
    args: "<subject> [--at <s|mm:ss|ledger id>] [--from side|above|behind|front|x,y,z] [--dist <u>] [--lens <n>mm|<n>deg[,...]] [--shooter] [--out <file.jpg>] [--dead-ok] | --places | --objects | ui:<name|selector> --out <file.jpg> | hud:<element> --out <file.jpg>",
    does: "points the free camera at a subject (ledger id, player, plate, weapon, path stretch, shooter, point, points, map object, a match's flag, callout, objective zone, or a two-shot a+b) from a pose with a clear sight",
    verdict: "exit 7 with the named reasons unless, judged after the frame is drawn, the sight is clear both ways, the camera is not inside or against a surface, a floor lies within 15 u below, every subject point is in frame and the subject fills 15 to 85% of the view along its tighter axis (max of width and height shares; a two-shot: the pair's union in that band, each subject in frame and at least 3%; a path at every sample, a plate within 10 u; --lens set on the free camera, read back, restored after; a --lens ladder a,b,c tries every pose at each lens in order and is judged in the chosen one, the lens: chose line names it, read back on the camera, exit 7 when it did not take and exit 6 on a build without the ladder); a dead player is exit 7 without --dead-ok, and with it the framed: line names his drawn body (corpseAt) or, on a page without corpseAt, the death spot; a missing callout or objective is exit 2 naming what there is; the guarantees line names each one held or broken; a ui: crop is exit 7 unless the element is shown (checkVisibility), has a size, lies at least half inside the viewport and is its own hit at its center (or, taking no pointer events, its ancestor's or the 3D view's), exit 2 when absent; a hud: crop the same, and exit 7 unless the view is first person on a followed player; a subject kind the build's look does not list (__it3dPlayer.lookSubjects; an older build without the list resolves ledger ids, players, plates, weapons, paths, points and map objects) is exit 6 naming it, and the drill counts that as skipped",
    detail: [
      "  node tools/theater.mjs look <subject> [--at <s|mm:ss|ledger id>] [--from side|above|behind|front|x,y,z] [--dist <u>]",
      "                              [--lens <n>mm|<n>deg[,...]] [--shooter] [--out <file.jpg>] [--dead-ok]",
      "                                                      point the free camera at a subject and PROVE it is in",
      "                                                      the frame: shot/<n> or any ledger id, player:<gamertag|xuid>,",
      "                                                      plate:<p> (his name plate), weapon:<p> (the weapon in his",
      "                                                      hand), path:<p>@<t1>-<t2> (or trail:, his path between two",
      "                                                      film times, s or mm:ss), shooter:shot/<n> (or shot/<n>",
      "                                                      --shooter: the shooter at the shot's time), point:x,y,z,",
      "                                                      points:x,y,z;x,y,z, object:weaponPad[#n], object:flag[#team]",
      "                                                      (a Capture the Flag match's flag where it is at that time:",
      "                                                      on its stand, carried or on the ground, a framed: line says",
      "                                                      which; #team its owner team, absent the first), place:<callout>",
      "                                                      (a map callout's area, inner 75%; look --places lists",
      "                                                      them), capture:<n|role[#n]> (objective zone or marker n,",
      "                                                      served order), or two of them joined by + (a two-shot). --at takes a ledger id too (its",
      "                                                      own time: a shot's is its step ms + offsetMs). --lens sets the free camera's field (mm on a full",
      "                                                      frame, or degrees), read back, restored after the look;",
      "                                                      a comma ladder (35mm,45mm,60mm) tries every pose at each",
      "                                                      lens in order, sets the chosen one and names it.",
      "                                                      Seeks there paused (a ledger event, its shooter or an --at",
      "                                                      id: the first whole film frame at or past its own time,",
      "                                                      printed as an at: line), picks the first pose",
      "                                                      with a clear sight, a floor below and no near cover,",
      "                                                      prints the verdict and the guarantees; exit 7 when off",
      "                                                      screen, too small (< 15% of the view per axis) or occluded:",
      "                                                      its --out picture is then <name>.FAILED.jpg with the reasons",
      "                                                      on it, and nothing is at the asked name. --from above with",
      "                                                      no clear pose (a roof) is tried again with the map over",
      "                                                      the subject hidden (a cut: line), for this look only;",
      "                                                      and for a player: who is dead at that time (it names when",
      "                                                      he died and respawns and the death spot); --dead-ok",
      "                                                      frames his drawn body (corpseAt) on purpose, or his",
      "                                                      death spot on a page without corpseAt; a framed: line says which.",
      "                                                      A subject with no facing of its own (point:, points:,",
      "                                                      place:, a round zone or marker, a flag): --from names world axes, four",
      "                                                      poses 90 deg apart: front = camera on the game +x side,",
      "                                                      side = +y, behind = -x, above = high on -y; --dist <u> is",
      "                                                      tried first and kept when its sight is clear (the size",
      "                                                      band is then not judged, a size: line says so), unless it",
      "                                                      is inside the subject; when either is not kept, one",
      "                                                      overridden: line says what was used and why. A subject",
      "                                                      with a facing (a player, a weapon pad with a placement",
      "                                                      forward, a box zone with a forward) is searched as before:",
      "                                                      --dist is the middle of its distance ladder. The tool's own",
      "                                                      retries of a steep side view are never taken as a --dist",
      "  node tools/theater.mjs look --places                the open match's callouts (the names place: takes)",
      "  node tools/theater.mjs look --objects               the placed objects the page offers (__it3dPlayer.lookObjects):",
      "                                                      object:<kind>#<n> as look takes it, place, facing and what",
      "                                                      a weapon pad holds; exit 7 when none, 6 on an older build",
      "  node tools/theater.mjs look ui:<name|selector> --out <file.jpg>   a crop of one page element: scoreboard,",
      "                                                      row:<player>, plate, followed, timeline, mark:<n>",
      "                                                      or any CSS selector (its first match); exit 7 when it is",
      "                                                      hidden or covered at its center (elementFromPoint), 2 when",
      "                                                      absent (shot <out.jpg> --crop <selector> is the same path);",
      "                                                      on any route (Home, the match list, a match): no match needed",
      "  node tools/theater.mjs look hud:<element> --out <file.jpg>   the same crop of a first-person HUD element (callout,",
      "                                                      grenades, equipment, nametag, pickup, medals, killband,",
      "                                                      combo; with the record corner on: weapon, ammo, corner);",
      "                                                      exit 7 unless the view is 1st on a followed player",
    ],
    // A ui: subject is a page crop (shot --crop's path) on any route: no match and no look hook needed.
    hooksFree: lookIsPageCrop,
    drill: { needs: "match", run: (ctx) => lookDrill(ctx) },
    run: (ctx, argv) => runLookMove(ctx, argv),
  },
  {
    name: "goto",
    drives: true,
    args: "<x> <y> <z> [--look <x> <y> <z>] [--dist <units>] [--subject <subject> [--at <s>] [--out <file.jpg>]]",
    does: "switches to the free camera and jumps it to a pose (Halo coordinates, z up)",
    verdict: "with --subject, look's own verdict on that exact pose, exit 7 with the reasons when it fails; without, nothing is checked, it says so, and shot marks the view UNPROVEN",
    detail: [
      "  node tools/theater.mjs goto <x> <y> <z> [--look <x> <y> <z>] [--dist <units>]   switches to the",
      "                                                      free camera and jumps it (Halo coordinates, z up):",
      "                                                      with --look, AT <x y z> looking at the look point;",
      "                                                      without, <x y z> is the TARGET framed from --dist",
      "                                                      away (default 4), raised by half that, from the",
      "                                                      free camera's current side",
      "  node tools/theater.mjs goto <x> <y> <z> --look <x> <y> <z> --subject <look subject> [--at <s>] [--out <file.jpg>]",
      "                                                      that camera and no other, judged by look's verdict:",
      "                                                      exit 7 when the subject is hidden, off screen or small",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "compare",
    drives: true,
    args: "<key> [outDir] [--match <id>] [--at <s|mm:ss>] [--follow X] [--view V] | --video <path> --t <s> --match <id> --at <s> [--follow X] [--view V] [outDir] | --list",
    does: "writes one labeled side-by-side jpg of a game reference frame and our own 3D view at the matched moment",
    verdict: null,
    detail: [
      "  node tools/theater.mjs compare <key> [outDir]      a visual change is \"seen\" only against real game footage:",
      "                                                      looks up <key> in docs/references.json, reaches that moment",
      "                                                      in our own viewer (open/follow/view/seek, never a hand wait),",
      "                                                      pulls the reference frame with ffmpeg, shoots our own 3D",
      "                                                      view (its own rect, read from the page) and writes one",
      "                                                      labeled side-by-side jpg; prints its path",
      "  node tools/theater.mjs compare <key> --match <id> --at <s> [--follow X] [--view V]",
      "                                                      the key's game frame beside another moment: each override",
      "                                                      replaces the key's own (the key's camera and unsure mark",
      "                                                      drop with a new match or time); one moment: line says",
      "                                                      which match, time, follow and view were used",
      "  node tools/theater.mjs compare --video <path> --t <s> --match <id> --at <s> [--follow X] [--view V] [outDir]",
      "                                                      the same, ad hoc, without a references.json entry",
      "      The match opens at 1080p on the player's own look and Halo files, at the field of view the reference",
      "      names (ours.fov, the game's setting of the capture), else the app's default, and says which.",
      "      When it ends (passed or failed) the settings mode, stored settings and layers it changed are put",
      "      back (a page load and a reopen when the mode changed) and one `kept:` line says what, read back.",
      "      A key's relative video or image path is under the references root: $env:IT3D_REFERENCES_ROOT, else",
      "      <data>\\logs\\references-root.json holding {\"root\": \"<folder>\"}; an absolute path is used as given.",
      "  node tools/theater.mjs compare --list              lists the reference index's keys",
      "",
    ],
    drill: { needs: "none", run: compareDrill },
    legacy: true,
  },
  {
    name: "inspect",
    args: "<x> <y> [...]",
    does: "the surface inspector (Alt+click) at fractions of the 3D view: game material, shader, family, position",
    verdict: null,
    detail: [
      "  node tools/theater.mjs inspect <x> <y> [...]        the surface inspector (Alt+click) at fractions of the",
      "                                                      3D view: game material, shader, family, position",
      "                                                      (opts the probe in: localStorage it3d-surface-probe=1)",
    ],
    drill: null,
    legacy: true,
  },
  {
    name: "pick",
    args: "<x> <y> [--cap 60] [--n 3] [--time 200]",
    does: "what the shown 3D view draws under a page pixel: nearest hits' object, parents, material, textures, uv, userData keys",
    verdict: null,
    detail: [],
    drill: null,
    legacy: true,
  },
]
