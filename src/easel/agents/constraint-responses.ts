import { agentEnabled, requireAgent } from './governance'
// AGENT-002: three to five responses that restore a broken constraint, found
// only among the levers finance marked adjustable. Every response is
// recalculated in full before it is offered and created as a draft proposal
// bound to the forecast revision it was searched on; the owner picks one (and
// finance promotes that exact revision through the ordinary proposal doors) or
// rejects them all with a reason. The agent never changes the plan itself.
import { requireCapability, requireFinance } from '../access'
import type { Context } from '../context'
import type { Calculation } from '../engine'
import { scenarioInputs } from '../model'
import { addMonths } from '../months'
import { plan } from '../plan'
import { cents, formatMoney, mulDiv } from '../units'
import { find, get, put, remove, requireThat, text, type Data } from '../types'
import { constraints, evaluator, restored } from './agent-evaluate'
import { applyLever, creditDrawMonth, LEVER_UNIT, levers, type DrawWindow, type LeverKind } from './levers'
import { CONSTRAINTS } from './constraint-watch'

const MAX_EVALUATIONS = 700, MAX_RESPONSES = 5, WANT = 3
const KINDS = ['revenue', 'position', 'expense', 'debt'] as const

type Candidate = { lever: Data; draw?: DrawWindow; boundByCashGap?: boolean }
type Level = Candidate & { level: number }
type Found = { levels: Level[]; calc: Calculation; changes: string[]; load: number }

const incrementsToCover = (gap: number, increment: number) => Number((BigInt(gap) + BigInt(increment) - 1n) / BigInt(increment))
const revenue = (calc: Calculation, months: string[]) => calc.profit.filter(p => months.includes(p.month)).reduce((n, p) => n + p.revenue, 0)
const interestChange = (before: Calculation, after: Calculation, firstOpen: string) => (after.financing?.totals ?? []).reduce((sum, m, i) => sum + (m.month >= firstOpen ? m.interest - (before.financing?.totals[i]?.interest ?? 0) : 0), 0)
const cellAmounts = (calc: Calculation) => new Map(calc.cells.map(cell => [`${cell.line}|${cell.department}|${cell.month}`, cell.amount]))

export async function constraintCommands(c: Context, op: string, b: Data): Promise<Data | undefined> {
 if (!['constraint-check', 'constraint-respond', 'constraint-reject', 'department-limit-save', 'department-limit-delete'].includes(op)) return undefined
 if (op !== 'constraint-reject') requireAgent(c, 'responses')
 requireCapability(c.x, 'approvals', c.s); requireFinance(c.x)
 if (op === 'department-limit-save' || op === 'department-limit-delete') {
  requireAgent(c, 'constraints')
  const department = get(c.s, 'department', b.department)
  const month = text(b.month, 'Limit month', 7)
  requireThat(/^\d{4}-\d{2}$/.test(month) && Number(month.slice(5)) >= 1 && Number(month.slice(5)) <= 12, 'Choose a valid limit month')
  const id = `${department.id}:${month}`
  if (op === 'department-limit-delete') remove(c.s, 'department-limit', id)
  else put(c.s, 'department-limit', id, { department: department.id, month, limitCents: cents(b.limit, 'Department spending limit'), owner: c.x.actor.email, agreedAt: c.now })
  c.activity.push({ action: op, record: id, detail: { department: department.id, month } })
  return { saved: true }
 }
 if (op === 'constraint-check') {
  // The API runs the watch for this action after every command that can move a constraint.
  c.activity.push({ action: op, record: 'constraints', detail: {} })
  return { checked: true }
 }
 const item = get(c.s, 'decision-item', b.item, 'decision item')
 requireThat(!item.projection, 'Review the observed CRM change in Pipeline before acting on the official forecast', 409)
 if (op === 'constraint-reject') {
  requireThat(item.status === 'open', 'Only an open decision item can be rejected', 409)
  const reason = text(b.reason, 'Reason', 2000)
  for (const r of item.responses ?? []) {
   const p = find(c.s, 'scenario', r.proposal)
   if (p?.proposalStatus === 'draft' || p?.proposalStatus === 'submitted') put(c.s, 'scenario', p.id, { ...p, status: 'closed', proposalStatus: 'declined', declinedBy: c.x.actor.email, reason: `Constraint responses rejected: ${reason}` })
  }
  put(c.s, 'decision-item', item.id, { ...item, status: 'rejected', rejectedBy: c.x.actor.email, rejectedAt: c.now, rejectedReason: reason })
  c.activity.push({ action: op, record: item.id, detail: { reason } })
  return get(c.s, 'decision-item', item.id)
 }
 requireThat(item.constraint === 'cash-floor' || item.constraint === 'runway', 'Covenant and department items need a human-reviewed proposal; automatic responses cover cash and runway only', 409)
 requireThat(item.status === 'open', 'Only an open decision item gets responses', 409)
 requireThat(!(item.responses ?? []).some((r: Data) => ['draft', 'submitted'].includes(find(c.s, 'scenario', r.proposal)?.proposalStatus)), 'Responses already exist: promote one or reject them all first', 409)
 const forecast = get(c.s, 'scenario', item.forecast)
 requireThat(Number(b.revision) === forecast.revision && item.forecastRevision === forecast.revision, 'The forecast changed since this item was opened; check constraints again', 409)
 const firstOpen = forecast.actualsThrough ? addMonths(forecast.actualsThrough, 1) : '0000-00'
 const ev = await evaluator(c, forecast)
 const baseInputs = Object.fromEntries(KINDS.map(k => [k, ev.model.inputs[k]])) as Data
 const baseCalc = ev.run({}), futureMonths = baseCalc.months.filter(m => m >= firstOpen)
 const baseConstraints = constraints(c, baseCalc, forecast)
 const firstBreach = [baseConstraints.floorBreach, baseConstraints.runwayBreach].flatMap(breach => breach ? [breach.month] : []).sort()[0]
 const usable = levers(c).flatMap((lever): Candidate[] => {
  if (lever.kind !== 'credit-draw') return applyLever(baseInputs, lever, 1, firstOpen) ? [{ lever }] : []
  if (lever.scenario !== forecast.id || !firstBreach) return []
  const debt = baseInputs.debt.find((row: Data) => row.originId === lever.origin && row.debtKind === 'credit')
  if (!debt) return []
  const month = creditDrawMonth(debt, futureMonths[0], firstBreach)
  const funding = baseCalc.financing?.rows.find(r => r.originId === lever.origin && r.month === month)
  if (!month || !funding) return []
  const available = Math.min(lever.capCents, funding.limit - funding.opening - funding.draw)
  const max = Number(BigInt(available) / BigInt(lever.incrementCents))
  const draw = { month, months: baseCalc.months, currency: baseCalc.currency }
  const bounded = { ...lever, max }
  if (!applyLever(baseInputs, bounded, 1, firstOpen, draw)) return []
  return [{ lever: bounded, draw, boundByCashGap: debt.amortization === 'interest-only' && !ev.model.inputs['tax-policy']?.length }]
 })
 requireThat(usable.length > 0, 'Mark at least one input that can still change this forecast as an adjustable lever', 409)
 let evaluations = 0
 const attempt = (levels: Level[]) => {
  evaluations++
  let inputs = baseInputs; const changes: string[] = []
  for (const { lever, level, draw } of levels) { const applied = applyLever(inputs, lever, level, firstOpen, draw); if (!applied) return null; inputs = applied.inputs; changes.push(applied.change) }
  const calc = ev.run(inputs)
  return { calc, changes }
 }
 const firstRestoring = (candidate: Candidate, other?: Level): Found | null => {
  const { lever } = candidate
  const step = ['hire-start', 'credit-draw'].includes(lever.kind) ? 1 : 5
  const increment = candidate.boundByCashGap ? lever.incrementCents : 0
  // Without tax offsets or amortization, extra borrowing can improve closing
  // cash by at most its own amount. Interest only increases and so do repayments.
  let level = increment && !other ? Math.max(1, incrementsToCover(baseConstraints.floorBreach?.gapCents ?? 0, increment)) : Math.min(step, lever.max)
  while (level <= lever.max && evaluations < MAX_EVALUATIONS) {
   const option = { ...candidate, level }
   const levels = other ? [other, option] : [option]
   const result = attempt(levels)
   if (result) {
    const check = constraints(c, result.calc, forecast)
    if (restored(check)) return { ...result, levels, load: levels.reduce((n, l) => n + mulDiv(l.level, 10000, l.lever.max), 0) }
    if (increment) {
     level += Math.max(1, incrementsToCover(check.floorBreach?.gapCents ?? 0, increment))
     continue
    }
   }
   // Additional principal can only make an invalid interest-only schedule worse.
   if (!result && increment) break
   if (level === lever.max) break
   level = Math.min(lever.max, level + step)
  }
  return null
 }
 const found: Found[] = [], solo = new Set<string>()
 for (const candidate of usable) {
  const f = firstRestoring(candidate)
  if (f) { found.push(f); solo.add(candidate.lever.id) }
 }
 if (found.length < WANT) {
  const rest = usable.filter(l => !solo.has(l.lever.id))
  for (let i = 0; i < rest.length && evaluations < MAX_EVALUATIONS; i++) for (let j = 0; j < rest.length && evaluations < MAX_EVALUATIONS; j++) if (i !== j) for (const fraction of [25, 50, 75, 100]) {
   const level = Math.max(1, Math.ceil(rest[i].lever.max * fraction / 100))
   const f = firstRestoring(rest[j], { ...rest[i], level })
   if (f) found.push(f)
  }
 }
 requireThat(found.length > 0 || evaluations < MAX_EVALUATIONS, 'The response search reached its calculation limit before finding a feasible response. Try larger draw increments or narrower bounds.', 409)
 requireThat(found.length > 0, 'No combination of the adjustable levers restores this constraint within their bounds; widen a bound or mark another lever', 409)
 const unique = new Map<string, Found>()
 // One response per set of levers: the smallest total change that restores the constraint.
 for (const f of found) { const key = f.levels.map(l => l.lever.id).sort().join('|'), kept = unique.get(key); if (!kept || f.load < kept.load) unique.set(key, f) }
 const ranked = [...unique.values()].map(f => ({ f, forgone: revenue(baseCalc, futureMonths) - revenue(f.calc, futureMonths) })).sort((a, b) => a.f.load - b.f.load || a.forgone - b.forgone || a.f.changes.join().localeCompare(b.f.changes.join())).slice(0, MAX_RESPONSES)
 const money = (n: number) => formatMoney(n, baseCalc.currency)
 const beforeCells = cellAmounts(baseCalc)
 const responses: Data[] = []
 for (const [i, { f, forgone }] of ranked.entries()) {
  const k = constraints(c, f.calc, forecast)
  const additionalInterest = f.levels.some(l => l.draw) ? interestChange(baseCalc, f.calc, firstOpen) : undefined
  // The promotion request is also recorded in forecast activity. Keep facility names in the finance-only response.
  const summary = f.levels.map(({ lever, level, draw }, n) => draw ? `Draw ${money(level * lever.incrementCents)} on credit in ${draw.month}` : f.changes[n]).join('; ')
  const request = text(`Response ${i + 1} to ${CONSTRAINTS[item.constraint as keyof typeof CONSTRAINTS]}: ${summary}. Recalculated: lowest forecast cash ${money(k.lowest!.closingCents)} in ${k.lowest!.month}${k.minRunwayHundredths === null ? '' : `, shortest runway ${k.minRunwayHundredths / 100} months`}; revenue forgone ${money(forgone)}${additionalInterest === undefined ? '' : `; additional forecast interest ${money(additionalInterest)}`}. ${item.summary}`, 'Request', 2000)
  const proposal = (await plan(c, 'proposal-create', { from: forecast.id, revision: forecast.revision, name: `Response ${i + 1}: ${summary}`.slice(0, 200), request }))!
  const copied = Object.fromEntries(KINDS.map(kind => [kind, scenarioInputs(c.s, proposal.id, kind)])) as Data
  let revised = copied
  for (const { lever, level, draw } of f.levels) revised = applyLever(revised, lever, level, firstOpen, draw)!.inputs
  for (const kind of KINDS) copied[kind].forEach((row: Data, n: number) => { if (revised[kind][n] !== row) put(c.s, kind, row.id, revised[kind][n]) })
  const afterCells = cellAmounts(f.calc)
  const moved = [...new Set([...beforeCells.keys(), ...afterCells.keys()])].flatMap(key => {
   const before = beforeCells.get(key) ?? 0, after = afterCells.get(key) ?? 0
   const [line, department, month] = key.split('|')
   return after === before ? [] : [{ line, department, month, before, after }]
  })
  const response = {
   proposal: proposal.id, name: proposal.name, changes: f.changes,
   levers: f.levels.map(({ lever, level, draw }) => ({ lever: lever.id, level: draw ? level * lever.incrementCents : level, unit: LEVER_UNIT[lever.kind as LeverKind], ...(draw ? { month: draw.month } : {}) })),
   restores: true, newLowestCash: k.lowest, shortestRunwayHundredths: k.minRunwayHundredths,
   cost: { revenueForgoneCents: forgone, ...(additionalInterest === undefined ? {} : { additionalInterestCents: additionalInterest }) },
   movedCells: moved.length, moved: moved.slice(0, 20), changeLoadBps: f.load / f.levels.length,
  }
  put(c.s, 'scenario', proposal.id, { ...get(c.s, 'scenario', proposal.id), agentResponse: { item: item.id, ...response, moved: undefined } })
  responses.push(response)
 }
 put(c.s, 'decision-item', item.id, { ...item, responses, respondedAt: c.now, searched: { evaluations, levers: usable.length, forecastRevision: forecast.revision } })
 c.activity.push({ action: op, record: item.id, detail: { responses: responses.length, evaluations } })
 return get(c.s, 'decision-item', item.id)
}
