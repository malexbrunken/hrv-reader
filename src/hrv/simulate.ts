/**
 * Synthetic chest-strap RR series for demo mode.
 *
 * A ~61 bpm rhythm with respiratory sinus arrhythmia near 0.26 Hz, a slower
 * wave near 0.09 Hz, a little noise, and rare ectopic beats so the artifact
 * filter has something to remove.
 */

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function synthesizeRr(tSec: number, rand: () => number): number {
  const respiratory = 36 * Math.sin(2 * Math.PI * 0.26 * tSec)
  const lowFreq = 16 * Math.sin(2 * Math.PI * 0.09 * tSec + 0.4)
  const noise = (rand() - 0.5) * 14
  let rr = 980 + respiratory + lowFreq + noise
  const roll = rand()
  if (roll < 0.008) rr = 420 + rand() * 40
  else if (roll < 0.012) rr = 1600 + rand() * 200
  return Math.round(Math.min(2400, Math.max(250, rr)))
}

/** Deterministic series. `t` advances by each interval, the way a strap does. */
export function generateRrSeries(count: number, seed: number): number[] {
  const rand = mulberry32(seed)
  const series: number[] = []
  let t = 0
  for (let i = 0; i < count; i++) {
    const rr = synthesizeRr(t, rand)
    series.push(rr)
    t += rr / 1000
  }
  return series
}

export interface RrSimulator {
  start(onBeat: (rrMs: number, hrBpm: number) => void): void
  stop(): void
}

/**
 * Synthetic step test used by “Preview a demo ramp” and the ramp simulator.
 * Heart rate climbs in four-minute steps. The RR noise goes from correlated
 * (DFA a1 near 1) toward uncorrelated (near 0.5) so the threshold view has
 * something to draw without a strap.
 */
export const DEMO_RAMP_SEED = 7
export const RAMP_STEP_SEC = 4 * 60
export const RAMP_STEP_HR = [105, 120, 135, 150, 165, 180] as const

export interface RampSeries {
  rr: number[]
  /** Start of each step, seconds along the RR clock. Step 1 starts at 0. */
  steps: { startSec: number }[]
  beatTimesMs: number[]
}

export function generateRampSeries(seed = DEMO_RAMP_SEED): RampSeries {
  const rand = mulberry32(seed)
  const rr: number[] = []
  const beatTimesMs: number[] = []
  const steps: { startSec: number }[] = []
  let clock = 0
  // Target short-term exponents, easy to hard. Tuned for scales 4–16.
  const targetAlpha = [1.05, 0.92, 0.78, 0.64, 0.5, 0.4]
  for (let step = 0; step < RAMP_STEP_HR.length; step++) {
    steps.push({ startSec: clock / 1000 })
    const hr = RAMP_STEP_HR[step] ?? 120
    const meanRr = 60000 / hr
    const beats = Math.max(32, Math.round((RAMP_STEP_SEC * 1000) / meanRr))
    const beta = 2 * (targetAlpha[step] ?? 0.5) - 1
    const noise = powerLawNoise(beats, beta, rand)
    const spread = standardDeviation(noise)
    const targetSd = 26 - step * 3
    for (let i = 0; i < beats; i++) {
      let value = meanRr
      if (spread > 0) value += ((noise[i] ?? 0) / spread) * targetSd
      if (rand() < 0.004) value *= 0.55
      value = Math.round(Math.min(RR_CAP_MS, Math.max(RR_FLOOR_MS, value)))
      clock += value
      rr.push(value)
      beatTimesMs.push(clock)
    }
  }
  return { rr, steps, beatTimesMs }
}

const RR_FLOOR_MS = 280
const RR_CAP_MS = 2200

function standardDeviation(values: Float64Array): number {
  if (values.length === 0) return 0
  let mean = 0
  for (let i = 0; i < values.length; i++) mean += values[i] ?? 0
  mean /= values.length
  let acc = 0
  for (let i = 0; i < values.length; i++) {
    const delta = (values[i] ?? 0) - mean
    acc += delta * delta
  }
  return Math.sqrt(acc / values.length)
}

function gaussian(rand: () => number): number {
  let u = rand()
  let v = rand()
  while (u <= 0) u = rand()
  while (v <= 0) v = rand()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

/** Spectral noise with power ~ 1/f^β. β = 0 white, 1 pink, 2 Brownian-like. */
function powerLawNoise(count: number, beta: number, rand: () => number): Float64Array {
  const n = nextPow2(Math.max(8, count))
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  for (let k = 1; k < n / 2; k++) {
    const amp = gaussian(rand) * Math.pow(k, -beta / 2)
    const phase = 2 * Math.PI * rand()
    re[k] = amp * Math.cos(phase)
    im[k] = amp * Math.sin(phase)
    re[n - k] = re[k] ?? 0
    im[n - k] = -(im[k] ?? 0)
  }
  if (n % 2 === 0) {
    const nyquist = n / 2
    re[nyquist] = gaussian(rand) * Math.pow(nyquist, -beta / 2)
  }
  const out = new Float64Array(count)
  for (let t = 0; t < count; t++) {
    let sum = 0
    for (let k = 0; k < n; k++) {
      const angle = (2 * Math.PI * k * t) / n
      sum += (re[k] ?? 0) * Math.cos(angle) + (im[k] ?? 0) * Math.sin(angle)
    }
    out[t] = sum / n
  }
  return out
}

function nextPow2(value: number): number {
  let n = 1
  while (n < value) n <<= 1
  return n
}

/** Emits beats on the wall clock, one timeout per interval. */
export function createRrSimulator(seed = Date.now()): RrSimulator {
  const rand = mulberry32(seed)
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  let t = 0

  return {
    start(onBeat) {
      stopped = false
      const tick = () => {
        if (stopped) return
        const rr = synthesizeRr(t, rand)
        t += rr / 1000
        onBeat(rr, Math.max(1, Math.round(60000 / rr)))
        timer = setTimeout(tick, rr)
      }
      tick()
    },
    stop() {
      stopped = true
      if (timer != null) {
        clearTimeout(timer)
        timer = null
      }
    },
  }
}

export const DEMO_DRIFT_SEED = 11
export const DEMO_DRIFT_WARMUP_SEC = 15 * 60
export const DEMO_DRIFT_TEST_SEC = 60 * 60
export const DEMO_DRIFT_MPH = 9.5

export interface DriftSeries {
  rr: number[]
  beatTimesMs: number[]
  hrTrace: { tSec: number; hr: number }[]
  speedTrace: { tSec: number; mph: number }[]
  warmupSec: number
  testDurationSec: number
  targetMph: number
}

/** Synthetic 15 min warmup + 60 min steady run with modest second-half drift. */
export function generateDriftSeries(seed = DEMO_DRIFT_SEED): DriftSeries {
  const rand = mulberry32(seed)
  const rr: number[] = []
  const beatTimesMs: number[] = []
  const hrTrace: { tSec: number; hr: number }[] = []
  const speedTrace: { tSec: number; mph: number }[] = [{ tSec: 0, mph: DEMO_DRIFT_MPH }]
  const totalSec = DEMO_DRIFT_WARMUP_SEC + DEMO_DRIFT_TEST_SEC
  let clock = 0
  let nextHrSample = 0
  while (clock / 1000 < totalSec) {
    const t = clock / 1000
    let hr = 138
    if (t < DEMO_DRIFT_WARMUP_SEC) hr = 136 + (t / DEMO_DRIFT_WARMUP_SEC) * 10
    else if (t < DEMO_DRIFT_WARMUP_SEC + DEMO_DRIFT_TEST_SEC / 2) hr = 152
    else {
      const into = t - (DEMO_DRIFT_WARMUP_SEC + DEMO_DRIFT_TEST_SEC / 2)
      hr = 152 + (into / (DEMO_DRIFT_TEST_SEC / 2)) * 4
    }
    hr += (rand() - 0.5) * 1.6
    const interval = Math.round(Math.min(RR_CAP_MS, Math.max(RR_FLOOR_MS, 60000 / hr)))
    clock += interval
    rr.push(interval)
    beatTimesMs.push(clock)
    if (t >= nextHrSample) {
      hrTrace.push({ tSec: t, hr: 60000 / interval })
      nextHrSample += 1
    }
  }
  return {
    rr,
    beatTimesMs,
    hrTrace,
    speedTrace,
    warmupSec: DEMO_DRIFT_WARMUP_SEC,
    testDurationSec: DEMO_DRIFT_TEST_SEC,
    targetMph: DEMO_DRIFT_MPH,
  }
}

/** Plays the demo drift in real time, then holds the last interval. */
export function createDriftSimulator(seed = DEMO_DRIFT_SEED): RrSimulator {
  const { rr } = generateDriftSeries(seed)
  let index = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  return {
    start(onBeat) {
      stopped = false
      const tick = () => {
        if (stopped) return
        const interval = rr[Math.min(index, rr.length - 1)] ?? 400
        if (index < rr.length) index += 1
        onBeat(interval, Math.max(1, Math.round(60000 / interval)))
        timer = setTimeout(tick, interval)
      }
      tick()
    },
    stop() {
      stopped = true
      if (timer != null) {
        clearTimeout(timer)
        timer = null
      }
    },
  }
}

/** Plays the demo ramp in real time, then holds the last interval. */
export function createRampSimulator(seed = DEMO_RAMP_SEED): RrSimulator {
  const { rr } = generateRampSeries(seed)
  let index = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  return {
    start(onBeat) {
      stopped = false
      const tick = () => {
        if (stopped) return
        const interval = rr[Math.min(index, rr.length - 1)] ?? 1000
        if (index < rr.length) index += 1
        onBeat(interval, Math.max(1, Math.round(60000 / interval)))
        timer = setTimeout(tick, interval)
      }
      tick()
    },
    stop() {
      stopped = true
      if (timer != null) {
        clearTimeout(timer)
        timer = null
      }
    },
  }
}
