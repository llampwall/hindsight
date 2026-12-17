// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * shieldFillShell3d.ts — THE SHIELD'S ALWAYS-ON FILL: the Spartan biped's attachment 2 (bipd
 * ce809021, effe 661d5f3e at fx_root, efge 29e3893e on the shield generator shader a1a016e3) drawn
 * over the body's own meshes (Go `weapons.ShieldEvents.Fill`; docs/research/player-shield-effects.md,
 * "Always-on fill (scanlines)").
 *
 * Its scale A is the biped's function 32 (export 0fe33d37), which has no import, default 1 and no
 * turn-off, so A is 1 on every living Spartan; it has no scale B (1). At A = 1 its terms are edge 5,
 * plasma center 1, plasma edge 10, its own pale cyan colors (all color modes 0, not team colored), a
 * dot-ring noise over a fine line grid tiled 3x at plasma sharpness 25 / 80. Every value comes from
 * the generator through the health pass's code (`showHealthShell`: the scales resolved through the
 * biped's functions, `BodyFx3d.fillAt`), only the shell differs:
 *  - double sided: the generator's "Double sided" flag, set on the material when it is made (side is
 *    part of the program, so it is fixed before the warm-up links it); a generator that is not double
 *    sided is drawn on its front faces (the material's side follows the data at the first show);
 *  - drawn after a cloaking body's camo overlay (`EVENT_SHELL_ORDER`), so it stays on while the player
 *    is cloaked, as the events do. The passes add (blend 9 with alpha 1, `generatorBlend`), so the
 *    order among the fill, the health pass and the events does not change what they draw together.
 *
 * Made with the body (`makeShell`), hidden, in the scene before the warm-up (CLAUDE.md, "Anything new
 * that draws").
 */
import * as THREE from 'three'

import { EVENT_SHELL_ORDER, passMaterial, showHealthShell, type HealthPlay, type HealthShell } from './shieldEventShell3d'
import { shellDouble, shellSources } from './shellSources3d'

/** makeFillShell doubles `root`'s meshes (a Spartan copy, `shellSources3d`) with the fill pass, hidden. */
export function makeFillShell(root: THREE.Object3D): HealthShell {
  const material = passMaterial()
  // efge 29e3893e is double sided (generator +0x04 bit 1; shield_health_gamefiles_test.go).
  material.side = THREE.DoubleSide
  const meshes = shellSources(root).map((src) => shellDouble(src, material))
  for (const m of meshes) m.renderOrder = EVENT_SHELL_ORDER
  return { meshes, material }
}

/** showFillShell draws `play` on the fill pass (hidden for null or a scale A of 0). */
export function showFillShell(shell: HealthShell, play: HealthPlay | null, team: THREE.Color, gameTime: number): void {
  if (play && play.look.gen.doubleSided === false && shell.material.side !== THREE.FrontSide) {
    shell.material.side = THREE.FrontSide
    shell.material.needsUpdate = true
  }
  showHealthShell(shell, play, team, gameTime)
}
