import { bankCashAuthority, plaidCashSource } from './plaid-connection'
// FIN-007: a dated plan schedule, distinct from bank balances or open-item actuals.
import { canonicalJson, sha256 } from '../modules/import-kit/src/d1/index'
import { requireFinance, requirePayDetail } from './access'
import { workingCalculation } from './calculation'
import type { Context } from './context'
import type { ReadEstimatedPayroll } from './daily-cash'
import type { Calculation } from './engine'
import { boundEntity } from './entity-scope'
import { datePeriod, periodForKey, type CalendarWorkspace } from './fiscal-calendar'
import { requireEditable, workspace } from './model'
import { scopedReader } from './group-projections'
import { readPayrollSchedule } from './payroll-file'
import { bump } from './plan'
import { scenarioAccess } from './scenario-access'
import { scenarioView } from './views'
import { cents } from './units'
import { requireThat, text, type Data } from './types'
const day = 86400000
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * day).toISOString().slice(0, 10)
export function cashDate(value: unknown): string {
 requireThat(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number(value.slice(0, 4)) >= 1900 && Number(value.slice(0, 4)) <= 2200 && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && addDays(value, 0) === value, 'Use a valid cash date YYYY-MM-DD')
 return value
}
export type CashOverlay = { currency: string; asOf: string; digest: string; remove: {date:string;collections:number;payments:number}[]; add: {date:string;collections:number;payments:number}[] }
type PayrollSource = { rows: Awaited<ReturnType<typeof readPayrollSchedule>>['rows']; estimates: Parameters<ReadEstimatedPayroll>[0] }

export async function weeklyCash(c: Context, id: string, requested?: string, requestedBasis = 'plan', overlay?: CashOverlay) {
 requireThat(requestedBasis === 'plan' || requestedBasis === 'bank', 'Choose plan or bank cash basis')
 if (requestedBasis === 'bank') bankCashAuthority(c)
 return cashWindow(c, await scenarioView(c, id), requested, requestedBasis, overlay)
}

export async function weeklyPayrollCash(c: Context, id: string, input: Data) {
 requireFinance(c.x)
 requirePayDetail(c.x)
 const { token, agent, scheduler, sheetAddon } = c.x.actor
 requireThat(!token && !agent && !scheduler && !sheetAddon && !scopedReader(c.x), 'Use a native finance session with company-wide access for payroll schedules', 403)
 const scenario = scenarioAccess(c.s, c.x, id)
 requireEditable(c.s, c.x, scenario, null)
 requireThat(scenario.revision === input.revision, 'The scenario changed; review the payroll schedule again', 409)
 requireThat(input.format === undefined || input.format === 'xlsx', 'Choose a payroll preview or Excel export')
 const basis = input.basis ?? 'plan'
 requireThat(basis === 'plan' || basis === 'bank', 'Choose plan or bank cash basis')
 if (basis === 'bank') bankCashAuthority(c)
 const source = await readPayrollSchedule(input.csv)
 let estimates: PayrollSource['estimates'] = new Map()
 const calculation = await workingCalculation(c, id, undefined, rows => { estimates = rows })
 const view = await cashWindow(c, { scenario, workspace: workspace(c.s), calculation }, input.start, basis, undefined, { rows: source.rows, estimates })
 const fingerprint = sha256(canonicalJson({ scenario: id, revision: scenario.revision, sha: source.sha, view }))
 if (input.format === 'xlsx') requireThat(input.fingerprint === fingerprint, 'The payroll schedule or cash basis changed; review again before exporting', 409)
 return { ...view, fingerprint }
}

async function cashWindow(c: Context, v: { scenario: Data; workspace: CalendarWorkspace; calculation: Calculation }, requested: string | undefined, requestedBasis: 'plan' | 'bank', overlay?: CashOverlay, payroll?: PayrollSource) {
 const calc = v.calculation
 if (requestedBasis === 'bank') requireThat(!boundEntity(c.s, v.scenario), 'The Plaid bank balance is not assigned to this entity. Use planned opening cash', 409)
 const bank = requestedBasis === 'bank' ? await plaidCashSource(c) : null
 if (bank) {
  requireThat(v.scenario.status === 'working', 'Bank cash is a current observation; captured versions retain their planned cash', 409)
  requireThat(bank.currency === calc.currency, 'Bank and scenario currencies differ; no exchange rate is inferred', 409)
 }
 if(overlay)requireThat(overlay.currency===calc.currency,'Source and scenario currencies differ; no exchange rate is inferred',409)
 if(bank&&overlay)requireThat(bank.asOf.slice(0,10)===overlay.asOf,'Refresh bank cash on the open-item observation date',409)
 if(overlay)requireThat(v.scenario.status==='working','Open items cannot replace captured cash schedules',409)
 const anchor = bank ? addDays(bank.asOf.slice(0, 10), 1) : overlay ? addDays(overlay.asOf,1) : null
 const start = cashDate(requested || anchor || periodForKey(v.workspace, calc.months.find(m => m > (calc.actualsThrough ?? '')) ?? calc.months[0]).startDate)
 const first = periodForKey(v.workspace, calc.months[0]).startDate, last = periodForKey(v.workspace, calc.months.at(-1)!).endDate
 requireThat(start >= first && start <= last, 'Start within the captured plan horizon')
 if (!calc.dailyCash) return { available: false, reason: 'This captured version predates dated cash schedules; its monthly cash remains available.', currency: calc.currency, start, weeks: [], reconciliation: [] }
 if (anchor) requireThat(start >= anchor, 'Start cash after its observed balance date', 409)
 let scheduledRows=calc.dailyCash
 const reviewedDates = new Set<string>()
 const payrollSchedule = payroll?.rows.map(({ line, plannedDate, runDate, payments, currency }) => {
  requireThat(currency === calc.currency, `Row ${line}: payroll and scenario currencies differ`, 409)
  for (const date of [plannedDate, runDate]) {
   requireThat(date >= first && date <= last, `Row ${line}: payroll dates must be within the plan horizon`, 409)
   requireThat(!calc.actualsThrough || datePeriod(v.workspace, date) > calc.actualsThrough, `Row ${line}: payroll dates must be in open accounting periods`, 409)
   requireThat(!anchor || date >= anchor, `Row ${line}: payroll dates must be after the bank observation`, 409)
  }
  const estimate = payroll.estimates.get(plannedDate)
  requireThat(estimate && Number.isSafeInteger(estimate.payments) && estimate.payments > 0, `Row ${line}: no positive payroll estimate on ${plannedDate}`, 409)
  // Split runs share one replacement, shown on the first row for that planned date.
  const estimatedPayments = reviewedDates.has(plannedDate) ? 0 : estimate.payments
  reviewedDates.add(plannedDate)
  return { plannedDate, runDate, estimatedPayments, payments }
 })
 if (payroll && payrollSchedule) {
  const byDate = new Map(scheduledRows.map(row => [row.date, { ...row }]))
  for (const row of payrollSchedule) {
   if (row.estimatedPayments === 0) continue
   const previous = byDate.get(row.plannedDate)!
   previous.payments -= row.estimatedPayments
   previous.assumed = payroll.estimates.get(row.plannedDate)!.otherAssumed
   requireThat(Number.isSafeInteger(previous.payments), 'Cash exceeds exact minor units', 409)
  }
  for (const run of payrollSchedule) {
   const row = byDate.get(run.runDate) ?? { date: run.runDate, collections: 0, payments: 0, assumed: false }
   row.payments += run.payments
   requireThat(Number.isSafeInteger(row.payments), 'Cash exceeds exact minor units', 409)
   byDate.set(run.runDate, row)
  }
  scheduledRows = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
 }
 if(overlay){
  const byDate=new Map(scheduledRows.map(r=>[r.date,{...r}]))
  for(const removed of overlay.remove){
   const prior=byDate.get(removed.date)
   requireThat(prior&&removed.date>overlay.asOf&&removed.collections<=prior.collections&&removed.payments<=prior.payments,'Reviewed replacement exceeds the planned dated cash; review again',409)
   prior.collections-=removed.collections;prior.payments-=removed.payments
  }
  for(const added of overlay.add){const row=byDate.get(added.date)??{date:added.date,collections:0,payments:0,assumed:false};row.collections+=added.collections;row.payments+=added.payments;requireThat(Number.isSafeInteger(row.collections)&&Number.isSafeInteger(row.payments),'Cash exceeds exact minor units',409);byDate.set(added.date,row)}
  scheduledRows=[...byDate.values()].sort((a,b)=>a.date.localeCompare(b.date))
 }
 const rows = anchor ? scheduledRows.filter(r => r.date >= anchor) : scheduledRows, overrides = v.scenario.weeklyCashOverrides ?? {}
 const netThrough = (date: string) => rows.filter(r => r.date <= date).reduce((n, r) => n + r.collections - r.payments, 0)
 const changes = Object.entries(overrides).map(([from, value]) => ({ adjustmentCents: (value as Data).adjustmentCents as number, note: (value as Data).note as string, date: addDays(from, 6) })).filter(r => !anchor || r.date >= anchor)
 const adjustmentThrough = (date: string) => changes.filter(r => r.date <= date).reduce((n, r) => n + r.adjustmentCents, 0)
 const baseline = bank ? bank.balanceCents : calc.cash[0].opening + (overlay ? calc.dailyCash.filter(r=>r.date<=overlay.asOf).reduce((n,r)=>n+r.collections-r.payments,0) : 0)
 let opening = baseline + netThrough(addDays(start, -1)) + adjustmentThrough(addDays(start, -1))
 const weeks = Array.from({ length: 13 }, (_, i) => {
  const from = addDays(start, i * 7), end = addDays(from, 6), available = end <= last
  if (!available) return { start: from, end, available: false }
  const events = rows.filter(r => r.date >= from && r.date <= end)
  const collections = events.reduce((n, r) => n + r.collections, 0), payments = events.reduce((n, r) => n + r.payments, 0)
  const applied = changes.filter(r => r.date >= from && r.date <= end)
  const adjustment = applied.reduce((n, r) => n + r.adjustmentCents, 0)
  const closing = opening + collections - payments + adjustment
  const row = { start: from, end, available: true, opening, collections, payments, adjustment, closing, note: applied.map(r => r.note).join('; '), assumedDates: events.some(r => r.assumed) }
  opening = closing
  return row
 })
 const end = addDays(start, 90)
 const reconciliation = calc.cash.flatMap(m => {
  const date = periodForKey(v.workspace, m.month).endDate
  if (date < start || date > end) return []
  // Week overrides settle on the final day, never silently backdated to a month end.
  const adjustment = adjustmentThrough(date)
  const scheduled = baseline + netThrough(date), weekly = scheduled + adjustment
  return [{ month: m.month, date, monthly: m.closing, scheduled, adjustment, weekly, difference: weekly - m.closing, incomplete: !!m.incompleteReasons?.length }]
 })
 const basis = overlay ? `Reviewed Pantry open-item forecast preview as of ${overlay.asOf}. Each source cent replaces explicitly reviewed planned cash or is explicitly marked additional. Monthly plan is unchanged; differences and weekly notes remain visible.${bank ? ' Opening uses the observed Plaid bank balance.' : ' Opening rolls planned cash through the observation date.'}` : bank ? `Planning estimate from Plaid bank balance observed ${bank.asOf}, ${bank.accountCount} depository accounts; not ledger actuals. Forecast events start the next UTC day; posted historical movements are not counted again. Monthly differences remain visible. Overrides before the bank observation are excluded.` : 'Planning estimate from forecast schedules; no bank balance or open invoices or bills feed. Undated cash uses period end; debt draws use period start. Overrides adjust weekly cash only and settle on week end.'
 return { ...(overlay?{openItems:{asOf:overlay.asOf,digest:overlay.digest},sourcePreview:true}:{}), available: true, currency: calc.currency, start, weeks, reconciliation, ...(bank ? { bank: { asOf: bank.asOf, balanceCents: bank.balanceCents, accountCount: bank.accountCount }, bankBasis: true } : {}), ...(payrollSchedule ? { payrollSchedule } : {}), basis: payrollSchedule ? `Payroll schedule preview. Uploaded runs replace the reviewed payroll estimates in weekly cash. ${basis}` : basis }
}
export async function weeklyCashCommand(c: Context, op: string, b: Data) {
 if (op !== 'weekly-cash-override') return undefined
 requireFinance(c.x)
 const sc = scenarioAccess(c.s, c.x, b.scenario)
 requireEditable(c.s, c.x, sc, null)
 const start = cashDate(b.start), note = text(b.note, 'Override note', 1000)
 const adjustmentCents = cents(b.adjustment, 'Weekly adjustment', { negative: true })
 const preview = await weeklyCash(c, sc.id, start)
 requireThat(preview.available && preview.weeks[0]?.available, 'A weekly override needs a complete week within a dated plan', 409)
 const weeklyCashOverrides = { ...sc.weeklyCashOverrides, [start]: { adjustmentCents, note } }
 bump(c, { ...sc, weeklyCashOverrides }, op, sc.id, { start, adjustmentCents, note })
 return { start, adjustmentCents, note }
}
