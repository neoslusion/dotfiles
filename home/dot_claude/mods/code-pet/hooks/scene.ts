// Draws the pet's world into terminal cells. Pure: everything it needs comes in `World`.
// Each cell is an upper half block, so one row holds two square pixels.
import type { PetMood, PetStage, TestLight } from '../types'
import { APPLE, CLOUD, HEART, MOON, PROPS, SPRITES, SUN } from './sprites'
import type { Prop } from './sprites'

export type { Prop } from './sprites'

export const SCENE_ROWS = 7
const H = SCENE_ROWS * 2
const GROUND = H - 1
const CLEAR = -1
const DEFAULT_COLOR = 0x01000000

export type Reaction = { kind: 'eat' | 'cheer' | 'fail' | 'love' | 'evolve'; at: number }
export const REACTION_MS: Record<Reaction['kind'], number> = {
  eat: 3200, cheer: 2600, fail: 2600, love: 2400, evolve: 3600,
}

export type World = {
  columns: number
  stage: PetStage
  mood: PetMood
  light: TestLight
  hue: number
  // 0 to 1: how close an egg is to hatching.
  hatch: number
  flowers: number
  hour: number
  prop: Prop | null
  reaction: Reaction | null
  now: number
}

export type Actor = { x: number; facing: 1 | -1; isWalking: boolean }

const COLORS: Record<string, number> = {
  B: 0x268bd3, W: 0xeee8d5, x: 0x657b83, R: 0xf55350, O: 0xe5a32a, S: 0x93a1a1,
  k: 0x00141a, G: 0x9fc300, C: 0x29a298, P: 0xf7549b, Y: 0xf2c14e, M: 0xf4eeda,
  a: 0x586e75, A: 0x3b5058,
}
const BODIES = [0x2aa198, 0x7d7fdc, 0xe0703a, 0x8fb300, 0xd9539c, 0x3f9be0] as const
const WING = 0xf2a65a

const mix = (a: number, b: number, t: number) => {
  const part = (shift: number) => {
    const x = (a >> shift) & 255
    return Math.round(x + (((b >> shift) & 255) - x) * t) << shift
  }
  return part(16) | part(8) | part(0)
}

function paletteOf(hue: number, stage: PetStage): Record<string, number> {
  const b = BODIES[hue % BODIES.length] ?? BODIES[0]
  return {
    b, l: mix(b, 0xffffff, 0.35), d: mix(b, 0x001419, 0.28), o: mix(b, 0x001419, 0.55),
    y: mix(b, 0xfdf6e3, 0.75), h: 0xf4eeda, s: mix(b, 0xffffff, 0.6), c: 0xffd75f,
    g: stage === 'legend' ? 0xffc83d : WING,
    G: stage === 'legend' ? 0xd98e04 : 0xc9713a,
  }
}

// A stable 0..1 number for a seed: scenery and strolls must not jump between frames.
export function noise(seed: number): number {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

const STROLL_MS = 7000
const SPEED = 0.5
export const widthOf = (stage: PetStage) => SPRITES[stage].rows[0]?.length ?? 0

export function startActor(columns: number, stage: PetStage): Actor {
  return { x: Math.round((columns - widthOf(stage)) / 2), facing: 1, isWalking: false }
}

export function activeReaction(world: Pick<World, 'reaction' | 'now'>): Reaction | null {
  const r = world.reaction
  return r && world.now >= r.at && world.now - r.at < REACTION_MS[r.kind] ? r : null
}

// One step of at most a pixel towards where the pet wants to be.
export function step(actor: Actor, world: World): Actor {
  const width = widthOf(world.stage)
  const max = Math.max(0, world.columns - width - 1)
  const isStill = world.stage === 'egg' || world.mood === 'sleep' || activeReaction(world) !== null
  if (isStill) return { ...actor, x: Math.min(actor.x, max), isWalking: false }
  const goal = world.prop
    ? Math.max(0, Math.floor((max - 9) / 2))
    : Math.round(1 + noise(Math.floor(world.now / STROLL_MS)) * Math.max(0, max - 1))
  const gap = goal - actor.x
  if (Math.abs(gap) < SPEED) {
    return { x: goal, facing: world.prop ? 1 : actor.facing, isWalking: false }
  }
  return { x: Math.min(max, actor.x + Math.sign(gap) * SPEED), facing: gap > 0 ? 1 : -1, isWalking: true }
}

export function paint(world: World, actor: Actor): number[] {
  const { columns: W, stage, mood, now } = world
  const px = new Array<number>(W * H).fill(CLEAR)
  const dot = (x: number, y: number, color: number) => {
    if (x >= 0 && x < W && y >= 0 && y < H) px[y * W + x] = color
  }
  const stamp = (rows: readonly string[], x: number, y: number, colors = COLORS) => {
    rows.forEach((row, dy) => {
      for (let dx = 0; dx < row.length; dx++) {
        const color = colors[row[dx] ?? '.']
        if (color !== undefined) dot(x + dx, y + dy, color)
      }
    })
  }
  const beat = Math.floor(now / 400)

  // Sky: the real time of day, and the tests as weather.
  const isNight = world.hour < 6 || world.hour >= 19
  const isRain = world.light === 'fail'
  if (isNight) {
    for (let i = 0; i < W / 4; i++) {
      const isDim = (beat + i * 3) % 11 < 2
      dot(Math.floor(noise(i + 11) * W), Math.floor(noise(i + 71) * 8), isDim ? 0x3b5058 : 0xa9b7b7)
    }
  }
  if (!isRain) {
    if (isNight) stamp(MOON, W - 7, 1)
    else stamp(SUN, W - 7, 0)
  }
  if (isRain || world.light === 'stale') {
    const drift = Math.floor(now / 900)
    const count = isRain ? 3 : 1
    for (let i = 0; i < count; i++) {
      const lane = W + 10
      stamp(CLOUD, ((drift + Math.floor((i * lane) / count) + (isRain ? 0 : W - 12)) % lane) - 9, i % 2)
    }
    if (isRain) {
      for (let i = 0; i < W / 3; i++) {
        const y = 4 + ((Math.floor(now / 130) + Math.floor(noise(i + 5) * 9)) % 9)
        dot(Math.floor(noise(i + 31) * W), y, 0x268bd3)
      }
    }
  }

  // Ground, with one flower for each day of the commit streak.
  for (let x = 0; x < W; x++) dot(x, GROUND, noise(x + 200) > 0.45 ? 0x5f7a00 : 0x4a6100)
  for (let i = 0; i < Math.min(world.flowers, 12); i++) {
    const x = 1 + ((i * 11 + 4) % (W - 2))
    const petal = [0xf7549b, 0xf2c14e, 0x9ea0f0, 0xeee8d5][i % 4] ?? 0xeee8d5
    dot(x, GROUND - 1, 0x859900)
    dot(x, GROUND - 2, petal)
  }

  // The pet.
  const reaction = activeReaction(world)
  const age = reaction ? now - reaction.at : 0
  const sprite = SPRITES[stage]
  const w = widthOf(stage)
  const rows = [...sprite.rows]
  const isStride = actor.isWalking && Math.floor(now / 200) % 2 === 1
  if (isStride) rows.splice(rows.length - sprite.step.length, sprite.step.length, ...sprite.step)
  const hop = reaction?.kind === 'cheer' || reaction?.kind === 'love'
    ? [0, 1, 2, 1][Math.floor(age / 130) % 4] ?? 0
    : isStride ? 1 : 0
  const shake = (reaction?.kind === 'fail' && age < 900)
    || (stage === 'egg' && now % 4000 < 200 + world.hatch * 1400)
    ? Math.floor(now / 100) % 2 : 0
  const left = Math.round(actor.x) + shake
  // Keeps the head on screen for the tall stages.
  const top = Math.max(0, H - rows.length - 1 - hop) + (stage === 'egg' || rows.length < H - 1 ? 0 : 1)
  const at = (x: number) => (actor.facing === 1 ? left + x : left + w - 1 - x)
  const skin = paletteOf(world.hue, stage)
  // Evolving flashes the silhouette white, faster and faster.
  const isFlash = reaction?.kind === 'evolve' && Math.floor((age / 420) ** 1.6) % 2 === 0 && age < 2600
  const isSleeping = mood === 'sleep'
  // Breathing: asleep, the belly rows sink by a pixel every other beat.
  const sink = isSleeping && Math.floor(now / 1400) % 2 === 1 ? 1 : 0
  rows.forEach((row, y) => {
    if (sink && y === rows.length - 2) return
    const dy = top + y + (sink && y < rows.length - 2 ? 1 : 0)
    for (let x = 0; x < w; x++) {
      const color = skin[row[x] ?? '.']
      if (color !== undefined) dot(at(x), dy, isFlash ? 0xfdf6e3 : color)
    }
  })

  if (!isFlash) {
    const ink = 0x00141a
    const isHappy = reaction?.kind === 'cheer' || reaction?.kind === 'love' || reaction?.kind === 'evolve'
      || (mood === 'happy' && now % 9000 < 1500)
    const isSad = reaction?.kind === 'fail' || mood === 'worried' || mood === 'hungry'
    const isBlink = now % 4300 < 180
    sprite.eyes.forEach(([ex, ey], i) => {
      const y = top + ey + sink
      const inner = i === 0 ? 1 : 0
      if (isSleeping || isBlink) { dot(at(ex), y + 1, ink); dot(at(ex + 1), y + 1, ink); return }
      if (isHappy) {
        dot(at(ex), y, ink); dot(at(ex + 1), y, ink)
        dot(at(ex + (1 - inner)), y + 1, ink)
        return
      }
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) dot(at(ex + dx), y + dy, ink)
      if (isSad) dot(at(ex + (1 - inner)), y, skin.b ?? ink)
      else dot(at(ex + 1), y, 0xffffff)
    })
    const [mx, my] = sprite.mouth
    const isChewing = reaction?.kind === 'eat' && age > 700 && Math.floor(age / 200) % 2 === 0
    if (isChewing || isHappy) { dot(at(mx), top + my + sink, 0xc0304a); dot(at(mx + 1), top + my + sink, 0xc0304a) }
    else dot(at(mx), top + my + sink, skin.o ?? ink)
    // Cheeks.
    if (isHappy || mood === 'happy') {
      const [a, b] = sprite.eyes
      dot(at(a[0] - 1), top + a[1] + 2 + sink, 0xf58a9b)
      dot(at(b[0] + 2), top + b[1] + 2 + sink, 0xf58a9b)
    }
    if (stage === 'egg' && world.hatch >= 0.5) {
      const crack = world.hatch >= 0.8 ? [[3, 2], [4, 3], [5, 2], [6, 3], [7, 2]] : [[5, 1], [4, 2], [5, 3]]
      for (const [cx = 0, cy = 0] of crack) dot(at(cx), top + cy, skin.o ?? ink)
    }
  }

  // What it is doing or feeling, drawn beside or above it.
  const isRoomRight = left + w + 9 <= W
  const side = (size: number) => (isRoomRight ? left + w + 1 : left - size - 1)
  if (reaction?.kind === 'eat') {
    if (age < 2400) {
      const bites = Math.max(0, Math.floor((age - 700) / 420))
      stamp(APPLE.map(r => (isRoomRight ? '.'.repeat(bites) + r.slice(bites) : r.slice(0, 5 - bites))),
        side(5) , Math.min(GROUND - 5, Math.floor(age / 70)))
    }
  } else if (reaction?.kind === 'love') {
    for (let i = 0; i < 3; i++) {
      const rise = Math.floor(age / 220) - i * 2
      if (rise >= 0 && rise < 9) stamp(HEART, side(3) + ((i * 4) % 6) + (rise % 2), 8 - rise)
    }
  } else if (reaction?.kind === 'cheer' || reaction?.kind === 'evolve') {
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2
      const r = ((age / 90 + i * 5) % 14) + 3
      const color = [0xffd75f, 0xf7549b, 0x29a298, 0x9ea0f0][i % 4] ?? 0xffd75f
      const x = Math.round(left + w / 2 + Math.cos(angle) * r * 1.4)
      const y = Math.round(top + 5 + Math.sin(angle) * r * 0.7)
      if (y < GROUND && px[y * W + x] === CLEAR) dot(x, y, color)
    }
  } else if (isSleeping) {
    const z = Math.floor(now / 700) % 4
    for (let i = 0; i < z; i++) {
      const x = side(3) + i * 3
      const y = 6 - i * 3
      for (const [dx, dy] of [[0, 0], [1, 0], [1, 1], [0, 2], [1, 2]] as const) dot(x + dx, y + dy, 0x93a1a1)
    }
  } else if (world.prop === 'think') {
    for (let i = 0; i < 3; i++) {
      const lift = Math.floor(now / 200) % 6 === i ? 1 : 0
      dot(side(8) + i * 3, 5 - lift, 0xeee8d5)
      dot(side(8) + i * 3 + 1, 5 - lift, 0xeee8d5)
    }
  } else if (world.prop && !actor.isWalking) {
    const art = PROPS[world.prop]
    const bob = Math.floor(now / 300) % 2
    const x = side(8) + (world.prop === 'edit' ? bob * 2 : 0)
    const y = GROUND - art.length - (world.prop === 'web' ? 1 + bob : 1)
    stamp(art, x, y)
    // A blinking cursor on the little screen.
    if (world.prop === 'run' && bob) dot(x + 6, y + 4, 0x00141a)
  }
  if (stage === 'legend' && !isFlash) {
    for (let i = 0; i < 5; i++) {
      const life = (Math.floor(now / 160) + i * 7) % 14
      const x = left - 1 + Math.floor(noise(i + Math.floor((now / 160 + i * 7) / 14) * 5) * (w + 2))
      const y = GROUND - 1 - life
      if (y >= 0 && x >= 0 && x < W && px[y * W + x] === CLEAR) dot(x, y, 0xffc83d)
    }
  }
  return px
}

export function cellsOf(px: readonly number[], columns: number): string {
  const words = new Uint32Array(columns * SCENE_ROWS * 3)
  for (let row = 0; row < SCENE_ROWS; row++) {
    for (let x = 0; x < columns; x++) {
      const up = px[row * 2 * columns + x] ?? CLEAR
      const down = px[(row * 2 + 1) * columns + x] ?? CLEAR
      const at = (row * columns + x) * 3
      // A clear pixel shows the terminal's own background, which only a cell's background can do.
      const [glyph, fg, bg] = up !== CLEAR ? [0x2580, up, down]
        : down !== CLEAR ? [0x2584, down, up] : [0x20, CLEAR, CLEAR]
      words[at] = glyph
      words[at + 1] = fg === CLEAR ? DEFAULT_COLOR : fg
      words[at + 2] = bg === CLEAR ? DEFAULT_COLOR : bg
    }
  }
  return new Uint8Array(words.buffer).toBase64()
}
