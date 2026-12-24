import { useState, type PointerEvent } from 'react'
import type { DfaWindow } from '../hrv/dfa'
import { LT1_ALPHA, LT2_ALPHA } from '../hrv/dfa'
import { fmt, formatElapsed } from '../format'
import type { SessionStep } from '../model'
import { normalizeRampSteps, speedAtTime } from '../ramp/analysis'
import { formatSpeedPace } from '../ramp/speed'

const WIDTH = 720
const HEIGHT = 320
const MARGIN = { left: 46, right: 46, top: 22, bottom: 36 }

export function DfaChart({
  windows,
  steps,
  durationSec,
}: {
  windows: DfaWindow[]
  steps?: SessionStep[]
  durationSec?: number
}) {
  const [hover, setHover] = useState<DfaWindow | null>(null)
  const plotted = windows.filter((window) => window.alpha != null || window.hr != null)
  const rampSteps = normalizeRampSteps(steps, durationSec ?? plotted[plotted.length - 1]?.tSec ?? 0)
  if (plotted.length === 0) {
    return <p className="empty">A two-minute window will draw the trace.</p>
  }

  const plotW = WIDTH - MARGIN.left - MARGIN.right
  const plotH = HEIGHT - MARGIN.top - MARGIN.bottom
  const times = plotted.map((window) => window.tSec)
  for (const step of rampSteps) times.push(step.startElapsedSec)
  const tMin = Math.min(...times)
  const tMax = Math.max(...times, tMin + 1)
  const alphas = plotted.flatMap((window) => (window.alpha == null ? [] : [window.alpha]))
  const hrs = plotted.flatMap((window) => (window.hr == null ? [] : [window.hr]))
  const alphaDomain = padded([...alphas, LT1_ALPHA, LT2_ALPHA], 0.4)
  const hrDomain = hrs.length > 0 ? padded(hrs, 20) : null

  const xOf = (t: number) => MARGIN.left + ((t - tMin) / (tMax - tMin)) * plotW
  const yAlpha = (value: number) => MARGIN.top + ((alphaDomain[1] - value) / (alphaDomain[1] - alphaDomain[0])) * plotH
  const yHr = (value: number) =>
    hrDomain == null ? MARGIN.top : MARGIN.top + ((hrDomain[1] - value) / (hrDomain[1] - hrDomain[0])) * plotH

  const alphaPaths = segments(plotted, (window) => {
    if (window.excluded || window.alpha == null) return null
    return { x: xOf(window.tSec), y: yAlpha(window.alpha) }
  })
  const hrPath = pathOf(
    plotted.flatMap((window) => {
      if (window.hr == null) return []
      return [{ x: xOf(window.tSec), y: yHr(window.hr) }]
    }),
  )
  const alphaTicks = [alphaDomain[0], (alphaDomain[0] + alphaDomain[1]) / 2, alphaDomain[1]]
  const hrTicks = hrDomain == null ? [] : [hrDomain[0], (hrDomain[0] + hrDomain[1]) / 2, hrDomain[1]]
  const xTicks = unique([tMin, (tMin + tMax) / 2, tMax])

  function onPointerMove(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width === 0) return
    const px = ((event.clientX - rect.left) / rect.width) * WIDTH
    let nearest = plotted[0]
    if (!nearest) return
    let best = Infinity
    for (const window of plotted) {
      const distance = Math.abs(xOf(window.tSec) - px)
      if (distance < best) {
        best = distance
        nearest = window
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
        aria-label="DFA a1 and heart rate across the recording. Dashed lines mark 0.75 and 0.5. Grey points are windows left out."
        onPointerMove={onPointerMove}
        onPointerLeave={() => setHover(null)}
      >
        {alphaTicks.map((tick) => (
          <g key={`a-${tick}`}>
            <line className="grid" x1={MARGIN.left} x2={WIDTH - MARGIN.right} y1={yAlpha(tick)} y2={yAlpha(tick)} />
            <text className="tick score-tick" x={MARGIN.left - 8} y={yAlpha(tick) + 4} textAnchor="end">
              {tick.toFixed(2)}
            </text>
          </g>
        ))}
        {hrTicks.map((tick) => (
          <text key={`h-${tick}`} className="tick hr-tick" x={WIDTH - MARGIN.right + 8} y={yHr(tick) + 4}>
            {Math.round(tick)}
          </text>
        ))}
        <line className="ref-line lt1" x1={MARGIN.left} x2={WIDTH - MARGIN.right} y1={yAlpha(LT1_ALPHA)} y2={yAlpha(LT1_ALPHA)} />
        <line className="ref-line" x1={MARGIN.left} x2={WIDTH - MARGIN.right} y1={yAlpha(LT2_ALPHA)} y2={yAlpha(LT2_ALPHA)} />
        <text className="tick score-tick" x={MARGIN.left + 4} y={yAlpha(LT1_ALPHA) - 4}>
          0.75 LT1
        </text>
        <text className="tick" x={MARGIN.left + 4} y={yAlpha(LT2_ALPHA) - 4}>
          0.5 LT2
        </text>
        {rampSteps.map((step, index) => (
          <g key={`${step.startElapsedSec}-${index}`}>
            <line className="step-line" x1={xOf(step.startElapsedSec)} x2={xOf(step.startElapsedSec)} y1={MARGIN.top} y2={HEIGHT - MARGIN.bottom} />
            <text className="tick" x={xOf(step.startElapsedSec) + 4} y={MARGIN.top + 10}>
              {step.actualMph != null ? step.actualMph.toFixed(1) : index + 1}
            </text>
          </g>
        ))}
        {hrPath ? <path className="line-hr" d={hrPath} /> : null}
        {alphaPaths.map((path, index) => (
          <path key={`${index}-${path.slice(0, 24)}`} className="line-alpha" d={path} />
        ))}
        {plotted.map((window) =>
          window.excluded && window.alpha != null ? (
            <circle key={`x-${window.tSec}`} className="point-excluded" cx={xOf(window.tSec)} cy={yAlpha(window.alpha)} r="3.2" />
          ) : null,
        )}
        {xTicks.map((tick) => (
          <text key={`t-${tick}`} className="tick" x={xOf(tick)} y={HEIGHT - 12} textAnchor="middle">
            {formatElapsed(tick)}
          </text>
        ))}
        <text className="tick score-tick" x={14} y={HEIGHT / 2} textAnchor="middle" transform={`rotate(-90 14 ${HEIGHT / 2})`}>
          DFA a1
        </text>
        <text className="tick hr-tick" x={WIDTH - 14} y={HEIGHT / 2} textAnchor="middle" transform={`rotate(90 ${WIDTH - 14} ${HEIGHT / 2})`}>
          bpm
        </text>
      </svg>
      <figcaption className="hint">
        {hover
          ? `${formatElapsed(hover.tSec)} · DFA a1 ${fmt(hover.alpha, 2)} · ${fmt(hover.hr, 0)} bpm · ${hover.artifactPct.toFixed(1)}% corrected${
              speedAtTime(rampSteps, hover.tSec) != null ? ` · ${formatSpeedPace(speedAtTime(rampSteps, hover.tSec))}` : ''
            }${hover.excluded ? ' · set aside' : ''}`
          : rampSteps.some((step) => step.actualMph != null)
            ? 'Green is DFA a1, red is heart rate. Step marks show treadmill mph. Drag across the trace for a window.'
            : 'Green is DFA a1, red is heart rate. Grey points were set aside. Drag across the trace for a window.'}
      </figcaption>
      <div className="legend" aria-hidden="true">
        <span>
          <i className="swatch" /> DFA a1
        </span>
        <span>
          <i className="swatch hr" /> Heart rate
        </span>
        <span>
          <i className="swatch ref" /> 0.75 and 0.5
        </span>
        <span>
          <i className="swatch excluded" /> Set aside
        </span>
      </div>
    </figure>
  )
}

function padded(values: number[], minSpan: number): [number, number] {
  const finite = values.filter((value) => Number.isFinite(value))
  if (finite.length === 0) return [0, minSpan]
  let min = Math.min(...finite)
  let max = Math.max(...finite)
  if (max - min < minSpan) {
    const mid = (min + max) / 2
    min = mid - minSpan / 2
    max = mid + minSpan / 2
  }
  const pad = (max - min) * 0.1
  return [min - pad, max + pad]
}

function unique(values: number[]): number[] {
  const seen = new Set<string>()
  const out: number[] = []
  for (const value of values) {
    const key = value.toFixed(3)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(value)
  }
  return out
}

function segments(windows: DfaWindow[], point: (window: DfaWindow) => { x: number; y: number } | null): string[] {
  const paths: string[] = []
  let current: { x: number; y: number }[] = []
  const flush = () => {
    const path = pathOf(current)
    if (path) paths.push(path)
    current = []
  }
  for (const window of windows) {
    const next = point(window)
    if (next == null) {
      flush()
      continue
    }
    current.push(next)
  }
  flush()
  return paths
}

function pathOf(points: { x: number; y: number }[]): string {
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`)
    .join(' ')
}
