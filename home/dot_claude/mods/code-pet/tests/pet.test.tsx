import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, ToolCallResult } from 'claude-code'
import type { Pet, PetMood, PetStage } from '../types'
import {
  ANIMATE_MS, DAY_MS, HOUR_MS, LIGHT_LABEL, PAT_MS, PET_KEY, SNACK_MS, STAGE_NAME, art, classify,
  commitStreak, decay, isPet, moodOf, newPet, streakOf,
} from '../hooks/pet'
import { SCENE_ROWS, cellsOf, paint, startActor, step, widthOf } from '../hooks/scene'
import type { Reaction, World } from '../hooks/scene'
import { SPRITES } from '../hooks/sprites'

const NOW = 1_700_000_000_000
const STAGES: readonly PetStage[] = ['egg', 'baby', 'kid', 'adult', 'legend']
const MOODS: readonly PetMood[] = ['sleep', 'worried', 'hungry', 'work', 'happy', 'calm']
const XP_FOR: Record<PetStage, number> = { egg: 0, baby: 10, kid: 60, adult: 200, legend: 600 }

type StubResult = ToolCallResult<string>

function setup(
  on: On,
  entries: Readonly<Record<string, unknown>> = {},
  now = NOW,
  add?: (on: On) => void,
  withStore = true,
) {
  const clock = mock.clock(on, { now })
  const calls: { event: string; args: string }[] = []
  let toolResult: StubResult = { result: {} }

  add?.(on)
  if (withStore) mock.store(on, entries)
  on('command.register', () => ({ value: { command: 'pet' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('tool.call', () => toolResult)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('ui.log', (_, e) => { calls.push({ event: 'ui.log', args: e.text }); return { value: undefined } })
  on('ui.toast', (_, e) => { calls.push({ event: 'ui.toast', args: e.text ?? '' }); return { value: undefined } })

  return {
    clock,
    calls,
    setResult: (r: StubResult) => { toolResult = r },
  }
}

const start = ($: Engine) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
const run = ($: Engine, command: string) => $.tool.call({ tool: 'Bash', command })
const ask = ($: Engine, args: string) => $.command.run({
  command: 'pet',
  args,
  origin: { kind: 'plugin', name: 'code-pet' },
  presentation: { isFullscreen: false, columns: 80 },
})
const stats = async ($: Engine) => {
  const line = (await ask($, 'stats')).text ?? ''
  const m = /^(\S+) \| (\w+) \| age (\d+)d \| xp (\d+) \| food (\d+) \| joy (\d+) \| streak (\d+)d$/.exec(line)
  if (!m) throw new Error(`bad stats: ${line}`)
  return {
    name: m[1], stage: m[2], age: Number(m[3]), xp: Number(m[4]),
    food: Number(m[5]), joy: Number(m[6]), streak: Number(m[7]), line,
  }
}

const ABOVE = {
  plugin: 'code-pet',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 20,
    // Too narrow for the scene, so this draws the plain layout. WIDE draws the scene.
    bodyColumns: 60,
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

const mountAbove = ($: Engine, surface: 'terminal' | 'desktop' | 'vscode' | 'mobile' = 'terminal', props = {}) =>
  $.ui.mount({ ...ABOVE, surface, props: { ...ABOVE.props, ...props } })

const textsOf = (ui: Awaited<ReturnType<typeof mountAbove>>) =>
  ui.findAll({ type: 'Text' }).then(list => list.map(t => String(t.text ?? '')))

// --- command classification ---

test('classifies commit and test commands with prefixes and segments', () => {
  const commits = [
    'git commit -m "ship"',
    'git -C repo commit',
    'rtk git commit',
    'FOO=1 & git commit --amend',
    'uv run rtk git -c x=y commit -m hi',
  ]
  const tests = [
    'pytest -q',
    'uv run pytest',
    'rtk pytest',
    'python -m pytest',
    '& pytest',
    'cargo test',
    'cargo nextest run',
    'npm test',
    'npm run test',
    'pnpm test',
    'yarn test',
    'bun run test',
    'npx jest --ci',
    'npx vitest run',
    'go test ./...',
    'ctest --output-on-failure',
    'robot tests/',
    'dotnet test',
    'claude plugin test ./copy',
    'make test',
    'CI=1 & uv run pytest -q && git commit -m done',
  ]
  for (const c of commits) expect(classify(c).commit, c).toBe(true)
  for (const c of tests) expect(classify(c).test, c).toBe(true)
  expect(classify('pytest -q && git commit -m done')).toEqual({ commit: true, test: true })
  expect(classify('git commit\npytest')).toEqual({ commit: true, test: true })
})

test('refuses dry runs, quoted text, and non-commit git subcommands', () => {
  const negatives = [
    'git log --grep commit',
    'git -C x log --grep=commit',
    'echo "git commit"',
    'git commit --dry-run',
    'git -C x commit --dry-run -m hi',
    'git status',
    'npm run build',
    'echo "pytest"',
    'make docs',
    'python -m http.server',
    'cargo build',
    'ls',
  ]
  for (const c of negatives) expect(classify(c), c).toEqual({ commit: false, test: false })
})

test('text inside quotes and heredocs is never a command', () => {
  const commitOnly = [
    'git commit -m "fix: retry; pytest now passes"',
    'git commit -m "fix: retry\npytest -q\nmake test"',
    "git commit -m @'\nfix: retry\npytest | tail\n'@",
    "git commit -F - <<'EOF'\nfix: retry\npytest -q\nEOF",
  ]
  for (const c of commitOnly) expect(classify(c), c).toEqual({ commit: true, test: false })
  expect(classify('cat <<EOF\ngit commit\nEOF\npytest')).toEqual({ commit: false, test: true })
})

// --- decay and store ---

test('decay keeps fractions: many small steps equal one big step', async ($, on) => {
  const stored: Pet = { ...newPet(NOW), updatedAt: NOW }
  let stepped = decay(stored, NOW)
  for (let i = 0; i < 60; i++) stepped = decay(stepped, NOW + (i + 1) * 60_000)
  expect(Math.abs(stepped.food - decay(stored, NOW + HOUR_MS).food) < 1e-9).toBe(true)
  expect(Math.abs(stepped.joy - decay(stored, NOW + HOUR_MS).joy) < 1e-9).toBe(true)

  const { clock } = setup(on, { [PET_KEY]: stored })
  await start($)
  for (let i = 0; i < 600; i++) await clock.advance(60_000)
  const s = await stats($)
  expect(s.food).toBe(40)
  expect(s.joy).toBe(50)
})

test('a clock that moved backwards changes nothing', async ($, on) => {
  const future: Pet = { ...newPet(NOW), updatedAt: NOW + HOUR_MS }
  const { clock } = setup(on, { [PET_KEY]: future })
  await start($)
  await clock.advance(60_000)
  const s = await stats($)
  expect({ food: s.food, joy: s.joy, xp: s.xp }).toEqual({ food: 70, joy: 70, xp: 0 })
  expect(decay(future, NOW)).toBe(future)
})

test('a malformed stored record becomes a new pet', async ($, on) => {
  setup(on, { [PET_KEY]: { name: '', food: 'lots', joy: 500, xp: -1 } })
  await start($)
  expect((await stats($)).line).toBe('Pixel | Egg | age 0d | xp 0 | food 70 | joy 70 | streak 0d')
})

test('commit feeding, stage toast, and turn end reward', async ($, on) => {
  const { calls } = setup(on)
  await start($)
  expect((await stats($)).line).toBe('Pixel | Egg | age 0d | xp 0 | food 70 | joy 70 | streak 0d')

  await run($, 'rtk git -C repo commit -m "ship"')
  expect(await stats($)).toMatchObject({ food: 100, xp: 10, stage: 'Baby' })
  expect(calls.filter(c => c.event === 'ui.toast')).toEqual([
    { event: 'ui.toast', args: 'Pixel is now a Baby!' },
  ])

  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  expect(await stats($)).toMatchObject({ food: 100, xp: 11 })
})

test('pass, fail, then stale, and none stays none', async ($, on) => {
  const { setResult } = setup(on)
  await start($)

  const ui = await mountAbove($)
  expect(await textsOf(ui)).toContain(LIGHT_LABEL.none)
  await $.tool.call({ tool: 'Edit', file_path: 'a.ts', old_string: 'a', new_string: 'b' })
  expect(await textsOf(ui)).toContain(LIGHT_LABEL.none)

  await run($, 'pytest -q')
  expect(await stats($)).toMatchObject({ joy: 85, xp: 5 })
  expect(await textsOf(ui)).toContain(LIGHT_LABEL.pass)

  setResult({ isError: true, result: 'failed' })
  await run($, 'npm test')
  expect(await stats($)).toMatchObject({ joy: 80 })
  expect(await textsOf(ui)).toContain(LIGHT_LABEL.fail)
  expect((await textsOf(ui)).join(' ')).toMatch(/worried/)

  setResult({ result: {} })
  await $.tool.call({ tool: 'Write', file_path: 'a.ts', content: 'b' })
  expect(await textsOf(ui)).toContain(LIGHT_LABEL.stale)
  await run($, 'pytest')
  expect(await textsOf(ui)).toContain(LIGHT_LABEL.pass)
  await $.tool.call({
    tool: 'NotebookEdit', notebook_path: 'a.ipynb', cell_id: 'c1',
    new_source: 'x', edit_mode: 'replace',
  })
  expect(await textsOf(ui)).toContain(LIGHT_LABEL.stale)
  await ui.unmount()
})

test('one command that commits and tests applies both, on Bash and PowerShell', async ($, on) => {
  setup(on)
  await start($)
  await run($, 'pytest -q && rtk git commit -m "done"')
  expect(await stats($)).toMatchObject({ food: 100, joy: 85, xp: 15, stage: 'Baby' })
  const ui = await mountAbove($)
  expect(await textsOf(ui)).toContain(LIGHT_LABEL.pass)
  await $.tool.call({ tool: 'PowerShell', command: '& pytest' })
  expect(await stats($)).toMatchObject({ joy: 100, xp: 20 })
  await ui.unmount()
})

test('interrupted, background and denied calls change nothing', async ($, on) => {
  const { setResult } = setup(on)
  await start($)
  const before = (await stats($)).line
  const outcomes: StubResult[] = [
    { result: { interrupted: true } },
    { result: { backgroundTaskId: 'b1' } },
    { deny: 'not allowed' },
  ]
  for (const outcome of outcomes) {
    setResult(outcome)
    expect(await run($, 'git commit && pytest')).toEqual(outcome)
    expect((await stats($)).line).toBe(before)
    const ui = await mountAbove($)
    expect(await textsOf(ui)).toContain(LIGHT_LABEL.none)
    await ui.unmount()
  }
})

test('subagent turns are ignored', async ($, on) => {
  const { clock } = setup(on)
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1', agentId: 'a1' })
  await $.turn.complete({
    answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', agentId: 'a1', reason: 'answer',
  })
  expect((await stats($)).line).toBe('Pixel | Egg | age 0d | xp 0 | food 70 | joy 70 | streak 0d')
  const ui = await mountAbove($)
  const before = (await textsOf(ui))[1]
  await clock.advance(ANIMATE_MS * 3)
  expect((await textsOf(ui))[1]).toBe(before)
  await ui.unmount()
})

test('the animation timer stops after an aborted turn', async ($, on) => {
  const { clock } = setup(on)
  await start($)
  await $.turn.start({ text: 'hi', turnId: 't1' })
  const ui = await mountAbove($)
  const first = (await textsOf(ui))[1]
  await clock.advance(ANIMATE_MS)
  const second = (await textsOf(ui))[1]
  expect(second).not.toBe(first)

  await $.turn.complete({
    answer: '', durationMs: 1, isAborted: true, turnId: 't1', reason: 'aborted',
  })
  await clock.advance(ANIMATE_MS * 5)
  expect((await textsOf(ui))[1]).toBe(second)
  await ui.unmount()
})

test('a failing store still returns the tool result and logs once', async ($, on) => {
  const { setResult, calls } = setup(on, {}, NOW, inner => {
    inner('store.get', () => { throw new Error('disk gone') })
  }, false)
  setResult({ result: { ok: true } })
  await start($)
  expect(await run($, 'git commit')).toEqual({ result: { ok: true } })
  expect(await $.turn.complete({
    answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer',
  })).toEqual({ text: '' })
  const ui = await mountAbove($)
  expect(await textsOf(ui)).toEqual([])
  expect(calls.filter(c => c.event === 'ui.log')).toHaveLength(1)
  await ui.unmount()
})

// --- drawing ---

test('art has three equal-width ASCII rows per stage, mood and frame', () => {
  for (const stage of STAGES) {
    for (const mood of MOODS) {
      const frames: string[][] = []
      for (const frame of [0, 1] as const) {
        const rows = art(stage, mood, frame)
        expect(rows).toHaveLength(3)
        expect(new Set(rows.map(r => r.length)).size).toBe(1)
        expect(rows[0].length).toBeGreaterThanOrEqual(9)
        expect(rows[0].length).toBeLessThanOrEqual(13)
        for (const row of rows) expect(row).toMatch(/^[\x20-\x7e]+$/)
        frames.push([...rows])
      }
      expect(frames[0]).not.toEqual(frames[1])
    }
    const f0 = art(stage, 'calm', 0)
    const other = STAGES.filter(s => s !== stage).map(s => art(s, 'calm', 0))
    expect(other.every(o => JSON.stringify(o) !== JSON.stringify(f0))).toBe(true)
  }
  const moodFaces = MOODS.map(m => art('egg', m, 0)[1])
  expect(new Set(moodFaces).size).toBe(MOODS.length)
})

for (const stage of STAGES) {
  test(`stage ${stage} draws three rows on every surface`, async ($, on) => {
    setup(on, { [PET_KEY]: { ...newPet(NOW), xp: XP_FOR[stage] } })
    await start($)
    await run($, 'pytest')
    const title = `${newPet(NOW).name} ${STAGE_NAME[stage]} happy`
    for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
      const ui = await mountAbove($, surface)
      const texts = await textsOf(ui)
      expect(texts).toHaveLength(6)
      expect(texts[3]).toBe(title)
      expect(texts[5]).toBe(LIGHT_LABEL.pass)
      expect(new Set(texts.slice(0, 3).map(t => t.length)).size).toBe(1)
      expect((await ui.drawn()).type).toBe('Box')
      await ui.unmount()
    }
  })
}

test('the drawing yields to a survey, a hidden pet, and keeps other rows', async ($, on) => {
  setup(on, {}, NOW, inner => {
    inner('ui.render', { component: 'AbovePrompt' }, ($, e) => {
      const { Text } = $.ui.resolve(e)
      return <Text>ENGINE ROW</Text>
    })
  })
  await start($)

  const survey = await mountAbove($, 'terminal', { hasSurvey: true })
  expect(await textsOf(survey)).toEqual(['ENGINE ROW'])
  await survey.unmount()

  expect((await ask($, '')).text).toBe('Pet hidden.')
  const hidden = await mountAbove($)
  expect(await textsOf(hidden)).toEqual(['ENGINE ROW'])
  await hidden.unmount()

  expect((await ask($, '')).text).toBe('Pet shown.')
  const shown = await mountAbove($)
  expect(await textsOf(shown)).toContain('ENGINE ROW')
  expect(await textsOf(shown)).toContain(LIGHT_LABEL.none)
  await shown.unmount()
})

test('sleep mood appears after ten idle minutes; working overrides it', async ($, on) => {
  const { clock } = setup(on)
  await start($)
  const ui = await mountAbove($)
  await clock.advance(600_000)
  expect((await textsOf(ui)).join(' ')).toMatch(/sleepy/)
  const working = await mountAbove($, 'terminal', { isWorking: true })
  expect((await textsOf(working)).join(' ')).toMatch(/working/)
  await ui.unmount()
  await working.unmount()
})

// --- /pet command ---

test('rename validates length and control characters, and stats and usage are one line', async ($, on) => {
  setup(on)
  await start($)
  expect((await ask($, 'name ' + 'x'.repeat(17))).text)
    .toMatch(/1 to 16 characters/)
  expect((await ask($, 'name Bad\nName')).text)
    .toMatch(/control characters/)
  expect((await ask($, 'name')).text)
    .toMatch(/1 to 16 characters/)
  expect((await ask($, 'name  Mochi  ')).text)
    .toBe('Pet renamed to Mochi.')
  expect((await stats($)).name).toBe('Mochi')

  const line = (await ask($, 'stats')).text ?? ''
  expect(line.split('\n')).toHaveLength(1)
  expect(line).toMatch(/Mochi \| Egg \| age 0d \| xp 0 \| food 70 \| joy 70/)

  const usage = (await ask($, 'dance')).text ?? ''
  expect(usage.split('\n')).toHaveLength(1)
  expect(usage).toMatch(/Usage: \/pet/)

  const ui = await mountAbove($)
  expect(await textsOf(ui)).toContain('Mochi Egg happy')
  await ui.unmount()
})

test('mood priority follows the documented order', () => {
  const base: Pet = { ...newPet(NOW), food: 70, joy: 70 }
  expect(moodOf(base, { light: 'fail', isWorking: false, isSleeping: true })).toBe('sleep')
  expect(moodOf(base, { light: 'fail', isWorking: true, isSleeping: false })).toBe('worried')
  expect(moodOf({ ...base, food: 10 }, { light: 'pass', isWorking: true, isSleeping: false })).toBe('hungry')
  expect(moodOf(base, { light: 'pass', isWorking: true, isSleeping: false })).toBe('work')
  expect(moodOf(base, { light: 'pass', isWorking: false, isSleeping: false })).toBe('happy')
  expect(moodOf({ ...base, joy: 20 }, { light: 'pass', isWorking: false, isSleeping: false })).toBe('calm')
})

// --- the scene ---

const WIDE = { bodyColumns: 100 }
const WORLD: World = {
  columns: 44, stage: 'kid', mood: 'calm', light: 'pass', hue: 0, hatch: 0, flowers: 0,
  hour: 12, prop: null, reaction: null, now: NOW,
}

// Records each repaint; `deny` makes the terminal refuse them.
function recordBlits(on: On) {
  const seen = { cells: [] as string[], deny: undefined as string | undefined }
  on('ui.blit', (_, e) => {
    if ('cells' in e) seen.cells.push(e.cells)
    return { value: seen.deny === undefined ? {} : { deny: seen.deny } }
  })
  return seen
}

test('sprites are rectangles of known pixels and fit the scene', () => {
  for (const stage of STAGES) {
    const { rows, step: feet } = SPRITES[stage]
    expect(new Set([...rows, ...feet].map(r => r.length)).size, stage).toBe(1)
    expect(rows.length).toBeLessThan(SCENE_ROWS * 2)
    for (const row of [...rows, ...feet]) expect(row).toMatch(/^[.obldyhgGsc]+$/)
  }
})

test('every stage, mood, light and reaction paints a full grid of valid colors', () => {
  const kinds: (Reaction['kind'] | null)[] = [null, 'eat', 'cheer', 'fail', 'love', 'evolve']
  for (const stage of STAGES) {
    for (const mood of MOODS) {
      for (const kind of kinds) {
        for (const columns of [30, 60]) {
          for (const hour of [3, 12]) {
            const world: World = {
              ...WORLD, columns, stage, mood, hour, light: kind === 'fail' ? 'fail' : 'stale', flowers: 40,
              prop: mood === 'work' ? 'run' : null, reaction: kind && { kind, at: NOW - 1000 },
            }
            const px = paint(world, startActor(columns, stage))
            expect(px).toHaveLength(columns * SCENE_ROWS * 2)
            expect(px.every(c => Number.isInteger(c) && c >= -1 && c <= 0xffffff)).toBe(true)
            expect(cellsOf(px, columns)).toHaveLength(columns * SCENE_ROWS * 16)
          }
        }
      }
    }
  }
})

test('the pet walks, stays inside the scene, and keeps still when asleep or an egg', () => {
  for (const stage of ['baby', 'kid', 'adult', 'legend'] as const) {
    let actor = startActor(WORLD.columns, stage)
    const seen = new Set<number>()
    for (let i = 0; i < 1000; i++) {
      const next = step(actor, { ...WORLD, stage, now: NOW + i * 120 })
      expect(Math.abs(next.x - actor.x)).toBeLessThanOrEqual(1)
      expect(next.x >= 0 && next.x + widthOf(stage) <= WORLD.columns).toBe(true)
      actor = next
      seen.add(Math.round(next.x))
    }
    expect(seen.size).toBeGreaterThan(5)
  }
  const still = startActor(44, 'kid')
  expect(step(still, { ...WORLD, mood: 'sleep' }).x).toBe(still.x)
  expect(step(startActor(44, 'egg'), { ...WORLD, stage: 'egg' }).isWalking).toBe(false)
})

test('a wide terminal draws the scene; narrow, short and other surfaces draw the plain pet', async ($, on) => {
  setup(on)
  recordBlits(on)
  await start($)
  const wide = await mountAbove($, 'terminal', WIDE)
  expect(await wide.findAll({ type: 'Raster' })).toHaveLength(1)
  await wide.unmount()
  for (const [surface, props] of [
    ['terminal', { bodyColumns: 60 }], ['terminal', { ...WIDE, maxRows: 8 }],
    ['desktop', WIDE], ['vscode', WIDE], ['mobile', WIDE],
  ] as const) {
    const ui = await mountAbove($, surface, props)
    expect((await textsOf(ui)).join('\n')).toContain('Pixel Egg happy')
    await ui.unmount()
  }
  const survey = await mountAbove($, 'terminal', { ...WIDE, hasSurvey: true })
  expect(await textsOf(survey)).toEqual([])
  await survey.unmount()
})

test('the scene repaints itself, slows down asleep, and stops when it is gone', async ($, on) => {
  const { clock } = setup(on, { [PET_KEY]: { ...newPet(NOW), xp: 60 } })
  const blits = recordBlits(on)
  await start($)
  const ui = await mountAbove($, 'terminal', WIDE)
  await clock.advance(5000)
  expect(blits.cells.length).toBeGreaterThan(30)
  expect(new Set(blits.cells).size).toBeGreaterThan(5)

  await clock.advance(600_000)
  blits.cells.length = 0
  await clock.advance(14_000)
  expect(blits.cells.length).toBeGreaterThan(5)
  expect(blits.cells.length).toBeLessThan(15)

  await ask($, '')
  await clock.advance(5000)
  blits.cells.length = 0
  await clock.advance(30_000)
  expect(blits.cells).toEqual([])
  await ui.unmount()
})

test('a few refused repaints are retried; a lasting refusal ends the animation', async ($, on) => {
  const { clock } = setup(on, { [PET_KEY]: { ...newPet(NOW), xp: 60 } })
  const blits = recordBlits(on)
  await start($)
  const ui = await mountAbove($, 'terminal', WIDE)
  blits.deny = 'not mounted'
  await clock.advance(1000)
  blits.deny = undefined
  blits.cells.length = 0
  await clock.advance(3000)
  expect(blits.cells.length).toBeGreaterThan(10)
  blits.deny = 'not mounted'
  await clock.advance(10_000)
  blits.cells.length = 0
  await clock.advance(30_000)
  expect(blits.cells).toEqual([])
  await ui.unmount()
})

test('the buttons feed and pat, but only count once in a while and give no xp', async ($, on) => {
  const { clock } = setup(on)
  recordBlits(on)
  await start($)
  const ui = await mountAbove($, 'terminal', WIDE)
  await ui.press({ key: 'feed' })
  await ui.press({ key: 'pat' })
  expect(await stats($)).toMatchObject({ food: 85, joy: 75, xp: 0 })
  await ui.press({ key: 'feed' })
  await ui.press({ key: 'pat' })
  expect(await stats($)).toMatchObject({ food: 85, joy: 75, xp: 0 })
  await ui.unmount()
  await clock.advance(Math.max(SNACK_MS, PAT_MS))
  expect((await ask($, 'feed')).text).toMatch(/\+15/)
  expect((await ask($, 'pat')).text).toMatch(/\+5/)
  expect((await ask($, 'feed')).text).toMatch(/Still full/)
})

test('a commit streak counts days in a row and ends after a missed day', () => {
  let pet = commitStreak(newPet(NOW), NOW)
  expect(streakOf(pet, NOW)).toBe(1)
  expect(commitStreak(pet, NOW + 1000)).toBe(pet)
  pet = commitStreak(pet, NOW + DAY_MS)
  expect(streakOf(pet, NOW + DAY_MS)).toBe(2)
  expect(streakOf(pet, NOW + 2 * DAY_MS)).toBe(2)
  expect(streakOf(pet, NOW + 3 * DAY_MS)).toBe(0)
  expect(commitStreak(pet, NOW + 5 * DAY_MS).streak).toBe(1)
})

test('a pet saved by 0.1.0 is kept, and a new color is remembered', async ($, on) => {
  const old = { name: 'Mochi', bornAt: NOW - DAY_MS, updatedAt: NOW, food: 50, joy: 40, xp: 75 }
  expect(isPet(old)).toBe(true)
  setup(on, { [PET_KEY]: old })
  await start($)
  expect(await stats($)).toMatchObject({ name: 'Mochi', stage: 'Kid', xp: 75, food: 50, joy: 40, streak: 0 })
  expect((await ask($, 'color')).text).toMatch(/New color/)
  expect(await stats($)).toMatchObject({ name: 'Mochi', xp: 75 })
})

test('a tool call in progress changes what the pet holds', async ($, on) => {
  const { clock } = setup(on, { [PET_KEY]: { ...newPet(NOW), xp: 60 } })
  recordBlits(on)
  await start($)
  const ui = await mountAbove($, 'terminal', { ...WIDE, isWorking: true })
  const line = async () => (await textsOf(ui)).find(t => t.startsWith('"'))
  const idle = await line()
  await $.tool.call({ tool: 'Read', file_path: 'a.ts' })
  await clock.advance(500)
  expect(await line()).not.toBe(idle)
  await ui.unmount()
})
