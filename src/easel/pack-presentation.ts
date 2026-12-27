import { monthLabel } from './months'
import { usDate } from './date-format'
import { formatHundredths, formatMoney } from './units'
import type { Data } from './types'

/** Older packs captured both amounts but no separate forecast difference. */
export function keptDifference(row: Data): number | null {
 if (row.priorForecast == null) return null
 return row.forecastVariance === undefined ? row.actual - row.priorForecast : row.forecastVariance
}

/** A kept revision covers one close. Never infer it from the working revision. */
export function keptBasis(body: Data): string {
 const saved = body.keptForecasts?.map((k: Data | null, i: number) =>
  `${k?.month ?? body.months?.[i] ?? body.month} · ${k?.revision == null ? 'revision unavailable' : `revision ${k.revision}`}`)
 return saved?.length ? saved.join(' / ') : 'Revision unavailable in this snapshot'
}

export const forecastCutoff = (forecast: Data) => forecast.actualsThroughDate
 ? `${forecast.actualsThroughDate} (period ${forecast.actualsThrough})` : monthLabel(forecast.actualsThrough)

export const forecastNote = 'This pack shows the working forecast at publication, including closed actuals. Compare with the forecast kept before close. Each month has its own kept revision, so a rescheduled expense can appear in two revisions.'

/** Format captured dates without changing the evidence stored in the snapshot. */
export function packDate(body: Data, value?: string | null): string {
 if (!value) return '—'
 const timestamp = value.includes('T'), date = new Date(timestamp ? value : `${value}T00:00:00Z`)
 if (!Number.isFinite(date.getTime())) return value
 if (!timestamp) return usDate(value, body.presentation?.dateFormat)
 const timeZone = body.presentation?.timeZone ?? 'UTC'
 const parts = new Intl.DateTimeFormat('en', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).formatToParts(date)
 const part = (type: string) => parts.find(p => p.type === type)!.value
 const day = usDate(`${part('year')}-${part('month')}-${part('day')}`, body.presentation?.dateFormat)
 const time = new Intl.DateTimeFormat(body.presentation?.locale ?? 'en-AU', { hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone }).format(date)
 return `${day} at ${time}`
}

export const packChartMonth = (month: string) => monthLabel(month).replace(/ (\d{2})(\d{2})$/, ' $2')

export function packKpiValue(value: number | null | undefined, unit: string, currency: string, unavailable = '—'): string {
 if (value == null) return unavailable
 if (unit === 'months') return `${formatHundredths(value)} months`
 return unit === 'count' ? String(value) : formatMoney(value, currency)
}
