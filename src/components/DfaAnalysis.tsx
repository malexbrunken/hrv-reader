import { useId, useMemo } from 'react'
import { fmt, formatElapsed } from '../format'
import { getDfaAnalysis, type ThresholdHit, type ThresholdMethod } from '../hrv/dfa'
import type { SessionStep } from '../model'
import { estimateRampThresholds, summarizeRampSteps } from '../ramp/analysis'
import { formatPace } from '../ramp/speed'
import { DfaChart } from './DfaChart'

export function ThresholdGuide() {
  return (
    <div className="guide">
      <p>
        DFA a1 near <strong>0.75</strong> lines up with the aerobic threshold (LT1). Near <strong>0.5</strong> is used for
        the anaerobic threshold (LT2). The LT2 estimate is less reliable.
      </p>
      <p>
        Hold the treadmill speed the coach shows, 3–5 minutes a step, from easy to hard. Wet the strap and wear it snug.
        Repeat the test on another day; the heart rates and speeds should land in a similar place.
      </p>
    </div>
  )
}

export function DfaAnalysis({
  rr,
  beatTimesMs,
  steps,
  durationSec,
}: {
  rr: number[]
  beatTimesMs?: number[]
  steps?: SessionStep[]
  durationSec?: number
}) {
  const headingId = useId()
  const analysis = useMemo(() => getDfaAnalysis(rr, beatTimesMs), [rr, beatTimesMs])
  const duration = durationSec ?? analysis.durationSec
  const rows = useMemo(
    () => summarizeRampSteps(rr, beatTimesMs, steps, duration, analysis.windows),
    [rr, beatTimesMs, steps, duration, analysis.windows],
  )
  const ramp = useMemo(
    () => estimateRampThresholds(rr, beatTimesMs, steps, duration),
    [rr, beatTimesMs, steps, duration],
  )
  const used = analysis.windows.filter((window) => !window.excluded).length
  const showSpeeds = rows.some((row) => row.actualMph != null || row.targetMph != null)
  const guided = (steps?.length ?? 0) > 0
  const lt1Hit = guided ? ramp.lt1 : analysis.lt1
  const lt2Hit = guided ? ramp.lt2 : analysis.lt2
  const invertedHr = lt1Hit.hr != null && lt2Hit.hr != null && lt1Hit.hr >= lt2Hit.hr
  const shownLt1 = invertedHr ? { hr: null, method: null, reached: false } : lt1Hit
  const shownLt2 = invertedHr ? { hr: null, method: null, reached: false } : lt2Hit

  return (
    <section className="analysis" aria-labelledby={headingId}>
      <h3 id={headingId}>Threshold estimates</h3>
      {analysis.windows.length === 0 ? (
        <p className="hint">
          {rr.length === 0
            ? 'No RR intervals were recorded. The step log still lists the treadmill speeds from this ramp.'
            : 'About two minutes of RR intervals are needed before DFA a1 can be calculated.'}
        </p>
      ) : (
        <>
          <div className="metrics threshold-metrics">
            <ThresholdCard
              label="Aerobic threshold (LT1)"
              hit={shownLt1}
              speed={ramp.lt1Speed.label}
              detail="DFA a1 = 0.75"
            />
            <ThresholdCard
              label="Anaerobic threshold (LT2)"
              hit={shownLt2}
              speed={ramp.lt2Speed.label}
              detail="DFA a1 = 0.5. Less reliable than LT1."
            />
          </div>
          <p className={analysis.confidence === 'ok' && !ramp.speedNote && !invertedHr ? 'hint' : 'warn-inline'} role="status">
            {analysis.note}
            {ramp.usedLeadInFilter ? ' Lead-in windows are left out of the speed fit.' : ''}
            {ramp.speedNote ? ` ${ramp.speedNote}` : ''}
            {invertedHr ? ' LT1 heart rate was not below LT2, so the heart-rate estimates are uncertain.' : ''}
          </p>
          <p className="hint">
            {used} of {analysis.windows.length} windows used. A window is set aside when more than 5% of its beats were
            corrected, or when the exponent could not be fitted.
          </p>
          <DfaChart windows={analysis.windows} steps={steps} durationSec={duration} />
        </>
      )}
      {rows.length > 0 ? (
        <div className="step-table-wrap">
          <h3>Step by step</h3>
          <table className="step-table">
            <thead>
              <tr>
                <th>Step</th>
                <th>Speed</th>
                <th>Duration</th>
                <th>HR</th>
                <th>α1</th>
                <th>Artifact</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.label}-${row.startElapsedSec}`}>
                  <td className="step-name">{row.label}</td>
                  <td className="nums">
                    {showSpeeds ? (
                      <>
                        <span className="speed-main">{(row.actualMph ?? row.targetMph)?.toFixed(1)} mph</span>
                        <small>{formatPace(row.actualMph ?? row.targetMph)}</small>
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="nums">{formatElapsed(row.durationSec)}</td>
                  <td className="nums">{row.avgHr == null ? '—' : fmt(row.avgHr, 0)}</td>
                  <td className="nums">{fmt(row.avgAlpha, 2)}</td>
                  <td className="nums">{row.artifactPct == null ? '—' : `${row.artifactPct.toFixed(1)}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <ThresholdGuide />
    </section>
  )
}

function ThresholdCard({
  label,
  hit,
  speed,
  detail,
}: {
  label: string
  hit: ThresholdHit
  speed: string
  detail: string
}) {
  return (
    <div className="metric">
      <p className="metric-label">{label}</p>
      <p className="metric-value nums">{hit.hr == null ? '—' : `${fmt(hit.hr, 0)} bpm`}</p>
      {speed !== '—' ? <p className="metric-speed nums">{speed}</p> : null}
      <p className="hint">
        {detail}
        {hit.reached ? ` ${methodLabel(hit.method)}` : ''}
      </p>
    </div>
  )
}

function methodLabel(method: ThresholdMethod | null): string {
  if (method === 'regression') return 'From the line of DFA a1 against heart rate.'
  if (method === 'crossing') return 'From the first time the trace crossed that line.'
  return ''
}
