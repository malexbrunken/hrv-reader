import { afterEach, describe, expect, it, vi } from 'vitest'
import { HEART_RATE_SILENCE_WARNING, connectHeartRateMonitor, type StrapDetails } from './monitor'
import type { HeartRateMeasurement } from '../hrv/parseHeartRate'

interface FakeChar {
  name: string
  value: unknown
  onvalue?: (event: Event) => void
  startNotifications(): Promise<FakeChar>
  stopNotifications(): Promise<FakeChar>
  readValue(): Promise<DataView>
  addEventListener(type: string, listener: (event: Event) => void): void
  removeEventListener(): void
}

function makeChar(name: string, log: string[]): FakeChar {
  const char: FakeChar = {
    name,
    value: undefined,
    async startNotifications() {
      log.push(`start:${name}@${Date.now()}`)
      return char
    },
    async stopNotifications() {
      log.push(`stop:${name}@${Date.now()}`)
      return char
    },
    async readValue() {
      log.push(`read:${name}@${Date.now()}`)
      return new DataView(new ArrayBuffer(0))
    },
    addEventListener(_type: string, listener: (event: Event) => void) {
      log.push(`listen:${name}@${Date.now()}`)
      char.onvalue = listener
    },
    removeEventListener() {
      log.push(`unlisten:${name}`)
      char.onvalue = undefined
    },
  }
  return char
}

function textView(value: string): DataView {
  const bytes = new TextEncoder().encode(value)
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

function at(log: string[], label: string): number {
  const line = log.find((entry) => entry.startsWith(`${label}@`))
  expect(line, log.join('\n')).toBeTruthy()
  return Number(line?.split('@')[1])
}

function order(log: string[], label: string): number {
  const index = log.findIndex((entry) => entry.startsWith(`${label}@`))
  expect(index, log.join('\n')).toBeGreaterThanOrEqual(0)
  return index
}

function installBluetooth(log: string[], measurement: FakeChar, returned: FakeChar) {
  const battery = makeChar('battery', log)
  battery.readValue = async () => {
    log.push(`read:battery@${Date.now()}`)
    return new DataView(Uint8Array.from([88]).buffer)
  }
  const manufacturer = makeChar('mfg', log)
  manufacturer.readValue = async () => {
    log.push(`read:mfg@${Date.now()}`)
    return textView('Garmin')
  }
  const model = makeChar('model', log)
  model.readValue = async () => {
    log.push(`read:model@${Date.now()}`)
    return textView('HRM 600')
  }

  const services: Record<string, { getCharacteristic(name: string): Promise<FakeChar> }> = {
    heart_rate: {
      async getCharacteristic(name: string) {
        log.push(`char:${name}@${Date.now()}`)
        return measurement
      },
    },
    battery_service: {
      async getCharacteristic(name: string) {
        log.push(`char:${name}@${Date.now()}`)
        return battery
      },
    },
    device_information: {
      async getCharacteristic(name: string) {
        log.push(`char:${name}@${Date.now()}`)
        return name === 'manufacturer_name_string' ? manufacturer : model
      },
    },
  }

  const server = {
    connected: true,
    async getPrimaryService(name: string) {
      log.push(`service:${name}@${Date.now()}`)
      const service = services[name]
      if (!service) throw new Error(`unexpected service ${name}`)
      return service
    },
    disconnect() {
      server.connected = false
    },
  }

  vi.stubGlobal('navigator', {
    bluetooth: {
      requestDevice: async () => ({
        name: 'HRM-600',
        gatt: { connect: async () => server },
        addEventListener() {},
        removeEventListener() {},
      }),
    },
  })

  measurement.startNotifications = async () => {
    log.push(`start:hr@${Date.now()}`)
    return returned
  }
}

describe('connectHeartRateMonitor', () => {
  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('listens before notifying, spaces GATT calls, and reads one packet from either characteristic', async () => {
    vi.useFakeTimers()
    const log: string[] = []
    const measurement = makeChar('hr', log)
    const returned = makeChar('returned', log)
    installBluetooth(log, measurement, returned)

    const pending = connectHeartRateMonitor()
    await vi.advanceTimersByTimeAsync(1200)
    const connection = await pending
    await vi.advanceTimersByTimeAsync(4500)

    const gatt = [
      'service:heart_rate',
      'char:heart_rate_measurement',
      'start:hr',
      'service:battery_service',
      'char:battery_level',
      'read:battery',
      'service:device_information',
      'char:manufacturer_name_string',
      'read:mfg',
      'char:model_number_string',
      'read:model',
    ]
    for (let index = 1; index < gatt.length; index += 1) {
      const previous = gatt[index - 1]
      const current = gatt[index]
      expect(previous && current, log.join('\n')).toBeTruthy()
      if (!previous || !current) continue
      expect(at(log, current) - at(log, previous), log.join('\n')).toBeGreaterThanOrEqual(400)
    }
    expect(order(log, 'listen:hr')).toBeGreaterThan(order(log, 'char:heart_rate_measurement'))
    expect(order(log, 'listen:hr')).toBeLessThan(order(log, 'start:hr'))
    expect(order(log, 'listen:returned')).toBeGreaterThan(order(log, 'start:hr'))
    expect(connection.batteryPercent).toBe(88)
    expect(connection.manufacturer).toBe('Garmin')
    expect(connection.model).toBe('HRM 600')

    const seen: HeartRateMeasurement[] = []
    connection.subscribe((measurement) => seen.push(measurement))
    measurement.value = Uint8Array.from([0x16, 55, 0x00, 0x04])
    measurement.onvalue?.({ target: {}, currentTarget: {} } as Event)
    returned.onvalue?.({ target: returned, currentTarget: returned, value: Uint8Array.from([0x00, 99]) } as unknown as Event)

    expect(seen).toHaveLength(1)
    expect(seen[0]?.heartRateBpm).toBe(55)
    expect(seen[0]?.contactDetected).toBe(true)
    expect(seen[0]?.rrIntervalsMs).toEqual([1000])
    expect(connection.getStats()).toMatchObject({ packets: 1, parsed: 1, errors: 0, noData: false })

    connection.disconnect()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(log.filter((entry) => entry.startsWith('start:'))).toHaveLength(1)
  })

  it('restarts notifications once and then reports silence when no packet arrives', async () => {
    vi.useFakeTimers()
    const log: string[] = []
    const measurement = makeChar('hr', log)
    const returned = makeChar('returned', log)
    installBluetooth(log, measurement, returned)

    const pending = connectHeartRateMonitor()
    await vi.advanceTimersByTimeAsync(1200)
    const connection = await pending
    const updates: StrapDetails[] = []
    let silent = false
    connection.onDetails((details) => updates.push(details))
    connection.onStats((stats) => {
      silent = stats.noData
    })

    await vi.advanceTimersByTimeAsync(12_000)

    expect(log.filter((entry) => entry.startsWith('start:'))).toHaveLength(2)
    expect(log.filter((entry) => entry.startsWith('stop:'))).toHaveLength(1)
    expect(at(log, 'start:returned') - at(log, 'stop:returned')).toBeGreaterThanOrEqual(400)
    expect(connection.getStats().noData).toBe(true)
    expect(connection.getStats().parsed).toBe(0)
    expect(silent).toBe(true)
    expect(updates.at(-1)).toMatchObject({ batteryPercent: 88, manufacturer: 'Garmin', model: 'HRM 600' })
    expect(HEART_RATE_SILENCE_WARNING).toContain('press its button twice')

    connection.disconnect()
  })
})
