import { roundMph } from '../ramp/speed'

export const DRIFT_WARMUP_MINUTES = [0, 10, 15, 20] as const
export const DRIFT_TEST_MINUTES = [30, 45, 60] as const
export const DEFAULT_DRIFT_WARMUP_MIN = 15
export const DEFAULT_DRIFT_TEST_MIN = 60
export const DEFAULT_DRIFT_MPH = 9.2

export interface DriftProtocol {
  warmupMin: number
  testMin: number
  targetMph: number
  targetHr: number | null
}

export function defaultDriftProtocol(): DriftProtocol {
  return {
    warmupMin: DEFAULT_DRIFT_WARMUP_MIN,
    testMin: DEFAULT_DRIFT_TEST_MIN,
    targetMph: DEFAULT_DRIFT_MPH,
    targetHr: null,
  }
}

export function clampWarmupMin(value: number): number {
  if ((DRIFT_WARMUP_MINUTES as readonly number[]).includes(value)) return value
  if (!Number.isFinite(value)) return DEFAULT_DRIFT_WARMUP_MIN
  return Math.min(20, Math.max(0, Math.round(value)))
}

export function clampTestMin(value: number): number {
  if ((DRIFT_TEST_MINUTES as readonly number[]).includes(value)) return value
  if (!Number.isFinite(value)) return DEFAULT_DRIFT_TEST_MIN
  if (value <= 37) return 30
  if (value <= 52) return 45
  return 60
}

export function clampTargetHr(value: number | null): number | null {
  if (value == null || !Number.isFinite(value)) return null
  const rounded = Math.round(value)
  if (rounded < 60 || rounded > 220) return null
  return rounded
}

export function clampDriftMph(value: number): number {
  return roundMph(value)
}
