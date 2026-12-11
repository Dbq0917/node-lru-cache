import { assert, beforeEach, cleanup, type FakeClock, test } from 'ubqtest'
import { fixedClock } from './fixtures/clock.js'
import { LRUCache } from '../dist/esm/node/index.js'

cleanup(() => {})

let clock: FakeClock
beforeEach(() => {
  clock = fixedClock()
})

test('one caller abort does not fail the others', async () => {
  let calls = 0
  let resolve!: (value: string) => void
  const cache = new LRUCache<string, string>({
    max: 10,
    ttl: 1000,
    fetchMethod: () => {
      calls++
      return new Promise<string>(res => (resolve = res))
    },
  })
  const acs = Array.from({ length: 40 }, () => new AbortController())
  const fetches = acs.map(ac => cache.fetch('hot', { signal: ac.signal }))
  acs[0]!.abort(new Error('client gone'))
  resolve('value')
  const results = await Promise.allSettled(fetches)
  assert.equal(calls, 1, 'origin called once')
  assert.equal(
    results.filter(r => r.status === 'fulfilled').length,
    39,
    'the other callers all get the value',
  )
  assert.equal(
    results.filter(
      r => r.status === 'rejected' && r.reason.message === 'client gone',
    ).length,
    1,
    'only the aborted caller fails',
  )
})

test('new readers join the in-flight fetch', async () => {
  let calls = 0
  let resolve!: (value: string) => void
  const cache = new LRUCache<string, string>({
    max: 10,
    ttl: 1000,
    fetchMethod: () => {
      calls++
      return new Promise<string>(res => (resolve = res))
    },
  })
  const first = cache.fetch('hot')
  const late = Array.from({ length: 100 }, () => cache.fetch('hot'))
  resolve('value')
  assert.equal(await first, 'value')
  assert.deepEqual(await Promise.all(late), Array(100).fill('value'))
  assert.equal(calls, 1, 'late readers do not each call the origin')
})

test('expired values are never returned by fetch', async () => {
  const cache = new LRUCache<string, string>({
    max: 10,
    ttl: 10,
    allowStale: true,
    staleFetchTimeout: 1,
    allowStaleOnFetchRejection: true,
    noDeleteOnFetchRejection: true,
    fetchMethod: async () => {
      throw new Error('origin down')
    },
  })
  cache.set('key', 'old')
  await clock.tick(20)
  await assert.rejects(cache.fetch('key'), { message: 'origin down' })
  assert.equal(
    cache.get('key', { allowStale: true }),
    undefined,
    'the expired value is not served',
  )
  assert.equal(cache.has('key'), false, 'the expired value is removed')
})

test('a pre-aborted caller with stale data only settles itself', async () => {
  const cache = new LRUCache<string, string>({
    max: 10,
    ttl: 1000,
    allowStale: true,
    allowStaleOnFetchAbort: true,
    fetchMethod: () => new Promise<string>(() => {}),
  })
  cache.set('key', 'old')
  const signal = AbortSignal.abort(new Error('already gone'))
  assert.equal(
    await cache.fetch('key', { signal, forceRefresh: true }),
    'old',
  )
})

test('a timed out refresh is not aborted by cache replacement', async () => {
  let resolve!: (value: string) => void
  const cache = new LRUCache<string, string>({
    max: 10,
    ttl: 1000,
    staleFetchTimeout: 10,
    fetchMethod: () => new Promise<string>(res => (resolve = res)),
  })
  cache.set('key', 'old')
  const p = cache.fetch('key', { forceRefresh: true })
  await clock.tick(10)
  assert.equal(await p, 'old')
  cache.set('key', 'new')
  resolve('late')
  for (let i = 0; i < 5; i++) await Promise.resolve()
  assert.equal(cache.get('key'), 'new')
})

test('a caller can join a timed out refresh for its stale value', async () => {
  let resolve!: (value: string) => void
  const cache = new LRUCache<string, string>({
    max: 10,
    ttl: 1000,
    allowStale: true,
    staleFetchTimeout: 10,
    fetchMethod: () => new Promise<string>(res => (resolve = res)),
  })
  cache.set('key', 'old')
  const p = cache.fetch('key', { forceRefresh: true })
  await clock.tick(10)
  assert.equal(await p, 'old')
  await Promise.resolve()
  assert.equal(await cache.fetch('key'), 'old')
  resolve('new')
  for (let i = 0; i < 5; i++) await Promise.resolve()
  assert.equal(cache.get('key'), 'new')
})
