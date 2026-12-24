import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fmt, formatCountdown, formatElapsed } from '../format'
import { HEART_RATE_SILENCE_WARNING } from '../bluetooth/monitor'
import type { HeartRateMeasurement } from '../hrv/parseHeartRate'
import { DFA_LIVE_EVERY_SEC, DFA_WINDOW_SEC, latestDfaWindow, type DfaWindow } from '../hrv/dfa'
import { computeHrv, createSession } from '../hrv/metrics'
import { generateRampSeries } from '../hrv/simulate'
import { mean } from '../hrv/stats'
import type { Session, SessionStep } from '../model'
import { playRampBeep, unlockRampAudio } from '../ramp/audio'
import {
  buildRampPlan,
  clampLeadInMin,
  clampStepCount,
  clampStepMin,
  CUSTOM_INCREMENTS_MPH,
  defaultRampProtocol,
  formatMph,
  formatPace,
  formatSpeedPace,
  LEAD_IN_MINUTES,
  nudgeMph,
  plannedStepCount,
  roundMph,
  STEP_MINUTES,
  stepProgressLabel,
  type PlannedRampStep,
  type RampProtocol,
  type RampProtocolMode,
} from '../ramp/speed'
import { DfaAnalysis, ThresholdGuide } from './DfaAnalysis'
import { TagEditor } from './TagEditor'
import { useScreenWakeLock } from './useWakeLock'

const MUTE_KEY = 'hrv-reader.ramp-mute.v1'

type Phase = 'setup' | 'recording' | 'review'

interface LiveRampStep extends PlannedRampStep {
  actualMph: number
  startElapsedSec: number
  endElapsedSec: number | null
}

function readMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === '1'
  } catch {
    return false
  }
}

function writeMuted(muted: boolean) {
  try {
    localStorage.setItem(MUTE_KEY, muted ? '1' : '0')
  } catch {
    /* ignore quota */
  }
}

function toSessionSteps(steps: LiveRampStep[], durationSec: number): SessionStep[] {
  return steps.map((step, index) => ({
    startSec: step.startElapsedSec,
    index: step.index,
    label: step.label,
    isLeadIn: step.isLeadIn,
    targetMph: step.targetMph,
    actualMph: step.actualMph,
    startElapsedSec: step.startElapsedSec,
    endElapsedSec: step.endElapsedSec ?? (index === steps.length - 1 ? durationSec : step.startElapsedSec),
  }))
}

function demoSteps(raw: { startSec: number }[], durationSec: number): SessionStep[] {
  const plan = buildRampPlan({ ...defaultRampProtocol(), leadInMin: 0, stepMin: 4 })
  return raw.map((mark, index) => {
    const planned = plan[index]
    const next = raw[index + 1]
    const mph = planned?.targetMph ?? 8
    return {
      startSec: mark.startSec,
      index,
      label: planned?.label ?? `Step ${index + 1}`,
      isLeadIn: false,
      targetMph: mph,
      actualMph: mph,
      startElapsedSec: mark.startSec,
      endElapsedSec: next?.startSec ?? durationSec,
    }
  })
}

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
  const [protocol, setProtocol] = useState<RampProtocol>(() => defaultRampProtocol())
  const [plan, setPlan] = useState<PlannedRampStep[]>(() => buildRampPlan(defaultRampProtocol()))
  const [liveHr, setLiveHr] = useState<number | null>(null)
  const [contact, setContact] = useState<boolean | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [dfa, setDfa] = useState<DfaWindow | null>(null)
  const [liveSteps, setLiveSteps] = useState<LiveRampStep[]>([])
  const [draft, setDraft] = useState<Session | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [beat, setBeat] = useState(0)
  const [recordedBeats, setRecordedBeats] = useState(0)
  const [muted, setMuted] = useState(readMuted)
  const [timerOnly, setTimerOnly] = useState(false)
  const [confirmingFinish, setConfirmingFinish] = useState(false)

  const recordingRef = useRef(false)
  const startedAtRef = useRef(0)
  const rawRef = useRef<number[]>([])
  const beatTimesRef = useRef<number[]>([])
  const hrSamplesRef = useRef<number[]>([])
  const liveStepsRef = useRef<LiveRampStep[]>([])
  const lastDfaAtRef = useRef(0)
  const lastBeepSecRef = useRef<number | null>(null)
  const mutedRef = useRef(muted)
  const timerOnlyRef = useRef(false)
  const hrRef = useRef<HTMLElement>(null)
  const liveRef = useRef<HTMLElement>(null)
  const wake = useScreenWakeLock(phase === 'recording')

  mutedRef.current = muted

  const applyProtocol = useCallback((next: RampProtocol) => {
    const cleaned: RampProtocol = {
      ...next,
      leadInMin: clampLeadInMin(next.leadInMin),
      leadInMph: roundMph(next.leadInMph),
      stepMin: clampStepMin(next.stepMin),
      startMph: roundMph(next.startMph),
      incrementMph: next.incrementMph,
      stepCount: clampStepCount(next.stepCount),
    }
    setProtocol(cleaned)
    setPlan(buildRampPlan(cleaned))
  }, [])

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

  const finish = useCallback((reason?: string) => {
    if (!recordingRef.current) return
    recordingRef.current = false
    const elapsedSec = Math.max(1, (Date.now() - startedAtRef.current) / 1000)
    const closed = liveStepsRef.current.map((step, index, all) =>
      index === all.length - 1 && step.endElapsedSec == null ? { ...step, endElapsedSec: elapsedSec } : step,
    )
    liveStepsRef.current = closed
    setLiveSteps(closed)
    const raw = rawRef.current.slice()
    const beatTimes = beatTimesRef.current.slice()
    const fallbackHr = mean(hrSamplesRef.current.filter((hr) => hr > 0))
    const summary = computeHrv(raw, { durationSec: elapsedSec, fallbackHr })
    const session = createSession({
      startedAt: new Date(startedAtRef.current).toISOString(),
      durationSec: elapsedSec,
      source: timerOnlyRef.current ? 'bluetooth' : source,
      deviceName: timerOnlyRef.current ? 'Timer only' : source === 'demo' ? 'Simulated strap' : deviceName,
      batteryPercent: timerOnlyRef.current ? null : batteryPercent,
      summary,
      rawRr: raw,
      beatTimesMs: beatTimes.length === raw.length ? beatTimes : undefined,
      mode: 'ramp',
      steps: toSessionSteps(closed, elapsedSec),
    })
    setDraft(session)
    setElapsed(elapsedSec)
    setConfirmingFinish(false)
    setPhase('review')
    setError(reason ?? null)
  }, [source, deviceName, batteryPercent])

  const finishRef = useRef(finish)
  finishRef.current = finish

  const advance = useCallback((atSec: number, auto: boolean) => {
    const steps = liveStepsRef.current
    const current = steps[steps.length - 1]
    if (!current) return
    if (atSec - current.startElapsedSec < 1 && !auto) return
    const closed = steps.map((step, index) =>
      index === steps.length - 1 ? { ...step, endElapsedSec: atSec } : step,
    )
    const planned = plan[closed.length]
    if (!planned) {
      liveStepsRef.current = closed
      setLiveSteps(closed)
      if (auto) finishRef.current()
      else setConfirmingFinish(true)
      return
    }
    const next: LiveRampStep = {
      ...planned,
      actualMph: planned.targetMph,
      startElapsedSec: atSec,
      endElapsedSec: null,
    }
    const updated = [...closed, next]
    liveStepsRef.current = updated
    setLiveSteps(updated)
    lastBeepSecRef.current = null
    if (!mutedRef.current) playRampBeep('step')
  }, [plan])

  const advanceRef = useRef(advance)
  advanceRef.current = advance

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
    setRecordedBeats(rawRef.current.length)
  }), [subscribe])

  useEffect(() => {
    if (linked || !recordingRef.current || timerOnlyRef.current) return
    finishRef.current('The strap disconnected, so the ramp ended early. You can still save it.')
  }, [linked])

  useEffect(() => {
    if (phase !== 'recording') return
    const id = window.setInterval(() => {
      const next = (Date.now() - startedAtRef.current) / 1000
      setElapsed((current) => (Math.floor(current) === Math.floor(next) ? current : next))
      const current = liveStepsRef.current[liveStepsRef.current.length - 1]
      if (current) {
        const remaining = current.durationSec - (next - current.startElapsedSec)
        const whole = Math.ceil(remaining - 1e-9)
        if (!mutedRef.current && whole >= 1 && whole <= 3 && lastBeepSecRef.current !== whole) {
          lastBeepSecRef.current = whole
          playRampBeep('tick')
        }
        if (remaining <= 0) advanceRef.current(next, true)
      }
      if (next >= DFA_WINDOW_SEC && next - lastDfaAtRef.current >= DFA_LIVE_EVERY_SEC) {
        lastDfaAtRef.current = next
        setDfa(latestDfaWindow(rawRef.current, { beatTimesMs: beatTimesRef.current }))
      }
    }, 200)
    return () => window.clearInterval(id)
  }, [phase])

  function start(withoutStrap: boolean) {
    unlockRampAudio()
    rawRef.current = []
    beatTimesRef.current = []
    hrSamplesRef.current = []
    lastDfaAtRef.current = 0
    lastBeepSecRef.current = null
    startedAtRef.current = Date.now()
    recordingRef.current = true
    timerOnlyRef.current = withoutStrap
    setTimerOnly(withoutStrap)
    const first = plan[0]
    if (!first) return
    const initial: LiveRampStep[] = [{ ...first, actualMph: first.targetMph, startElapsedSec: 0, endElapsedSec: null }]
    liveStepsRef.current = initial
    setLiveSteps(initial)
    setElapsed(0)
    setDfa(null)
    setDraft(null)
    setError(null)
    setNotice(null)
    setSaved(false)
    setRecordedBeats(0)
    setConfirmingFinish(false)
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
        steps: demoSteps(ramp.steps, durationSec),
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
    liveStepsRef.current = []
    setLiveSteps([])
    setDraft(null)
    setDfa(null)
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
      setError(err instanceof Error ? err.message : 'Could not save the ramp.')
    }
  }

  function nudge(delta: number) {
    const steps = liveStepsRef.current
    const current = steps[steps.length - 1]
    if (!current) return
    const actualMph = nudgeMph(current.actualMph, delta)
    const updated = steps.map((step, index) => (index === steps.length - 1 ? { ...step, actualMph } : step))
    liveStepsRef.current = updated
    setLiveSteps(updated)
  }

  function extendMinute() {
    const steps = liveStepsRef.current
    const current = steps[steps.length - 1]
    if (!current) return
    const updated = steps.map((step, index) =>
      index === steps.length - 1 ? { ...step, durationSec: step.durationSec + 60 } : step,
    )
    liveStepsRef.current = updated
    setLiveSteps(updated)
  }

  function toggleMute() {
    unlockRampAudio()
    setMuted((current) => {
      const next = !current
      writeMuted(next)
      return next
    })
  }

  const current = liveSteps[liveSteps.length - 1] ?? null
  const nextPlanned = current ? plan[liveSteps.length] ?? null : null
  const remaining = current ? Math.max(0, current.durationSec - (elapsed - current.startElapsedSec)) : 0
  const progress = current && current.durationSec > 0 ? Math.min(1, Math.max(0, 1 - remaining / current.durationSec)) : 0
  const headsUp = remaining <= 15 && remaining > 0 && nextPlanned != null
  const counts = plannedStepCount(plan)
  const waiting = elapsed < DFA_WINDOW_SEC
  const alphaLabel = dfa?.alpha == null ? '—' : fmt(dfa.alpha, 2)
  const ring = 2 * Math.PI * 54

  return (
    <div className="stack">
      {phase === 'recording' && current ? (
        <section ref={liveRef} className="card ramp-live" aria-labelledby="ramp-live-heading">
          <div className="card-head">
            <h2 id="ramp-live-heading">Ramp test</h2>
            <span className="live-tools">
              <button type="button" className="ghost tiny" onClick={toggleMute}>
                {muted ? 'Unmute' : 'Mute'}
              </button>
              <span className="pill on">Live</span>
            </span>
          </div>
          {timerOnly ? (
            <p className="hint" role="status">
              Timer only. HR stays blank unless a strap or FIT is matched later.
            </p>
          ) : null}
          {heartRateSilent ? (
            <div className="banner caution" role="status">
              <p>{HEART_RATE_SILENCE_WARNING}</p>
            </div>
          ) : null}

          <p className="kicker" id="ramp-speed-label">
            Target speed
          </p>
          <p className="ramp-speed nums" aria-labelledby="ramp-speed-label">
            {formatMph(current.actualMph)}
          </p>
          <p className="ramp-pace nums">{formatPace(current.actualMph)}</p>
          {current.actualMph !== current.targetMph ? (
            <p className="hint">Plan was {formatSpeedPace(current.targetMph)}. Recording {formatMph(current.actualMph)}.</p>
          ) : null}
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
                  className={`ring-value${headsUp ? ' heads-up' : ''}`}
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
              <p className="kicker">{current.isLeadIn ? 'Warm-up' : 'Ramp'}</p>
              <p className="ramp-step-name">{stepProgressLabel(current, counts.ramp)}</p>
              <p className="hint">
                Elapsed <span className="nums">{formatElapsed(elapsed)}</span>
              </p>
            </div>
          </div>

          <div className={`next-step${headsUp ? ' heads-up' : ''}`} role="status">
            {nextPlanned ? (
              headsUp ? (
                <>
                  <p className="kicker">Get ready</p>
                  <p className="next-speed nums">{formatMph(nextPlanned.targetMph)}</p>
                  <p>
                    {formatPace(nextPlanned.targetMph)} in {Math.max(1, Math.ceil(remaining - 1e-9))}s
                  </p>
                </>
              ) : (
                <p>
                  Next: {formatMph(nextPlanned.targetMph)} ({formatPace(nextPlanned.targetMph)})
                </p>
              )
            ) : (
              <p>Last step. Finish and save when you are done.</p>
            )}
          </div>

          <div className="ramp-vitals">
            <p>
              <span className="kicker" id="ramp-hr-label">Heart rate</span>
              <strong ref={hrRef} className="nums" aria-labelledby="ramp-hr-label">{liveHr ?? '—'}</strong>
              <span className="unit">bpm</span>
            </p>
            <p>
              <span className="kicker" id="ramp-dfa-label">DFA a1</span>
              <strong className={`nums${dfa?.excluded ? ' is-excluded' : ''}`} aria-labelledby="ramp-dfa-label">
                {waiting ? '—' : alphaLabel}
              </strong>
              <span className="unit">{waiting ? 'after 2 min' : dfa?.excluded ? 'set aside' : 'short-term'}</span>
            </p>
          </div>

          <div className="ramp-primary-actions">
            <button
              type="button"
              className="primary ramp-next-step"
              onClick={() => advance((Date.now() - startedAtRef.current) / 1000, false)}
            >
              {nextPlanned ? 'Next step' : 'Finish ramp'}
            </button>
            <button type="button" className="ghost ramp-extend" onClick={extendMinute}>
              Extend +1m
            </button>
          </div>
          {contact === false ? (
            <p className="warn-inline" role="status">
              Strap contact isn’t detected. Wet the electrodes and snug the band.
            </p>
          ) : null}

          <p className="hint">
            Keep this page in the foreground.
            {wake.supported ? (wake.held ? ' Screen wake lock is on.' : '') : ' This browser cannot keep the screen awake.'}
          </p>
          <span className="visually-hidden" data-recorded-beats={recordedBeats}>
            {recordedBeats} beats recorded
          </span>
        </section>
      ) : null}

      {phase === 'recording' && current ? (
        <section className="card ramp-end-card" aria-labelledby="ramp-end-heading">
          <h2 id="ramp-end-heading">End session</h2>
          <p className="hint">
            Finish stays here, away from Next step. Recording keeps running until you confirm.
          </p>
          <button type="button" className="ghost danger ramp-finish" onClick={() => setConfirmingFinish(true)}>
            Finish & Save
          </button>
        </section>
      ) : null}

      {phase === 'recording' && confirmingFinish ? (
        <div className="ramp-finish-overlay" role="presentation">
          <section
            className="card ramp-finish-panel"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ramp-finish-heading"
          >
            <h2 id="ramp-finish-heading">Still recording</h2>
            <p>
              The timer and heart-rate recording have not stopped. Keep recording to go back with every beat saved.
            </p>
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
          <DfaAnalysis
            rr={draft.rawRr}
            beatTimesMs={draft.beatTimesMs}
            steps={draft.steps}
            durationSec={draft.durationSec}
          />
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
        <RampSetup
          protocol={protocol}
          plan={plan}
          linked={linked}
          notice={notice}
          saved={saved}
          error={error}
          onProtocol={applyProtocol}
          onPlan={setPlan}
          onStart={() => start(false)}
          onTimerOnly={() => start(true)}
          onPreview={preview}
        />
      ) : null}
    </div>
  )
}

function RampSetup({
  protocol,
  plan,
  linked,
  notice,
  saved,
  error,
  onProtocol,
  onPlan,
  onStart,
  onTimerOnly,
  onPreview,
}: {
  protocol: RampProtocol
  plan: PlannedRampStep[]
  linked: boolean
  notice: string | null
  saved: boolean
  error: string | null
  onProtocol: (protocol: RampProtocol) => void
  onPlan: (plan: PlannedRampStep[]) => void
  onStart: () => void
  onTimerOnly: () => void
  onPreview: () => void
}) {
  const counts = useMemo(() => plannedStepCount(plan), [plan])

  function setMode(mode: RampProtocolMode) {
    onProtocol({ ...protocol, mode })
  }

  function editMph(index: number, mph: number) {
    onPlan(plan.map((step, i) => (i === index ? { ...step, targetMph: roundMph(mph) } : step)))
  }

  return (
    <section className="card" aria-labelledby="ramp-setup-heading">
      <h2 id="ramp-setup-heading">Ramp test</h2>
      <ThresholdGuide />
      <p className="hint">
        Set the treadmill to the speed on screen. The coach counts down each step and shows the next speed so you can
        tap it in before the timer hits zero.
      </p>

      <p className="kicker block" id="ramp-mode-label">Protocol</p>
      <div className="segmented" role="radiogroup" aria-labelledby="ramp-mode-label">
        <label className={protocol.mode === 'default' ? 'on' : ''}>
          <input
            type="radio"
            name="ramp-mode"
            checked={protocol.mode === 'default'}
            onChange={() => setMode('default')}
          />
          <span>Default 10s-pace ladder</span>
        </label>
        <label className={protocol.mode === 'custom' ? 'on' : ''}>
          <input
            type="radio"
            name="ramp-mode"
            checked={protocol.mode === 'custom'}
            onChange={() => setMode('custom')}
          />
          <span>Custom constant increment</span>
        </label>
      </div>

      <p className="kicker block" id="lead-in-label">Lead-in</p>
      <div className="segmented" role="radiogroup" aria-labelledby="lead-in-label">
        {LEAD_IN_MINUTES.map((minutes) => (
          <label key={minutes} className={protocol.leadInMin === minutes ? 'on' : ''}>
            <input
              type="radio"
              name="lead-in"
              checked={protocol.leadInMin === minutes}
              onChange={() => onProtocol({ ...protocol, leadInMin: minutes })}
            />
            <span>{minutes === 0 ? 'Off' : `${minutes} min`}</span>
          </label>
        ))}
      </div>
      <label className="field">
        Lead-in speed
        <MphField value={protocol.leadInMph} onChange={(leadInMph) => onProtocol({ ...protocol, leadInMph })} />
      </label>

      <p className="kicker block" id="step-length-label">Ramp steps</p>
      <div className="segmented" role="radiogroup" aria-labelledby="step-length-label">
        {STEP_MINUTES.map((minutes) => (
          <label key={minutes} className={protocol.stepMin === minutes ? 'on' : ''}>
            <input
              type="radio"
              name="step-length"
              checked={protocol.stepMin === minutes}
              onChange={() => onProtocol({ ...protocol, stepMin: minutes })}
            />
            <span>{minutes} min</span>
          </label>
        ))}
      </div>

      {protocol.mode === 'custom' ? (
        <div className="custom-grid">
          <label className="field">
            Start speed
            <MphField value={protocol.startMph} onChange={(startMph) => onProtocol({ ...protocol, startMph })} />
          </label>
          <p className="kicker block" id="increment-label">Step increment</p>
          <div className="segmented" role="radiogroup" aria-labelledby="increment-label">
            {CUSTOM_INCREMENTS_MPH.map((increment) => (
              <label key={increment} className={protocol.incrementMph === increment ? 'on' : ''}>
                <input
                  type="radio"
                  name="increment"
                  checked={protocol.incrementMph === increment}
                  onChange={() => onProtocol({ ...protocol, incrementMph: increment })}
                />
                <span>{increment.toFixed(1)} mph</span>
              </label>
            ))}
          </div>
          <label className="field">
            Number of steps
            <input
              type="number"
              min={1}
              max={20}
              value={protocol.stepCount}
              onChange={(event) => onProtocol({ ...protocol, stepCount: Number(event.target.value) })}
            />
          </label>
        </div>
      ) : (
        <p className="hint">
          Default ladder starts at 8.0 mph (7:30/mi) and hits 9.5, 9.7, 10.0, and 10.3 mph — about 6:20, 6:10, 6:00, and
          5:50 per mile.
        </p>
      )}

      <p className="kicker block">
        Planned steps · {counts.leadIn ? 'lead-in + ' : ''}
        {counts.ramp} ramp
      </p>
      <ol className="plan-list">
        {plan.map((step, index) => (
          <li key={`${step.label}-${index}`}>
            <span>
              <strong>{step.label}</strong>
              <small>
                {formatCountdown(step.durationSec)} · {formatPace(step.targetMph)}
              </small>
            </span>
            <span className="plan-speed">
              <button type="button" className="ghost tiny" onClick={() => editMph(index, step.targetMph - 0.1)} aria-label={`Lower ${step.label} speed`}>
                −
              </button>
              <span className="nums">{formatMph(step.targetMph)}</span>
              <button type="button" className="ghost tiny" onClick={() => editMph(index, step.targetMph + 0.1)} aria-label={`Raise ${step.label} speed`}>
                +
              </button>
            </span>
          </li>
        ))}
      </ol>

      <div className="actions">
        <button type="button" className="primary" onClick={onStart} disabled={!linked}>
          Start ramp
        </button>
        <button type="button" className="ghost" onClick={onTimerOnly}>
          Start timer only
        </button>
        <button type="button" className="ghost" onClick={onPreview}>
          Preview a demo ramp
        </button>
      </div>
      {!linked ? (
        <p className="hint">
          Connect a strap, or simulate one, to record heart rate. Timer only still runs the speed coach. Heart rate and
          RR stay blank unless you pair a strap or match a Garmin FIT later.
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
  )
}

function MphField({ value, onChange }: { value: number; onChange: (mph: number) => void }) {
  return (
    <span className="mph-field">
      <button type="button" className="ghost tiny" onClick={() => onChange(value - 0.1)} aria-label="Decrease speed by 0.1 mph">
        −
      </button>
      <span className="nums">{formatMph(value)}</span>
      <button type="button" className="ghost tiny" onClick={() => onChange(value + 0.1)} aria-label="Increase speed by 0.1 mph">
        +
      </button>
    </span>
  )
}
