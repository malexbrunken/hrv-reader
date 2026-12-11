import { describe, expect, it } from 'vitest'
import type { Session } from '../model'
import { emptyTags } from '../model'
import { formatKubiosTxt } from '../kubios/export'
import { syncKubiosSidecars, type DirectoryHandle } from './folderSync'

function session(id: string, startedAt: string, rawRr: number[]): Session {
  return {
    id,
    startedAt,
    durationSec: 120,
    source: 'demo',
    deviceName: null,
    batteryPercent: null,
    meanHr: 60,
    rmssd: null,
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

function fakeDirectory(initial: Record<string, string> = {}): DirectoryHandle & { files: Map<string, string> } {
  const files = new Map(Object.entries(initial))
  const directory = {
    name: 'sync',
    files,
    async queryPermission() {
      return 'granted' as PermissionState
    },
    async requestPermission() {
      return 'granted' as PermissionState
    },
    async getFileHandle(name: string) {
      return {
        async getFile() {
          return { text: async () => files.get(name) ?? '' } as File
        },
        async createWritable() {
          let text = ''
          return {
            async write(data: string) {
              text = data
            },
            async close() {
              files.set(name, text)
            },
            async abort() {},
          }
        },
      }
    },
    async *entries(): AsyncIterable<[string, { kind: string }]> {
      for (const name of files.keys()) yield [name, { kind: 'file' }]
    },
    async removeEntry(name: string) {
      files.delete(name)
    },
  }
  return directory
}

describe('folder Kubios sidecars', () => {
  it('writes a text file and a json file, then removes both when the session is gone', async () => {
    const directory = fakeDirectory({
      'hrv-data.json': '{}',
      'hrv-2020-01-01-0000.txt': '1\n',
      'hrv-2020-01-01-0000.json': '{}\n',
    })
    const kept = session('keep', '2026-06-01T12:00:00.000Z', [1000.2, 1010.8])
    await syncKubiosSidecars(directory, [kept])
    const names = [...directory.files.keys()]
    const txt = names.find((name) => name.endsWith('.txt') && name !== 'hrv-2020-01-01-0000.txt')
    expect(txt).toBeTruthy()
    expect(directory.files.get(txt ?? '')).toBe(formatKubiosTxt(kept.rawRr))
    expect(directory.files.get(txt?.replace(/\.txt$/, '.json') ?? '')).toContain('"rawRr"')
    expect(directory.files.has('hrv-2020-01-01-0000.txt')).toBe(false)
    expect(directory.files.has('hrv-2020-01-01-0000.json')).toBe(false)
    expect(directory.files.has('hrv-data.json')).toBe(true)

    await syncKubiosSidecars(directory, [])
    expect([...directory.files.keys()]).toEqual(['hrv-data.json'])
  })
})
