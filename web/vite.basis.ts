// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { Plugin } from 'vite'

const webDir = path.dirname(fileURLToPath(import.meta.url))

// The Basis Universal transcoder that three's KTX2Loader runs in its workers (GPU-compressed map
// textures, src/features/match-replay/scene3d/ktx2Textures3d.ts). It is served by the app, never a
// CDN, under the build's own assets/ folder with fixed names (the loader asks for them by name);
// tools/package.ps1 stages that folder's files into the release. Shared by the app build
// (vite.config.ts) and the library build (vite.embed.config.ts).
const basisDir = path.resolve(webDir, 'node_modules/three/examples/jsm/libs/basis')
const BASIS_FILES = ['basis_transcoder.js', 'basis_transcoder.wasm']

export function basisTranscoder(): Plugin {
  return {
    name: 'it3d-basis-transcoder',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0]
        const file = BASIS_FILES.find((f) => url === `${server.config.base}assets/${f}`)
        if (!file) return next()
        res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript')
        res.end(fs.readFileSync(path.join(basisDir, file)))
      })
    },
    generateBundle() {
      for (const f of BASIS_FILES) {
        this.emitFile({ type: 'asset', fileName: `assets/${f}`, source: fs.readFileSync(path.join(basisDir, f)) })
      }
    },
  }
}
