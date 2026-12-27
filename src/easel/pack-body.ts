import { ledgerEntity } from './ledger-scope'
// REPORT-003: the numbers of a board pack for a closed month or quarter, built
// from the working forecast, the approved budget and the kept forecasts. A
// draft shows them live and records their fingerprint; publication freezes
// exactly the fingerprinted numbers into an immutable snapshot.
import { workingCalculation } from './calculation'
import { cashHealth } from './cash-health'
import { fiscalSummary } from './fiscal-summary'
import { periodForKey } from './fiscal-calendar'
import { aggregateFinancing } from './financing-view'
import type { Context } from './context'
import { departments as allDepartments, lines as allLines, model, workspace } from './model'
import { addMonths, monthLabel, monthsBetween, range } from './months'
import { sha256, snapshot } from './store'
import { variance } from './review'
import { all, requireThat, type Data } from './types'
import { PACK_SECTIONS, type PackSection } from './pack-template'

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)

/** The months a pack covers: one closed month, or one complete closed fiscal quarter. */
export async function packPeriod(c: Context, forecast: Data, b: Data) {
 const month = typeof b.month === 'string' ? b.month : ''
 if (b.period !== 'quarter') {
  const period = periodForKey(workspace(c.s), month)
  return { period: 'month' as const, months: [month], label: period.weeks ? period.label : monthLabel(month) }
 }
 const w = workspace(c.s), calc = await workingCalculation(c, forecast.id)
 const quarter = fiscalSummary({ ...w, horizon: calc.months.length } as any, calc, allLines(c.s)).quarters.find(q => q.periods.includes(month))
 requireThat(quarter, 'Choose a month inside a plan quarter', 400)
 requireThat(quarter.complete, `${quarter.label} does not have its three periods in the plan`, 409)
 requireThat(forecast.actualsThrough && quarter.periods.at(-1)! <= forecast.actualsThrough, `${quarter.label} is not closed yet`, 409)
 return { period: 'quarter' as const, months: quarter.periods as string[], label: quarter.label as string }
}

type Rows = Awaited<ReturnType<typeof variance>>
async function monthRows(c: Context, months: string[],scenario?:string): Promise<Rows[]> {
 const parts: Rows[] = []
 for (const m of months) parts.push(await variance(c,m,scenario))
 return parts
}

function periodRows(parts: Rows[], months: string[]): Rows {
 if (parts.length === 1) return parts[0]
 const last = parts.at(-1)!, keys = [...new Set(parts.flatMap(p => p.rows.map(r => r.key)))]
 const hasBudget = parts.every(p => p.budget.available), hasKept = parts.every(p => p.keptForecast?.available)
 const versions = last.versions.map((version, i) => ({ ...version, coversPeriod: parts.every(p => p.versions[i].coversPeriod) }))
 const rows = keys.map(key => {
  const mine = parts.map((p, i) => ({ month: months[i], row: p.rows.find(r => r.key === key) }))
  const first = mine.find(x => x.row)!.row!
  const actual = sum(mine.map(x => x.row?.actual ?? 0))
  // A sparse line is zero inside a captured period. An absent period
  // invalidates the comparison for the whole quarter.
  const budget = hasBudget ? sum(mine.map(x => x.row?.budget ?? 0)) : null
  const priorForecast = hasKept ? sum(mine.map(x => x.row?.priorForecast ?? 0)) : null
  const confirmed = mine.filter(x => x.row?.explanation?.status === 'confirmed' && !x.row.payroll)
  const variance = budget === null ? null : actual - budget
  return { ...first, actual, budget, variance, favourable: !variance ? null : first.lineType === 'revenue' ? variance > 0 : variance < 0,
   payroll: mine.every(x => !x.row || x.row.payroll),
   priorForecast, forecastVariance: priorForecast === null ? null : actual - priorForecast,
   citations: mine.flatMap(x => x.row && !x.row.payroll ? x.row.citations : []),
   explanation: confirmed.length ? { text: confirmed.map(x => `${monthLabel(x.month)}: ${x.row!.explanation!.text}`).join(' '), status: 'confirmed', citationIds: confirmed.flatMap(x => x.row!.explanation!.citationIds ?? []), confirmedBy: [...new Set(confirmed.map(x => x.row!.explanation!.confirmedBy))].join(', ') } : null,
   comparisons: versions.map(({ id, coversPeriod, currency }, i) => {
    const amount = coversPeriod ? sum(mine.map(x => x.row?.comparisons[i].amount ?? 0)) : null
    return { id, amount, variance: amount === null || currency !== last.currency ? null : actual - amount }
   }) } as Rows['rows'][number]
 })
 rows.sort((p, q) => Math.abs(q.variance ?? 0) - Math.abs(p.variance ?? 0) || p.key.localeCompare(q.key))
 return { ...last, rows, versions }
}

/** Everything a pack states about its numbers; decisions and publication details are added at publication. */
export async function packNumbers(c: Context, pack: Data) {
 const s = c.s, w = workspace(s), forecastModel = model(s, pack.forecast), entity = ledgerEntity(s, pack.forecast)
 const months: string[] = pack.months ?? [pack.month], last = months.at(-1)!
 const parts = await monthRows(c,months,pack.forecast), v = periodRows(parts, months)
 for (const mv of parts) {
  for (const row of mv.rows) {
   if (row.payroll || row.explanation?.status !== 'confirmed') continue
   const ids = row.explanation.citationIds ?? [], visible = new Set(row.citations.map(source => source.id))
   requireThat(Array.isArray(ids) && ids.every((id: unknown) => typeof id === 'string' && visible.has(id)), 'An explanation citation changed; review its sources before publishing', 409)
  }
 }
 const forecast = all(s, 'scenario').find(x => x.id === pack.forecast)!
 const forecastCalc = await workingCalculation(c, forecast.id, forecast.actualsThrough)
 const budget = await snapshot(c.db, forecast.budgetSnapshot)
 const fiscalStart = addMonths(w.planStart, Math.floor(monthsBetween(w.planStart, last) / 12) * 12)
 const ytd = range(fiscalStart, 12).filter(m => m <= last)
 const budgetCovers = (m: string) => budget.body.calculation.currency === forecastCalc.currency && budget.body.calculation.months.includes(m)
 const hasBudget = months.every(budgetCovers), hasYearBudget = ytd.every(budgetCovers)
 const reportLines: Data[] = [...new Map([...allLines(s), ...budget.body.lines].map(l => [l.id, l])).values()]
 const total = (calc: Data, id: string, ms: string[]) => sum(ms.map(m => calc.lineTotals[id]?.[m] ?? 0))
 const lineRows = reportLines.map(l => ({ line: l.name, type: l.type, actual: total(forecastCalc, l.id, months), budget: hasBudget ? total(budget.body.calculation, l.id, months) : null, ytdActual: total(forecastCalc, l.id, ytd), ytdBudget: hasYearBudget ? total(budget.body.calculation, l.id, ytd) : null }))
 const profitOf = (calc: Data) => { const rows = calc.profit.filter((p: Data) => months.includes(p.month)); return rows.length === 1 ? rows[0] : { month: last, ...Object.fromEntries(['revenue', 'costOfSales', 'operatingExpenses', 'grossMargin', 'profit'].map(k => [k, sum(rows.map((r: Data) => r[k]))])) } }
 const batches = all(s, 'batch').filter(x => x.status === 'accepted' && x.entity === entity && x.periods.some((p: string) => months.includes(p))).map(x => ({ file: x.file, sha256: x.sha256, rows: x.accepted, acceptedBy: x.acceptedBy, acceptedAt: x.acceptedAt }))
 const cashRow = (m: string) => forecastCalc.cash.find(x => x.month === m)
 const budgetCash = (m: string) => budgetCovers(m) ? budget.body.calculation.cash.find((b: Data) => b.month === m)?.closing ?? null : null
 const headcount = (calc: Data, m: string) => sum(Object.values(calc.headcount as Record<string, Record<string, number>>).map(byMonth => byMonth[m] ?? 0))
 const revenueIds = reportLines.filter(l => l.type === 'revenue').map(l => l.id)
 // Stripe accepts one account-wide total per forecast month. Other planning
 // drivers do not imply missing Stripe coverage or an entity breakdown.
 const accepted = forecastModel.inputs.revenue
  .filter(r => ['customers', 'seats'].includes(r.kind) && r.start <= last && revenueIds.includes(r.line))
  .flatMap(r => r.billingActuals?.[last] ? [r.billingActuals[last]] : [])
 const billing = !entity && accepted.length === 1 ? accepted[0] : undefined
 const billingCurrency = billing?.currency ?? (billing && all(s, 'billing-review').find(r => r.digest === billing.digest)?.currency)
 const arr = billingCurrency === forecastCalc.currency ? billing.arrCents : null
 const missingActuals = forecastCalc.months.some(m => m <= last && forecastCalc.warnings.includes(`${monthLabel(m)} is closed but has no accepted actuals`))
 const finalCash = cashRow(last)
 const trailingCash = forecastCalc.cash.filter(m => m.month <= last).slice(-3)
 const cash = missingActuals || !finalCash || finalCash.incompleteReasons?.length ? undefined : finalCash
 const runway = cash && trailingCash.every(m => !m.incompleteReasons?.length)
  ? cashHealth(trailingCash, forecastCalc.actualsThrough, forecastCalc.currency).months.at(-1)
  : undefined
 const chartMonths = ytd
 const budgetProfit = hasBudget ? profitOf(budget.body.calculation) : null
 const numbers = {
  currency: forecastCalc.currency,
  periodDates: { from: parts[0].period.startDate, through: parts.at(-1)!.period.endDate },
  presentation: { locale: w.locale, timeZone: w.timeZone, dateFormat: w.dateFormat },
  versionComparison: { currency: forecastCalc.currency, versions: v.versions, rows: v.rows.map(r => ({ key: r.key, lineName: r.lineName, departmentName: r.departmentName, actual: r.actual, comparisons: r.comparisons })) },
  budget: { ...v.budget, available: hasBudget }, forecast: v.forecast, priorForecast: v.priorForecast,
  keptForecasts: parts.map(p => p.keptForecast),
  lines: lineRows, profit: { month: profitOf(forecastCalc), budget: budgetProfit },
  kpis: [
   { key: 'revenue', label: 'Revenue', actual: sum(lineRows.filter(l => l.type === 'revenue').map(l => l.actual)), budget: budgetProfit?.revenue ?? null, unit: 'money' },
   { key: 'grossMargin', label: 'Gross margin', actual: profitOf(forecastCalc).grossMargin, budget: budgetProfit?.grossMargin ?? null, unit: 'money' },
   { key: 'profit', label: 'Profit', actual: profitOf(forecastCalc).profit, budget: budgetProfit?.profit ?? null, unit: 'money' },
   { key: 'closingCash', label: 'Closing cash', actual: cashRow(last)?.closing ?? null, budget: budgetCash(last), unit: 'money' },
   { key: 'headcount', label: 'Planned headcount', actual: headcount(forecastCalc, last), budget: budget.body.calculation.months.includes(last) ? headcount(budget.body.calculation, last) : null, unit: 'count' },
   { key: 'arr', label: 'ARR', actual: arr, unit: 'money' },
   { key: 'burn', label: 'Net burn', actual: cash ? cash.payments - cash.collections : null, unit: 'money' },
   { key: 'runway', label: 'Runway', actual: runway?.runwayBasis === 'cash-exhausted' ? 0 : runway?.runwayHundredths ?? null, unit: 'months' },
  ],
  charts: [
   { id: 'revenue', title: hasYearBudget ? 'Revenue by month, actual against budget' : 'Revenue by month, actual', kind: 'bars', months: chartMonths, series: [
    { name: 'Actual', values: chartMonths.map(m => sum(revenueIds.map(id => forecastCalc.lineTotals[id]?.[m] ?? 0))) },
    ...(hasYearBudget ? [{ name: 'Budget', values: chartMonths.map(m => sum(revenueIds.map(id => budget.body.calculation.lineTotals[id]?.[m] ?? 0))) }] : [])] },
   { id: 'cash', title: hasYearBudget ? 'Closing cash by month, forecast against budget' : 'Closing cash by month, forecast', kind: 'bars', months: chartMonths, series: [
    { name: 'Forecast', values: chartMonths.map(m => cashRow(m)?.closing ?? 0) },
    ...(hasYearBudget ? [{ name: 'Budget', values: chartMonths.map(m => budgetCash(m) ?? 0) }] : [])] },
  ],
  ...(forecastCalc.formulaValues?.length ? { nativeDefinitions: { scenario: { id: forecast.id, name: forecast.name, revision: forecast.revision }, inputs: all(s, 'formula').filter(f => f.scenario === forecast.id), formulaValues: forecastCalc.formulaValues, sources: forecastCalc.nativeSources ?? {} } } : {}),
  ...(forecastCalc.contracts ? { contracts: { ...forecastCalc.contracts, rows: [], invoices: [] }, balanceSheet: forecastCalc.balanceSheet, cashFlow: forecastCalc.cashFlow } : {}),
  ...(forecastCalc.workingCapital ? { workingCapital: { ...forecastCalc.workingCapital, rows: [], issues: [] } } : {}),
  ...(forecastCalc.financing ? { financing: aggregateFinancing(forecastCalc.financing) } : {}),
  assets: forecastCalc.months.map(month => ({ month, ...Object.fromEntries(['openingBookValue', 'depreciation', 'disposalBookValue', 'closingBookValue', 'capex', 'disposalProceeds'].map(key => [key, (forecastCalc.assets ?? []).filter(a => a.month === month).reduce((n, a) => n + Number(a[key as keyof typeof a]), 0)])) })),
  cash: forecastCalc.cash.map(m => ({ ...(m.incompleteReasons ? { incompleteReasons: m.incompleteReasons } : {}), month: m.month, closing: m.closing, budget: budgetCash(m.month) })),
  // Pack audience projections omit private native definitions and individual pay detail.
  variances: v.rows.map(r => ({ line: r.lineName, department: r.departmentName, actual: r.actual, budget: r.budget, priorForecast: r.priorForecast, variance: r.variance, forecastVariance: r.forecastVariance, favourable: r.favourable,
   explanation: !r.payroll && r.explanation?.status === 'confirmed' ? { text: r.explanation.text, status: r.explanation.status, citationIds: r.explanation.citationIds ?? [], confirmedBy: r.explanation.confirmedBy ?? null } : null,
   evidence: r.payroll ? [] : r.citations.map((x: Data) => `${x.file} line ${x.line}`) })),
  sources: batches,
 }
 const figures = { currency: numbers.currency, lines: numbers.lines, profit: numbers.profit, cash: numbers.cash, kpis: numbers.kpis, charts: numbers.charts, versions: numbers.versionComparison, keptForecasts: numbers.keptForecasts, variances: numbers.variances.map(r => [r.line, r.department, r.actual, r.budget, r.priorForecast, r.evidence]), balanceSheet: numbers.balanceSheet ?? null, cashFlow: numbers.cashFlow ?? null, contracts: numbers.contracts?.months ?? null, sources: batches.map(b => [b.file, b.sha256]) }
 return { numbers, fingerprint: await sha256(JSON.stringify([months, pack.template ?? 'default', figures])), departments: allDepartments(s).length }
}

const SECTION_KEYS: Record<PackSection, string[]> = {
 statements: ['lines', 'profit', 'cash', 'balanceSheet', 'cashFlow', 'financing', 'assets'],
 kpis: ['kpis'], charts: ['charts'], commentary: ['variances', 'versionComparison', 'keptForecasts'], decisions: [], appendix: ['contracts', 'workingCapital', 'sources'],
}
/** Keeps only the sections the template names; budget, forecast and native definitions are provenance and always stay. */
export function templateBody(numbers: Data, sections: readonly string[]): Data {
 const dropped = new Set(PACK_SECTIONS.filter(s => !sections.includes(s)).flatMap(s => SECTION_KEYS[s]))
 const body: Data = {}
 for (const [k, value] of Object.entries(numbers)) if (!dropped.has(k)) body[k] = value
 return body
}
