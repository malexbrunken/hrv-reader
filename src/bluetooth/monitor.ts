import {
  createNotificationDedupe,
  emptyMonitorStats,
  takeHeartRateNotification,
  toDataView,
  type MonitorStats,
} from './notification'
import type { HeartRateMeasurement } from '../hrv/parseHeartRate'

export type { MonitorStats } from './notification'

export function isWebBluetoothSupported(): boolean {
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator && navigator.bluetooth != null
}

/** Shown when the strap stays connected but no measurement parses. */
export const HEART_RATE_SILENCE_WARNING =
  'Connected, but no heart-rate data received. Make sure the strap is wet and worn, set to open Bluetooth mode (press its button twice; 3 flashes = open), and not held by your watch over Bluetooth. Pair the watch over ANT+ instead.'

export interface StrapDetails {
  manufacturer: string | null
  model: string | null
  batteryPercent: number | null
}

export interface StrapConnection {
  deviceName: string
  manufacturer: string | null
  model: string | null
  batteryPercent: number | null
  subscribe(listener: (measurement: HeartRateMeasurement) => void): () => void
  onDisconnected(listener: () => void): () => void
  getStats(): MonitorStats
  onStats(listener: (stats: MonitorStats) => void): () => void
  onDetails(listener: (details: StrapDetails) => void): () => void
  disconnect(): void
}

interface GattCharacteristic {
  value?: unknown
  startNotifications(): Promise<unknown>
  stopNotifications?(): Promise<unknown>
  readValue(): Promise<unknown>
  addEventListener(type: 'characteristicvaluechanged', listener: (event: Event) => void): void
  removeEventListener(type: 'characteristicvaluechanged', listener: (event: Event) => void): void
}

interface GattService {
  getCharacteristic(name: string): Promise<GattCharacteristic>
}

interface GattServer {
  connected: boolean
  getPrimaryService(name: string): Promise<GattService>
  disconnect(): void
}

interface BtDevice {
  name?: string
  gatt?: { connect(): Promise<GattServer> } | null
  addEventListener(type: 'gattserverdisconnected', listener: () => void): void
  removeEventListener(type: 'gattserverdisconnected', listener: () => void): void
}

interface BluetoothLike {
  requestDevice(options: {
    filters: Array<{ services: string[] }>
    optionalServices: string[]
  }): Promise<BtDevice>
}

/** Bluefy drops notifications when GATT calls are back-to-back. */
const GATT_GAP_MS = 400
const NOTIFY_RETRY_MS = 5000
const NO_DATA_WARN_MS = 10000

function gap(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, GATT_GAP_MS)
  })
}

function asCharacteristic(value: unknown): GattCharacteristic | null {
  if (value == null || typeof value !== 'object') return null
  if (typeof (value as { addEventListener?: unknown }).addEventListener !== 'function') return null
  return value as GattCharacteristic
}

function errorText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message
  if (err != null && typeof err === 'object' && 'name' in err && typeof (err as { name: unknown }).name === 'string') {
    return (err as { name: string }).name
  }
  return fallback
}

function decodeString(view: DataView): string {
  return new TextDecoder('utf-8').decode(view).replaceAll('\0', '').trim()
}

async function readBattery(server: GattServer, alive: () => boolean): Promise<number | null> {
  try {
    if (!alive()) return null
    const service = await server.getPrimaryService('battery_service')
    await gap()
    if (!alive()) return null
    const characteristic = await service.getCharacteristic('battery_level')
    await gap()
    if (!alive()) return null
    const value = toDataView(await characteristic.readValue())
    if (!value || value.byteLength < 1) return null
    const level = value.getUint8(0)
    return level <= 100 ? level : null
  } catch {
    return null
  }
}

async function readInfo(
  server: GattServer,
  alive: () => boolean,
): Promise<{ manufacturer: string | null; model: string | null }> {
  try {
    if (!alive()) return { manufacturer: null, model: null }
    const service = await server.getPrimaryService('device_information')
    await gap()
    const manufacturer = await readString(service, 'manufacturer_name_string', alive)
    await gap()
    const model = await readString(service, 'model_number_string', alive)
    return { manufacturer, model }
  } catch {
    return { manufacturer: null, model: null }
  }
}

async function readString(service: GattService, name: string, alive: () => boolean): Promise<string | null> {
  try {
    if (!alive()) return null
    const characteristic = await service.getCharacteristic(name)
    await gap()
    if (!alive()) return null
    const value = toDataView(await characteristic.readValue())
    if (!value) return null
    const text = decodeString(value)
    return text || null
  } catch {
    return null
  }
}

/**
 * Ask for a Heart Rate Service device and subscribe to Heart Rate Measurement.
 * Battery and Device Information are requested as optional services and read
 * only after notifications are running. Must be called from a user gesture.
 */
export async function connectHeartRateMonitor(): Promise<StrapConnection> {
  const bluetooth = (navigator as Navigator & { bluetooth?: BluetoothLike }).bluetooth
  if (!bluetooth) throw new Error('Web Bluetooth is not available in this browser.')

  const device = await bluetooth.requestDevice({
    filters: [{ services: ['heart_rate'] }],
    optionalServices: ['battery_service', 'device_information'],
  })
  if (!device.gatt) throw new Error('This browser did not expose a GATT connection for the strap.')

  const server = await device.gatt.connect()
  await gap()
  const heartRate = await server.getPrimaryService('heart_rate')
  await gap()
  const measurement = await heartRate.getCharacteristic('heart_rate_measurement')

  const stats = emptyMonitorStats()
  const dedupe = createNotificationDedupe()
  const listeners = new Set<(value: HeartRateMeasurement) => void>()
  const statsListeners = new Set<(stats: MonitorStats) => void>()
  const detailListeners = new Set<(details: StrapDetails) => void>()
  const disconnectListeners = new Set<() => void>()
  const subscribed: GattCharacteristic[] = []
  const details: StrapDetails = { manufacturer: null, model: null, batteryPercent: null }
  let latest: HeartRateMeasurement | null = null
  let notifyTarget: GattCharacteristic = measurement
  let retried = false
  let closed = false
  let gattBusy = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let warnTimer: ReturnType<typeof setTimeout> | null = null

  const alive = () => !closed

  function snapshot(): MonitorStats {
    return { ...stats }
  }

  function emitStats() {
    if (closed) return
    const next = snapshot()
    for (const listener of statsListeners) listener(next)
  }

  function emitDetails() {
    if (closed) return
    const next: StrapDetails = {
      manufacturer: details.manufacturer,
      model: details.model,
      batteryPercent: details.batteryPercent,
    }
    for (const listener of detailListeners) listener(next)
  }

  function clearWatch() {
    if (retryTimer != null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    if (warnTimer != null) {
      clearTimeout(warnTimer)
      warnTimer = null
    }
  }

  const onValue = (event: Event) => {
    if (closed) return
    const before = snapshot()
    const parsed = takeHeartRateNotification(event, subscribed, dedupe, stats)
    if (parsed) {
      latest = parsed
      clearWatch()
    }
    const changed =
      parsed != null ||
      stats.packets !== before.packets ||
      stats.parsed !== before.parsed ||
      stats.errors !== before.errors ||
      stats.noData !== before.noData ||
      stats.lastError !== before.lastError
    if (changed) emitStats()
    if (!parsed) return
    for (const listener of listeners) listener(parsed)
  }

  function attach(characteristic: GattCharacteristic | null) {
    if (!characteristic) return
    if (typeof characteristic.startNotifications === 'function') notifyTarget = characteristic
    if (subscribed.includes(characteristic)) return
    characteristic.addEventListener('characteristicvaluechanged', onValue)
    subscribed.push(characteristic)
  }

  function detach() {
    for (const characteristic of subscribed) {
      characteristic.removeEventListener('characteristicvaluechanged', onValue)
    }
    subscribed.length = 0
  }

  async function retryOnce() {
    if (closed || retried || stats.parsed > 0) return
    retried = true
    while (gattBusy && !closed) await gap()
    if (closed || stats.parsed > 0) return
    const target = notifyTarget
    try {
      if (typeof target.stopNotifications === 'function') {
        await target.stopNotifications()
        await gap()
      }
    } catch {
      // A failed stop still gets one more startNotifications() attempt.
    }
    if (closed || stats.parsed > 0) return
    try {
      attach(asCharacteristic(await target.startNotifications()))
    } catch (err) {
      stats.errors += 1
      stats.lastError = errorText(err, 'could not restart heart-rate notifications')
      emitStats()
    }
  }

  function armWatch() {
    clearWatch()
    retryTimer = setTimeout(() => {
      retryTimer = null
      void retryOnce()
    }, NOTIFY_RETRY_MS)
    warnTimer = setTimeout(() => {
      warnTimer = null
      if (closed || stats.parsed > 0) return
      stats.noData = true
      emitStats()
    }, NO_DATA_WARN_MS)
  }

  function handleDisconnect() {
    if (closed) return
    closed = true
    clearWatch()
    for (const listener of disconnectListeners) listener()
  }

  async function readOptionalServices() {
    gattBusy = true
    try {
      await gap()
      if (closed) return
      try {
        details.batteryPercent = await readBattery(server, alive)
      } catch {
        details.batteryPercent = null
      }
      if (closed) return
      emitDetails()
      await gap()
      if (closed) return
      try {
        const info = await readInfo(server, alive)
        details.manufacturer = info.manufacturer
        details.model = info.model
      } catch {
        details.manufacturer = null
        details.model = null
      }
      if (closed) return
      emitDetails()
    } catch {
      // Optional service reads must not tear down the heart-rate stream.
    } finally {
      gattBusy = false
    }
  }

  try {
    // Listen before startNotifications(). Bluefy otherwise never delivers values,
    // and it may deliver them on the characteristic object startNotifications returns.
    attach(measurement)
    await gap()
    attach(asCharacteristic(await measurement.startNotifications()))
    device.addEventListener('gattserverdisconnected', handleDisconnect)
    if (stats.parsed === 0) armWatch()
    void readOptionalServices()

    return {
      deviceName: device.name?.trim() || 'Heart rate strap',
      get manufacturer() {
        return details.manufacturer
      },
      get model() {
        return details.model
      },
      get batteryPercent() {
        return details.batteryPercent
      },
      subscribe(listener) {
        listeners.add(listener)
        if (latest && !closed) listener(latest)
        return () => listeners.delete(listener)
      },
      onDisconnected(listener) {
        disconnectListeners.add(listener)
        return () => disconnectListeners.delete(listener)
      },
      getStats: snapshot,
      onStats(listener) {
        statsListeners.add(listener)
        return () => statsListeners.delete(listener)
      },
      onDetails(listener) {
        detailListeners.add(listener)
        listener({
          manufacturer: details.manufacturer,
          model: details.model,
          batteryPercent: details.batteryPercent,
        })
        return () => detailListeners.delete(listener)
      },
      disconnect() {
        detach()
        device.removeEventListener('gattserverdisconnected', handleDisconnect)
        listeners.clear()
        statsListeners.clear()
        detailListeners.clear()
        if (server.connected) server.disconnect()
        handleDisconnect()
        disconnectListeners.clear()
      },
    }
  } catch (err) {
    closed = true
    clearWatch()
    detach()
    try {
      device.removeEventListener('gattserverdisconnected', handleDisconnect)
    } catch {
      // The device may already be gone.
    }
    try {
      if (server.connected) server.disconnect()
    } catch {
      // The caller reports the original connection error.
    }
    throw err
  }
}
