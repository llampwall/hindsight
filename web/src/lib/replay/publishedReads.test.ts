// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
// The list the Go contract test checks against the decoder (publishedReads.json) names every field of the
// published channels that publishedDocument.ts types. A field added there and not listed would escape the contract.
import { describe, expect, it } from 'vitest'
import reads from './publishedReads.json'
import source from './publishedDocument.ts?raw'


function fieldsOf(typeName: string): string[] {
  const m = new RegExp(`interface ${typeName} \{([^}]*)\}`).exec(source)
  if (!m) throw new Error(`interface ${typeName} not found in publishedDocument.ts`)
  return [...m[1].matchAll(/^\s*([A-Za-z0-9_]+)\??:/gm)].map((x) => x[1])
}

describe('publishedReads.json', () => {
  const typed: Record<string, string> = {
    damage: 'PublishedDamage',
    gestures: 'PublishedGesture',
    reloads: 'PublishedReload',
    vitals: 'PublishedVital',
  }
  for (const [channel, typeName] of Object.entries(typed)) {
    it(`lists every field of ${typeName} under ${channel}`, () => {
      const listed = (reads.channels as Record<string, string[]>)[channel]
      expect([...fieldsOf(typeName)].sort()).toEqual([...listed].sort())
    })
  }
})
