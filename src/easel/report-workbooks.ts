import { gaugeFreshnessSheet } from './gauge-freshness-workbook'
import { fiscalSheets } from './fiscal-workbook'
import { workingCapitalSheet } from './working-capital-workbook'
import { contractSheets } from './contract-workbook'
import { historySheet } from './history-workbook'
import { financingSheets } from './financing-workbook'
import { cashHealthSheet } from './cash-health-workbook'
import { versionComparisonSheet } from './version-comparison-workbook'
import { statementSheets } from './statements-workbook'
// Spreadsheet projections of the same role-filtered read models as the app.
import { columnName } from './xlsx'
import { workbook, type Cell, type Sheet } from './xlsx-write'
import type { Data } from './types'

const formula = (formula: string, value: number): Cell => ({ formula, value })
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
const total = (rows: number[], col: string, value: number): Cell => formula(rows.length ? rows.map(r => `${col}${r}`).join('+') : '0', value)

export function scenarioSheets(view: Data, prefix = '', department = ''): Sheet[] {
 const { calculation: calc, scenario, workspace, lines, departments, inputs } = view
 const months: string[] = calc.months
 const cells: Data[] = calc.cells.filter((c: Data) => !department || c.department === department)
 const amount = (line: string, month: string) => sum(cells.filter(c => c.line === line && c.month === month).map(c => c.amount))
 const rows: Cell[][] = [[`${scenario.name} · ${workspace.currency} minor units (100 = 1 currency unit)`], ['Line', ...months, 'Total']]
 const subtotals: { row: number; values: number[] }[] = []
 for (const type of ['revenue', 'cost-of-sales', 'operating-expense']) {
  const refs: number[] = [], values = months.map(() => 0)
  for (const line of lines.filter((l: Data) => l.type === type)) {
   const amounts = months.map((m, i) => { const n = amount(line.id, m); values[i] += n; return n })
   refs.push(rows.length + 1)
   rows.push([line.name, ...amounts, formula(`SUM(B${rows.length + 1}:${columnName(months.length + 1)}${rows.length + 1})`, sum(amounts))])
  }
  const row = rows.length + 1
  rows.push([`Total ${type}`, ...values.map((n, i) => total(refs, columnName(i + 2), n)), formula(`SUM(B${row}:${columnName(months.length + 1)}${row})`, sum(values))])
  subtotals.push({ row, values })
 }
 const profitRow = rows.length + 1
 const profits = months.map((_, i) => subtotals[0].values[i] - subtotals[1].values[i] - subtotals[2].values[i])
 rows.push(['Profit', ...profits.map((n, i) => { const col = columnName(i + 2); return formula(`${col}${subtotals[0].row}-${col}${subtotals[1].row}-${col}${subtotals[2].row}`, n) }), formula(`SUM(B${profitRow}:${columnName(months.length + 1)}${profitRow})`, sum(profits))])
 const sheets: Sheet[] = [{ name: `${prefix}Profit and loss`, rows }]
 if (!department) {
  const cashRows: Cell[][] = [[`${scenario.name} · ${workspace.currency} minor units`], ['Month', 'Opening', 'Collections', 'Payments', 'Closing', 'Completeness']]
  for (const c of calc.cash) { const r = cashRows.length + 1; cashRows.push([c.month, r === 3 ? c.opening : formula(`E${r - 1}`, c.opening), c.collections, c.payments, formula(`B${r}+C${r}-D${r}`, c.closing), c.incompleteReasons?.join('\n') ?? 'Complete planning schedule']) }
  sheets.push({ name: `${prefix}Cash`, rows: cashRows })
  if (calc.balanceSheet && calc.cashFlow) sheets.push(...statementSheets(calc.balanceSheet, calc.cashFlow, calc.cash, workspace.currency, prefix))
  if (calc.workingCapital) sheets.push(workingCapitalSheet(calc.workingCapital, workspace.currency, prefix))
  if (calc.contracts) sheets.push(...contractSheets(calc.contracts, workspace.currency, prefix))
  if (calc.financing) sheets.push(...financingSheets(calc.financing, workspace.currency, prefix))
  if (view.cashHealth) sheets.push(cashHealthSheet(view.cashHealth, calc.cash, workspace.currency, prefix))
 }
 sheets.push({ name: `${prefix}Cells`, rows: [['Amounts in minor units; restricted detail is removed by the server'], ['Month', 'Line', 'Department', 'Amount', 'Basis', 'Sources'], ...cells.map(c => [c.month, lines.find((l: Data) => l.id === c.line)?.name ?? c.line, departments.find((d: Data) => d.id === c.department)?.name ?? '', c.amount, c.basis, c.sources.map((s: Data) => s.trace).join('\n')])] })
 sheets.push({ name: `${prefix}Inputs`, rows: [['Only inputs visible to this reader; money fields ending Cents are minor units'], ['Kind', 'Name', 'Definition'], ...Object.entries(inputs).flatMap(([kind, records]) => (records as Data[]).filter(i => !department || i.department === department).map(i => [kind, i.name ?? i.title ?? '', JSON.stringify(i)]))] })
 if (calc.formulaValues?.length) sheets.push({name:`${prefix}Formula drivers`,rows:[['Native driver values in hundredths; 100 means one unit or one percentage point'],['Driver','Unit','Dimension','Member','Month','Value','Trace'],...calc.formulaValues.filter((r:Data)=>!department||r.department===department).map((r:Data)=>[r.name,r.unit,r.dimension??'',r.member??'',r.month,r.value,r.trace])]})
 if (calc.assets?.length) sheets.push({ name: `${prefix}Fixed assets`, rows: [[`${workspace.currency} minor units`], ['Month','Asset','Opening book value','Depreciation','Disposal book value','Closing book value','Capex cash','Disposal cash'], ...calc.assets.filter((a: Data) => !department || a.department === department).map((a: Data, i: number) => [a.month,a.name,a.openingBookValue,a.depreciation,a.disposalBookValue,formula(`C${i+3}-D${i+3}-E${i+3}`,a.closingBookValue),a.capex,a.disposalProceeds])] })
 sheets.push(...fiscalSheets(view, rows, prefix, department))
 const historical = historySheet(view, prefix, department)
 if (historical) sheets.push(historical)
 sheets.push(gaugeFreshnessSheet((view.gaugeFreshness ?? []).filter((r: Data) => !department || r.department === department), prefix))
 return sheets
}
export const scenarioWorkbook = (view: Data, department = '') => workbook(scenarioSheets(view, '', department))

export function comparisonWorkbook(left: Data, right: Data): Uint8Array {
 const sameCurrency = left.workspace.currency === right.workspace.currency
 const rows: Cell[][] = [['Scenario comparison · minor units; difference = to − from'], ['Month', `Profit ${left.scenario.name}`, `Profit ${right.scenario.name}`, 'Difference', `Closing cash ${left.scenario.name}`, `Closing cash ${right.scenario.name}`, 'Difference']]
 const months: string[] = [...new Set<string>([...left.calculation.months, ...right.calculation.months])].sort()
 for (const m of months) {
  const a = left.calculation.profit.find((p: Data) => p.month === m)?.profit, b = right.calculation.profit.find((p: Data) => p.month === m)?.profit
  const c = left.calculation.cash.find((p: Data) => p.month === m)?.closing, d = right.calculation.cash.find((p: Data) => p.month === m)?.closing, r = rows.length + 1
  rows.push([m, a ?? null, b ?? null, sameCurrency && a !== undefined && b !== undefined ? formula(`C${r}-B${r}`, b - a) : null, c ?? null, d ?? null, sameCurrency && c !== undefined && d !== undefined ? formula(`F${r}-E${r}`, d - c) : null])
 }
 return workbook([...scenarioSheets(left, 'From '), ...scenarioSheets(right, 'To '), { name: 'Comparison', rows }])
}
export function varianceWorkbook(view: Data): Uint8Array {
 const units = `${view.currency} minor units (100 = 1.00)`
 const rows: Cell[][] = [[`${view.label} · ${units} · differences are actual minus the indicated version`],
  ['Line', 'Department', 'Actual', 'Budget', 'Actual − budget', 'Kept before close', 'Actual − kept', 'Explanation', 'Evidence', 'Explanation status', 'Accepted rows subtotal', 'Actual − listed rows']]
 const accepted: Cell[][] = [[`Accepted rows · ${units} · dates as recorded`],
  ['Line', 'Department', 'Period', 'File', 'File line', 'Date', 'Description', 'Reference', 'Signed amount']]
 const basis: Cell[][] = [
  ['Review basis', view.month, view.label, units],
  ['Period start', view.period?.startDate ?? ''], ['Period end (inclusive)', view.period?.endDate ?? ''],
  ['Version', 'Revision', 'Currency', 'Actuals through period', 'Snapshot', 'Actuals through date (inclusive)'],
  ['Approved budget', view.budget?.revision ?? null, view.budget?.currency ?? view.currency, '', view.budget?.snapshot ?? ''],
  ['Kept before close', view.keptForecast?.revision ?? null, view.keptForecast?.currency ?? '', view.keptForecast?.actualsThrough ?? '', view.priorForecast ?? '', view.keptForecast?.actualsThroughDate ?? ''],
  [`Working forecast at download · ${view.forecast?.name ?? ''}`, view.forecast?.revision ?? null, view.currency, view.forecast?.actualsThrough ?? '', '', view.forecast?.actualsThroughDate ?? ''],
  ['This working revision can be newer than the one captured in a published pack for the same period.'],
  ['Closed months already use actuals in the working forecast. Compare actuals with the kept revision to measure the forecast difference.'],
  ['Each month has its own kept revision. Adding these revisions can count a rescheduled expense twice.'],
  ...(view.period?.weeks ? [['Retail calendar', 'Month names in saved calculations are period keys. Use the inclusive dates above to check dated rows.']] : []),
  ['Blank differences mean a missing period, a different currency or an unavailable version. Listed rows can differ from the calculated actual after allocations.'],
  [], ['Line', 'Department', 'Basis', 'Detail'],
 ]
 for (const v of view.rows) {
  const r = rows.length + 1, first = accepted.length + 1
  for (const c of v.citations) accepted.push([v.lineName, v.departmentName, view.month, c.file, c.line, c.date, c.description ?? '', c.reference ?? '', c.amount])
  const subtotal = v.citations.length ? sum(v.citations.map((c: Data) => c.amount)) : null
  rows.push([v.lineName, v.departmentName, v.actual, v.budget, v.variance == null ? null : formula(`C${r}-D${r}`, v.variance),
   v.priorForecast, v.forecastVariance == null ? null : formula(`C${r}-F${r}`, v.forecastVariance),
   v.explanation?.text ?? '', v.citations.map((c: Data) => `${c.file} line ${c.line}`).join('; '), v.explanation?.status ?? 'No explanation recorded',
   subtotal === null ? null : formula(`SUM('Accepted rows'!I${first}:I${accepted.length})`, subtotal),
   subtotal === null ? null : formula(`C${r}-K${r}`, v.actual - subtotal)])
  if (v.observation) basis.push([v.lineName, v.departmentName, 'Observation', v.observation])
  for (const [label, details] of [['Approved budget', v.planSources], ['Kept before close', v.forecastSources], ['Observed plan change', v.planChanges], ['Unconfirmed hypothesis', v.hypotheses]] as const) {
   for (const text of details ?? []) basis.push([v.lineName, v.departmentName, label, text])
  }
 }
 const fields = ['actual', 'budget', 'variance', 'priorForecast', 'forecastVariance']
 rows.push(['Total', '', ...fields.map((field, i) => {
  const amounts = view.rows.map((v: Data) => v[field]), col = columnName(i + 3)
  return !amounts.length || amounts.some((v: number | null) => v == null) ? null : formula(`SUM(${col}3:${col}${rows.length})`, sum(amounts))
 })])
 const pantry = view.pantryFreshness
 const pantrySheet = pantry && { name: 'Pantry freshness', rows: [
  ['Source', 'Status', 'Last successful refresh', 'Reconciled from', 'Reconciled through', 'Message'],
  ['Pantry ledger', pantry.stale ? 'Stale' : 'Current', pantry.lastRefresh, pantry.coverage?.from ?? null, pantry.coverage?.to ?? null, pantry.message],
 ] }
 return workbook([{ name: 'Variances', rows }, { name: 'Review basis', rows: basis },
  ...(accepted.length > 2 ? [{ name: 'Accepted rows', rows: accepted }] : []),
  ...(view.versions?.length ? [versionComparisonSheet(view)] : []), gaugeFreshnessSheet(view.gaugeFreshness), ...(pantrySheet ? [pantrySheet] : [])])
}
export function scenarioCsv(view: Data): string {
 const quote = (v: unknown) => { const s = String(v ?? ''); return `"${(/^[=+\-@]/.test(s) ? "'" : '') + s.replace(/"/g, '""')}"` }
 return [['month', 'line', 'department', 'amount_minor', 'basis', 'gauge_freshness'], ...view.calculation.cells.map((c: Data) => [c.month, view.lines.find((l: Data) => l.id === c.line)?.name ?? c.line, view.departments.find((d: Data) => d.id === c.department)?.name ?? '', c.amount, c.basis, JSON.stringify((view.gaugeFreshness ?? []).filter((r: Data) => r.month === c.month && r.line === c.line && r.department === c.department))])].map(row => row.map(quote).join(',')).join('\r\n') + '\r\n'
}
