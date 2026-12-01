import { entityDimensions } from './entity-scope'
import { dimensionAccess, requireDimensionAccess, validateDimensions } from './dimensions'
import { requireMember, requirePayDetail } from './access'
import { workingCalculation } from './calculation'
import type { Context } from './context'
import type { Calculation } from './engine'
import { gridAmounts } from './grid-math'
import { historyOverlay } from './history-sources'
import { requireEditable, scenarioInputs } from './model'
import { addMonths } from './months'
import { bump } from './plan'
import { scenarioAccess } from './scenario-access'
import { cents } from './units'
import { Fault, get, integer, optionalText, put, remove, requireThat, text, uid, type Data } from './types'

const NEW_ROW = 'new'
const digest = async (value: unknown) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value))))].map(n => n.toString(16).padStart(2, '0')).join('')
const address = (cell: Data) => cell.address ? String(cell.address).slice(0, 100) : `${cell.schedule}:${cell.month}`
const cellKey = (cell: Data) => `${cell.schedule}:${cell.month}`

/** Restrictions common to grid edits and the Excel input picker. */
export function gridCellRestrictions(c: Context, sc: Data, calc: Calculation) {
 const months = new Set(calc.months)
 const group = (row: Data) => `${row.line}:${row.department}`
 const history = new Set(scenarioInputs(c.s, sc.id, 'schedule').filter(row => row.history).map(group))
 const calculated = new Set(calc.cells.filter(cell => cell.basis === 'actual' || cell.sources.some(source => source.kind !== 'schedule')).map(cell => `${group(cell)}:${cell.month}`))
 return (row: Data, month: string): { message: string; status?: number } | undefined => {
  if (row.workbookOrigin && row.provenance?.formulas?.[month]) return { message: 'This is a workbook formula; edit its source driver', status: 409 }
  if (!months.has(month)) return { message: 'The month is outside this plan' }
  if (sc.actualsThrough && month <= sc.actualsThrough) return { message: 'Closed actuals cannot be typed over' }
  if (row.history || history.has(group(row))) return { message: 'This cell is calculated from actuals; read its trace' }
  if (calculated.has(`${group(row)}:${month}`)) return { message: 'This cell is driver-calculated; read its trace' }
 }
}

function requireGridRow(c: Context, sc: Data, row: Data) {
 if (get(c.s, 'line', row.line).payroll) requirePayDetail(c.x)
 requireThat(row.scenario === sc.id, 'This row belongs to another scenario')
 requireEditable(c.s, c.x, sc, row.department)
 requireDimensionAccess(c.s, c.x, entityDimensions(c.s, sc.id, row.dimensions), row.department)
}

function draftSchedule(c: Context, sc: Data, row: Data): Data {
 return {
  id: NEW_ROW, scenario: sc.id, name: text(row.name, 'Schedule name'),
  line: get(c.s, 'line', row.line).id, department: get(c.s, 'department', row.department).id,
  dimensions: entityDimensions(c.s, sc.id, validateDimensions(c.s, row.dimensions)), values: {},
 }
}

/** Preview and apply use identical validation, with one exact-revision fenced save. */
export async function grid(c: Context, op: string, b: Data): Promise<Data | undefined> {
 if (!['grid-preview', 'grid-save', 'grid-undo'].includes(op)) return
 requireMember(c.x)
 const sc = scenarioAccess(c.s, c.x, b.scenario)
 requireThat(integer(b.revision, 'Reviewed scenario revision', 1, Number.MAX_SAFE_INTEGER) === sc.revision, 'The grid changed; reload before saving', 409)
 if (op === 'grid-undo') {
  const history = get(c.s, 'grid-history', sc.id, 'last grid save')
  requireThat(history.afterRevision === sc.revision, 'The scenario changed since its last grid save', 409)
  for (const row of history.before) {
   requireGridRow(c, sc, get(c.s, 'schedule', row.id))
   requireGridRow(c, sc, row)
  }
  if (history.created) requireGridRow(c, sc, get(c.s, 'schedule', history.created))
  for (const row of history.before) put(c.s, 'schedule', row.id, row)
  if (history.created) remove(c.s, 'schedule', history.created)
  remove(c.s, 'grid-history', sc.id)
  bump(c, sc, op, sc.id, { cells: history.cells })
  return get(c.s, 'scenario', sc.id)
 }
 const calc = await workingCalculation(c, sc.id)
 const restriction = gridCellRestrictions(c, sc, calc)
 const supplied = b.operation ? b.cells : b.changes
 requireThat(Array.isArray(supplied) && supplied.length > 0 && supplied.length <= 5000, 'Choose 1 to 5000 grid cells')
 requireThat(!b.newRow || supplied.some(cell => cell?.schedule === NEW_ROW), 'Enter at least one cell in the new row')
 const refused: Data[] = [], rows: Data[] = [], seen = new Set<string>()
 let draft: Data | undefined
 for (const cell of supplied) {
  try {
   requireThat(cell && typeof cell === 'object', 'Choose a cell')
   requireThat(!seen.has(cellKey(cell)), 'A cell appears twice'); seen.add(cellKey(cell))
   const row = cell.schedule === NEW_ROW && b.newRow ? (draft ??= draftSchedule(c, sc, b.newRow)) : get(c.s, 'schedule', cell.schedule)
   requireGridRow(c, sc, row)
   const blocked = restriction(row, cell.month)
   if (blocked) throw new Fault(blocked.status ?? 400, blocked.message)
   requireThat(!b.operation || !row.subrows?.[cell.month]?.length, 'Edit or clear split sub-rows before applying a selection operation')
   rows.push(row)
  } catch (error) {
   if (!(error instanceof Fault)) throw error
   refused.push({ address: address(cell ?? {}), error: error.message })
  }
 }
 let changes: Data[] = []
 if (!refused.length) {
  try {
   let values: number[] | undefined
   if (b.operation) {
    const history = b.operation === 'prior-year' ? await historyOverlay(c, supplied.map((cell: Data) => addMonths(cell.month, -12)),sc.id) : null
    const prior = supplied.map((cell: Data, i: number) => {
     if (!history) return 0
     const month = addMonths(cell.month, -12)
     requireThat(!history.blockedMonths.includes(month) && !history.missingMonths.includes(month), `Prior-year actuals unavailable for ${address(cell)}`, 409)
     const source = history.cells.find(p => p.line === rows[i].line && p.department === rows[i].department && p.month === month)
     const visible = (source?.dimensionSources ?? (source ? [source] : []))
      .filter(part => dimensionAccess(c.s, c.x, part.dimensions, rows[i].department))
     requireThat(visible.length, `Missing prior-year actual cell for ${address(cell)}`, 409)
     return visible.reduce((sum, part) => sum + part.amount, 0)
    })
    values = gridAmounts(b, supplied.map((cell: Data, i: number) => rows[i].values[cell.month] ?? 0), prior)
   }
   changes = supplied.map((cell: Data, i: number) => {
    const row = rows[i]
    const note = cell.note === undefined ? row.notes?.[cell.month] ?? '' : optionalText(cell.note, 'Cell note', 2000)
    const splits = cell.subrows === undefined ? row.subrows?.[cell.month] ?? [] : cell.subrows
    requireThat(Array.isArray(splits) && splits.length <= 100, `Use at most 100 split rows for ${address(cell)}`)
    const subrows = cell.subrows === undefined ? splits : splits.map((part: Data) => ({ name: text(part.name, 'Split name'), amount: cents(part.amount, 'Split amount', { negative: true }) }))
    requireThat(new Set(subrows.map((part: Data) => part.name.toLowerCase())).size === subrows.length, 'Split names must be distinct')
    const total = subrows.reduce((sum: number, part: Data) => sum + part.amount, 0)
    const value = values?.[i] ?? (cell.value === undefined && subrows.length ? total : cents(cell.value, `Value for ${address(cell)}`, { negative: true }))
    requireThat(Number.isSafeInteger(value) && Math.abs(value) <= 1e13, 'Grid amount is too large')
    requireThat(!subrows.length || value === total, `Split amounts must sum to the cell at ${address(cell)}`)
    return { schedule: row.id, month: cell.month, value, note, subrows }
   })
  } catch (error) {
   if (!(error instanceof Fault)) throw error
   refused.push({ address: supplied.map(address).join(', '), error: error.message })
  }
 }
 const fingerprint = await digest({ scenario: sc.id, revision: sc.revision, newRow: draft, changes, refused })
 if (op === 'grid-preview') {
  const newRow = draft && !refused.length
   ? { name: draft.name, line: draft.line, department: draft.department, dimensions: draft.dimensions }
   : undefined
  return { revision: sc.revision, changes, refused, fingerprint, newRow }
 }
 requireThat(!refused.length, refused.map(r => `${r.address}: ${r.error}`).join('; '), 400)
 requireThat(b.fingerprint === fingerprint, 'Preview these exact changes before applying them', 409)
 const before = [...new Map(rows.filter(row => row !== draft).map(row => [row.id, row])).values()]
 const created = draft ? uid() : undefined
 if (draft && created) put(c.s, 'schedule', created, { ...draft, originId: created })
 for (const change of changes) {
  if (created && change.schedule === NEW_ROW) change.schedule = created
  const row = get(c.s, 'schedule', change.schedule)
  put(c.s, 'schedule', row.id, { ...row, values: { ...row.values, [change.month]: change.value }, notes: { ...row.notes, [change.month]: change.note }, subrows: { ...row.subrows, [change.month]: change.subrows }, gridRevisions: { ...row.gridRevisions, [change.month]: { revision: sc.revision + 1, by: c.x.actor.email, at: c.now } } })
 }
 put(c.s, 'grid-history', sc.id, { scenario: sc.id, afterRevision: sc.revision + 1, before, created, cells: changes.map(address) })
 bump(c, sc, op, sc.id, { cells: changes.map(address), fingerprint })
 return { scenario: get(c.s, 'scenario', sc.id), changes }
}
