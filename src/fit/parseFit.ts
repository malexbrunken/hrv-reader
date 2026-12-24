import { computeDriftMetrics, hrFromRr, mpsToMph } from '../drift/analysis'
import { computeHrv, createSession } from '../hrv/metrics'
import { rrDurationSec } from '../hrv/dfa'
import type { HrSample, Session, SpeedSample } from '../model'

/** Seconds between the Unix epoch and 1989-12-31 00:00:00 UTC, the FIT epoch. */
const FIT_EPOCH_S = 631065600

const BASE_SIZE = [1, 1, 1, 2, 2, 4, 4, 1, 4, 8, 1, 2, 4, 1, 8, 8, 8]

const CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01,
  0x8801, 0x4400,
]

export interface FitSample {
  /** Seconds from the activity start. */
  tSec: number
  hr: number | null
  speedMps: number | null
  powerW: number | null
}

export interface FitActivity {
  rrMs: number[]
  samples: FitSample[]
  startedAt: string | null
  crcOk: boolean
  hrvMessageCount: number
  recordCount: number
}

interface FieldDef {
  num: number
  size: number
  base: number
}

interface MessageDef {
  global: number
  little: boolean
  fields: FieldDef[]
  fieldBytes: number
  devSize: number
}

type FieldValue = number | number[] | null

interface RawSample {
  fitTime: number
  hr: number | null
  speedMps: number | null
  powerW: number | null
}

/** CRC-16 used by the FIT protocol, over `bytes[start, end)`. */
export function fitCrc16(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0
  for (let i = start; i < end; i++) {
    const byte = bytes[i] ?? 0
    let tmp = CRC_TABLE[crc & 0xf] ?? 0
    crc = (crc >> 4) & 0x0fff
    crc = crc ^ tmp ^ (CRC_TABLE[byte & 0xf] ?? 0)
    tmp = CRC_TABLE[crc & 0xf] ?? 0
    crc = (crc >> 4) & 0x0fff
    crc = crc ^ tmp ^ (CRC_TABLE[(byte >> 4) & 0xf] ?? 0)
  }
  return crc
}

/**
 * Read HRV (global message 78) and record (global message 20) from a FIT activity.
 * HRV `time` is an array of uint16 RR intervals in seconds with scale 1000, so the
 * stored integer is already milliseconds. 0xFFFF is the invalid sentinel and is skipped.
 */
export function parseFit(bytes: Uint8Array): FitActivity {
  if (bytes.length < 12) throw new Error('This file is not a FIT activity.')
  const headerSize = bytes[0] ?? 0
  if (headerSize < 12 || bytes.length < headerSize) throw new Error('This file is not a FIT activity.')
  if (bytes[8] !== 0x2e || bytes[9] !== 0x46 || bytes[10] !== 0x49 || bytes[11] !== 0x54) {
    throw new Error('This file is not a FIT activity.')
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const dataSize = view.getUint32(4, true)
  const dataEnd = headerSize + dataSize
  if (dataSize < 0 || dataEnd > bytes.length) throw new Error('This FIT file is incomplete.')
  const crcOk = dataEnd + 2 <= bytes.length && view.getUint16(dataEnd, true) === fitCrc16(bytes, 0, dataEnd)

  const defs = new Map<number, MessageDef>()
  const rrMs: number[] = []
  const rawSamples: RawSample[] = []
  let hrvMessageCount = 0
  let recordCount = 0
  let lastTimestamp: number | null = null
  let fileCreated: number | null = null
  let sessionStart: number | null = null
  let offset = headerSize

  while (offset < dataEnd) {
    const header = bytes[offset]
    if (header == null) throw new Error('This FIT file is incomplete.')
    offset += 1

    if ((header & 0x80) !== 0) {
      const local = (header >> 5) & 0x3
      const def = defs.get(local)
      const timeOffset = header & 0x1f
      if (def == null || lastTimestamp == null) throw new Error('This FIT file is incomplete.')
      let timestamp: number = (lastTimestamp & ~0x1f) + timeOffset
      if (timestamp < lastTimestamp) timestamp += 0x20
      const timestampSize = def.fields.reduce((sum, field) => (field.num === 253 ? sum + field.size : sum), 0)
      const size = def.fieldBytes + def.devSize - timestampSize
      if (offset + size > dataEnd) throw new Error('This FIT file is incomplete.')
      const values = readValues(view, offset, def, true, timestamp)
      offset += size
      lastTimestamp = timestamp
      consume(def.global, values, true)
      continue
    }

    if ((header & 0x40) !== 0) {
      if (offset + 5 > dataEnd) throw new Error('This FIT file is incomplete.')
      const little = bytes[offset + 1] === 0
      const global = little ? view.getUint16(offset + 2, true) : view.getUint16(offset + 2, false)
      const fieldCount = bytes[offset + 4] ?? 0
      offset += 5
      if (offset + fieldCount * 3 > dataEnd) throw new Error('This FIT file is incomplete.')
      const fields: FieldDef[] = []
      let fieldBytes = 0
      for (let index = 0; index < fieldCount; index++) {
        const num = bytes[offset] ?? 0
        const size = bytes[offset + 1] ?? 0
        const base = (bytes[offset + 2] ?? 0) & 0x1f
        fields.push({ num, size, base })
        fieldBytes += size
        offset += 3
      }
      let devSize = 0
      if ((header & 0x20) !== 0) {
        if (offset >= dataEnd) throw new Error('This FIT file is incomplete.')
        const devCount = bytes[offset] ?? 0
        offset += 1
        if (offset + devCount * 3 > dataEnd) throw new Error('This FIT file is incomplete.')
        for (let index = 0; index < devCount; index++) {
          devSize += bytes[offset + 1] ?? 0
          offset += 3
        }
      }
      defs.set(header & 0x0f, { global, little, fields, fieldBytes, devSize })
      continue
    }

    const def = defs.get(header & 0x0f)
    if (def == null) throw new Error('This FIT file is incomplete.')
    const size = def.fieldBytes + def.devSize
    if (offset + size > dataEnd) throw new Error('This FIT file is incomplete.')
    const values = readValues(view, offset, def, false, null)
    offset += size
    const stamped = firstNumber(values.get(253))
    if (stamped != null) lastTimestamp = stamped
    consume(def.global, values, false)
  }

  function consume(global: number, values: Map<number, FieldValue>, compressed: boolean): void {
    if (global === 78) {
      hrvMessageCount += 1
      for (const raw of numberList(values.get(0))) {
        const ms = raw > 0 && raw < 10 ? raw * 1000 : raw
        if (ms > 0 && ms < 0xffff) rrMs.push(ms)
      }
      return
    }
    if (global === 20) {
      recordCount += 1
      const fitTime = firstNumber(values.get(253)) ?? (compressed ? lastTimestamp : null)
      if (fitTime == null) return
      const enhanced = firstNumber(values.get(73))
      const speed = firstNumber(values.get(6))
      rawSamples.push({
        fitTime,
        hr: heartRate(values.get(3)),
        speedMps: enhanced != null ? enhanced / 1000 : speed != null ? speed / 1000 : null,
        powerW: power(values.get(7)),
      })
      return
    }
    if (global === 0 && fileCreated == null) fileCreated = firstNumber(values.get(4))
    if (global === 18 && sessionStart == null) sessionStart = firstNumber(values.get(2))
  }

  const origin =
    plausibleFitTime(sessionStart) ??
    plausibleFitTime(rawSamples[0]?.fitTime ?? null) ??
    plausibleFitTime(fileCreated)
  const startedAt = origin == null ? null : fitTimeToIso(origin)

  return {
    rrMs,
    samples: rawSamples.map((sample) => ({
      tSec: origin == null ? 0 : sample.fitTime - origin,
      hr: sample.hr,
      speedMps: sample.speedMps,
      powerW: sample.powerW,
    })),
    startedAt,
    crcOk,
    hrvMessageCount,
    recordCount,
  }
}

function readValues(
  view: DataView,
  offset: number,
  def: MessageDef,
  compressed: boolean,
  timestamp: number | null,
): Map<number, FieldValue> {
  const values = new Map<number, FieldValue>()
  let cursor = offset
  for (const field of def.fields) {
    if (compressed && field.num === 253) {
      if (timestamp != null) values.set(253, timestamp)
      continue
    }
    values.set(field.num, readField(view, cursor, field, def.little))
    cursor += field.size
  }
  return values
}

function readField(view: DataView, offset: number, field: FieldDef, little: boolean): FieldValue {
  const element = BASE_SIZE[field.base]
  if (element == null || field.base === 7 || field.base === 13 || element === 0) return null
  const count = Math.floor(field.size / element)
  if (count <= 0) return null
  if (count === 1) return readElement(view, offset, field.base, little)
  const values: number[] = []
  for (let index = 0; index < count; index++) {
    const value = readElement(view, offset + index * element, field.base, little)
    if (value != null) values.push(value)
  }
  return values
}

function readElement(view: DataView, offset: number, base: number, little: boolean): number | null {
  switch (base) {
    case 0:
    case 2: {
      const value = view.getUint8(offset)
      return value === 0xff ? null : value
    }
    case 10: {
      const value = view.getUint8(offset)
      return value === 0 ? null : value
    }
    case 1: {
      const value = view.getInt8(offset)
      return value === 0x7f ? null : value
    }
    case 3: {
      const value = view.getInt16(offset, little)
      return value === 0x7fff ? null : value
    }
    case 4: {
      const value = view.getUint16(offset, little)
      return value === 0xffff ? null : value
    }
    case 11: {
      const value = view.getUint16(offset, little)
      return value === 0 ? null : value
    }
    case 5: {
      const value = view.getInt32(offset, little)
      return value === 0x7fffffff ? null : value
    }
    case 6: {
      const value = view.getUint32(offset, little)
      return value === 0xffffffff ? null : value
    }
    case 12: {
      const value = view.getUint32(offset, little)
      return value === 0 ? null : value
    }
    case 8: {
      const value = view.getFloat32(offset, little)
      return Number.isFinite(value) ? value : null
    }
    case 9: {
      const value = view.getFloat64(offset, little)
      return Number.isFinite(value) ? value : null
    }
    default:
      return null
  }
}

function firstNumber(value: FieldValue | undefined): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'number' && Number.isFinite(item)) return item
    }
  }
  return null
}

function numberList(value: FieldValue | undefined): number[] {
  if (typeof value === 'number' && Number.isFinite(value)) return [value]
  if (!Array.isArray(value)) return []
  return value.filter((item): item is number => typeof item === 'number' && Number.isFinite(item))
}

function heartRate(value: FieldValue | undefined): number | null {
  const raw = firstNumber(value)
  if (raw == null || raw < 1 || raw > 250) return null
  return raw
}

function power(value: FieldValue | undefined): number | null {
  const raw = firstNumber(value)
  if (raw == null || raw < 0 || raw > 3000) return null
  return raw
}

function plausibleFitTime(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null
  if (fitTimeToIso(value) == null) return null
  return value
}

export function fitTimeToIso(fitSeconds: number): string | null {
  if (!Number.isFinite(fitSeconds) || fitSeconds < 0 || fitSeconds > 0xfffffffe) return null
  const ms = (fitSeconds + FIT_EPOCH_S) * 1000
  if (ms < Date.UTC(2000, 0, 1) || ms > Date.UTC(2040, 0, 1)) return null
  return new Date(ms).toISOString()
}

export function fitImportMessage(activity: FitActivity): string | null {
  if (activity.rrMs.length > 0) return null
  if (activity.hrvMessageCount > 0) {
    return 'This file has HRV messages, but none of the RR intervals were valid.'
  }
  const sawHeartRate = activity.samples.some((sample) => sample.hr != null)
  const lead = sawHeartRate
    ? 'Heart rate was recorded, but there are no beat-to-beat intervals. '
    : 'This FIT file has no beat-to-beat intervals. '
  return `${lead}On the watch, turn on Log HRV: Settings → System → Data Recording → Log HRV. The chest strap has to be connected to the watch during the activity.`
}

export function sessionFromFit(activity: FitActivity, fileName: string): Session | null {
  if (activity.rrMs.length === 0) return null
  const durationSec = Math.max(1, Math.round(rrDurationSec(activity.rrMs)))
  const summary = computeHrv(activity.rrMs, { durationSec, fallbackHr: null })
  const deviceName = fileName.replace(/\.fit$/i, '').trim() || 'FIT activity'
  return createSession({
    startedAt: activity.startedAt ?? new Date().toISOString(),
    durationSec,
    source: 'fit',
    deviceName,
    batteryPercent: null,
    summary,
    rawRr: activity.rrMs,
    hrTrace: hrTraceFromFit(activity),
    speedTrace: speedTraceFromFit(activity),
  })
}

export function fitHasHeartRate(activity: FitActivity): boolean {
  return activity.samples.some((sample) => sample.hr != null)
}

export function hrTraceFromFit(activity: FitActivity): HrSample[] {
  const samples: HrSample[] = []
  for (const sample of activity.samples) {
    if (sample.hr == null || sample.hr <= 0) continue
    samples.push({ tSec: Math.max(0, sample.tSec), hr: sample.hr })
  }
  return samples
}

export function speedTraceFromFit(activity: FitActivity): SpeedSample[] {
  const samples: SpeedSample[] = []
  for (const sample of activity.samples) {
    if (sample.speedMps == null || !(sample.speedMps > 0)) continue
    samples.push({ tSec: Math.max(0, sample.tSec), mph: mpsToMph(sample.speedMps) })
  }
  return samples
}

export function fitDurationSec(activity: FitActivity): number {
  const lastSample = activity.samples[activity.samples.length - 1]?.tSec ?? 0
  const rrSec = activity.rrMs.length > 0 ? rrDurationSec(activity.rrMs) : 0
  return Math.max(1, Math.round(Math.max(lastSample, rrSec)))
}

/** Build a drift-test session from HR records, with RR kept when the file has them. */
export function sessionFromFitDrift(
  activity: FitActivity,
  fileName: string,
  options: { warmupSec: number; testDurationSec: number; targetMph?: number | null },
): Session | null {
  const hrTrace = hrTraceFromFit(activity)
  const rrHr = hrTrace.length === 0 ? hrFromRr(activity.rrMs) : []
  const hr = hrTrace.length > 0 ? hrTrace : rrHr
  if (hr.length === 0) return null
  const durationSec = fitDurationSec(activity)
  const fallbackHr = hr.reduce((sum, sample) => sum + sample.hr, 0) / hr.length
  const summary = computeHrv(activity.rrMs, { durationSec, fallbackHr })
  const speedTrace = speedTraceFromFit(activity)
  const analysis = computeDriftMetrics({
    hr,
    rr: activity.rrMs,
    speed: speedTrace,
    warmupSec: options.warmupSec,
    testDurationSec: options.testDurationSec,
    durationSec,
    targetMph: options.targetMph ?? null,
  })
  const deviceName = fileName.replace(/\.fit$/i, '').trim() || 'FIT activity'
  return createSession({
    startedAt: activity.startedAt ?? new Date().toISOString(),
    durationSec,
    source: 'fit',
    deviceName,
    batteryPercent: null,
    summary,
    rawRr: activity.rrMs,
    hrTrace: hr,
    speedTrace,
    mode: 'drift',
    drift: {
      warmupSec: analysis.warmupSec,
      testDurationSec: analysis.testDurationSec,
      targetMph: options.targetMph ?? null,
      targetHr: null,
      speedChanges: [],
    },
    driftAnalysis: analysis,
  })
}
