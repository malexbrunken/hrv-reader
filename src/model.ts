export interface SessionTags {
  sleep: number | null
  soreness: number | null
  stress: number | null
  notes: string
}

/** When a ramp step started, in seconds from the start of the recording. */
export interface SessionStep {
  startSec: number
}

export interface Session {
  id: string
  startedAt: string
  durationSec: number
  source: 'bluetooth' | 'demo' | 'fit'
  deviceName: string | null
  batteryPercent: number | null
  meanHr: number | null
  rmssd: number | null
  lnRmssd: number | null
  score: number | null
  sdnn: number | null
  pnn50: number | null
  lf: number | null
  hf: number | null
  lfHf: number | null
  lfHfReliable: boolean
  sd1: number | null
  sd2: number | null
  beatsTotal: number
  beatsRemovedPct: number
  rawRr: number[]
  filteredRr: number[]
  /** Beat or notification times in ms, when the strap or the page recorded them. */
  beatTimesMs?: number[]
  /**
   * Absent on resting sessions saved before ramp tests existed.
   * `ramp` is a step test recorded for DFA a1 thresholds.
   */
  mode?: 'ramp'
  /** Step marks for a ramp. Omitted on resting sessions and on most imports. */
  steps?: SessionStep[]
  tags: SessionTags
}

/** Resting measurements stay on the trend. Ramp tests and FIT imports do not. */
export function isRestSession(session: Session): boolean {
  return session.mode !== 'ramp' && session.source !== 'fit'
}

export function sessionOrigin(session: Session): string {
  if (session.source === 'fit') return 'FIT'
  if (session.mode === 'ramp' && session.source === 'demo') return 'Demo ramp'
  if (session.mode === 'ramp') return 'Ramp'
  if (session.source === 'demo') return 'Demo'
  return 'Strap'
}

export function emptyTags(): SessionTags {
  return { sleep: null, soreness: null, stress: null, notes: '' }
}
