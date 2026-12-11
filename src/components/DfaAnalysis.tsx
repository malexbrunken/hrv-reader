import { useId, useMemo } from 'react'
import { fmt } from '../format'
import { getDfaAnalysis, type ThresholdHit, type ThresholdMethod } from '../hrv/dfa'
import type { SessionStep } from '../model'
import { DfaChart } from './DfaChart'

export function ThresholdGuide() {
  return (
    <div className="guide">
      <p>
        DFA a1 near <strong>0.75</strong> lines up with the aerobic threshold (LT1). Near <strong>0.5</strong> is used for
        the anaerobic threshold (LT2). The LT2 estimate is less reliable.
      </p>
      <p>
        Warm up thoroughly, then hold steady steps of 3–5 minutes from very easy to hard. Wet the strap and wear it
        snug. Repeat the test on another day; the heart rates should land in a similar place.
      </p>
    </div>
  )
}

export function DfaAnalysis({
  rr,
  beatTimesMs,
  steps,
}: {
  rr: number[]
  beatTimesMs?: number[]
  steps?: SessionStep[]
}) {
  const headingId = useId()
  const analysis = useMemo(() => getDfaAnalysis(rr, beatTimesMs), [rr, beatTimesMs])
  const used = analysis.windows.filter((window) => !window.excluded).length

  return (
    <section className="analysis" aria-labelledby={headingId}>
      <h3 id={headingId}>Threshold estimates</h3>
      {analysis.windows.length === 0 ? (
        <p className="hint">About two minutes of RR intervals are needed before DFA a1 can be calculated.</p>
      ) : (
        <>
          <div className="metrics threshold-metrics">
            <ThresholdCard
              label="Aerobic threshold (LT1)"
              hit={analysis.lt1}
              detail="DFA a1 = 0.75"
            />
            <ThresholdCard
              label="Anaerobic threshold (LT2)"
              hit={analysis.lt2}
              detail="DFA a1 = 0.5. Less reliable than LT1."
            />
          </div>
          <p className={analysis.confidence === 'ok' ? 'hint' : 'warn-inline'} role="status">
            {analysis.note}
          </p>
          <p className="hint">
            {used} of {analysis.windows.length} windows used. A window is set aside when more than 5% of its beats were
            corrected, or when the exponent could not be fitted.
          </p>
          <DfaChart windows={analysis.windows} steps={steps} />
        </>
      )}
      <ThresholdGuide />
    </section>
  )
}

function ThresholdCard({ label, hit, detail }: { label: string; hit: ThresholdHit; detail: string }) {
  return (
    <div className="metric">
      <p className="metric-label">{label}</p>
      <p className="metric-value nums">{hit.hr == null ? '—' : `${fmt(hit.hr, 0)} bpm`}</p>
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
