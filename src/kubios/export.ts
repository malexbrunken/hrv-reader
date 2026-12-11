import type { Session } from '../model'
import { median } from '../hrv/stats'

/** Beats longer than this are treated as a missed-beat gap. */
export const DROPOUT_RR_MS = 2000
/** A beat this many times the local median is a likely artifact or gap. */
export const DROPOUT_MEDIAN_RATIO = 1.5
const MEDIAN_RADIUS = 2

export interface DropoutReport {
  count: number
  /** Indexes into rawRr that look like a gap or a bad interval. */
  indexes: number[]
}

/**
 * Flag likely Bluetooth dropouts in the raw series Kubios will correct.
 * A beat counts once if it is longer than 2000 ms, longer than 1.5× the
 * median of the surrounding beats, or (when notification times were stored)
 * the clock jumped farther than the interval itself.
 */
export function detectDropouts(rawRr: number[], beatTimesMs?: number[] | null): DropoutReport {
  const indexes: number[] = []
  const seen = new Set<number>()
  const mark = (index: number) => {
    if (index < 0 || index >= rawRr.length || seen.has(index)) return
    seen.add(index)
    indexes.push(index)
  }

  for (let i = 0; i < rawRr.length; i++) {
    const value = rawRr[i]
    if (value == null || !Number.isFinite(value)) continue
    if (value > DROPOUT_RR_MS) {
      mark(i)
      continue
    }
    const mid = localMedian(rawRr, i)
    if (mid != null && mid > 0 && value > mid * DROPOUT_MEDIAN_RATIO) mark(i)
  }

  if (beatTimesMs && beatTimesMs.length === rawRr.length) {
    for (let i = 1; i < beatTimesMs.length; i++) {
      const previous = beatTimesMs[i - 1]
      const current = beatTimesMs[i]
      const interval = rawRr[i]
      if (previous == null || current == null || interval == null) continue
      if (!Number.isFinite(previous) || !Number.isFinite(current) || !Number.isFinite(interval)) continue
      const gap = current - previous
      if (gap > Math.max(DROPOUT_RR_MS, interval * DROPOUT_MEDIAN_RATIO)) mark(i)
    }
  }

  return { count: indexes.length, indexes }
}

function localMedian(rawRr: number[], index: number): number | null {
  const window: number[] = []
  const start = Math.max(0, index - MEDIAN_RADIUS)
  const end = Math.min(rawRr.length - 1, index + MEDIAN_RADIUS)
  for (let j = start; j <= end; j++) {
    if (j === index) continue
    const value = rawRr[j]
    if (value != null && Number.isFinite(value)) window.push(value)
  }
  if (window.length === 0) return null
  return median(window)
}

/** Integer milliseconds, one per line, no header, newline-terminated. Uses raw RR. */
export function formatKubiosTxt(rawRr: number[]): string {
  if (rawRr.length === 0) return '\n'
  return `${rawRr.map((value) => String(Math.round(value))).join('\n')}\n`
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

/** Local-time stamp `YYYY-MM-DD-HHMM` from a session start. */
export function kubiosStamp(startedAt: string, now: Date = new Date(startedAt)): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`
}

/**
 * `hrv-YYYY-MM-DD-HHMM.txt` in local time. A second session in the same minute
 * becomes `hrv-YYYY-MM-DD-HHMM-2.txt`, then `-3`, and so on. Order is
 * startedAt, then id, so the names stay stable.
 */
export function assignKubiosFilenames(sessions: Session[]): Map<string, string> {
  const ordered = [...sessions].sort((a, b) => {
    const time = Date.parse(a.startedAt) - Date.parse(b.startedAt)
    if (time !== 0) return time
    return a.id.localeCompare(b.id)
  })
  const used = new Set<string>()
  const names = new Map<string, string>()
  for (const session of ordered) {
    const stamp = kubiosStamp(session.startedAt)
    let filename = `hrv-${stamp}.txt`
    let suffix = 2
    while (used.has(filename)) {
      filename = `hrv-${stamp}-${suffix}.txt`
      suffix += 1
    }
    used.add(filename)
    names.set(session.id, filename)
  }
  return names
}

export function kubiosFilename(session: Session, sessions: Session[]): string {
  return assignKubiosFilenames(sessions).get(session.id) ?? `hrv-${kubiosStamp(session.startedAt)}.txt`
}

export function kubiosJsonFilename(txtName: string): string {
  return txtName.replace(/\.txt$/, '.json')
}

export const KUBIOS_SHORT_NOTE = 'Kubios recommends 5+ min for frequency-domain results.'

export function kubiosShortSession(durationSec: number): boolean {
  return durationSec < 5 * 60
}

export function dropoutWarning(count: number): string | null {
  if (count <= 0) return null
  const noun = count === 1 ? 'dropout' : 'dropouts'
  return `${count} possible ${noun}, check artifact correction in Kubios`
}
