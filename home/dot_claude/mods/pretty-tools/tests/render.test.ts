import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'

import { diffSource, summarize } from '../hooks/register'

const row = (tool: string, input: unknown, output?: unknown) => ({
  tool_use_id: 't1',
  tool,
  input,
  output,
  isRunning: false,
  isErrored: false,
  isInterrupted: false,
})

const mount = ($: Engine, props: ReturnType<typeof row>) =>
  $.ui.mount({
    plugin: 'pretty-tools',
    surface: 'terminal',
    component: 'ToolUse',
    props,
    viewport: { columns: 100, rows: 30 },
  })

test('Read summaries use an inclusive range for the requested line count', () => {
  expect(summarize('Read', { file_path: 'src/main.ts', offset: 10, limit: 1 }).detail)
    .toBe('src/main.ts (lines 10–10)')
  expect(summarize('Read', { file_path: 'src/main.ts', offset: 10, limit: 5 }).detail)
    .toBe('src/main.ts (lines 10–14)')
})

test('MCP summaries surface the first string argument for readability', () => {
  expect(summarize('mcp__docs__search', { query: 'install guide' }))
    .toEqual({ name: 'docs › search', detail: 'install guide' })
})

test('Read renders as a single compact row with inline line count and no box border', async $ => {
  const ui = await mount($, row('Read', { file_path: 'C:/repo/src/main.ts' }, { file: { numLines: 142 } }))
  expect(await ui.find({ text: /…\/src\/main\.ts/ })).toBeDefined()
  expect(await ui.find({ text: /142L/ })).toBeDefined()
})

test('a Bash block shows its description and output, not the raw command as the title', async $ => {
  const ui = await mount($, row(
    'Bash',
    { command: 'git -c core.pager=cat log --oneline -2', description: 'Show recent commits' },
    { stdout: 'abc123 first\ndef456 second\n', stderr: '' },
  ))
  expect(await ui.find({ type: 'Box', text: /Show recent commits/ })).toBeDefined()
  expect(await ui.find({ text: /def456 second/ })).toBeDefined()
})

test('an Edit block draws the result patch as a diff', async $ => {
  const ui = await mount($, row(
    'Edit',
    { file_path: 'C:/repo/src/app.ts', old_string: 'a', new_string: 'b' },
    { structuredPatch: [{ oldStart: 10, newStart: 10, lines: [' keep', '-const a = 1', '+const a = 2'] }] },
  ))
  const code = await ui.find({ type: 'Code' })
  expect(code?.props.format).toBe('diff')
  expect(String(code?.props.source)).toContain('@@ -10,2 +10,2 @@')
  expect(await ui.find({ text: /…\/src\/app\.ts/ })).toBeDefined()
})

test('a new file block shows its first lines', async $ => {
  const ui = await mount($, row('Write', { file_path: 'C:/repo/notes.md', content: '# Title\nbody' }, { type: 'create' }))
  const code = await ui.find({ type: 'Code' })
  expect(String(code?.props.source)).toContain('# Title')
})

test('the engine result row is hidden under an Edit block', async $ => {
  const edit = await $.ui.mount({
    plugin: 'pretty-tools',
    surface: 'terminal',
    component: 'ToolResult',
    props: { tool_use_id: 't1', tool: 'Edit', output: {}, isErrored: false },
  })
  expect(await edit.findAll({ type: 'Text' })).toHaveLength(0)
})

test('a cut diff keeps hunk headers consistent with the lines kept', () => {
  const { source, hidden } = diffSource([{ oldStart: 1, newStart: 1, lines: ['-a', '-b', '+c', '+d'] }], 3)
  expect(source).toBe('@@ -1,2 +1,1 @@\n-a\n-b\n+c')
  expect(hidden).toBe(1)
})

// The engine's own rows, stubbed beneath the mod: seeing the marker means the
// mod stepped aside.
const engineRow = async ($: Engine, on: On, component: 'ToolUse' | 'ToolResult', props: Record<string, unknown>) => {
  on('ui.render', { component }, (inner, e) => {
    const { Text } = inner.ui.resolve(e)
    return h(Text, null, 'ENGINE ROW')
  })
  const ui = await $.ui.mount({ plugin: 'pretty-tools', surface: 'terminal', component, props } as never)
  return (await ui.find({ text: /ENGINE ROW/ })) !== undefined
}

const shellOutput = { stdout: 'partial\n', stderr: '', interrupted: false }
const resultRow = (tool: string, output: unknown, more = {}) =>
  ({ tool_use_id: 't1', tool, output, isErrored: false, ...more })

test('a PowerShell block is drawn like a Bash one', async $ => {
  const ui = await mount($, row(
    'PowerShell',
    { command: 'Get-ChildItem -Force', description: 'List all files' },
    { ...shellOutput, stdout: 'one\ntwo\nthree\nfour\nfive\nsix\n' },
  ))
  expect(await ui.find({ text: /List all files/ })).toBeDefined()
  expect(await ui.find({ text: /\$ Get-ChildItem -Force/ })).toBeDefined()
  expect(await ui.find({ text: /1 earlier lines/ })).toBeDefined()
})

test('the engine result row is hidden under a finished PowerShell block', async ($, on) => {
  expect(await engineRow($, on, 'ToolResult', resultRow('PowerShell', shellOutput))).toBe(false)
})

test('an expanded view keeps the full engine call row', async ($, on) => {
  const props = { ...row('Bash', { command: 'ls' }, shellOutput), isExpanded: true }
  expect(await engineRow($, on, 'ToolUse', props)).toBe(true)
})

test('an expanded view keeps the full engine result row', async ($, on) => {
  expect(await engineRow($, on, 'ToolResult', resultRow('Edit', {}, { isExpanded: true }))).toBe(true)
})

test('an interrupted command keeps the engine result row', async ($, on) => {
  expect(await engineRow($, on, 'ToolResult', resultRow('Bash', { ...shellOutput, interrupted: true }))).toBe(true)
})

test('an aborted call, whose output is plain text, keeps the engine result row', async ($, on) => {
  expect(await engineRow($, on, 'ToolResult', resultRow('Bash', 'Interrupted by user'))).toBe(true)
})

test('a background command keeps the engine result row', async ($, on) => {
  expect(await engineRow($, on, 'ToolResult', resultRow('Bash', { ...shellOutput, backgroundTaskId: 'b1' }))).toBe(true)
})

test('a result left to the engine is not also drawn in the block', async $ => {
  const ui = await mount($, row('Bash', { command: 'make', description: 'Build' }, { ...shellOutput, interrupted: true }))
  expect(await ui.find({ text: /\$ make/ })).toBeDefined()
  expect(await ui.find({ text: /partial/ })).toBeUndefined()
})
