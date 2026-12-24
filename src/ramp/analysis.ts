import {
  correctArtifacts,
  estimateThresholds,
  getDfaAnalysis,
  LT1_ALPHA,
  LT2_ALPHA,
  type DfaWindow,
  type ThresholdHit,
} from '../hrv/dfa'
import { meanHeartRate } from '../hrv/metrics'
import type { SessionStep } from '../model'
import { formatPace, formatSpeedPace, roundMph } from './speed'

export interface NormalizedRampStep {
  index: number
  label: string
  isLeadIn: boolean
  targetMph: number | null
  actualMph: number | null
  startElapsedSec: number
  endElapsedSec: number
  startSec: number
}

export interface RampStepSummary extends NormalizedRampStep {
  durationSec: number
  avgHr: number | null
  avgAlpha: number | null
  artifactPct: number | null
}

export interface ThresholdSpeed {
  mph: number | null
  pace: string
  label: string
  uncertain: boolean
}

export interface RampThresholds {
  lt1: ThresholdHit
  lt2: ThresholdHit
  lt1Speed: ThresholdSpeed
  lt2Speed: ThresholdSpeed
  usedLeadInFilter: boolean
  speedNote: string | null
}

export function stepStartSec(step: SessionStep): number {
  if (typeof step.startElapsedSec === 'number' && Number.isFinite(step.startElapsedSec)) return step.startElapsedSec
  return step.startSec
}

export function stepSpeedMph(step: SessionStep | NormalizedRampStep): number | null {
  if ('actualMph' in step && step.actualMph != null && Number.isFinite(step.actualMph)) return roundMph(step.actualMph)
  if ('targetMph' in step && step.targetMph != null && Number.isFinite(step.targetMph)) return roundMph(step.targetMph)
  return null
}

export function hasRampSpeeds(steps: SessionStep[] | undefined): boolean {
  return (steps ?? []).some((step) => stepSpeedMph(step) != null)
}

/** Fill missing end times and labels so old `{ startSec }` marks still analyse. */
export function normalizeRampSteps(steps: SessionStep[] | undefined, durationSec: number): NormalizedRampStep[] {
  if (!steps || steps.length === 0) return []
  const ordered = [...steps].sort((a, b) => stepStartSec(a) - stepStartSec(b))
  const duration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0
  let rampNumber = 0
  return ordered.map((step, index) => {
    const start = Math.max(0, stepStartSec(step))
    const next = ordered[index + 1]
    const recordedEnd =
      typeof step.endElapsedSec === 'number' && Number.isFinite(step.endElapsedSec) ? step.endElapsedSec : null
    const inferredEnd = next ? stepStartSec(next) : duration
    const end = Math.max(start, recordedEnd ?? inferredEnd)
    const isLeadIn = step.isLeadIn === true || step.label === 'Lead-in'
    if (!isLeadIn) rampNumber += 1
    const label = typeof step.label === 'string' && step.label.trim() ? step.label : isLeadIn ? 'Lead-in' : `Step ${rampNumber}`
    const target = step.targetMph != null && Number.isFinite(step.targetMph) ? roundMph(step.targetMph) : null
    const actual = step.actualMph != null && Number.isFinite(step.actualMph) ? roundMph(step.actualMph) : target
    return {
      index: typeof step.index === 'number' && Number.isFinite(step.index) ? step.index : index,
      label,
      isLeadIn,
      targetMph: target,
      actualMph: actual,
      startElapsedSec: start,
      endElapsedSec: end,
      startSec: start,
    }
  })
}

export function stepAtTime(steps: NormalizedRampStep[], tSec: number): NormalizedRampStep | null {
  if (steps.length === 0 || !Number.isFinite(tSec)) return null
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]
    if (!step) continue
    const last = i === steps.length - 1
    if (tSec >= step.startElapsedSec && (tSec < step.endElapsedSec || (last && tSec <= step.endElapsedSec + 1e-6))) {
      return step
    }
  }
  if (tSec < (steps[0]?.startElapsedSec ?? 0)) return steps[0] ?? null
  return steps[steps.length - 1] ?? null
}

export function speedAtTime(steps: NormalizedRampStep[], tSec: number): number | null {
  const step = stepAtTime(steps, tSec)
  return step ? stepSpeedMph(step) : null
}

function seriesClock(rr: number[], beatTimesMs?: number[] | null): number[] {
  if (beatTimesMs && beatTimesMs.length === rr.length) return beatTimesMs.map((value) => value / 1000)
  const clock: number[] = []
  let total = 0
  for (const value of rr) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) total += value / 1000
    clock.push(total)
  }
  return clock
}

function sliceBeats(
  rr: number[],
  clock: number[],
  startSec: number,
  endSec: number,
): number[] {
  const slice: number[] = []
  for (let i = 0; i < rr.length; i++) {
    const t = clock[i] ?? 0
    if (t > startSec && t <= endSec + 1e-9) {
      const value = rr[i]
      if (value != null) slice.push(value)
    }
  }
  return slice
}

function windowsInStep(windows: DfaWindow[], step: NormalizedRampStep, last: boolean): DfaWindow[] {
  return windows.filter((window) => {
    if (window.tSec <= step.startElapsedSec) return false
    if (last) return window.tSec <= step.endElapsedSec + 1e-6
    return window.tSec <= step.endElapsedSec + 1e-9
  })
}

function meanFinite(values: number[]): number | null {
  const finite = values.filter((value) => Number.isFinite(value))
  if (finite.length === 0) return null
  return finite.reduce((sum, value) => sum + value, 0) / finite.length
}

export function summarizeRampSteps(
  rr: number[],
  beatTimesMs: number[] | undefined,
  steps: SessionStep[] | undefined,
  durationSec: number,
  windows?: DfaWindow[],
): RampStepSummary[] {
  const normalized = normalizeRampSteps(steps, durationSec)
  if (normalized.length === 0) return []
  const clock = seriesClock(rr, beatTimesMs)
  const analysisWindows = windows ?? (rr.length > 0 ? getDfaAnalysis(rr, beatTimesMs).windows : [])
  return normalized.map((step, index) => {
    const last = index === normalized.length - 1
    const beats = sliceBeats(rr, clock, step.startElapsedSec, step.endElapsedSec)
    const correction = beats.length > 0 ? correctArtifacts(beats) : null
    const inStep = windowsInStep(analysisWindows, step, last)
    const usable = inStep.filter((window) => !window.excluded && window.alpha != null)
    const artifactFromWindows = meanFinite(inStep.map((window) => window.artifactPct))
    return {
      ...step,
      durationSec: Math.max(0, step.endElapsedSec - step.startElapsedSec),
      avgHr: beats.length > 0 ? meanHeartRate(correction?.corrected.filter((value) => value > 0) ?? beats) : meanFinite(inStep.flatMap((window) => (window.hr == null ? [] : [window.hr]))),
      avgAlpha: meanFinite(usable.flatMap((window) => (window.alpha == null ? [] : [window.alpha]))),
      artifactPct: correction?.artifactPct ?? artifactFromWindows,
    }
  })
}

const SPEED_RANGE_MARGIN_MPH = 0.2
const MIN_ALPHA_SPEED_SLOPE = 1e-4
const MIN_HR_SPEED_SLOPE = 1e-3

function emptySpeed(): ThresholdSpeed {
  return { mph: null, pace: '—', label: '—', uncertain: false }
}

function uncertainSpeed(): ThresholdSpeed {
  return { mph: null, pace: '—', label: 'Speed uncertain', uncertain: true }
}

function speedResult(mph: number | null): ThresholdSpeed {
  if (mph == null || !Number.isFinite(mph)) return emptySpeed()
  const snapped = roundMph(mph)
  return { mph: snapped, pace: formatPace(snapped), label: formatSpeedPace(snapped), uncertain: false }
}

function interpolate(x0: number, y0: number, x1: number, y1: number, x: number): number | null {
  if (x0 === x1) return y0
  const fraction = (x - x0) / (x1 - x0)
  if (!Number.isFinite(fraction)) return null
  return y0 + fraction * (y1 - y0)
}

function leastSquaresSlope(xs: number[], ys: number[]): number | null {
  const count = xs.length
  if (count < 2 || count !== ys.length) return null
  let sumX = 0
  let sumY = 0
  let sumXX = 0
  let sumXY = 0
  for (let i = 0; i < count; i++) {
    const x = xs[i] ?? 0
    const y = ys[i] ?? 0
    sumX += x
    sumY += y
    sumXX += x * x
    sumXY += x * y
  }
  const denom = count * sumXX - sumX * sumX
  if (denom === 0) return null
  const slope = (count * sumXY - sumX * sumY) / denom
  return Number.isFinite(slope) ? slope : null
}

function observedSpeedRange(points: { mph: number }[]): { min: number; max: number } | null {
  if (points.length === 0) return null
  const speeds = points.map((point) => point.mph).filter((mph) => Number.isFinite(mph))
  if (speeds.length === 0) return null
  return { min: Math.min(...speeds), max: Math.max(...speeds) }
}

function clampToObserved(mph: number, range: { min: number; max: number }): number | null {
  if (!Number.isFinite(mph)) return null
  if (mph < range.min - SPEED_RANGE_MARGIN_MPH || mph > range.max + SPEED_RANGE_MARGIN_MPH) return null
  return Math.min(range.max, Math.max(range.min, mph))
}

/** DFA a1 must fall as treadmill speed rises. A flat or rising fit is not usable. */
export function alphaSpeedSlope(points: { alpha: number; mph: number }[]): number | null {
  return leastSquaresSlope(
    points.map((point) => point.mph),
    points.map((point) => point.alpha),
  )
}

function hasDownwardAlphaSpeedSlope(points: { alpha: number; mph: number }[]): boolean {
  const slope = alphaSpeedSlope(points)
  return slope != null && slope < -MIN_ALPHA_SPEED_SLOPE
}

function hrSpeedSlope(points: { hr: number; mph: number }[]): number | null {
  return leastSquaresSlope(
    points.map((point) => point.mph),
    points.map((point) => point.hr),
  )
}

function firstSpeedCrossing(
  points: { alpha: number; mph: number }[],
  target: number,
): number | null {
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1]
    const current = points[i]
    if (!previous || !current) continue
    if (current.mph + 1e-9 < previous.mph) continue
    if (previous.alpha > target && current.alpha <= target && previous.alpha !== current.alpha) {
      return interpolate(previous.alpha, previous.mph, current.alpha, current.mph, target)
    }
  }
  return null
}

function speedAtHr(points: { hr: number; mph: number }[], hr: number): number | null {
  if (points.length === 0 || !Number.isFinite(hr)) return null
  const slope = hrSpeedSlope(points)
  if (slope == null || slope < MIN_HR_SPEED_SLOPE) return null
  const ordered = [...points].sort((a, b) => a.hr - b.hr)
  const first = ordered[0]
  const last = ordered[ordered.length - 1]
  if (!first || !last) return null
  if (hr <= first.hr) return first.mph
  if (hr >= last.hr) return last.mph
  for (let i = 1; i < ordered.length; i++) {
    const previous = ordered[i - 1]
    const current = ordered[i]
    if (!previous || !current) continue
    if (hr >= previous.hr && hr <= current.hr) {
      return interpolate(previous.hr, previous.mph, current.hr, current.mph, hr)
    }
  }
  return last.mph
}

function regressionSpeed(points: { alpha: number; mph: number }[], target: number): number | null {
  if (points.length < 2) return null
  let sumX = 0
  let sumY = 0
  let sumXX = 0
  let sumXY = 0
  for (const point of points) {
    sumX += point.alpha
    sumY += point.mph
    sumXX += point.alpha * point.alpha
    sumXY += point.alpha * point.mph
  }
  const count = points.length
  const denom = count * sumXX - sumX * sumX
  if (denom === 0) return null
  const slope = (count * sumXY - sumX * sumY) / denom
  const intercept = (sumY - slope * sumX) / count
  // mph versus alpha must fall: lower DFA a1 maps to a faster speed.
  if (!Number.isFinite(slope) || slope >= -MIN_ALPHA_SPEED_SLOPE) return null
  const mph = intercept + slope * target
  const range = observedSpeedRange(points)
  if (range == null) return null
  return clampToObserved(mph, range)
}

/**
 * LT1/LT2 heart rate from DFA a1, plus treadmill speed when the ramp log has mph.
 * Lead-in windows are left out of the fit when a guided log marked them.
 */
export function estimateRampThresholds(
  rr: number[],
  beatTimesMs: number[] | undefined,
  steps: SessionStep[] | undefined,
  durationSec: number,
): RampThresholds {
  const analysis = getDfaAnalysis(rr, beatTimesMs)
  const normalized = normalizeRampSteps(steps, durationSec)
  const leadIn = normalized.find((step) => step.isLeadIn)
  const usedLeadInFilter = leadIn != null
  const windows = usedLeadInFilter
    ? analysis.windows.filter((window) => window.tSec > (leadIn?.endElapsedSec ?? 0))
    : analysis.windows
  const fitDuration = usedLeadInFilter ? Math.max(0, durationSec - (leadIn?.endElapsedSec ?? 0)) : durationSec
  const fitted = windows.length > 0 ? estimateThresholds(windows, fitDuration) : {
    lt1: analysis.lt1,
    lt2: analysis.lt2,
    confidence: analysis.confidence,
    note: analysis.note,
  }

  const speedPoints = windows.flatMap((window) => {
    if (window.excluded || window.alpha == null) return []
    const mph = speedAtTime(normalized, window.tSec)
    if (mph == null) return []
    return [{ alpha: window.alpha, mph, hr: window.hr }]
  })
  const summaries = summarizeRampSteps(rr, beatTimesMs, steps, durationSec, analysis.windows).filter(
    (step) => !step.isLeadIn && step.actualMph != null && step.avgHr != null,
  )
  const hrPoints = summaries.map((step) => ({ hr: step.avgHr ?? 0, mph: step.actualMph ?? 0 }))

  const speedsLogged = hasRampSpeeds(steps)
  const guarded = guardThresholdPhysiology(
    fitted.lt1,
    fitted.lt2,
    estimateSpeedAtThreshold(speedPoints, hrPoints, fitted.lt1, LT1_ALPHA, speedsLogged),
    estimateSpeedAtThreshold(speedPoints, hrPoints, fitted.lt2, LT2_ALPHA, speedsLogged),
    speedsLogged,
    speedPoints,
  )

  return {
    lt1: guarded.lt1,
    lt2: guarded.lt2,
    lt1Speed: guarded.lt1Speed,
    lt2Speed: guarded.lt2Speed,
    usedLeadInFilter,
    speedNote: guarded.speedNote,
  }
}

export function guardThresholdPhysiology(
  lt1: ThresholdHit,
  lt2: ThresholdHit,
  lt1Speed: ThresholdSpeed,
  lt2Speed: ThresholdSpeed,
  hasSpeeds: boolean,
  speedPoints: { alpha: number; mph: number }[],
): {
  lt1: ThresholdHit
  lt2: ThresholdHit
  lt1Speed: ThresholdSpeed
  lt2Speed: ThresholdSpeed
  speedNote: string | null
} {
  let nextLt1 = lt1
  let nextLt2 = lt2
  let nextLt1Speed = lt1Speed
  let nextLt2Speed = lt2Speed
  const notes: string[] = []

  if (nextLt1.hr != null && nextLt2.hr != null && nextLt1.hr >= nextLt2.hr) {
    nextLt1 = { hr: null, method: null, reached: false }
    nextLt2 = { hr: null, method: null, reached: false }
    notes.push('LT1 heart rate was not below LT2, so the heart-rate estimates are uncertain.')
  }

  if (hasSpeeds) {
    const slopeBad = speedPoints.length >= 2 && !hasDownwardAlphaSpeedSlope(speedPoints)
    const inverted =
      nextLt1Speed.mph != null && nextLt2Speed.mph != null && nextLt1Speed.mph >= nextLt2Speed.mph
    const unreliable = slopeBad || inverted || nextLt1Speed.uncertain || nextLt2Speed.uncertain
    if (unreliable && (nextLt1.reached || nextLt2.reached || nextLt1Speed.mph != null || nextLt2Speed.mph != null || inverted || slopeBad)) {
      nextLt1Speed = uncertainSpeed()
      nextLt2Speed = uncertainSpeed()
      if (inverted) {
        notes.push('LT1 speed was not slower than LT2, so the treadmill speeds are uncertain.')
      } else if (slopeBad) {
        notes.push('DFA a1 did not fall as treadmill speed rose, so the speed estimates are uncertain.')
      } else {
        notes.push('The speed fit was too flat or noisy to place LT1 and LT2 on the treadmill.')
      }
    }
  }

  return {
    lt1: nextLt1,
    lt2: nextLt2,
    lt1Speed: nextLt1Speed,
    lt2Speed: nextLt2Speed,
    speedNote: notes.length > 0 ? notes.join(' ') : null,
  }
}

export function estimateSpeedAtThreshold(
  alphaPoints: { alpha: number; mph: number }[],
  hrPoints: { hr: number; mph: number }[],
  hit: ThresholdHit,
  target: number,
  hasSpeeds: boolean,
): ThresholdSpeed {
  if (!hasSpeeds) return emptySpeed()
  const range = observedSpeedRange(alphaPoints.length > 0 ? alphaPoints : hrPoints)
  const alphaUsable = alphaPoints.length < 2 || hasDownwardAlphaSpeedSlope(alphaPoints)

  if (alphaUsable) {
    const crossing = firstSpeedCrossing(alphaPoints, target)
    if (crossing != null && range != null) {
      const clamped = clampToObserved(crossing, range)
      if (clamped != null) return speedResult(clamped)
    }
    const line = regressionSpeed(alphaPoints, target)
    if (line != null) return speedResult(line)
  }
  if (hit.hr != null) {
    const fromHr = speedAtHr(hrPoints, hit.hr)
    const hrRange = observedSpeedRange(hrPoints) ?? range
    if (fromHr != null && hrRange != null) {
      const clamped = clampToObserved(fromHr, hrRange)
      if (clamped != null) return speedResult(clamped)
    }
  }
  if (hit.reached || (alphaPoints.length >= 2 && !alphaUsable)) return uncertainSpeed()
  return emptySpeed()
}

export function formatStepSpeed(step: Pick<NormalizedRampStep, 'actualMph' | 'targetMph'>): string {
  return formatSpeedPace(step.actualMph ?? step.targetMph)
}
