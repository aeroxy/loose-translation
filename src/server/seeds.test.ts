import assert from 'node:assert/strict'
import {test} from 'node:test'
import {checkThread, titleOf} from '../shared/thread.ts'
import {seeds} from './seeds.ts'

test('every seed passes the same check as a player thread, unchanged', () => {
  for (const [i, seed] of seeds.entries())
    assert.deepEqual(checkThread(seed), {ok: true, value: seed}, `seed ${i}`)
})

test('the library has 30 sentences and 10 scenes', () => {
  assert.equal(seeds.filter(seed => seed.kind === 'sentence').length, 30)
  assert.equal(seeds.filter(seed => seed.kind === 'scene').length, 10)
})

test('no two seeds share a title', () => {
  const titles = seeds.map(titleOf)
  assert.equal(new Set(titles).size, titles.length)
})
