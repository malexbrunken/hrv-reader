/** @vitest-environment jsdom */

import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HeartRateMeasurement } from '../hrv/parseHeartRate'
import { DriftView } from './DriftView'

afterEach(() => {
  cleanup()
})

HTMLElement.prototype.scrollIntoView = () => undefined
window.scrollTo = () => undefined

function measurement(rrMs: number, hr: number): HeartRateMeasurement {
  return {
    heartRateBpm: hr,
    contactSupported: true,
    contactDetected: true,
    energyExpendedKj: null,
    rrIntervalsMs: [rrMs],
  }
}

describe('live drift finish confirmation', () => {
  it('keeps recording through Finish and Keep recording, then stops on Stop & Save', async () => {
    const user = userEvent.setup()
    const bus: { listener: ((measurement: HeartRateMeasurement) => void) | null } = { listener: null }
    const subscribe = (next: (measurement: HeartRateMeasurement) => void) => {
      bus.listener = next
      return () => {
        bus.listener = null
      }
    }
    const emit = (packet: HeartRateMeasurement) => {
      bus.listener?.(packet)
    }
    const onSave = vi.fn()

    render(
      <DriftView
        linked
        source="demo"
        deviceName="Simulated strap"
        batteryPercent={null}
        subscribe={subscribe}
        onSave={onSave}
        onBusyChange={() => undefined}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Start drift test' }))
    expect(screen.getAllByText('Warmup').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: 'Start Test Now' })).toBeTruthy()

    emit(measurement(400, 150))
    emit(measurement(405, 151))
    await waitFor(() => {
      expect(screen.getByText('2 beats recorded')).toBeTruthy()
    })

    await user.click(screen.getByRole('button', { name: 'Finish & Save' }))
    expect(screen.getByRole('dialog', { name: 'Still recording' })).toBeTruthy()
    expect(screen.getAllByText('Warmup').length).toBeGreaterThan(0)
    expect(screen.queryByRole('heading', { name: 'Drift results' })).toBeNull()

    emit(measurement(398, 152))
    emit(measurement(402, 153))
    await waitFor(() => {
      expect(screen.getByText('4 beats recorded')).toBeTruthy()
    })
    expect(screen.getByRole('button', { name: 'Keep recording' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Discard & lose data' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: 'Keep recording' }))
    expect(screen.queryByRole('dialog', { name: 'Still recording' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Start Test Now' })).toBeTruthy()

    emit(measurement(399, 154))
    await waitFor(() => {
      expect(screen.getByText('5 beats recorded')).toBeTruthy()
    })

    await user.click(screen.getByRole('button', { name: 'Finish & Save' }))
    await user.click(screen.getByRole('button', { name: 'Stop & Save session' }))
    expect(screen.getByRole('heading', { name: 'Drift results' })).toBeTruthy()

    emit(measurement(400, 155))
    await user.click(screen.getByRole('button', { name: 'Save drift test' }))
    expect(onSave).toHaveBeenCalledTimes(1)
    const saved = onSave.mock.calls[0]?.[0] as { rawRr: number[]; mode?: string }
    expect(saved.rawRr).toHaveLength(5)
    expect(saved.mode).toBe('drift')
  })
})
