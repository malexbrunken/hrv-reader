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
}

export interface RampThresholds {
  lt1: ThresholdHit
  lt2: ThresholdHit
  lt1Speed: ThresholdSpeed
  lt2Speed: ThresholdSpeed
  usedLeadInFilter: boolean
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

function emptySpeed(): ThresholdSpeed {
  return { mph: null, pace: '—', label: '—' }
}

function speedResult(mph: number | null): ThresholdSpeed {
  if (mph == null || !Number.isFinite(mph)) return emptySpeed()
  const snapped = roundMph(mph)
  return { mph: snapped, pace: formatPace(snapped), label: formatSpeedPace(snapped) }
}

function interpolate(x0: number, y0: number, x1: number, y1: number, x: number): number | null {
  if (x0 === x1) return y0
  const fraction = (x - x0) / (x1 - x0)
  if (!Number.isFinite(fraction)) return null
  return y0 + fraction * (y1 - y0)
}

function firstSpeedCrossing(
  points: { alpha: number; mph: number }[],
  target: number,
): number | null {
  for (let i = 1; i < points.length; i++) {
    const previous = points[i - 1]
    const current = points[i]
    if (!previous || !current) continue
    if (previous.alpha > target && current.alpha <= target && previous.alpha !== current.alpha) {
      return interpolate(previous.alpha, previous.mph, current.alpha, current.mph, target)
    }
  }
  return null
}

function speedAtHr(points: { hr: number; mph: number }[], hr: number): number | null {
  if (points.length === 0 || !Number.isFinite(hr)) return null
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
  if (!Number.isFinite(slope) || Math.abs(slope) < 1e-6) return null
  const mph = intercept + slope * target
  const speeds = points.map((point) => point.mph)
  const min = Math.min(...speeds)
  const max = Math.max(...speeds)
  if (mph < min - 0.4 || mph > max + 0.4) return null
  return mph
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

  const speedFor = (hit: ThresholdHit, target: number): ThresholdSpeed =>
    estimateSpeedAtThreshold(speedPoints, hrPoints, hit, target, hasRampSpeeds(steps))

  return {
    lt1: fitted.lt1,
    lt2: fitted.lt2,
    lt1Speed: speedFor(fitted.lt1, LT1_ALPHA),
    lt2Speed: speedFor(fitted.lt2, LT2_ALPHA),
    usedLeadInFilter,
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
  const crossing = firstSpeedCrossing(alphaPoints, target)
  if (crossing != null) return speedResult(crossing)
  const line = regressionSpeed(alphaPoints, target)
  if (line != null) return speedResult(line)
  if (hit.hr != null) {
    const fromHr = speedAtHr(hrPoints, hit.hr)
    if (fromHr != null) return speedResult(fromHr)
  }
  return emptySpeed()
}

export function formatStepSpeed(step: Pick<NormalizedRampStep, 'actualMph' | 'targetMph'>): string {
  return formatSpeedPace(step.actualMph ?? step.targetMph)
}
