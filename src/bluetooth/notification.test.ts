import { describe, expect, it } from 'vitest'
import {
  createNotificationDedupe,
  emptyMonitorStats,
  readNotificationValue,
  takeHeartRateNotification,
  toDataView,
} from './notification'

function bytes(values: number[]): Uint8Array {
  return Uint8Array.from(values)
}

function dataView(values: number[]): DataView {
  const buffer = bytes(values)
  return new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength)
}

describe('toDataView', () => {
  it('returns a DataView unchanged', () => {
    const view = dataView([0x10, 60, 0x00, 0x04])
    expect(toDataView(view)).toBe(view)
  })

  it('wraps an ArrayBuffer', () => {
    const buffer = bytes([0x00, 72]).buffer
    const view = toDataView(buffer)
    expect(view).toBeInstanceOf(DataView)
    expect(view?.byteLength).toBe(2)
    expect(view?.getUint8(0)).toBe(0x00)
    expect(view?.getUint8(1)).toBe(72)
  })

  it('uses the byte offset and length of a typed array', () => {
    const raw = bytes([0xaa, 0x10, 60, 0x00, 0x04, 0xff])
    const slice = raw.subarray(1, 5)
    const view = toDataView(slice)
    expect(view?.byteLength).toBe(4)
    expect(view?.getUint8(0)).toBe(0x10)
    expect(view?.getUint8(1)).toBe(60)
    expect(view?.getUint16(2, true)).toBe(0x0400)
  })

  it('normalizes Uint16Array and Int8Array views', () => {
    const wide = new Uint16Array([0x0201])
    const wideView = toDataView(wide)
    expect(wideView?.byteLength).toBe(2)
    expect(wideView?.getUint8(0)).toBe(0x01)
    expect(wideView?.getUint8(1)).toBe(0x02)

    const narrow = new Int8Array([0x10, 60])
    const narrowView = toDataView(narrow)
    expect(narrowView?.getUint8(0)).toBe(0x10)
    expect(narrowView?.getUint8(1)).toBe(60)
  })

  it('returns null for values that are not binary', () => {
    expect(toDataView(null)).toBeNull()
    expect(toDataView(undefined)).toBeNull()
    expect(toDataView(60)).toBeNull()
    expect(toDataView('0x10')).toBeNull()
    expect(toDataView({ byteLength: 2 })).toBeNull()
  })
})

describe('readNotificationValue', () => {
  const packet = () => bytes([0x00, 61])

  it('reads event.target.value first', () => {
    const target = dataView([0x00, 61])
    const current = dataView([0x00, 70])
    const view = readNotificationValue(
      { target: { value: target }, currentTarget: { value: current }, value: packet() },
      [{ value: dataView([0x00, 80]) }],
    )
    expect(view).toBe(target)
  })

  it('falls through to event.currentTarget.value', () => {
    const current = bytes([0x00, 62])
    const view = readNotificationValue({ target: {}, currentTarget: { value: current } }, [{ value: bytes([0x00, 80]) }])
    expect(view?.getUint8(1)).toBe(62)
  })

  it('falls through to event.value', () => {
    const direct = packet().buffer
    const view = readNotificationValue({ target: { value: undefined }, currentTarget: null, value: direct }, [])
    expect(view).toBeInstanceOf(DataView)
    expect(view?.getUint8(1)).toBe(61)
  })

  it('falls through to characteristic.value', () => {
    const characteristic = { value: dataView([0x06, 55]) }
    const view = readNotificationValue({ target: { value: null }, currentTarget: {} }, [characteristic])
    expect(view?.getUint8(0)).toBe(0x06)
    expect(view?.getUint8(1)).toBe(55)
  })

  it('skips an empty target value and uses the characteristic', () => {
    const view = readNotificationValue({ target: { value: new Uint8Array() } }, [{ value: bytes([0x00, 64]) }])
    expect(view?.getUint8(1)).toBe(64)
  })

  it('skips a non-binary target value and uses the next source', () => {
    const view = readNotificationValue(
      { target: { value: 'pending' }, currentTarget: { value: bytes([0x18, 70]) } },
      [],
    )
    expect(view?.getUint8(0)).toBe(0x18)
    expect(view?.getUint8(1)).toBe(70)
  })

  it('returns null when every source is missing', () => {
    expect(readNotificationValue({ target: null, currentTarget: null }, [{ value: undefined }])).toBeNull()
  })
})

describe('takeHeartRateNotification', () => {
  const open = { isDuplicate: () => false, release() {} }

  it('parses a realistic RR packet from a Uint8Array on the event target', () => {
    const stats = emptyMonitorStats()
    const raw = bytes([0xaa, 0x10, 60, 0x00, 0x04])
    const parsed = takeHeartRateNotification({ target: { value: raw.subarray(1) } }, [], open, stats)
    expect(parsed?.heartRateBpm).toBe(60)
    expect(parsed?.rrIntervalsMs).toEqual([1000])
    expect(stats.packets).toBe(1)
    expect(stats.parsed).toBe(1)
    expect(stats.errors).toBe(0)
  })

  it('counts a missing value without throwing', () => {
    const stats = emptyMonitorStats()
    const parsed = takeHeartRateNotification({ target: {}, currentTarget: {} }, [{ value: null }], open, stats)
    expect(parsed).toBeNull()
    expect(stats.packets).toBe(1)
    expect(stats.parsed).toBe(0)
    expect(stats.errors).toBe(1)
    expect(stats.lastError).toBe('missing heart-rate value')
  })

  it('counts a truncated packet without throwing', () => {
    const stats = emptyMonitorStats()
    const parsed = takeHeartRateNotification({ target: { value: bytes([0x01]) } }, [], open, stats)
    expect(parsed).toBeNull()
    expect(stats.errors).toBe(1)
    expect(stats.lastError).toMatch(/truncated/)
    expect(stats.parsed).toBe(0)
  })

  it('keeps the second listener when the first event has no bytes', () => {
    let time = 1_000
    const dedupe = createNotificationDedupe(() => time)
    const stats = emptyMonitorStats()
    const missed = takeHeartRateNotification({ target: {} }, [], dedupe, stats)
    time = 1_008
    const parsed = takeHeartRateNotification({ target: { value: bytes([0x00, 64]) } }, [], dedupe, stats)
    expect(missed).toBeNull()
    expect(parsed?.heartRateBpm).toBe(64)
    expect(stats.packets).toBe(2)
    expect(stats.parsed).toBe(1)
    expect(stats.errors).toBe(1)
    expect(stats.lastError).toBe('missing heart-rate value')
  })

  it('processes one packet when both characteristics fire in the same turn', () => {
    let time = 1_000
    const dedupe = createNotificationDedupe(() => time)
    const stats = emptyMonitorStats()
    const primary = { value: undefined as unknown }
    const returned = { value: undefined as unknown }
    const first = takeHeartRateNotification(
      { target: primary, value: bytes([0x00, 60]) },
      [primary, returned],
      dedupe,
      stats,
    )
    time = 1_005
    const second = takeHeartRateNotification(
      { target: returned, value: bytes([0x00, 80]) },
      [primary, returned],
      dedupe,
      stats,
    )
    expect(first?.heartRateBpm).toBe(60)
    expect(second).toBeNull()
    expect(stats.packets).toBe(1)
    expect(stats.parsed).toBe(1)
    expect(stats.errors).toBe(0)
  })
})

describe('createNotificationDedupe', () => {
  it('drops a second event in the same turn when the target matches', () => {
    const target = { value: bytes([0x00, 60]) }
    const dedupe = createNotificationDedupe(() => 1_000)
    expect(dedupe.isDuplicate({ target })).toBe(false)
    expect(dedupe.isDuplicate({ target })).toBe(true)
  })

  it('drops a second event in the same turn when only the timestamp matches', () => {
    let time = 2_000
    const dedupe = createNotificationDedupe(() => time)
    expect(dedupe.isDuplicate({ target: { id: 'original' } })).toBe(false)
    time = 2_000
    expect(dedupe.isDuplicate({ target: { id: 'returned' } })).toBe(true)
  })

  it('drops a second event in the same turn even if the clock moves', () => {
    let time = 3_000
    const dedupe = createNotificationDedupe(() => time)
    expect(dedupe.isDuplicate({ target: { id: 'original' } })).toBe(false)
    time = 3_010
    expect(dedupe.isDuplicate({ target: { id: 'returned' } })).toBe(true)
  })

  it('accepts a later packet with a new timestamp', async () => {
    let time = 4_000
    const dedupe = createNotificationDedupe(() => time)
    const target = { id: 'original' }
    expect(dedupe.isDuplicate({ target })).toBe(false)
    await Promise.resolve()
    time = 5_000
    expect(dedupe.isDuplicate({ target })).toBe(false)
  })

  it('drops the other characteristic when it repeats the same timestamp after the turn', async () => {
    let time = 6_000
    const dedupe = createNotificationDedupe(() => time)
    expect(dedupe.isDuplicate({ target: { id: 'original' } })).toBe(false)
    await Promise.resolve()
    expect(dedupe.isDuplicate({ target: { id: 'returned' } })).toBe(true)
  })

  it('drops the other characteristic when it arrives a few milliseconds later', async () => {
    let time = 7_000
    const dedupe = createNotificationDedupe(() => time)
    expect(dedupe.isDuplicate({ target: { id: 'original' } })).toBe(false)
    await Promise.resolve()
    time = 7_040
    expect(dedupe.isDuplicate({ target: { id: 'returned' } })).toBe(true)
  })

  it('keeps a later packet on the same characteristic', async () => {
    let time = 8_000
    const dedupe = createNotificationDedupe(() => time)
    const target = { id: 'original' }
    expect(dedupe.isDuplicate({ target })).toBe(false)
    await Promise.resolve()
    time = 8_040
    expect(dedupe.isDuplicate({ target })).toBe(false)
  })

  it('keeps the other characteristic once the twin window has passed', async () => {
    let time = 9_000
    const dedupe = createNotificationDedupe(() => time)
    expect(dedupe.isDuplicate({ target: { id: 'original' } })).toBe(false)
    await Promise.resolve()
    time = 9_250
    expect(dedupe.isDuplicate({ target: { id: 'returned' } })).toBe(false)
  })
})
