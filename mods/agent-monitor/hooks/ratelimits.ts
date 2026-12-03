// Limiti d'uso dell'abbonamento (finestra di 5 ore e settimanale), dai rateLimits di $.session.usage()
// e di session.measure: gli stessi dati di /usage, letti dalle risposte dell'API, senza chiamate al modello.
import type { UsageLimit, UsageLimits } from '../types'
import { bar } from './ledger'

export type { UsageLimit, UsageLimits }

type RawLimit = { kind: string; percentUsed: number; resetsAt?: string }

const KINDS: Record<string, keyof UsageLimits> = { five_hour: 'fiveHour', seven_day: 'sevenDay' }
const DAYS = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab']
const LABEL_W = 9

export function pickLimits(raw: readonly RawLimit[] | undefined): UsageLimits {
  const out: UsageLimits = {}
  for (const r of raw ?? []) {
    const key = KINDS[r.kind]
    if (!key || typeof r.percentUsed !== 'number' || !Number.isFinite(r.percentUsed)) continue
    const l: UsageLimit = { percent: r.percentUsed }
    const at = r.resetsAt ? Date.parse(r.resetsAt) : NaN
    if (!Number.isNaN(at)) l.resetsAt = at
    out[key] = l
  }
  return out
}

const two = (n: number) => String(n).padStart(2, '0')

// Scarto dal fuso come Date.getTimezoneOffset() (Roma d'inverno: -60), fisso o per istante (ora legale).
export type Offset = number | ((ms: number) => number)
export const localOffset: Offset = (ms) => new Date(ms).getTimezoneOffset()

export function formatReset(resetMs: number, nowMs: number, offsetMin: Offset): string {
  const off = typeof offsetMin === 'number' ? offsetMin : offsetMin(resetMs)
  const d = new Date(resetMs - off * 60_000)
  const n = new Date(nowMs - (typeof offsetMin === 'number' ? offsetMin : offsetMin(nowMs)) * 60_000)
  const hm = `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`
  if (d.toISOString().slice(0, 10) === n.toISOString().slice(0, 10)) return hm
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()}/${two(d.getUTCMonth() + 1)} ${hm}`
}

export function hasLimits(l: UsageLimits | undefined): l is UsageLimits {
  return !!l && (!!l.fiveHour || !!l.sevenDay)
}

export function limitColor(percent: number): 'success' | 'warning' | 'error' {
  return percent >= 90 ? 'error' : percent >= 70 ? 'warning' : 'success'
}

// Dato assente, o reset già passato (la percentuale è vecchia fino alla prossima risposta dell'API).
export function isStale(l: UsageLimit | undefined, nowMs: number): boolean {
  return !l || (l.resetsAt !== undefined && l.resetsAt <= nowMs)
}

export function limitLine(label: string, l: UsageLimit | undefined, nowMs: number, offsetMin: Offset, width: number): string {
  const head = label.padEnd(LABEL_W)
  if (!l) return `${head} n/d`
  if (isStale(l, nowMs)) return `${head} n/d · reset passato`
  const reset = l.resetsAt !== undefined ? ` · reset ${formatReset(l.resetsAt, nowMs, offsetMin)}` : ''
  return `${head}▕${bar(l.percent, 100, width)}▏ ${`${l.percent}%`.padStart(4)}${reset}`
}

export function limitsText(limits: UsageLimits, nowMs: number, offsetMin: Offset): string {
  if (!hasLimits(limits)) return ''
  const part = (label: string, l: UsageLimit | undefined) => {
    if (isStale(l, nowMs) || !l) return `${label} n/d`
    return l.resetsAt !== undefined ? `${label} ${l.percent}% (reset ${formatReset(l.resetsAt, nowMs, offsetMin)})` : `${label} ${l.percent}%`
  }
  return `Limiti d'uso: ${part('5 ore', limits.fiveHour)} · ${part('settimana', limits.sevenDay)}`
}
