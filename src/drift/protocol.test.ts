import { describe, expect, it } from 'vitest'
import { formatPace } from '../ramp/speed'
import { DEFAULT_DRIFT_MPH, defaultDriftProtocol } from './protocol'

describe('defaultDriftProtocol', () => {
  it('starts the steady block at 9.5 mph (6:19/mi)', () => {
    expect(DEFAULT_DRIFT_MPH).toBe(9.5)
    expect(defaultDriftProtocol().targetMph).toBe(9.5)
    expect(formatPace(DEFAULT_DRIFT_MPH)).toBe('6:19/mi')
  })
})
