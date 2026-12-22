import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// Il file dal punto in cui comincia la cartella dell'handoff, qualunque sia la radice.
const fileKey = (path: string) => {
  const slashed = path.replace(/\\/g, '/')
  const at = slashed.indexOf('.claude/handoff')
  return at < 0 ? slashed : slashed.slice(at)
}

// Un tool qualsiasi della principale o di un agente: le note durante il turno arrivano nel suo `context`.
const bash = (agentId?: string) => ({ tool: 'Bash', command: 'ls', ...(agentId === undefined ? {} : { agentId }) }) as never

const usageOf = (tokens: number) => ({
  model: 'm',
  input_tokens: tokens,
  output_tokens: 1,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
})
const stepResult = (usage: unknown) => ({ turnId: 't', index: 0, answer: 'ok', toolUses: [], stopReason: 'end_turn', usage }) as never
const stepInput = (agentId?: string) => ({ turnId: 't', index: 0, model: 'm', messageCount: 1, agentId }) as never

// Il mondo sotto il monitor: una principale con finestra da 1M, l'elenco degli
// agenti e il fondo di turn.step che risponde con l'usage di `state.tokens`.
const world = (
  on: On,
  agents: readonly object[] = [{ id: 'a1', type: 'general-purpose', description: 'x', status: 'running' }],
  store: Record<string, unknown> = {},
) => {
  mock.store(on, store)
  const clock = mock.clock(on, { now: 1_000_000 })
  const state = {
    clock,
    commands: [] as string[],
    toasts: [] as string[],
    tokens: 0 as number | null,
    files: new Map<string, string>(),
    // Ora di modifica di ogni file (fs.list): cresce a ogni scrittura.
    mtimes: new Map<string, number>(),
    writes: 0,
    // fs.remove rifiutato (la mod ripiega sullo svuotamento).
    removeDenied: false,
    // Il motore di prova non dà id né teammateId dello spawn: il rilancio ($.agent.spawn con name) compare
    // in agent.list, come teammate se isSpawnTeammate, altrimenti senza teammateId.
    isSpawnTeammate: true,
    spawnedAgents: [] as object[],
    // L'id della principale (cambia col /clear) e un'azione da fare alla prossima lettura di un file.
    session: 's1',
    beforeRead: undefined as { key: string; action: () => Promise<unknown> } | undefined,
    spawns: [] as { subagentType?: string; prompt: string; name?: string; description?: string; model?: string }[],
    logs: [] as string[],
    throws: new Set<string>(),
    // Se impostato, la risposta del fondo di tool.call di Agent (un teammate avviato dal modello).
    agentRecord: undefined as object | undefined,
    agentCalls: 0,
    sends: [] as { to: unknown; text: string }[],
    // Ogni tool.call che arriva al fondo, in ordine; `denied` rifiuta il tool con quel motivo.
    toolCalls: [] as Record<string, unknown>[],
    denied: new Map<string, string>(),
    // Se impostato, il context che il fondo di tool.call restituisce già.
    bottomContext: undefined as string[] | undefined,
    // Tool che finiscono con isError (senza deny).
    errored: new Set<string>(),
    // Letture di ogni file: tryClear rilegge l'handoff della principale a ogni controllo.
    reads: new Map<string, number>(),
    prompts: [] as string[],
    // L'uscita di `ps` (pid ppid comando per riga) e le ore di modifica dei file per fs.stat: i segnali di
    // lavoro ancora vivo di un agente consegnato.
    ps: '' as string | undefined,
    stats: new Map<string, number>(),
  }
  on('session.id', () => ({ value: state.session }))
  on('session.root', () => ({ value: 'C:/progetto' }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 1_000_000, tokens: 0, percent: 0 }, rateLimits: [] },
  }))
  on('agent.list', () => ({ value: [...agents, ...state.spawnedAgents] as never }))
  on('fs.read', async (_, e) => {
    const hook = state.beforeRead
    if (hook?.key === fileKey(e.path)) {
      state.beforeRead = undefined
      await hook.action()
    }
    state.reads.set(fileKey(e.path), (state.reads.get(fileKey(e.path)) ?? 0) + 1)
    // I file del plugin (chiave «plugin:/skills/…»): letti sotto la sua radice, qualunque sia.
    const own = [...state.files.entries()].find(([key]) => key.startsWith('plugin:') && e.path.replace(/\\/g, '/').endsWith(key.slice('plugin:'.length)))
    const text = state.files.get(fileKey(e.path)) ?? own?.[1]
    return text === undefined ? { deny: `ENOENT ${e.path}` } : { value: text }
  })
  on('fs.write', (_, e) => {
    state.files.set(fileKey(e.path), e.text)
    state.mtimes.set(fileKey(e.path), ++state.writes)
    return { value: undefined }
  })
  on('fs.remove', (_, e) => {
    if (state.removeDenied) return { deny: `EPERM ${e.path}` }
    state.files.delete(fileKey(e.path))
    return { value: undefined }
  })
  on('fs.list', (_, e) => {
    const dir = `${fileKey(e.path).replace(/\/+$/, '')}/`
    const entries = [...state.files.entries()]
      .filter(([key]) => key.startsWith(dir) && !key.slice(dir.length).includes('/'))
      .map(([key, text]) => ({ name: key.slice(dir.length), kind: 'file', size: text.length, mtimeMs: state.mtimes.get(key) ?? 0, isLink: false }))
    return { value: entries as never }
  })
  // $.agent.spawn della mod: l'input arriva nella forma del tool Agent (subagent_type). Il motore di prova
  // non dà l'id dell'agente avviato: la mod lo trova in agent.list, dove stanno i validatori v1 e v2.
  on('agent.spawn', (_, e) => {
    const call = e as unknown as { prompt: string; subagent_type?: string; name?: string; description?: string; model?: string }
    const refusal = state.denied.get('agent.spawn')
    if (refusal !== undefined) return { deny: refusal } as never
    state.spawns.push({ subagentType: call.subagent_type, prompt: call.prompt, name: call.name, description: call.description, model: call.model })
    if (call.name !== undefined) {
      const listed = { id: `n${state.spawns.length}`, name: call.name, type: 'general-purpose', description: 'r', status: 'running' }
      state.spawnedAgents.push(state.isSpawnTeammate ? { ...listed, teammateId: `${call.name}@t` } : listed)
    }
    return { model: 'm' }
  })
  // Il fondo di tool.call di Agent: la risposta di un teammate avviato dal modello, se impostata.
  on('tool.call', (_, e) => {
    state.agentCalls++
    state.toolCalls.push(e as unknown as Record<string, unknown>)
    if (state.throws.has(e.tool)) throw new Error(`${e.tool} è esploso`)
    const denial = state.denied.get(e.tool)
    if (denial !== undefined) return { deny: denial } as never
    if (state.errored.has(e.tool)) return { result: undefined, isError: true, text: 'spawn fallito' } as never
    const answer = { result: state.agentRecord, text: 'ok' }
    return (state.bottomContext === undefined ? answer : { ...answer, context: state.bottomContext }) as never
  })
  on('prompt.submit', (_, e) => {
    state.prompts.push(e.text)
    return { text: e.text } as never
  })
  on('session.send', (_, e) => {
    state.sends.push({ to: e.to, text: e.text })
    return { isDelivered: true } as never
  })
  on('fs.stat', (_, e) => {
    const mtimeMs = state.stats.get(e.path)
    return mtimeMs === undefined ? { deny: `ENOENT ${e.path}` } : ({ value: { kind: 'file', size: 1, mtimeMs, isLink: false } } as never)
  })
  on('process.run', (_, e) => {
    if (e.argv[0] === 'ps' && state.ps === undefined) throw new Error('ps esploso')
    if (e.argv[0] === 'ps') return { value: { exitCode: 0, stdout: state.ps, stderr: '' } } as never
    return { deny: 'non previsto' } as never
  })
  on('ui.log', (_, e) => {
    state.logs.push((e as unknown as { text: string }).text)
    return { value: undefined }
  })
  on('command.run', (_, e) => {
    state.commands.push(e.command)
    return { text: `/${e.command}` }
  })
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('ui.toast', (_, e) => {
    state.toasts.push(e.text)
    return { value: undefined }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('turn.complete', (_, e) => {
    if (e.agentId === undefined && state.throws.has('turn.complete')) throw new Error('fine turno esplosa')
    return { text: e.answer }
  })
  on('turn.step', async function* () {
    return stepResult(state.tokens === null ? null : usageOf(state.tokens))
  })
  return state
}

// Un passo dell'agente con `tokens` di contesto, poi un suo tool: le note che porta.
const step = async ($: Engine, state: { tokens: number | null }, tokens: number | null, agentId = 'a1') => {
  state.tokens = tokens
  const it = $.turn.step(stepInput(agentId))
  while (!(await it.next()).done);
  return (await $.tool.call(bash(agentId))).context ?? []
}

test('subagent: una nota per zona, col percorso dell handoff', async ($, on) => {
  const state = world(on)
  const [soft, ...rest] = await step($, state, 125_000)
  expect(rest.length).toBe(0)
  expect(soft).toContain('s1--a1.md')
  expect(soft).toContain('Zona morbida')
  expect(soft).toContain('general-purpose')
  expect((await step($, state, 130_000)).length).toBe(0)
  const [hard] = await step($, state, 155_000)
  expect(hard).toContain('Zona dura')
})

test('teammate: la nota chiede status ready e non lancia il validatore', async ($, on) => {
  const state = world(on, [{ id: 'a1', teammateId: 'pose@t', type: 'general-purpose', description: 'x', status: 'running' }])
  const [note] = await step($, state, 125_000)
  expect(note).toContain('s1--a1.md')
  expect(note).toContain('status: ready')
  expect(note).toContain('Non lanciare il validatore')
  expect(note).toContain('mode: pausa')
})

const skillSrc = ['## Formato', '', 'Ogni sezione è obbligatoria.', '', '```markdown', '---', 'status: draft', 'session: x', '---', '## Prossimo passo immediato', '<una sola azione>', '```'].join('\n')
const validatorSrc = ['Controlla questi punti:', '', '1. **Prossimo passo immediato**: una sola azione concreta.', '', 'Rispondi esattamente con queste sezioni:'].join('\n')

test('teammate: la nota porta il modello letto da skill e validatore del plugin', async ($, on) => {
  const state = world(on, [{ id: 'a1', teammateId: 'pose@t', type: 'general-purpose', description: 'x', status: 'running' }])
  state.files.set('plugin:/skills/handoff/SKILL.md', skillSrc)
  state.files.set('plugin:/agents/handoff-validator.md', validatorSrc)
  const [note] = await step($, state, 125_000)
  expect(note).toContain('modello qui sotto')
  expect(note).toContain('## Prossimo passo immediato\n<una sola azione>')
  expect(note).toContain('agent: a1')
  expect(note).toContain('1. **Prossimo passo immediato**: una sola azione concreta.')
})

test('teammate: senza le fonti del plugin la nota rimanda alla skill', async ($, on) => {
  const state = world(on, [{ id: 'a1', teammateId: 'pose@t', type: 'general-purpose', description: 'x', status: 'running' }])
  const [note] = await step($, state, 125_000)
  expect(note).toContain('nel formato della skill auto-clear-context:handoff')
})

test('dopo un /clear della principale (id nuovo) l agente tiene percorso e zone già segnalate', async ($, on) => {
  const state = world(on)
  const [first] = await step($, state, 125_000)
  expect(first).toContain('.claude/handoff/pending/s1--a1.md')
  state.session = 's2'
  expect((await step($, state, 125_000)).length).toBe(0)
  const [hard] = await step($, state, 155_000)
  expect(hard).toContain('.claude/handoff/pending/s1--a1.md')
})

test('subagent breve: sotto la morbida nessuna nota', async ($, on) => {
  const state = world(on)
  expect((await step($, state, 100_000)).length).toBe(0)
})

test('agente assente da agent.list: nessuna nota', async ($, on) => {
  const state = world(on)
  expect((await step($, state, 125_000, 'zz')).length).toBe(0)
})

test('turn.step senza usage: nessuna nota, nessun errore', async ($, on) => {
  const state = world(on)
  expect((await step($, state, null)).length).toBe(0)
})

test('opzione agents false: nessuna nota', { options: { agents: false } }, async ($, on) => {
  const state = world(on)
  expect((await step($, state, 125_000)).length).toBe(0)
})

test('soglie di default in token: 119k niente, 125k zona morbida', async ($, on) => {
  const state = world(on)
  expect((await step($, state, 119_000)).length).toBe(0)
  const [note] = await step($, state, 125_000)
  expect(note).toContain('Zona morbida')
})

test('soglie degli agenti indipendenti dalla principale', { options: { threshold: 20 } }, async ($, on) => {
  const state = world(on)
  const [note] = await step($, state, 160_000)
  expect(note).toContain('Zona dura')
})

test('agentSoftTokens/agentHardTokens: soglie proprie', { options: { agentSoftTokens: 50000, agentHardTokens: 80000 } }, async ($, on) => {
  const state = world(on)
  const [note] = await step($, state, 60_000)
  expect(note).toContain('soglie 50k/80k')
})

test('monitor spento (morbida 0): nessuna nota agli agenti', { options: { threshold: 0 } }, async ($, on) => {
  const state = world(on)
  expect((await step($, state, 125_000)).length).toBe(0)
})

test('subagent: la nota si aggiunge al context già restituito dal fondo', async ($, on) => {
  const state = world(on)
  state.bottomContext = ['dal fondo']
  const [first, note, ...rest] = await step($, state, 125_000)
  expect(first).toBe('dal fondo')
  expect(note).toContain('s1--a1.md')
  expect(rest.length).toBe(0)
})

test('subagent: tool rifiutato, il deny passa intatto e la nota resta per il tool dopo', async ($, on) => {
  const state = world(on)
  state.tokens = 125_000
  const it = $.turn.step(stepInput('a1'))
  while (!(await it.next()).done);
  state.denied.set('Bash', 'vietato')
  const result = await $.tool.call(bash('a1'))
  expect(result.deny).toBe('vietato')
  expect(result.context).toBe(undefined)
  state.denied.delete('Bash')
  expect((await $.tool.call(bash('a1'))).context?.join(' ') ?? '').toContain('s1--a1.md')
})

test('la principale senza agent_id non riceve note dai passi degli agenti', async ($, on) => {
  const state = world(on)
  state.tokens = 125_000
  const it = $.turn.step(stepInput('a1'))
  while (!(await it.next()).done);
  const result = await $.tool.call(bash())
  expect(result.context ?? []).toEqual([])
})

// Validazione dell'handoff di un teammate.
const FILE = '.claude/handoff/pending/s1--a1.md'
const validator = (id: string) => ({ id, type: 'auto-clear-context:handoff-validator', description: 'v', status: 'running' })
const teammate = [{ id: 'a1', teammateId: 'pose@t', type: 'general-purpose', description: 'x', status: 'running' }, validator('v1'), validator('v2')]
// Un handoff completo (sezioni, branch e head): passa il controllo scriptato e arriva al validatore.
const SECTIONS = ['Obiettivo', "Vincoli dell'utente", 'Stato verificato', 'Modifiche', 'Decisioni', 'Strade escluse', 'Ipotesi da verificare', 'Task', 'Metodo di coordinamento', 'Riferimenti', 'Verifica alla ripresa']
const BODY = SECTIONS.map(name => `## ${name}\n${name === 'Obiettivo' ? '- Fatto quando: `npm test` → verdi' : 'nessuno'}\n`).join('\n')
const ready = (extra = '') => `---\nstatus: ready\nagent: a1\nbranch: main\nhead: abc1234\n${extra}---\n# Handoff\n\n${BODY}\n## Prossimo passo immediato\nFare x.\n`
const done = (agentId: string, answer = 'ok') =>
  ({ answer, durationMs: 1, isAborted: false, turnId: `t-${agentId}`, reason: 'answer', agentId }) as never
const turnEnd = async ($: Engine, agentId: string, answer?: string) => {
  await $.turn.complete(done(agentId, answer))
}

test('tool.call di Agent: il teammate avviato registra il suo input in $.state', async ($, on) => {
  const state = world(on)
  const written: { key: string; id?: string; value: unknown }[] = []
  on('state.set', (_, e, next) => {
    written.push({ key: e.key, id: (e as { id?: string }).id, value: e.value })
    return next(e)
  })
  state.agentRecord = { status: 'teammate_spawned', agentId: 'a1', agent_id: 'a1', teammate_id: 'pose@t', name: 'pose', prompt: 'x' }
  await $.tool.call({ tool: 'Agent', name: 'pose', subagent_type: 'general-purpose', description: 'posa', prompt: 'x' } as never)
  const input = written.find(w => w.key === 'agentInputs')
  expect(input?.id).toBe('a1')
  expect(input?.value).toMatchObject({ name: 'pose', subagent_type: 'general-purpose', description: 'posa' })
})

test('teammate con handoff ready: un solo validatore, anche al secondo turn.complete', async ($, on) => {
  const state = world(on, teammate)
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  expect(state.spawns.length).toBe(1)
  expect(state.spawns[0]?.subagentType).toBe('auto-clear-context:handoff-validator')
  // Modello esplicito: senza, il validatore eredita quello del lead (Opus).
  expect(state.spawns[0]?.model).toBe('sonnet')
  expect(state.spawns[0]?.prompt).toContain(FILE)
  expect(state.spawns[0]?.prompt).toContain('Controllo scriptato superato: percorsi, branch/HEAD e git status già verificati, non ricontrollarli.')
  await turnEnd($, 'a1')
  expect(state.spawns.length).toBe(1)
})

// Controllo scriptato prima del validatore: con lacune nessun validatore, la bocciatura conta come giro.
const broken = (extra = '') => ready(extra).replace('## Strade escluse\nnessuno\n', '')
const validators = (state: { spawns: { subagentType?: string }[] }) =>
  state.spawns.filter(spawn => spawn.subagentType === 'auto-clear-context:handoff-validator')

test('controllo scriptato con lacune al giro 1: niente validatore, lacune al teammate, rounds 1', async ($, on) => {
  const state = world(on, teammate)
  state.files.set(FILE, broken())
  await turnEnd($, 'a1')
  expect(validators(state).length).toBe(0)
  expect(state.sends.length).toBe(1)
  expect(state.sends[0]?.to).toBe('a1')
  expect(state.sends[0]?.text).toContain('sezione mancante: «## Strade escluse»')
  expect(state.sends[0]?.text).toMatch(new RegExp(`Correggi \\S*${FILE}`))
  expect(state.sends[0]?.text).toContain('rimetti status: ready')
  expect(state.files.get(FILE)).toContain('status: ready')
  expect(state.files.get(FILE)).toContain('rounds: 1')
})

test('controllo scriptato con lacune anche al giro 2: validato con le lacune annotate, nessun validatore', async ($, on) => {
  const state = world(on, teammate)
  state.files.set(FILE, broken())
  await turnEnd($, 'a1')
  // il teammate rimette ready senza correggere (e senza il contatore)
  state.files.set(FILE, broken())
  await turnEnd($, 'a1')
  expect(validators(state).length).toBe(0)
  const text = state.files.get(FILE) ?? ''
  expect(text).toContain('status: validated')
  expect(text).toContain('rounds: 2')
  expect(text).toContain('## Lacune residue (controllo scriptato)')
  expect(text).not.toContain('## Lacune segnalate dal validatore')
  expect(text).toContain('sezione mancante: «## Strade escluse»')
  expect(state.sends.length).toBe(1)
})

test('validatore boccia al giro 1, controllo scriptato con lacune al giro 2: validato, tetto a 2 bocciature', async ($, on) => {
  const state = world(on, teammate)
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  await turnEnd($, 'v1', 'LACUNE: manca la verifica\nVERDETTO: da integrare')
  expect(state.sends.length).toBe(1)
  state.files.set(FILE, broken())
  await turnEnd($, 'a1')
  expect(validators(state).length).toBe(1)
  const text = state.files.get(FILE) ?? ''
  expect(text).toContain('status: validated')
  expect(text).toContain('rounds: 2')
  expect(state.sends.length).toBe(1)
})

test('controllo scriptato bocciato al giro 1, poi superato: il validatore al giro 2 chiude comunque', async ($, on) => {
  const state = world(on, teammate)
  state.files.set(FILE, broken())
  await turnEnd($, 'a1')
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  expect(validators(state).length).toBe(1)
  await turnEnd($, 'v1', 'LACUNE: manca il file\nVERDETTO: da integrare')
  const text = state.files.get(FILE) ?? ''
  expect(text).toContain('status: validated')
  expect(text).toContain('rounds: 2')
  expect(text).toContain('manca il file')
})

test('due turn.complete ravvicinati del teammate: un solo validatore', async ($, on) => {
  const state = world(on, teammate)
  state.files.set(FILE, ready())
  await Promise.all([turnEnd($, 'a1'), turnEnd($, 'a1')])
  expect(state.spawns.length).toBe(1)
})

test('subagent con handoff ready: nessun validatore', async ($, on) => {
  const state = world(on, [{ id: 'a1', type: 'general-purpose', description: 'x', status: 'idle' }, validator('v1')])
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  expect(state.spawns.length).toBe(0)
})

test('handoff non ready o assente: nessun validatore', async ($, on) => {
  const state = world(on, teammate)
  await turnEnd($, 'a1')
  state.files.set(FILE, ready().replace('ready', 'draft'))
  await turnEnd($, 'a1')
  expect(state.spawns.length).toBe(0)
})

test('verdetto completo: validated con rounds 1', async ($, on) => {
  const state = world(on, teammate)
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  await turnEnd($, 'v1', 'LACUNE: nessuna\nVERDETTO: completo')
  const text = state.files.get(FILE) ?? ''
  expect(text).toContain('status: validated')
  expect(text).toContain('rounds: 1')
  expect(state.sends.length).toBe(0)
})

test('da integrare: giro 1 manda le lacune al teammate, giro 2 accetta e le annota', async ($, on) => {
  const state = world(on, teammate)
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  await turnEnd($, 'v1', 'LACUNE: manca la verifica\nVERDETTO: da integrare')
  expect(state.sends.length).toBe(1)
  // Nell'evento l'indirizzo {agentId} arriva come id.
  expect(state.sends[0]?.to).toBe('a1')
  expect(state.sends[0]?.text).toContain('manca la verifica')
  expect(state.files.get(FILE)).toContain('status: ready')
  expect(state.files.get(FILE)).toContain('rounds: 1')
  // il teammate corregge (e rimette ready senza il contatore): secondo giro
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  expect(state.spawns.length).toBe(2)
  await turnEnd($, 'v2', 'LACUNE: manca ancora il file\nVERDETTO: da integrare')
  const text = state.files.get(FILE) ?? ''
  expect(text).toContain('status: validated')
  expect(text).toContain('rounds: 2')
  expect(text).toContain('## Lacune segnalate dal validatore')
  expect(text).toContain('manca ancora il file')
  expect(state.sends.length).toBe(1)
})

test('handoff riscritto durante la validazione: nuova validazione subito', async ($, on) => {
  const state = world(on, teammate)
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  expect(state.spawns.length).toBe(1)
  // il teammate riscrive l'handoff mentre v1 lavora; il suo fine turno è bloccato da `checking`
  state.files.set(FILE, ready().replace('Fare x.', 'Fare y.'))
  await turnEnd($, 'a1')
  expect(state.spawns.length).toBe(1)
  await turnEnd($, 'v1', 'LACUNE: nessuna\nVERDETTO: completo')
  expect(state.files.get(FILE)).not.toContain('status: validated')
  expect(state.spawns.length).toBe(2)
  expect(state.toolCalls.filter(c => c.tool === 'TaskStop').length).toBe(0)
})

test('handoff cancellato durante la validazione: nessun rilancio', async ($, on) => {
  const state = world(on, teammate)
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  state.files.delete(FILE)
  await turnEnd($, 'v1', 'LACUNE: nessuna\nVERDETTO: completo')
  expect(state.spawns.length).toBe(1)
  expect(state.toolCalls.filter(c => c.tool === 'TaskStop').length).toBe(0)
  expect(state.logs.join('\n')).toContain('handoff del teammate a1 rimosso durante la validazione: nessun rilancio')
})

test('handoff riscritto durante il giro 2: niente 3° validatore, controllo scriptato e accettazione', async ($, on) => {
  const state = world(on, [...teammate, validator('v3')])
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  await turnEnd($, 'v1', 'LACUNE: manca la verifica\nVERDETTO: da integrare')
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  expect(validators(state).length).toBe(2)
  // riscritto mentre v2 lavora
  state.files.set(FILE, ready().replace('Fare x.', 'Fare y.'))
  await turnEnd($, 'v2', 'LACUNE: nessuna\nVERDETTO: completo')
  expect(validators(state).length).toBe(2)
  const text = state.files.get(FILE) ?? ''
  expect(text).toContain('status: validated')
  expect(text).toContain('Fare y.')
})

test('riscritto durante il giro 2 con lacune dello script: accettato con le lacune residue, niente 3° validatore', async ($, on) => {
  const state = world(on, [...teammate, validator('v3')])
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  state.files.set(FILE, ready().replace('Fare x.', 'Fare y.'))
  await turnEnd($, 'v1', 'LACUNE: nessuna\nVERDETTO: completo')
  expect(validators(state).length).toBe(2)
  // di nuovo riscritto (ancora giro 1), ora con una sezione mancante
  state.files.set(FILE, broken())
  await turnEnd($, 'v2', 'LACUNE: nessuna\nVERDETTO: completo')
  expect(validators(state).length).toBe(2)
  const text = state.files.get(FILE) ?? ''
  expect(text).toContain('status: validated')
  expect(text).toContain('## Lacune residue (controllo scriptato)')
  expect(text).toContain('sezione mancante: «## Strade escluse»')
  expect(state.sends.length).toBe(0)
})

test('il validatore non riceve note di zona: sta in ownAgents', async ($, on) => {
  const state = world(on, teammate)
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  expect((await step($, state, 125_000, 'v1')).length).toBe(0)
})

test('validatore annullato: il turno successivo del teammate rilancia la validazione, stesso giro', async ($, on) => {
  const state = world(on, teammate)
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  expect(state.spawns.length).toBe(1)
  await $.turn.complete({ ...(done('v1') as object), isAborted: true, reason: 'aborted' } as never)
  expect(state.files.get(FILE)).toContain('status: ready')
  await turnEnd($, 'a1')
  expect(state.spawns.length).toBe(2)
  await turnEnd($, 'v2', 'LACUNE: nessuna\nVERDETTO: completo')
  expect(state.files.get(FILE)).toContain('status: validated')
  expect(state.files.get(FILE)).toContain('rounds: 1')
})

test('tool.call di Agent: se $.state.set lancia, il risultato passa e il teammate non è lanciato due volte', async ($, on) => {
  const state = world(on)
  state.agentRecord = { status: 'teammate_spawned', agentId: 'a1', agent_id: 'a1', teammate_id: 'pose@t', name: 'pose', prompt: 'x' }
  on('state.set', () => {
    throw new Error('stato non scrivibile')
  })
  const result = await $.tool.call({ tool: 'Agent', name: 'pose', description: 'posa', prompt: 'x' } as never)
  expect(result.deny).toBeUndefined()
  expect(state.agentCalls).toBe(1)
})

// Stop e rilancio del teammate. Il motore non lascia a un plugin il tool Agent via $.tool.call:
// il rilancio passa da TaskStop (tool.call) e da $.agent.spawn.
const idleMate = () => [
  { id: 'a1', teammateId: 'pose@t', type: 'general-purpose', description: 'x', status: 'idle' },
  validator('v1'),
  validator('v2'),
]
// Lascia correre le promesse non attese (il prompt alla principale parte senza await).
const pause = async () => {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve()
}
const toolsCalled = (state: { toolCalls: Record<string, unknown>[] }) => state.toolCalls.map(call => call.tool)
const archived = (state: { files: Map<string, string> }) => [...state.files.keys()].filter(key => key.startsWith('.claude/handoff/archive/'))
// I rilanci: gli spawn che non sono validatori.
const restarted = (state: { spawns: { subagentType?: string; prompt: string; name?: string; description?: string }[] }) =>
  state.spawns.filter(spawn => spawn.subagentType !== 'auto-clear-context:handoff-validator')

// Il teammate `a1` avviato dal modello (input registrato in $.state).
const launched = async ($: Engine, state: ReturnType<typeof world>) => {
  state.agentRecord = { status: 'teammate_spawned', agentId: 'a1', agent_id: 'a1', teammate_id: 'pose@t', name: 'pose', prompt: 'x' }
  await $.tool.call({ tool: 'Agent', name: 'pose', subagent_type: 'general-purpose', model: 'haiku', description: 'posa', prompt: 'x' } as never)
  state.toolCalls.length = 0
}
// Un handoff pronto e il verdetto "completo" del validatore.
test('handoff validato e invariato rimesso ready: niente nuovo validatore', async ($, on) => {
  const state = world(on, teammate)
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  await turnEnd($, 'v1', 'LACUNE: nessuna\nVERDETTO: completo')
  const hash = /validated_hash: (fnv:\S+)/.exec(state.files.get(FILE) ?? '')?.[1]
  expect(hash).toBeDefined()
  expect(state.spawns.length).toBe(1)
  // il teammate rimette ready senza toccare il corpo: la mod non rilancia il validatore
  state.files.set(FILE, ready(`validated_hash: ${hash}\n`))
  await turnEnd($, 'a1')
  expect(state.spawns.length).toBe(1)
  expect(state.files.get(FILE)).not.toContain('status: ready')
})

test('handoff rimesso ready con corpo cambiato: rivalida come prima', async ($, on) => {
  const state = world(on, teammate)
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  await turnEnd($, 'v1', 'LACUNE: nessuna\nVERDETTO: completo')
  const hash = /validated_hash: (fnv:\S+)/.exec(state.files.get(FILE) ?? '')?.[1]
  state.files.set(FILE, ready(`validated_hash: ${hash}\n`).replace('Fare x.', 'Fare y.'))
  await turnEnd($, 'a1')
  expect(state.spawns.length).toBe(2)
})

const validate = async ($: Engine, state: ReturnType<typeof world>, text = ready(), validatorId = 'v1') => {
  state.files.set(FILE, text)
  await turnEnd($, 'a1')
  await turnEnd($, validatorId, 'LACUNE: nessuna\nVERDETTO: completo')
}

test('handoff validato, teammate idle: TaskStop, poi rilancio con l input originale e l handoff; pending rimosso, copia in archive', async ($, on) => {
  const state = world(on, idleMate())
  await launched($, state)
  await validate($, state)
  expect(toolsCalled(state)).toEqual(['TaskStop'])
  expect(state.toolCalls[0]).toMatchObject({ task_id: 'a1' })
  const [call, ...others] = restarted(state)
  expect(others.length).toBe(0)
  expect(call).toMatchObject({ name: 'pose', subagentType: 'general-purpose', description: 'posa' })
  expect(call?.prompt).toContain('Fare x.')
  expect(state.files.get(FILE)).toBeUndefined()
  const [copy, ...rest] = archived(state)
  expect(rest.length).toBe(0)
  expect(state.files.get(copy ?? '')).toContain('status: validated')
  expect(call?.prompt).toContain(copy ?? 'nessuna copia')
  expect(state.prompts.length).toBe(0)
})

test('handoff di pausa validato, teammate idle: TaskStop e copia in archive, nessun rilancio né prompt al lead', async ($, on) => {
  const state = world(on, idleMate())
  await launched($, state)
  await validate($, state, ready('mode: pausa\n'))
  expect(toolsCalled(state)).toEqual(['TaskStop'])
  expect(state.toolCalls[0]).toMatchObject({ task_id: 'a1' })
  expect(restarted(state).length).toBe(0)
  expect(state.files.get(FILE)).toBeUndefined()
  const [copy, ...rest] = archived(state)
  expect(rest.length).toBe(0)
  expect(state.files.get(copy ?? '')).toContain('mode: pausa')
  await pause()
  expect(state.prompts.length).toBe(0)
  // Un altro fine turno non rilancia: il file non c'è più.
  await turnEnd($, 'a1')
  expect(restarted(state).length).toBe(0)
})

test('rimozione del pending rifiutata: il file si svuota e resta una riga di log', async ($, on) => {
  const state = world(on, idleMate())
  state.removeDenied = true
  await launched($, state)
  await validate($, state)
  expect(restarted(state).length).toBe(1)
  expect(state.files.get(FILE)).toBe('')
  expect(state.logs.some(line => line.includes('non rimosso (') && line.includes('svuotato'))).toBe(true)
})

test('senza input registrato: spawn con name, tipo e description della lista', async ($, on) => {
  const state = world(on, idleMate())
  await validate($, state)
  expect(toolsCalled(state)).toEqual(['TaskStop'])
  const [call, ...others] = restarted(state)
  expect(others.length).toBe(0)
  expect(call).toMatchObject({ name: 'pose', subagentType: 'general-purpose', description: 'x' })
  expect(call?.prompt).toContain('Fare x.')
  expect(state.files.get(FILE)).toBeUndefined()
})

test('il teammate rilanciato torna sotto il monitor, il validatore no; le mappe del vecchio id sono ripulite', async ($, on) => {
  const list: object[] = idleMate()
  const state = world(on, list)
  await launched($, state)
  // Contesto alto di a1 registrato dal turn.step, senza che la nota sia ancora uscita.
  state.tokens = 125_000
  const it = $.turn.step(stepInput('a1'))
  while (!(await it.next()).done);
  await validate($, state)
  expect(restarted(state).length).toBe(1)
  // a1 è fermato: il suo contesto è stato dimenticato, nessuna nota.
  expect((await $.tool.call(bash('a1'))).context ?? []).toEqual([])
  // Il nuovo teammate è in elenco e viene misurato; il validatore resta escluso.
  list.push({ id: 'a2', teammateId: 'pose@t', type: 'general-purpose', description: 'posa', status: 'running' })
  const [note] = await step($, state, 125_000, 'a2')
  expect(note).toContain('s1--a2.md')
  expect((await step($, state, 125_000, 'v1')).length).toBe(0)
})

test('lo stesso handoff non si rilancia due volte', async ($, on) => {
  const state = world(on, idleMate())
  await launched($, state)
  await validate($, state)
  expect(restarted(state).length).toBe(1)
  // Il teammate (ancora in elenco) riscrive lo stesso identico file validato.
  state.files.set(FILE, state.files.get(archived(state)[0] ?? '') ?? '')
  await turnEnd($, 'a1')
  expect(restarted(state).length).toBe(1)
  expect(toolsCalled(state)).toEqual(['TaskStop'])
  expect(state.logs.some(line => line.includes('ha già avuto il suo rilancio'))).toBe(true)
})

test('oltre maxClearsPerHour rilanci di a1 nell ora: nessun rilancio e una riga di log', { options: { maxClearsPerHour: 1 } }, async ($, on) => {
  const state = world(on, idleMate())
  await launched($, state)
  await validate($, state)
  expect(restarted(state).length).toBe(1)
  await validate($, state, ready('extra: 1\n'), 'v2')
  expect(restarted(state).length).toBe(1)
  expect(toolsCalled(state)).toEqual(['TaskStop'])
  expect(state.files.get(FILE)).toContain('status: validated')
  expect(state.logs.some(line => line.includes('limite di 1 rilanci'))).toBe(true)
})

test('teammate tornato running: nessun rilancio ora, al suo prossimo turn.complete sì', async ($, on) => {
  const list = idleMate()
  const state = world(on, list)
  await launched($, state)
  Object.assign(list[0] ?? {}, { status: 'running' })
  await validate($, state)
  expect(toolsCalled(state)).toEqual([])
  expect(restarted(state).length).toBe(0)
  expect(state.files.get(FILE)).toContain('status: validated')
  Object.assign(list[0] ?? {}, { status: 'idle' })
  await turnEnd($, 'a1')
  expect(toolsCalled(state)).toEqual(['TaskStop'])
  expect(restarted(state).length).toBe(1)
  expect(state.files.get(FILE)).toBeUndefined()
})

test('teammate ancora running in lista al suo turn.complete: è fermo, il rilancio parte', async ($, on) => {
  const list = idleMate()
  const state = world(on, list)
  await launched($, state)
  Object.assign(list[0] ?? {}, { status: 'running' })
  // Il validatore finisce mentre il teammate lavora: rilancio rimandato (stato letto da un altro evento).
  await validate($, state)
  expect(restarted(state).length).toBe(0)
  // Il turn.complete del teammate: la lista dice ancora running, ma il turno è finito.
  await turnEnd($, 'a1')
  expect(toolsCalled(state)).toEqual(['TaskStop'])
  expect(restarted(state).length).toBe(1)
  expect(state.files.get(FILE)).toBeUndefined()
})

test('handoff già validated al turn.complete del teammate ancora running in lista: rilancio subito', async ($, on) => {
  const list = idleMate()
  const state = world(on, list)
  await launched($, state)
  Object.assign(list[0] ?? {}, { status: 'running' })
  state.files.set(FILE, ready().replace('status: ready', 'status: validated'))
  await turnEnd($, 'a1')
  expect(toolsCalled(state)).toEqual(['TaskStop'])
  expect(restarted(state).length).toBe(1)
})

test('handoff scritto col percorso di una principale precedente (prima del /clear): validato e rilanciato', async ($, on) => {
  const state = world(on, idleMate())
  await launched($, state)
  const old = '.claude/handoff/pending/s0--a1.md'
  state.files.set(old, ready())
  await turnEnd($, 'a1')
  expect(state.spawns[0]?.prompt).toContain('s0--a1.md')
  await turnEnd($, 'v1', 'LACUNE: nessuna\nVERDETTO: completo')
  expect(toolsCalled(state)).toEqual(['TaskStop'])
  expect(restarted(state).length).toBe(1)
  expect(state.files.get(old)).toBeUndefined()
})

test('rilanciato fuori dal team (nessun teammateId): log, toast e un solo prompt alla principale', async ($, on) => {
  const state = world(on, idleMate())
  await launched($, state)
  state.isSpawnTeammate = false
  await validate($, state)
  await pause()
  expect(toolsCalled(state)).toEqual(['TaskStop'])
  expect(restarted(state).length).toBe(1)
  expect(state.prompts.length).toBe(1)
  expect(state.prompts[0]).toContain('non risulta un teammate')
  expect(state.prompts[0]).toContain('s1--a1.md')
  expect(state.toasts.some(toast => toast.includes('fuori dal team'))).toBe(true)
  expect(state.logs.some(line => line.includes('non risulta un teammate'))).toBe(true)
  expect(state.files.get(FILE)).toContain('status: validated')
  await turnEnd($, 'a1')
  await pause()
  expect(state.prompts.length).toBe(1)
  expect(restarted(state).length).toBe(1)
})

test('TaskStop rifiutato: nessun rilancio, un prompt alla principale, un secondo turn.complete non ne manda altri', async ($, on) => {
  const state = world(on, idleMate())
  await launched($, state)
  state.denied.set('TaskStop', 'permesso negato')
  await validate($, state)
  await pause()
  expect(toolsCalled(state)).toEqual(['TaskStop'])
  expect(restarted(state).length).toBe(0)
  expect(state.prompts.length).toBe(1)
  expect(state.prompts[0]).toContain('pose')
  expect(state.prompts[0]).toContain('permesso negato')
  expect(state.prompts[0]).toContain('s1--a1.md')
  expect(state.files.get(FILE)).toContain('status: validated')
  await turnEnd($, 'a1')
  await pause()
  expect(toolsCalled(state)).toEqual(['TaskStop'])
  expect(state.prompts.length).toBe(1)
})

test('pausa con TaskStop rifiutato: il file resta, un solo prompt al lead che chiede di fermarlo senza rilanciarlo', async ($, on) => {
  const state = world(on, idleMate())
  await launched($, state)
  state.denied.set('TaskStop', 'permesso negato')
  await validate($, state, ready('mode: pausa\n'))
  await pause()
  expect(restarted(state).length).toBe(0)
  expect(state.files.get(FILE)).toContain('mode: pausa')
  expect(state.prompts.length).toBe(1)
  const text = String(state.prompts[0])
  expect(text).toContain('permesso negato')
  expect(text).toContain('s1--a1.md')
  expect(text).toContain('non rilanciarlo')
  await turnEnd($, 'a1')
  await pause()
  expect(toolsCalled(state)).toEqual(['TaskStop'])
  expect(state.prompts.length).toBe(1)
})

test('spawn del rilancio rifiutato: un solo prompt alla principale, il file resta validated', async ($, on) => {
  const state = world(on, idleMate())
  await launched($, state)
  state.files.set(FILE, ready())
  await turnEnd($, 'a1')
  state.denied.set('agent.spawn', 'limite di agenti')
  await turnEnd($, 'v1', 'LACUNE: nessuna\nVERDETTO: completo')
  await pause()
  expect(toolsCalled(state)).toEqual(['TaskStop'])
  expect(state.prompts.length).toBe(1)
  expect(state.prompts[0]).toContain('limite di agenti')
  expect(state.files.get(FILE)).toContain('status: validated')
  await turnEnd($, 'a1')
  await pause()
  expect(state.prompts.length).toBe(1)
})

test('TaskStop che lancia: un solo prompt alla principale, nessun rilancio', async ($, on) => {
  const state = world(on, idleMate())
  await launched($, state)
  state.throws.add('TaskStop')
  await validate($, state)
  await pause()
  expect(restarted(state).length).toBe(0)
  expect(state.prompts.length).toBe(1)
  expect(state.files.get(FILE)).toContain('status: validated')
})

test('catena di rilanci a1, a2, a3 dello stesso teammate: oltre maxClearsPerHour il successivo non parte', { options: { maxClearsPerHour: 2 } }, async ($, on) => {
  const list: object[] = [...idleMate(), validator('v3')]
  const state = world(on, list)
  const mate = (id: string) => ({ id, teammateId: 'pose@t', type: 'general-purpose', description: 'x', status: 'idle' })
  // Ogni rilancio dà un id nuovo (qui messo in elenco a mano) ma lo stesso name: il conteggio è del teammate.
  const hop = async (from: string, text: string) => {
    state.files.set(`.claude/handoff/pending/s1--${from}.md`, text)
    await turnEnd($, from)
    await turnEnd($, `v${from.slice(1)}`, 'LACUNE: nessuna\nVERDETTO: completo')
  }
  await hop('a1', ready('n: 1\n'))
  expect(restarted(state).length).toBe(1)
  list.push(mate('a2'))
  await hop('a2', ready('n: 2\n').replace('agent: a1', 'agent: a2'))
  expect(restarted(state).length).toBe(2)
  list.push(mate('a3'))
  state.spawns.length = 0
  state.toolCalls.length = 0
  await hop('a3', ready('n: 3\n').replace('agent: a1', 'agent: a3'))
  expect(restarted(state).length).toBe(0)
  expect(toolsCalled(state)).toEqual([])
  expect(state.files.get('.claude/handoff/pending/s1--a3.md')).toContain('status: validated')
  expect(state.logs.some(line => line.includes('limite di 2 rilanci'))).toBe(true)
})

// Clear della principale con agenti attivi.
const MAIN_FILE = '.claude/handoff/pending/s1.md'
const MAIN_VALIDATED = '---\nstatus: validated\nsession: s1\nrounds: 1\n---\n# Handoff\n\n## Prossimo passo immediato\nFare y.\n'
const mainDone = (turnId = 'm1') => ({ answer: 'ok', durationMs: 1, isAborted: false, turnId, reason: 'answer' }) as never
const mainStart = (turnId = 'm1') => ({ text: 'x', turnId }) as never
const running = () => [{ id: 'a1', type: 'general-purpose', description: 'x', status: 'running' }, validator('v1')]
const settled = async () => {
  for (let turn = 0; turn < 5; turn++) await pause()
}

test('principale con handoff validato e agente running: niente clear, una nota di pausa; poi l agente si ferma e il clear parte', async ($, on) => {
  const list = running()
  const state = world(on, list)
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  expect(state.commands).toEqual([])
  const [first, ...rest] = (await $.tool.call(bash('a1'))).context ?? []
  expect(rest.length).toBe(0)
  expect(first).toContain('la sessione principale riparte')
  expect((await $.tool.call(bash('a1'))).context ?? []).toEqual([])
  Object.assign(list[0] ?? {}, { status: 'idle' })
  await $.turn.complete(done('a1'))
  await settled()
  expect(state.commands).toEqual(['clear'])
  await $.turn.complete(done('a1'))
  await settled()
  expect(state.commands).toEqual(['clear'])
})

test('l ultimo agente risulta ancora running al suo turn.complete: il clear parte lo stesso', async ($, on) => {
  const state = world(on, running())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  expect(state.commands).toEqual([])
  await $.turn.complete(done('a1'))
  await settled()
  expect(state.commands).toEqual(['clear'])
})

test('principale ripartita durante il controllo del clear: nessun /clear, parte alla sua fine turno', async ($, on) => {
  const list = running()
  const state = world(on, list)
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  // Un prompt dell'utente fa ripartire la principale mentre tryClear legge l'handoff (dopo il controllo iniziale).
  let isFired = false
  state.beforeRead = {
    key: MAIN_FILE,
    action: async () => {
      isFired = true
      await $.turn.start(mainStart('m2'))
    },
  }
  await $.turn.complete(done('a1'))
  await settled()
  expect(isFired).toBe(true)
  expect(state.commands).toEqual([])
  expect(state.logs.some(line => line.includes('eseguo /clear'))).toBe(false)
  Object.assign(list[0] ?? {}, { status: 'idle' })
  await $.turn.complete(mainDone('m2'))
  await settled()
  expect(state.commands).toEqual(['clear'])
})

test('fine turno della principale che lancia: la principale non resta in un turno, il clear parte dall agente', async ($, on) => {
  const list = running()
  const state = world(on, list)
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.start(mainStart())
  state.throws.add('turn.complete')
  let error: unknown
  await $.turn.complete(mainDone()).catch((caught: unknown) => (error = caught))
  expect(error).toBeDefined()
  state.throws.delete('turn.complete')
  await $.turn.complete(done('a1'))
  await settled()
  expect(state.commands).toEqual(['clear'])
})

test('handoff della principale con agent: nel frontmatter (scritto da un agente): nessun clear', async ($, on) => {
  const state = world(on, idleMate())
  state.files.set(MAIN_FILE, MAIN_VALIDATED.replace('session: s1\n', 'session: s1\nagent: a1\n'))
  await $.turn.complete(mainDone())
  await settled()
  expect(state.commands).toEqual([])
  expect(state.logs.some(line => line.includes("è l'handoff di un agente"))).toBe(true)
})

test('il teammate idle e il validatore della mod non fanno rimandare il clear', async ($, on) => {
  const state = world(on, [...idleMate(), { id: 'v9', type: 'auto-clear-context:handoff-validator', description: 'v', status: 'running' }])
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  expect(state.commands).toEqual(['clear'])
})

test('principale in un turno: il turn.complete di un agente non avvia il clear', async ($, on) => {
  const list = running()
  const state = world(on, list)
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await $.turn.start(mainStart('m2'))
  Object.assign(list[0] ?? {}, { status: 'idle' })
  await $.turn.complete(done('a1'))
  await settled()
  expect(state.commands).toEqual([])
  await $.turn.complete(mainDone('m2'))
  await settled()
  expect(state.commands).toEqual(['clear'])
})

test('turn.complete di un agente senza handoff della principale: nessun clear', async ($, on) => {
  const state = world(on, idleMate())
  await $.turn.complete(done('a1'))
  await settled()
  expect(state.commands).toEqual([])
})

test('dopo 20 minuti di rinvio un solo avviso, senza forzare il clear', { options: { deliveredStopMinutes: 0 } }, async ($, on) => {
  // a2 resta running: il turn.complete di a1 alla fine non libera il clear.
  const state = world(on, [...running(), { id: 'a2', type: 'general-purpose', description: 'y', status: 'running' }])
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await $.tool.call(bash('a1'))
  expect(state.toasts).toEqual([])
  await state.clock.advance(19 * 60_000)
  await $.tool.call(bash('a1'))
  expect(state.toasts).toEqual([])
  await state.clock.advance(2 * 60_000)
  await $.tool.call(bash('a1'))
  await settled()
  expect(state.toasts.length).toBe(1)
  expect(state.toasts[0]).toContain('clear rimandato da 21 minuti')
  expect(state.logs.filter(line => line.includes('clear rimandato da 21 minuti')).length).toBe(1)
  await $.tool.call(bash('a1'))
  await $.turn.complete(done('a1'))
  await settled()
  expect(state.toasts.length).toBe(1)
  expect(state.commands).toEqual([])
})

test('opzione agents false: gli agenti non ricevono la nota di pausa', { options: { agents: false } }, async ($, on) => {
  const state = world(on, running())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  expect((await $.tool.call(bash('a1'))).context ?? []).toEqual([])
})

// Agenti dati attivi ma senza attività: non trattengono il clear oltre agentStaleMinutes.
const staleLogs = (state: { logs: string[] }) => state.logs.filter(line => line.includes('senza attività da'))

test('agente running senza attività da 30 minuti: log una volta e il clear parte dal timer, senza fini turno', async ($, on) => {
  const state = world(on, running())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  expect(state.commands).toEqual([])
  await state.clock.advance(30 * 60_000)
  await settled()
  expect(state.commands).toEqual(['clear'])
  const lines = staleLogs(state)
  expect(lines.length).toBe(1)
  expect(lines[0]).toContain('senza attività da 30 minuti')
})

test('agente con attività recente non è stantio', async ($, on) => {
  const state = world(on, running())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  await state.clock.advance(25 * 60_000)
  const it = $.turn.step(stepInput('a1'))
  while (!(await it.next()).done);
  await state.clock.advance(10 * 60_000)
  await settled()
  expect(state.commands).toEqual([])
  expect(staleLogs(state)).toEqual([])
})

test('agentStaleMinutes 0: nessuna scadenza', { options: { agentStaleMinutes: 0 } }, async ($, on) => {
  const state = world(on, running())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  await state.clock.advance(60 * 60_000)
  await settled()
  expect(state.commands).toEqual([])
  expect(staleLogs(state)).toEqual([])
})

test('timer con la principale in un turno: niente clear, parte alla sua fine turno', async ($, on) => {
  const state = world(on, running())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await $.turn.start(mainStart('m2'))
  await state.clock.advance(30 * 60_000)
  await settled()
  expect(state.commands).toEqual([])
  await $.turn.complete(mainDone('m2'))
  await settled()
  expect(state.commands).toEqual(['clear'])
})

// Handoff di un subagent ripreso dalla principale con un nuovo Agent.
const SUB_FILE = '.claude/handoff/pending/s1--a7.md'
const resumeCall = (path: string) =>
  ({ tool: 'Agent', subagent_type: 'general-purpose', description: 'ripresa', prompt: `Riprendi dall'handoff ${path} (repo C:/progetto)` }) as never
const resumedLogs = (state: { logs: string[] }) => state.logs.filter(line => line.includes('ripreso: segnato resumed'))

// Il file in pending/ resta leggibile (il subagent ripreso può leggerlo dopo che next si risolve), segnato resumed.
test("Agent con «Riprendi dall'handoff» di un subagent: pending segnato resumed col suo testo, copia in archive, una riga di log", async ($, on) => {
  const state = world(on)
  state.files.set(SUB_FILE, ready().replace('agent: a1', 'agent: a7'))
  const result = await $.tool.call(resumeCall(SUB_FILE))
  await settled()
  expect(result.deny).toBeUndefined()
  expect(state.agentCalls).toBe(1)
  expect(state.files.get(SUB_FILE)).toContain('status: resumed')
  expect(state.files.get(SUB_FILE)).toContain('Fare x.')
  const [copy, ...rest] = archived(state)
  expect(rest.length).toBe(0)
  expect(state.files.get(copy ?? '')).toContain('status: resumed')
  expect(state.files.get(copy ?? '')).toContain('Fare x.')
  const lines = resumedLogs(state)
  expect(lines.length).toBe(1)
  expect(lines[0]).toContain(`handoff dell'agente a7 ripreso: segnato resumed, copia in ${copy}`)
})

test("Agent rifiutato (deny): l'handoff resta in pending", async ($, on) => {
  const state = world(on)
  const text = ready().replace('agent: a1', 'agent: a7')
  state.files.set(SUB_FILE, text)
  state.denied.set('Agent', 'no')
  const result = await $.tool.call(resumeCall(SUB_FILE))
  await settled()
  expect(result.deny).toBeDefined()
  expect(state.agentCalls).toBe(1)
  expect(state.files.get(SUB_FILE)).toBe(text)
  expect(archived(state)).toEqual([])
  expect(resumedLogs(state)).toEqual([])
})

test('prompt con handoff della principale o file inesistente: nessuna archiviazione, nessun errore', async ($, on) => {
  const state = world(on)
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  const main = await $.tool.call(resumeCall(MAIN_FILE))
  const missing = await $.tool.call(resumeCall('.claude/handoff/pending/s1--zz.md'))
  await settled()
  expect(main.deny).toBeUndefined()
  expect(missing.deny).toBeUndefined()
  expect(state.agentCalls).toBe(2)
  expect(state.files.get(MAIN_FILE)).toBe(MAIN_VALIDATED)
  expect(archived(state)).toEqual([])
  expect(resumedLogs(state)).toEqual([])
})

test("Agent finito con isError: l'handoff resta in pending con status ready", async ($, on) => {
  const state = world(on)
  const text = ready().replace('agent: a1', 'agent: a7')
  state.files.set(SUB_FILE, text)
  state.errored.add('Agent')
  const result = await $.tool.call(resumeCall(SUB_FILE))
  await settled()
  expect(result.isError).toBe(true)
  expect(state.agentCalls).toBe(1)
  expect(state.files.get(SUB_FILE)).toBe(text)
  expect(archived(state)).toEqual([])
  expect(resumedLogs(state)).toEqual([])
})

// Timer della scadenza: i controlli che fa si vedono come letture dell'handoff della principale.
const mainReads = (state: { reads: Map<string, number> }) => state.reads.get(MAIN_FILE) ?? 0
const twoRunning = () => [...running(), { id: 'a2', type: 'general-purpose', description: 'y', status: 'running' }]
const agentStep = async ($: Engine, agentId: string) => {
  const it = $.turn.step(stepInput(agentId))
  while (!(await it.next()).done);
}

test('agente stantio che torna attivo trattiene di nuovo il clear e può essere riloggato', async ($, on) => {
  const state = world(on, twoRunning())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await state.clock.advance(20 * 60_000)
  await agentStep($, 'a2')
  // A 30 minuti a1 è stantio, a2 no.
  await state.clock.advance(10 * 60_000)
  await settled()
  const a1Logs = () => state.logs.filter(line => line.includes('agente a1 senza attività'))
  expect(a1Logs().length).toBe(1)
  expect(state.commands).toEqual([])
  // a1 torna attivo a 35: a 50 scade a2, a1 trattiene ancora il clear fino a 65.
  await state.clock.advance(5 * 60_000)
  await agentStep($, 'a1')
  await state.clock.advance(29 * 60_000)
  await settled()
  expect(state.commands).toEqual([])
  await state.clock.advance(60_000)
  await settled()
  expect(state.commands).toEqual(['clear'])
  expect(a1Logs().length).toBe(2)
})

test('più rinvii: un solo timer armato, il precedente non scatta', { options: { deliveredStopMinutes: 0 } }, async ($, on) => {
  const state = world(on, twoRunning())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await state.clock.advance(10 * 60_000)
  await agentStep($, 'a1')
  // Un nuovo rinvio (fine turno di a2) riarma il timer: scadenza a 40, la vecchia a 30 non deve scattare.
  await $.turn.complete(done('a2'))
  await settled()
  const before = mainReads(state)
  await state.clock.advance(25 * 60_000)
  await settled()
  expect(mainReads(state)).toBe(before)
  expect(state.commands).toEqual([])
})

test('resetDeferral cancella il timer: handoff tolto e rimesso, nessun controllo alla vecchia scadenza', async ($, on) => {
  const state = world(on, twoRunning())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  state.files.set(MAIN_FILE, '')
  await $.turn.complete(done('a2'))
  await settled()
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  const before = mainReads(state)
  await state.clock.advance(31 * 60_000)
  await settled()
  expect(mainReads(state)).toBe(before)
  expect(state.commands).toEqual([])
})

test('dopo il clear e session.end il timer non resta armato', async ($, on) => {
  const list = running()
  const state = world(on, list)
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  Object.assign(list[0] ?? {}, { status: 'idle' })
  await $.turn.complete(done('a1'))
  await settled()
  expect(state.commands).toEqual(['clear'])
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: { id: 's1' } } as never)
  await settled()
  const before = mainReads(state)
  await state.clock.advance(31 * 60_000)
  await settled()
  expect(mainReads(state)).toBe(before)
})

// L'id che la mod dà a un handoff (FNV-1a a 32 bit più la lunghezza, come fingerprint in register.tsx).
const handoffId = (text: string) => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `${hash.toString(16).padStart(8, '0')}${text.length.toString(16)}`
}

test("handoff che ha già avuto il suo clear durante il rinvio: il timer della scadenza è cancellato", { options: { deliveredStopMinutes: 0 } }, async ($, on) => {
  // Il rinvio arma il timer con un handoff; poi la principale lo riscrive con uno che ha già avuto il suo clear.
  const other = MAIN_VALIDATED.replace('Fare y.', 'Fare z.')
  const state = world(on, twoRunning(), { clears: [{ at: 0, handoff: handoffId(other) }] })
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  expect(state.logs.some(line => line.includes('clear rimandato'))).toBe(true)
  state.files.set(MAIN_FILE, other)
  await $.turn.complete(done('a2'))
  await settled()
  expect(state.logs.filter(line => line.includes('ha già avuto il suo clear')).length).toBe(1)
  const before = mainReads(state)
  await state.clock.advance(31 * 60_000)
  await settled()
  expect(mainReads(state)).toBe(before)
})

const panelMate = () => ({ id: 'w@t', teammateId: 'w@t', type: 'teammate', description: 'x', status: 'running', label: 'lavora', tokenCount: 10 })

test('teammate in pannello separato (id === teammateId) running e immobile per 30 minuti: scade e il clear parte', async ($, on) => {
  const state = world(on, [panelMate(), validator('v1')])
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  expect(state.commands).toEqual([])
  await state.clock.advance(30 * 60_000)
  await settled()
  expect(state.commands).toEqual(['clear'])
  expect(staleLogs(state).length).toBe(1)
})

test('teammate in pannello separato che cambia label o token: non scade finché si muove', async ($, on) => {
  const mate = panelMate()
  const state = world(on, [mate, validator('v1')])
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  await state.clock.advance(25 * 60_000)
  mate.tokenCount = 500
  await state.clock.advance(6 * 60_000)
  await settled()
  expect(state.commands).toEqual([])
  expect(staleLogs(state)).toEqual([])
  await state.clock.advance(30 * 60_000)
  await settled()
  expect(state.commands).toEqual(['clear'])
})

test('teammate in pannello separato con agentStaleMinutes 0: nessuna scadenza', { options: { agentStaleMinutes: 0 } }, async ($, on) => {
  const state = world(on, [panelMate(), validator('v1')])
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  await state.clock.advance(60 * 60_000)
  await settled()
  expect(state.commands).toEqual([])
  expect(staleLogs(state)).toEqual([])
})

test('agentStaleMinutes enorme: limitato a 1440 minuti', { options: { agentStaleMinutes: 100_000 } }, async ($, on) => {
  const state = world(on, running())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  await state.clock.advance(1440 * 60_000)
  await settled()
  expect(state.commands).toEqual(['clear'])
})

// Agenti che hanno già consegnato ma restano attivi (caso del 19/11: un subagent con il report dato e un suo
// processo in background): avviso subito, TaskStop dopo 2 minuti e clear, senza eventi nuovi.
const delivered = () => [
  { id: 'a1', type: 'animatore', description: 'wide-guard', status: 'running', taskStatus: 'completed', kind: 'local_agent' },
  validator('v1'),
]
const taskStops = (state: { toolCalls: Record<string, unknown>[] }) => state.toolCalls.filter(call => call.tool === 'TaskStop')

test('caso 19/11: subagent consegnato con processo in background, principale ferma: avviso, TaskStop e clear', async ($, on) => {
  const state = world(on, delivered())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  expect(state.commands).toEqual([])
  expect(state.toasts.length).toBe(1)
  expect(state.toasts[0]).toContain('wide-guard')
  expect(state.toasts[0]).toContain('TaskStop a1')
  expect(taskStops(state)).toEqual([])
  await state.clock.advance(2 * 60_000)
  await settled()
  expect(taskStops(state).map(call => call.task_id)).toEqual(['a1'])
  expect(state.toasts.some(text => text.includes('fermato') && text.includes('wide-guard'))).toBe(true)
  expect(state.logs.some(line => line.includes('fermato') && line.includes('wide-guard'))).toBe(true)
  expect(state.commands).toEqual(['clear'])
})

test('subagent che ha finito il turno ma resta running nella lista: consegnato anche senza taskStatus', async ($, on) => {
  const state = world(on, running())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  // La fine turno dell'agente arriva mentre la principale lavora (la sua notifica): nessun controllo lì.
  await $.turn.start(mainStart('m2'))
  await turnEnd($, 'a1')
  await settled()
  await $.turn.complete(mainDone('m2'))
  await settled()
  expect(state.commands).toEqual([])
  await state.clock.advance(2 * 60_000)
  await settled()
  expect(taskStops(state).map(call => call.task_id)).toEqual(['a1'])
  expect(state.commands).toEqual(['clear'])
})

test('subagent consegnato e poi ripreso (nuovo turno): non viene fermato', async ($, on) => {
  const state = world(on, running())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.start(mainStart('m2'))
  await turnEnd($, 'a1')
  await $.turn.start({ text: 'x', turnId: 't2', agentId: 'a1' } as never)
  await $.turn.complete(mainDone('m2'))
  await settled()
  await state.clock.advance(5 * 60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
  expect(state.commands).toEqual([])
})

test('agente al lavoro (non consegnato): nessun TaskStop, il clear aspetta', async ($, on) => {
  const state = world(on, running())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  await state.clock.advance(10 * 60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
  expect(state.commands).toEqual([])
})

test('TaskStop rifiutato: una sola richiesta alla principale con nome e comando, niente clear', async ($, on) => {
  const state = world(on, delivered())
  state.denied.set('TaskStop', 'negato')
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  await state.clock.advance(2 * 60_000)
  await settled()
  expect(state.prompts.length).toBe(1)
  expect(state.prompts[0]).toContain('wide-guard')
  expect(state.prompts[0]).toContain('TaskStop a1')
  expect(state.commands).toEqual([])
  await $.turn.complete(mainDone('m2'))
  await state.clock.advance(5 * 60_000)
  await settled()
  expect(state.prompts.length).toBe(1)
})

test('teammate con taskStatus completed non è trattato come consegnato', async ($, on) => {
  const state = world(on, [{ id: 'a1', teammateId: 'w@t', type: 'teammate', description: 'x', status: 'running', taskStatus: 'completed' }, validator('v1')])
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  await state.clock.advance(5 * 60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
})

test('consegnato con agentStaleMinutes 0: il timer dei 2 minuti parte lo stesso', { options: { agentStaleMinutes: 0 } }, async ($, on) => {
  const state = world(on, delivered())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  await state.clock.advance(2 * 60_000)
  await settled()
  expect(state.commands).toEqual(['clear'])
})

test('consegnato, avvisato e poi ripreso: nessun TaskStop e nessun ciclo del timer', async ($, on) => {
  const state = world(on, running())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.start(mainStart('m2'))
  await turnEnd($, 'a1')
  await $.turn.complete(mainDone('m2'))
  await settled()
  expect(state.toasts.length).toBe(1)
  await $.turn.start({ text: 'x', turnId: 't2', agentId: 'a1' } as never)
  await state.clock.advance(5 * 60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
  expect(state.commands).toEqual([])
})

test('consegnato con la principale in un turno allo scadere: TaskStop e clear solo a fine turno', async ($, on) => {
  const state = world(on, delivered())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  await $.turn.start(mainStart('m2'))
  await state.clock.advance(3 * 60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
  await $.turn.complete(mainDone('m2'))
  await settled()
  expect(taskStops(state).map(call => call.task_id)).toEqual(['a1'])
  expect(state.commands).toEqual(['clear'])
})

test('fine turno vista ma taskStatus running: non consegnato', async ($, on) => {
  const state = world(on, [{ id: 'a1', type: 'general-purpose', description: 'x', status: 'running', taskStatus: 'running' }, validator('v1')])
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.start(mainStart('m2'))
  await turnEnd($, 'a1')
  await $.turn.complete(mainDone('m2'))
  await settled()
  await state.clock.advance(5 * 60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
})

// 0.14.0: un agente che ha consegnato e resta vivo solo per un'attesa in background si ferma sempre, anche senza
// handoff (caso pokefootleague del 19/11 sera: «Ritocco demo A+B» su un until con sed BSD che non finiva mai).
const UNTIL = "until [ -n \"$(sed -n '/passed\\|failed\\|error/p' /tmp/out)\" ]; do sleep 3; done"
const ritocco = (extra: object = {}) => [
  { id: 'a1', type: 'general-purpose', description: 'Ritocco demo A+B', status: 'waiting', taskStatus: 'completed', kind: 'local_agent', ...extra },
]
const backgroundBash = (agentId: string, command = UNTIL) =>
  ({ tool: 'Bash', command, run_in_background: true, agentId }) as never
const mainNotes = async ($: Engine) => (await $.tool.call(bash())).context ?? []

test('caso 19/11 sera: consegnato con attesa infinita, nessun handoff: avviso, TaskStop a 5 minuti col comando e nota alla principale', async ($, on) => {
  const state = world(on, ritocco())
  await $.tool.call(backgroundBash('a1'))
  await turnEnd($, 'a1', 'Report: suite verde, c87233b8')
  await settled()
  expect(state.toasts.length).toBe(1)
  expect(state.toasts[0]).toContain('Ritocco demo A+B')
  expect(state.toasts[0]).toContain('5 minuti')
  expect(state.toasts[0]).toContain('until')
  await state.clock.advance(4 * 60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
  await state.clock.advance(60_000)
  await settled()
  expect(taskStops(state).map(call => call.task_id)).toEqual(['a1'])
  const stop = state.toasts.find(text => text.includes('fermato'))
  expect(stop).toContain('Ritocco demo A+B')
  expect(stop).toContain('until')
  expect(stop).toContain('5 minuti')
  expect(state.logs.some(line => line.includes('fermato') && line.includes('until'))).toBe(true)
  const [note, ...others] = await mainNotes($)
  expect(others.length).toBe(0)
  expect(note).toContain('Ritocco demo A+B')
  expect(note).toContain('a1')
  expect(note).toContain('until')
  expect(await mainNotes($)).toEqual([])
  expect(state.commands).toEqual([])
  // Fermato una volta: nessun secondo TaskStop.
  await state.clock.advance(30 * 60_000)
  await settled()
  expect(taskStops(state).length).toBe(1)
})

test('consegnato visto solo alla fine turno della principale (taskStatus completed): fermato a 5 minuti', async ($, on) => {
  const state = world(on, ritocco())
  await $.turn.complete(mainDone())
  await settled()
  expect(state.toasts.length).toBe(1)
  await state.clock.advance(5 * 60_000)
  await settled()
  expect(taskStops(state).map(call => call.task_id)).toEqual(['a1'])
})

test('consegnato con la principale in un turno: fermato lo stesso alla scadenza', async ($, on) => {
  const state = world(on, ritocco())
  await turnEnd($, 'a1')
  await $.turn.start(mainStart('m2'))
  await state.clock.advance(5 * 60_000)
  await settled()
  expect(taskStops(state).map(call => call.task_id)).toEqual(['a1'])
})

test('agente non consegnato con una shell in background: mai fermato', async ($, on) => {
  const state = world(on, [{ id: 'a1', type: 'general-purpose', description: 'x', status: 'waiting', taskStatus: 'running', kind: 'local_agent' }])
  await $.tool.call(backgroundBash('a1'))
  await $.turn.complete(mainDone())
  await settled()
  await state.clock.advance(120 * 60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
})

test('consegnato e ripreso prima della scadenza: non fermato', async ($, on) => {
  const state = world(on, running())
  await turnEnd($, 'a1')
  await settled()
  expect(state.toasts.length).toBe(1)
  await $.turn.start({ text: 'x', turnId: 't2', agentId: 'a1' } as never)
  await state.clock.advance(10 * 60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
})

test('deliveredStopMinutes 3: fermato a 3 minuti', { options: { deliveredStopMinutes: 3 } }, async ($, on) => {
  const state = world(on, ritocco())
  await turnEnd($, 'a1')
  await settled()
  expect(state.toasts[0]).toContain('3 minuti')
  await state.clock.advance(3 * 60_000)
  await settled()
  expect(taskStops(state).map(call => call.task_id)).toEqual(['a1'])
})

test('deliveredStopMinutes 0: nessun avviso e nessuno stop senza handoff', { options: { deliveredStopMinutes: 0 } }, async ($, on) => {
  const state = world(on, ritocco())
  await turnEnd($, 'a1')
  await state.clock.advance(60 * 60_000)
  await settled()
  expect(state.toasts).toEqual([])
  expect(taskStops(state)).toEqual([])
})

test('teammate trattenuto da una shell dopo la fine turno (waiting): fermato; idle no', async ($, on) => {
  const state = world(on, [
    { id: 't1', teammateId: 'ritocco@team', type: 'teammate', description: 'Ritocco', status: 'waiting', taskStatus: 'running', kind: 'in_process_teammate' },
    { id: 't2', teammateId: 'altro@team', type: 'teammate', description: 'Altro', status: 'idle', taskStatus: 'running', kind: 'in_process_teammate' },
  ])
  await $.tool.call(backgroundBash('t1'))
  await turnEnd($, 't1')
  await turnEnd($, 't2')
  await state.clock.advance(5 * 60_000)
  await settled()
  expect(taskStops(state).map(call => call.task_id)).toEqual(['t1'])
})

test('teammate waiting senza fine turno vista: non consegnato', async ($, on) => {
  const state = world(on, [{ id: 't1', teammateId: 'r@team', type: 'teammate', description: 'R', status: 'waiting', taskStatus: 'running', kind: 'in_process_teammate' }])
  await $.turn.complete(mainDone())
  await state.clock.advance(60 * 60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
})

test('TaskStop rifiutato senza handoff: una sola richiesta alla principale con nome, comando e TaskStop', async ($, on) => {
  const state = world(on, ritocco())
  state.denied.set('TaskStop', 'negato')
  await $.tool.call(backgroundBash('a1'))
  await turnEnd($, 'a1')
  await state.clock.advance(5 * 60_000)
  await settled()
  expect(state.prompts.length).toBe(1)
  expect(state.prompts[0]).toContain('Ritocco demo A+B')
  expect(state.prompts[0]).toContain('TaskStop a1')
  expect(state.prompts[0]).toContain('until')
  await $.turn.complete(mainDone('m2'))
  await state.clock.advance(30 * 60_000)
  await settled()
  expect(state.prompts.length).toBe(1)
})

// 0.18.0: un agente ripreso dopo la consegna, o che aspetta un lavoro ancora vivo, non si ferma.
// Caso pokefootleague del 13/12: «Integratore hook-verdetti + lega-livello2» consegna con SubagentHandback, il
// coordinatore lo riprende con un messaggio, lancia integra.sh e aspetta con un Monitor su /tmp/integ3.log.
// Caso del 14/12: «Integra brutal-swing» aspetta con `while kill -0 76360` un integra.sh ancora vivo.
const START = 1_000_000
const handback = (agentId: string) => ({ tool: 'SubagentHandback', message: 'rosso al passo prepara', agentId }) as never
const monitor = (agentId: string, command: string) => ({ tool: 'Monitor', command, description: 'attesa', timeout_ms: 600_000, agentId }) as never
const foreground = (agentId: string, command: string) => ({ tool: 'Bash', command, agentId }) as never
// La riga di `ps` del wrapper con cui il motore lancia un comando Bash.
const wrapper = (pid: number, command: string) =>
  `${pid} 1 /bin/zsh -c source /u/.claude/shell-snapshots/s.sh 2>/dev/null || true && eval '${command.replace(/'/g, "'\\''")}' < /dev/null && pwd -P >| /tmp/c-cwd`
const INTEG = "cd /p && UNISCI_BASE=/p/.worktrees tools/integra.sh hook-verdetti > /tmp/integ3.log 2>&1"
const WAIT_LOG = "n=0; until grep -qE '^(ESITO: (verde|rosso)|FATTO)' /tmp/integ3.log 2>/dev/null; do n=$((n+1)); [ $n -ge 800 ] && { echo SCADUTO; exit 1; }; sleep 3; done; tail -12 /tmp/integ3.log"
const WAIT_PID = "n=0; while kill -0 76360 2>/dev/null; do n=$((n+1)); [ $n -ge 190 ] && { echo SCADUTA; exit 1; }; sleep 3; done; echo FINITO; tail -30 /tmp/integra-bs-3.log"
const integratore = (description = 'Integratore hook-verdetti + lega-livello2') => [
  { id: 'a1', type: 'integratore', description, status: 'waiting', taskStatus: 'completed', kind: 'local_agent' },
]

test('caso 13/12: consegnato con SubagentHandback, ripreso e in attesa di integra.sh: nessun TaskStop', async ($, on) => {
  const state = world(on, integratore())
  await $.tool.call(handback('a1'))
  // Il messaggio del coordinatore lo riprende nello stesso giro: nessun turn.start, solo tool nuovi.
  await $.tool.call({ tool: 'Bash', command: INTEG, run_in_background: true, agentId: 'a1' } as never)
  await $.tool.call(monitor('a1', WAIT_LOG))
  await turnEnd($, 'a1', 'Il giro è in corso. Aspetto la notifica del Monitor.')
  await settled()
  await state.clock.advance(30 * 60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
  expect(state.toasts.some(text => text.includes('lo fermo'))).toBe(false)
})

test('caso 13/12: ripreso dopo la consegna, consegna di nuovo: fermato a 5 minuti', async ($, on) => {
  const state = world(on, integratore())
  await $.tool.call(handback('a1'))
  await $.tool.call(monitor('a1', WAIT_LOG))
  await turnEnd($, 'a1', 'Aspetto.')
  await settled()
  // La notifica del Monitor lo riprende: consegna di nuovo e chiude il turno.
  await $.turn.start({ text: 'notifica', turnId: 't2', agentId: 'a1' } as never)
  await $.tool.call(handback('a1'))
  await turnEnd($, 'a1', 'Report: verde')
  await settled()
  await state.clock.advance(5 * 60_000)
  await settled()
  expect(taskStops(state).map(call => call.task_id)).toEqual(['a1'])
})

test('consegnato, ripreso con un nuovo turno e di nuovo a fine turno senza SubagentHandback: non consegnato', async ($, on) => {
  const state = world(on, integratore())
  await $.tool.call(handback('a1'))
  await turnEnd($, 'a1')
  await $.turn.start({ text: 'riprendi', turnId: 't2', agentId: 'a1' } as never)
  await $.tool.call(monitor('a1', WAIT_LOG))
  await turnEnd($, 'a1', 'Aspetto.')
  await settled()
  await state.clock.advance(30 * 60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
})

test('caso 14/12: attesa con kill -0 su un pid vivo: nessun TaskStop finché il processo vive', async ($, on) => {
  const state = world(on, integratore('Integra brutal-swing'))
  state.ps = ['76360 1 /bin/bash tools/integra.sh brutal-swing', '76651 76360 python3 -m pytest -q'].join('\n')
  await $.tool.call(foreground('a1', 'tools/integra.sh brutal-swing > /tmp/integra-bs-3.log 2>&1'))
  await $.tool.call(monitor('a1', WAIT_PID))
  await turnEnd($, 'a1', 'Integra.sh sta girando (suite). Il Monitor mi riattiva alla fine.')
  await settled()
  await state.clock.advance(30 * 60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
  expect(state.logs.some(line => line.includes('76360'))).toBe(true)
  // Il processo finisce: lo stop torna alla scadenza normale.
  state.ps = ''
  await state.clock.advance(10 * 60_000)
  await settled()
  expect(taskStops(state).map(call => call.task_id)).toEqual(['a1'])
})

test('comando in background con figli di lavoro vivi: nessun TaskStop', async ($, on) => {
  const state = world(on, integratore())
  const command = 'tools/integra.sh hook-verdetti > /dev/null 2>&1'
  state.ps = [wrapper(500, command), '501 500 /bin/bash tools/integra.sh hook-verdetti', '502 501 python3 -m pytest -q'].join('\n')
  await $.tool.call({ tool: 'Bash', command, run_in_background: true, agentId: 'a1' } as never)
  await turnEnd($, 'a1')
  await settled()
  await state.clock.advance(30 * 60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
})

test('attesa su un file che cresce: nessun TaskStop', async ($, on) => {
  const state = world(on, integratore())
  await $.tool.call(monitor('a1', WAIT_LOG))
  await turnEnd($, 'a1')
  await settled()
  await state.clock.advance(4 * 60_000)
  state.stats.set('/tmp/integ3.log', START + 4 * 60_000)
  await state.clock.advance(60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
  // Il file smette di crescere: fermato alla scadenza successiva.
  await state.clock.advance(5 * 60_000)
  await settled()
  expect(taskStops(state).map(call => call.task_id)).toEqual(['a1'])
})

test('caso 19/11 sera con ps: il ciclo di attesa e i suoi sleep e sed non contano come lavoro, fermato', async ($, on) => {
  const state = world(on, ritocco())
  state.ps = [wrapper(700, UNTIL), '701 700 sleep 3', "702 700 /bin/zsh -c source /u/s.sh", "703 702 sed -n /passed\\|failed/p /tmp/out"].join('\n')
  state.stats.set('/tmp/out', START - 60 * 60_000)
  await $.tool.call(backgroundBash('a1'))
  await turnEnd($, 'a1', 'Report: suite verde, c87233b8')
  await settled()
  await state.clock.advance(5 * 60_000)
  await settled()
  expect(taskStops(state).map(call => call.task_id)).toEqual(['a1'])
})

test('ps che fallisce e file illeggibili: si ferma come prima', async ($, on) => {
  const state = world(on, integratore('Integra brutal-swing'))
  state.ps = undefined
  await $.tool.call(monitor('a1', WAIT_PID))
  await turnEnd($, 'a1')
  await settled()
  await state.clock.advance(5 * 60_000)
  await settled()
  expect(taskStops(state).map(call => call.task_id)).toEqual(['a1'])
})

test('fine turno della principale senza handoff non azzera il conto del consegnato', async ($, on) => {
  const state = world(on, ritocco())
  await turnEnd($, 'a1')
  for (let minute = 0; minute < 5; minute++) {
    await state.clock.advance(60_000)
    await $.turn.complete(mainDone(`m${minute}`))
    await settled()
  }
  expect(taskStops(state).map(call => call.task_id)).toEqual(['a1'])
})

test('teammate con una shell lanciata in un turno precedente, waiting dopo un turno senza shell: non fermato', async ($, on) => {
  const state = world(on, [{ id: 't1', teammateId: 'r@team', type: 'teammate', description: 'R', status: 'waiting', taskStatus: 'running', kind: 'in_process_teammate' }])
  await $.tool.call(backgroundBash('t1'))
  await turnEnd($, 't1')
  await $.turn.start({ text: 'x', turnId: 't2', agentId: 't1' } as never)
  await $.turn.complete(done('t1'))
  await state.clock.advance(60 * 60_000)
  await settled()
  expect(taskStops(state)).toEqual([])
})

// Con l'handoff validato in attesa del clear la principale non lancia agenti nuovi.
const spawnCall = (extra: object = {}) =>
  ({ tool: 'Agent', subagent_type: 'general-purpose', description: 'nuovo', prompt: 'fai', ...extra }) as never

test('clear rimandato: un Agent della principale è negato col motivo, senza arrivare al motore', async ($, on) => {
  const state = world(on, running())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  const calls = state.toolCalls.length
  const result = await $.tool.call(spawnCall())
  expect(result.deny).toContain('clear in attesa: non lanciare agenti nuovi')
  expect(state.toolCalls.length).toBe(calls)
})

test('clear rimandato: vale anche per i fork', async ($, on) => {
  const state = world(on, running())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  const result = await $.tool.call(spawnCall({ subagent_type: 'fork' }))
  expect(result.deny).toContain('clear in attesa')
})

test('senza clear rimandato l Agent della principale passa', async ($, on) => {
  const state = world(on, running())
  const result = await $.tool.call(spawnCall())
  expect(result.deny).toBeUndefined()
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  await $.turn.complete(done('a1'))
  await settled()
})

test('clear rimandato: l Agent di un altro agente non è negato', async ($, on) => {
  const state = world(on, running())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  const result = await $.tool.call(spawnCall({ agentId: 'a1' }))
  expect(result.deny).toBeUndefined()
})

test('blockAgentsWhileDeferred false: l Agent della principale passa anche col clear rimandato', { options: { blockAgentsWhileDeferred: false } }, async ($, on) => {
  const state = world(on, running())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  const result = await $.tool.call(spawnCall())
  expect(result.deny).toBeUndefined()
})

test('rinvio finito (clear eseguito): l Agent della principale passa di nuovo', async ($, on) => {
  const list = running()
  const state = world(on, list)
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  expect((await $.tool.call(spawnCall())).deny).toContain('clear in attesa')
  Object.assign(list[0] ?? {}, { status: 'idle' })
  await $.turn.complete(done('a1'))
  await settled()
  expect(state.commands).toEqual(['clear'])
  expect((await $.tool.call(spawnCall())).deny).toBeUndefined()
})

test('handoff riscritto ma ancora validato: il rinvio non riparte e l avviso dei 20 minuti resta coerente', { options: { deliveredStopMinutes: 0 } }, async ($, on) => {
  const state = world(on, twoRunning())
  state.files.set(MAIN_FILE, MAIN_VALIDATED)
  await $.turn.complete(mainDone())
  await settled()
  await state.clock.advance(15 * 60_000)
  state.files.set(MAIN_FILE, MAIN_VALIDATED.replace('Fare y.', 'Fare z.'))
  await $.turn.complete(mainDone('m2'))
  await settled()
  expect(state.logs.filter(line => line.includes('validato, ma')).length).toBe(1)
  await state.clock.advance(6 * 60_000)
  await $.tool.call(bash('a1'))
  await settled()
  expect(state.toasts.length).toBe(1)
  expect(state.toasts[0]).toContain('clear rimandato da 21 minuti')
})
