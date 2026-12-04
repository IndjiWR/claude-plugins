// Archivio dei pending: cosa togliere da .claude/handoff/pending/ del repo principale. Funzioni pure.

export type PendingEntry = { name: string; kind: string; size: number; mtimeMs: number; status?: string }
// `transcripts`: mtime del transcript di ogni sessione proprietaria trovato; undefined se non determinabili.
export type SweepContext = { now: number; session: string; agents: readonly string[]; transcripts?: ReadonlyMap<string, number> }
export type SweepPlan = { remove: string[]; consumed: string[]; old: string[] }

export const OLD_MS = 2 * 86_400_000
// Un resumed appena scritto: l'agente ripreso in background può non averlo ancora letto.
export const RESUMED_GRACE_MS = 3_600_000

// Il file è della sessione corrente o di un suo agente vivo: `<sessione>.md` o `<sessione>--<agente>.md`.
const isLive = (name: string, context: SweepContext) => {
  const [session = '', agent] = name.slice(0, -3).split('--')
  return session === context.session || (agent !== undefined && context.agents.includes(agent))
}

// La sessione proprietaria: l'id nel nome, prima di `--`.
export const ownerOf = (name: string) => name.slice(0, -3).split('--')[0] ?? ''

// Sessione proprietaria morta: il suo transcript c'è ed è fermo da oltre 2 giorni. Senza transcript non si sa: viva.
const isOwnerDead = (name: string, context: SweepContext) => {
  const mtime = context.transcripts?.get(ownerOf(name))
  return mtime !== undefined && context.now - mtime > OLD_MS
}

// Vuoti (già copiati in archive/ all'uso) da rimuovere; resumed e vecchi (oltre 2 giorni, sessione proprietaria
// col transcript fermo da oltre 2 giorni) da spostare in archive/. Mai pending.md, file non .md, file della
// sessione corrente o dei suoi agenti.
export const sweepPlan = (entries: readonly PendingEntry[], context: SweepContext): SweepPlan => {
  const plan: SweepPlan = { remove: [], consumed: [], old: [] }
  for (const entry of entries) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.md') || entry.name === 'pending.md') continue
    if (isLive(entry.name, context)) continue
    const age = context.now - entry.mtimeMs
    if (entry.size === 0) plan.remove.push(entry.name)
    else if (entry.status === 'resumed' && age >= RESUMED_GRACE_MS) plan.consumed.push(entry.name)
    else if (entry.status !== 'resumed' && age > OLD_MS && isOwnerDead(entry.name, context)) plan.old.push(entry.name)
  }
  return plan
}

// Il nome libero in archive/: lo stesso, o con suffisso -1, -2, … prima di .md.
export const archiveName = (name: string, existing: ReadonlySet<string>) => {
  if (!existing.has(name)) return name
  const base = name.replace(/\.md$/, '')
  for (let index = 1; ; index++) {
    const candidate = `${base}-${index}.md`
    if (!existing.has(candidate)) return candidate
  }
}
