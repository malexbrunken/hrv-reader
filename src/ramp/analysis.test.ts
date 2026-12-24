import { describe, expect, it } from 'vitest'
import type { DfaWindow } from '../hrv/dfa'
import type { SessionStep } from '../model'
import {
  estimateRampThresholds,
  estimateSpeedAtThreshold,
  normalizeRampSteps,
  speedAtTime,
  summarizeRampSteps,
} from './analysis'

function beatsAt(hr: number, startSec: number, endSec: number): { rr: number[]; times: number[] } {
  const rrMs = 60000 / hr
  const rr: number[] = []
  const times: number[] = []
  let t = startSec
  while (t + rrMs / 1000 <= endSec + 1e-9) {
    t += rrMs / 1000
    rr.push(rrMs)
    times.push(t * 1000)
  }
  return { rr, times }
}

function guidedSteps(): SessionStep[] {
  return [
    {
      startSec: 0,
      index: 0,
      label: 'Lead-in',
      isLeadIn: true,
      targetMph: 7.5,
      actualMph: 7.5,
      startElapsedSec: 0,
      endElapsedSec: 120,
    },
    {
      startSec: 120,
      index: 1,
      label: 'Step 1',
      isLeadIn: false,
      targetMph: 8,
      actualMph: 8,
      startElapsedSec: 120,
      endElapsedSec: 300,
    },
    {
      startSec: 300,
      index: 2,
      label: 'Step 2',
      isLeadIn: false,
      targetMph: 9.5,
      actualMph: 9.6,
      startElapsedSec: 300,
      endElapsedSec: 480,
    },
    {
      startSec: 480,
      index: 3,
      label: 'Step 3',
      isLeadIn: false,
      targetMph: 10.3,
      actualMph: 10.3,
      startElapsedSec: 480,
      endElapsedSec: 660,
    },
  ]
}

describe('ramp step normalization', () => {
  it('keeps old startSec marks and infers end times', () => {
    const steps = normalizeRampSteps([{ startSec: 0 }, { startSec: 180 }], 400)
    expect(steps).toHaveLength(2)
    expect(steps[0]).toMatchObject({ startElapsedSec: 0, endElapsedSec: 180, actualMph: null, label: 'Step 1' })
    expect(steps[1]).toMatchObject({ startElapsedSec: 180, endElapsedSec: 400, label: 'Step 2' })
  })

  it('looks up recorded treadmill speed at a window time', () => {
    const steps = normalizeRampSteps(guidedSteps(), 660)
    expect(speedAtTime(steps, 30)).toBe(7.5)
    expect(speedAtTime(steps, 200)).toBe(8)
    expect(speedAtTime(steps, 310)).toBe(9.6)
  })
})

describe('step aggregation', () => {
  it('averages HR, DFA a1, and artifacts inside each step', () => {
    const lead = beatsAt(120, 0, 120)
    const first = beatsAt(140, 120, 300)
    const second = beatsAt(155, 300, 480)
    const third = beatsAt(170, 480, 660)
    const rr = [...lead.rr, ...first.rr, ...second.rr, ...third.rr]
    const beatTimesMs = [...lead.times, ...first.times, ...second.times, ...third.times]
    const windows: DfaWindow[] = [
      { tSec: 120, alpha: 1.05, hr: 120, artifactPct: 1, excluded: false, beats: 200 },
      { tSec: 240, alpha: 0.9, hr: 140, artifactPct: 1.2, excluded: false, beats: 220 },
      { tSec: 300, alpha: 0.82, hr: 142, artifactPct: 1.1, excluded: false, beats: 220 },
      { tSec: 420, alpha: 0.7, hr: 155, artifactPct: 2, excluded: false, beats: 230 },
      { tSec: 480, alpha: 0.62, hr: 156, artifactPct: 2.1, excluded: false, beats: 230 },
      { tSec: 600, alpha: 0.48, hr: 170, artifactPct: 6, excluded: true, beats: 240 },
      { tSec: 660, alpha: 0.44, hr: 171, artifactPct: 1.5, excluded: false, beats: 240 },
    ]
    const rows = summarizeRampSteps(rr, beatTimesMs, guidedSteps(), 660, windows)
    expect(rows).toHaveLength(4)
    expect(rows[0]?.avgHr).toBeCloseTo(120, 0)
    expect(rows[1]?.avgHr).toBeCloseTo(140, 0)
    expect(rows[2]?.actualMph).toBe(9.6)
    expect(rows[1]?.avgAlpha).toBeCloseTo(0.86, 2)
    expect(rows[3]?.avgAlpha).toBeCloseTo(0.44, 2)
    expect(rows[0]?.artifactPct).toBeGreaterThanOrEqual(0)
    expect(rows[1]?.durationSec).toBe(180)
  })
})

describe('LT1 and LT2 speed', () => {
  it('estimates threshold speed from clean non-lead-in windows', () => {
    const lead = beatsAt(118, 0, 120)
    const first = beatsAt(135, 120, 300)
    const second = beatsAt(150, 300, 480)
    const third = beatsAt(168, 480, 660)
    const rr = [...lead.rr, ...first.rr, ...second.rr, ...third.rr]
    const beatTimesMs = [...lead.times, ...first.times, ...second.times, ...third.times]
    const result = estimateRampThresholds(rr, beatTimesMs, guidedSteps(), 660)
    expect(result.usedLeadInFilter).toBe(true)
    if (result.lt1.hr != null) {
      expect(result.lt1Speed.mph).not.toBeNull()
      expect(result.lt1Speed.label).toMatch(/mph/)
    }
    if (result.lt2.hr != null) {
      expect(result.lt2Speed.mph).not.toBeNull()
    }
  })

  it('interpolates speed when alpha crosses 0.75 and 0.50', () => {
    const alphaPoints = [
      { alpha: 0.92, mph: 8.0 },
      { alpha: 0.8, mph: 9.5 },
      { alpha: 0.7, mph: 9.7 },
      { alpha: 0.58, mph: 10.3 },
      { alpha: 0.46, mph: 10.6 },
      { alpha: 0.4, mph: 10.9 },
    ]
    const hrPoints = [
      { hr: 138, mph: 8.0 },
      { hr: 152, mph: 9.7 },
      { hr: 170, mph: 10.6 },
    ]
    const lt1 = estimateSpeedAtThreshold(alphaPoints, hrPoints, { hr: 148, method: 'crossing', reached: true }, 0.75, true)
    const lt2 = estimateSpeedAtThreshold(alphaPoints, hrPoints, { hr: 166, method: 'crossing', reached: true }, 0.5, true)
    expect(lt1.mph).toBe(9.6)
    expect(lt1.pace).toBe('6:15/mi')
    expect(lt2.mph).toBe(10.5)
    expect(lt2.label).toContain('mph')
  })
})
