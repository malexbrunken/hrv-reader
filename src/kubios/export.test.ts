import { describe, expect, it } from 'vitest'
import type { Session } from '../model'
import { emptyTags } from '../model'
import {
  assignKubiosFilenames,
  detectDropouts,
  dropoutWarning,
  formatKubiosTxt,
  kubiosFilename,
  kubiosShortSession,
  kubiosStamp,
} from './export'

function session(id: string, startedAt: string, rawRr: number[] = [800, 810]): Session {
  return {
    id,
    startedAt,
    durationSec: 120,
    source: 'demo',
    deviceName: null,
    batteryPercent: null,
    meanHr: 60,
    rmssd: 40,
    lnRmssd: null,
    score: null,
    sdnn: null,
    pnn50: null,
    lf: null,
    hf: null,
    lfHf: null,
    lfHfReliable: false,
    sd1: null,
    sd2: null,
    beatsTotal: rawRr.length,
    beatsRemovedPct: 0,
    rawRr,
    filteredRr: rawRr,
    tags: emptyTags(),
  }
}

describe('Kubios text', () => {
  it('writes raw intervals as integer milliseconds, one per line, with no header', () => {
    expect(formatKubiosTxt([1000.4, 1000.5, 812.2, 2500.9])).toBe('1000\n1001\n812\n2501\n')
    expect(formatKubiosTxt([])).toBe('\n')
    expect(formatKubiosTxt([42])).toBe('42\n')
  })
})

describe('Kubios filenames', () => {
  it('uses local time as hrv-YYYY-MM-DD-HHMM.txt', () => {
    const iso = '2026-10-31T15:04:00.000Z'
    const when = new Date(iso)
    const stamp = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}-${String(when.getDate()).padStart(2, '0')}-${String(when.getHours()).padStart(2, '0')}${String(when.getMinutes()).padStart(2, '0')}`
    expect(kubiosStamp(iso)).toBe(stamp)
    expect(kubiosFilename(session('a', iso), [session('a', iso)])).toBe(`hrv-${stamp}.txt`)
  })

  it('suffixes later sessions that share the same local minute', () => {
    const first = session('a', '2026-10-31T15:04:10.000Z')
    const second = session('b', '2026-10-31T15:04:40.000Z')
    const names = assignKubiosFilenames([second, first])
    const stamp = kubiosStamp(first.startedAt)
    expect(names.get('a')).toBe(`hrv-${stamp}.txt`)
    expect(names.get('b')).toBe(`hrv-${stamp}-2.txt`)
  })
})

describe('dropout detection', () => {
  it('flags intervals longer than 2000 ms and beats over 1.5× the local median', () => {
    expect(detectDropouts([1000, 1000, 2500, 1000]).indexes).toEqual([2])
    expect(detectDropouts([1000, 1000, 1600, 1000, 1000]).count).toBe(1)
    expect(detectDropouts([1000, 1000, 1500, 1000, 1000]).count).toBe(0)
    expect(detectDropouts([1000, 1000, 1000]).count).toBe(0)
  })

  it('flags a timestamp gap even when the stored RR looks normal', () => {
    const report = detectDropouts([1000, 1000, 1000], [0, 1000, 4500])
    expect(report.indexes).toEqual([2])
    expect(detectDropouts([1000, 1000], [0, 1000]).count).toBe(0)
  })

  it('does not count the same beat twice', () => {
    expect(detectDropouts([1000, 1000, 2500, 1000], [0, 1000, 4000, 5000]).indexes).toEqual([2])
  })

  it('phrases the warning and the short-recording note', () => {
    expect(dropoutWarning(0)).toBeNull()
    expect(dropoutWarning(1)).toBe('1 possible dropout, check artifact correction in Kubios')
    expect(dropoutWarning(3)).toBe('3 possible dropouts, check artifact correction in Kubios')
    expect(kubiosShortSession(299)).toBe(true)
    expect(kubiosShortSession(300)).toBe(false)
  })
})
