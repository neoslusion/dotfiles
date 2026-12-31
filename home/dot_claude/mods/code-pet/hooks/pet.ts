import type { Pet, PetMood, PetStage, TestLight } from '../types'

export const PET_KEY = 'pet'
export const HIDDEN_KEY = 'pet-hidden'
export const HOUR_MS = 3_600_000
export const DAY_MS = 86_400_000
export const SLEEP_MS = 600_000
export const ANIMATE_MS = 1000
export const IDLE_MS = 60_000

export const STAGE_NAME: Record<PetStage, string> = {
  egg: 'Egg',
  baby: 'Baby',
  kid: 'Kid',
  adult: 'Adult',
  legend: 'Legend',
}

export const MOOD_PHRASE: Record<PetMood, string> = {
  sleep: 'sleepy',
  worried: 'worried',
  hungry: 'hungry',
  work: 'working',
  happy: 'happy',
  calm: 'calm',
}

export const LIGHT_LABEL: Record<TestLight, string> = {
  none: 'no tests yet',
  pass: 'tests pass',
  fail: 'tests fail',
  stale: 'tests out of date',
}

const FACES: Record<PetMood, readonly [string, string]> = {
  sleep: [' -_- ', ' ~_~ '],
  worried: [' >.< ', ' >o< '],
  hungry: [' o_0 ', ' o_O '],
  work: [' o-o ', ' o=O '],
  happy: [' ^_^ ', ' ^o^ '],
  calm: [' o_o ', ' o_O '],
}

export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
export const validName = (name: string) =>
  name.trim().length >= 1 && name.trim().length <= 16 && !/[\u0000-\u001f\u007f]/.test(name)

export function newPet(now: number): Pet {
  return { name: 'Pixel', bornAt: now, updatedAt: now, food: 70, joy: 70, xp: 0 }
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

export function isPet(v: unknown): v is Pet {
  if (v === null || typeof v !== 'object') return false
  const r = v as Record<string, unknown>
  return typeof r.name === 'string' && validName(r.name)
    && isNum(r.bornAt) && r.bornAt >= 0 && isNum(r.updatedAt) && r.updatedAt >= 0
    && isNum(r.food) && r.food >= 0 && r.food <= 100
    && isNum(r.joy) && r.joy >= 0 && r.joy <= 100
    && isNum(r.xp) && r.xp >= 0
}

// Decay from elapsed wall time, keeping fractions so small steps add up.
export function decay(pet: Pet, now: number): Pet {
  if (now < pet.updatedAt) return pet
  const hours = (now - pet.updatedAt) / HOUR_MS
  return {
    ...pet,
    food: clamp(pet.food - hours * 3, 0, 100),
    joy: clamp(pet.joy - hours * 2, 0, 100),
    updatedAt: now,
  }
}

export function readPet(raw: unknown, now: number): Pet {
  return isPet(raw) ? decay(raw, now) : newPet(now)
}

export function stageOf(xp: number): PetStage {
  if (xp < 10) return 'egg'
  if (xp < 60) return 'baby'
  if (xp < 200) return 'kid'
  if (xp < 600) return 'adult'
  return 'legend'
}

export function moodOf(
  pet: Pet,
  context: { light: TestLight; isWorking: boolean; isSleeping: boolean },
): PetMood {
  if (context.isSleeping && !context.isWorking) return 'sleep'
  if (context.light === 'fail') return 'worried'
  if (pet.food < 25) return 'hungry'
  if (context.isWorking) return 'work'
  if (pet.joy >= 60) return 'happy'
  return 'calm'
}

export function bar(value: number): string {
  const filled = Math.round(clamp(value, 0, 100) / 20)
  return `[${'#'.repeat(filled)}${'.'.repeat(5 - filled)}]`
}

export function art(
  stage: PetStage,
  mood: PetMood,
  frame: 0 | 1,
): readonly [string, string, string] {
  const face = FACES[mood][frame]
  switch (stage) {
    case 'egg': return ['   .---.   ', `  /${face}\\  `, "  '-----'  "]
    case 'baby': return ['  /\\___/\\  ', `  |${face}|  `, '  \\_/ \\_/  ']
    case 'kid': return ['   .-^-.   ', ` /(${face})\\ `, '  /_/ \\_\\  ']
    case 'adult': return ['  .-===-.  ', ` <[${face}]> `, '  /|   |\\  ']
    case 'legend': return ['  *=====*  ', ` <(${face})> `, '  /_\\ /_\\  ']
  }
}

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\s|$)/g
const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/
const PY = new Set(['python', 'python3', 'py'])
const JS_PM = new Set(['npm', 'pnpm', 'yarn', 'bun'])

const base = (token: string | undefined) => {
  if (!token) return ''
  const parts = token.split(/[\\/]/)
  return parts[parts.length - 1] ?? ''
}

// Words of each command in the line. Separators inside quotes do not count, so a commit message
// that mentions pytest is not a test run.
function commandsOf(line: string): string[][] {
  const segment = line.replace(HEREDOC, '$3')
  const all: string[][] = []
  let out: string[] = []
  let word = ''
  let quote: '"' | "'" | null = null
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i] ?? ''
    if (quote !== null) {
      if (c === '\\' && quote === '"' && i + 1 < segment.length) { word += segment[++i]; continue }
      if (c === quote) { quote = null; continue }
      word += c
      continue
    }
    if (c === '"' || c === "'") { quote = c; continue }
    const isBreak = /[\r\n;|]/.test(c) || (c === '&' && segment[i + 1] === '&')
    if (isBreak || /\s/.test(c) || c === '&') {
      if (word) { out.push(word); word = '' }
      if (isBreak) { all.push(out); out = [] }
      continue
    }
    word += c
  }
  if (word) out.push(word)
  all.push(out)
  return all
}

function stripPrefixes(tokens: readonly string[]): string[] {
  const t = [...tokens]
  let changed = true
  while (changed) {
    changed = false
    while (t.length) {
      const first = t[0]
      if (first === undefined || (first !== '&' && !ENV_ASSIGN.test(first))) break
      t.shift()
      changed = true
    }
    const head = base(t[0])
    if (head === 'rtk' || (head === 'uv' && base(t[1]) === 'run') || (PY.has(head) && t[1] === '-m')) {
      t.splice(0, head === 'rtk' ? 1 : 2)
      while (t[0] === '--') t.shift()
      changed = true
    }
  }
  return t
}

function isCommit(t: readonly string[]): boolean {
  let i = base(t[0]) === 'rtk' ? 1 : 0
  if (base(t[i]) !== 'git') return false
  i++
  while (i < t.length) {
    const tok = t[i]
    if (tok === undefined) return false
    if (tok === '--') return false
    if (!tok.startsWith('-')) break
    if (['-C', '-c', '--git-dir', '--work-tree', '--namespace'].includes(tok)) i += 2
    else i++
  }
  if (base(t[i]) !== 'commit') return false
  return !t.slice(i).some(tok => tok === '--dry-run' || tok.startsWith('--dry-run='))
}

function isTest(t: readonly string[]): boolean {
  const cmd = base(t[0])
  const a = base(t[1])
  const b = base(t[2])
  if (cmd === 'pytest' || cmd === 'ctest' || cmd === 'robot') return true
  if (cmd === 'cargo' && (a === 'test' || a === 'nextest')) return true
  if (JS_PM.has(cmd) && (a === 'test' || (a === 'run' && b === 'test'))) return true
  if (cmd === 'npx' && (a === 'jest' || a === 'vitest')) return true
  if ((cmd === 'go' || cmd === 'dotnet' || cmd === 'make') && a === 'test') return true
  if (cmd === 'claude' && a === 'plugin' && b === 'test') return true
  return false
}

export function classify(command: string): { commit: boolean; test: boolean } {
  let commit = false
  let test = false
  for (const words of commandsOf(command)) {
    const t = stripPrefixes(words)
    if (!t.length) continue
    if (isCommit(t)) commit = true
    if (isTest(t)) test = true
    if (commit && test) break
  }
  return { commit, test }
}
