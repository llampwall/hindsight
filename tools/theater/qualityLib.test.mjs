// SPDX-License-Identifier: AGPL-3.0-only. Additional terms: see NOTICE.md.
import test from 'node:test'
import assert from 'node:assert/strict'
import { matchHash, mustReopen, qualityAsk, qualityProof } from './qualityLib.mjs'

const env = {}
const open = (quality) => ({ route: 'match', matchId: 'a', quality })

test('Standard unless asked; a run\'s default beats a move\'s own choice, never --quality', () => {
  assert.deepEqual(qualityAsk({ env }), { want: 'standard', how: 'default' })
  assert.deepEqual(qualityAsk({ prefer: 'high', env }), { want: 'high', how: 'prefer' })
  assert.deepEqual(qualityAsk({ prefer: 'high', env: { THEATER_QUALITY: 'standard' } }), { want: 'standard', how: 'default' })
  assert.deepEqual(qualityAsk({ quality: 'high', env: { THEATER_QUALITY: 'standard' } }), { want: 'high', how: 'asked' })
  assert.match(qualityAsk({ quality: 'ultra', env }).error, /not one of/)
})

test('the address carries it; saved leaves the address alone', () => {
  assert.equal(matchHash('a', 'standard'), '#/matches/a?quality=standard')
  assert.equal(matchHash('a', 'saved'), '#/matches/a')
})

test('an open match is opened again only when a quality was chosen', () => {
  assert.equal(mustReopen(open('standard'), 'a', { want: 'high', how: 'asked' }), true)
  assert.equal(mustReopen(open('standard'), 'a', { want: 'high', how: 'prefer' }), true)
  assert.equal(mustReopen(open('high'), 'a', { want: 'standard', how: 'default' }), false)
  assert.equal(mustReopen(open('high'), 'a', { want: 'high', how: 'asked' }), false)
  assert.equal(mustReopen(open('high'), 'b', { want: 'standard', how: 'asked' }), false)
  // An older build: opening again would not change anything.
  assert.equal(mustReopen(open(undefined), 'a', { want: 'high', how: 'asked' }), false)
})

test('the page proves the quality', () => {
  assert.deepEqual(qualityProof(open('high'), { want: 'high', how: 'asked' }), {})
  assert.deepEqual(qualityProof(open('high'), { want: 'saved', how: 'asked' }), {})
  assert.equal(qualityProof(open('high'), { want: 'standard', how: 'asked' }).code, 7)
  assert.match(qualityProof(open('high'), { want: 'standard', how: 'default' }).note, /open at high/)
  assert.equal(qualityProof(open(undefined), { want: 'standard', how: 'asked' }).code, 6)
  assert.match(qualityProof(open(undefined), { want: 'standard', how: 'default' }).note, /cannot choose/)
})
