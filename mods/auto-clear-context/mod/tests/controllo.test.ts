import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { dirtyFiles, handoffChecks, isCited } from '../hooks/controllo'

const TOOL = 'mcp__auto-clear-context__check_handoff'

// Un handoff completo nel formato della skill; le opzioni sostituiscono le righe della loro sezione.
const handoff = (opts: { front?: string; goal?: string; state?: string; mods?: string; refs?: string; extra?: string } = {}) =>
  [
    '---',
    'status: ready',
    'agent: a1',
    opts.front ?? 'branch: feat/x\nhead: abc1234',
    '---',
    '# Handoff: prova',
    '',
    '## Obiettivo',
    opts.goal ?? 'Fare x.\n- Fatto quando: `npm test` → 0 falliti.',
    '',
    "## Vincoli dell'utente",
    '- "niente"',
    '',
    '## Stato verificato',
    opts.state ?? '- test: `npm test` → verdi',
    '',
    '## Modifiche',
    opts.mods ?? '- `src/a.ts:12`: cambiato.\n- Non committato: nessuno',
    '',
    '## Decisioni',
    '- nessuna',
    '',
    '## Strade escluse',
    '- nessuna',
    '',
    '## Ipotesi da verificare',
    '- nessuna',
    '',
    '## Task',
    '- [fatto] x',
    '',
    '## Metodo di coordinamento',
    '- Build e test: `npm test`',
    '',
    '## Riferimenti',
    opts.refs ?? '- `docs/spec.md`: la spec.',
    '',
    '## Verifica alla ripresa',
    '- `git status --short`: pulito',
    '',
    '## Prossimo passo immediato',
    'Aprire `src/a.ts`.',
    opts.extra ?? '',
  ].join('\n')

const pathsOf = (text: string) => handoffChecks(text).paths.map(p => p.path)

test('handoffChecks: handoff completo, nessuna lacuna; percorsi di Modifiche e Riferimenti senza :riga', () => {
  const checks = handoffChecks(handoff())
  expect(checks.gaps).toEqual([])
  expect(checks.branch).toBe('feat/x')
  expect(checks.head).toBe('abc1234')
  expect(pathsOf(handoff())).toEqual(['src/a.ts', 'docs/spec.md'])
})

test('handoffChecks: sezioni mancanti, frontmatter senza branch e head', () => {
  const short = handoff({ front: 'session: s1' }).replace(/## Strade escluse\n- nessuna\n/, '')
  const gaps = handoffChecks(short).gaps
  expect(gaps).toContain('sezione mancante: «## Strade escluse»')
  expect(gaps).toContain('frontmatter senza branch')
  expect(gaps).toContain('frontmatter senza head')
  // «Lavoro interrotto» non è obbligatoria
  expect(handoffChecks(handoff()).gaps.some(gap => gap.includes('Lavoro interrotto'))).toBe(false)
})

// Un handoff valido lungo esattamente `length` caratteri.
const sized = (length: number) => handoff({ extra: 'x'.repeat(length - handoff().length) })

test('handoffChecks: fino a 9.000 caratteri né avvisi né lacune', () => {
  expect(sized(9_000).length).toBe(9_000)
  expect(handoffChecks(sized(9_000))).toMatchObject({ gaps: [], notices: [] })
})

test('handoffChecks: da 9.001 a 10.500 caratteri un avviso che dice di non accorciare, nessuna lacuna', () => {
  for (const length of [9_001, 10_500]) {
    const { gaps, notices } = handoffChecks(sized(length))
    expect(gaps).toEqual([])
    expect(notices.length).toBe(1)
    expect(notices[0]).toContain(`${length} caratteri`)
    expect(notices[0]).toContain('non accorciarlo')
  }
})

test('handoffChecks: oltre 10.500 caratteri una lacuna, senza avviso', () => {
  const { gaps, notices } = handoffChecks(sized(10_501))
  expect(gaps).toEqual(['handoff di 10501 caratteri: massimo 10.500'])
  expect(notices).toEqual([])
})

test('handoffChecks: niente falsi positivi su comandi, simboli, glob, URL, branch e placeholder', () => {
  const mods = [
    "- `footmon/render/vfx/save.py`: `front_plan` con `MUDDY_SIDE`=3.0, `{\"style\":\"wave\"}`, `comet_touch(d, cx)`.",
    '- `tests/render/vfx/test_save.py` (`WAVES=("surf",)`), `test_golden.py` (pin).',
    '- `hooks/register.tsx:checkTeammate`, `hooks/agents.ts:140-162`, `README.md#sezione`.',
    '- Rimossi `mudfront` e `fango.py`; riportati con `git show $(git merge-base HEAD x):<file>`.',
    '- `out/gallery/bozze/nuova/` NON esiste ancora: va creata.',
    '- Merge di `indji/team-mosse` e `origin/main`; `out/gallery/*` rigenerati; `agent.spawn` e `$.fs.exists`.',
    '- Non committato: `out/gallery/x.mp4`, `tmp/`',
  ].join('\n')
  const refs = '- https://example.com/a.md, `https://example.com/b.md`, `/abs/path/file.md`, `~/x.md`, `<percorso>`, `docs/team/`'
  expect(pathsOf(handoff({ mods, refs }))).toEqual([
    'footmon/render/vfx/save.py',
    'tests/render/vfx/test_save.py',
    'hooks/register.tsx',
    'hooks/agents.ts',
    '/abs/path/file.md',
    'docs/team/',
  ])
})

test('handoffChecks: i nomi nudi senza `/` non si controllano', () => {
  const mods = '- `register.tsx`, `SKILL.md`, `Node.js`, `src/a.ts`: x\n- Non committato: nessuno'
  expect(pathsOf(handoff({ mods, refs: '- `README.md`' }))).toEqual(['src/a.ts'])
})

test('handoffChecks: blocchi di codice ignorati', () => {
  const mods = '- `src/a.ts`: x\n```\n`src/finto.ts`\n```\n- Non committato: nessuno'
  expect(pathsOf(handoff({ mods, refs: '- nessuno' }))).toEqual(['src/a.ts'])
})

test('dirtyFiles: git status --short, rinomine e virgolette; .claude/handoff, .claude/ e .DS_Store esclusi', () => {
  const out = [' M src/a.ts', '?? tmp/', 'R  old.ts -> new.ts', '?? "con spazio.md"', '?? .claude/', ' M .claude/handoff/pending/s1.md', '?? .DS_Store', '?? sub/.DS_Store', ''].join('\n')
  expect(dirtyFiles(out)).toEqual(['src/a.ts', 'tmp/', 'new.ts', 'con spazio.md'])
})

test('isCited: percorso intero, cartella madre (anche con glob), nome del file; non un fratello', () => {
  const text = 'Non committato: `out/gallery/*.mp4`, tmp/, `tests/render/vfx/test_golden.py`, data/vfx.json\n- docs/team/parallelo.md'
  expect(isCited(text, 'out/gallery/a.mp4')).toBe(true)
  expect(isCited(text, 'tmp/')).toBe(true)
  expect(isCited(text, 'tmp/sub/x.txt')).toBe(true)
  expect(isCited(text, 'data/vfx.json')).toBe(true)
  expect(isCited('modificato `test_golden.py`', 'tests/render/vfx/test_golden.py')).toBe(true)
  expect(isCited(text, 'docs/team/altro.md')).toBe(false)
  expect(isCited(text, 'data/vfx_block.json')).toBe(false)
})

// Il mondo del tool: file in `files` (percorsi assoluti), git simulato.
const world = (on: On, opts: { branch?: string; head?: string; status?: string; git?: boolean } = {}) => {
  const state = { files: new Map<string, string>(), exists: new Set<string>(), runs: [] as string[][] }
  on('session.id', () => ({ value: 's1' }))
  on('session.root', () => ({ value: '/repo/.claude/worktrees/wt' }))
  on('session.cwd', () => ({ value: '/repo/.claude/worktrees/wt' }))
  on('fs.read', (_, e) => {
    const text = state.files.get(e.path)
    return text === undefined ? { deny: `ENOENT ${e.path}` } : { value: text }
  })
  on('fs.exists', (_, e) => ({ value: state.exists.has(e.path.replace(/\/+$/, '')) || state.files.has(e.path) }))
  on('process.run', (_, e) => {
    state.runs.push([...e.argv])
    const args = e.argv.join(' ')
    const ok = (stdout: string) => ({ value: { exitCode: 0, stdout, stderr: '' } })
    if (opts.git === false) return { value: { exitCode: 128, stdout: '', stderr: 'not a git repository' } }
    if (args.includes('--git-common-dir')) return ok('/repo/.git\n')
    if (args.includes('--abbrev-ref')) return ok(`${opts.branch ?? 'feat/x'}\n`)
    if (args.includes('--short HEAD')) return ok(`${opts.head ?? 'abc1234'}\n`)
    if (args.startsWith('git status')) return ok(opts.status ?? '')
    return { value: { exitCode: 1, stdout: '', stderr: '' } }
  })
  on('ui.log', () => ({ value: undefined }))
  return state
}

const PATH = '/repo/.claude/handoff/pending/s1--a1.md'
const call = async ($: { tool: { call: (e: never) => Promise<{ result?: unknown }> } }, path = PATH) =>
  String((await $.tool.call({ tool: TOOL, path } as never)).result)

test('check_handoff: tutto a posto, una riga «controllo superato»', async ($, on) => {
  const state = world(on)
  state.files.set(PATH, handoff())
  state.exists.add('/repo/.claude/worktrees/wt/src/a.ts')
  // docs/spec.md sta nel repo principale, non nel worktree
  state.exists.add('/repo/docs/spec.md')
  expect(await call($)).toBe('controllo superato')
  // git nel cwd di chi chiama
  expect(state.runs.every(run => run.join(' ').startsWith('git '))).toBe(true)
})

test('check_handoff: tra 9.001 e 10.500 caratteri controllo superato con avviso, oltre lacuna', async ($, on) => {
  const state = world(on)
  state.exists.add('/repo/.claude/worktrees/wt/src/a.ts')
  state.exists.add('/repo/docs/spec.md')
  state.files.set(PATH, sized(9_001))
  const out = await call($)
  expect(out.startsWith('controllo superato\navviso: ')).toBe(true)
  expect(out).toContain('non accorciarlo')
  expect(out).not.toContain('lacune')
  state.files.set(PATH, sized(10_501))
  expect(await call($)).toBe('lacune (1):\n- handoff di 10501 caratteri: massimo 10.500')
})

test('check_handoff: percorso mancante, branch e head diversi, file sporco non citato', async ($, on) => {
  const state = world(on, { branch: 'main', head: 'fff0000', status: ' M src/a.ts\n?? src/nuovo.ts\n?? .claude/\n' })
  state.files.set(PATH, handoff())
  state.exists.add('/repo/.claude/worktrees/wt/src/a.ts')
  const out = await call($)
  expect(out).toContain('lacune (4)')
  expect(out).toContain('percorso non trovato: `docs/spec.md` («Riferimenti»)')
  expect(out).toContain('branch nel frontmatter «feat/x», in git «main»')
  expect(out).toContain('head nel frontmatter «abc1234», in git «fff0000»')
  expect(out).toContain('file non committato e non citato: `src/nuovo.ts`')
  expect(out).not.toContain('`src/a.ts`')
})

test('check_handoff: nome nudo inesistente non segnalato; head lungo e corto equivalenti', async ($, on) => {
  const state = world(on, { head: 'abc1234' })
  state.files.set(PATH, handoff({ front: 'branch: feat/x\nhead: abc12345', mods: '- `src/a.ts`, `b.ts`: x\n- Non committato: nessuno', refs: '- nessuno' }))
  state.exists.add('/repo/.claude/worktrees/wt/src/a.ts')
  expect(await call($)).toBe('controllo superato')
})

test('check_handoff: file sporchi non citati sono una lacuna solo con «Non committato: nessuno»', async ($, on) => {
  const state = world(on, { status: '?? src/altrui.ts\n' })
  state.exists.add('/repo/.claude/worktrees/wt/src/a.ts')
  state.exists.add('/repo/docs/spec.md')
  // l'handoff dichiara altri file non committati: i file sporchi possono essere di altri
  state.files.set(PATH, handoff({ mods: '- `src/a.ts:12`: cambiato.\n- Non committato: `src/mio.ts` (test rossi)' }))
  expect(await call($)).toBe('controllo superato')
  // riga assente: niente lacuna
  state.files.set(PATH, handoff({ mods: '- `src/a.ts:12`: cambiato.' }))
  expect(await call($)).toBe('controllo superato')
  // albero dichiarato pulito e non lo è: lacuna
  state.files.set(PATH, handoff({ mods: '- `src/a.ts:12`: cambiato.\n- Non committato: **nessuno**' }))
  expect(await call($)).toContain('file non committato e non citato: `src/altrui.ts`')
})

test('check_handoff: percorso relativo a una cartella madre di un altro percorso della riga', async ($, on) => {
  const state = world(on)
  state.files.set(PATH, handoff({ mods: '- `footmon/render/vfx/save.py`, `clip/scenes/posa.py:41`: x\n- Non committato: nessuno', refs: '- nessuno' }))
  state.exists.add('/repo/footmon/render/vfx/save.py')
  state.exists.add('/repo/footmon/render/clip/scenes/posa.py')
  expect(await call($)).toBe('controllo superato')
  state.files.set(PATH, handoff({ mods: '- `footmon/render/vfx/save.py`, `clip/scenes/manca.py`: x\n- Non committato: nessuno', refs: '- nessuno' }))
  expect(await call($)).toContain('percorso non trovato: `clip/scenes/manca.py`')
})

test('check_handoff: fuori da git niente controlli git; percorso relativo risolto nel cwd', async ($, on) => {
  const state = world(on, { git: false })
  state.files.set('/repo/.claude/worktrees/wt/h.md', handoff({ front: 'branch: nessun repo\nhead: -' }))
  state.exists.add('/repo/.claude/worktrees/wt/src/a.ts')
  state.exists.add('/repo/.claude/worktrees/wt/docs/spec.md')
  expect(await call($, 'h.md')).toBe('controllo superato')
})

test('check_handoff: file assente', async ($, on) => {
  world(on)
  expect(await call($, '/repo/nulla.md')).toContain('handoff non leggibile')
})

// Le lacune di una sola sezione: voci di «Stato verificato» o di «Fatto quando».
const stateGaps = (state: string) => handoffChecks(handoff({ state })).gaps
const goalGaps = (goal: string) => handoffChecks(handoff({ goal })).gaps

test('Stato verificato: ogni voce senza prova è una lacuna, con la voce citata e il rimedio', () => {
  const gaps = stateGaps('- Il parser è finito.\n- test: `npm test` → verdi\n- Memoria aggiornata (vedi Riferimenti).')
  expect(gaps.length).toBe(2)
  expect(gaps[0]).toContain('«Stato verificato»')
  expect(gaps[0]).toContain('Il parser è finito.')
  expect(gaps[0]).toContain('Ipotesi da verificare')
  expect(gaps[1]).toContain('Memoria aggiornata')
})

test('Stato verificato: un comando senza esito e un file citato senza esito sono lacune', () => {
  expect(stateGaps('- Test: `npm test`').length).toBe(1)
  expect(stateGaps('- Parser finito in `src/parser.ts`.').length).toBe(1)
  // «test nel repo» è prosa, non un comando.
  expect(stateGaps('- Repo senza remote. Nessun test nel repo dopo la rimozione.').length).toBe(1)
  // L'ora non è un esito.
  expect(stateGaps('- Attesa: `coordinatrice/attendi.sh` rilanciata alle 22:50.').length).toBe(1)
})

test('Stato verificato: prove equivalenti al comando non sono lacune', () => {
  for (const entry of [
    "- L'utente ha confermato in chat lo stile acquerello.",
    '- Pagina pubblicata (esito di `publish_files`): versione `17978-3157`.',
    '- Pagina online: https://claude.ai/artifact/abc, visibile solo al proprietario.',
    '- Report di fase 1: SendMessage alla coordinatrice → success true.',
    '- Mappa delle opzioni: 116 richieste, nessuna mancante (confronto con node).',
    '- Musica: 9 mp3 e `brani.json` in `web/lega/musica/`.',
    '- Parser unito nel commit `94aea0db3`, albero pulito.',
    '- `pytest tests/a.py` 4 verdi e `tests/b.py` 3 verdi.',
    '- npm test → 12 passati',
    '- NON verificato a occhio il rendering: vedi Ipotesi.',
    '- `ListAgents`: nessun teammate running.',
    '- Scena: `scenes.build("soak")` → evento a frame 10.',
    '- Test non ancora lanciati.',
    '- nessuno',
    'nessuno',
  ]) expect({ entry, gaps: stateGaps(entry) }).toEqual({ entry, gaps: [] })
})

test('Stato verificato: la prova può stare a capo, in una sotto-voce o in un blocco di codice', () => {
  expect(stateGaps('- La suite è verde sul ramo\n  del parser: `npm test`\n  → 12 passati')).toEqual([])
  expect(stateGaps('- Voti letti:\n  - `db_list` su risposte → 21 documenti\n  - stile: acquerello')).toEqual([])
  expect(stateGaps('- La suite è verde:\n```\nnpm test\n12 passati\n```\n- Parser finito.').length).toBe(1)
})

test('Stato verificato: senza elenco vale il paragrafo; la riga che introduce un elenco non conta', () => {
  expect(stateGaps('Il parser è finito.').length).toBe(1)
  expect(stateGaps('La suite passa: `npm test` → 12 verdi.')).toEqual([])
  expect(stateGaps('Tutto controllato oggi:\n- `npm test` → verdi')).toEqual([])
  expect(stateGaps('### Test\n1. `npm test` → verdi\n2. Parser finito.').length).toBe(1)
})

test('Fatto quando: assente, o senza un controllo, è una lacuna', () => {
  expect(goalGaps('Fare x.')).toEqual(['manca «Fatto quando» in «Obiettivo»: aggiungi il criterio con comando ed esito atteso'])
  const gaps = goalGaps('Fare x.\n- Fatto quando (parser): il parser funziona bene.\n- Fatto quando (test): `npm test` → 0 falliti.')
  expect(gaps.length).toBe(1)
  expect(gaps[0]).toContain('«Fatto quando»')
  expect(gaps[0]).toContain('il parser funziona bene')
})

test('Fatto quando: comandi, file attesi ed esiti osservabili passano; le altre righe di Obiettivo non contano', () => {
  for (const goal of [
    'Fare x, che serve a y.\n- Nota senza prova.\n- Fatto quando: `npm test` → 0 falliti.',
    'Fare x. Fatto quando: `npm test` dà 0 falliti.',
    '**Fatto quando**: esistono `docs/a.json` e `docs/b.md`.',
    '- Fatto quando il comando `npm test` passa.',
    '- Fatto quando (riepilogo): il testo è comparso in chat dopo il /clear.',
    "- Fatto quando (proposte): l'utente ha risposto alle due domande.",
    '- Fatto quando:\n- `npm test` → verdi\n- `npm run build` → ok',
    '- Fatto quando:\n  - `npm test` → verdi',
    '### Fatto quando\n- `npm test` → verdi',
  ]) expect({ goal, gaps: goalGaps(goal) }).toEqual({ goal, gaps: [] })
})

test('Fatto quando: un fatto osservabile basta, anche senza comando', () => {
  for (const goal of [
    "- Fatto quando: il PDF è consegnato all'utente.",
    '- Fatto quando: la suite è verde e il ramo è unito in main.',
    "- Fatto quando: l'utente dà l'ok alla bozza.",
    '- Fatto quando: il report è in `docs/report.md`.',
    '- Fatto quando: `claude plugin test .` senza errori.',
    '- Fatto quando: la pagina è pubblicata.',
  ]) expect({ goal, gaps: goalGaps(goal) }).toEqual({ goal, gaps: [] })
})

test('Fatto quando: il criterio può stare nel paragrafo o nell\'elenco che segue', () => {
  expect(goalGaps('Fare x.\n\n### Fatto quando\n`npm test` → verdi')).toEqual([])
  expect(goalGaps('### Fatto quando\n\nValgono queste:\n- `npm test` → verdi')).toEqual([])
  expect(goalGaps('Fatto quando valgono tutte queste cose:\n- `npm test` → verdi\n- `npm run build` → ok')).toEqual([])
  expect(goalGaps('### Fatto quando\nil parser funziona bene').length).toBe(1)
})

test('Fatto quando: la frase in mezzo alla prosa non è un criterio', () => {
  expect(goalGaps('Fare x: il lavoro è fatto quando lo dice il cuore.\n- Fatto quando: `npm test` → 0 falliti.')).toEqual([])
  expect(goalGaps('Fare x.\n- Parser, fatto quando: funziona bene.').length).toBe(1)
})

test('Stato verificato: conteggi n/m, commit senza backtick, letture e unioni sono prove', () => {
  for (const entry of [
    '- `npm test`: 12/12',
    '- `npm test`: 9/10',
    '- `tests/a.py`: 10/10',
    '- Commit 94aea0db3 sul ramo, albero pulito.',
    '- Verificato leggendo `src/a.ts`.',
    '- Letto `config.json`: la chiave `theme` vale `dark`.',
    '- Ramo `fix/parser-lento` unito in `main`.',
  ]) expect({ entry, gaps: stateGaps(entry) }).toEqual({ entry, gaps: [] })
  // Una data non è un esito.
  expect(stateGaps('- Parser finito in `src/parser.ts` il 21/12.').length).toBe(1)
})

test('Stato verificato: il paragrafo che introduce una tabella non conta, la tabella sì', () => {
  expect(stateGaps('Esiti dei controlli:\n\n| Controllo | Esito |\n|---|---|\n| `npm test` | 12 verdi |')).toEqual([])
  expect(stateGaps('Esiti dei controlli:\n\nIl parser è finito.').length).toBe(1)
})
