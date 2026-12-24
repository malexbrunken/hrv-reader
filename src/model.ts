export interface SessionTags {
  sleep: number | null
  soreness: number | null
  stress: number | null
  notes: string
}

/**
 * When a ramp step started, in seconds from the start of the recording.
 * Guided treadmill ramps also store the planned and recorded speed.
 * Older sessions may only have `startSec`.
 */
export interface SessionStep {
  startSec: number
  index?: number
  label?: string
  isLeadIn?: boolean
  targetMph?: number
  actualMph?: number
  startElapsedSec?: number
  endElapsedSec?: number
}

/** Copy a ramp step, keeping guided-speed fields when they are present. */
export function copySessionStep(step: SessionStep): SessionStep | null {
  const start =
    typeof step.startElapsedSec === 'number' && Number.isFinite(step.startElapsedSec)
      ? step.startElapsedSec
      : step.startSec
  if (!Number.isFinite(start) || start < 0) return null
  const next: SessionStep = { startSec: start }
  if (typeof step.index === 'number' && Number.isFinite(step.index)) next.index = step.index
  if (typeof step.label === 'string' && step.label.trim()) next.label = step.label.trim().slice(0, 40)
  if (step.isLeadIn === true) next.isLeadIn = true
  if (typeof step.targetMph === 'number' && Number.isFinite(step.targetMph)) next.targetMph = step.targetMph
  if (typeof step.actualMph === 'number' && Number.isFinite(step.actualMph)) next.actualMph = step.actualMph
  if (typeof step.startElapsedSec === 'number' && Number.isFinite(step.startElapsedSec) && step.startElapsedSec >= 0) {
    next.startElapsedSec = step.startElapsedSec
  }
  if (typeof step.endElapsedSec === 'number' && Number.isFinite(step.endElapsedSec) && step.endElapsedSec >= start) {
    next.endElapsedSec = step.endElapsedSec
  }
  return next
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
