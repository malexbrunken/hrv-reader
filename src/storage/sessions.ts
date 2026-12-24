import { filterRrIntervals } from '../hrv/filter'
import {
  copySessionStep,
  type DriftAnalysis,
  type DriftPlan,
  type DriftVerdictKind,
  type HrSample,
  type Session,
  type SessionStep,
  type SessionTags,
  type SpeedSample,
} from '../model'

export const STORAGE_KEY = 'hrv-reader.sessions.v1'
export const ROLLING_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface SessionTrend extends Session {
  rollingScore: number | null
  rollingHr: number | null
}

export interface MergeResult {
  sessions: Session[]
  added: number
  skipped: number
}

const CSV_COLUMNS = [
  'id',
  'started_at',
  'duration_sec',
  'source',
  'device_name',
  'battery_percent',
  'mean_hr',
  'rmssd',
  'ln_rmssd',
  'score',
  'sdnn',
  'pnn50',
  'lf',
  'hf',
  'lf_hf',
  'lf_hf_reliable',
  'sd1',
  'sd2',
  'beats_total',
  'beats_removed_pct',
  'sleep',
  'soreness',
  'stress',
  'notes',
  'raw_rr_ms',
  'filtered_rr_ms',
  'mode',
  'steps_sec',
  'drift_warmup_sec',
  'drift_test_sec',
  'drift_target_mph',
  'hr_drift_pct',
] as const

function browserStorage(): StorageLike {
  if (typeof localStorage === 'undefined') {
    throw new Error('localStorage is not available in this browser.')
  }
  return localStorage
}

function finiteOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function tagValue(value: unknown): number | null {
  const parsed = finiteOrNull(value)
  if (parsed == null || !Number.isInteger(parsed) || parsed < 1 || parsed > 5) return null
  return parsed
}

function numberList(value: unknown): number[] {
  if (Array.isArray(value)) {
    return value.map((item) => finiteOrNull(item)).filter((item): item is number => item != null)
  }
  if (typeof value === 'string') return parseRrCell(value)
  return []
}

function stepsFromCell(cell: string): { startSec: number }[] | undefined {
  if (!cell.trim()) return undefined
  return cell
    .split('|')
    .map((part) => ({ startSec: Number(part.trim()) }))
}

function parseRrCell(cell: string): number[] {
  if (!cell.trim()) return []
  return cell
    .split(/[|;]/)
    .map((part) => Number(part.trim()))
    .filter((value) => Number.isFinite(value))
}

export function sanitizeSession(value: unknown): Session | null {
  if (value == null || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const id = typeof row.id === 'string' ? row.id.trim() : ''
  const startedAt = typeof row.startedAt === 'string' ? row.startedAt : ''
  if (!id || !Number.isFinite(Date.parse(startedAt))) return null

  const duration = finiteOrNull(row.durationSec)
  if (duration == null || duration < 0) return null

  const source = row.source === 'demo' ? 'demo' : row.source === 'fit' ? 'fit' : 'bluetooth'

  const rawRr = numberList(row.rawRr)
  const filteredGiven = numberList(row.filteredRr)
  const tagsRaw = row.tags
  const tagsObj = tagsRaw != null && typeof tagsRaw === 'object' ? (tagsRaw as Record<string, unknown>) : {}
  const notes = typeof tagsObj.notes === 'string' ? tagsObj.notes.slice(0, 2000) : ''
  const tags: SessionTags = {
    sleep: tagValue(tagsObj.sleep),
    soreness: tagValue(tagsObj.soreness),
    stress: tagValue(tagsObj.stress),
    notes,
  }

  const deviceName = typeof row.deviceName === 'string' && row.deviceName.trim() ? row.deviceName : null
  const battery = finiteOrNull(row.batteryPercent)
  const beatsTotal = finiteOrNull(row.beatsTotal)
  const steps = sanitizeSteps(row.steps)

  return {
    id,
    startedAt,
    durationSec: duration,
    source,
    deviceName,
    batteryPercent: battery != null && battery >= 0 && battery <= 100 ? Math.round(battery) : null,
    meanHr: finiteOrNull(row.meanHr),
    rmssd: finiteOrNull(row.rmssd),
    lnRmssd: finiteOrNull(row.lnRmssd),
    score: finiteOrNull(row.score),
    sdnn: finiteOrNull(row.sdnn),
    pnn50: finiteOrNull(row.pnn50),
    lf: finiteOrNull(row.lf),
    hf: finiteOrNull(row.hf),
    lfHf: finiteOrNull(row.lfHf),
    lfHfReliable: row.lfHfReliable === true || row.lfHfReliable === 'true',
    sd1: finiteOrNull(row.sd1),
    sd2: finiteOrNull(row.sd2),
    beatsTotal: beatsTotal != null && beatsTotal >= 0 ? beatsTotal : rawRr.length,
    beatsRemovedPct: finiteOrNull(row.beatsRemovedPct) ?? 0,
    rawRr,
    filteredRr: filteredGiven.length > 0 || rawRr.length === 0 ? filteredGiven : filterRrIntervals(rawRr).accepted,
    ...(numberList(row.beatTimesMs).length > 0 ? { beatTimesMs: numberList(row.beatTimesMs) } : {}),
    ...(row.mode === 'ramp' ? { mode: 'ramp' as const } : {}),
    ...(row.mode === 'drift' ? { mode: 'drift' as const } : {}),
    ...(steps ? { steps } : {}),
    ...(sanitizeHrTrace(row.hrTrace).length > 0 ? { hrTrace: sanitizeHrTrace(row.hrTrace) } : {}),
    ...(sanitizeSpeedTrace(row.speedTrace).length > 0 ? { speedTrace: sanitizeSpeedTrace(row.speedTrace) } : {}),
    ...(sanitizeDriftPlan(row.drift) ? { drift: sanitizeDriftPlan(row.drift)! } : {}),
    ...(sanitizeDriftAnalysis(row.driftAnalysis) ? { driftAnalysis: sanitizeDriftAnalysis(row.driftAnalysis)! } : {}),
    tags,
  }
}

function sanitizeHrTrace(value: unknown): HrSample[] {
  if (!Array.isArray(value)) return []
  const samples: HrSample[] = []
  for (const item of value) {
    if (item == null || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const tSec = finiteOrNull(row.tSec)
    const hr = finiteOrNull(row.hr)
    if (tSec == null || hr == null || tSec < 0 || hr <= 0) continue
    samples.push({ tSec, hr })
  }
  return samples
}

function sanitizeSpeedTrace(value: unknown): SpeedSample[] {
  if (!Array.isArray(value)) return []
  const samples: SpeedSample[] = []
  for (const item of value) {
    if (item == null || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const tSec = finiteOrNull(row.tSec)
    const mph = finiteOrNull(row.mph)
    if (tSec == null || mph == null || tSec < 0 || mph <= 0) continue
    samples.push({ tSec, mph })
  }
  return samples
}

function sanitizeDriftPlan(value: unknown): DriftPlan | null {
  if (value == null || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const warmupSec = finiteOrNull(row.warmupSec)
  const testDurationSec = finiteOrNull(row.testDurationSec)
  if (warmupSec == null || testDurationSec == null || warmupSec < 0 || testDurationSec <= 0) return null
  return {
    warmupSec,
    testDurationSec,
    targetMph: finiteOrNull(row.targetMph),
    targetHr: finiteOrNull(row.targetHr),
    speedChanges: sanitizeSpeedTrace(row.speedChanges),
  }
}

function sanitizeVerdict(value: unknown): DriftVerdictKind {
  if (value === 'below' || value === 'ceiling' || value === 'above' || value === 'unknown') return value
  return 'unknown'
}

function sanitizeDriftAnalysis(value: unknown): DriftAnalysis | null {
  if (value == null || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const warmupSec = finiteOrNull(row.warmupSec)
  const testDurationSec = finiteOrNull(row.testDurationSec)
  if (warmupSec == null || testDurationSec == null) return null
  return {
    warmupSec,
    testDurationSec,
    targetMph: finiteOrNull(row.targetMph),
    firstHalfAvgHr: finiteOrNull(row.firstHalfAvgHr),
    secondHalfAvgHr: finiteOrNull(row.secondHalfAvgHr),
    hrDriftBpm: finiteOrNull(row.hrDriftBpm),
    hrDriftPct: finiteOrNull(row.hrDriftPct),
    firstHalfRmssd: finiteOrNull(row.firstHalfRmssd),
    secondHalfRmssd: finiteOrNull(row.secondHalfRmssd),
    paHrDecouplingPct: finiteOrNull(row.paHrDecouplingPct),
    verdict: sanitizeVerdict(row.verdict),
    incomplete: row.incomplete === true,
    speedStayedConstant: row.speedStayedConstant !== false,
    hasSpeed: row.hasSpeed === true,
  }
}

function sanitizeSteps(value: unknown): SessionStep[] | undefined {
  if (!Array.isArray(value)) return undefined
  const steps: SessionStep[] = []
  for (const item of value) {
    if (typeof item === 'number' && Number.isFinite(item) && item >= 0) {
      steps.push({ startSec: item })
      continue
    }
    if (item == null || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const start = finiteOrNull(row.startSec) ?? finiteOrNull(row.startElapsedSec)
    if (start == null || start < 0) continue
    const copied = copySessionStep({
      startSec: start,
      index: finiteOrNull(row.index) ?? undefined,
      label: typeof row.label === 'string' ? row.label : undefined,
      isLeadIn: row.isLeadIn === true,
      targetMph: finiteOrNull(row.targetMph) ?? undefined,
      actualMph: finiteOrNull(row.actualMph) ?? undefined,
      startElapsedSec: finiteOrNull(row.startElapsedSec) ?? undefined,
      endElapsedSec: finiteOrNull(row.endElapsedSec) ?? undefined,
    })
    if (copied) steps.push(copied)
  }
  if (steps.length === 0) return undefined
  steps.sort((a, b) => a.startSec - b.startSec)
  return steps
}

export function sortSessions(sessions: Session[]): Session[] {
  return [...sessions].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
}

export function loadSessions(storage?: StorageLike): Session[] {
  try {
    const store = storage ?? browserStorage()
    const raw = store.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return sortSessions(parsed.map(sanitizeSession).filter((session): session is Session => session != null))
  } catch {
    return []
  }
}

export function saveSessions(sessions: Session[], storage?: StorageLike): void {
  const store = storage ?? browserStorage()
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(sortSessions(sessions)))
  } catch {
    throw new Error(
      'Could not save sessions in this browser. Export a backup and delete older sessions if storage is full.',
    )
  }
}

/**
 * Union of the browser cache and the folder file, one session per id.
 * When both sides have the same id, the local session is kept, including its
 * raw RR and tags. Sessions that exist only in the file are added.
 */
export function unionSessionsById(local: Session[], file: Session[]): Session[] {
  const byId = new Map<string, Session>()
  for (const session of file) byId.set(session.id, session)
  for (const session of local) byId.set(session.id, session)
  return sortSessions([...byId.values()])
}

export interface Tombstone {
  id: string
  deletedAt: string
}

export interface SyncSnapshot {
  sessions: Session[]
  tombstones: Tombstone[]
}

export const TOMBSTONE_KEY = 'hrv-reader.tombstones.v1'

export function emptySnapshot(): SyncSnapshot {
  return { sessions: [], tombstones: [] }
}

/** Later deletion time wins when both sides recorded the same id. */
export function mergeTombstones(local: Tombstone[], remote: Tombstone[]): Tombstone[] {
  const byId = new Map<string, Tombstone>()
  for (const tombstone of [...remote, ...local]) {
    if (!tombstone.id || !Number.isFinite(Date.parse(tombstone.deletedAt))) continue
    const previous = byId.get(tombstone.id)
    if (!previous || Date.parse(tombstone.deletedAt) >= Date.parse(previous.deletedAt)) {
      byId.set(tombstone.id, { id: tombstone.id, deletedAt: tombstone.deletedAt })
    }
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
}

export function applyTombstones(sessions: Session[], tombstones: Tombstone[]): Session[] {
  if (tombstones.length === 0) return sessions
  const dead = new Set(tombstones.map((tombstone) => tombstone.id))
  return sessions.filter((session) => !dead.has(session.id))
}

/**
 * Same union as folder sync, then tombstones from either side remove that id.
 * A deletion therefore propagates even when the other copy still has the session.
 * When both copies still have the session, the local one is kept.
 */
export function mergeSyncSnapshots(local: SyncSnapshot, remote: SyncSnapshot): SyncSnapshot {
  const tombstones = mergeTombstones(local.tombstones, remote.tombstones)
  return {
    sessions: applyTombstones(unionSessionsById(local.sessions, remote.sessions), tombstones),
    tombstones,
  }
}

/** Parse a folder or cloud document and union it with the local cache. */
export function mergeFolderDocument(
  local: Session[],
  fileText: string,
  localTombstones: Tombstone[] = [],
): SyncSnapshot {
  const trimmed = fileText.replace(/^\uFEFF/, '').trim()
  const remote = trimmed ? parseSnapshot(trimmed) : emptySnapshot()
  return mergeSyncSnapshots({ sessions: local, tombstones: localTombstones }, remote)
}

export function loadTombstones(storage?: StorageLike): Tombstone[] {
  try {
    const store = storage ?? browserStorage()
    const raw = store.getItem(TOMBSTONE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return mergeTombstones(
      parsed.map(sanitizeTombstone).filter((tombstone): tombstone is Tombstone => tombstone != null),
      [],
    )
  } catch {
    return []
  }
}

export function saveTombstones(tombstones: Tombstone[], storage?: StorageLike): void {
  const store = storage ?? browserStorage()
  store.setItem(TOMBSTONE_KEY, JSON.stringify(mergeTombstones(tombstones, [])))
}

export function mergeSessions(existing: Session[], incoming: Session[]): MergeResult {
  const ids = new Set(existing.map((session) => session.id))
  const added: Session[] = []
  let skipped = 0
  for (const session of incoming) {
    if (ids.has(session.id)) {
      skipped++
      continue
    }
    ids.add(session.id)
    added.push(session)
  }
  return {
    sessions: sortSessions([...existing, ...added]),
    added: added.length,
    skipped,
  }
}

/**
 * 7-day rolling means of score and resting HR.
 * A session exactly 7 × 24 hours earlier is included. Null metrics are skipped.
 * The returned array keeps the input order.
 */
export function withRollingAverages(sessions: Session[], windowMs = ROLLING_WINDOW_MS): SessionTrend[] {
  const chronological = [...sessions].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))
  const byId = new Map<string, { rollingScore: number | null; rollingHr: number | null }>()

  for (const session of chronological) {
    const t = Date.parse(session.startedAt)
    if (!Number.isFinite(t)) {
      byId.set(session.id, { rollingScore: null, rollingHr: null })
      continue
    }
    const scores: number[] = []
    const hrs: number[] = []
    for (const other of chronological) {
      const otherTime = Date.parse(other.startedAt)
      if (!Number.isFinite(otherTime) || otherTime > t || t - otherTime > windowMs) continue
      if (other.score != null && Number.isFinite(other.score)) scores.push(other.score)
      if (other.meanHr != null && Number.isFinite(other.meanHr)) hrs.push(other.meanHr)
    }
    byId.set(session.id, {
      rollingScore: scores.length ? scores.reduce((sum, value) => sum + value, 0) / scores.length : null,
      rollingHr: hrs.length ? hrs.reduce((sum, value) => sum + value, 0) / hrs.length : null,
    })
  }

  return sessions.map((session) => ({
    ...session,
    rollingScore: byId.get(session.id)?.rollingScore ?? null,
    rollingHr: byId.get(session.id)?.rollingHr ?? null,
  }))
}

function csvEscape(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replace(/"/g, '""')}"`
  return value
}

function cell(value: string | number | boolean | null): string {
  if (value == null) return ''
  return csvEscape(String(value))
}

function rrCell(values: number[]): string {
  return values.map((value) => String(value)).join('|')
}

export function sessionsToCsv(sessions: Session[]): string {
  const lines = [CSV_COLUMNS.join(',')]
  for (const session of sessions) {
    const row = [
      cell(session.id),
      cell(session.startedAt),
      cell(session.durationSec),
      cell(session.source),
      cell(session.deviceName),
      cell(session.batteryPercent),
      cell(session.meanHr),
      cell(session.rmssd),
      cell(session.lnRmssd),
      cell(session.score),
      cell(session.sdnn),
      cell(session.pnn50),
      cell(session.lf),
      cell(session.hf),
      cell(session.lfHf),
      cell(session.lfHfReliable),
      cell(session.sd1),
      cell(session.sd2),
      cell(session.beatsTotal),
      cell(session.beatsRemovedPct),
      cell(session.tags.sleep),
      cell(session.tags.soreness),
      cell(session.tags.stress),
      cell(session.tags.notes),
      cell(rrCell(session.rawRr)),
      cell(rrCell(session.filteredRr)),
      cell(session.mode ?? ''),
      cell(session.steps?.map((step) => String(step.startSec)).join('|') ?? ''),
      cell(session.drift?.warmupSec ?? session.driftAnalysis?.warmupSec ?? null),
      cell(session.drift?.testDurationSec ?? session.driftAnalysis?.testDurationSec ?? null),
      cell(session.drift?.targetMph ?? session.driftAnalysis?.targetMph ?? null),
      cell(session.driftAnalysis?.hrDriftPct ?? null),
    ]
    lines.push(row.join(','))
  }
  return `\uFEFF${lines.join('\n')}\n`
}

export function snapshotToJson(snapshot: SyncSnapshot): string {
  return `${JSON.stringify(
    {
      app: 'hrv-reader',
      version: 1,
      sessions: snapshot.sessions,
      tombstones: snapshot.tombstones,
    },
    null,
    2,
  )}\n`
}

export function sessionsToJson(sessions: Session[], tombstones: Tombstone[] = []): string {
  return snapshotToJson({ sessions, tombstones })
}

export function parseSnapshot(text: string): SyncSnapshot {
  const sessions = parseJsonSessions(text)
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { sessions, tombstones: [] }
  }
  const tombstoneList =
    parsed != null && typeof parsed === 'object' && Array.isArray((parsed as { tombstones?: unknown }).tombstones)
      ? (parsed as { tombstones: unknown[] }).tombstones
      : []
  const tombstones = tombstoneList
    .map(sanitizeTombstone)
    .filter((tombstone): tombstone is Tombstone => tombstone != null)
  return { sessions: applyTombstones(sessions, tombstones), tombstones: mergeTombstones(tombstones, []) }
}

function sanitizeTombstone(value: unknown): Tombstone | null {
  if (value == null || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const id = typeof row.id === 'string' ? row.id.trim() : ''
  const deletedAt = typeof row.deletedAt === 'string' ? row.deletedAt : ''
  if (!id || !Number.isFinite(Date.parse(deletedAt))) return null
  return { id, deletedAt }
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const source = text.replace(/^\uFEFF/, '')

  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"'
          i++
          continue
        }
        quoted = false
        continue
      }
      field += char ?? ''
      continue
    }
    if (char === '"') {
      quoted = true
      continue
    }
    if (char === ',') {
      row.push(field)
      field = ''
      continue
    }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i++
      row.push(field)
      field = ''
      if (row.some((item) => item.length > 0)) rows.push(row)
      row = []
      continue
    }
    field += char ?? ''
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field)
    if (row.some((item) => item.length > 0)) rows.push(row)
  }
  return rows
}

function sessionFromRecord(record: Record<string, unknown>, index: number): Session | null {
  const idValue = typeof record.id === 'string' ? record.id.trim() : ''
  return sanitizeSession({
    ...record,
    id: idValue || `imported-${index}-${typeof record.startedAt === 'string' ? record.startedAt : 'session'}`,
  })
}

export function parseCsvSessions(text: string): Session[] {
  const rows = parseCsv(text)
  const header = rows[0]
  if (!header || !header.some((column) => column.trim() === 'started_at')) {
    throw new Error('This CSV is missing the HRV Reader header row.')
  }
  const columns = header.map((column) => column.trim())
  const sessions: Session[] = []
  for (let r = 1; r < rows.length; r++) {
    const values = rows[r] ?? []
    const record: Record<string, unknown> = {}
    columns.forEach((column, index) => {
      record[column] = values[index] ?? ''
    })
    const session = sessionFromRecord(
      {
        id: record.id,
        startedAt: record.started_at,
        durationSec: record.duration_sec,
        source: record.source,
        deviceName: record.device_name,
        batteryPercent: record.battery_percent,
        meanHr: record.mean_hr,
        rmssd: record.rmssd,
        lnRmssd: record.ln_rmssd,
        score: record.score,
        sdnn: record.sdnn,
        pnn50: record.pnn50,
        lf: record.lf,
        hf: record.hf,
        lfHf: record.lf_hf,
        lfHfReliable: record.lf_hf_reliable,
        sd1: record.sd1,
        sd2: record.sd2,
        beatsTotal: record.beats_total,
        beatsRemovedPct: record.beats_removed_pct,
        rawRr: record.raw_rr_ms,
        filteredRr: record.filtered_rr_ms,
        mode: record.mode,
        steps: typeof record.steps_sec === 'string' ? stepsFromCell(record.steps_sec) : record.steps,
        drift:
          record.mode === 'drift'
            ? {
                warmupSec: record.drift_warmup_sec,
                testDurationSec: record.drift_test_sec,
                targetMph: record.drift_target_mph,
                targetHr: null,
                speedChanges: [],
              }
            : record.drift,
        driftAnalysis:
          record.mode === 'drift'
            ? {
                warmupSec: record.drift_warmup_sec,
                testDurationSec: record.drift_test_sec,
                targetMph: record.drift_target_mph,
                hrDriftPct: record.hr_drift_pct,
              }
            : record.driftAnalysis,
        tags: {
          sleep: record.sleep,
          soreness: record.soreness,
          stress: record.stress,
          notes: record.notes,
        },
      },
      r,
    )
    if (session) sessions.push(session)
  }
  return sessions
}

export function parseJsonSessions(text: string): Session[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('That file is not valid JSON.')
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed != null && typeof parsed === 'object' && Array.isArray((parsed as { sessions?: unknown }).sessions)
      ? (parsed as { sessions: unknown[] }).sessions
      : null
  if (list == null) throw new Error('JSON should be a list of sessions, or an object with a sessions list.')
  return list
    .map((item, index) => {
      if (item == null || typeof item !== 'object') return null
      const row = item as Record<string, unknown>
      const id = typeof row.id === 'string' && row.id.trim() ? row.id : `imported-${index}`
      return sanitizeSession({ ...row, id })
    })
    .filter((session): session is Session => session != null)
}

export function readSessionText(text: string): Session[] {
  const trimmed = text.replace(/^\uFEFF/, '').trim()
  if (!trimmed) return []
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return parseJsonSessions(trimmed)
  return parseCsvSessions(trimmed)
}
