import { describe, expect, it } from 'vitest'
import { analyzeDfa, ARTIFACT_EXCLUDE_PCT, assessWindow, correctArtifacts, dfaAlpha, dfaFluctuation, estimateThresholds, latestDfaWindow, rollingDfa, type DfaWindow } from './dfa'
import { mulberry32, generateRampSeries } from './simulate'

function gaussian(rand: () => number): number {
  let u = rand()
  let v = rand()
  while (u <= 0) u = rand()
  while (v <= 0) v = rand()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

/** Spectral 1/f^β noise. β = 0 white, 1 pink, 2 Brownian. */
function powerLaw(count: number, beta: number, seed: number): number[] {
  const rand = mulberry32(seed)
  const re = new Float64Array(count)
  const im = new Float64Array(count)
  for (let k = 1; k < count / 2; k++) {
    const amp = gaussian(rand) * Math.pow(k, -beta / 2)
    const phase = 2 * Math.PI * rand()
    re[k] = amp * Math.cos(phase)
    im[k] = amp * Math.sin(phase)
    re[count - k] = re[k] ?? 0
    im[count - k] = -(im[k] ?? 0)
  }
  const out: number[] = []
  for (let t = 0; t < count; t++) {
    let sum = 0
    for (let k = 0; k < count; k++) {
      const angle = (2 * Math.PI * k * t) / count
      sum += (re[k] ?? 0) * Math.cos(angle) + (im[k] ?? 0) * Math.sin(angle)
    }
    out.push(sum / count)
  }
  return out
}

function window(partial: Partial<DfaWindow> & Pick<DfaWindow, 'tSec' | 'alpha' | 'hr'>): DfaWindow {
  return {
    artifactPct: 0,
    excluded: false,
    beats: 200,
    ...partial,
  }
}

describe('artifact correction', () => {
  it('interpolates beats more than 20% from the local median and keeps an exact 20%', () => {
    const series = [1000, 1000, 1000, 500, 1000, 1000, 1000]
    const corrected = correctArtifacts(series)
    expect(corrected.artifactCount).toBe(1)
    expect(corrected.artifactPct).toBeCloseTo(100 / 7, 8)
    expect(corrected.artifactIndex).toEqual([3])
    expect(corrected.corrected[3]).toBeCloseTo(1000, 8)
    expect(corrected.corrected).toHaveLength(series.length)

    const exact = [1000, 1000, 1000, 1200, 1000, 1000]
    expect(correctArtifacts(exact).artifactCount).toBe(0)
    const over = [1000, 1000, 1000, 1201, 1000, 1000]
    expect(correctArtifacts(over).artifactCount).toBe(1)

    const edges = correctArtifacts([250, 1000, 1000, 2400])
    expect(edges.artifactIndex).toEqual([0, 3])
    expect(edges.corrected[0]).toBeCloseTo(1000, 8)
    expect(edges.corrected[3]).toBeCloseTo(1000, 8)
  })

  it('fills a run of artifacts and ignores non-finite values', () => {
    const corrected = correctArtifacts([1000, 400, 1600, 1000])
    expect(corrected.artifactCount).toBe(2)
    expect(corrected.corrected[1]).toBeCloseTo(1000, 8)
    expect(corrected.corrected[2]).toBeCloseTo(1000, 8)

    const missing = correctArtifacts([1000, Number.NaN, 1000, 1000])
    expect(missing.artifactCount).toBe(1)
    expect(missing.corrected[1]).toBeCloseTo(1000, 8)
    expect(correctArtifacts([]).artifactPct).toBe(0)
  })
})

describe('DFA a1', () => {
  it('matches a hand-computed fluctuation for one box', () => {
    // Mean 2.5, profile [-1.5, -2, -1.5, 0], linear detrend leaves RMS 0.5.
    expect(dfaFluctuation([1, 2, 3, 4], 4)).toBeCloseTo(0.5, 8)
    expect(dfaFluctuation([1, 2, 3, 4], 3)).toBeGreaterThan(0)
    expect(dfaFluctuation([1, 2, 3, 4], 5)).toBeNull()
    expect(dfaFluctuation([], 4)).toBeNull()
    expect(dfaFluctuation([1, Number.NaN, 3, 4], 4)).toBeNull()
  })

  it('returns null for series that are too short or perfectly flat', () => {
    expect(dfaAlpha([])).toBeNull()
    expect(dfaAlpha([800, 810, 790])).toBeNull()
    expect(dfaAlpha(Array.from({ length: 31 }, () => 800))).toBeNull()
    expect(dfaAlpha(Array.from({ length: 64 }, () => 800))).toBeNull()
    expect(dfaAlpha([Number.NaN, 800, 800, 800, 800, 800, 800, 800])).toBeNull()
  })

  it('is about 0.5 for white noise, 1 for pink noise, and 1.5 for Brownian motion', () => {
    const white = powerLaw(2048, 0, 11)
    const pink = powerLaw(2048, 1, 12)
    const rand = mulberry32(13)
    const brown: number[] = []
    let level = 0
    for (let i = 0; i < 2048; i++) {
      level += gaussian(rand)
      brown.push(level)
    }
    const whiteAlpha = dfaAlpha(white)
    const pinkAlpha = dfaAlpha(pink)
    const brownAlpha = dfaAlpha(brown)
    expect(whiteAlpha).not.toBeNull()
    expect(pinkAlpha).not.toBeNull()
    expect(brownAlpha).not.toBeNull()
    expect(whiteAlpha ?? 0).toBeGreaterThan(0.35)
    expect(whiteAlpha ?? 0).toBeLessThan(0.65)
    expect(pinkAlpha ?? 0).toBeGreaterThan(0.8)
    expect(pinkAlpha ?? 0).toBeLessThan(1.2)
    expect(brownAlpha ?? 0).toBeGreaterThan(1.3)
    expect(brownAlpha ?? 0).toBeLessThan(1.7)
    expect((whiteAlpha ?? 0) < (pinkAlpha ?? 0)).toBe(true)
    expect((pinkAlpha ?? 0) < (brownAlpha ?? 0)).toBe(true)
  })
})

describe('rolling windows', () => {
  it('steps every 10 seconds after the first two minutes and flags dirty windows', () => {
    const clean = Array.from({ length: 130 }, () => 1000)
    const windows = rollingDfa(clean)
    expect(windows.map((item) => item.tSec)).toEqual([120, 130])
    expect(windows.every((item) => item.beats === 120 || item.tSec === 130)).toBe(true)
    expect(latestDfaWindow(clean.slice(0, 100))).toBeNull()
    expect(latestDfaWindow(clean)?.tSec).toBe(130)

    const dirty = Array.from({ length: 240 }, (_, index) => 800 + Math.round(25 * Math.sin(index / 2.5)))
    for (let index = 0; index < 12; index++) dirty[index * 10] = 400
    const kept = assessWindow(dirty, 120)
    expect(kept.artifactPct).toBe(5)
    expect(kept.artifactPct > ARTIFACT_EXCLUDE_PCT).toBe(false)
    expect(kept.alpha).not.toBeNull()
    expect(kept.excluded).toBe(false)

    dirty[5] = 400
    const dropped = assessWindow(dirty, 120)
    expect(dropped.artifactPct).toBeGreaterThan(ARTIFACT_EXCLUDE_PCT)
    expect(dropped.excluded).toBe(true)
    expect(dropped.alpha).not.toBeNull()
  })

  it('uses beat times when they are stored, and stays quick for an hour of beats', () => {
    const rr = Array.from({ length: 130 }, () => 1000)
    const beatTimesMs = rr.map((_, index) => (index + 1) * 1000 + (index > 80 ? 5000 : 0))
    const timed = rollingDfa(rr, { beatTimesMs })
    expect(timed[0]?.tSec).toBe(120)
    expect(timed[0]?.beats).toBeLessThan(120)

    const rand = mulberry32(3)
    const hour = Array.from({ length: 9000 }, () => 400 + Math.round((rand() - 0.5) * 30))
    const started = performance.now()
    const analysis = analyzeDfa(hour)
    expect(performance.now() - started).toBeLessThan(1500)
    const duration = hour.reduce((sum, value) => sum + value, 0) / 1000
    expect(analysis.windows.length).toBe(Math.floor((duration - 120) / 10) + 1)
    expect(analysis.durationSec).toBeCloseTo(hour.reduce((sum, value) => sum + value, 0) / 1000, 6)
  })
})

describe('threshold estimates', () => {
  it('reads LT1 from the DFA versus heart-rate line and refuses to extrapolate LT2', () => {
    const windows: DfaWindow[] = []
    for (let hr = 100; hr <= 180; hr += 5) {
      windows.push(window({ tSec: 120 + windows.length * 10, hr, alpha: 1.5 - 0.005 * hr }))
    }
    const estimate = estimateThresholds(windows, 20 * 60)
    expect(estimate.lt1.reached).toBe(true)
    expect(estimate.lt1.method).toBe('regression')
    expect(estimate.lt1.hr).toBeCloseTo(150, 6)
    expect(estimate.lt2.reached).toBe(false)
    expect(estimate.lt2.hr).toBeNull()
    expect(estimate.confidence).toBe('ok')
    expect(estimate.note).toContain('anaerobic threshold was not reached')
  })

  it('ignores excluded windows and describes short, flat, and noisy series', () => {
    const windows: DfaWindow[] = []
    for (let hr = 100; hr <= 200; hr += 5) {
      windows.push(window({ tSec: 120 + windows.length * 10, hr, alpha: 1.5 - 0.005 * hr }))
    }
    for (let extra = 0; extra < 3; extra++) {
      windows.push(window({ tSec: 400 + extra, hr: 40, alpha: 0, excluded: true, artifactPct: 40 }))
    }
    const estimate = estimateThresholds(windows, 20 * 60)
    expect(estimate.lt1.hr).toBeCloseTo(150, 6)
    expect(estimate.lt2.hr).toBeCloseTo(200, 6)
    expect(estimate.confidence).toBe('ok')

    const flat = estimateThresholds(
      [window({ tSec: 120, hr: 60, alpha: 1 }), window({ tSec: 130, hr: 62, alpha: 0.98 })],
      150,
    )
    expect(flat.confidence).toBe('short')
    expect(flat.lt1.hr).toBeNull()
    expect(flat.note).toContain('Not enough valid')

    const easy = Array.from({ length: 20 }, (_, index) =>
      window({ tSec: 120 + index * 10, hr: 120 + index * 0.2, alpha: 1.05 }),
    )
    const held = estimateThresholds(easy, 15 * 60)
    expect(held.confidence).toBe('not_reached')
    expect(held.note).toContain('did not rise enough')
  })

  it('estimates both thresholds on the synthetic ramp', () => {
    const ramp = generateRampSeries()
    const analysis = analyzeDfa(ramp.rr, { beatTimesMs: ramp.beatTimesMs })
    expect(analysis.windows.length).toBeGreaterThan(30)
    expect(analysis.lt1.reached).toBe(true)
    expect(analysis.lt1.hr ?? 0).toBeGreaterThan(115)
    expect(analysis.lt1.hr ?? 0).toBeLessThan(160)
    expect(analysis.lt2.reached).toBe(true)
    expect(analysis.lt2.hr ?? 0).toBeGreaterThan((analysis.lt1.hr ?? 0) + 5)
    expect(analysis.lt2.hr ?? 999).toBeLessThan(190)
    expect(analysis.confidence === 'ok' || analysis.confidence === 'limited').toBe(true)
  })

  it('does not report LT1 at or above LT2 heart rate', () => {
    const windows: DfaWindow[] = [
      window({ tSec: 120, hr: 140, alpha: 0.72 }),
      window({ tSec: 180, hr: 148, alpha: 0.48 }),
      window({ tSec: 240, hr: 156, alpha: 0.82 }),
      window({ tSec: 300, hr: 164, alpha: 0.78 }),
      window({ tSec: 360, hr: 172, alpha: 0.7 }),
      window({ tSec: 420, hr: 176, alpha: 0.66 }),
    ]
    const estimate = estimateThresholds(windows, 12 * 60)
    if (estimate.lt1.hr != null && estimate.lt2.hr != null) {
      expect(estimate.lt1.hr).toBeLessThan(estimate.lt2.hr)
    } else {
      expect(estimate.lt1.reached).toBe(false)
      expect(estimate.lt2.reached).toBe(false)
      expect(estimate.note).toMatch(/uncertain|not reached|did not fall/i)
    }
  })
})
