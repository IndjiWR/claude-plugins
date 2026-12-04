// Controllo scriptato di un handoff, prima del validatore: sezioni, frontmatter, dimensione,
// percorsi citati in «Modifiche» e «Riferimenti», branch/HEAD e git status. Gratis, a differenza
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
export const MAX_CHARS = 9_000

// Righe in cui un percorso può mancare di proposito: file rimossi, da creare, spostati; «Non committato» ha il suo controllo.
const SKIP_LINE = /rimoss|eliminat|cancellat|non esist|da creare|va creat|spostat|rinominat|removed|deleted|non committato/i
const NOT_PATH = /[\s*?[\]{}()<>$"'=,;|!^`\\]|:\/\//

const norm = (text: string) => text.replace(/[’‘]/g, "'").trim().toLowerCase()

const frontOf = (text: string) => /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ''
const fieldOf = (front: string, name: string) => {
  const value = new RegExp(`^${name}:[ \\t]*(.*)$`, 'm').exec(front)?.[1]?.trim()
  return value === undefined || value === '' ? undefined : value
}

// Le sezioni `## …` col loro testo (righe), senza i blocchi di codice.
const sectionsOf = (text: string) => {
  const sections: { name: string; lines: string[] }[] = []
  let isFence = false
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) {
      isFence = !isFence
      continue
    }
    if (isFence) continue
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading !== null) sections.push({ name: heading[1] ?? '', lines: [] })
    else if (/^#\s/.test(line)) sections.push({ name: '', lines: [] })
    else sections.at(-1)?.lines.push(line)
  }
  return sections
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
  if (text.length > MAX_CHARS) gaps.push(`handoff di ${text.length} caratteri: massimo 9.000`)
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
  return { gaps, paths, branch, head, isDeclaredClean }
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
export async function checkHandoff($: EngineInterface, path: string, cwd: string): Promise<{ gaps: string[] }> {
  const base = trimSlash(cwd)
  const file = path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) ? path : join(base, path)
  let text: string
  try {
    text = await $.fs.read(file)
  } catch {
    return { gaps: [`handoff non leggibile: ${file}`] }
  }
  const checks = handoffChecks(text)
  const gaps = [...checks.gaps]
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
  if (!branch.ok) return { gaps }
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
  return { gaps }
}

// La riga del tool check_handoff.
export const checkLine = (gaps: readonly string[]) =>
  gaps.length === 0 ? 'controllo superato' : `lacune (${gaps.length}):\n${gaps.map(gap => `- ${gap}`).join('\n')}`
