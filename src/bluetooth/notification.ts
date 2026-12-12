import { parseHeartRateMeasurement, type HeartRateMeasurement } from '../hrv/parseHeartRate'

/** Counters for the heart-rate notification stream. */
export interface MonitorStats {
  /** characteristicvaluechanged events accepted after duplicate suppression. */
  packets: number
  /** Notifications that parsed into a measurement. Silence detection uses this. */
  parsed: number
  /** Missing value or parse failure. */
  errors: number
  lastError: string | null
  /** True after the silence window with no parsed packet. Clears on the next parse. */
  noData: boolean
}

export interface NotificationEventLike {
  target?: unknown
  currentTarget?: unknown
  value?: unknown
}

export interface NotificationDedupe {
  isDuplicate(event: { target?: unknown }): boolean
  /** Drop the last accept so another listener in this turn can still deliver bytes. */
  release(): void
}

export function emptyMonitorStats(): MonitorStats {
  return {
    packets: 0,
    parsed: 0,
    errors: 0,
    lastError: null,
    noData: false,
  }
}

/**
 * Normalize a Web Bluetooth value into a DataView.
 * Bluefy may hand back a DataView, an ArrayBuffer, or a typed array, sometimes
 * a view into a larger buffer.
 */
export function toDataView(value: unknown): DataView | null {
  if (value == null) return null
  if (value instanceof DataView) return value
  if (value instanceof ArrayBuffer) return new DataView(value)
  if (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer) {
    return new DataView(value)
  }
  if (ArrayBuffer.isView(value)) {
    return new DataView(value.buffer, value.byteOffset, value.byteLength)
  }
  return null
}

function readValueProp(target: unknown): unknown {
  if (target == null || typeof target !== 'object') return undefined
  if (!('value' in target)) return undefined
  return (target as { value?: unknown }).value
}

/**
 * Pull the packet bytes off a characteristicvaluechanged event.
 * Order: event.target.value, event.currentTarget.value, event.value, then each
 * subscribed characteristic.value. An empty or non-binary candidate is skipped
 * so a placeholder on the event can still fall through to the characteristic.
 */
export function readNotificationValue(
  event: NotificationEventLike,
  characteristics: Array<{ value?: unknown } | null | undefined>,
): DataView | null {
  const raw: unknown[] = [readValueProp(event.target), readValueProp(event.currentTarget), event.value]
  for (const characteristic of characteristics) {
    if (characteristic) raw.push(characteristic.value)
  }
  for (const candidate of raw) {
    if (candidate == null) continue
    const view = toDataView(candidate)
    if (view && view.byteLength > 0) return view
  }
  return null
}

/** The other characteristic can deliver the same packet a few milliseconds later. */
const TWIN_LISTENER_MS = 100

/**
 * startNotifications() may return a second characteristic, and both objects can
 * emit one packet. The first event in a turn is kept. A second event in that
 * turn is a duplicate whether it shares the target or the timestamp. The other
 * target is still a duplicate if it shows up within TWIN_LISTENER_MS, and the
 * same target is a duplicate when the timestamp matches.
 */
export function createNotificationDedupe(now: () => number = Date.now): NotificationDedupe {
  let tickOpen = false
  let generation = 0
  let acceptedAt: number | null = null
  let acceptedTarget: unknown

  return {
    isDuplicate(event) {
      const at = now()
      const target = event.target ?? null
      const sameTarget = acceptedTarget !== undefined && target === acceptedTarget
      const sameTime = acceptedAt !== null && at === acceptedAt
      const twinListener =
        !sameTarget && acceptedAt !== null && Math.abs(at - acceptedAt) <= TWIN_LISTENER_MS
      // One turn, one packet, even if the clock moves between the two listeners.
      if (tickOpen) return true
      if (sameTime && sameTarget) return true
      if (twinListener) return true
      tickOpen = true
      acceptedAt = at
      acceptedTarget = target
      const token = ++generation
      queueMicrotask(() => {
        if (token === generation) tickOpen = false
      })
      return false
    },
    release() {
      generation += 1
      tickOpen = false
      acceptedAt = null
      acceptedTarget = undefined
    },
  }
}

/**
 * Handle one characteristicvaluechanged event: dedupe, extract bytes, parse,
 * and count notifications and errors. Parse failures stay on the stats object
 * and do not throw.
 */
export function takeHeartRateNotification(
  event: NotificationEventLike,
  characteristics: Array<{ value?: unknown } | null | undefined>,
  dedupe: NotificationDedupe,
  stats: MonitorStats,
): HeartRateMeasurement | null {
  if (dedupe.isDuplicate(event)) return null
  stats.packets += 1
  const view = readNotificationValue(event, characteristics)
  if (!view) {
    stats.errors += 1
    stats.lastError = 'missing heart-rate value'
    // The other characteristic may be the one that actually carries this packet.
    dedupe.release()
    return null
  }
  try {
    const parsed = parseHeartRateMeasurement(view)
    stats.parsed += 1
    stats.noData = false
    return parsed
  } catch (err) {
    stats.errors += 1
    stats.lastError = err instanceof Error ? err.message : 'could not parse heart-rate packet'
    return null
  }
}
