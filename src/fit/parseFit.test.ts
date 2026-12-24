import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { fitCrc16, fitImportMessage, parseFit, sessionFromFit, sessionFromFitDrift } from './parseFit'

function concat(parts: Uint8Array[]): Uint8Array {
  const size = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(size)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function u16(value: number, little = true): number[] {
  return little ? [value & 0xff, (value >> 8) & 0xff] : [(value >> 8) & 0xff, value & 0xff]
}

function u32(value: number): number[] {
  return [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >> 24) & 0xff]
}

function definition(
  local: number,
  global: number,
  fields: { num: number; size: number; base: number }[],
  options: { little?: boolean; dev?: { size: number }[] } = {},
): Uint8Array {
  const little = options.little !== false
  const dev = options.dev ?? []
  const header = (dev.length > 0 ? 0x60 : 0x40) | (local & 0x0f)
  const globalBytes = little ? u16(global, true) : u16(global, false)
  const bytes = [header, 0, little ? 0 : 1, ...globalBytes, fields.length]
  for (const field of fields) bytes.push(field.num, field.size, field.base)
  if (dev.length > 0) {
    bytes.push(dev.length)
    for (const field of dev) bytes.push(0, field.size, 0)
  }
  return Uint8Array.from(bytes)
}

function data(local: number, payload: number[]): Uint8Array {
  return Uint8Array.from([local & 0x0f, ...payload])
}

function compressed(local: number, offset: number, payload: number[]): Uint8Array {
  return Uint8Array.from([0x80 | ((local & 0x3) << 5) | (offset & 0x1f), ...payload])
}

function encode(records: Uint8Array[]): Uint8Array {
  const body = concat(records)
  const header = new Uint8Array(14)
  const view = new DataView(header.buffer)
  header[0] = 14
  header[1] = 0x20
  view.setUint32(4, body.length, true)
  header.set([0x2e, 0x46, 0x49, 0x54], 8)
  view.setUint16(12, fitCrc16(header, 0, 12), true)
  const withHeader = concat([header, body])
  const crc = new Uint8Array(2)
  new DataView(crc.buffer).setUint16(0, fitCrc16(withHeader), true)
  return concat([withHeader, crc])
}

const HRV = { num: 0, size: 10, base: 4 }
const TIMESTAMP = { num: 253, size: 4, base: 6 }
const HEART_RATE = { num: 3, size: 1, base: 2 }
const SPEED = { num: 6, size: 2, base: 4 }
const POWER = { num: 7, size: 2, base: 4 }

describe('FIT parser', () => {
  it('reads HRV intervals and record heart rate, speed, and power', () => {
    const fitTime = 1000000000
    const file = encode([
      definition(0, 78, [HRV]),
      data(0, [...u16(800), ...u16(810), ...u16(0xffff), ...u16(790), ...u16(0xffff)]),
      definition(1, 20, [TIMESTAMP, HEART_RATE, SPEED, POWER]),
      data(1, [...u32(fitTime), 120, ...u16(4500), ...u16(210)]),
      compressed(1, 5, [130, ...u16(4600), ...u16(220)]),
      definition(0, 78, [HRV], { dev: [{ size: 2 }] }),
      data(0, [...u16(1000), ...u16(0xffff), ...u16(0xffff), ...u16(0xffff), ...u16(0xffff), 0xab, 0xcd]),
    ])

    const activity = parseFit(file)
    expect(activity.crcOk).toBe(true)
    expect(activity.rrMs).toEqual([800, 810, 790, 1000])
    expect(activity.hrvMessageCount).toBe(2)
    expect(activity.recordCount).toBe(2)
    expect(activity.samples.map((sample) => sample.hr)).toEqual([120, 130])
    expect(activity.samples[0]?.speedMps).toBeCloseTo(4.5, 8)
    expect(activity.samples[1]?.speedMps).toBeCloseTo(4.6, 8)
    expect(activity.samples.map((sample) => sample.powerW)).toEqual([210, 220])
    expect(activity.samples[1]?.tSec).toBe(5)
    expect(activity.startedAt).toBe('2021-09-08T01:46:40.000Z')
    expect(fitImportMessage(activity)).toBeNull()

    const session = sessionFromFit(activity, 'ramp test.fit')
    expect(session?.source).toBe('fit')
    expect(session?.deviceName).toBe('ramp test')
    expect(session?.rawRr).toEqual([800, 810, 790, 1000])
  })

  it('reads a big-endian HRV message', () => {
    const file = encode([definition(0, 78, [{ num: 0, size: 2, base: 4 }], { little: false }), data(0, [0x03, 0x20])])
    expect(parseFit(file).rrMs).toEqual([800])
  })

  it('rejects a file that is not FIT and a truncated file', () => {
    expect(() => parseFit(Uint8Array.from([14, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4]))).toThrow(/not a FIT/)
    const header = new Uint8Array(14)
    header[0] = 14
    header.set([0x2e, 0x46, 0x49, 0x54], 8)
    new DataView(header.buffer).setUint32(4, 50, true)
    expect(() => parseFit(header)).toThrow(/incomplete/)
  })

  it('explains a Forerunner file recorded without Log HRV', () => {
    const bytes = new Uint8Array(readFileSync(new URL('./fixtures/ride.fit', import.meta.url)))
    const activity = parseFit(bytes)
    expect(activity.crcOk).toBe(true)
    expect(activity.hrvMessageCount).toBe(0)
    expect(activity.rrMs).toEqual([])
    expect(activity.recordCount).toBeGreaterThan(1000)
    const heartRates = activity.samples.map((sample) => sample.hr).filter((hr): hr is number => hr != null)
    expect(heartRates.length).toBeGreaterThan(100)
    expect(Math.min(...heartRates)).toBeGreaterThan(30)
    expect(Math.max(...heartRates)).toBeLessThan(230)
    expect(activity.startedAt).not.toBeNull()
    expect(Date.parse(activity.startedAt ?? '')).toBeGreaterThan(Date.parse('2018-01-01'))
    expect(sessionFromFit(activity, 'ride.fit')).toBeNull()
    const message = fitImportMessage(activity)
    expect(message).toContain('Log HRV')
    expect(message).toContain('Settings → System → Data Recording')
    expect(message).toContain('chest strap')
    expect(message).toContain('Heart rate was recorded')
  })

  it('builds a drift test from heart-rate records without RR', () => {
    const bytes = new Uint8Array(readFileSync(new URL('./fixtures/ride.fit', import.meta.url)))
    const activity = parseFit(bytes)
    const session = sessionFromFitDrift(activity, 'ride.fit', { warmupSec: 60, testDurationSec: 600 })
    expect(session?.mode).toBe('drift')
    expect(session?.source).toBe('fit')
    expect(session?.rawRr).toEqual([])
    expect((session?.hrTrace?.length ?? 0) > 100).toBe(true)
    expect(session?.driftAnalysis?.firstHalfAvgHr).not.toBeNull()
    expect(session?.driftAnalysis?.secondHalfAvgHr).not.toBeNull()
  })
})
