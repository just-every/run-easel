// AGENT-002 levers: the only inputs the agent may touch. Finance marks each
// one adjustable with a bound; an input that is not marked is never changed in
// any response. A lever names an input by its origin, so it follows the input
// into the draft proposal. A credit-line lever adds a draw in an open month.
import { requireCapability, requireFinance, requirePayDetail } from '../access'
import type { Context } from '../context'
import { calculateFinancing } from '../financing'
import { scenarioInputs } from '../model'
import { addMonths } from '../months'
import { all, choice, Fault, get, integer, put, remove, requireThat, text, uid, type Data } from '../types'
import { cents, formatMoney, mulDiv } from '../units'

export const LEVER_KINDS = ['hire-start', 'spend-cut', 'collection-days', 'pipeline-price', 'credit-draw'] as const
export type LeverKind = typeof LEVER_KINDS[number]
export const LEVER_INPUT = { 'hire-start': 'position', 'spend-cut': 'expense', 'collection-days': 'revenue', 'pipeline-price': 'revenue', 'credit-draw': 'debt' } as const
export const LEVER_UNIT: Record<LeverKind, string> = { 'hire-start': 'months', 'spend-cut': 'percent', 'collection-days': 'days', 'pipeline-price': 'percent', 'credit-draw': 'cents' }
const LIMIT: Record<Exclude<LeverKind, 'credit-draw'>, number> = { 'hire-start': 12, 'spend-cut': 100, 'collection-days': 120, 'pipeline-price': 100 }

export type Applied = { inputs: Data; change: string }
export type DrawWindow = { month: string; months: string[]; currency: string }

/** The input a lever names in a scenario's inputs, if it can still move. */
function target(inputs: Data, lever: Data, firstOpen: string) {
 const kind = LEVER_INPUT[lever.kind as LeverKind]
 const row = (inputs[kind] ?? []).find((r: Data) => r.originId === lever.origin)
 if (kind === 'debt') return row?.debtKind === 'credit' && row.maturity > firstOpen ? { kind, row } : null
 if (!row || row.start < firstOpen) return null
 if (lever.kind === 'spend-cut' && (!['recurring', 'one-off'].includes(row.kind) || !(row.amountCents > 0))) return null
 if (lever.kind === 'collection-days' && (row.kind !== 'contract' || !(row.dsoDays > 0))) return null
 if(lever.kind==='pipeline-price' && (!row.pipeline || row.pipeline.closed || !row.contractValueCents))return null
 return { kind, row }
}

const shiftDate = (date: string, months: number) => {
 const target = addMonths(date.slice(0, 7), months), last = new Date(Date.UTC(Number(target.slice(0, 4)), Number(target.slice(5, 7)), 0)).getUTCDate()
 return `${target}-${String(Math.min(Number(date.slice(8)), last)).padStart(2, '0')}`
}

export function creditDrawMonth(debt: Data, firstOpen: string, breachMonth: string) {
 // Draw as late as possible before the cash is needed. At maturity all
 // principal is due that month, and an amortizing facility can stop draws earlier.
 const dates = [breachMonth, addMonths(debt.maturity, -1)]
 if (debt.amortization === 'equal-principal') dates.push(debt.amortizationStart)
 const month = dates.sort()[0]
 return month >= firstOpen && month >= debt.start ? month : null
}

/** Applies a lever at a level; for credit draws a level counts whole increments. */
export function applyLever(inputs: Data, lever: Data, level: number, firstOpen: string, draw?: DrawWindow): Applied | null {
 const t = target(inputs, lever, firstOpen)
 if (!t || level < 1 || level > lever.max) return null
 let row = t.row, change: string
 if (t.kind === 'debt') {
  if (!draw) return null
  const amount = level * lever.incrementCents
  row = { ...row, drawsCents: { ...row.drawsCents, [draw.month]: (row.drawsCents[draw.month] ?? 0) + amount } }
  try { calculateFinancing([row], [], draw.months, draw.currency) } catch (e) {
   if (e instanceof Fault && e.status === 400) return null
   throw e
  }
  change = `${lever.label}: draw ${formatMoney(amount, draw.currency)} in ${draw.month}`
 } else if (lever.kind === 'hire-start') {
  const start = addMonths(row.start, level)
  row = { ...row, start, ...(row.plannedStartDate ? { plannedStartDate: shiftDate(row.plannedStartDate, level) } : {}), ...(row.end && row.end < start ? { end: start } : {}) }
  change = `${lever.label}: start ${row.start === t.row.start ? '' : `${t.row.start} → `}${start}`
 } else if (lever.kind === 'spend-cut') {
  const amountCents = mulDiv(t.row.amountCents, 100 - level, 100)
  row = { ...row, amountCents }
  change = `${lever.label}: cut ${level}%`
 } else if(lever.kind==='pipeline-price'){
  const amount=mulDiv(row.pipeline.sourceAmountCents,100+level,100)
  row={...row,contractValueCents:mulDiv(amount,row.pipeline.probabilityBps,10000),pipeline:{...row.pipeline,sourceAmountCents:amount,priceChangePercent:level}}
  change=`${lever.label}: planning price +${level}%; CRM deal ${row.pipeline.deal} is unchanged`
 } else {
  const dsoDays = Math.max(0, t.row.dsoDays - level)
  row = { ...row, dsoDays }
  const days = t.row.dsoDays - dsoDays
  change = `${lever.label}: collect ${days} ${days === 1 ? 'day' : 'days'} sooner`
 }
 return { inputs: { ...inputs, [t.kind]: inputs[t.kind].map((r: Data) => r === t.row ? row : r) }, change }
}

export function leverCommands(c: Context, op: string, b: Data): Data | undefined {
 if (op !== 'lever-save' && op !== 'lever-delete') return undefined
 requireCapability(c.x, 'approvals', c.s); requireFinance(c.x)
 if (op === 'lever-delete') {
  const lever = get(c.s, 'lever', b.id, 'lever')
  remove(c.s, 'lever', lever.id)
  c.activity.push({ action: op, record: lever.id, detail: { label: lever.label } })
  return { deleted: lever.id }
 }
 const kind = choice(b.kind, LEVER_KINDS, 'a lever kind')
 const forecast = get(c.s, 'scenario', b.scenario, 'forecast')
 requireThat(forecast.kind === 'forecast' && forecast.status === 'working' && !forecast.alternativeBudget, 'Levers are marked on the official working forecast', 409)
 const input = LEVER_INPUT[kind], inputs = { [input]: scenarioInputs(c.s, forecast.id, input) }
 const row = inputs[input].find((r: Data) => r.originId === b.origin)
 requireThat(row, 'Choose an input of that kind in the forecast', 404)
 if (kind === 'hire-start') requirePayDetail(c.x)
 const firstOpen = forecast.actualsThrough ? addMonths(forecast.actualsThrough, 1) : '0000-00'
 let bounds: Data
 if (kind === 'credit-draw') {
  requireThat(target(inputs, { kind, origin: row.originId }, firstOpen), 'Choose a credit line that can still draw', 409)
  const incrementCents = cents(b.increment, 'Draw increment'), capCents = cents(b.cap, 'Draw cap')
  requireThat(incrementCents > 0 && capCents >= incrementCents, 'The draw cap must allow at least one positive increment')
  bounds = { incrementCents, capCents }
 } else {
  bounds = { max: integer(b.max, `Largest ${LEVER_UNIT[kind]} change`, 1, LIMIT[kind]) }
  requireThat(target(inputs, { kind, origin: row.originId }, firstOpen), 'This input cannot move: it has started or has nothing to cut', 409)
 }
 const existing = all(c.s, 'lever').find(l => l.origin === row.originId && l.kind === kind && (kind !== 'credit-draw' || l.scenario === forecast.id))
 const id = existing?.id ?? uid()
 put(c.s, 'lever', id, { kind, origin: row.originId, label: text(b.label ?? (row.title ?? row.name), 'Lever label', 120), ...bounds, scenario: forecast.id, savedBy: c.x.actor.email, savedAt: c.now })
 c.activity.push({ action: op, record: id, detail: { kind, ...(kind === 'credit-draw' ? {} : bounds) } })
 return get(c.s, 'lever', id)
}
export const levers = (c: Context) => all(c.s, 'lever').sort((a, b) => a.label.localeCompare(b.label))
