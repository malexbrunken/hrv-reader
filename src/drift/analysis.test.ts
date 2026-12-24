import { describe, expect, it } from 'vitest'
import type { HrSample, SpeedSample } from '../model'
import {
  computeDriftMetrics,
  driftVerdict,
  fitTestWindow,
  liveDriftSnapshot,
} from './analysis'

function hrSeries(startSec: number, endSec: number, hrAt: (t: number) => number): HrSample[] {
  const samples: HrSample[] = []
  for (let t = startSec; t < endSec; t++) samples.push({ tSec: t, hr: hrAt(t) })
  return samples
}

function speedSeries(startSec: number, endSec: number, mph: number): SpeedSample[] {
  const samples: SpeedSample[] = []
  for (let t = startSec; t < endSec; t++) samples.push({ tSec: t, mph })
  return samples
}

describe('computeDriftMetrics', () => {
  it('splits the test block in half after warmup and reports HR drift percent', () => {
    const hr = [
      ...hrSeries(0, 900, () => 130),
      ...hrSeries(900, 2700, () => 150),
      ...hrSeries(2700, 4500, () => 156),
    ]
    const metrics = computeDriftMetrics({
      hr,
      warmupSec: 900,
      testDurationSec: 3600,
      durationSec: 4500,
      targetMph: 9.2,
    })
    expect(metrics.warmupSec).toBe(900)
    expect(metrics.testDurationSec).toBe(3600)
    expect(metrics.firstHalfAvgHr).toBeCloseTo(150, 5)
    expect(metrics.secondHalfAvgHr).toBeCloseTo(156, 5)
    expect(metrics.hrDriftBpm).toBeCloseTo(6, 5)
    expect(metrics.hrDriftPct).toBeCloseTo(4, 5)
    expect(metrics.verdict).toBe('ceiling')
    expect(metrics.incomplete).toBe(false)
  })

  it('classifies verdicts at the 3.5% and 5% thresholds', () => {
    expect(driftVerdict(3.49)).toBe('below')
    expect(driftVerdict(3.5)).toBe('ceiling')
    expect(driftVerdict(5)).toBe('ceiling')
    expect(driftVerdict(5.01)).toBe('above')
    expect(driftVerdict(null)).toBe('unknown')
  })

  it('computes Pa:Hr decoupling from speed and heart rate', () => {
    const hr = [...hrSeries(0, 600, () => 140), ...hrSeries(600, 2400, () => 150), ...hrSeries(2400, 4200, () => 157.5)]
    const speed = speedSeries(0, 4200, 9)
    const metrics = computeDriftMetrics({
      hr,
      speed,
      warmupSec: 600,
      testDurationSec: 3600,
      durationSec: 4200,
    })
    expect(metrics.hasSpeed).toBe(true)
    expect(metrics.hrDriftPct).toBeCloseTo(5, 5)
    expect(metrics.paHrDecouplingPct).toBeCloseTo(((9 / 150 - 9 / 157.5) / (9 / 150)) * 100, 5)
  })

  it('auto-fits a short run to the remaining duration after warmup', () => {
    const window = fitTestWindow(40 * 60, 15 * 60, 60 * 60)
    expect(window.warmupSec).toBe(900)
    expect(window.testDurationSec).toBe(25 * 60)
    const hr = [...hrSeries(0, 900, () => 135), ...hrSeries(900, 1650, () => 148), ...hrSeries(1650, 2400, () => 151)]
    const metrics = computeDriftMetrics({
      hr,
      warmupSec: 900,
      testDurationSec: 3600,
      durationSec: 2400,
    })
    expect(metrics.testDurationSec).toBe(1500)
    expect(metrics.firstHalfAvgHr).toBeCloseTo(148, 5)
    expect(metrics.secondHalfAvgHr).toBeCloseTo(151, 5)
    expect(metrics.incomplete).toBe(false)
  })

  it('marks a very short block incomplete and withholds the verdict', () => {
    const hr = hrSeries(0, 300, () => 150)
    const metrics = computeDriftMetrics({
      hr,
      warmupSec: 0,
      testDurationSec: 300,
      durationSec: 300,
    })
    expect(metrics.incomplete).toBe(true)
    expect(metrics.verdict).toBe('unknown')
  })

  it('computes RMSSD for each half when RR is present', () => {
    const rr: number[] = []
    const beatTimesMs: number[] = []
    let clock = 0
    for (let i = 0; i < 4000; i++) {
      const interval = i < 2000 ? 400 : 390
      clock += interval
      rr.push(interval)
      beatTimesMs.push(clock)
    }
    const hr = hrSeries(0, 1600, (t) => (t < 800 ? 150 : 154))
    const metrics = computeDriftMetrics({
      hr,
      rr,
      beatTimesMs,
      warmupSec: 0,
      testDurationSec: 1600,
      durationSec: 1600,
    })
    expect(metrics.firstHalfRmssd).not.toBeNull()
    expect(metrics.secondHalfRmssd).not.toBeNull()
  })
})

describe('liveDriftSnapshot', () => {
  it('locks first-half HR when the second half starts', () => {
    const hr = [...hrSeries(0, 60, () => 150), ...hrSeries(60, 90, () => 156)]
    const first = liveDriftSnapshot(hr, 40, 0, 120)
    expect(first.phase).toBe('first')
    expect(first.firstHalfLocked).toBe(false)
    expect(first.hrDriftPct).toBeNull()
    const second = liveDriftSnapshot(hr, 90, 0, 120)
    expect(second.phase).toBe('second')
    expect(second.firstHalfLocked).toBe(true)
    expect(second.firstHalfAvgHr).toBeCloseTo(150, 5)
    expect(second.secondHalfAvgHr).toBeCloseTo(156, 5)
    expect(second.hrDriftPct).toBeCloseTo(4, 5)
  })
})
