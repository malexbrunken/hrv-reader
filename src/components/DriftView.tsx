import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { HEART_RATE_SILENCE_WARNING } from '../bluetooth/monitor'
import {
  computeDriftMetrics,
  downsampleHr,
  driftVerdict,
  formatDriftPct,
  liveDriftSnapshot,
  speedStayedConstant,
} from '../drift/analysis'
import {
  clampDriftMph,
  clampTargetHr,
  clampTestMin,
  clampWarmupMin,
  defaultDriftProtocol,
  DRIFT_TEST_MINUTES,
  DRIFT_WARMUP_MINUTES,
  type DriftProtocol,
} from '../drift/protocol'
import { fmt, formatCountdown, formatElapsed } from '../format'
import type { HeartRateMeasurement } from '../hrv/parseHeartRate'
import { computeHrv, createSession } from '../hrv/metrics'
import { generateDriftSeries } from '../hrv/simulate'
import { mean } from '../hrv/stats'
import type { HrSample, Session, SpeedSample } from '../model'
import { formatMph, formatPace, formatSpeedPace, nudgeMph } from '../ramp/speed'
import { DriftAnalysisCard } from './DriftAnalysis'
import { TagEditor } from './TagEditor'
import { useScreenWakeLock } from './useWakeLock'

type Phase = 'setup' | 'recording' | 'review'

export function DriftView({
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
  const [protocol, setProtocol] = useState<DriftProtocol>(() => defaultDriftProtocol())
  const [liveHr, setLiveHr] = useState<number | null>(null)
  const [contact, setContact] = useState<boolean | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [actualMph, setActualMph] = useState(protocol.targetMph)
  const [draft, setDraft] = useState<Session | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [beat, setBeat] = useState(0)
  const [recordedBeats, setRecordedBeats] = useState(0)
  const [timerOnly, setTimerOnly] = useState(false)
  const [confirmingFinish, setConfirmingFinish] = useState(false)
  const [warmupSec, setWarmupSec] = useState(protocol.warmupMin * 60)
  const [testDurationSec, setTestDurationSec] = useState(protocol.testMin * 60)
  const [hrTick, setHrTick] = useState(0)

  const recordingRef = useRef(false)
  const startedAtRef = useRef(0)
  const rawRef = useRef<number[]>([])
  const beatTimesRef = useRef<number[]>([])
  const hrSamplesRef = useRef<number[]>([])
  const hrTraceRef = useRef<HrSample[]>([])
  const speedChangesRef = useRef<SpeedSample[]>([])
  const actualMphRef = useRef(protocol.targetMph)
  const timerOnlyRef = useRef(false)
  const warmupSecRef = useRef(warmupSec)
  const testDurationSecRef = useRef(testDurationSec)
  const endPromptedRef = useRef(false)
  const hrRef = useRef<HTMLElement>(null)
  const liveRef = useRef<HTMLElement>(null)
  const wake = useScreenWakeLock(phase === 'recording')

  warmupSecRef.current = warmupSec
  testDurationSecRef.current = testDurationSec
  actualMphRef.current = actualMph

  useEffect(() => {
    onBusyChange(phase !== 'setup')
  }, [phase, onBusyChange])

  useEffect(() => {
    if (phase !== 'recording') return
    const frame = window.requestAnimationFrame(() => {
      liveRef.current?.scrollIntoView({ block: 'start' })
      window.scrollTo(0, 0)
    })
    return () => window.cancelAnimationFrame(frame)
  }, [phase])

  useEffect(() => {
    const el = hrRef.current
    if (!el || beat === 0) return
    el.classList.remove('thump')
    void el.offsetWidth
    el.classList.add('thump')
  }, [beat])

  const finish = useCallback(
    (reason?: string) => {
      if (!recordingRef.current) return
      recordingRef.current = false
      const elapsedSec = Math.max(1, (Date.now() - startedAtRef.current) / 1000)
      const raw = rawRef.current.slice()
      const beatTimes = beatTimesRef.current.slice()
      const hrTrace = downsampleHr(hrTraceRef.current)
      const fallbackHr = mean(hrSamplesRef.current.filter((hr) => hr > 0))
      const summary = computeHrv(raw, { durationSec: elapsedSec, fallbackHr })
      const speedChanges = speedChangesRef.current.slice()
      const analysis = computeDriftMetrics({
        hr: hrTrace,
        rr: raw,
        beatTimesMs: beatTimes,
        speed: speedChanges,
        warmupSec: warmupSecRef.current,
        testDurationSec: testDurationSecRef.current,
        durationSec: elapsedSec,
        targetMph: protocol.targetMph,
        speedStayedConstant: speedStayedConstant(speedChanges, protocol.targetMph),
      })
      const session = createSession({
        startedAt: new Date(startedAtRef.current).toISOString(),
        durationSec: elapsedSec,
        source: timerOnlyRef.current ? 'bluetooth' : source,
        deviceName: timerOnlyRef.current ? 'Timer only' : source === 'demo' ? 'Simulated strap' : deviceName,
        batteryPercent: timerOnlyRef.current ? null : batteryPercent,
        summary,
        rawRr: raw,
        beatTimesMs: beatTimes.length === raw.length ? beatTimes : undefined,
        hrTrace,
        speedTrace: speedChanges,
        mode: 'drift',
        drift: {
          warmupSec: warmupSecRef.current,
          testDurationSec: testDurationSecRef.current,
          targetMph: protocol.targetMph,
          targetHr: protocol.targetHr,
          speedChanges,
        },
        driftAnalysis: analysis,
      })
      setDraft(session)
      setElapsed(elapsedSec)
      setConfirmingFinish(false)
      setPhase('review')
      setError(reason ?? null)
    },
    [source, deviceName, batteryPercent, protocol.targetMph, protocol.targetHr],
  )

  const finishRef = useRef(finish)
  finishRef.current = finish

  useEffect(
    () =>
      subscribe((measurement) => {
        setLiveHr(measurement.heartRateBpm)
        setContact(measurement.contactDetected)
        setBeat((value) => value + 1)
        if (!recordingRef.current) return
        const wall = (Date.now() - startedAtRef.current) / 1000
        if (measurement.heartRateBpm > 0) {
          hrSamplesRef.current.push(measurement.heartRateBpm)
          hrTraceRef.current.push({ tSec: wall, hr: measurement.heartRateBpm })
          setHrTick((value) => value + 1)
        }
        if (measurement.rrIntervalsMs.length === 0) return
        const wallMs = wall * 1000
        for (const interval of measurement.rrIntervalsMs) {
          rawRef.current.push(interval)
          beatTimesRef.current.push(wallMs)
        }
        setRecordedBeats(rawRef.current.length)
      }),
    [subscribe],
  )

  useEffect(() => {
    if (linked || !recordingRef.current || timerOnlyRef.current) return
    finishRef.current('The strap disconnected, so the drift test ended early. You can still save it.')
  }, [linked])

  useEffect(() => {
    if (phase !== 'recording') return
    const id = window.setInterval(() => {
      const next = (Date.now() - startedAtRef.current) / 1000
      setElapsed((current) => (Math.floor(current) === Math.floor(next) ? current : next))
      const end = warmupSecRef.current + testDurationSecRef.current
      if (next >= end && !endPromptedRef.current) {
        endPromptedRef.current = true
        setConfirmingFinish(true)
      }
    }, 200)
    return () => window.clearInterval(id)
  }, [phase])

  function applyProtocol(next: DriftProtocol) {
    setProtocol({
      warmupMin: clampWarmupMin(next.warmupMin),
      testMin: clampTestMin(next.testMin),
      targetMph: clampDriftMph(next.targetMph),
      targetHr: clampTargetHr(next.targetHr),
    })
  }

  function start(withoutStrap: boolean) {
    rawRef.current = []
    beatTimesRef.current = []
    hrSamplesRef.current = []
    hrTraceRef.current = []
    startedAtRef.current = Date.now()
    recordingRef.current = true
    timerOnlyRef.current = withoutStrap
    const plannedWarmup = protocol.warmupMin * 60
    const plannedTest = protocol.testMin * 60
    warmupSecRef.current = plannedWarmup
    testDurationSecRef.current = plannedTest
    setWarmupSec(plannedWarmup)
    setTestDurationSec(plannedTest)
    setTimerOnly(withoutStrap)
    setActualMph(protocol.targetMph)
    actualMphRef.current = protocol.targetMph
    speedChangesRef.current = [{ tSec: 0, mph: protocol.targetMph }]
    setElapsed(0)
    setDraft(null)
    setError(null)
    setNotice(null)
    setSaved(false)
    setRecordedBeats(0)
    setHrTick(0)
    setConfirmingFinish(false)
    endPromptedRef.current = false
    setPhase('recording')
  }

  function startTestNow() {
    const now = (Date.now() - startedAtRef.current) / 1000
    warmupSecRef.current = now
    setWarmupSec(now)
  }

  function preview() {
    const demo = generateDriftSeries()
    const last = demo.beatTimesMs[demo.beatTimesMs.length - 1] ?? 1000
    const durationSec = Math.max(1, Math.round(last / 1000))
    const summary = computeHrv(demo.rr, { durationSec, fallbackHr: null })
    const analysis = computeDriftMetrics({
      hr: demo.hrTrace,
      rr: demo.rr,
      beatTimesMs: demo.beatTimesMs,
      speed: demo.speedTrace,
      warmupSec: demo.warmupSec,
      testDurationSec: demo.testDurationSec,
      durationSec,
      targetMph: demo.targetMph,
      speedStayedConstant: true,
    })
    setDraft(
      createSession({
        startedAt: new Date().toISOString(),
        durationSec,
        source: 'demo',
        deviceName: 'Demo drift',
        batteryPercent: null,
        summary,
        rawRr: demo.rr,
        beatTimesMs: demo.beatTimesMs,
        hrTrace: demo.hrTrace,
        speedTrace: demo.speedTrace,
        mode: 'drift',
        drift: {
          warmupSec: demo.warmupSec,
          testDurationSec: demo.testDurationSec,
          targetMph: demo.targetMph,
          targetHr: 155,
          speedChanges: demo.speedTrace,
        },
        driftAnalysis: analysis,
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
    hrTraceRef.current = []
    speedChangesRef.current = []
    setDraft(null)
    setElapsed(0)
    setError(null)
    setRecordedBeats(0)
    setConfirmingFinish(false)
    setTimerOnly(false)
    timerOnlyRef.current = false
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
      setError(err instanceof Error ? err.message : 'Could not save the drift test.')
    }
  }

  function nudge(delta: number) {
    const next = nudgeMph(actualMphRef.current, delta)
    actualMphRef.current = next
    setActualMph(next)
    const tSec = (Date.now() - startedAtRef.current) / 1000
    speedChangesRef.current = [...speedChangesRef.current, { tSec, mph: next }]
  }

  const live = useMemo(
    () => liveDriftSnapshot(hrTraceRef.current, elapsed, warmupSec, testDurationSec),
    [elapsed, warmupSec, testDurationSec, hrTick],
  )
  const inWarmup = live.phase === 'warmup'
  const phaseEnd = inWarmup ? warmupSec : warmupSec + testDurationSec
  const remaining = Math.max(0, phaseEnd - elapsed)
  const phaseLen = inWarmup ? Math.max(1, warmupSec) : Math.max(1, testDurationSec / 2)
  const phaseElapsed = inWarmup
    ? elapsed
    : live.phase === 'first'
      ? live.testElapsedSec
      : live.testElapsedSec - testDurationSec / 2
  const progress = Math.min(1, Math.max(0, phaseElapsed / phaseLen))
  const ring = 2 * Math.PI * 54
  const driftClass =
    live.phase === 'second' || live.phase === 'done'
      ? driftVerdict(live.hrDriftPct) === 'below'
        ? 'drift-ok'
        : driftVerdict(live.hrDriftPct) === 'ceiling'
          ? 'drift-mid'
          : driftVerdict(live.hrDriftPct) === 'above'
            ? 'drift-high'
            : ''
      : ''
  const phaseLabel = inWarmup ? 'Warmup' : live.phase === 'first' ? 'Test · First Half' : 'Test · Second Half'
  const constantSpeed = speedStayedConstant(speedChangesRef.current, protocol.targetMph)

  return (
    <div className="stack">
      {phase === 'recording' ? (
        <section ref={liveRef} className="card ramp-live" aria-labelledby="drift-live-heading">
          <div className="card-head">
            <h2 id="drift-live-heading">Drift test</h2>
            <span className="pill on">{phaseLabel}</span>
          </div>
          {timerOnly ? (
            <p className="hint" role="status">
              Timer only. HR stays blank unless a strap is paired or you import a Garmin FIT later.
            </p>
          ) : null}
          {heartRateSilent ? (
            <div className="banner caution" role="status">
              <p>{HEART_RATE_SILENCE_WARNING}</p>
            </div>
          ) : null}

          <p className="kicker" id="drift-speed-label">
            Target speed
          </p>
          <p className="ramp-speed nums" aria-labelledby="drift-speed-label">
            {formatMph(actualMph)}
          </p>
          <p className="ramp-pace nums">{formatPace(actualMph)}</p>
          {protocol.targetHr != null ? <p className="hint">Target HR {protocol.targetHr} bpm</p> : null}
          <div className="nudge-row">
            <button type="button" className="ghost nudge" onClick={() => nudge(-0.1)} aria-label="Record 0.1 mph slower">
              −0.1 mph
            </button>
            <button type="button" className="ghost nudge" onClick={() => nudge(0.1)} aria-label="Record 0.1 mph faster">
              +0.1 mph
            </button>
          </div>

          <div className="ramp-timer">
            <div className="countdown">
              <svg viewBox="0 0 140 140" aria-hidden="true">
                <circle className="ring-track" cx="70" cy="70" r="54" />
                <circle
                  className="ring-value"
                  cx="70"
                  cy="70"
                  r="54"
                  strokeDasharray={ring}
                  strokeDashoffset={ring * (1 - progress)}
                  transform="rotate(-90 70 70)"
                />
              </svg>
              <div className="countdown-readout">
                <span className="clock nums">{formatCountdown(remaining)}</span>
                <span className="kicker">remaining</span>
              </div>
            </div>
            <div>
              <p className="kicker">{phaseLabel}</p>
              <p className="ramp-step-name">{inWarmup ? 'Easy warmup' : live.phase === 'first' ? 'Hold steady' : 'Keep holding'}</p>
              <p className="hint">
                Elapsed <span className="nums">{formatElapsed(elapsed)}</span>
              </p>
            </div>
          </div>

          {inWarmup ? (
            <button type="button" className="primary ramp-next-step" onClick={startTestNow}>
              Start Test Now
            </button>
          ) : null}

          <div className="ramp-vitals drift-vitals">
            <p>
              <span className="kicker" id="drift-hr-label">
                Live HR
              </span>
              <strong ref={hrRef} className="nums" aria-labelledby="drift-hr-label">
                {liveHr ?? '—'}
              </strong>
              <span className="unit">bpm</span>
            </p>
            <p>
              <span className="kicker">1st half avg</span>
              <strong className="nums">{live.firstHalfAvgHr == null ? '—' : fmt(live.firstHalfAvgHr, 0)}</strong>
              <span className="unit">{live.firstHalfLocked ? 'locked' : 'bpm'}</span>
            </p>
            <p>
              <span className="kicker">2nd half avg</span>
              <strong className="nums">{live.secondHalfAvgHr == null ? '—' : fmt(live.secondHalfAvgHr, 0)}</strong>
              <span className="unit">bpm</span>
            </p>
            <p>
              <span className="kicker">Cardiac drift</span>
              <strong className={`nums ${driftClass}`}>{live.phase === 'second' || live.phase === 'done' ? formatDriftPct(live.hrDriftPct) : '—'}</strong>
              <span className="unit">{live.phase === 'second' || live.phase === 'done' ? '2nd vs 1st' : 'after first half'}</span>
            </p>
          </div>

          {contact === false ? (
            <p className="warn-inline" role="status">
              Strap contact isn’t detected. Wet the electrodes and snug the band.
            </p>
          ) : null}

          <p className="hint">
            {constantSpeed ? 'Speed has stayed constant.' : 'Speed changes are being recorded.'} Keep this page in the
            foreground.
            {wake.supported ? (wake.held ? ' Screen wake lock is on.' : '') : ' This browser cannot keep the screen awake.'}
          </p>
          <span className="visually-hidden" data-recorded-beats={recordedBeats}>
            {recordedBeats} beats recorded
          </span>
        </section>
      ) : null}

      {phase === 'recording' ? (
        <section className="card ramp-end-card" aria-labelledby="drift-end-heading">
          <h2 id="drift-end-heading">End session</h2>
          <p className="hint">Finish stays here, away from the speed controls. Recording keeps running until you confirm.</p>
          <button type="button" className="ghost danger ramp-finish" onClick={() => setConfirmingFinish(true)}>
            Finish & Save
          </button>
        </section>
      ) : null}

      {phase === 'recording' && confirmingFinish ? (
        <div className="ramp-finish-overlay" role="presentation">
          <section className="card ramp-finish-panel" role="dialog" aria-modal="true" aria-labelledby="drift-finish-heading">
            <h2 id="drift-finish-heading">Still recording</h2>
            <p>The timer and heart-rate recording have not stopped. Keep recording to go back with every beat saved.</p>
            <div className="ramp-finish-choices">
              <button type="button" className="primary ramp-keep" onClick={() => setConfirmingFinish(false)}>
                Keep recording
              </button>
              <button type="button" className="ghost ramp-stop-save" onClick={() => finish()}>
                Stop & Save session
              </button>
              <button type="button" className="ghost danger ramp-discard" onClick={discard}>
                Discard & lose data
              </button>
            </div>
          </section>
        </div>
      ) : null}

      {phase === 'review' && draft ? (
        <section className="card" aria-labelledby="drift-review-heading">
          <div className="card-head">
            <h2 id="drift-review-heading">Drift results</h2>
            <span className="hint">{draft.deviceName ?? 'Drift'}</span>
          </div>
          {error ? (
            <p className="warn-inline" role="alert">
              {error}
            </p>
          ) : null}
          <DriftAnalysisCard session={draft} />
          <TagEditor
            tags={draft.tags}
            idPrefix="drift-draft"
            onChange={(tags) => setDraft((current) => (current ? { ...current, tags } : current))}
          />
          <div className="actions">
            <button type="button" className="primary" onClick={saveDraft}>
              Save drift test
            </button>
            <button type="button" className="ghost" onClick={discard}>
              Discard
            </button>
          </div>
        </section>
      ) : null}

      {phase === 'setup' ? (
        <section className="card" aria-labelledby="drift-setup-heading">
          <h2 id="drift-setup-heading">Drift test</h2>
          <p className="hint">
            Warm up, then hold one steady treadmill speed. LT1 is estimated from cardiac drift: first-half vs second-half
            heart rate. Under 3.5% is at or below LT1; 3.5–5% is the ceiling; over 5% is above it.
          </p>

          <p className="kicker block" id="drift-warmup-label">
            Warmup duration
          </p>
          <div className="segmented" role="radiogroup" aria-labelledby="drift-warmup-label">
            {DRIFT_WARMUP_MINUTES.map((minutes) => (
              <label key={minutes} className={protocol.warmupMin === minutes ? 'on' : ''}>
                <input
                  type="radio"
                  name="drift-warmup"
                  checked={protocol.warmupMin === minutes}
                  onChange={() => applyProtocol({ ...protocol, warmupMin: minutes })}
                />
                <span>{minutes === 0 ? 'Off' : `${minutes} min`}</span>
              </label>
            ))}
          </div>

          <p className="kicker block" id="drift-test-label">
            Steady test duration
          </p>
          <div className="segmented" role="radiogroup" aria-labelledby="drift-test-label">
            {DRIFT_TEST_MINUTES.map((minutes) => (
              <label key={minutes} className={protocol.testMin === minutes ? 'on' : ''}>
                <input
                  type="radio"
                  name="drift-test"
                  checked={protocol.testMin === minutes}
                  onChange={() => applyProtocol({ ...protocol, testMin: minutes })}
                />
                <span>{minutes} min</span>
              </label>
            ))}
          </div>

          <label className="field">
            Target treadmill speed
            <span className="mph-field">
              <button
                type="button"
                className="ghost tiny"
                onClick={() => applyProtocol({ ...protocol, targetMph: protocol.targetMph - 0.1 })}
                aria-label="Decrease speed by 0.1 mph"
              >
                −0.1
              </button>
              <span className="nums">{formatSpeedPace(protocol.targetMph)}</span>
              <button
                type="button"
                className="ghost tiny"
                onClick={() => applyProtocol({ ...protocol, targetMph: protocol.targetMph + 0.1 })}
                aria-label="Increase speed by 0.1 mph"
              >
                +0.1
              </button>
            </span>
          </label>
          <label className="field">
            Speed (mph)
            <input
              type="number"
              min={1}
              max={15}
              step={0.1}
              value={protocol.targetMph}
              onChange={(event) => applyProtocol({ ...protocol, targetMph: Number(event.target.value) })}
            />
          </label>
          <label className="field">
            Target HR (optional)
            <input
              type="number"
              min={60}
              max={220}
              placeholder="155"
              value={protocol.targetHr ?? ''}
              onChange={(event) =>
                applyProtocol({
                  ...protocol,
                  targetHr: event.target.value.trim() === '' ? null : Number(event.target.value),
                })
              }
            />
          </label>

          <div className="actions">
            <button type="button" className="primary" onClick={() => start(false)} disabled={!linked}>
              Start drift test
            </button>
            <button type="button" className="ghost" onClick={() => start(true)}>
              Start timer only
            </button>
            <button type="button" className="ghost" onClick={preview}>
              Preview a demo drift
            </button>
          </div>
          {!linked ? (
            <p className="hint">
              Connect a strap, or simulate one, to record heart rate. Timer only still runs the treadmill clock and saves
              the speed. Heart rate stays blank unless you pair a strap or import a Garmin FIT later.
            </p>
          ) : (
            <p className="hint">You can also start timer only if the watch is holding the strap.</p>
          )}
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
