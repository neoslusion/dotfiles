import { update } from 'claude-code'
import type { CoreEngineInterface, Register, Timer } from 'claude-code'
import type { Pet, PetView, TestLight } from '../types'
import {
  ANIMATE_MS, DAY_MS, HIDDEN_KEY, IDLE_MS, LIGHT_LABEL, MOOD_PHRASE, PET_KEY,
  SLEEP_MS, STAGE_NAME, art, bar, classify, clamp, commitStreak, decay, growthOf, hueOf,
  isPet, lineFor, moodOf, newPet, pat, readPet, snack, stageOf, streakOf, validName,
} from './pet'
import { SCENE_ROWS, activeReaction, cellsOf, paint, startActor, step } from './scene'
import type { Actor, Prop, Reaction, World } from './scene'

const VIEW = { plugin: 'code-pet', key: 'view' } as const
const CAS_TRIES = 5

let idleTimer: Timer | null = null
let turnTimer: Timer | null = null
let reportedFailure = false

// The animation. It is cosmetic and changes many times a second, so it stays out of $.state:
// a reload only puts the pet back in the middle.
const SCENE_KEY = 'scene'
const PANEL_COLUMNS = 34
const MIN_SCENE = 30
const MAX_SCENE = 60
const PROP_MS = 2500
const MISSES = 5
type Site = { requestId: string; columns: number; isWorking: boolean; misses: number }
let site: Site | null = null
let frameTimer: Timer | null = null
let latest: PetView | null = null
let actor: Actor | null = null
let reaction: Reaction | null = null
let tool: { prop: Prop; at: number; pending: number } = { prop: 'think', at: 0, pending: 0 }
let drawnLine = ''

const PROP_OF: Record<string, Prop> = {
  Read: 'read', Grep: 'read', Glob: 'read', Edit: 'edit', Write: 'edit', NotebookEdit: 'edit',
  Bash: 'run', PowerShell: 'run', WebFetch: 'web', WebSearch: 'web',
}

const moodNow = (v: PetView, pet: Pet, isWorking: boolean, now: number) =>
  moodOf(pet, { light: v.light, isWorking, isSleeping: now - v.lastActiveAt >= SLEEP_MS })

function worldOf(v: PetView, pet: Pet, at: Site, now: number): World {
  const stage = stageOf(pet.xp)
  const isUsing = tool.pending > 0 || now - tool.at < PROP_MS
  return {
    columns: at.columns,
    stage,
    mood: moodNow(v, pet, at.isWorking, now),
    light: v.light,
    hue: hueOf(pet),
    hatch: stage === 'egg' ? growthOf(pet.xp) : 0,
    flowers: streakOf(pet, now),
    hour: new Date(now).getHours(),
    prop: !at.isWorking || stage === 'egg' ? null : isUsing ? tool.prop : 'think',
    reaction,
    now,
  }
}

function sayingOf(world: World): string {
  const key = activeReaction(world)?.kind
    ?? (world.stage === 'egg' ? 'egg' : world.mood === 'worried' || world.mood === 'hungry' ? world.mood
      : world.prop ?? world.mood)
  return lineFor(key, Math.floor(world.now / 20_000))
}

// Lively while something happens, slower when nobody is around, barely moving when asleep.
function frameDelay(world: World, v: PetView): number {
  if (activeReaction(world) || world.prop) return 120
  if (world.mood === 'sleep') return 1400
  return world.now - v.lastActiveAt < 60_000 ? 120 : 500
}

function animate($: CoreEngineInterface, delay: number): void {
  if (frameTimer) return
  frameTimer = $.clock.after(delay, () => {
    frameTimer = null
    void frame($).catch(err => {
      site = null
      $.ui.log(`code-pet: animation stopped: ${err instanceof Error ? err.message : String(err)}`)
    })
  })
}

async function frame($: CoreEngineInterface): Promise<void> {
  const at = site
  if (!at || !latest?.pet) return
  const now = await $.clock.now()
  const world = worldOf(latest, latest.pet, at, now)
  actor = step(actor ?? startActor(at.columns, world.stage), world)
  const { deny } = await $.ui.blit({
    requestId: at.requestId, key: SCENE_KEY, columns: at.columns, rows: SCENE_ROWS,
    cells: cellsOf(paint(world, actor), at.columns),
  })
  // Refused while the drawing is not on screen yet, or no longer is. Retry a little, then stop:
  // the next drawing starts the animation again.
  if (deny !== undefined) {
    at.misses++
    if (at.misses < MISSES) animate($, 500)
    else if (site === at) site = null
    return
  }
  at.misses = 0
  if (sayingOf(world) !== drawnLine) $.ui.invalidate('ui.render')
  animate($, frameDelay(world, latest))
}

const react = (kind: Reaction['kind'], at: number) => { reaction = { kind, at } }

const emptyView = (now: number): PetView => ({
  pet: null, light: 'none', hidden: false, frame: 0, lastActiveAt: now,
})

const obj = (v: unknown): Record<string, unknown> | undefined =>
  v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : undefined

// Report a storage failure once; callers still return the tool's or turn's result.
async function safe($: CoreEngineInterface, task: () => Promise<void>): Promise<void> {
  try {
    await task()
  } catch (err) {
    if (!reportedFailure) {
      reportedFailure = true
      $.ui.log(`code-pet: storage error: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

async function cas(
  $: CoreEngineInterface,
  key: string,
  change: (raw: unknown) => { value: unknown } | null,
): Promise<unknown | undefined> {
  for (let attempt = 0; attempt < CAS_TRIES; attempt++) {
    const { value, version } = await $.store.get(key, { isVersioned: true })
    const next = change(value)
    if (next === null) return undefined
    const res = await $.store.set(key, next.value, { ifVersion: version })
    if (res.isSet) return next.value
  }
  throw new Error(`store busy: ${key}`)
}

async function patchView(
  $: CoreEngineInterface,
  change: (view: PetView) => PetView,
  now = 0,
): Promise<void> {
  await update($, VIEW, v => change(v ?? emptyView(now)))
}

async function mutatePet(
  $: CoreEngineInterface,
  now: number,
  change: (pet: Pet) => Pet,
  light?: TestLight,
): Promise<void> {
  let toast: string | undefined
  const stored = await cas($, PET_KEY, raw => {
    const before = readPet(raw, now)
    const oldest = decay(before, now)
    const after = change(oldest)
    if (after === before) return null
    const prev = stageOf(before.xp)
    const next = stageOf(after.xp)
    toast = next === prev ? undefined
      : `${after.name} is now ${next === 'egg' || next === 'adult' ? 'an' : 'a'} ${STAGE_NAME[next]}!`
    return { value: after }
  })
  if (stored === undefined) return
  const pet = stored as Pet
  if (toast) react('evolve', now)
  await patchView($, v => ({
    ...v,
    pet,
    ...(light !== undefined ? { light } : {}),
    lastActiveAt: now,
  }), now)
  if (toast) $.ui.toast(toast)
}

async function refresh($: CoreEngineInterface): Promise<void> {
  const now = await $.clock.now()
  await safe($, async () => {
    const written = await cas($, PET_KEY, raw => {
      const before = readPet(raw, now)
      const after = decay(before, now)
      return after === before ? null : { value: after }
    })
    if (written !== undefined) {
      await patchView($, v => ({ ...v, pet: written as Pet }), now)
    } else {
      const view = await $.state.get(VIEW)
      if (view.value?.pet === null || view.value === undefined) {
        const raw = await $.store.get(PET_KEY)
        await patchView($, v => ({ ...v, pet: readPet(raw, now) }), now)
      }
    }
  })
}

async function care($: CoreEngineInterface, kind: 'feed' | 'pat'): Promise<string> {
  const now = await $.clock.now()
  let text = 'Pet unavailable.'
  await safe($, async () => {
    const give = kind === 'feed' ? snack : pat
    react(kind === 'feed' ? 'eat' : 'love', now)
    let didCount = false
    await mutatePet($, now, p => {
      const after = give(p, now)
      didCount = after !== p
      return after
    })
    // An early repeat still gets the animation, just no points; wake it either way.
    await patchView($, v => ({ ...v, lastActiveAt: now }), now)
    text = kind === 'feed'
      ? didCount ? 'Yum! Food +15.' : 'Still full. Snacks count every 30 minutes.'
      : didCount ? 'Happy pet! Joy +5.' : 'Purrrr. Pats count every 10 minutes.'
  })
  return text
}

// Seven steps of an eighth block each, so a bar shows small changes.
function meter(value: number, width: number): readonly [string, string] {
  const eighths = Math.round((clamp(value, 0, 100) / 100) * width * 8)
  const full = Math.floor(eighths / 8)
  const part = ' \u258f\u258e\u258d\u258c\u258b\u258a\u2589'[eighths % 8] ?? ' '
  const filled = '\u2588'.repeat(full) + (eighths % 8 ? part : '')
  return [filled, ' '.repeat(width - filled.length)]
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'pet',
      description: 'Show or hide the code pet, or: feed, pat, color, name <text>, stats',
    })
    await safe($, async () => {
      const now = await $.clock.now()
      const entry = await $.store.get(PET_KEY, { isVersioned: true })
      const pet = readPet(entry.value, now)
      if (!isPet(entry.value) || pet !== entry.value) {
        await cas($, PET_KEY, raw => {
          const before = readPet(raw, now)
          return isPet(raw) && before === raw ? null : { value: before }
        })
      }
      const hidden = (await $.store.get(HIDDEN_KEY)) === true
      await patchView($, v => ({ ...v, pet, hidden, lastActiveAt: now }), now)
    })
    if (!idleTimer) idleTimer = $.clock.every(IDLE_MS, () => { void refresh($) })
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      if (turnTimer) { turnTimer.cancel(); turnTimer = null }
      const now = await $.clock.now()
      await safe($, () => patchView($, v => ({ ...v, lastActiveAt: now }), now))
      turnTimer = $.clock.every(ANIMATE_MS, () => {
        // Only the plain drawing needs a redraw to move; the scene repaints itself.
        if (!site) void safe($, () => patchView($, v => ({ ...v, frame: v.frame === 0 ? 1 : 0 })))
      })
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      if (turnTimer) { turnTimer.cancel(); turnTimer = null }
      if (!e.isAborted) {
        const now = await $.clock.now()
        await safe($, () => mutatePet($, now, p => ({
          ...p, food: clamp(p.food + 2, 0, 100), xp: p.xp + 1,
        })))
      }
    }
    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const isMain = e.agentId === undefined
    if (isMain) tool = { prop: PROP_OF[e.tool] ?? 'think', at: await $.clock.now(), pending: tool.pending + 1 }
    let ran: Awaited<ReturnType<typeof next>>
    try {
      ran = await next(e)
    } finally {
      if (isMain) tool = { ...tool, pending: Math.max(0, tool.pending - 1) }
    }
    const result = 'result' in ran ? obj(ran.result) : undefined
    if (ran.deny || result?.interrupted || result?.backgroundTaskId) return ran

    const shell = e.tool === 'Bash' || e.tool === 'PowerShell'
    const edit = e.tool === 'Edit' || e.tool === 'Write' || e.tool === 'NotebookEdit'
    if (!shell && !edit) return ran

    const now = await $.clock.now()
    await safe($, async () => {
      if (shell) {
        const command = e.command
        const { commit, test } = classify(command)
        if (commit || test) {
          const failed = ran.isError === true
          const light: TestLight | undefined = test ? (failed ? 'fail' : 'pass') : undefined
          if (test) react(failed ? 'fail' : 'cheer', now)
          else if (!failed) react('eat', now)
          await mutatePet($, now, before => {
            const p = commit && !failed ? commitStreak(before, now) : before
            let { food, joy, xp } = p
            if (commit && !failed) { food = clamp(food + 30, 0, 100); xp += 10 }
            if (test) {
              if (failed) joy = clamp(joy - 5, 0, 100)
              else { joy = clamp(joy + 15, 0, 100); xp += 5 }
            }
            return { ...p, food, joy, xp }
          }, light)
        }
      } else if (!ran.isError) {
        await patchView($, v => ({
          ...v,
          light: v.light === 'none' ? 'none' : 'stale',
        }))
      }
      await patchView($, v => ({ ...v, lastActiveAt: now }), now)
    })
    return ran
  })

  on('command.run', { command: 'pet' }, async ($, e) => {
    const args = e.args.trim()
    const now = await $.clock.now()

    if (args === '') {
      let hidden = false
      await safe($, async () => {
        const value = await cas($, HIDDEN_KEY, raw => ({ value: raw !== true }))
        hidden = value === true
        await patchView($, v => ({ ...v, hidden, lastActiveAt: now }), now)
      })
      return { text: hidden ? 'Pet hidden.' : 'Pet shown.' }
    }

    if (args === 'stats') {
      let text = 'Pet unavailable.'
      await safe($, async () => {
        const raw = await $.store.get(PET_KEY)
        const pet = readPet(raw, now)
        await cas($, PET_KEY, current => {
          const before = readPet(current, now)
          return before === current && isPet(current) ? null : { value: before }
        })
        await patchView($, v => ({ ...v, pet, lastActiveAt: now }), now)
        text = `${pet.name} | ${STAGE_NAME[stageOf(pet.xp)]} | age ${Math.max(0, Math.floor((now - pet.bornAt) / DAY_MS))}d`
          + ` | xp ${Math.floor(pet.xp)} | food ${Math.round(pet.food)} | joy ${Math.round(pet.joy)}`
          + ` | streak ${streakOf(pet, now)}d`
      })
      return { text }
    }

    if (args === 'feed' || args === 'pat') {
      return { text: await care($, args) }
    }

    if (args === 'color') {
      let text = 'Could not change the color.'
      await safe($, async () => {
        await mutatePet($, now, p => ({ ...p, hue: (hueOf(p) + 1) % 6 }))
        text = 'New color! Run /pet color again for the next one.'
      })
      return { text }
    }

    const match = /^name(?:\s+([\s\S]*))?$/.exec(args)
    if (match) {
      const name = (match[1] ?? '').trim()
      if (!validName(name)) {
        return { text: 'Name must be 1 to 16 characters with no control characters.' }
      }
      let text = 'Could not rename the pet.'
      await safe($, async () => {
        await mutatePet($, now, p => ({ ...p, name }))
        text = `Pet renamed to ${name}.`
      })
      return { text }
    }

    return { text: 'Usage: /pet (show or hide), /pet feed, /pet pat, /pet color, /pet name <text>, /pet stats' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const view = await $.state.get(VIEW)
    const v = view.value
    if (e.surface === 'terminal') { latest = v ?? null; site = null }
    if (e.props.hasSurvey || !v || v.hidden || !v.pet) return next(e)

    const now = await $.clock.now()
    const pet = v.pet
    const stage = stageOf(pet.xp)
    const mood = moodNow(v, pet, e.props.isWorking, now)
    const lightColor = v.light === 'pass' ? 'success'
      : v.light === 'fail' ? 'error' : 'inactive'

    const sceneColumns = Math.min(MAX_SCENE, e.props.bodyColumns - PANEL_COLUMNS)
    if (e.surface === 'terminal' && !e.props.isCollapsed && sceneColumns >= MIN_SCENE
      && e.props.maxRows > SCENE_ROWS + 2) {
      const at = { requestId: e.requestId, columns: sceneColumns, isWorking: e.props.isWorking, misses: 0 }
      const world = worldOf(v, pet, at, now)
      actor ??= startActor(sceneColumns, stage)
      drawnLine = sayingOf(world)
      const streak = streakOf(pet, now)
      const below = await next(e)
      site = at
      animate($, frameDelay(world, v))
      const { Box, Button, Raster, Text } = $.ui.resolve(e)
      const row = (label: string, value: number, color: string) => {
        const [filled, empty] = meter(value, 12)
        return (
          <Text>
            <Text color="inactive">{label}</Text>
            <Text color={color} backgroundColor="userMessageBackground">{filled + empty}</Text>
            <Text color="inactive">{` ${Math.round(value)}`}</Text>
          </Text>
        )
      }
      return (
        <Box flexDirection="column">
          <Box flexDirection="row">
            <Raster key={SCENE_KEY} columns={sceneColumns} rows={SCENE_ROWS}
              cells={cellsOf(paint(world, actor), sceneColumns)} />
            <Box flexDirection="column" paddingLeft={2}>
              <Text>
                <Text bold color="claude">{pet.name}</Text>
                <Text color="inactive">{` ${STAGE_NAME[stage]}, ${MOOD_PHRASE[mood]}`}</Text>
              </Text>
              <Text italic color="suggestion">{`"${drawnLine}"`}</Text>
              {row('Food ', pet.food, pet.food < 25 ? 'error' : 'warning')}
              {row('Joy  ', pet.joy, 'autoAccept')}
              {row('Grow ', growthOf(pet.xp) * 100, 'success')}
              <Text>
                <Text color={lightColor}>{`\u25cf ${LIGHT_LABEL[v.light]}`}</Text>
                {streak > 0 ? <Text color="warning">{`  ${streak}d streak`}</Text> : null}
              </Text>
              <Box flexDirection="row" gap={2}>
                <Button key="feed" plain hotkey="f" onPress={async () => { await care($, 'feed') }}>feed</Button>
                <Button key="pat" plain hotkey="p" onPress={async () => { await care($, 'pat') }}>pat</Button>
              </Box>
            </Box>
          </Box>
          {below}
        </Box>
      )
    }

    const rows = art(stage, mood, v.frame)
    const artColor = mood === 'happy' ? 'success'
      : mood === 'sleep' || mood === 'hungry' || mood === 'worried' ? 'warning'
      : mood === 'work' ? 'claude' : 'suggestion'
    const below = await next(e)
    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        <Box flexDirection="row">
          <Box mono flexDirection="column">
            <Text mono color={artColor}>{rows[0]}</Text>
            <Text mono color={artColor}>{rows[1]}</Text>
            <Text mono color={artColor}>{rows[2]}</Text>
          </Box>
          <Box flexDirection="column" paddingLeft={1}>
            <Text color="claude">{`${pet.name} ${STAGE_NAME[stage]} ${MOOD_PHRASE[mood]}`}</Text>
            <Text>{`Food ${bar(pet.food)} Joy ${bar(pet.joy)}`}</Text>
            <Text color={lightColor}>{LIGHT_LABEL[v.light]}</Text>
          </Box>
        </Box>
        {below}
      </Box>
    )
  })
}
