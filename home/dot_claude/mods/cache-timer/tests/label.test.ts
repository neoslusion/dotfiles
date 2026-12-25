import { expect, test } from 'claude-code/testing'

import { cacheLabel } from '../hooks/register'

const MIN = 60 * 1000
const small = { expiresAt: 60 * MIN, ttl: '1h', tokens: 90_000 } as const
const large = { ...small, tokens: 200_000 } as const

test('a chat too small for idle compaction counts down to the cache expiry', () => {
  expect(cacheLabel(null, 0)).toBeNull()
  expect(cacheLabel(small, 13 * MIN)).toEqual({ text: '● cache 47m', color: 'success' })
  expect(cacheLabel(small, 55 * MIN)).toEqual({ text: '● cache 5m', color: 'warning' })
  expect(cacheLabel(small, 61 * MIN)).toEqual({ text: '○ cold', color: 'inactive' })
})

test('a large chat counts down to idle compaction at 54 minutes, then to the expiry', () => {
  expect(cacheLabel(large, 0)).toEqual({ text: '● compact 54m', color: 'success' })
  expect(cacheLabel(large, 53 * MIN)).toEqual({ text: '● compact 1m', color: 'warning' })
  expect(cacheLabel(large, 54 * MIN)).toEqual({ text: '● cache 6m', color: 'warning' })
})

test('a 5-minute cache never counts down to compaction', () => {
  expect(cacheLabel({ ...large, expiresAt: 5 * MIN, ttl: '5m' }, 0)).toEqual({ text: '● cache 5m', color: 'warning' })
})

test('a compacted or cleared chat hides the old countdown', () => {
  expect(cacheLabel({ ...large, tokens: null }, 10 * MIN)).toBeNull()
})

test('a measurement sets the timer and the footer shows it beside the engine modes', async ($, on) => {
  on('clock.now', () => ({ value: 0 }) as never)
  on('session.measure', (_$, e) => ({ changed: (e as { changed: string[] }).changed }) as never)
  await $.session.measure({
    context: { tokens: 250_000, window: 1_000_000, percent: 25 },
    rateLimits: [],
    promptCache: { isWarm: true, expiresAt: 60 * MIN, ttl: '1h' },
    changed: ['promptCache'],
  } as never)

  const ui = await $.ui.mount({
    plugin: 'cache-timer',
    surface: 'terminal',
    component: 'SessionMode',
    props: { modes: ['focus'] },
  })
  expect(await ui.find({ text: /focus/ })).toBeDefined()
  expect(await ui.find({ text: /● compact 54m/ })).toBeDefined()
})
