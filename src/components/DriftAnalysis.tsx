import { useMemo } from 'react'
import { computeDriftMetrics, driftVerdictCopy, formatDriftPct, hrFromRr } from '../drift/analysis'
import { fmt, formatElapsed } from '../format'
import type { Session } from '../model'
import { formatSpeedPace } from '../ramp/speed'
import { DriftChart } from './DriftChart'

export function sessionDriftAnalysis(session: Session) {
  const hr = session.hrTrace && session.hrTrace.length > 0 ? session.hrTrace : hrFromRr(session.rawRr, session.beatTimesMs)
  return computeDriftMetrics({
    hr,
    rr: session.rawRr,
    beatTimesMs: session.beatTimesMs,
    speed: session.speedTrace,
    warmupSec: session.drift?.warmupSec ?? session.driftAnalysis?.warmupSec ?? 0,
    testDurationSec: session.drift?.testDurationSec ?? session.driftAnalysis?.testDurationSec ?? session.durationSec,
    durationSec: session.durationSec,
    targetMph: session.drift?.targetMph ?? session.driftAnalysis?.targetMph ?? null,
    speedStayedConstant: session.driftAnalysis?.speedStayedConstant,
  })
}

export function DriftAnalysisCard({ session }: { session: Session }) {
  const analysis = useMemo(() => sessionDriftAnalysis(session), [session])
  const copy = driftVerdictCopy(analysis.verdict, analysis.firstHalfAvgHr, analysis.secondHalfAvgHr)
  const hr = session.hrTrace && session.hrTrace.length > 0 ? session.hrTrace : hrFromRr(session.rawRr, session.beatTimesMs)
  const driftClass =
    analysis.verdict === 'below' ? 'drift-ok' : analysis.verdict === 'ceiling' ? 'drift-mid' : analysis.verdict === 'above' ? 'drift-high' : ''

  return (
    <section className="analysis" aria-labelledby={`drift-${session.id}`}>
      <h3 id={`drift-${session.id}`}>Aerobic drift</h3>
      <div className={`metric feature ${driftClass}`}>
        <p className="metric-label">LT1 verdict</p>
        <p className="metric-value">{copy.title}</p>
        <p className="hint">{copy.detail}</p>
      </div>
      <div className="metrics threshold-metrics">
        <Metric label="HR drift" value={formatDriftPct(analysis.hrDriftPct)} hint={analysis.hrDriftBpm == null ? undefined : `${fmt(analysis.hrDriftBpm, 1)} bpm`} />
        <Metric label="1st half avg HR" value={analysis.firstHalfAvgHr == null ? '—' : `${fmt(analysis.firstHalfAvgHr, 0)} bpm`} />
        <Metric label="2nd half avg HR" value={analysis.secondHalfAvgHr == null ? '—' : `${fmt(analysis.secondHalfAvgHr, 0)} bpm`} />
        <Metric
          label="Target speed"
          value={analysis.targetMph == null ? '—' : formatSpeedPace(analysis.targetMph)}
        />
        <Metric label="Warmup" value={formatElapsed(analysis.warmupSec)} />
        <Metric label="Test block" value={formatElapsed(analysis.testDurationSec)} />
        {analysis.paHrDecouplingPct != null ? (
          <Metric
            label="Pa:Hr decoupling"
            value={formatDriftPct(analysis.paHrDecouplingPct)}
            hint="Pace-to-HR. Garmin treadmill speed may be uncalibrated."
          />
        ) : null}
        {analysis.firstHalfRmssd != null || analysis.secondHalfRmssd != null ? (
          <>
            <Metric label="1st half RMSSD" value={analysis.firstHalfRmssd == null ? '—' : `${fmt(analysis.firstHalfRmssd, 1)} ms`} />
            <Metric label="2nd half RMSSD" value={analysis.secondHalfRmssd == null ? '—' : `${fmt(analysis.secondHalfRmssd, 1)} ms`} />
          </>
        ) : null}
      </div>
      {analysis.incomplete ? (
        <p className="warn-inline" role="status">
          This test block is short or missing heart rate in one half, so the LT1 verdict is withheld.
        </p>
      ) : null}
      <p className="hint">
        {analysis.hasSpeed
          ? analysis.speedStayedConstant
            ? 'Recorded speed stayed nearly constant.'
            : 'Recorded speed varied during the test.'
          : 'No speed trace was recorded.'}
        {analysis.hasSpeed ? ' Pa:Hr uses the speed trace; Garmin treadmill speed may be uncalibrated.' : ''}
      </p>
      <DriftChart hr={hr} analysis={analysis} durationSec={session.durationSec} />
    </section>
  )
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="metric">
      <p className="metric-label">{label}</p>
      <p className="metric-value nums">{value}</p>
      {hint ? <p className="hint">{hint}</p> : null}
    </div>
  )
}
