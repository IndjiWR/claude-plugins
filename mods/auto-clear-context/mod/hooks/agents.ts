// Funzioni pure per l'estensione agli agenti (subagent e teammate): soglie,
// percorsi, note, verdetto del validatore, frontmatter, prompt di ripresa.

export type Limits = { soft: number; hard: number; margin: number }
export type AgentKind = 'teammate' | 'subagent'

const HANDOFF_DIR = '.claude/handoff'

const NATURAL_POINTS = [
  'un sotto-task finito e verificato (test verdi o build ok)',
  'il risultato di un subagent appena integrato',
  'prima di aprire un file nuovo o di iniziare un sotto-task nuovo',
].join('; ')
const NEVER_POINTS = [
  'a metà di un edit o con modifiche su più file non ancora coerenti',
  'a metà di un debug (ipotesi in prova, test rossi non spiegati)',
  "con una richiesta di permesso o una domanda all'utente in sospeso",
].join('; ')

// Soglie di un agente in token assoluti, indipendenti dalla principale: dura almeno
// 30000 sopra la morbida, margine 30000 sopra la dura. Principale spenta o morbida 0: spento.
const AGENT_GAP = 30_000
export const agentLimits = (isMainOn: boolean, soft: number, hard: number): Limits => {
  if (!isMainOn || !(soft > 0)) return { soft: 0, hard: 0, margin: 0 }
  const realHard = hard > soft ? hard : soft + AGENT_GAP
  return { soft, hard: realHard, margin: realHard + AGENT_GAP }
}

export const agentZoneOf = (tokens: number, limits: Limits): 0 | 1 | 2 | 3 => {
  if (limits.soft <= 0 || tokens < limits.soft) return 0
  if (tokens >= limits.margin) return 3
  return tokens >= limits.hard ? 2 : 1
}

// Soglie della principale anche in token assoluti (morbida, dura almeno +30k, margine +30k, come per gli agenti):
// convertite in percentuale della finestra, per ogni livello vale la più bassa. Morbida in token 0, monitor
// spento o finestra ignota: restano le percentuali.
export const capByTokens = (limits: Limits, softTokens: number, hardTokens: number, window: number | undefined): Limits => {
  if (limits.soft <= 0 || !(softTokens > 0) || window === undefined || !(window > 0)) return limits
  const tokens = agentLimits(true, softTokens, hardTokens)
  const pct = (value: number) => Math.max(0.1, Math.round((value / window) * 1000) / 10)
  return {
    soft: Math.min(limits.soft, pct(tokens.soft)),
    hard: Math.min(limits.hard, pct(tokens.hard)),
    margin: Math.min(limits.margin, pct(tokens.margin)),
  }
}

// 196526 -> "197k"
export const formatK = (tokens: number) => `${Math.round(tokens / 1000)}k`

export const agentHandoffPath = (session: string, agentId: string) => `${HANDOFF_DIR}/pending/${session}--${agentId}.md`

// L'id dell'agente è la parte del nome file dopo "--".
const agentIdOf = (path: string) => /--([^/]+)\.md$/.exec(path)?.[1] ?? ''

// Passo fisso: l'agente committa i propri file prima di scrivere l'handoff.
export const COMMIT_STEP =
  "Prima di scrivere l'handoff committa i file che hai modificato tu, per nome (git add <file>…; mai git add -A né git add .; mai i file di .claude/handoff/), con un messaggio che dica il punto raggiunto. Se non puoi (test rossi, file in comune con altri, permesso negato, niente repo git), elenca nell'handoff, in «Modifiche», alla riga «Non committato», i file non committati e il motivo."

// Il modello d'handoff per un agente, letto dalle stesse fonti del flusso: da skills/handoff/SKILL.md la sezione
// «## Formato» (preambolo e blocco markdown, col frontmatter da agente), il passo «Raccogli i fatti» e «## Regole»,
// da agents/handoff-validator.md i punti numerati che il validatore controlla. '' se una fonte manca o non ha i marcatori: la nota rimanda alla skill.
export const handoffModel = (skillText: string, validatorText: string, agentId: string): string => {
  const skill = skillText.replace(/\r\n/g, '\n')
  const format = /^## Formato[ \t]*\n([\s\S]*?)^```markdown[ \t]*\n([\s\S]*?)^```[ \t]*$/m.exec(skill)
  // I punti del validatore: il primo blocco numerato dopo «Controlla questi punti».
  const after = /^Controlla questi punti[^\n]*\n([\s\S]*)/m.exec(validatorText.replace(/\r\n/g, '\n'))?.[1] ?? ''
  const points = /^\d+\. [^\n]*(?:\n(?:\d+\. |[ \t]+\S)[^\n]*)*/m.exec(after)?.[0] ?? ''
  if (format === null || points === '') return ''
  // Dalla skill anche il passo «Raccogli i fatti» (con le sue righe rientrate) e la sezione «## Regole».
  const facts = /^\d+\. (\*\*Raccogli i fatti[^\n]*(?:\n[ \t]+\S[^\n]*)*)/m.exec(skill)?.[1] ?? ''
  const rules = /^## Regole[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(skill)?.[1]?.trim() ?? ''
  const preamble = (format[1] ?? '').trim()
  const template = (format[2] ?? '')
    .replace(/^status: draft[ \t]*$/m, 'status: ready')
    .replace(/^session: .*$/m, `agent: ${agentId}`)
    // `mode: pausa` vale solo per la principale: niente rumore nella nota agli agenti.
    .replace(/^mode: .*\n/m, '')
    .trimEnd()
  return [
    `Modello d'handoff richiesto dal validatore (dalla skill auto-clear-context:handoff). ${preamble}`,
    ...(facts === '' ? [] : [`Prima di scrivere: ${facts}`]),
    '```markdown',
    template,
    '```',
    ...(rules === '' ? [] : ['Regole:', rules]),
    'Prima passa un controllo scriptato, e ogni sua lacuna ti rimanda indietro: tutte le sezioni, al più 10.500 caratteri (oltre 9.000 solo un avviso: non accorciare), percorsi esistenti in «Modifiche» e «Riferimenti», `branch`/`head` uguali a git, file sporchi alla riga «Non committato», una prova con esito (comando, o tool, commit, parole dell\'utente) per ogni voce di «Stato verificato» e di «Fatto quando».',
    'Poi il validatore controlla questi punti; ti rimanda indietro solo una mancanza che impedisce la ripresa:',
    points,
  ].join('\n')
}

const withModel = (model: string) => (model === '' ? '' : `\n\n${model}`)

const levels = (limits: Limits) => `${formatK(limits.soft)}/${formatK(limits.hard)}, margine di sicurezza a ${formatK(limits.margin)}`

// La nota che la mod allega a un agente quando il suo contesto entra in una zona.
// Con `model` (handoffModel) la nota rimanda al modello e lo accoda; senza, rimanda alla skill.
export const agentZoneNote = (kind: AgentKind, zone: 1 | 2 | 3, tokens: number, limits: Limits, path: string, type: string, model = ''): string => {
  const seen = `La mod auto-clear-context rileva il contesto di questo agente a ~${formatK(tokens)} token (soglie ${levels(limits)})`
  const when =
    zone === 3
      ? "Margine di sicurezza superato: l'handoff è previsto subito, anche fuori dai punti sicuri; il lavoro rimasto a metà va nella sezione «Lavoro interrotto»."
      : zone === 2
        ? `Zona dura: l'handoff è previsto al primo punto sicuro, completando l'azione atomica in corso. Non sono punti sicuri: ${NEVER_POINTS}.`
        : `Zona morbida: l'handoff è previsto al prossimo punto naturale: ${NATURAL_POINTS}. Non sono punti adatti: ${NEVER_POINTS}.`
  if (kind === 'teammate') {
    return [
      `${seen}.`,
      when,
      COMMIT_STEP,
      model === ''
        ? `Scrivi l'handoff in ${path} nel formato della skill auto-clear-context:handoff (stato, decisioni, file toccati, prossimo passo, «Verifica alla ripresa»), con nel frontmatter status: ready e agent: ${agentIdOf(path)}.`
        : `Scrivi l'handoff in ${path} con il modello qui sotto, tutte le sezioni obbligatorie, con nel frontmatter status: ready e agent: ${agentIdOf(path)}.`,
      `Non lanciare il validatore: lo fa la mod. Prima della riga HANDOFF verifica il file con \`test -s ${path}\`. Poi chiudi il turno con la sola riga «HANDOFF ${path}: la mod valida e rilancia questo teammate, non riprendere da solo».`,
      'La mod ferma questo teammate e lo rilancia con lo stesso nome, tipo e modello, dandogli l\'handoff come prompt.',
      'Se invece il lavoro va fermato (chiusura, spegnimento del PC, stop chiesto dal lead o dall\'utente), aggiungi mode: pausa nel frontmatter: la mod valida l\'handoff, lo archivia e ferma il teammate senza rilanciarlo.',
    ].join(' ') + withModel(model)
  }
  return [
    `${seen}.`,
    when,
    COMMIT_STEP,
    'Se il compito si chiude in pochi passi, finiscilo e rispondi come al solito.',
    model === ''
      ? `Altrimenti scrivi l'handoff in ${path} nel formato della skill auto-clear-context:handoff, con status: ready e agent: ${agentIdOf(path)} nel frontmatter, e controllalo da solo sui punti del validatore (ripartire dal solo file: obiettivo, decisioni, file, prossimo passo, verifica alla ripresa, nessun riferimento alla conversazione).`
      : `Altrimenti scrivi l'handoff in ${path} con il modello qui sotto, tutte le sezioni obbligatorie, con status: ready e agent: ${agentIdOf(path)} nel frontmatter, e controllalo da solo sui punti del validatore elencati sotto.`,
    `Prima della riga HANDOFF verifica il file con \`test -s ${path}\`.`,
    `La risposta finale è una sola riga per chi ti ha lanciato: HANDOFF ${path}: rilancia un subagent ${type} con prompt «Riprendi dall'handoff ${path}».`,
  ].join(' ') + withModel(model)
}

// Nota agli agenti attivi quando la principale sta per ripartire con /clear.
export const pauseNote = () =>
  [
    'La mod auto-clear-context: la sessione principale riparte (handoff validato, /clear in arrivo) appena gli agenti attivi finiscono.',
    "Chiudi il turno al prossimo punto naturale e manda il report a chi ti ha lanciato; se il tuo contesto è in zona, scrivi prima l'handoff come indicato dalla nota di zona.",
  ].join(' ')

// Il verdetto del validatore: righe LACUNE: … e VERDETTO: completo | da integrare.
export const parseVerdict = (answer: string): { isComplete: boolean; gaps: string } => {
  const verdict = /^\s*VERDETTO:\s*(.*)$/im.exec(answer)
  const verdictText = verdict?.[1] ?? ''
  const isComplete = verdict !== null && /\bcompleto\b/i.test(verdictText) && !/da integrare/i.test(verdictText)
  const gaps = /LACUNE:([\s\S]*?)(?=^\s*VERDETTO:|$(?![\s\S]))/m.exec(answer)?.[1]?.trim() ?? ''
  return { isComplete, gaps }
}

// Sostituisce o aggiunge campi nel frontmatter; senza frontmatter lo crea.
export const setFront = (text: string, fields: Record<string, string>): string => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  const lines = match ? (match[1] ?? '').split(/\r?\n/) : []
  const body = match ? text.slice(match[0].length) : text
  for (const [key, value] of Object.entries(fields)) {
    const at = lines.findIndex(line => line.startsWith(`${key}:`))
    if (at >= 0) lines[at] = `${key}: ${value}`
    else lines.push(`${key}: ${value}`)
  }
  return `---\n${lines.join('\n')}\n---\n${body}`
}

export const appendGaps = (text: string, gaps: string, heading = 'Lacune segnalate dal validatore') =>
  `${text.replace(/\s+$/, '')}\n\n## ${heading}\n${gaps}\n`
export const SCRIPT_GAPS = 'Lacune residue (controllo scriptato)'

// Prompt di ripresa del teammate rilanciato: la regola di RESUME, poi l'handoff.
export const agentResume = (handoff: string, archived: string) =>
  [
    `Sei un teammate rilanciato dalla mod auto-clear-context: il tuo contesto era pieno e hai scritto un handoff, validato (copia in ${archived}).`,
    "Prima di toccare il codice si lanciano i comandi della sezione «Verifica alla ripresa» e si confronta l'esito con quello atteso;",
    "poi il lavoro riprende dal prossimo passo indicato nell'handoff, dopo aver riletto i file che elenca.",
    '',
    'Handoff:',
    '',
    handoff,
  ].join('\n')

// Riserva: istruzioni alla principale quando la mod non riesce a fermare o rilanciare il teammate.
export const leadFallback = (name: string, path: string, reason: string) =>
  [
    `La mod auto-clear-context non è riuscita a rilanciare da sola il teammate «${name}» (${reason}); il suo handoff è validato in ${path}.`,
    `Fai così: 1) TaskStop sul teammate ${name}; 2) Agent con lo stesso name «${name}» nello stesso team, lo stesso tipo e lo stesso modello, e prompt «Riprendi dall'handoff ${path}».`,
  ].join(' ')

export const leadPauseFallback = (name: string, path: string, reason: string) =>
  `La mod auto-clear-context non è riuscita a fermare il teammate «${name}» (${reason}): il suo handoff di pausa è validato in ${path}. Fai TaskStop sul teammate ${name} e non rilanciarlo: si riprende più tardi da quel file.`

// Il comando della shell in attesa, per avvisi e note: tra «», al più 200 caratteri.
export const waitingOn = (command: string | undefined) =>
  command === undefined ? '' : ` in attesa di «${command.length > 200 ? `${command.slice(0, 200)}…` : command}»`

export const deliveredLeadNote = (name: string, agentId: string, reason: string, command?: string, holdsClear = true) =>
  holdsClear
    ? `La mod auto-clear-context non è riuscita a fermare il subagent «${name}» (${reason}): ha già consegnato il report ma resta attivo${waitingOn(command)} e trattiene il /clear dell'handoff validato. Fai TaskStop ${agentId} e chiudi il turno: il clear parte a fine turno.`
    : `La mod auto-clear-context non è riuscita a fermare l'agente «${name}» (${reason}): ha già consegnato il report ma resta attivo${waitingOn(command)}. Fai TaskStop ${agentId} (ferma anche la sua shell) e chiudi il turno.`

// La nota alla principale dopo lo stop di un agente consegnato, nel context del suo prossimo tool o prompt.
export const deliveredStoppedNote = (name: string, agentId: string, minutes: number, command?: string) =>
  `La mod auto-clear-context ha fermato con TaskStop l'agente «${name}» (${agentId}): aveva già consegnato il report ma restava attivo da ${minutes} minuti${waitingOn(command)}. Il suo report resta valido; se ti serviva quell'attesa, rilanciala con una scadenza.`

// Lavoro ancora vivo dietro l'attesa di un agente consegnato (0.18.0): i pid che i suoi comandi aspettano
// (`kill -0 N`, `ps -p N`, `wait N`, `lsof -p N`, `/proc/N`) e i file assoluti che citano.
export const waitedPids = (commands: readonly string[]): number[] => {
  const pids = new Set<number>()
  for (const command of commands) {
    for (const match of command.matchAll(/\b(?:kill\s+-(?:0|s\s+0)|ps\b[^;&|\n]*?\s-p|wait|lsof\s+-p)\s+(\d+)\b|\/proc\/(\d+)\b/g)) {
      const pid = Number(match[1] ?? match[2])
      if (pid > 1) pids.add(pid)
    }
  }
  return [...pids]
}

export const waitedFiles = (commands: readonly string[]): string[] => {
  const files = new Set<string>()
  for (const command of commands) {
    for (const match of command.matchAll(/(?:^|[\s'"=<>|(])(\/[^\s'"<>|;&()$*?]+)/g)) {
      const path = match[1] ?? ''
      if (!path.startsWith('/dev/') && /\/[^/]+\.[A-Za-z0-9]+$/.test(path)) files.add(path)
    }
  }
  return [...files]
}

// I programmi di un ciclo di attesa: non sono lavoro. Una shell è lavoro solo se esegue uno script.
const WAIT_TOOLS = new Set(['sleep', 'grep', 'egrep', 'fgrep', 'rg', 'sed', 'awk', 'tail', 'head', 'cat', 'kill', 'test', '[', 'wc', 'ls', 'pgrep', 'ps', 'date', 'echo', 'printf', 'true', 'false', 'stat', 'tr', 'cut', 'sort', 'uniq', 'tee', 'timeout', 'xargs', 'find', 'lsof'])
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish'])

const isWork = (command: string) => {
  const [first = '', second] = command.trim().split(/\s+/)
  const name = first.replace(/^-/, '').split('/').pop() ?? ''
  if (WAIT_TOOLS.has(name)) return false
  if (SHELLS.has(name)) return second !== undefined && !second.startsWith('-')
  return name !== ''
}

// Dall'uscita di `ps -o pid=,ppid=,command=`: il motivo per non fermare l'agente, se c'è. Un pid atteso
// ancora vivo, o un processo di lavoro sotto la shell di uno dei suoi comandi (trovata dal testo del
// comando nel wrapper `eval '…'` del motore); undefined se nulla è vivo.
export const liveWork = (ps: string, commands: readonly string[], pids: readonly number[]): string | undefined => {
  const rows = ps
    .split('\n')
    .map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map(match => ({ pid: Number(match[1]), ppid: Number(match[2]), command: match[3] ?? '' }))
  const short = (text: string) => (text.length > 80 ? `${text.slice(0, 80)}…` : text)
  for (const pid of pids) {
    const row = rows.find(candidate => candidate.pid === pid)
    if (row !== undefined) return `il processo ${pid} atteso è vivo (${short(row.command)})`
  }
  const children = new Map<number, typeof rows>()
  for (const row of rows) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row])
  for (const command of commands) {
    // Ancorata al wrapper del motore e, per i comandi corti, intera fino all'apice di chiusura: `ls` non
    // combacia con `ls -la` né con altre righe; sotto i 15 caratteri nessuna ricerca.
    const escaped = command.replace(/'/g, "'\\''")
    if (escaped.trim().length < 15) continue
    const key = escaped.length > 200 ? `eval '${escaped.slice(0, 200)}` : `eval '${escaped}'`
    const stack = rows.filter(row => row.command.includes(key))
    const seen = new Set<number>()
    while (stack.length > 0) {
      const row = stack.pop()
      if (row === undefined || seen.has(row.pid)) continue
      seen.add(row.pid)
      if (!row.command.includes(key) && isWork(row.command)) return `il comando ha un processo vivo: ${row.pid} ${short(row.command)}`
      stack.push(...(children.get(row.pid) ?? []))
    }
  }
  return undefined
}

// Un agente dato attivo ma senza eventi da `minutes` minuti è stantio. 0 spegne la scadenza.
export const isStale = (lastSeen: number, now: number, minutes: number): boolean =>
  minutes > 0 && now - lastSeen >= minutes * 60_000

// Il percorso e l'id dell'agente dell'handoff di un subagent in un prompt «Riprendi dall'handoff …»;
// undefined se manca o se è l'handoff di una principale (nome file senza "--").
// Con un percorso assoluto nel prompt (Unix o Windows) anche `absolute`, il file da leggere.
export const resumedHandoff = (prompt: string): { path: string; agentId: string; absolute?: string } | undefined => {
  const match = /Riprendi dall['’]handoff\s+(\S*?(\.claude\/handoff\/pending\/[^\s/]+\.md))/i.exec(prompt)
  const path = match?.[2]
  const agentId = path === undefined ? '' : agentIdOf(path)
  if (path === undefined || agentId === '') return undefined
  const full = match?.[1] ?? ''
  return /^(\/|[A-Za-z]:[\\/])/.test(full) ? { path, agentId, absolute: full } : { path, agentId }
}
