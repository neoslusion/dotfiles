export type CacheReading = { expiresAt: number | null; ttl: '5m' | '1h'; tokens: number | null } | null

declare module 'claude-code' {
  interface PluginState {
    'cache-timer': { reading: CacheReading; now: number }
  }
}
