import type { Register, RenderElement } from 'claude-code'

type Input = Record<string, unknown>
type Hunk = { oldStart: number; newStart: number; lines: string[] }

// Tight vertical budgets keep the transcript scannable instead of sprawling.
const BODY_ROWS = 10
const OUTPUT_ROWS = 5

// Tools whose block already shows what the result would; the engine's own
// result row under them is hidden so the content is not drawn twice.
const SELF_CONTAINED = new Set(['Edit', 'Write', 'Bash', 'PowerShell', 'Read'])
const SHELLS = new Set(['Bash', 'PowerShell'])

const str = (value: unknown) => (typeof value === 'string' ? value : undefined)
const obj = (value: unknown) =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : undefined

// Whether the block shows all the result has to say. Aborted calls (whose output
// is plain text), background commands, images and exit-code notes ("No matches
// found") carry a message only the engine's own result row draws.
function ownsResult(tool: string, output: unknown): boolean {
  const result = obj(output)
  if (!SELF_CONTAINED.has(tool) || !result) return false
  if (!SHELLS.has(tool)) return true
  return !(result.interrupted || result.backgroundTaskId || result.isImage || result.returnCodeInterpretation)
}

// Last two path segments: enough to tell files apart without the drive prefix.
const shortPath = (path: unknown) => {
  const parts = (str(path) ?? '').split(/[\\/]/).filter(Boolean)
  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : parts.join('/')
}

const firstLine = (text: string, max = 96) => {
  const [head, ...rest] = text.trim().split('\n')
  const line = (head ?? '').trim()
  if (line.length > max) return `${line.slice(0, max - 1)}…`
  return rest.length ? `${line} …` : line
}

export function summarize(tool: string, input: Input): { name: string; detail: string } {
  if (tool.startsWith('mcp__')) {
    const [, server, name] = tool.split('__')
    const firstArg = Object.values(input).find(v => typeof v === 'string' && v.trim() !== '') as string | undefined
    return {
      name: `${server} › ${name ?? tool}`,
      detail: firstArg ? firstLine(firstArg, 72) : '',
    }
  }
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return { name: 'Shell', detail: str(input.description) ?? firstLine(str(input.command) ?? '') }
    case 'Read': {
      const offset = typeof input.offset === 'number' ? input.offset : undefined
      const limit = typeof input.limit === 'number' ? input.limit : undefined
      const range = offset !== undefined && limit !== undefined ? ` (lines ${offset}–${offset + limit - 1})` : ''
      return { name: 'Read', detail: shortPath(input.file_path) + range }
    }
    case 'Edit':
    case 'Write':
    case 'NotebookEdit':
      return { name: tool, detail: shortPath(input.file_path ?? input.notebook_path) }
    case 'Grep': {
      const where = str(input.glob) ?? (input.path ? shortPath(input.path) : '')
      return { name: 'Search', detail: `"${str(input.pattern) ?? ''}"${where ? ` in ${where}` : ''}` }
    }
    case 'Glob':
      return { name: 'Find', detail: str(input.pattern) ?? '' }
    case 'Agent':
      return { name: 'Agent', detail: str(input.description) ?? '' }
    case 'Skill':
      return { name: 'Skill', detail: str(input.skill) ?? '' }
    case 'WebFetch':
      return { name: 'Fetch', detail: (str(input.url) ?? '').replace(/^https?:\/\//, '') }
    case 'WebSearch':
      return { name: 'Web', detail: str(input.query) ?? '' }
    default: {
      const first = Object.values(input).find(v => typeof v === 'string' && v.trim() !== '') as string | undefined
      return { name: tool, detail: first ? firstLine(first, 72) : '' }
    }
  }
}

// Calm accent palette for the tool label; borders stay subtle gray.
const LABEL_COLOR: Record<string, string> = {
  Edit: 'warning',
  Write: 'success',
  NotebookEdit: 'warning',
  Bash: 'bashBorder',
  PowerShell: 'bashBorder',
  Agent: 'planMode',
}

function hunksOf(tool: string, input: Input, output: unknown): Hunk[] {
  const patch = obj(output)?.structuredPatch
  if (Array.isArray(patch) && patch.length > 0) {
    return patch.flatMap(raw => {
      const h = obj(raw)
      const lines = Array.isArray(h?.lines) ? h.lines.filter((l): l is string => typeof l === 'string') : []
      return lines.length ? [{ oldStart: Number(h?.oldStart) || 1, newStart: Number(h?.newStart) || 1, lines }] : []
    })
  }
  if (tool !== 'Edit') return []
  const before = str(input.old_string)
  const after = str(input.new_string)
  if (before === undefined || after === undefined) return []
  const lines = [...before.split('\n').map(l => `-${l}`), ...after.split('\n').map(l => `+${l}`)]
  return [{ oldStart: 1, newStart: 1, lines }]
}

// Keeps whole hunks within the row budget, cutting the last one short when it
// overflows; each kept hunk's header is recounted so the diff still parses.
export function diffSource(hunks: Hunk[], budget = BODY_ROWS): { source: string; hidden: number } {
  const out: string[] = []
  let used = 0
  let hidden = 0
  for (const hunk of hunks) {
    const room = budget - used
    const kept = room > 0 ? hunk.lines.slice(0, room) : []
    hidden += hunk.lines.length - kept.length
    if (!kept.length) continue
    const oldCount = kept.filter(l => !l.startsWith('+')).length
    const newCount = kept.filter(l => !l.startsWith('-')).length
    out.push(`@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@`, ...kept)
    used += kept.length
  }
  return { source: out.join('\n'), hidden }
}

const tail = (text: string, rows: number) => {
  const lines = text.replace(/\s+$/, '').split('\n')
  return { lines: lines.slice(-rows), hidden: Math.max(0, lines.length - rows) }
}

export const register: Register = on => {
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    // Expanded (ctrl+o, --verbose) means show everything: leave it to the engine.
    if (e.surface !== 'terminal' || e.props.isExpanded) return next(e)
    const { Box, Text, Code } = $.ui.resolve(e)
    const { tool, isRunning, isErrored, isInterrupted, output } = e.props
    const input = (obj(e.props.input) ?? {}) as Input
    const { name, detail } = summarize(tool, input)
    const result = obj(output)

    const status = isInterrupted ? 'inactive' : isErrored ? 'error' : isRunning ? 'warning' : 'success'
    const nameColor = isErrored ? 'error' : LABEL_COLOR[tool]

    let body: RenderElement | null = null
    let inlineMeta = ''
    let note = ''

    if (!isRunning && !isErrored && !isInterrupted) {
      if (tool === 'Edit' || tool === 'Write') {
        const { source, hidden } = diffSource(hunksOf(tool, input, output))
        if (source) {
          body = <Code source={source} format="diff" wrap="truncate-end" />
          if (hidden) note = `… ${hidden} more lines`
        } else if (tool === 'Write') {
          const lines = (str(input.content) ?? '').split('\n')
          const shown = lines.slice(0, BODY_ROWS)
          body = <Code source={shown.join('\n')} path={str(input.file_path)} startLine={1} wrap="truncate-end" />
          if (lines.length > shown.length) note = `… ${lines.length - shown.length} more lines (new file)`
        }
      } else if (SHELLS.has(tool)) {
        const combined = `${str(result?.stdout) ?? ''}${str(result?.stderr) ? `\n${str(result?.stderr)}` : ''}`
        const out = tail(ownsResult(tool, output) ? combined : '', OUTPUT_ROWS)
        const hasOut = out.lines.join('').trim() !== ''
        const hasDesc = Boolean(str(input.description))
        if (hasDesc || hasOut) {
          body = (
            <Box flexDirection="column">
              {hasDesc && <Text dimColor wrap="truncate-end">{`$ ${firstLine(str(input.command) ?? '')}`}</Text>}
              {hasOut && <Text wrap="truncate-end">{out.lines.join('\n')}</Text>}
            </Box>
          )
        }
        if (out.hidden) note = `… ${out.hidden} earlier lines`
      } else if (tool === 'Read') {
        const lines = Number(obj(result?.file)?.numLines)
        if (lines) inlineMeta = `${lines}L`
      }
    }

    const header = (
      <Box flexDirection="row">
        <Text color={status}>{isRunning ? '◌ ' : '● '}</Text>
        <Text bold color={nameColor}>{name}</Text>
        {detail !== '' && <Text dimColor wrap="truncate-end">{`  ${detail}`}</Text>}
        {inlineMeta !== '' && <Text dimColor>{` · ${inlineMeta}`}</Text>}
        {isInterrupted && <Text color="inactive"> · interrupted</Text>}
      </Box>
    )

    // Compact 1-line layout for metadata tools (Read, Search, Find, MCP, etc.) — no hollow boxes.
    if (!body && note === '') {
      return header
    }

    // Clean indented body aligned directly under the tool label (no bulky 4-sided boxes).
    return (
      <Box flexDirection="column">
        {header}
        <Box flexDirection="column" paddingLeft={2}>
          {body}
          {note !== '' && <Text dimColor>{note}</Text>}
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.isExpanded || e.props.isErrored) return next(e)
    if (!ownsResult(e.props.tool, e.props.output)) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
}
