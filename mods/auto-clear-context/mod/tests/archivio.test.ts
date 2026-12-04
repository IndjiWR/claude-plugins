import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { archiveName, sweepPlan } from '../hooks/archivio'

const DAY = 86_400_000
const NOW = 10 * DAY
const ctx = { now: NOW, session: 's1', agents: ['a1'] }
const file = (name: string, size: number, age: number, status?: string) => ({
  name,
  kind: 'file' as const,
  size,
  mtimeMs: NOW - age,
  ...(status === undefined ? {} : { status }),
})

test('sweepPlan: vuoti rimossi, resumed e vecchi spostati', () => {
  const plan = sweepPlan(
    [
      file('x.md', 0, 1000),
      file('x--b.md', 10, 2 * 3_600_000, 'resumed'),
      file('y.md', 10, 3 * DAY, 'validated'),
      file('z.md', 10, DAY, 'validated'),
    ],
    ctx,
  )
  expect(plan).toEqual({ remove: ['x.md'], consumed: ['x--b.md'], old: ['y.md'] })
})

test('sweepPlan: mai pending.md, non .md, cartelle, sessione corrente e suoi agenti', () => {
  const plan = sweepPlan(
    [
      file('pending.md', 0, 5 * DAY),
      file('note.txt', 0, 5 * DAY),
      { name: 'sub.md', kind: 'dir' as const, size: 0, mtimeMs: 0 },
      file('s1.md', 0, 5 * DAY),
      file('s1--q.md', 10, 5 * DAY, 'resumed'),
      file('old--a1.md', 10, 5 * DAY, 'validated'),
    ],
    ctx,
  )
  expect(plan).toEqual({ remove: [], consumed: [], old: [] })
})

test('sweepPlan: un resumed recentissimo resta (l agente lo sta leggendo)', () => {
  const plan = sweepPlan([file('x--b.md', 10, 60_000, 'resumed')], ctx)
  expect(plan.consumed).toEqual([])
})

test('archiveName: suffisso se il nome c è già', () => {
  expect(archiveName('a.md', new Set())).toBe('a.md')
  expect(archiveName('a.md', new Set(['a.md']))).toBe('a-1.md')
  expect(archiveName('a.md', new Set(['a.md', 'a-1.md']))).toBe('a-2.md')
})

// Integrazione: session.start scandisce pending/ del repo principale.
const ROOT = '/repo'
const PENDING = `${ROOT}/.claude/handoff/pending`
const ARCHIVE = `${ROOT}/.claude/handoff/archive`

const world = (on: On) => {
  mock.store(on)
  mock.clock(on, { now: NOW })
  const files = new Map<string, { text: string; mtimeMs: number }>()
  const logs: string[] = []
  on('session.id', () => ({ value: 's1' }))
  on('session.root', () => ({ value: ROOT }))
  on('session.cwd', () => ({ value: ROOT }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: `${ROOT}/.git\n`, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('agent.list', () => ({ value: [{ id: 'a1' }] as never }))
  on('fs.read', (_, e) => {
    const found = files.get(e.path)
    return found === undefined ? { deny: `ENOENT ${e.path}` } : { value: found.text }
  })
  on('fs.write', (_, e) => {
    files.set(e.path, { text: e.text, mtimeMs: NOW })
    return { value: undefined }
  })
  on('fs.list', (_, e) => {
    const dir = `${e.path.replace(/\/+$/, '')}/`
    const entries = [...files.entries()]
      .filter(([key]) => key.startsWith(dir) && !key.slice(dir.length).includes('/'))
      .map(([key, value]) => ({ name: key.slice(dir.length), kind: 'file', size: value.text.length, mtimeMs: value.mtimeMs, isLink: false }))
    return { value: entries as never }
  })
  on('fs.rename', (_, e) => {
    const found = files.get(e.from)
    if (found === undefined) return { deny: `ENOENT ${e.from}` }
    files.delete(e.from)
    files.set(e.to, found)
    return { value: undefined }
  })
  on('fs.remove', (_, e) => {
    files.delete(e.path)
    return { value: undefined }
  })
  on('fs.stat', (_, e) => ({ deny: `ENOENT ${e.path}` }))
  on('ui.log', (_, e) => {
    logs.push((e as unknown as { text: string }).text)
    return { value: undefined }
  })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: `mcp__auto-clear-context__${e.name}` } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  return { files, logs }
}

test('session.start archivia i pending consumati e vecchi, con una riga di log', async ($, on) => {
  const { files, logs } = world(on)
  files.set(`${PENDING}/vuoto.md`, { text: '', mtimeMs: NOW })
  files.set(`${PENDING}/r--b.md`, { text: '---\nstatus: resumed\n---\nx', mtimeMs: NOW - 2 * 3_600_000 })
  files.set(`${ARCHIVE}/r--b.md`, { text: 'già', mtimeMs: 0 })
  files.set(`${PENDING}/vecchio.md`, { text: '---\nstatus: validated\n---\nx', mtimeMs: NOW - 3 * DAY })
  files.set(`${PENDING}/fresco.md`, { text: '---\nstatus: ready\n---\nx', mtimeMs: NOW - DAY })
  files.set(`${PENDING}/s1.md`, { text: '', mtimeMs: 0 })
  files.set(`${PENDING}/pending.md`, { text: '', mtimeMs: 0 })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true } as never)
  const left = [...files.keys()].filter(key => key.startsWith(`${PENDING}/`)).sort()
  expect(left).toEqual([`${PENDING}/fresco.md`, `${PENDING}/pending.md`, `${PENDING}/s1.md`])
  expect(files.has(`${ARCHIVE}/r--b-1.md`)).toBe(true)
  expect(files.has(`${ARCHIVE}/vecchio.md`)).toBe(true)
  expect(logs.some(line => line.includes('archivio dei pending: 1 vuoti rimossi, 1 consumati e 1 vecchi spostati'))).toBe(true)
})

test('session.start con pending/ pulita: nessuna riga di log', async ($, on) => {
  const { logs } = world(on)
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true } as never)
  expect(logs.some(line => line.includes('archivio dei pending'))).toBe(false)
})
