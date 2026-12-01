// Payroll files remain observations, separate from editable planned positions.
// Explicit source employee -> position links avoid guessing a person's identity.
import { requireMember, seesPayDetail } from './access'
import { hasFullScope } from './access-grants'
import type { Context } from './context'
import { actualCellsWithCoverage } from './actuals-read'
import { ledgerCurrency, ledgerEntity } from './ledger-scope'
import { scopedReader } from './group-projections'
import { canSeeScenario } from './scenario-access'
import { datePeriod, periodForKey } from './fiscal-calendar'
import { workspace } from './model'
import { monthLabel } from './months'
import { all, get, requireThat, type Data, type State } from './types'

export function rosterBuckets(s: State, scenario: string, roster: Data[]) {
 const positions = all(s, 'position').filter(p => p.scenario === scenario)
 const matched: Data[] = [], unplanned: Data[] = [], changedSalary: Data[] = []
 const linked = new Set<string>()
 for (const person of roster) {
  const position = positions.find(p => p.originId === person.positionOrigin)
  if (!position) { unplanned.push(person); continue }
  linked.add(position.originId)
  const row = { ...person, position: position.id, plannedTitle: position.title, plannedSalaryCents: position.annualSalaryCents, plannedHourlyRateCents: position.hourlyRateCents, plannedPayBasis: position.payBasis ?? 'salary' }
  if (person.salaryCents === null ? position.payBasis !== 'hourly' || person.hourlyRateCents !== position.hourlyRateCents : position.payBasis === 'hourly' || person.salaryCents !== position.annualSalaryCents) changedSalary.push(row)
  else matched.push(row)
 }
 return { matched, unplanned, changedSalary, plannedNotHired: positions.filter(p => !linked.has(p.originId)) }
}

type PayrollStatus = 'reconciled' | 'difference' | 'missing-ledger' | 'missing-payroll' | 'blocked-ledger' | 'unclassified-line' | 'currency-mismatch'
export type PayrollComparison = {
 month: string; periodLabel: string; department: string; line: string; departmentName: string; lineName: string
 totalCents: number | null; ledgerCents: number | null; differenceCents: number | null; status: PayrollStatus
}
type PayrollGroup = Omit<PayrollComparison, 'differenceCents' | 'status'> & {
 grossWagesCents: number; employerTaxesCents: number; benefitsCents: number; feesCents: number; runs: number; currencyMismatch: boolean
}

export const payrollCurrencyMismatch = (run: Data, currency: string) => run.source === 'gusto' && currency !== 'USD'

// Department totals use the existing planning audience. A dimension-limited
// grant must cover the whole bucket: payroll registers have no dimension split.
function payrollDepartmentScope(c: Context, scenario: string) {
 if (!scopedReader(c.x)) return (_department: string) => true
 const tags = c.x.scenarioDimensions?.[scenario] ?? {}
 const permitted = new Set(['', ...all(c.s, 'department').map(d => d.id)].filter(department => hasFullScope(c.s, c.x, tags, department)))
 return (department: string) => permitted.has(department)
}

export async function reconcilePayroll(c: Context, scenario: Data, runs: Data[], includePayDetail = false) {
 const eligible = payrollDepartmentScope(c, scenario.id)
 const departments = new Map(all(c.s, 'department').map(d => [d.id, d.name]))
 const lines = new Map(all(c.s, 'line').map(l => [l.id, l]))
 const calendar = workspace(c.s)
 const currency = ledgerCurrency(c.s, scenario)
 const { cells, blockedMonths } = await actualCellsWithCoverage(c.db, c.s, undefined, ledgerEntity(c.s, scenario.id))
 const groups = new Map<string, PayrollGroup>(), periodLabels = new Map<string, string>()
 const group = (month: string, department: string, line: string) => {
  const key = JSON.stringify([month, department, line])
  const existing = groups.get(key)
  if (existing) return existing
  const periodLabel = periodLabels.get(month) ?? (calendar.calendar && calendar.calendar !== 'calendar-month' ? periodForKey(calendar, month).label : monthLabel(month))
  periodLabels.set(month, periodLabel)
  const row: PayrollGroup = { month, periodLabel, department, line,
   departmentName: departments.get(department) ?? (department ? 'Removed department' : 'No department'),
   lineName: lines.get(line)?.name ?? 'Removed payroll line',
   totalCents: null, ledgerCents: null, grossWagesCents: 0, employerTaxesCents: 0, benefitsCents: 0, feesCents: 0, runs: 0, currencyMismatch: false }
  groups.set(key, row)
  return row
 }
 for (const run of runs) {
  if (!eligible(run.department)) continue
  const row = group(datePeriod(calendar, run.payDate), run.department, run.line)
  if (payrollCurrencyMismatch(run, currency)) { row.currencyMismatch = true; continue }
  row.totalCents = (row.totalCents ?? 0) + run.totalCents
  for (const field of ['grossWagesCents', 'employerTaxesCents', 'benefitsCents', 'feesCents'] as const) row[field] += run[field]
  row.runs++
 }
 for (const cell of cells) {
  // Some reviewed ledgers supply synthetic zero cells for forecast closes.
  // Reconciliation uses posted rows, including entries that net to zero.
  if (cell.rows > 0 && lines.get(cell.line)?.payroll && eligible(cell.department)) group(cell.month, cell.department, cell.line).ledgerCents = cell.amount
 }
 const rows = [...groups.values()].sort((a,b) => a.month.localeCompare(b.month) || a.departmentName.localeCompare(b.departmentName) || a.lineName.localeCompare(b.lineName))
  .map(({ grossWagesCents, employerTaxesCents, benefitsCents, feesCents, runs, currencyMismatch, ...row }) => {
   const blocked = blockedMonths.has(row.month), ledgerCents = blocked ? null : row.ledgerCents
   const totalCents = currencyMismatch ? null : row.totalCents
   const differenceCents = totalCents === null || ledgerCents === null ? null : totalCents - ledgerCents
   let status: PayrollStatus
   if (currencyMismatch) status = 'currency-mismatch'
   else if (!lines.get(row.line)?.payroll) status = 'unclassified-line'
   else if (blocked) status = 'blocked-ledger'
   else if (ledgerCents === null) status = 'missing-ledger'
   else if (row.totalCents === null) status = 'missing-payroll'
   else status = differenceCents === 0 ? 'reconciled' : 'difference'
   return { ...row, totalCents, ledgerCents, differenceCents, status,
    ...(includePayDetail && !currencyMismatch && runs > 0 && seesPayDetail(c.x, row.department) ? { grossWagesCents, employerTaxesCents, benefitsCents, feesCents, runs } : {}) }
  })
 return { currency, rows }
}

/** A scenario's latest dated roster for each provider, plus reconciled pay runs. */
export async function payrollView(c: Context, scenario: string) {
 requireMember(c.x)
 const sc = get(c.s, 'scenario', scenario)
 // Reuse the same scenario door as the rest of the app (including sandboxes).
 requireThat(canSeeScenario(c.x, sc), 'Scenario not found', 404)
 const imports = all(c.s, 'payroll-import').filter(i => i.status === 'imported' && i.scenario === scenario)
 const batches = new Set(imports.map(i => i.destination))
 const rosters = all(c.s, 'roster-actual').filter(r => batches.has(r.batch))
 const latest = new Map<string, string>()
 for (const r of imports.filter(i => i.kind === 'roster')) if (!latest.has(r.provider) || r.asOf > latest.get(r.provider)!) latest.set(r.provider, r.asOf)
 const current = rosters.filter(r => r.asOf === latest.get(r.provider))
 const buckets = rosterBuckets(c.s, scenario, current)
 const counts = Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, v.length]))
 const departments = all(c.s, 'department').map(d => {
  const people = current.filter(r => r.department === d.id && r.start <= r.asOf && (!r.termination || r.termination > r.asOf))
  return { department: d.id, name: d.name, headcount: people.length }
 })
 const payroll = all(c.s, 'payroll-run').filter(r => batches.has(r.batch))
 const { currency, rows: reconciliation } = await reconcilePayroll(c, sc, payroll, true)
 const detail = (r: Data) => seesPayDetail(c.x, r.department)
 return { scenario, currency, departments, counts, reconciliation,
  buckets: Object.fromEntries(Object.entries(buckets).map(([k, rows]) => [k, rows.filter(detail)])),
  roster: current.filter(detail), runs: payroll.filter(detail),
  imports: c.x.role === 'finance' && c.x.payDetail ? imports : [],
 }
}
