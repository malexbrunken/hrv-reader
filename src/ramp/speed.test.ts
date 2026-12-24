import { describe, expect, it } from 'vitest'
import {
  buildRampPlan,
  defaultRampProtocol,
  formatMph,
  formatPace,
  formatSpeedPace,
  nudgeMph,
  paceSecondsPerMile,
  roundMph,
} from './speed'

describe('treadmill speed helpers', () => {
  it('snaps to exact 0.1 mph steps', () => {
    expect(roundMph(8)).toBe(8)
    expect(roundMph(8.04)).toBe(8)
    expect(roundMph(8.05)).toBe(8.1)
    expect(roundMph(9.74)).toBe(9.7)
    expect(roundMph(0.4)).toBe(1)
    expect(formatMph(8)).toBe('8.0 mph')
    expect(formatMph(9.5)).toBe('9.5 mph')
    expect(nudgeMph(9.5, 0.1)).toBe(9.6)
    expect(nudgeMph(9.5, -0.1)).toBe(9.4)
  })

  it('formats min/mi pace from treadmill speed', () => {
    expect(paceSecondsPerMile(8)).toBe(450)
    expect(formatPace(7.5)).toBe('8:00/mi')
    expect(formatPace(8)).toBe('7:30/mi')
    expect(formatPace(8.5)).toBe('7:04/mi')
    expect(formatPace(9)).toBe('6:40/mi')
    expect(formatPace(9.5)).toBe('6:19/mi')
    expect(formatPace(9.7)).toBe('6:11/mi')
    expect(formatPace(10)).toBe('6:00/mi')
    expect(formatPace(10.3)).toBe('5:50/mi')
    expect(formatPace(10.6)).toBe('5:40/mi')
    expect(formatPace(10.9)).toBe('5:30/mi')
    expect(formatPace(11.2)).toBe('5:21/mi')
    expect(formatPace(11.5)).toBe('5:13/mi')
    expect(formatSpeedPace(10)).toBe('10.0 mph · 6:00/mi')
  })
})

describe('ramp ladder generation', () => {
  it('builds the default lead-in and 10-second pace ladder', () => {
    const plan = buildRampPlan(defaultRampProtocol())
    expect(plan).toHaveLength(12)
    expect(plan[0]).toMatchObject({
      label: 'Lead-in',
      isLeadIn: true,
      targetMph: 7.5,
      durationSec: 120,
    })
    expect(plan.slice(1).map((step) => step.targetMph)).toEqual([
      8.0, 8.5, 9.0, 9.5, 9.7, 10.0, 10.3, 10.6, 10.9, 11.2, 11.5,
    ])
    expect(plan.slice(1).every((step) => step.durationSec === 180 && !step.isLeadIn)).toBe(true)
    expect(plan[4]?.targetMph).toBe(9.5)
    expect(formatPace(plan[4]?.targetMph)).toBe('6:19/mi')
    expect(formatPace(plan[6]?.targetMph)).toBe('6:00/mi')
    expect(formatPace(plan[7]?.targetMph)).toBe('5:50/mi')
  })

  it('omits the lead-in when it is set to 0 minutes', () => {
    const plan = buildRampPlan({ ...defaultRampProtocol(), leadInMin: 0 })
    expect(plan[0]).toMatchObject({ label: 'Step 1', isLeadIn: false, targetMph: 8 })
    expect(plan).toHaveLength(11)
  })

  it('builds a custom constant-increment ladder on 0.1 mph steps', () => {
    const plan = buildRampPlan({
      ...defaultRampProtocol(),
      mode: 'custom',
      leadInMin: 1,
      leadInMph: 7.2,
      startMph: 8,
      incrementMph: 0.4,
      stepMin: 4,
      stepCount: 5,
    })
    expect(plan[0]).toMatchObject({ label: 'Lead-in', targetMph: 7.2, durationSec: 60 })
    expect(plan.slice(1).map((step) => step.targetMph)).toEqual([8.0, 8.4, 8.8, 9.2, 9.6])
    expect(plan.slice(1).every((step) => step.durationSec === 240)).toBe(true)
  })
})
