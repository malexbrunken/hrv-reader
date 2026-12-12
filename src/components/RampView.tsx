import { useCallback, useEffect, useRef, useState } from 'react'
import { fmt, formatElapsed } from '../format'
import { HEART_RATE_SILENCE_WARNING } from '../bluetooth/monitor'
import type { HeartRateMeasurement } from '../hrv/parseHeartRate'
import { DFA_LIVE_EVERY_SEC, DFA_WINDOW_SEC, latestDfaWindow, type DfaWindow } from '../hrv/dfa'
import { computeHrv, createSession } from '../hrv/metrics'
import { generateRampSeries } from '../hrv/simulate'
import { mean } from '../hrv/stats'
import type { Session } from '../model'
import { DfaAnalysis, ThresholdGuide } from './DfaAnalysis'
import { TagEditor } from './TagEditor'
import { useScreenWakeLock } from './useWakeLock'

const AUTO_STEPS = [
  { sec: 0, label: 'Off' },
  { sec: 180, label: '3 min' },
  { sec: 240, label: '4 min' },
  { sec: 300, label: '5 min' },
] as const

type Phase = 'setup' | 'recording' | 'review'

export function RampView({
  linked,
  source,
  deviceName,
  batteryPercent,
  heartRateSilent = false,
  subscribe,
  onSave,
  onBusyChange,
}: {
  linked: boolean
  source: 'bluetooth' | 'demo'
  deviceName: string | null
  batteryPercent: number | null
  heartRateSilent?: boolean
  subscribe: (listener: (measurement: HeartRateMeasurement) => void) => () => void
  onSave: (session: Session) => void
  onBusyChange: (busy: boolean) => void
}) {
  const [phase, setPhase] = useState<Phase>('setup')
  const [liveHr, setLiveHr] = useState<number | null>(null)
  const [contact, setContact] = useState<boolean | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [dfa, setDfa] = useState<DfaWindow | null>(null)
  const [steps, setSteps] = useState<number[]>([0])
  const [autoSec, setAutoSec] = useState(0)
  const [draft, setDraft] = useState<Session | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [beat, setBeat] = useState(0)

  const recordingRef = useRef(false)
  const startedAtRef = useRef(0)
  const rawRef = useRef<number[]>([])
  const beatTimesRef = useRef<number[]>([])
  const hrSamplesRef = useRef<number[]>([])
  const stepsRef = useRef<number[]>([0])
  const autoRef = useRef(0)
  const lastDfaAtRef = useRef(0)
  const hrRef = useRef<HTMLParagraphElement>(null)
  const wake = useScreenWakeLock(phase === 'recording')

  autoRef.current = autoSec

  useEffect(() => {
    onBusyChange(phase !== 'setup')
  }, [phase, onBusyChange])

  useEffect(() => {
    const el = hrRef.current
    if (!el || beat === 0) return
    el.classList.remove('thump')
    void el.offsetWidth
    el.classList.add('thump')
  }, [beat])

  const finish = useCallback((reason?: string) => {
    if (!recordingRef.current) return
    recordingRef.current = false
    const elapsedSec = Math.max(1, (Date.now() - startedAtRef.current) / 1000)
    const raw = rawRef.current.slice()
    const beatTimes = beatTimesRef.current.slice()
    const fallbackHr = mean(hrSamplesRef.current.filter((hr) => hr > 0))
    const summary = computeHrv(raw, { durationSec: elapsedSec, fallbackHr })
    const session = createSession({
      startedAt: new Date(startedAtRef.current).toISOString(),
      durationSec: elapsedSec,
      source,
      deviceName: source === 'demo' ? 'Simulated strap' : deviceName,
      batteryPercent,
      summary,
      rawRr: raw,
      beatTimesMs: beatTimes.length === raw.length ? beatTimes : undefined,
      mode: 'ramp',
      steps: stepsRef.current.map((startSec) => ({ startSec })),
    })
    setDraft(session)
    setElapsed(elapsedSec)
    setPhase('review')
    setError(reason ?? null)
  }, [source, deviceName, batteryPercent])

  const finishRef = useRef(finish)
  finishRef.current = finish

  useEffect(() => subscribe((measurement) => {
    setLiveHr(measurement.heartRateBpm)
    setContact(measurement.contactDetected)
    setBeat((value) => value + 1)
    if (!recordingRef.current) return
    if (measurement.heartRateBpm > 0) hrSamplesRef.current.push(measurement.heartRateBpm)
    if (measurement.rrIntervalsMs.length === 0) return
    const wall = Date.now() - startedAtRef.current
    for (const interval of measurement.rrIntervalsMs) {
      rawRef.current.push(interval)
      beatTimesRef.current.push(wall)
    }
  }), [subscribe])

  useEffect(() => {
    if (linked || !recordingRef.current) return
    finishRef.current('The strap disconnected, so the ramp ended early. You can still save it.')
  }, [linked])

  useEffect(() => {
    if (phase !== 'recording') return
    const id = window.setInterval(() => {
      const next = (Date.now() - startedAtRef.current) / 1000
      setElapsed((current) => (Math.floor(current) === Math.floor(next) ? current : next))
      const marks = stepsRef.current
      const last = marks[marks.length - 1] ?? 0
      const every = autoRef.current
      if (every > 0 && next - last >= every) markStep(next)
      if (next >= DFA_WINDOW_SEC && next - lastDfaAtRef.current >= DFA_LIVE_EVERY_SEC) {
        lastDfaAtRef.current = next
        setDfa(latestDfaWindow(rawRef.current, { beatTimesMs: beatTimesRef.current }))
      }
    }, 250)
    return () => window.clearInterval(id)
  }, [phase])

  function markStep(atSec: number) {
    const marks = stepsRef.current
    const last = marks[marks.length - 1] ?? 0
    if (atSec - last < 1) return
    const next = [...marks, atSec]
    stepsRef.current = next
    setSteps(next)
  }

  function start() {
    if (!linked) return
    rawRef.current = []
    beatTimesRef.current = []
    hrSamplesRef.current = []
    stepsRef.current = [0]
    lastDfaAtRef.current = 0
    startedAtRef.current = Date.now()
    recordingRef.current = true
    setSteps([0])
    setElapsed(0)
    setDfa(null)
    setDraft(null)
    setError(null)
    setNotice(null)
    setSaved(false)
    setPhase('recording')
  }

  function preview() {
    const ramp = generateRampSeries()
    const last = ramp.beatTimesMs[ramp.beatTimesMs.length - 1] ?? 1000
    const durationSec = Math.max(1, Math.round(last / 1000))
    const summary = computeHrv(ramp.rr, { durationSec, fallbackHr: null })
    setDraft(
      createSession({
        startedAt: new Date().toISOString(),
        durationSec,
        source: 'demo',
        deviceName: 'Demo ramp',
        batteryPercent: null,
        summary,
        rawRr: ramp.rr,
        beatTimesMs: ramp.beatTimesMs,
        mode: 'ramp',
        steps: ramp.steps,
      }),
    )
    setError(null)
    setNotice(null)
    setSaved(false)
    setPhase('review')
  }

  function discard() {
    recordingRef.current = false
    rawRef.current = []
    beatTimesRef.current = []
    hrSamplesRef.current = []
    stepsRef.current = [0]
    setSteps([0])
    setDraft(null)
    setDfa(null)
    setElapsed(0)
    setError(null)
    setPhase('setup')
  }

  function saveDraft() {
    if (!draft) return
    try {
      onSave(draft)
      setDraft(null)
      setPhase('setup')
      setSaved(true)
      setNotice('Saved on this device.')
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the ramp.')
    }
  }

  const stepStart = steps[steps.length - 1] ?? 0
  const waiting = elapsed < DFA_WINDOW_SEC
  const alphaLabel = dfa?.alpha == null ? '—' : fmt(dfa.alpha, 2)

  return (
    <div className="stack">
      {phase === 'recording' ? (
        <section className="card" aria-labelledby="ramp-live-heading">
          <div className="card-head">
            <h2 id="ramp-live-heading">Ramp test</h2>
            <span className="pill on">Live</span>
          </div>
          {heartRateSilent ? (
            <div className="banner caution" role="status">
              <p>{HEART_RATE_SILENCE_WARNING}</p>
            </div>
          ) : null}
          <div className="elapsed-line">
            <p>
              <span className="kicker">Elapsed</span>
              <strong className="nums">{formatElapsed(elapsed)}</strong>
            </p>
            <p>
              <span className="kicker">Step</span>
              <strong className="nums">{steps.length}</strong>
              <span className="unit">{formatElapsed(Math.max(0, elapsed - stepStart))} in this step</span>
            </p>
          </div>
          <div className="readout-pair">
            <div>
              <p className="kicker" id="ramp-hr-label">Heart rate</p>
              <p ref={hrRef} className="hr-value nums" aria-labelledby="ramp-hr-label">
                {liveHr ?? '—'}
              </p>
              <p className="unit">bpm</p>
            </div>
            <div>
              <p className="kicker" id="ramp-dfa-label">DFA a1</p>
              <p className={`dfa-value nums${dfa?.excluded ? ' is-excluded' : ''}`} aria-labelledby="ramp-dfa-label">
                {waiting ? '—' : alphaLabel}
              </p>
              <p className="unit">{waiting ? 'after 2 min' : dfa?.excluded ? 'set aside' : 'short-term'}</p>
            </div>
          </div>
          {dfa != null && !waiting ? (
            <p className="hint">
              Last two minutes · {dfa.artifactPct.toFixed(1)}% of beats corrected
              {dfa.excluded ? '. This window is over 5% and is left out of the threshold fit.' : '.'}
            </p>
          ) : (
            <p className="hint">DFA a1 is recalculated about every {DFA_LIVE_EVERY_SEC} seconds once two minutes are in.</p>
          )}
          {contact === false ? (
            <p className="warn-inline" role="status">
              Strap contact isn’t detected. Wet the electrodes and snug the band.
            </p>
          ) : null}
          <p className="kicker block" id="auto-step-label">New step every</p>
          <div className="segmented" role="radiogroup" aria-labelledby="auto-step-label">
            {AUTO_STEPS.map((option) => (
              <label key={option.sec} className={autoSec === option.sec ? 'on' : ''}>
                <input
                  type="radio"
                  name="auto-step"
                  value={option.sec}
                  checked={autoSec === option.sec}
                  onChange={() => setAutoSec(option.sec)}
                />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
          <div className="actions">
            <button type="button" className="primary" onClick={() => markStep(elapsed)}>
              New step
            </button>
            <button type="button" className="ghost" onClick={() => finish()}>
              Stop and review
            </button>
            <button type="button" className="ghost" onClick={discard}>
              Discard
            </button>
          </div>
          <div className="banner caution">
            <p>
              Keep this page in the foreground. Locking the screen or switching apps may stop Bluetooth recording in
              Bluefy.
            </p>
            {wake.supported ? null : <p>This browser cannot keep the screen awake. Tap the page if it dims.</p>}
          </div>
        </section>
      ) : null}

      {phase === 'review' && draft ? (
        <section className="card" aria-labelledby="ramp-review-heading">
          <div className="card-head">
            <h2 id="ramp-review-heading">Ramp results</h2>
            <span className="hint">{draft.deviceName ?? 'Ramp'}</span>
          </div>
          {error ? (
            <p className="warn-inline" role="alert">
              {error}
            </p>
          ) : null}
          <DfaAnalysis rr={draft.rawRr} beatTimesMs={draft.beatTimesMs} steps={draft.steps} />
          <TagEditor
            tags={draft.tags}
            idPrefix="ramp-draft"
            onChange={(tags) => setDraft((current) => (current ? { ...current, tags } : current))}
          />
          <div className="actions">
            <button type="button" className="primary" onClick={saveDraft}>
              Save ramp
            </button>
            <button type="button" className="ghost" onClick={discard}>
              Discard
            </button>
          </div>
        </section>
      ) : null}

      {phase === 'setup' ? (
        <section className="card" aria-labelledby="ramp-setup-heading">
          <h2 id="ramp-setup-heading">Ramp test</h2>
          <ThresholdGuide />
          <p className="kicker block" id="auto-step-setup-label">New step every</p>
          <div className="segmented" role="radiogroup" aria-labelledby="auto-step-setup-label">
            {AUTO_STEPS.map((option) => (
              <label key={option.sec} className={autoSec === option.sec ? 'on' : ''}>
                <input
                  type="radio"
                  name="auto-step-setup"
                  value={option.sec}
                  checked={autoSec === option.sec}
                  onChange={() => setAutoSec(option.sec)}
                />
                <span>{option.label}</span>
              </label>
            ))}
          </div>
          <div className="actions">
            <button type="button" className="primary" onClick={start} disabled={!linked}>
              Start ramp
            </button>
            <button type="button" className="ghost" onClick={preview}>
              Preview a demo ramp
            </button>
          </div>
          {!linked ? <p className="hint">Connect a strap, or simulate one, to record. The preview does not need a strap.</p> : null}
          {notice ? (
            <p className="notice" role="status">
              {notice} {saved ? <a href="#history">View history</a> : null}
            </p>
          ) : null}
          {error ? (
            <p className="warn-inline" role="alert">
              {error}
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  )
}
