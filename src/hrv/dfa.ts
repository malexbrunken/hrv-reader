import { MEDIAN_DEVIATION, MEDIAN_RADIUS, RR_MAX_MS, RR_MIN_MS } from './filter'
import { meanHeartRate } from './metrics'
import { median } from './stats'

/**
 * Short-term detrended fluctuation analysis (DFA a1) on RR intervals.
 *
 * Peng et al.: integrate the mean-centred series, subtract a linear fit in
 * each box, and take the slope of log fluctuation versus log box size.
 * Box sizes 4–16 beats are the short-term range used for the exercise
 * thresholds in Rogers, Gronwald, and colleagues: a1 ≈ 0.75 at the aerobic
 * threshold (LT1) and a1 ≈ 0.5 at the anaerobic threshold (LT2).
 */

export const DFA_N_MIN = 4
export const DFA_N_MAX = 16
/** Rolling window length. The first exponent appears once this much RR time exists. */
export const DFA_WINDOW_SEC = 120
/** Stored traces are recomputed on this stride. Live recording uses a similar stride. */
export const DFA_STEP_SEC = 10
export const DFA_LIVE_EVERY_SEC = 8
/** Windows with a larger share of corrected beats are left out of the threshold fit. */
export const ARTIFACT_EXCLUDE_PCT = 5
export const LT1_ALPHA = 0.75
export const LT2_ALPHA = 0.5

const MIN_VALID_WINDOWS = 4
const SHORT_WINDOWS = 12
const SHORT_DURATION_SEC = 8 * 60
const MIN_HR_SPAN = 15
const NOISY_R2 = 0.3
const NOISY_RESIDUAL = 0.12
const EXTRAPOLATE_BPM = 5
const DISAGREE_BPM = 10

export interface ArtifactCorrection {
  corrected: number[]
  artifactCount: number
  /** Corrected beats as a percentage of the window. 0 when the window is empty. */
  artifactPct: number
  artifactIndex: number[]
}

export interface DfaWindow {
  /** End of the window, seconds from the start of the series clock. */
  tSec: number
  alpha: number | null
  hr: number | null
  artifactPct: number
  /** True when the window is too dirty, too short, or has no finite exponent. */
  excluded: boolean
  beats: number
}

export type ThresholdMethod = 'regression' | 'crossing'

export interface ThresholdHit {
  hr: number | null
  method: ThresholdMethod | null
  reached: boolean
}

export type ThresholdConfidence = 'ok' | 'limited' | 'short' | 'not_reached'

export interface DfaAnalysisResult {
  windows: DfaWindow[]
  durationSec: number
  lt1: ThresholdHit
  lt2: ThresholdHit
  confidence: ThresholdConfidence
  note: string
}

/**
 * Beats farther than 20% from the local median, or outside 300–2000 ms, are
 * replaced by linear interpolation between the nearest accepted neighbours.
 * An exact 20% difference is kept, matching the resting filter. Dropping the
 * beat would splice the series and bias the fluctuation slope, so the length
 * stays the same.
 */
export function correctArtifacts(rr: number[], deviation = MEDIAN_DEVIATION): ArtifactCorrection {
  const count = rr.length
  const artifact = new Array<boolean>(count).fill(false)
  const inRange = rr.map((value) => Number.isFinite(value) && value >= RR_MIN_MS && value <= RR_MAX_MS)

  for (let i = 0; i < count; i++) {
    if (!inRange[i]) {
      artifact[i] = true
      continue
    }
    const value = rr[i]
    if (value == null) {
      artifact[i] = true
      continue
    }
    const window: number[] = []
    const start = Math.max(0, i - MEDIAN_RADIUS)
    const end = Math.min(count - 1, i + MEDIAN_RADIUS)
    for (let j = start; j <= end; j++) {
      if (j === i || !inRange[j]) continue
      const neighbor = rr[j]
      if (neighbor != null) window.push(neighbor)
    }
    if (window.length === 0) continue
    const mid = median(window)
    if (!(mid > 0) || Math.abs(value - mid) / mid > deviation) artifact[i] = true
  }

  const corrected = rr.slice()
  const artifactIndex: number[] = []
  let cursor = 0
  while (cursor < count) {
    if (!artifact[cursor]) {
      cursor += 1
      continue
    }
    let end = cursor
    while (end < count && artifact[end]) end += 1
    const previous = cursor > 0 ? corrected[cursor - 1] : undefined
    const next = end < count ? rr[end] : undefined
    const run = end - cursor
    for (let k = 0; k < run; k++) {
      artifactIndex.push(cursor + k)
      corrected[cursor + k] = interpolate(previous, next, k, run)
    }
    cursor = end
  }

  return {
    corrected,
    artifactCount: artifactIndex.length,
    artifactPct: count === 0 ? 0 : (artifactIndex.length / count) * 100,
    artifactIndex,
  }
}

function interpolate(previous: number | undefined, next: number | undefined, index: number, run: number): number {
  if (previous != null && next != null) return previous + ((next - previous) * (index + 1)) / (run + 1)
  if (previous != null) return previous
  if (next != null) return next
  return 0
}

/** Cumulative sum of the mean-centred series. Null when a value is not finite. */
function integrate(rr: number[]): Float64Array | null {
  const count = rr.length
  if (count === 0) return null
  let mean = 0
  for (let i = 0; i < count; i++) {
    const value = rr[i]
    if (value == null || !Number.isFinite(value)) return null
    mean += value
  }
  mean /= count
  const profile = new Float64Array(count)
  let acc = 0
  for (let i = 0; i < count; i++) {
    acc += (rr[i] ?? 0) - mean
    profile[i] = acc
  }
  return profile
}

/** Root-mean-square residual after a linear detrend of each non-overlapping box. */
export function dfaFluctuation(rr: number[], boxSize: number): number | null {
  const profile = integrate(rr)
  if (profile == null) return null
  return fluctuationFromProfile(profile, boxSize)
}

function fluctuationFromProfile(profile: Float64Array, boxSize: number): number | null {
  if (!Number.isInteger(boxSize) || boxSize < 2) return null
  const boxes = Math.floor(profile.length / boxSize)
  if (boxes < 1) return null
  const used = boxes * boxSize
  let residual = 0
  for (let box = 0; box < boxes; box++) residual += boxResidual(profile, box * boxSize, boxSize)
  const fluctuation = Math.sqrt(residual / used)
  if (!Number.isFinite(fluctuation) || fluctuation <= 1e-12) return null
  return fluctuation
}

/** Sum of squared errors against the least-squares line. x is 0..n-1 inside the box. */
function boxResidual(profile: Float64Array, start: number, boxSize: number): number {
  let sumY = 0
  let sumXY = 0
  for (let i = 0; i < boxSize; i++) {
    const y = profile[start + i] ?? 0
    sumY += y
    sumXY += i * y
  }
  const sumX = ((boxSize - 1) * boxSize) / 2
  const sumX2 = ((boxSize - 1) * boxSize * (2 * boxSize - 1)) / 6
  const denom = boxSize * sumX2 - sumX * sumX
  const slope = denom === 0 ? 0 : (boxSize * sumXY - sumX * sumY) / denom
  const intercept = (sumY - slope * sumX) / boxSize
  let residual = 0
  for (let i = 0; i < boxSize; i++) {
    const diff = (profile[start + i] ?? 0) - (intercept + slope * i)
    residual += diff * diff
  }
  return residual
}

/**
 * Log-log slope of F(n) for box sizes nMin..nMax.
 * A scale is used only when at least two boxes fit. Null when fewer than two
 * scales have a positive fluctuation (constant series, or too few beats).
 */
export function dfaAlpha(rr: number[], nMin = DFA_N_MIN, nMax = DFA_N_MAX): number | null {
  if (rr.length < nMin * 2) return null
  const profile = integrate(rr)
  if (profile == null) return null
  const logN: number[] = []
  const logF: number[] = []
  const last = Math.min(nMax, Math.floor(rr.length / 2))
  for (let n = nMin; n <= last; n++) {
    if (Math.floor(rr.length / n) < 2) continue
    const fluctuation = fluctuationFromProfile(profile, n)
    if (fluctuation == null) continue
    logN.push(Math.log(n))
    logF.push(Math.log(fluctuation))
  }
  if (logN.length < 2) return null
  const fit = leastSquares(logN, logF)
  if (fit == null || !Number.isFinite(fit.slope)) return null
  return fit.slope
}

export function assessWindow(rr: number[], tSec: number): DfaWindow {
  const correction = correctArtifacts(rr)
  const alpha = dfaAlpha(correction.corrected)
  const hr = meanHeartRate(correction.corrected.filter((value) => value > 0))
  const excluded = correction.artifactPct > ARTIFACT_EXCLUDE_PCT || alpha == null || !Number.isFinite(alpha)
  return {
    tSec,
    alpha: alpha != null && Number.isFinite(alpha) ? alpha : null,
    hr,
    artifactPct: correction.artifactPct,
    excluded,
    beats: rr.length,
  }
}

export interface DfaSeriesOptions {
  windowSec?: number
  stepSec?: number
  /**
   * Milliseconds from the series start for each RR interval, same length as `rr`.
   * When present, windows are slices of this clock. Otherwise the clock is the
   * running sum of the intervals.
   */
  beatTimesMs?: number[] | null
}

export function rrDurationSec(rr: number[]): number {
  let total = 0
  for (const value of rr) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) total += value
  }
  return total / 1000
}

export function rollingDfa(rr: number[], options: DfaSeriesOptions = {}): DfaWindow[] {
  const windowSec = options.windowSec ?? DFA_WINDOW_SEC
  const stepSec = options.stepSec ?? DFA_STEP_SEC
  if (!(windowSec > 0) || !(stepSec > 0) || rr.length === 0) return []
  const clock = seriesClock(rr, options.beatTimesMs)
  const durationSec = (clock[clock.length - 1] ?? 0) / 1000
  if (durationSec < windowSec) return []
  const windows: DfaWindow[] = []
  const last = durationSec + 1e-6
  for (let t = windowSec; t <= last; t += stepSec) {
    windows.push(windowAt(rr, clock, t, windowSec))
  }
  return windows
}

/** Exponent of the last complete window, for the live readout. */
export function latestDfaWindow(rr: number[], options: DfaSeriesOptions = {}): DfaWindow | null {
  const windowSec = options.windowSec ?? DFA_WINDOW_SEC
  if (rr.length === 0) return null
  const clock = seriesClock(rr, options.beatTimesMs)
  const durationSec = (clock[clock.length - 1] ?? 0) / 1000
  if (durationSec < windowSec) return null
  return windowAt(rr, clock, durationSec, windowSec)
}

function seriesClock(rr: number[], beatTimesMs?: number[] | null): Float64Array {
  if (beatTimesMs && beatTimesMs.length === rr.length) {
    const clock = new Float64Array(rr.length)
    for (let i = 0; i < rr.length; i++) clock[i] = beatTimesMs[i] ?? 0
    return clock
  }
  const clock = new Float64Array(rr.length)
  let total = 0
  for (let i = 0; i < rr.length; i++) {
    const value = rr[i]
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) total += value
    clock[i] = total
  }
  return clock
}

function windowAt(rr: number[], clock: Float64Array, tEndSec: number, windowSec: number): DfaWindow {
  const endMs = tEndSec * 1000
  const startMs = endMs - windowSec * 1000
  const from = upperBound(clock, startMs)
  const to = upperBound(clock, endMs)
  const slice = rr.slice(from, to)
  return assessWindow(slice, tEndSec)
}

/** First index whose clock value is strictly greater than `target`. */
function upperBound(clock: Float64Array, target: number): number {
  let lo = 0
  let hi = clock.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if ((clock[mid] ?? 0) <= target) lo = mid + 1
    else hi = mid
  }
  return lo
}

interface LineFit {
  intercept: number
  slope: number
  r2: number
  residualSd: number
}

function leastSquares(xs: number[], ys: number[]): LineFit | null {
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
  const intercept = (sumY - slope * sumX) / count
  let ssTot = 0
  let ssRes = 0
  const meanY = sumY / count
  for (let i = 0; i < count; i++) {
    const x = xs[i] ?? 0
    const y = ys[i] ?? 0
    const predicted = intercept + slope * x
    ssTot += (y - meanY) * (y - meanY)
    ssRes += (y - predicted) * (y - predicted)
  }
  const r2 = ssTot === 0 ? 1 : 1 - ssRes / ssTot
  const residualSd = count > 2 ? Math.sqrt(ssRes / (count - 2)) : 0
  return { intercept, slope, r2, residualSd }
}

export function analyzeDfa(rr: number[], options: DfaSeriesOptions = {}): DfaAnalysisResult {
  const windows = rollingDfa(rr, options)
  const durationSec = seriesDuration(rr, options.beatTimesMs)
  const thresholds = estimateThresholds(windows, durationSec)
  return { windows, durationSec, ...thresholds }
}

function seriesDuration(rr: number[], beatTimesMs?: number[] | null): number {
  if (beatTimesMs && beatTimesMs.length === rr.length && beatTimesMs.length > 0) {
    const last = beatTimesMs[beatTimesMs.length - 1]
    if (typeof last === 'number' && Number.isFinite(last)) return Math.max(0, last / 1000)
  }
  return rrDurationSec(rr)
}

export function estimateThresholds(
  windows: DfaWindow[],
  durationSec: number,
): Pick<DfaAnalysisResult, 'lt1' | 'lt2' | 'confidence' | 'note'> {
  const valid = windows.filter((window) => !window.excluded && window.alpha != null && window.hr != null)
  const hrs = valid.map((window) => window.hr ?? 0)
  const alphas = valid.map((window) => window.alpha ?? 0)
  const hrMin = hrs.length ? Math.min(...hrs) : null
  const hrMax = hrs.length ? Math.max(...hrs) : null
  const hrSpan = hrMin == null || hrMax == null ? 0 : hrMax - hrMin
  const fit = hrs.length >= MIN_VALID_WINDOWS ? leastSquares(hrs, alphas) : null
  const excludedShare = windows.length === 0 ? 0 : windows.filter((window) => window.excluded).length / windows.length
  const short = durationSec < SHORT_DURATION_SEC || valid.length < SHORT_WINDOWS
  const artifactHeavy = windows.length > 0 && excludedShare > 0.35
  const noisy = fit != null && (fit.r2 < NOISY_R2 || fit.residualSd > NOISY_RESIDUAL)

  const inRange = (hr: number | null) =>
    hr != null && hrMin != null && hrMax != null && hr >= hrMin - EXTRAPOLATE_BPM && hr <= hrMax + EXTRAPOLATE_BPM

  const pick = (target: number): ThresholdHit => {
    const regressionHr =
      fit != null && fit.slope < -1e-4 ? (target - fit.intercept) / fit.slope : null
    const crossingHr = firstDownwardCrossing(valid, target)
    let hr: number | null = null
    let method: ThresholdMethod | null = null
    if (regressionHr != null && inRange(regressionHr) && hrSpan >= MIN_HR_SPAN) {
      hr = regressionHr
      method = 'regression'
    } else if (crossingHr != null && inRange(crossingHr) && hrSpan >= MIN_HR_SPAN) {
      hr = crossingHr
      method = 'crossing'
    }
    return { hr, method, reached: hr != null }
  }

  let lt1 = pick(LT1_ALPHA)
  let lt2 = pick(LT2_ALPHA)
  const invertedHr = lt1.hr != null && lt2.hr != null && lt1.hr >= lt2.hr
  if (invertedHr) {
    lt1 = { hr: null, method: null, reached: false }
    lt2 = { hr: null, method: null, reached: false }
  }
  const disagree =
    fit != null &&
    [lt1, lt2].some((hit) => {
      if (hit.method !== 'regression' || hit.hr == null) return false
      const target = hit === lt1 ? LT1_ALPHA : LT2_ALPHA
      const crossingHr = firstDownwardCrossing(valid, target)
      return crossingHr != null && Math.abs(crossingHr - hit.hr) > DISAGREE_BPM
    })

  let confidence: ThresholdConfidence
  if (lt1.reached || lt2.reached) {
    if (short) confidence = 'short'
    else if (noisy || disagree || artifactHeavy) confidence = 'limited'
    else confidence = 'ok'
  } else if (valid.length < MIN_VALID_WINDOWS || durationSec < SHORT_DURATION_SEC) {
    confidence = artifactHeavy && windows.length >= SHORT_WINDOWS ? 'limited' : 'short'
  } else {
    confidence = 'not_reached'
  }

  const note = invertedHr
    ? 'LT1 heart rate was not below LT2, so the heart-rate estimates are uncertain.'
    : thresholdNote({ validCount: valid.length, hrSpan, short, artifactHeavy, noisy, disagree, fit, lt1, lt2, confidence })
  return { lt1, lt2, confidence, note }
}

function firstDownwardCrossing(windows: DfaWindow[], target: number): number | null {
  for (let i = 1; i < windows.length; i++) {
    const previous = windows[i - 1]
    const current = windows[i]
    if (previous == null || current == null) continue
    const alpha0 = previous.alpha
    const alpha1 = current.alpha
    const hr0 = previous.hr
    const hr1 = current.hr
    if (alpha0 == null || alpha1 == null || hr0 == null || hr1 == null) continue
    if (alpha0 > target && alpha1 <= target && alpha0 !== alpha1) {
      const fraction = (target - alpha0) / (alpha1 - alpha0)
      return hr0 + fraction * (hr1 - hr0)
    }
  }
  return null
}

function thresholdNote(input: {
  validCount: number
  hrSpan: number
  short: boolean
  artifactHeavy: boolean
  noisy: boolean
  disagree: boolean
  fit: LineFit | null
  lt1: ThresholdHit
  lt2: ThresholdHit
  confidence: ThresholdConfidence
}): string {
  if (input.validCount < MIN_VALID_WINDOWS) {
    if (input.artifactHeavy) {
      return 'Too many windows were left out because more than 5% of beats needed correction. Wet the strap and check that it stays snug.'
    }
    return 'Not enough valid two-minute windows to estimate a threshold. DFA a1 needs about two minutes of beats, then updates every 10 seconds.'
  }
  if (input.hrSpan < MIN_HR_SPAN) {
    return 'Heart rate did not rise enough to separate the thresholds. Hold steady steps from very easy to hard.'
  }

  const parts: string[] = []
  if (!input.lt1.reached) parts.push('DFA a1 stayed above 0.75, so the aerobic threshold was not reached.')
  if (!input.lt2.reached) parts.push('DFA a1 did not fall to 0.5, so the anaerobic threshold was not reached.')
  if (input.fit != null && input.fit.slope >= 0) parts.push('DFA a1 did not fall as heart rate rose.')
  if (input.lt1.reached || input.lt2.reached) {
    if (input.short) parts.push('This recording is short for a stable estimate. Longer steady steps are more trustworthy.')
    if (input.noisy) parts.push('DFA a1 is noisy against heart rate, so treat these heart rates as a rough guide.')
    if (input.disagree) parts.push('The heart-rate line and the first crossing disagree, so the heart rate is uncertain.')
    if (input.artifactHeavy) parts.push('Many windows were left out because more than 5% of beats needed correction.')
    if (!input.short && !input.noisy && !input.disagree && !input.artifactHeavy && input.confidence === 'ok') {
      parts.push('Heart rates are where DFA a1 crosses 0.75 and 0.5 on the valid windows.')
    }
  }
  return parts.join(' ')
}

interface CachedAnalysis {
  beatTimes: number[] | null
  result: DfaAnalysisResult
}

const analysisCache = new WeakMap<number[], CachedAnalysis>()

/**
 * UI helper. Repeating the call with the same RR array and the same beat-time
 * array does not analyse again. A different clock recomputes.
 */
export function getDfaAnalysis(rr: number[], beatTimesMs?: number[] | null): DfaAnalysisResult {
  const beatTimes = beatTimesMs && beatTimesMs.length === rr.length ? beatTimesMs : null
  const cached = analysisCache.get(rr)
  if (cached && cached.beatTimes === beatTimes) return cached.result
  const result = analyzeDfa(rr, { beatTimesMs: beatTimes })
  analysisCache.set(rr, { beatTimes, result })
  return result
}
