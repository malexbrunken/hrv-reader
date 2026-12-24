import { describe, expect, it } from 'vitest'
import type { DfaWindow } from '../hrv/dfa'
import { generateRampSeries } from '../hrv/simulate'
import type { SessionStep } from '../model'
import {
  estimateRampThresholds,
  estimateSpeedAtThreshold,
  guardThresholdPhysiology,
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
  it('estimates threshold speed from a downward ramp and keeps LT1 slower than LT2', () => {
    const ramp = generateRampSeries()
    const speeds = [8.0, 8.5, 9.0, 9.5, 10.0, 10.6]
    const durationSec = Math.max(1, Math.round((ramp.beatTimesMs[ramp.beatTimesMs.length - 1] ?? 1000) / 1000))
    const steps: SessionStep[] = ramp.steps.map((mark, index) => {
      const next = ramp.steps[index + 1]
      const mph = speeds[index] ?? 8
      return {
        startSec: mark.startSec,
        index,
        label: `Step ${index + 1}`,
        isLeadIn: false,
        targetMph: mph,
        actualMph: mph,
        startElapsedSec: mark.startSec,
        endElapsedSec: next?.startSec ?? durationSec,
      }
    })
    const result = estimateRampThresholds(ramp.rr, ramp.beatTimesMs, steps, durationSec)
    expect(result.lt1.hr).not.toBeNull()
    expect(result.lt2.hr).not.toBeNull()
    expect(result.lt1.hr ?? 0).toBeLessThan(result.lt2.hr ?? 0)
    expect(result.lt1Speed.mph).not.toBeNull()
    expect(result.lt2Speed.mph).not.toBeNull()
    expect(result.lt1Speed.mph ?? 99).toBeLessThan(result.lt2Speed.mph ?? 0)
    expect(result.lt1Speed.label).toMatch(/mph/)
    expect(result.lt2Speed.label).toMatch(/mph/)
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
    expect(lt1.mph ?? 0).toBeLessThan(lt2.mph ?? 0)
  })

  it('keeps LT1 slower than LT2 on a clean downward ramp', () => {
    const alphaPoints = [
      { alpha: 0.95, mph: 8.0 },
      { alpha: 0.86, mph: 8.5 },
      { alpha: 0.78, mph: 9.0 },
      { alpha: 0.72, mph: 9.5 },
      { alpha: 0.64, mph: 9.7 },
      { alpha: 0.55, mph: 10.0 },
      { alpha: 0.48, mph: 10.3 },
      { alpha: 0.41, mph: 10.6 },
    ]
    const hrPoints = [
      { hr: 132, mph: 8.0 },
      { hr: 141, mph: 8.5 },
      { hr: 149, mph: 9.0 },
      { hr: 156, mph: 9.5 },
      { hr: 163, mph: 10.0 },
      { hr: 171, mph: 10.6 },
    ]
    const lt1 = estimateSpeedAtThreshold(alphaPoints, hrPoints, { hr: 154, method: 'crossing', reached: true }, 0.75, true)
    const lt2 = estimateSpeedAtThreshold(alphaPoints, hrPoints, { hr: 169, method: 'crossing', reached: true }, 0.5, true)
    expect(lt1.mph).not.toBeNull()
    expect(lt2.mph).not.toBeNull()
    expect(lt1.mph ?? 99).toBeLessThan(lt2.mph ?? 0)
    expect(lt1.uncertain).toBe(false)
    expect(lt2.uncertain).toBe(false)
  })

  it('suppresses inverted or upward-sloping speed estimates', () => {
    const noisy = [
      { alpha: 0.7, mph: 9.5 },
      { alpha: 0.62, mph: 9.7 },
      { alpha: 0.48, mph: 9.7 },
      { alpha: 0.66, mph: 10.0 },
      { alpha: 0.8, mph: 10.3 },
      { alpha: 0.72, mph: 10.6 },
      { alpha: 0.68, mph: 10.9 },
      { alpha: 0.55, mph: 11.2 },
    ]
    const hrPoints = [
      { hr: 150, mph: 9.5 },
      { hr: 164, mph: 9.7 },
      { hr: 170, mph: 10.3 },
      { hr: 175, mph: 10.9 },
    ]
    const noisyLt1 = estimateSpeedAtThreshold(noisy, hrPoints, { hr: 164, method: 'crossing', reached: true }, 0.75, true)
    const noisyLt2 = estimateSpeedAtThreshold(noisy, hrPoints, { hr: 175, method: 'crossing', reached: true }, 0.5, true)
    const noisyPaired = guardThresholdPhysiology(
      { hr: 164, method: 'crossing', reached: true },
      { hr: 175, method: 'crossing', reached: true },
      noisyLt1,
      noisyLt2,
      true,
      noisy,
    )
    expect(noisyPaired.lt1Speed.mph).toBeNull()
    expect(noisyPaired.lt2Speed.mph).toBeNull()
    expect(noisyPaired.lt1Speed.label).toBe('Speed uncertain')
    expect(noisyPaired.lt2Speed.label).toBe('Speed uncertain')
    expect((noisyPaired.lt1Speed.mph ?? 0) > (noisyPaired.lt2Speed.mph ?? 0)).toBe(false)
    expect(noisyPaired.speedNote).toMatch(/uncertain/i)

    const upward = [
      { alpha: 0.55, mph: 9.5 },
      { alpha: 0.62, mph: 9.7 },
      { alpha: 0.7, mph: 10.0 },
      { alpha: 0.78, mph: 10.3 },
      { alpha: 0.85, mph: 10.6 },
    ]
    const upLt1 = estimateSpeedAtThreshold(upward, hrPoints, { hr: 164, method: 'regression', reached: true }, 0.75, true)
    const upLt2 = estimateSpeedAtThreshold(upward, hrPoints, { hr: 175, method: 'regression', reached: true }, 0.5, true)
    const upPaired = guardThresholdPhysiology(
      { hr: 164, method: 'regression', reached: true },
      { hr: 175, method: 'regression', reached: true },
      upLt1,
      upLt2,
      true,
      upward,
    )
    expect(upPaired.lt1Speed.mph).toBeNull()
    expect(upPaired.lt2Speed.mph).toBeNull()
    expect(upPaired.lt1Speed.label).toBe('Speed uncertain')
    expect(upPaired.lt2Speed.label).toBe('Speed uncertain')
    expect(upPaired.speedNote).toMatch(/did not fall as treadmill speed rose|uncertain/i)
  })

  it('hides inverted LT1 and LT2 heart rates', () => {
    const guarded = guardThresholdPhysiology(
      { hr: 175, method: 'crossing', reached: true },
      { hr: 164, method: 'crossing', reached: true },
      { mph: 9.7, pace: '6:11/mi', label: '9.7 mph · 6:11/mi', uncertain: false },
      { mph: 10.9, pace: '5:30/mi', label: '10.9 mph · 5:30/mi', uncertain: false },
      true,
      [
        { alpha: 0.9, mph: 9.5 },
        { alpha: 0.7, mph: 10.3 },
        { alpha: 0.5, mph: 10.9 },
      ],
    )
    expect(guarded.lt1.hr).toBeNull()
    expect(guarded.lt2.hr).toBeNull()
    expect(guarded.lt1.reached).toBe(false)
    expect(guarded.lt2.reached).toBe(false)
  })
})
