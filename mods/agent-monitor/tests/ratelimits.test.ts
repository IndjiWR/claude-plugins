import { expect, test } from 'claude-code/testing'

import { formatReset, hasLimits, limitColor, limitLine, limitsText, pickLimits } from '../hooks/ratelimits'

const RAW = [
  { kind: 'five_hour', percentUsed: 33, resetsAt: '2026-12-03T07:30:00.000Z' },
  { kind: 'seven_day', percentUsed: 2.5, resetsAt: '2026-12-10T06:00:00.000Z' },
  { kind: 'spend_limit', percentUsed: 10 },
]
const NOW = Date.parse('2026-12-03T05:00:00.000Z') // 06:00 a Roma
const ROME = -60 // getTimezoneOffset() a Roma in inverno

test('pickLimits tiene finestra di 5 ore e settimanale, scarta il resto', () => {
  expect(pickLimits(RAW)).toEqual({
    fiveHour: { percent: 33, resetsAt: Date.parse('2026-12-03T07:30:00.000Z') },
    sevenDay: { percent: 2.5, resetsAt: Date.parse('2026-12-10T06:00:00.000Z') },
  })
})

test('pickLimits: assente, vuoto o malformato dà oggetto vuoto o finestre senza reset', () => {
  expect(pickLimits(undefined)).toEqual({})
  expect(pickLimits([])).toEqual({})
  expect(pickLimits([{ kind: 'five_hour', percentUsed: NaN }])).toEqual({})
  expect(pickLimits([{ kind: 'five_hour', percentUsed: '3' as unknown as number }])).toEqual({})
  expect(pickLimits([{ kind: 'seven_day', percentUsed: 4, resetsAt: 'boh' }])).toEqual({ sevenDay: { percent: 4 } })
})

test('formatReset: solo ora se oggi (giorno locale), altrimenti giorno e data', () => {
  expect(formatReset(Date.parse('2026-12-04T00:00:00.000Z'), NOW, ROME)).toBe('ven 4/12 01:00')
  expect(formatReset(Date.parse('2026-12-03T07:30:00.000Z'), NOW, ROME)).toBe('08:30')
  expect(formatReset(Date.parse('2026-12-10T06:00:00.000Z'), NOW, ROME)).toBe('gio 10/12 07:00')
  expect(formatReset(Date.parse('2026-12-03T07:30:00.000Z'), NOW, 0)).toBe('07:30')
})

test('limitColor per soglia', () => {
  expect([0, 69.9, 70, 89.9, 90, 120].map(limitColor)).toEqual(['success', 'success', 'warning', 'warning', 'error', 'error'])
})

test('limitLine: barra, percentuale e reset', () => {
  const l = { percent: 33, resetsAt: Date.parse('2026-12-03T07:30:00.000Z') }
  expect(limitLine('5 ore', l, NOW, ROME, 10)).toBe('5 ore    ▕███▎      ▏  33% · reset 08:30')
})

test('limitLine: n/d se manca o se il reset è passato', () => {
  expect(limitLine('Settimana', undefined, NOW, ROME, 10)).toBe('Settimana n/d')
  const past = { percent: 80, resetsAt: NOW - 1000 }
  expect(limitLine('5 ore', past, NOW, ROME, 10)).toBe('5 ore     n/d · reset passato')
  expect(limitLine('5 ore', { percent: 7 }, NOW, ROME, 10)).toBe('5 ore    ▕▋         ▏   7%')
})

test('limitsText per il testo di /agenti; vuoto se nessuna finestra', () => {
  expect(limitsText({}, NOW, ROME)).toBe('')
  expect(limitsText(pickLimits(RAW), NOW, ROME)).toBe('Limiti d\'uso: 5 ore 33% (reset 08:30) · settimana 2.5% (reset gio 10/12 07:00)')
  expect(limitsText({ sevenDay: { percent: 4 } }, NOW, ROME)).toBe('Limiti d\'uso: 5 ore n/d · settimana 4%')
})

test('formatReset accetta lo scarto come funzione dell\'istante (ora legale)', () => {
  const summer = Date.parse('2027-04-01T06:00:00.000Z')
  expect(formatReset(summer, summer - 3_600_000, (ms) => (ms === summer ? -120 : -60))).toBe('08:00')
})

test('hasLimits', () => {
  expect(hasLimits(undefined)).toBe(false)
  expect(hasLimits({})).toBe(false)
  expect(hasLimits({ fiveHour: { percent: 0 } })).toBe(true)
})
