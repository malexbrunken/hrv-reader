import { useState, type PointerEvent } from 'react'
import { fmt, formatElapsed } from '../format'
import type { DriftAnalysis, HrSample } from '../model'

const WIDTH = 720
const HEIGHT = 340
const MARGIN = { left: 52, right: 36, top: 22, bottom: 42 }

export function DriftChart({
  hr,
  analysis,
  durationSec,
}: {
  hr: HrSample[]
  analysis: DriftAnalysis
  durationSec: number
}) {
  const [hover, setHover] = useState<HrSample | null>(null)
  const plotted = hr.filter((sample) => sample.hr > 0)
  if (plotted.length === 0) {
    return <p className="empty">Heart rate over time will draw here once samples are recorded.</p>
  }

  const plotW = WIDTH - MARGIN.left - MARGIN.right
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom
  const tMax = Math.max(durationSec, plotted[plotted.length - 1]?.tSec ?? 1, 1)
  const hrs = plotted.map((sample) => sample.hr)
  if (analysis.firstHalfAvgHr != null) hrs.push(analysis.firstHalfAvgHr)
  if (analysis.secondHalfAvgHr != null) hrs.push(analysis.secondHalfAvgHr)
  const hrDomain = padded(hrs, 16)
  const xOf = (t: number) => MARGIN.left + (t / tMax) * plotW
  const yOf = (value: number) => MARGIN.top + ((hrDomain[1] - value) / (hrDomain[1] - hrDomain[0])) * plotH
  const path = plotted
    .map((sample, index) => `${index === 0 ? 'M' : 'L'}${xOf(sample.tSec).toFixed(1)} ${yOf(sample.hr).toFixed(1)}`)
    .join(' ')
  const warmupEnd = analysis.warmupSec
  const mid = analysis.warmupSec + analysis.testDurationSec / 2
  const testEnd = analysis.warmupSec + analysis.testDurationSec
  const ticks = [hrDomain[0], (hrDomain[0] + hrDomain[1]) / 2, hrDomain[1]]
  const xTicks = [0, tMax / 2, tMax]

  function onPointerMove(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width === 0) return
    const px = ((event.clientX - rect.left) / rect.width) * WIDTH
    let nearest = plotted[0]
    if (!nearest) return
    let best = Infinity
    for (const sample of plotted) {
      const distance = Math.abs(xOf(sample.tSec) - px)
      if (distance < best) {
        best = distance
        nearest = sample
      }
    }
    setHover(nearest ?? null)
  }

  return (
    <figure className="chart-block">
      <svg
        className="chart"
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label="Heart rate over time with warmup, first half, and second half shaded."
        onPointerMove={onPointerMove}
        onPointerLeave={() => setHover(null)}
      >
        {ticks.map((tick) => (
          <g key={`h-${tick}`}>
            <line className="grid" x1={MARGIN.left} x2={WIDTH - MARGIN.right} y1={yOf(tick)} y2={yOf(tick)} />
            <text className="tick hr-tick drift-tick" x={MARGIN.left - 8} y={yOf(tick) + 6} textAnchor="end">
              {Math.round(tick)}
            </text>
          </g>
        ))}
        {warmupEnd > 0 ? (
          <rect className="drift-band warmup" x={xOf(0)} y={MARGIN.top} width={Math.max(0, xOf(warmupEnd) - xOf(0))} height={plotH} />
        ) : null}
        <rect
          className="drift-band first"
          x={xOf(warmupEnd)}
          y={MARGIN.top}
          width={Math.max(0, xOf(mid) - xOf(warmupEnd))}
          height={plotH}
        />
        <rect
          className="drift-band second"
          x={xOf(mid)}
          y={MARGIN.top}
          width={Math.max(0, xOf(testEnd) - xOf(mid))}
          height={plotH}
        />
        {analysis.firstHalfAvgHr != null ? (
          <line
            className="ref-line lt1"
            x1={xOf(warmupEnd)}
            x2={xOf(mid)}
            y1={yOf(analysis.firstHalfAvgHr)}
            y2={yOf(analysis.firstHalfAvgHr)}
          />
        ) : null}
        {analysis.secondHalfAvgHr != null ? (
          <line
            className="ref-line"
            x1={xOf(mid)}
            x2={xOf(testEnd)}
            y1={yOf(analysis.secondHalfAvgHr)}
            y2={yOf(analysis.secondHalfAvgHr)}
          />
        ) : null}
        <path className="line-hr" d={path} />
        {xTicks.map((tick, index) => (
          <text
            key={`t-${tick}`}
            className="tick drift-tick"
            x={xOf(tick)}
            y={HEIGHT - 14}
            textAnchor={index === 0 ? 'start' : index === xTicks.length - 1 ? 'end' : 'middle'}
          >
            {formatElapsed(tick)}
          </text>
        ))}
      </svg>
      <figcaption className="hint">
        {hover
          ? `${formatElapsed(hover.tSec)} · ${fmt(hover.hr, 0)} bpm`
          : 'Shaded bands are warmup, first half, and second half. Dashed lines are each half’s average heart rate.'}
      </figcaption>
      <div className="legend" aria-hidden="true">
        <span>
          <i className="swatch hr" /> Heart rate
        </span>
        <span>
          <i className="swatch warmup" /> Warmup
        </span>
        <span>
          <i className="swatch first" /> First half
        </span>
        <span>
          <i className="swatch second" /> Second half
        </span>
      </div>
    </figure>
  )
}

function padded(values: number[], minSpan: number): [number, number] {
  const finite = values.filter((value) => Number.isFinite(value))
  if (finite.length === 0) return [80, 80 + minSpan]
  let min = Math.min(...finite)
  let max = Math.max(...finite)
  if (max - min < minSpan) {
    const mid = (min + max) / 2
    min = mid - minSpan / 2
    max = mid + minSpan / 2
  }
  const pad = (max - min) * 0.12
  return [min - pad, max + pad]
}
