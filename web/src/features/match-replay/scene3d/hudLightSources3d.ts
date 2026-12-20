// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * hudLightSources3d.ts — the HUD light pass's fixed slots (`hudLight3d`), alone so the frame record
 * (`frameRecord3d`, its `up.<source>` columns) can name them without importing the pass, which itself
 * writes into the record.
 */

/** The HUD's light sources, one slot each. */
// 'wires' (the visor wires, `hudWiresPaint`): pure added light, so its place among the sources does
// not change the sum; last, so the other slots keep their uniforms' numbers.
export const HUD_LIGHT_SOURCES = ['reticle', 'scope', 'killBand', 'shield', 'corner', 'wires'] as const
export type HudLightSource = (typeof HUD_LIGHT_SOURCES)[number]
