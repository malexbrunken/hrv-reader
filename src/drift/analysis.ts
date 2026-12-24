import { filterRrIntervals } from '../hrv/filter'
import { rmssd } from '../hrv/metrics'
import { mean } from '../hrv/stats'
import type { DriftAnalysis, DriftVerdictKind, HrSample, SpeedSample } from '../model'

/** Cardiac drift below this percent is treated as at or below LT1. */
export const DRIFT_LT1_LOW_PCT = 3.5
/** Cardiac drift above this percent is treated as above LT1. */
export const DRIFT_LT1_HIGH_PCT = 5
/** Shortest test block that can still be split into two halves. */
export const DRIFT_MIN_TEST_SEC = 8 * 60
export const MPS_TO_MPH = 2.2369362920544

export interface DriftComputeInput {
  hr: HrSample[]
  rr?: number[]
  beatTimesMs?: number[]
  speed?: SpeedSample[]
  warmupSec: number
  testDurationSec: number
  durationSec?: number
  targetMph?: number | null
  speedStayedConstant?: boolean
}

export interface LiveDriftSnapshot {
  phase: 'warmup' | 'first' | 'second' | 'done'
  testElapsedSec: number
  firstHalfAvgHr: number | null
  secondHalfAvgHr: number | null
  hrDriftPct: number | null
  firstHalfLocked: boolean
}

export function mpsToMph(speedMps: number): number {
  return speedMps * MPS_TO_MPH
}

export function driftVerdict(pct: number | null): DriftVerdictKind {
  if (pct == null || !Number.isFinite(pct)) return 'unknown'
  if (pct < DRIFT_LT1_LOW_PCT) return 'below'
  if (pct <= DRIFT_LT1_HIGH_PCT) return 'ceiling'
  return 'above'
}

export function driftVerdictCopy(
  verdict: DriftVerdictKind,
  firstHalfAvgHr: number | null,
  secondHalfAvgHr: number | null,
): { title: string; detail: string } {
  const hrBand =
    firstHalfAvgHr != null && secondHalfAvgHr != null
      ? `~${Math.round(firstHalfAvgHr)}–${Math.round(secondHalfAvgHr)} bpm`
      : 'this heart rate'
  if (verdict === 'below') {
    return {
      title: 'Below or at LT1',
      detail:
        'Solid aerobic base at this pace/HR; you can test slightly faster next time if looking for the exact ceiling.',
    }
  }
  if (verdict === 'ceiling') {
    return {
      title: 'Right at LT1 ceiling',
      detail: `This HR (${hrBand}) and speed are right on your aerobic threshold.`,
    }
  }
  if (verdict === 'above') {
    return {
      title: 'Above LT1',
      detail:
        'Cardiac drift exceeded 5%; drop target HR/speed slightly for your next test to find the true aerobic ceiling.',
    }
  }
  return {
    title: 'Drift incomplete',
    detail: 'Need heart rate in both halves of the test block before LT1 can be judged.',
  }
}

export function formatDriftPct(pct: number | null | undefined): string {
  if (pct == null || !Number.isFinite(pct)) return '—'
  const rounded = Math.round(pct * 10) / 10
  const sign = rounded > 0 ? '+' : ''
  return `${sign}${rounded.toFixed(1)}%`
}

/**
 * Fit the test block to the recording. After warmup, use the requested length
 * or whatever remains, whichever is shorter.
 */
export function fitTestWindow(
  durationSec: number,
  warmupSec: number,
  requestedTestSec: number,
): { warmupSec: number; testDurationSec: number; testStartSec: number; testEndSec: number } {
  const duration = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0
  const warmup = Math.max(0, Math.min(Number.isFinite(warmupSec) ? warmupSec : 0, duration))
  const remaining = Math.max(0, duration - warmup)
  const requested = Number.isFinite(requestedTestSec) && requestedTestSec > 0 ? requestedTestSec : remaining
  const testDurationSec = Math.max(0, Math.min(requested, remaining))
  return {
    warmupSec: warmup,
    testDurationSec,
    testStartSec: warmup,
    testEndSec: warmup + testDurationSec,
  }
}

export function meanInRange(samples: { tSec: number; value: number }[], startSec: number, endSec: number): number | null {
  const values: number[] = []
  for (const sample of samples) {
    if (!Number.isFinite(sample.tSec) || !Number.isFinite(sample.value) || sample.value <= 0) continue
    if (sample.tSec >= startSec && sample.tSec < endSec) values.push(sample.value)
  }
  return mean(values)
}

export function hrFromRr(rr: number[], beatTimesMs?: number[]): HrSample[] {
  const samples: HrSample[] = []
  let clockMs = 0
  for (let i = 0; i < rr.length; i++) {
    const interval = rr[i] ?? 0
    const stamped = beatTimesMs?.[i]
    clockMs = stamped != null && Number.isFinite(stamped) ? stamped : clockMs + interval
    if (interval > 0) samples.push({ tSec: clockMs / 1000, hr: 60000 / interval })
  }
  return samples
}

function rrInRange(
  rr: number[],
  beatTimesMs: number[] | undefined,
  startSec: number,
  endSec: number,
): number[] {
  const kept: number[] = []
  let clockMs = 0
  for (let i = 0; i < rr.length; i++) {
    const interval = rr[i] ?? 0
    const stamped = beatTimesMs?.[i]
    clockMs = stamped != null && Number.isFinite(stamped) ? stamped : clockMs + interval
    const tSec = clockMs / 1000
    if (tSec >= startSec && tSec < endSec && interval > 0) kept.push(interval)
  }
  return kept
}

function halfRmssd(rr: number[]): number | null {
  if (rr.length < 2) return null
  return rmssd(filterRrIntervals(rr).accepted)
}

function efficiency(avgSpeed: number | null, avgHr: number | null): number | null {
  if (avgSpeed == null || avgHr == null || !(avgHr > 0) || !(avgSpeed > 0)) return null
  return avgSpeed / avgHr
}

export function speedStayedConstant(changes: SpeedSample[] | undefined, targetMph?: number | null): boolean {
  if (!changes || changes.length === 0) return true
  const first = changes[0]?.mph
  if (first == null) return true
  const baseline = targetMph != null && Number.isFinite(targetMph) ? targetMph : first
  return changes.every((change) => Math.abs(change.mph - baseline) < 0.05)
}

/**
 * First-half vs second-half cardiac drift after warmup.
 * HR drift % is `((HR2 - HR1) / HR1) * 100`.
 * Pa:Hr decoupling % is `((EF1 - EF2) / EF1) * 100` when speed is present.
 */
export function computeDriftMetrics(input: DriftComputeInput): DriftAnalysis {
  const hr = input.hr.length > 0 ? input.hr : hrFromRr(input.rr ?? [], input.beatTimesMs)
  const lastHr = hr[hr.length - 1]?.tSec ?? 0
  const lastSpeed = input.speed?.[input.speed.length - 1]?.tSec ?? 0
  const durationSec = input.durationSec ?? Math.max(lastHr, lastSpeed, input.warmupSec + input.testDurationSec)
  const window = fitTestWindow(durationSec, input.warmupSec, input.testDurationSec)
  const half = window.testDurationSec / 2
  const mid = window.testStartSec + half
  const hrPoints = hr.map((sample) => ({ tSec: sample.tSec, value: sample.hr }))
  const firstHalfAvgHr = meanInRange(hrPoints, window.testStartSec, mid)
  const secondHalfAvgHr = meanInRange(hrPoints, mid, window.testEndSec + 1e-6)
  const hrDriftBpm =
    firstHalfAvgHr != null && secondHalfAvgHr != null ? secondHalfAvgHr - firstHalfAvgHr : null
  const hrDriftPct =
    firstHalfAvgHr != null && firstHalfAvgHr > 0 && hrDriftBpm != null ? (hrDriftBpm / firstHalfAvgHr) * 100 : null

  const rr = input.rr ?? []
  const firstHalfRmssd = rr.length > 0 ? halfRmssd(rrInRange(rr, input.beatTimesMs, window.testStartSec, mid)) : null
  const secondHalfRmssd =
    rr.length > 0 ? halfRmssd(rrInRange(rr, input.beatTimesMs, mid, window.testEndSec + 1e-6)) : null

  const speed = input.speed ?? []
  const hasSpeed = speed.some((sample) => sample.mph > 0)
  const speedPoints = speed.map((sample) => ({ tSec: sample.tSec, value: sample.mph }))
  const firstSpeed = hasSpeed ? meanInRange(speedPoints, window.testStartSec, mid) : null
  const secondSpeed = hasSpeed ? meanInRange(speedPoints, mid, window.testEndSec + 1e-6) : null
  const ef1 = efficiency(firstSpeed, firstHalfAvgHr)
  const ef2 = efficiency(secondSpeed, secondHalfAvgHr)
  const paHrDecouplingPct = ef1 != null && ef2 != null && ef1 > 0 ? ((ef1 - ef2) / ef1) * 100 : null

  const incomplete =
    window.testDurationSec < DRIFT_MIN_TEST_SEC || firstHalfAvgHr == null || secondHalfAvgHr == null

  return {
    warmupSec: window.warmupSec,
    testDurationSec: window.testDurationSec,
    targetMph: input.targetMph ?? null,
    firstHalfAvgHr,
    secondHalfAvgHr,
    hrDriftBpm,
    hrDriftPct,
    firstHalfRmssd,
    secondHalfRmssd,
    paHrDecouplingPct,
    verdict: incomplete ? 'unknown' : driftVerdict(hrDriftPct),
    incomplete,
    speedStayedConstant: input.speedStayedConstant ?? speedStayedConstant(speed, input.targetMph),
    hasSpeed,
  }
}

/** Live first-half / second-half averages while a drift test is recording. */
export function liveDriftSnapshot(
  hr: HrSample[],
  elapsedSec: number,
  warmupSec: number,
  testDurationSec: number,
): LiveDriftSnapshot {
  if (elapsedSec < warmupSec) {
    return {
      phase: 'warmup',
      testElapsedSec: 0,
      firstHalfAvgHr: null,
      secondHalfAvgHr: null,
      hrDriftPct: null,
      firstHalfLocked: false,
    }
  }
  const testElapsedSec = Math.max(0, elapsedSec - warmupSec)
  const half = testDurationSec / 2
  const mid = warmupSec + half
  const hrPoints = hr.map((sample) => ({ tSec: sample.tSec, value: sample.hr }))
  if (testElapsedSec < half) {
    return {
      phase: 'first',
      testElapsedSec,
      firstHalfAvgHr: meanInRange(hrPoints, warmupSec, elapsedSec + 1e-6),
      secondHalfAvgHr: null,
      hrDriftPct: null,
      firstHalfLocked: false,
    }
  }
  const firstHalfAvgHr = meanInRange(hrPoints, warmupSec, mid)
  const secondEnd = Math.min(elapsedSec, warmupSec + testDurationSec)
  const secondHalfAvgHr = meanInRange(hrPoints, mid, secondEnd + 1e-6)
  const hrDriftPct =
    firstHalfAvgHr != null && firstHalfAvgHr > 0 && secondHalfAvgHr != null
      ? ((secondHalfAvgHr - firstHalfAvgHr) / firstHalfAvgHr) * 100
      : null
  return {
    phase: testElapsedSec >= testDurationSec ? 'done' : 'second',
    testElapsedSec,
    firstHalfAvgHr,
    secondHalfAvgHr,
    hrDriftPct,
    firstHalfLocked: true,
  }
}

export function downsampleHr(samples: HrSample[], minStepSec = 1): HrSample[] {
  if (samples.length === 0) return []
  const out: HrSample[] = []
  let last = -Infinity
  for (const sample of samples) {
    if (!Number.isFinite(sample.tSec) || !Number.isFinite(sample.hr) || sample.hr <= 0) continue
    if (sample.tSec - last >= minStepSec || out.length === 0) {
      out.push({ tSec: sample.tSec, hr: sample.hr })
      last = sample.tSec
    } else {
      out[out.length - 1] = { tSec: sample.tSec, hr: sample.hr }
    }
  }
  return out
}
