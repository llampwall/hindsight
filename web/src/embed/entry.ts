// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
/**
 * entry.ts — THE ENTRY OF THE LIBRARY BUILD (`vite.embed.config.ts`).
 *
 * `index.ts` is the surface (and what the tests import); this file adds what only the built
 * module does: it pulls in the stylesheet and points the KTX2 loader at the Basis transcoder
 * files that sit in `assets/` beside the module, wherever the host page serves them from.
 */
import './embed.css'

import { setBasisTranscoderPath } from '@/features/match-replay/scene3d/ktx2Textures3d'

setBasisTranscoderPath(new URL(/* @vite-ignore */ 'assets/', import.meta.url).href)

export * from './index'
