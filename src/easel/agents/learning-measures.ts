// AGENT-004 measures. Each measure is one assumption the company's own history
// can contradict, a value measured from reviewed history, and a pure
// revision of a kept forecast's inputs. Easel calls no model: every figure is
// integer arithmetic over rows people reviewed.
import { addDays } from '../calendar-time'
import { datePeriod } from '../fiscal-calendar'
import type { Calculation } from '../engine'
import type { Data } from '../types'
import { daysBetween } from './deal-outcomes'
import { mulDiv } from '../units'
import { contractPeriod } from '../contract-revenue'
import { addMonths } from '../months'

type OffsetKey = 'close-slippage' | 'hire-slippage' | 'collection-lag' | `stage-probability:${string}`
type ChurnKey = `customer-churn:${string}`
export type MeasureKey = OffsetKey | ChurnKey
const MEASURES: { key: OffsetKey; label: string; unit: string }[] = [
 { key: 'close-slippage', label: 'Deal close-date slippage', unit: 'days' },
 { key: 'hire-slippage', label: 'Hire start-date slippage', unit: 'days' },
 { key: 'collection-lag', label: 'Collection lag beyond planned DSO', unit: 'days' },
]
/** A mean needs this many reviewed observations; fewer is noise, never a suggestion. */
export const MIN_SAMPLES = 3
/** Backtests use the last six to twelve kept forecasts. */
export const MIN_KEPT = 6, MAX_KEPT = 12

/** Mean rounded half away from zero, in whole days. */
export const meanDays = (values: number[]) => {
 const n = values.length, sum = values.reduce((a, b) => a + b, 0)
 return Math.sign(sum) * Math.floor((2 * Math.abs(sum) + n) / (2 * n))
}
const medianDays = (values: number[]) => { const v = [...values].sort((a, b) => a - b), m = v.length >> 1; return v.length % 2 ? v[m] : meanDays([v[m - 1], v[m]]) }
const spread = (values: number[]) => ({ samples: values.length, meanDays: meanDays(values), medianDays: medianDays(values), minDays: Math.min(...values), maxDays: Math.max(...values) })

type OffsetMeasure = { key: OffsetKey; samples: number; meanDays: number; medianDays: number; minDays: number; maxDays: number; evidence: string }
type BillingMonth = { month: string; openingCustomers: number; churnedCustomers: number; amountCents: number; digest: string }
export type ChurnMeasure = {
 key: ChurnKey; samples: number; rateBps: number; evidence: string
 billing: { originId: string; name: string; line: string; department: string; currency: string; entity: string | null; months: BillingMonth[] }
}
export type Observed = OffsetMeasure | ChurnMeasure
export const measuredValue = (o: Observed) => 'rateBps' in o ? o.rateBps : o.meanDays

export function customerChurn(drivers: Data[], actualsThrough: string, currency: string, entity: string | null): ChurnMeasure[] {
 const measures: ChurnMeasure[] = []
 for (const driver of drivers) {
  if (driver.kind !== 'customers') continue
  const months: BillingMonth[] = []
  for (const [month, row] of Object.entries<Data>(driver.billingActuals ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
   if (month > actualsThrough || row.currency !== currency || (row.entity ?? null) !== entity ||
       !Number.isSafeInteger(row.openingCustomers) || row.openingCustomers < 0 ||
       !Number.isSafeInteger(row.churnedCustomers) || row.churnedCustomers < 0 || row.churnedCustomers > row.openingCustomers) continue
   months.push({ month, openingCustomers: row.openingCustomers, churnedCustomers: row.churnedCustomers, amountCents: row.amountCents, digest: row.digest })
  }
  const opening = months.reduce((n, row) => n + row.openingCustomers, 0)
  if (!opening) continue
  const churned = months.reduce((n, row) => n + row.churnedCustomers, 0)
  const samples = months.filter(row => row.openingCustomers > 0).length
  measures.push({
   key: `customer-churn:${driver.originId}`, samples, rateBps: mulDiv(churned, 10000, opening),
   evidence: `${churned} customer losses across ${opening} opening customers summed over ${samples} reviewed closed Stripe Billing months`,
   billing: { originId: driver.originId, name: driver.name, line: driver.line, department: driver.department, currency, entity, months },
  })
 }
 return measures
}

export function stageProbabilities(outcomes:Data[]):Observed[]{
 const groups=new Map<string,Data[]>()
 for(const row of outcomes){const key=`stage-probability:${row.provider}:${encodeURIComponent(row.stage)}`;groups.set(key,[...(groups.get(key)??[]),row])}
 return [...groups].map(([key,rows])=>({key:key as OffsetKey,...spread(rows.map(r=>r.outcomeBps-r.probabilityBps)),evidence:`${rows.length} reviewed ${rows[0].provider} closed deals from ${rows[0].stageName}: actual won/lost outcomes minus the probability captured while open; deal IDs ${rows.map(r=>r.deal).join(', ')}`}))
}
export function measureMeta(o: Observed) {
 if ('rateBps' in o) return { key: o.key, label: `Customer churn · ${o.billing.name}`, unit: 'basis points' }
 const { key } = o
 return MEASURES.find(m=>m.key===key) ?? {key,label:`Stage probability ${decodeURIComponent(key.split(':').slice(2).join(':'))}`,unit:'basis points'}
}

export function closeSlippage(deals: Data[]): OffsetMeasure | null {
 const days = deals.map(d => daysBetween(d.plannedClose, d.actualClose))
 return days.length ? { key: 'close-slippage', ...spread(days), evidence: `${days.length} reviewed deals: expected close date against actual close date` } : null
}

export function hireSlippage(history: Data[]): OffsetMeasure | null {
 const seen = new Map<string, number>()
 for (const h of history) if (h.slippageDays !== null && h.slippageDays !== undefined) seen.set(`${h.employeeId}|${h.plannedStartDate}|${h.actualStartDate}`, h.slippageDays)
 const days = [...seen.values()]
 return days.length ? { key: 'hire-slippage', ...spread(days), evidence: `${days.length} accepted roster hires: planned start date against actual start date` } : null
}

/** Observed days from invoice to payment, less the DSO the linked contract planned. */
export function collectionLag(deals: Data[], contracts: Data[]): OffsetMeasure | null {
 const dso = new Map(contracts.filter(c => c.kind === 'contract').map(c => [c.originId, c.dsoDays as number]))
 const days = deals.filter(d => d.contract && d.invoiceDate && d.paidDate && dso.has(d.contract)).map(d => daysBetween(d.invoiceDate, d.paidDate) - dso.get(d.contract)!)
 return days.length ? { key: 'collection-lag', ...spread(days), evidence: `${days.length} paid invoices linked to contracts: observed days to payment against each contract's planned DSO` } : null
}

export type Change = { kind: 'revenue' | 'position'; originId: string; name: string; field: string; from: string | number; to: string | number }
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))

/** Timing revisions move unstarted inputs. A churn revision starts in the first open month. */
export function revise(key: MeasureKey, value: number, inputs: Data, workspace: Data, firstOpen: string): { inputs: Data; changes: Change[] } {
 const changes: Change[] = []
 const revised = { ...inputs }
 if (key.startsWith('customer-churn:')) {
  const through = addMonths(firstOpen, -1), end = addMonths(workspace.planStart, workspace.horizon - 1)
  revised.revenue = (inputs.revenue ?? []).map((r: Data) => {
   if (r.kind !== 'customers' || key !== `customer-churn:${r.originId}` || r.churnBps === value) return r
   let open = r.start > firstOpen ? r.start : firstOpen
   while (open <= end && r.billingActuals?.[open]) open = addMonths(open, 1)
   if (open > end) return r
   const history = r.churnHistory ?? []
   const churnHistory = r.start < firstOpen && !history.some((row: Data) => row.through === through)
    ? [...history, { through, rateBps: r.churnBps }] : history
   changes.push({ kind: 'revenue', originId: r.originId, name: r.name, field: 'churnBps', from: r.churnBps, to: value })
   return { ...r, churnBps: value, churnHistory }
  })
  return { inputs: revised, changes }
 }
 const days = value
 if(key.startsWith('stage-probability:'))revised.revenue=(inputs.revenue??[]).map((r:Data)=>{
  if(!r.pipeline || r.pipeline.closed || r.start<firstOpen || `stage-probability:${r.pipeline.provider}:${encodeURIComponent(r.pipeline.stage)}`!==key)return r
  const probabilityBps=clamp(r.pipeline.probabilityBps+days,0,10000)
  if(probabilityBps===r.pipeline.probabilityBps)return r
  changes.push({kind:'revenue',originId:r.originId,name:r.name,field:'stage probability basis points',from:r.pipeline.probabilityBps,to:probabilityBps})
  return {...r,contractValueCents:mulDiv(r.pipeline.sourceAmountCents,probabilityBps,10000),pipeline:{...r.pipeline,probabilityBps,mode:'override',learningBasis:key,assumptionVersion:`${r.pipeline.assumptionVersion}:learned:${days}`}}
 })
 if (key === 'close-slippage') revised.revenue = (inputs.revenue ?? []).map((r: Data) => {
  if (r.kind !== 'contract' || r.start < firstOpen) return r
  const startDate = addDays(r.startDate, days), start = contractPeriod(r,startDate,workspace as any)
  changes.push({ kind: 'revenue', originId: r.originId, name: r.name, field: 'startDate', from: r.startDate, to: startDate })
  return { ...r, startDate, start,...(r.pipeline?{pipeline:{...r.pipeline,fiscalPeriod:r.pipeline.fiscalPeriods?.find((p:Data)=>p.month===start)??null,dateRevision:{from:r.startDate,days,to:startDate}}}:{}) }
 })
 if (key === 'hire-slippage') revised.position = (inputs.position ?? []).map((p: Data) => {
  if (p.start < firstOpen) return p
  const from = p.plannedStartDate || `${p.start}-01`, plannedStartDate = addDays(from, days), start = datePeriod(workspace as any, plannedStartDate)
  changes.push({ kind: 'position', originId: p.originId, name: p.title, field: 'start', from: p.start, to: start })
  return { ...p, start, ...(p.plannedStartDate ? { plannedStartDate } : {}), ...(p.end && p.end < start ? { end: start } : {}) }
 })
 if (key === 'collection-lag') revised.revenue = (inputs.revenue ?? []).map((r: Data) => {
  if (r.kind !== 'contract' || r.start < firstOpen) return r
  const dsoDays = clamp(r.dsoDays + days, 0, 365)
  if (dsoDays === r.dsoDays) return r
  changes.push({ kind: 'revenue', originId: r.originId, name: r.name, field: 'dsoDays', from: r.dsoDays, to: dsoDays })
  return { ...r, dsoDays }
 })
 return { inputs: revised, changes }
}

/** Per-contract forecast collections by month, for the collection-lag backtest. */
export const collectionsByMonth = (calc: Calculation, contracts: Set<string>) => {
 const out = new Map<string, number>()
 for (const r of calc.contracts?.rows ?? []) if (contracts.has(r.originId) && r.collections) out.set(r.month, (out.get(r.month) ?? 0) + r.collections)
 return out
}
