import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionUsage } from 'claude-code'

import type { CacheReading } from '../types'

// Claude Code summarizes an idle chat of 200k+ tokens about 54 minutes after the
// last request, 6 before the 1-hour cache expires. The engine does not expose
// that moment, so these two figures mirror its behaviour (seen on 2.1.358).
const IDLE_COMPACT_LEAD_MS = 6 * 60 * 1000
const IDLE_COMPACT_MIN_TOKENS = 200_000
const WARN_MS = 10 * 60 * 1000
const TICK_MS = 30 * 1000

const reading = atom({ plugin: 'cache-timer', key: 'reading' } as const, null)
const now = atom({ plugin: 'cache-timer', key: 'now' } as const, 0)

let ticker: { cancel: () => void } | undefined

export function cacheLabel(cache: CacheReading, at: number): { text: string; color: string } | null {
  if (cache === null) return null
  // No chat size: just compacted or cleared, so the old countdown no longer applies.
  if (cache.tokens === null) return null
  const left = (cache.expiresAt ?? 0) - at
  if (left <= 0) return { text: '○ cold', color: 'inactive' }
  const untilCompact = left - IDLE_COMPACT_LEAD_MS
  const compacts = cache.ttl === '1h' && cache.tokens >= IDLE_COMPACT_MIN_TOKENS && untilCompact > 0
  const shown = compacts ? untilCompact : left
  const minutes = Math.max(1, Math.ceil(shown / 60000))
  return { text: `● ${compacts ? 'compact' : 'cache'} ${minutes}m`, color: shown <= WARN_MS ? 'warning' : 'success' }
}

const toReading = ({ context, promptCache }: Pick<SessionUsage, 'context' | 'promptCache'>): CacheReading =>
  promptCache
    ? { expiresAt: promptCache.expiresAt ?? null, ttl: promptCache.ttl, tokens: context.tokens ?? null }
    : null

// Read on every tick too: an idle compaction runs between turns, where no
// session.measure is promised.
async function refresh($: EngineInterface): Promise<void> {
  const fresh = toReading(await $.session.usage())
  const t = await $.clock.now()
  await update($, reading, () => fresh)
  await update($, now, () => t)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await refresh($)
    ticker?.cancel()
    ticker = $.clock.every(TICK_MS, () => void refresh($))
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    const t = await $.clock.now()
    await update($, reading, () => toReading(e))
    await update($, now, () => t)
    return next(e)
  })

  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    const label = cacheLabel(await read($, reading), await read($, now))
    if (!label) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const beneath = await next(e)
    return (
      <Box flexDirection="row">
        {e.props.modes.length > 0 && <Text dimColor>{`${e.props.modes.join(' & ')}  `}</Text>}
        {beneath}
        <Text color={label.color}>{label.text}</Text>
      </Box>
    )
  })
}
