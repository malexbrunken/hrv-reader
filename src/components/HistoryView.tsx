import { zipSync } from 'fflate'
import { useMemo, useRef, useState, type ChangeEvent, type MouseEvent } from 'react'
import { fmt, fmtPct, formatDuration, formatWhen } from '../format'
import { DfaAnalysis } from './DfaAnalysis'
import { fitImportMessage, parseFit, sessionFromFit } from '../fit/parseFit'
import { getDfaAnalysis, rrDurationSec } from '../hrv/dfa'
import {
  detectDropouts,
  dropoutWarning,
  formatKubiosTxt,
  kubiosFilename,
  kubiosShortSession,
  KUBIOS_SHORT_NOTE,
} from '../kubios/export'
import { saveBlob } from '../kubios/saveFile'
import { isRestSession, sessionOrigin, type Session, type SessionTags } from '../model'
import {
  mergeSessions,
  readSessionText,
  sessionsToCsv,
  sessionsToJson,
  withRollingAverages,
} from '../storage/sessions'
import { PoincarePlot } from './PoincarePlot'
import { TagEditor } from './TagEditor'
import { TrendChart } from './TrendChart'

export function HistoryView({
  sessions,
  onChange,
  onDelete,
}: {
  sessions: Session[]
  onChange: (sessions: Session[]) => void
  onDelete: (id: string) => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const fitRef = useRef<HTMLInputElement>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [fitNote, setFitNote] = useState<string | null>(null)
  const [fitPreview, setFitPreview] = useState<Session | null>(null)
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(() => new Set())
  const resting = useMemo(() => sessions.filter(isRestSession), [sessions])
  const trends = useMemo(() => withRollingAverages(resting), [resting])
  const rollingById = useMemo(() => new Map(trends.map((session) => [session.id, session])), [trends])

  function exportJson() {
    void saveBlob(`hrv-sessions-${dayStamp()}.json`, new Blob([sessionsToJson(sessions)], { type: 'application/json' }))
  }

  function exportCsv() {
    void saveBlob(
      `hrv-sessions-${dayStamp()}.csv`,
      new Blob([sessionsToCsv(sessions)], { type: 'text/csv;charset=utf-8' }),
    )
  }

  function exportKubios(session: Session, event?: MouseEvent) {
    event?.preventDefault()
    event?.stopPropagation()
    const name = kubiosFilename(session, sessions)
    void saveBlob(name, new Blob([formatKubiosTxt(session.rawRr)], { type: 'text/plain;charset=utf-8' }))
  }

  function exportAllKubios() {
    const encoder = new TextEncoder()
    const files: Record<string, Uint8Array> = {}
    for (const session of sessions) {
      files[kubiosFilename(session, sessions)] = encoder.encode(formatKubiosTxt(session.rawRr))
    }
    const zipped = zipSync(files)
    void saveBlob(
      `hrv-kubios-${dayStamp()}.zip`,
      new Blob([zipped], { type: 'application/zip' }),
    )
  }

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const incoming = readSessionText(await file.text())
      const merged = mergeSessions(sessions, incoming)
      onChange(merged.sessions)
      const duplicate =
        merged.skipped === 0
          ? ''
          : `, skipped ${merged.skipped} duplicate${merged.skipped === 1 ? '' : 's'}`
      setMessage(`Imported ${merged.added} session${merged.added === 1 ? '' : 's'}${duplicate}.`)
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Could not import that file.')
    }
  }

  async function onFit(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const activity = parseFit(new Uint8Array(await file.arrayBuffer()))
      const help = fitImportMessage(activity)
      if (help) {
        setFitPreview(null)
        setFitNote(help)
        return
      }
      const session = sessionFromFit(activity, file.name)
      if (!session) {
        setFitPreview(null)
        setFitNote(help ?? 'This FIT file has no beat-to-beat intervals.')
        return
      }
      setFitNote(null)
      setFitPreview(session)
      setMessage(null)
    } catch (err) {
      setFitPreview(null)
      setFitNote(err instanceof Error ? err.message : 'Could not read that FIT file.')
    }
  }

  function saveFit() {
    if (!fitPreview) return
    const merged = mergeSessions(sessions, [fitPreview])
    onChange(merged.sessions)
    setFitPreview(null)
    setFitNote(null)
    setMessage(merged.added === 0 ? 'That session is already saved.' : 'Saved the FIT activity on this device.')
  }

  function updateTags(id: string, tags: SessionTags) {
    onChange(sessions.map((session) => (session.id === id ? { ...session, tags } : session)))
  }

  function remove(session: Session) {
    const when = formatWhen(session.startedAt)
    if (
      !window.confirm(
        `Delete the session from ${when}? The deletion is kept, so cloud sync and a connected folder drop it on the other device too.`,
      )
    )
      return
    onDelete(session.id)
  }

  return (
    <div className="stack">
      <section className="card" aria-labelledby="history-heading">
        <div className="card-head">
          <h2 id="history-heading">History</h2>
          <div className="actions tight">
            <button type="button" className="ghost" onClick={exportJson} disabled={sessions.length === 0}>
              Export JSON
            </button>
            <button type="button" className="ghost" onClick={exportCsv} disabled={sessions.length === 0}>
              Export CSV
            </button>
            <button type="button" className="ghost" onClick={exportAllKubios} disabled={sessions.length === 0}>
              Export all for Kubios
            </button>
            <button type="button" className="ghost" onClick={() => fileRef.current?.click()}>
              Import
            </button>
            <button type="button" className="ghost" onClick={() => fitRef.current?.click()}>
              Import FIT
            </button>
            <input
              ref={fileRef}
              className="visually-hidden"
              type="file"
              accept=".json,.csv,application/json,text/csv"
              tabIndex={-1}
              onChange={(event) => void onFile(event)}
            />
            <input
              ref={fitRef}
              className="visually-hidden"
              type="file"
              accept=".fit,application/octet-stream"
              tabIndex={-1}
              onChange={(event) => void onFit(event)}
            />
          </div>
        </div>
        <p className="hint">
          Score and resting HR, with a 7-day rolling average. Resting HR is the session’s mean HR. CSV and
          JSON include the raw RR intervals.
        </p>
        {message ? (
          <p className="notice" role="status">
            {message}
          </p>
        ) : null}
        {fitNote ? (
          <div className="banner caution" role="status">
            <p>{fitNote}</p>
          </div>
        ) : null}
        {sessions.length === 0 ? (
          <p className="empty">No sessions yet. Two quiet minutes is enough to start a trend.</p>
        ) : resting.length === 0 ? (
          <p className="empty">No resting sessions yet. Ramp tests and FIT imports are listed below and stay off this trend.</p>
        ) : (
          <>
            <TrendChart sessions={trends} />
            {resting.length !== sessions.length ? (
              <p className="hint">Ramp tests and FIT imports are listed below and stay off the resting trend.</p>
            ) : null}
          </>
        )}
      </section>

      {fitPreview ? (
        <section className="card" aria-labelledby="fit-preview-heading">
          <div className="card-head">
            <h2 id="fit-preview-heading">FIT import</h2>
            <span className="hint">
              {fitPreview.deviceName} · {formatDuration(fitPreview.durationSec)}
            </span>
          </div>
          <DfaAnalysis
            rr={fitPreview.rawRr}
            beatTimesMs={fitPreview.beatTimesMs}
            steps={fitPreview.steps}
            durationSec={fitPreview.durationSec}
          />
          <div className="actions">
            <button type="button" className="primary" onClick={saveFit}>
              Save as session
            </button>
            <button type="button" className="ghost" onClick={() => setFitPreview(null)}>
              Discard
            </button>
          </div>
        </section>
      ) : null}

      {sessions.length > 0 ? (
        <ol className="session-list">
          {sessions.map((session) => {
            const rolling = rollingById.get(session.id)
            const longEnough = rrDurationSec(session.rawRr) >= 120 || (session.mode === 'ramp' && (session.steps?.length ?? 0) > 0)
            const open = openIds.has(session.id)
            const analysis =
              longEnough && (!isRestSession(session) || open)
                ? getDfaAnalysis(session.rawRr, session.beatTimesMs)
                : null
            const headline = sessionHeadline(session, analysis?.lt1.hr ?? null)
            return (
            <li key={session.id}>
              <details
                className="card session"
                onToggle={(event) => {
                  const expanded = event.currentTarget.open
                  setOpenIds((current) => {
                    if (current.has(session.id) === expanded) return current
                    const next = new Set(current)
                    if (expanded) next.add(session.id)
                    else next.delete(session.id)
                    return next
                  })
                }}
              >
                <summary>
                  <span className="when">{formatWhen(session.startedAt)}</span>
                  <span className="session-score nums">
                    {headline.value}
                    {headline.label ? <small>{headline.label}</small> : null}
                  </span>
                  <span className="meta">
                    {sessionOrigin(session)} · {formatDuration(session.durationSec)} · {fmt(session.meanHr, 0)} bpm
                    {rolling?.rollingScore != null ? ` · 7-day ${fmt(rolling.rollingScore, 1)}` : ''}
                    {analysis?.lt2.hr != null ? ` · LT2 ${fmt(analysis.lt2.hr, 0)} bpm` : ''}
                  </span>
                  <KubiosNotes session={session} />
                  <button type="button" className="ghost kubios-export" onClick={(event) => exportKubios(session, event)}>
                    Export for Kubios
                  </button>
                </summary>
                <div className="session-body">
                  {open && longEnough ? (
                    <DfaAnalysis
                      rr={session.rawRr}
                      beatTimesMs={session.beatTimesMs}
                      steps={session.steps}
                      durationSec={session.durationSec}
                    />
                  ) : null}
                  <dl className="inline-stats">
                    <div>
                      <dt>RMSSD</dt>
                      <dd className="nums">{fmt(session.rmssd, 1)} ms</dd>
                    </div>
                    <div>
                      <dt>ln(RMSSD)</dt>
                      <dd className="nums">{fmt(session.lnRmssd, 2)}</dd>
                    </div>
                    <div>
                      <dt>SDNN</dt>
                      <dd className="nums">{fmt(session.sdnn, 1)} ms</dd>
                    </div>
                    <div>
                      <dt>pNN50</dt>
                      <dd className="nums">{fmtPct(session.pnn50)}</dd>
                    </div>
                    <div>
                      <dt>LF/HF</dt>
                      <dd className="nums">
                        {fmt(session.lfHf, 2)}
                        {!session.lfHfReliable ? <span className="warn-inline"> Unreliable under 2 minutes</span> : null}
                      </dd>
                    </div>
                    <div>
                      <dt>Removed</dt>
                      <dd className="nums">{fmtPct(session.beatsRemovedPct)}</dd>
                    </div>
                    {isRestSession(session) ? (
                      <div>
                        <dt>Resting HR, 7-day</dt>
                        <dd className="nums">{fmt(rolling?.rollingHr ?? null, 0)} bpm</dd>
                      </div>
                    ) : null}
                  </dl>
                  {isRestSession(session) ? (
                    <PoincarePlot rr={session.filteredRr.length > 0 ? session.filteredRr : session.rawRr} sd1={session.sd1} sd2={session.sd2} />
                  ) : null}
                  <TagEditor
                    tags={session.tags}
                    idPrefix={session.id}
                    onChange={(tags) => updateTags(session.id, tags)}
                  />
                  <details className="raw">
                    <summary>Raw RR intervals ({session.rawRr.length})</summary>
                    {session.rawRr.length > 400 ? (
                      <p className="hint">
                        Showing the first 400 of {session.rawRr.length}. Export for Kubios to get every interval.
                      </p>
                    ) : null}
                    <p className="rr-dump nums">{session.rawRr.slice(0, 400).map((rr) => rr.toFixed(1)).join('  ')}</p>
                  </details>
                  <KubiosNotes session={session} />
                  <div className="actions">
                    <button type="button" className="ghost" onClick={() => exportKubios(session)}>
                      Export for Kubios
                    </button>
                    <button type="button" className="ghost danger" onClick={() => remove(session)}>
                      Delete session
                    </button>
                  </div>
                </div>
              </details>
            </li>
            )
          })}
        </ol>
      ) : null}
    </div>
  )
}

function sessionHeadline(session: Session, lt1Hr: number | null): { value: string; label: string | null } {
  if (!isRestSession(session)) {
    if (lt1Hr != null) return { value: fmt(lt1Hr, 0), label: 'LT1 bpm' }
    return { value: fmt(session.meanHr, 0), label: 'bpm' }
  }
  return { value: fmt(session.score, 1), label: null }
}

function KubiosNotes({ session }: { session: Session }) {
  const dropouts = detectDropouts(session.rawRr, session.beatTimesMs)
  const warning = dropoutWarning(dropouts.count)
  const short = kubiosShortSession(session.durationSec)
  if (!warning && !short) return null
  return (
    <span className="kubios-notes">
      {warning ? <span className="warn-inline">{warning}</span> : null}
      {short ? <span className="hint">{KUBIOS_SHORT_NOTE}</span> : null}
    </span>
  )
}

function dayStamp(): string {
  return new Date().toISOString().slice(0, 10)
}
