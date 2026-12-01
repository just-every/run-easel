// Excel uses native session authority and the same filtered model and grid save.
import { dimensionAllowed, requireDepartment, requireMember, seesDepartmentDetail } from './access'
import { workingCalculation } from './calculation'
import type { Context } from './context'
import { grid, gridCellRestrictions } from './grid'
import { scenarioCurrency, scenarioInputs } from './model'
import { officeReport } from './office-report'
import { plan } from './plan'
import { canSeeScenario, scenarioAccess } from './scenario-access'
import { formatHundredths } from './units'
import { scenarioView } from './views'
import { all, find, get, integer, requireThat, type Data } from './types'

export async function excelValues(c: Context, id: string, input: Data) {
 requireThat(!c.x.actor.sheetAddon, 'Use the Google Sheets add-on door', 403)
 return spreadsheetValues(c, id, input)
}

export async function spreadsheetValues(c: Context, id: string, input: Data) {
 requireMember(c.x)
 requireThat(!c.x.actor.token, 'Use your signed-in session for Excel reads', 403)
 const view = await scenarioView(c, id)
 const select = (items: Data[], selector: unknown, label: string) => {
  const matches = items.filter(item => item.id === selector || item.name === selector)
  requireThat(matches.length === 1, `Choose one available ${label}`, 409)
  return matches[0].id
 }
 const line = select(view.lines, input.line, 'line')
 const department = select(view.departments, input.department, 'department')
 requireThat(view.calculation.months.includes(String(input.month)), 'The month is outside this plan', 409)
 const cells = view.calculation.cells.filter(cell => cell.line === line && cell.department === department && cell.month === input.month)
 requireThat(cells.length === 1, 'This cell is unavailable in your current view', 409)
 // No input, source, trace, name or compensation detail crosses this door.
 return { scenario: id, revision: view.scenario.revision, currency: view.calculation.currency, line, department, month: input.month, amount: cells[0].amount }
}

export async function excelReport(c: Context, id: string, input: Data) {
 requireMember(c.x)
 requireThat(!c.x.actor.token, 'Use your signed-in session for Excel reads', 403)
 const report = await officeReport(c, id, { ...input, kind: 'table' })
 return { table: report.table, currency: report.currency, revision: report.revision }
}

const workingBudget = (sc: Data) => sc.kind === 'budget' && sc.status === 'working' && !sc.sandbox

function writeMode(c: Context, source: Data, department: string) {
 const submission = find(c.s, 'submission', `${source.id}|${department}`)
 if (c.x.role !== 'contributor') return 'entry'
 if (source.kind !== 'budget' || ['submitted', 'reviewing'].includes(submission?.status)) return 'proposal'
 if (['requested', 'returned'].includes(submission?.status)) return 'entry'
 return null
}

export async function excelWriteTargets(c: Context, id?: string) {
 const { s, x } = c
 requireMember(x)
 requireThat(!x.actor.token && !x.actor.sheetAddon, 'Use your signed-in session for Excel write-back', 403)
 requireThat(x.role !== 'viewer', 'Viewers cannot write back', 403)
 const budget = (sc: Data) => ({ id: sc.id, name: sc.name, revision: sc.revision })
 if (id === undefined) return { budgets: all(s, 'scenario').filter(sc => workingBudget(sc) && canSeeScenario(x, sc)).map(budget) }

 const sc = scenarioAccess(s, x, id)
 requireThat(workingBudget(sc), 'Choose a working budget for Excel write-back', 409)
 const rows = scenarioInputs(s, sc.id, 'schedule').flatMap(row => {
  if (!seesDepartmentDetail(x, row.department) || (x.role === 'contributor' && !x.departments.includes(row.department))) return []
  const line = get(s, 'line', row.line)
  if (line.payroll && !x.payDetail) return []
  const tags = row.dimensions
  if (!dimensionAllowed(s, x, tags, false, row.department) || !dimensionAllowed(s, x, tags, true, row.department)) return []
  const mode = writeMode(c, sc, row.department)
  return mode ? [{ row, line, mode, tags }] : []
 })
 if (!rows.length) return { budget: budget(sc), currency: scenarioCurrency(s, sc), inputs: [] }
 const calc = await workingCalculation(c, sc.id)
 const restriction = gridCellRestrictions(c, sc, calc)
 const inputs = rows.flatMap(({ row, line, mode, tags }) => {
  const months = calc.months.filter(month => !row.subrows?.[month]?.length && !restriction(row, month))
  if (!months.length) return []
  const department = get(s, 'department', row.department).name
  const dimensions = Object.entries(tags).map(([dimension, member]) => `${get(s, 'dimension', dimension).name}: ${get(s, 'dimension-member', member).name}`)
  return [{ id: row.id, label: [row.name, department, line.name, ...dimensions].join(' · '), mode,
   months: months.map(month => ({ month, amount: row.values[month] === undefined ? null : formatHundredths(row.values[month]) })) }]
 })
 return { budget: budget(sc), currency: calc.currency, inputs }
}

export async function excelWrite(c: Context, op: string, b: Data): Promise<Data | undefined> {
 if (op !== 'excel-write') return
 requireThat(!c.x.actor.sheetAddon, 'Use the Google Sheets add-on door', 403)
 return spreadsheetWrite(c, b, 'Excel')
}

export async function spreadsheetWrite(c: Context, b: Data, channel: 'Excel' | 'Google Sheets'): Promise<Data> {
 requireMember(c.x)
 requireThat(!c.x.actor.token, `Use your signed-in session for ${channel} write-back`, 403)
 const source = scenarioAccess(c.s, c.x, b.scenario)
 const reviewedMode = channel === 'Excel' ? b.expectedMode : undefined
 requireThat(integer(b.revision, 'Reviewed scenario revision', 1, Number.MAX_SAFE_INTEGER) === source.revision,
  reviewedMode === undefined ? `The plan changed; refresh ${channel} before writing` : 'The plan changed. Reload budget inputs and review the change again.', 409)
 requireThat(source.status === 'working' && source.kind !== 'proposal' && !source.sandbox, `${channel} write-back requires a working plan; approved budgets and kept forecasts are read-only`, 409)
 const row = get(c.s, 'schedule', b.schedule)
 requireThat(row.scenario === source.id, 'This row belongs to another scenario', 409)
 requireDepartment(c.x, row.department)
 requireThat(c.x.role !== 'viewer', 'Viewers cannot write back', 403)
 const mode = writeMode(c, source, row.department)
 if (reviewedMode !== undefined) {
  requireThat(mode !== null && reviewedMode === mode, 'The submission status changed. Reload budget inputs and review the change again.', 409)
  requireThat(b.expectedCurrency === scenarioCurrency(c.s, source), 'The budget currency changed. Reload budget inputs and review the change again.', 409)
 }
 let target = source, targetRow = row
 if (mode === 'proposal') {
  target = (await plan(c, 'proposal-create', { from: source.id, name: `${channel} input change`, request: `Review the submitted ${channel} input change` }))!
  targetRow = all(c.s, 'schedule').find(r => r.scenario === target.id && r.originId === row.originId)!
  requireThat(targetRow, 'The input could not be copied to a proposal', 409)
 }
 const changes = [{ schedule: targetRow.id, month: b.month, value: b.value }]
 const request = { scenario: target.id, revision: target.revision, changes }
 const preview = (await grid(c, 'grid-preview', request))!
 requireThat(!preview.refused.length, preview.refused.map((r: Data) => r.error).join('; '), 409)
 const saved = (await grid(c, 'grid-save', { ...request, fingerprint: preview.fingerprint }))!
 if (target.id !== source.id) {
  const proposal = (await plan(c, 'proposal-submit', { id: target.id, summary: `${channel} write-back for finance review` }))!
  return { mode: 'proposal', proposal, targetRevision: source.revision }
 }
 return { mode: 'entry', ...saved }
}
