// Controllo scriptato di un handoff, prima del validatore: sezioni, frontmatter, dimensione,
// percorsi citati in «Modifiche» e «Riferimenti», una prova per ogni voce di «Stato verificato» e «Fatto quando»,
// branch/HEAD e git status. Gratis, a differenza
// di un validatore. Regola: meglio non segnalare un backtick dubbio che bocciare un handoff buono.
import type { EngineInterface } from 'claude-code'

const REQUIRED = [
  'Obiettivo',
  "Vincoli dell'utente",
  'Stato verificato',
  'Modifiche',
  'Decisioni',
  'Strade escluse',
  'Ipotesi da verificare',
  'Task',
  'Metodo di coordinamento',
  'Riferimenti',
  'Verifica alla ripresa',
  'Prossimo passo immediato',
]
const PATH_SECTIONS = ['Modifiche', 'Riferimenti']
// Oltre SOFT_CHARS solo un avviso (accorciare per pochi caratteri costa più di quanto renda), oltre MAX_CHARS una lacuna.
const SOFT_CHARS = 9_000
const MAX_CHARS = 10_500

// Righe in cui un percorso può mancare di proposito: file rimossi, da creare, spostati; «Non committato» ha il suo controllo.
const SKIP_LINE = /rimoss|eliminat|cancellat|non esist|da creare|va creat|spostat|rinominat|removed|deleted|non committato/i
const NOT_PATH = /[\s*?[\]{}()<>$"'=,;|!^`\\]|:\/\//

const norm = (text: string) => text.replace(/[’‘]/g, "'").trim().toLowerCase()

const frontOf = (text: string) => /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ''
const fieldOf = (front: string, name: string) => {
  const value = new RegExp(`^${name}:[ \\t]*(.*)$`, 'm').exec(front)?.[1]?.trim()
  return value === undefined || value === '' ? undefined : value
}

// Le sezioni `## …` col loro testo: `lines` senza i blocchi di codice, `all` con tutto.
const sectionsOf = (text: string) => {
  const sections: { name: string; lines: string[]; all: string[] }[] = []
  let isFence = false
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      isFence = !isFence
      sections.at(-1)?.all.push(line)
      continue
    }
    if (isFence) {
      sections.at(-1)?.all.push(line)
      continue
    }
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading !== null) sections.push({ name: heading[1] ?? '', lines: [], all: [] })
    else if (/^#\s/.test(line)) sections.push({ name: '', lines: [], all: [] })
    else {
      sections.at(-1)?.lines.push(line)
      sections.at(-1)?.all.push(line)
    }
  }
  return sections
}

const BULLET = /^(?:[-*+]|\d+[.)])\s+/
const GOAL = /fatto quando/i
// Un criterio comincia una frase o ha i due punti: «il lavoro è fatto quando…» in mezzo alla prosa non lo è.
const GOAL_START = /(?:^|[.;:!?()\n])[\s*_>-]*fatto quando|fatto quando\**\s*(?:\([^)]*\))?\**\s*:/i
const GOAL_LINE = /^\**fatto quando/i
type Entry = { text: string; isBullet: boolean }

// Le voci di una sezione: ogni punto dell'elenco con le righe a capo, le sotto-voci e i blocchi di codice che lo
// seguono; fuori dagli elenchi, ogni paragrafo (e ogni riga che comincia con «Fatto quando»). I `###` separano.
const entriesOf = (lines: readonly string[]): Entry[] => {
  const entries: Entry[] = []
  let isFence = false
  let isNew = true
  for (const line of lines) {
    const isMark = /^\s*(```|~~~)/.test(line)
    const last = entries.at(-1)
    if (isFence || isMark) {
      if (isMark) isFence = !isFence
      if (last === undefined) entries.push({ text: line, isBullet: false })
      else last.text += `\n${line}`
      continue
    }
    const title = /^#{3,}\s+(.*)$/.exec(line)?.[1]
    if (title !== undefined) {
      if (GOAL_LINE.test(title)) entries.push({ text: title, isBullet: false })
      isNew = true
    } else if (line.trim() === '') {
      isNew = true
    } else if (BULLET.test(line)) {
      entries.push({ text: line.replace(BULLET, ''), isBullet: true })
      isNew = false
    } else if (last === undefined || GOAL_LINE.test(line) || (isNew && !/^\s/.test(line))) {
      entries.push({ text: line, isBullet: false })
      isNew = false
    } else {
      last.text += `\n${line}`
    }
  }
  return entries
}

// Il testo dopo «Fatto quando (…):».
const goalText = (text: string) => {
  const start = text.slice(text.search(GOAL_START))
  return start.slice(start.search(GOAL)).replace(/^fatto quando\**\s*(?:\([^)]*\))?[\s*]*:?[\s*]*/i, '')
}

// I criteri «Fatto quando» di «Obiettivo». Uno senza testo proprio prende il paragrafo che lo segue; se il testo manca
// o finisce coi due punti, anche le voci d'elenco seguenti.
const goalsOf = (entries: readonly Entry[]) =>
  entries.flatMap((entry, i) => {
    if (!GOAL_START.test(entry.text)) return []
    const parts = [goalText(entry.text)]
    let next = i + 1
    const isOpen = () => /^$|:\**$/.test(parts.join('\n').trim())
    const at = (index: number) => {
      const found = entries[index]
      return found === undefined || GOAL_START.test(found.text) ? undefined : found
    }
    const paragraph = at(next)
    if (parts[0]?.trim() === '' && paragraph?.isBullet === false) {
      parts.push(paragraph.text)
      next += 1
    }
    if (isOpen()) for (let item = at(next); item?.isBullet === true; item = at(++next)) parts.push(item.text)
    return [parts.join('\n').trim()]
  })

// Una prova forte: un comando, un tool, un commit, un URL, un blocco di codice, le parole dell'utente o come si è controllato.
const isCommand = (code: string) => /^[$\w./~-]+(?:=\S*)?\s+\S/.test(code) || /^(?:pytest|make|ruff|tsc|jest|vitest)$/.test(code)
const isTool = (code: string) => /^[a-z][a-z0-9-]*(?:_+[a-z0-9-]+)+$/i.test(code)
const isCommit = (code: string) => /^(?=.*\d)[0-9a-f]{7,40}$/i.test(code)
const BARE_COMMAND = /(?:^|[\s(:])(?:npm|npx|pnpm|yarn|git|gh|pytest|python3?|node|cargo|curl|grep)\s+[\w./-]+/
const SOURCE =
  /https?:\/\/|```|~~~|\bcommit\s+[0-9a-f]{7,40}\b|\b(?:SendMessage|screenshot|browser|in chat|vot[oi])\b|\butente\b[^.;]*\b(?:ha|hanno|conferm|approv|scel|rispo|dett|vist|sì)|\b(?:conferm|approv|scel|rispo|dett|vist|chiest)\w*[^.;]*\butente\b|\b(?:verificat|controllat|misurat|provat)\w*\s+(?:con|in|da|su)\b|\b(?:confronto con|esito d)/i
// Una prova debole, che richiede un esito esplicito: un file, una chiamata (`build("x")`) o un tool come `ListAgents`.
const isWeak = (code: string) => code.includes('/') || /\.[a-z][a-z0-9]{0,9}$/i.test(code) || /\w\(.*\)/.test(code) || /^(?:[A-Z][a-z]+){2,}$/.test(code)
// Un esito esplicito.
const OUTCOME =
  /→|->|=>|[≥≤]|\d|\b(?:verd[ei]|pass\w*|fallit\w*|failed|vuot[oaie]|pulit[oaie]|esist\w*|present[ei]|assent[ei]|success\w*|nessun\w*|ugual[ei]|identic\w*|ok|unit[oaie]|leggendo|vale|valgono)\b/i
// Ore e date non sono esiti; `n/m` è un conteggio se i due numeri sono uguali o se c'è una prova forte.
const TIMES = /\b\d{4}-\d{2}-\d{2}\S*|\b\d{1,2}[:.]\d{2}\b/g
const DATES = /\b(\d{1,2})\/(?!\1\b)\d{1,2}(?:\/\d{2,4})?\b/g
// Un fatto osservabile: basta a un «Fatto quando», che descrive qualcosa ancora da fare.
const OBSERVABLE =
  /\b(?:utente|(?:consegn|pubblic|push|committ|invi|salv|cre|install|rilasci|approv|conferm|complet)at[oaie]|scritt[oaie]|online|senza error[ei])\b/i

// La voce porta una prova con il suo esito? Nel dubbio sì: un handoff buono non deve restare fermo per una frase.
export const hasProof = (text: string) => {
  if (/^\W*(?:nessun[oa]?|niente|nulla|n\/a)\W*$/i.test(text) || /^\W*non (?:verificat|provat)|\bnon ancora\b/i.test(text)) return true
  const codes = [...text.matchAll(/`([^`\n]+)`/g)].map(match => (match[1] ?? '').trim())
  const prose = text.replace(/`[^`\n]+`/g, ' ').replace(TIMES, ' ')
  if (codes.some(code => isCommand(code) || isTool(code) || isCommit(code)) || BARE_COMMAND.test(prose) || SOURCE.test(text)) {
    return OUTCOME.test(prose) || (prose.match(/\p{L}{2,}/gu) ?? []).length >= 3
  }
  return OUTCOME.test(prose.replace(DATES, ' ')) && codes.some(isWeak)
}

// Un criterio di fine passa anche con un file atteso, un esito o un fatto osservabile, senza comando.
const hasGoal = (text: string) => {
  const prose = text.replace(TIMES, ' ').replace(DATES, ' ')
  return hasProof(text) || OUTCOME.test(prose) || OBSERVABLE.test(prose) || [...text.matchAll(/`([^`\n]+)`/g)].some(match => isWeak(match[1] ?? ''))
}

const quoted = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > 70 ? `${line.slice(0, 70).trimEnd()}…` : line
}

// Le voci di «Stato verificato» e i criteri «Fatto quando» senza comando (o prova equivalente) ed esito.
const proofGaps = (text: string, sections: ReturnType<typeof sectionsOf>) => {
  const entriesIn = (name: string) => sections.filter(section => norm(section.name).startsWith(norm(name))).flatMap(section => entriesOf(section.all))
  const gaps: string[] = []
  const state = entriesIn('Stato verificato')
  const bullets = state.filter(entry => entry.isBullet)
  // Senza elenco valgono i paragrafi, tranne quello che ne introduce un altro («Esiti:» prima di una tabella).
  const paragraphs = state.filter((entry, i) => i === state.length - 1 || !/:\**\s*$/.test(entry.text))
  for (const entry of bullets.length > 0 ? bullets : paragraphs) {
    if (!hasProof(entry.text)) {
      gaps.push(
        `«Stato verificato», voce senza comando ed esito: «${quoted(entry.text)}» (aggiungi \`comando\` → esito, o la fonte: tool, commit, parole dell'utente; se non è provata va in «Ipotesi da verificare»)`,
      )
    }
  }
  const goals = goalsOf(entriesIn('Obiettivo'))
  for (const goal of goals) {
    if (!hasGoal(goal)) gaps.push(`«Fatto quando» senza comando ed esito atteso: «${quoted(goal)}» (aggiungi \`comando\` → esito, il file atteso o il fatto osservabile)`)
  }
  if (goals.length === 0 && !GOAL.test(text) && sections.some(section => norm(section.name).startsWith('obiettivo'))) {
    gaps.push('manca «Fatto quando» in «Obiettivo»: aggiungi il criterio con comando ed esito atteso')
  }
  return gaps
}

// `a/b/c` → [`a/b/c`, `a/b`, `a`]
const ancestorsOf = (dir: string) => dir.split('/').map((_, i, parts) => parts.slice(0, parts.length - i).join('/')).filter(part => part !== '' && !part.startsWith('/'))
const dirOf = (path: string) => path.replace(/\/+$/, '').replace(/\/[^/]*$/, '')

// Il percorso di un backtick, o undefined se non sembra un percorso: via `:riga`/`:simbolo` e `#ancora`.
export const pathOf = (raw: string): string | undefined => {
  let path = raw.trim()
  const hash = path.indexOf('#')
  if (hash > 0) path = path.slice(0, hash)
  const colon = path.indexOf(':', 2)
  if (colon > 0) path = path.slice(0, colon)
  if (path === '' || NOT_PATH.test(path) || path.startsWith('-') || path.startsWith('~') || path.includes('...')) return undefined
  const last = path.replace(/\/+$/, '').split('/').at(-1) ?? ''
  const ext = /\.([A-Za-z][A-Za-z0-9]{0,9})$/.exec(last)?.[1]
  // Nomi nudi senza `/` (`register.tsx`, `SKILL.md`, `Node.js`): non si controllano, troppi falsi «non trovato».
  if (!path.includes('/')) return undefined
  if (path.replace(/\//g, '') === '') return undefined
  // Con `/`: un file con estensione, una cartella con `/` finale, o un percorso esplicito (assoluto, ./, ../).
  // Senza nessuno dei tre è più spesso un branch (`origin/main`) o un modulo (`claude-code/testing`).
  const isExplicit = path.startsWith('/') || path.startsWith('./') || path.startsWith('../')
  return ext !== undefined || path.endsWith('/') || isExplicit ? path : undefined
}

export type CitedPath = { path: string; section: string; near: string[] }

export const handoffChecks = (text: string) => {
  const gaps: string[] = []
  const notices: string[] = []
  const sections = sectionsOf(text)
  const names = sections.map(section => norm(section.name))
  for (const name of REQUIRED) {
    if (!names.some(found => found.startsWith(norm(name)))) gaps.push(`sezione mancante: «## ${name}»`)
  }
  const front = frontOf(text)
  const branch = fieldOf(front, 'branch')
  const head = fieldOf(front, 'head')
  if (branch === undefined) gaps.push('frontmatter senza branch')
  if (head === undefined && !/nessun repo/i.test(branch ?? '')) gaps.push('frontmatter senza head')
  if (text.length > MAX_CHARS) gaps.push(`handoff di ${text.length} caratteri: massimo 10.500`)
  else if (text.length > SOFT_CHARS) {
    notices.push(`handoff di ${text.length} caratteri, oltre i 9.000 consigliati ma accettato: non accorciarlo`)
  }
  gaps.push(...proofGaps(text, sections))
  const paths: CitedPath[] = []
  let isDeclaredClean = false
  for (const section of sections) {
    const wanted = PATH_SECTIONS.find(name => norm(section.name).startsWith(norm(name)))
    if (wanted === undefined) continue
    for (const line of section.lines) {
      const uncommitted = /non committat[oi]\s*:\s*(.*)$/i.exec(line)?.[1]
      if (wanted === 'Modifiche' && uncommitted !== undefined && /^[\s*_`"«]*nessuno\b/i.test(uncommitted)) isDeclaredClean = true
      if (SKIP_LINE.test(line)) continue
      const found = [...line.matchAll(/`([^`\n]+)`/g)].map(match => pathOf(match[1] ?? '')).filter((path): path is string => path !== undefined)
      const dirs = [...new Set(found.filter(path => path.includes('/')).map(path => dirOf(path)).filter(dir => dir !== ''))]
      for (const path of found) {
        if (paths.some(cited => cited.path === path)) continue
        paths.push({ path, section: wanted, near: dirs.filter(dir => dir !== dirOf(path)) })
      }
    }
  }
  return { gaps, notices, paths, branch, head, isDeclaredClean }
}

// I file di `git status --short`, senza `.claude/handoff/` (e `.claude/` intera quando git la riassume) né `.DS_Store`.
export const dirtyFiles = (porcelain: string) =>
  porcelain
    .split(/\r?\n/)
    .filter(line => line.length > 3)
    .map(line => {
      const rest = line.slice(3)
      const target = rest.includes(' -> ') ? (rest.split(' -> ').at(-1) ?? rest) : rest
      return target.trim().replace(/^"(.*)"$/, '$1')
    })
    .filter(path => path !== '' && path !== '.claude/' && !path.startsWith('.claude/handoff/') && !/(^|\/)\.DS_Store$/.test(path))

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const BEFORE = '(^|[\\s`(,;:"\'])'
const AFTER = '(?=[\\s`),;:."\']|$)'

// Il file sporco è citato: per intero, con una cartella madre (`tmp/`, `out/gallery/*`), o col solo nome.
export const isCited = (text: string, file: string) => {
  const clean = file.replace(/\/+$/, '')
  if (text.includes(clean)) return true
  const parts = clean.split('/')
  for (let i = parts.length - 1; i >= 1; i--) {
    const dir = escape(parts.slice(0, i).join('/'))
    if (new RegExp(`${BEFORE}${dir}/?(\\*[^\\s\`,;)]*)?${AFTER}`).test(text)) return true
  }
  const name = parts.at(-1) ?? ''
  return parts.length > 1 && name.includes('.') && new RegExp(`${BEFORE}${escape(name)}${AFTER}`).test(text)
}

const trimSlash = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '')
const join = (dir: string, path: string) => `${trimSlash(dir)}/${path.replace(/^\.\//, '')}`

type Git = { ok: boolean; out: string }
async function git($: EngineInterface, cwd: string, args: string[]): Promise<Git> {
  try {
    const run = await $.process.run(['git', ...args], { cwd, timeoutMs: 5000 })
    return { ok: run.exitCode === 0, out: run.stdout }
  } catch {
    return { ok: false, out: '' }
  }
}

// Esiste in uno dei posti? undefined se nessuna verifica è riuscita (rifiutata): allora non si segnala.
async function existsAny($: EngineInterface, candidates: string[]) {
  let isKnown = false
  for (const candidate of candidates) {
    try {
      if (await $.fs.exists(candidate)) return true
      isKnown = true
    } catch {
      // lettura rifiutata: non si sa
    }
  }
  return isKnown ? false : undefined
}

const sameHead = (a: string, b: string) => {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()]
  return Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x))
}

// Funzioni dichiarate (non espressioni): il motore segue $ oltre un import solo in una dichiarazione.
// Il controllo intero: testo, percorsi (cwd di chi scrive, poi radice del repo principale), branch/HEAD e git status nel cwd.
export async function checkHandoff($: EngineInterface, path: string, cwd: string): Promise<{ gaps: string[]; notices: string[] }> {
  const base = trimSlash(cwd)
  const file = path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) ? path : join(base, path)
  let text: string
  try {
    text = await $.fs.read(file)
  } catch {
    return { gaps: [`handoff non leggibile: ${file}`], notices: [] }
  }
  const checks = handoffChecks(text)
  const gaps = [...checks.gaps]
  const { notices } = checks
  const common = await git($, base, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  const commonDir = trimSlash(common.out.trim())
  const root = common.ok && commonDir.endsWith('/.git') && commonDir.length > 5 ? commonDir.slice(0, -5) : base
  for (const cited of checks.paths) {
    const isAbsolute = cited.path.startsWith('/')
    const dirs = [base, ...(root === base ? [] : [root])]
    // Anche dentro le cartelle degli altri percorsi della riga e nelle loro madri (`clip/scenes/posa.py` accanto a `footmon/render/vfx/save.py`).
    const nears = [...new Set(cited.near.flatMap(near => ancestorsOf(near)))]
    const candidates = isAbsolute
      ? [cited.path]
      : [...dirs.map(dir => join(dir, cited.path)), ...nears.flatMap(near => dirs.map(dir => join(join(dir, near), cited.path)))]
    if ((await existsAny($, candidates)) === false) gaps.push(`percorso non trovato: \`${cited.path}\` («${cited.section}»)`)
  }
  const branch = await git($, base, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (!branch.ok) return { gaps, notices }
  const current = branch.out.trim()
  if (checks.branch !== undefined && current !== 'HEAD' && checks.branch !== current) {
    gaps.push(`branch nel frontmatter «${checks.branch}», in git «${current}»`)
  }
  const head = await git($, base, ['rev-parse', '--short', 'HEAD'])
  if (head.ok && checks.head !== undefined && !sameHead(checks.head, head.out.trim())) {
    gaps.push(`head nel frontmatter «${checks.head}», in git «${head.out.trim()}»`)
  }
  // File sporchi non citati: lacuna solo se l'handoff dichiara l'albero pulito («Non committato: nessuno»);
  // altrimenti possono essere di altri (worktree condiviso).
  const status = checks.isDeclaredClean ? await git($, base, ['status', '--short']) : { ok: false, out: '' }
  if (status.ok) {
    for (const dirty of dirtyFiles(status.out)) {
      if (!isCited(text, dirty)) gaps.push(`file non committato e non citato: \`${dirty}\` (riga «Non committato» di «Modifiche»)`)
    }
  }
  return { gaps, notices }
}

// La risposta del tool check_handoff: l'esito, poi gli avvisi, che non chiedono correzioni.
export const checkLine = (gaps: readonly string[], notices: readonly string[]) =>
  [
    gaps.length === 0 ? 'controllo superato' : `lacune (${gaps.length}):\n${gaps.map(gap => `- ${gap}`).join('\n')}`,
    ...notices.map(notice => `avviso: ${notice}`),
  ].join('\n')
