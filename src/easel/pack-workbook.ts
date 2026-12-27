import { workingCapitalSheet } from './working-capital-workbook'
import { contractSheets } from './contract-workbook'
import { statementSheets } from './statements-workbook'
import { financingSheets } from './financing-workbook'
// An Excel review workbook rendered only from the immutable published pack.
import { workbook, type Sheet, type Cell } from './xlsx-write'
import type { Data } from './types'
import { versionComparisonSheet } from './version-comparison-workbook'
import { monthLabel } from './months'
import { forecastNote, keptBasis, keptDifference } from './pack-presentation'

const amount = (value: unknown): number => {
 if (!Number.isSafeInteger(value)) throw new Error('Published pack contains an invalid minor-unit amount')
 return value as number
}
const formula = (expression: string, value: number): Cell => ({ formula: expression, value })
const sum = (column: string, first: number, last: number, value: number): Cell =>
 first > last ? formula('=0', 0) : formula(`=SUM(${column}${first}:${column}${last})`, value)

const types = [
 { key: 'revenue', label: 'Revenue' },
 { key: 'cost-of-sales', label: 'Cost of sales' },
 { key: 'operating-expense', label: 'Operating expenses' },
] as const

export function packWorkbook(sn: Data): Uint8Array {
 const b = sn.body
 const pnl: Cell[][] = [
  ['Profit and loss · amounts in integer minor units', '', '', '', ''],
  ['Line / subtotal', 'Actual · minor units', 'Budget · minor units', 'YTD actual · minor units', 'YTD budget · minor units'],
 ]
 const budget = b.budget.available !== false
 const fields = ['actual', budget ? 'budget' : null, 'ytdActual', budget && (b.lines ?? []).every((l: Data) => l.ytdBudget != null) ? 'ytdBudget' : null]
 const columns = ['B', 'C', 'D', 'E']
 const subtotals: Record<string, { row: number; values: number[] }> = {}

 for (const type of types) {
  pnl.push([type.label, '', '', '', ''])
  const first = pnl.length + 1
  const items = (b.lines ?? []).filter((line: Data) => line.type === type.key)
  for (const line of items) pnl.push([line.line, ...fields.map(field => field ? amount(line[field]) : null)])
  const last = pnl.length
  const values = fields.map(field => field ? items.reduce((total: number, line: Data) => total + amount(line[field]), 0) : 0)
  const row = pnl.length + 1
  pnl.push([
   `${type.label} subtotal`,
   ...fields.map((field, i) => field ? sum(columns[i], first, last, values[i]) : null),
  ])
  subtotals[type.key] = { row, values }
 }

 const revenue = subtotals.revenue, cost = subtotals['cost-of-sales'], expense = subtotals['operating-expense']
 const calcProfit = (index: number) => revenue.values[index] - cost.values[index] - expense.values[index]
 pnl.push([
  'Profit',
  formula(`=B${revenue.row}-B${cost.row}-B${expense.row}`, amount(b.profit?.month?.profit ?? 0)),
  budget ? formula(`=C${revenue.row}-C${cost.row}-C${expense.row}`, amount(b.profit?.budget?.profit ?? 0)) : null,
  formula(`=D${revenue.row}-D${cost.row}-D${expense.row}`, calcProfit(2)),
  fields[3] ? formula(`=E${revenue.row}-E${cost.row}-E${expense.row}`, calcProfit(3)) : null,
 ])
 const variances: Cell[][] = [[
  `${b.label ?? monthLabel(b.month)} · ${b.currency} integer minor units · differences are actual minus the indicated version`,
 ], [
  'Line', 'Department', 'Actual · minor units', 'Budget · minor units', 'Variance · minor units',
  'Kept before close · minor units', 'Favourable', 'Explanation', 'Status', 'Evidence', 'Actual − kept · minor units',
 ]]
 for (const v of b.variances ?? []) {
  const row = variances.length + 1, difference = keptDifference(v)
  variances.push([
   v.line, v.department, amount(v.actual), v.budget == null ? null : amount(v.budget),
   v.variance == null ? null : formula(`=C${row}-D${row}`, amount(v.variance)),
   v.priorForecast === null || v.priorForecast === undefined ? null : amount(v.priorForecast),
   v.favourable === null ? '' : v.favourable ? 'Favourable' : 'Unfavourable',
   v.explanation?.text ?? '', v.explanation?.status ?? '', (v.evidence ?? []).join('; '),
   difference === null ? null : formula(`=C${row}-F${row}`, amount(difference)),
  ])
 }

 const cash: Cell[][] = [[
  'Cash · amounts in integer minor units', '', '', '',
 ], ['Month', 'Forecast closing cash · minor units', 'Budget closing cash · minor units', 'Difference · minor units', 'Completeness']]
 for (const m of b.cash ?? []) {
  const row = cash.length + 1
  cash.push([
   m.month, amount(m.closing), m.budget === null || m.budget === undefined ? null : amount(m.budget),
   m.budget === null || m.budget === undefined ? null : formula(`=B${row}-C${row}`, amount(m.closing) - amount(m.budget)), m.incompleteReasons?.join('\n') ?? '',
  ])
 }

 const decisions: Cell[][] = [['Decision and actions'], ['Decision or action', 'Owner', 'Due', 'Status']]
 for (const d of b.decisions ?? []) decisions.push([d.text, d.owner, d.due, d.status ?? 'open'])

 const sources: Cell[][] = [['Sources'], ['Accepted import', 'SHA-256', 'Accepted rows in whole file', 'Accepted by', 'Accepted at']]
 for (const source of b.sources ?? []) sources.push([source.file, source.sha256, amount(source.rows), source.acceptedBy, source.acceptedAt])

 const metadata: Cell[][] = [
  ['Published review pack metadata'],
  ['Field', 'Value'],
  ['Title', b.title], ['Company', b.company], ['Month', b.month], ['Period', b.label ?? monthLabel(b.month)], ['Template', b.template ?? 'default'], ['Currency', b.currency],
  ['Status', b.status], ['Snapshot ID', sn.id], ['Snapshot SHA-256', sn.sha256],
  ['Published by', b.publishedBy.name], ['Publisher email', b.publishedBy.email], ['Published at', b.publishedAt],
  ['Budget revision', b.budget.revision], ['Budget snapshot SHA-256', b.budget.sha256],
  ['Budget approved by', b.budget.approvedBy?.name ?? ''], ['Budget approved at', b.budget.approvedAt ?? ''],
  ['Forecast name', b.forecast.name], ['Forecast revision', b.forecast.revision], ['Actuals through', b.forecast.actualsThrough],
  ...(b.forecast.actualsThroughDate ? [['Actuals through date (inclusive)', b.forecast.actualsThroughDate]] : []),
  ...(b.periodDates ? [['Period start', b.periodDates.from], ['Period end (inclusive)', b.periodDates.through]] : []),
  ...(b.variances ? [['Kept before close', keptBasis(b)], ['Working forecast', forecastNote]] : []),
  ['Money convention', 'All monetary values are integer minor units (for example, cents).'],
 ]

 const has = (section: string) => !b.sections || b.sections.includes(section)
 const runwayUnit = b.kpis?.some((k: Data) => k.unit === 'months') ? ', runway in hundredths of a month' : ''
 const kpis: Cell[][] = [[`Key figures · money in integer minor units, headcount in people${runwayUnit}`], ['KPI', 'Actual', 'Budget', 'Difference']]
 for (const k of b.kpis ?? []) {
  const row = kpis.length + 1
  const actual = k.actual == null ? (k.budget === undefined ? 'Unavailable' : null) : amount(k.actual)
  const budget = k.budget == null ? null : amount(k.budget)
  const difference = typeof actual === 'number' && budget !== null ? formula(`=B${row}-C${row}`, actual - budget) : null
  kpis.push([k.label, actual, budget, difference])
 }
 const charts: Cell[][] = [['Chart data · integer minor units']]
 for (const chart of b.charts ?? []) { charts.push([chart.title], ['Month', ...chart.series.map((x: Data) => x.name)]); chart.months.forEach((m: string, i: number) => charts.push([m, ...chart.series.map((x: Data) => amount(x.values[i]))])); charts.push(['']) }
 const sheets: Sheet[] = [
  ...(has('statements') ? [{ name: 'Profit and loss', rows: pnl }, { name: 'Cash', rows: cash }] : []),
  ...(has('kpis') ? [{ name: 'Key figures', rows: kpis }] : []),
  ...(has('charts') ? [{ name: 'Chart data', rows: charts }] : []),
  ...(has('commentary') ? [{ name: 'Variances', rows: variances }] : []),
  ...(has('decisions') ? [{ name: 'Decisions', rows: decisions }] : []),
  ...(has('appendix') ? [{ name: 'Sources', rows: sources }] : []),
  { name: 'Metadata', rows: metadata },
 ]
 if (has('appendix') && b.workingCapital) sheets.push(workingCapitalSheet(b.workingCapital, b.currency))
 if (has('appendix') && b.contracts) sheets.push(...contractSheets(b.contracts, b.currency, ''))
 if (has('statements') && b.balanceSheet && b.cashFlow) sheets.push(...statementSheets(b.balanceSheet, b.cashFlow, b.cash, b.currency, ''))
 if (has('statements') && b.financing) sheets.push(...financingSheets(b.financing, b.currency))
 if (has('commentary') && b.versionComparison) sheets.push(versionComparisonSheet(b.versionComparison))
 if (has('statements') && b.assets?.length) sheets.push({ name: 'Fixed assets', rows: [['Fixed assets · amounts in integer minor units'], ['Month','Opening book value','Depreciation','Disposal book value','Closing book value','Capex cash','Disposal cash'], ...b.assets.map((a: Data, i: number) => [a.month,a.openingBookValue,a.depreciation,a.disposalBookValue,formula(`B${i+3}-C${i+3}-D${i+3}`,a.closingBookValue),a.capex,a.disposalProceeds])] })
 return workbook(sheets)
}
