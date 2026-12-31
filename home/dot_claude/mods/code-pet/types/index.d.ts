export type PetStage = 'egg' | 'baby' | 'kid' | 'adult' | 'legend'
export type PetMood = 'sleep' | 'worried' | 'hungry' | 'work' | 'happy' | 'calm'
export type TestLight = 'none' | 'pass' | 'fail' | 'stale'
export type Pet = {
  name: string
  bornAt: number
  updatedAt: number
  food: number
  joy: number
  xp: number
  // Added in 0.2.0; a pet saved by an older version has none of these.
  streak?: number
  streakDay?: number
  hue?: number
  snackAt?: number
  patAt?: number
}
export type PetView = {
  pet: Pet | null
  light: TestLight
  hidden: boolean
  frame: 0 | 1
  lastActiveAt: number
}

declare module 'claude-code' {
  interface PluginState {
    'code-pet': {
      view: PetView
    }
  }
}
