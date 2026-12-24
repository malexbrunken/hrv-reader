/** Treadmill speeds move in tenths of a mile per hour. */
export const MPH_STEP = 0.1
export const MPH_MIN = 1
export const MPH_MAX = 15

export const DEFAULT_LEAD_IN_MIN = 2
export const DEFAULT_LEAD_IN_MPH = 7.5
export const DEFAULT_STEP_MIN = 3
export const DEFAULT_CUSTOM_START_MPH = 8
export const DEFAULT_CUSTOM_INCREMENT_MPH = 0.3
export const DEFAULT_CUSTOM_STEP_COUNT = 11

/** Fast-runner ladder: 0.5 mph at first, then 0.3 mph through 6:20–5:13. */
export const DEFAULT_LADDER_MPH = [8.0, 8.5, 9.0, 9.5, 9.7, 10.0, 10.3, 10.6, 10.9, 11.2, 11.5] as const

export const LEAD_IN_MINUTES = [0, 1, 2, 3, 4, 5] as const
export const STEP_MINUTES = [3, 4, 5] as const
export const CUSTOM_INCREMENTS_MPH = [0.1, 0.2, 0.3, 0.4, 0.5] as const

export type RampProtocolMode = 'default' | 'custom'

export interface PlannedRampStep {
  index: number
  label: string
  isLeadIn: boolean
  targetMph: number
  durationSec: number
}

export interface RampProtocol {
  mode: RampProtocolMode
  leadInMin: number
  leadInMph: number
  stepMin: number
  startMph: number
  incrementMph: number
  stepCount: number
}

export function defaultRampProtocol(): RampProtocol {
  return {
    mode: 'default',
    leadInMin: DEFAULT_LEAD_IN_MIN,
    leadInMph: DEFAULT_LEAD_IN_MPH,
    stepMin: DEFAULT_STEP_MIN,
    startMph: DEFAULT_CUSTOM_START_MPH,
    incrementMph: DEFAULT_CUSTOM_INCREMENT_MPH,
    stepCount: DEFAULT_CUSTOM_STEP_COUNT,
  }
}

/** Snap a number onto a 0.1 grid without applying treadmill min/max. */
export function snapTenth(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 10) / 10
}

/** Snap a speed onto the treadmill’s 0.1 mph grid. */
export function roundMph(mph: number): number {
  if (!Number.isFinite(mph)) return MPH_MIN
  return clampMph(snapTenth(mph))
}

export function clampMph(mph: number): number {
  if (!Number.isFinite(mph)) return MPH_MIN
  const clamped = Math.min(MPH_MAX, Math.max(MPH_MIN, mph))
  return Math.round(clamped * 10) / 10
}

export function nudgeMph(mph: number, delta: number): number {
  return roundMph(roundMph(mph) + delta)
}

/** `9.5 mph` with one decimal, matching the treadmill display. */
export function formatMph(mph: number | null | undefined): string {
  if (mph == null || !Number.isFinite(mph)) return '—'
  return `${roundMph(mph).toFixed(1)} mph`
}

/**
 * Minutes per mile from treadmill speed.
 * Seconds are rounded to the nearest whole second: 8.5 mph → 7:04/mi.
 */
export function paceSecondsPerMile(mph: number): number | null {
  if (!Number.isFinite(mph) || mph <= 0) return null
  return Math.round(3600 / mph)
}

export function formatPace(mph: number | null | undefined): string {
  if (mph == null) return '—'
  const seconds = paceSecondsPerMile(mph)
  if (seconds == null) return '—'
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return `${minutes}:${rest.toString().padStart(2, '0')}/mi`
}

export function formatSpeedPace(mph: number | null | undefined): string {
  if (mph == null || !Number.isFinite(mph)) return '—'
  return `${formatMph(mph)} · ${formatPace(mph)}`
}

export function clampLeadInMin(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LEAD_IN_MIN
  return Math.min(5, Math.max(0, Math.round(value)))
}

export function clampStepMin(value: number): number {
  if (value === 4 || value === 5) return value
  return 3
}

export function clampStepCount(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CUSTOM_STEP_COUNT
  return Math.min(20, Math.max(1, Math.round(value)))
}

export function clampIncrementMph(value: number): number {
  const snapped = snapTenth(value)
  if ((CUSTOM_INCREMENTS_MPH as readonly number[]).includes(snapped)) return snapped
  return DEFAULT_CUSTOM_INCREMENT_MPH
}

function rampSpeeds(protocol: RampProtocol): number[] {
  if (protocol.mode === 'custom') {
    const count = clampStepCount(protocol.stepCount)
    const start = roundMph(protocol.startMph)
    const increment = clampIncrementMph(protocol.incrementMph)
    return Array.from({ length: count }, (_, index) => roundMph(start + index * increment))
  }
  return DEFAULT_LADDER_MPH.map((mph) => roundMph(mph))
}

/** Build the lead-in plus ramp steps the live coach will run. */
export function buildRampPlan(protocol: RampProtocol): PlannedRampStep[] {
  const leadInMin = clampLeadInMin(protocol.leadInMin)
  const stepMin = clampStepMin(protocol.stepMin)
  const steps: PlannedRampStep[] = []
  if (leadInMin > 0) {
    steps.push({
      index: 0,
      label: 'Lead-in',
      isLeadIn: true,
      targetMph: roundMph(protocol.leadInMph),
      durationSec: leadInMin * 60,
    })
  }
  const speeds = rampSpeeds(protocol)
  for (let i = 0; i < speeds.length; i++) {
    const mph = speeds[i] ?? DEFAULT_CUSTOM_START_MPH
    steps.push({
      index: steps.length,
      label: `Step ${i + 1}`,
      isLeadIn: false,
      targetMph: mph,
      durationSec: stepMin * 60,
    })
  }
  return steps
}

export function plannedStepCount(steps: PlannedRampStep[]): { leadIn: number; ramp: number } {
  const leadIn = steps.filter((step) => step.isLeadIn).length
  return { leadIn, ramp: steps.length - leadIn }
}

export function stepProgressLabel(step: PlannedRampStep, rampTotal: number): string {
  if (step.isLeadIn) return 'Lead-in'
  const match = /^Step (\d+)$/.exec(step.label)
  const number = match ? Number(match[1]) : step.index
  return `Step ${number} of ${rampTotal}`
}
