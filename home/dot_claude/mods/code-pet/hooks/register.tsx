import { update } from 'claude-code'
import type { CoreEngineInterface, Register, Timer } from 'claude-code'
import type { Pet, PetView, TestLight } from '../types'
import {
  ANIMATE_MS, DAY_MS, HIDDEN_KEY, IDLE_MS, LIGHT_LABEL, MOOD_PHRASE, PET_KEY,
  SLEEP_MS, STAGE_NAME, art, bar, classify, clamp, decay, isPet, moodOf,
  newPet, readPet, stageOf, validName,
} from './pet'

const VIEW = { plugin: 'code-pet', key: 'view' } as const
const CAS_TRIES = 5

let idleTimer: Timer | null = null
let turnTimer: Timer | null = null
let reportedFailure = false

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
    toast = next === prev ? undefined : `${after.name} is now a ${STAGE_NAME[next]}!`
    return { value: after }
  })
  if (stored === undefined) return
  const pet = stored as Pet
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

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'pet',
      description: 'Show or hide the code pet, rename it, or see its stats',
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
        void safe($, () => patchView($, v => ({ ...v, frame: v.frame === 0 ? 1 : 0 })))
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
    const ran = await next(e)
    const result = 'result' in ran ? obj(ran.result) : undefined
    if (ran.deny || result?.interrupted || result?.backgroundTaskId) return ran

    const tool = e.tool
    const shell = tool === 'Bash' || tool === 'PowerShell'
    const edit = tool === 'Edit' || tool === 'Write' || tool === 'NotebookEdit'
    if (!shell && !edit) return ran

    const now = await $.clock.now()
    await safe($, async () => {
      if (shell) {
        const command = e.command
        const { commit, test } = classify(command)
        if (commit || test) {
          const failed = ran.isError === true
          const light: TestLight | undefined = test ? (failed ? 'fail' : 'pass') : undefined
          await mutatePet($, now, p => {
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

    return { text: 'Usage: /pet (show or hide), /pet name <text>, /pet stats' }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const view = await $.state.get(VIEW)
    const v = view.value
    if (e.props.hasSurvey || !v || v.hidden || !v.pet) return next(e)

    const now = await $.clock.now()
    const pet = v.pet
    const stage = stageOf(pet.xp)
    const mood = moodOf(pet, {
      light: v.light,
      isWorking: e.props.isWorking,
      isSleeping: now - v.lastActiveAt >= SLEEP_MS,
    })
    const rows = art(stage, mood, v.frame)
    const artColor = mood === 'happy' ? 'success'
      : mood === 'sleep' || mood === 'hungry' || mood === 'worried' ? 'warning'
      : mood === 'work' ? 'claude' : 'suggestion'
    const lightColor = v.light === 'pass' ? 'success'
      : v.light === 'fail' ? 'error' : 'inactive'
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
