import { scopedReader } from './group-projections'
import { hasFullScope } from './access-grants'
import { filterCalculation } from './views'
import { ledgerEntity } from './ledger-scope'
import { scenarioAccess } from './scenario-access'
import { gaugeFreshness } from './gauge-freshness'
import { workingCalculation } from './calculation'
// Monthly review: actual against the approved budget and the forecast kept
// before the month closed, with the accepted rows and plan sources behind
// each difference. Drafts state what the evidence shows and mark anything
// else as an unconfirmed hypothesis; the department confirms the business
// explanation and finance publishes the pack.
import { requireCapability, requireDepartment, requireFinance, requireMember, seesPayDetail } from './access'
import { rowsFor, seesActualDetail } from './actuals-read'
import { actorNames } from './actor-names'
import { linkedProposal } from './decision-followup'
import { mentions } from './notify'
import type { Context } from './context'
import { type Calculation, type Cell, type Source } from './engine'
import { departments, lines, model, workspace } from './model'
import { addMonths, month as parseMonth, monthLabel } from './months'
import { periodForKey } from './fiscal-calendar'
import { snapshot } from './store'
import { packNumbers, packPeriod, templateBody } from './pack-body'
import { packTemplate, PACK_SECTIONS } from './pack-template'
import { versionComparison } from './version-comparison'
import { formatMoney } from './units'
import { all, find, get, key, put, requireThat, text, uid, type Access, type Data, type State } from './types'

const cellMap = (calc: Calculation, month: string) => new Map(calc.cells.filter(c => c.month === month).map(c => [`${c.line}|${c.department}`, c]))
const sameOrigin = (source: Source, cell?: Cell) => source.id
 ? cell?.sources.find(s => s.kind === source.kind && s.id === source.id && s.amount !== 0) : undefined
const hasPosition = (cell?: Cell) => cell?.sources.some(source => source.kind === 'position') === true
const MAX_EXPLANATION_CITATIONS = 100

// Existing IDs belong to the original, unbound forecast.
export function explanationId(forecast: Data, entity: string | undefined, month: string, rowKey: string) {
 return `${entity || forecast.alternativeBudget ? forecast.id + '|' : ''}${month}|${rowKey}`
}

// An explanation is shared at the forecast and department level, so reading or
// writing one requires the whole department slice of that forecast.
function withinExplanationScope(s: State, x: Access, forecast: Data, department: string, edit = false) {
 const entityTags = x.scenarioDimensions?.[forecast.id]
 if (!scopedReader(x)) {
  return !edit || !x.editGrants?.length || hasFullScope(s, { ...x, readGrants: x.editGrants }, entityTags, department)
 }
 return !!entityTags && hasFullScope(s, edit ? { ...x, readGrants: x.editGrants } : x, entityTags, department)
}

// At least 100 currency units and 2% of the absolute budget. With a zero
// budget, only the currency floor applies.
function materialVariance(variance: number, budget: number) {
 const amount = Math.abs(variance)
 return amount >= 10_000 && BigInt(amount) * 50n >= BigInt(Math.abs(budget))
}

export function forecastFor(s: State, month: string,scenario?:string) {
 parseMonth(month, 'Review month')
 const candidates=all(s,'scenario').filter(x=>x.kind==='forecast'&&!x.alternativeBudget)
 requireThat(scenario||candidates.length<=1,'Choose an explicit entity forecast for Review',409)
 const f=scenario?find(s,'scenario',scenario):candidates[0]
 requireThat(f?.kind==='forecast', 'Approve the budget first; the forecast opens then', 409)
 const w = workspace(s)
 requireThat(month >= w.planStart && month <= addMonths(w.planStart, (f.horizon ?? w.horizon) - 1), 'Choose a month inside this forecast', 409)
 const label = w.calendar && w.calendar !== 'calendar-month' ? periodForKey(w, month).label : monthLabel(month)
 requireThat(f.actualsThrough && month <= f.actualsThrough, `${label} is not closed yet`, 409)
 return f
}

/** Variance rows for a closed month, filtered before resolving source evidence. */
async function varianceProjection(c: Context, month: string, scenario?: string, rowKey?: string) {
 requireMember(c.x)
 requireThat(!scopedReader(c.x)||!!(scenario&&ledgerEntity(c.s,scenario)),'This view is unavailable for dimension-scoped access without an explicit entity forecast',403)
 const { s } = c
 const w = workspace(s)
 const forecast = forecastFor(s, month,scenario)
 scenarioAccess(s,c.x,forecast.id)
 const entity=ledgerEntity(s,forecast.id)
 const budget = await snapshot(c.db, forecast.budgetSnapshot)
 const prior = forecast.priorForecasts?.find((p: Data) => p.month === month)
 const priorBody = prior ? (await snapshot(c.db, prior.snapshot)).body : null
 if (priorBody) {
  requireThat((!priorBody.month || priorBody.month === month) && (!priorBody.scenario?.id || priorBody.scenario.id === forecast.id)
   && (!priorBody.calculation?.actualsThrough || priorBody.calculation.actualsThrough < month),
   `The saved copy for ${month} must belong to this forecast and precede the close of the month`, 409)
 }
 const priorCalc: Calculation | null = priorBody?.calculation?filterCalculation(c.x,priorBody.calculation,lines(s).filter(l=>l.payroll).map(l=>l.id),s):null
 const currentCalc = filterCalculation(c.x,await workingCalculation(c,forecast.id,month),lines(s).filter(l=>l.payroll).map(l=>l.id),s)
 const actual = cellMap(currentCalc, month)
 const comparison = await versionComparison(c, forecast, budget, currentCalc, month)
 const budgetCalc=filterCalculation(c.x,budget.body.calculation,lines(s).filter(l=>l.payroll).map(l=>l.id),s)
 const period = periodForKey(w, month)
 const label = period.weeks ? period.label : monthLabel(month)
 const keptAvailable = !!priorCalc && priorCalc.months.includes(month) && priorCalc.currency === currentCalc.currency
 const budgetAvailable = budgetCalc.months.includes(month) && budgetCalc.currency === currentCalc.currency
 const planned = cellMap(budgetCalc, month)
 const kept = priorCalc ? cellMap(priorCalc, month) : new Map<string, Cell>()
 const nextMonth = addMonths(month, 1)
 const adjacent = [nextMonth, addMonths(month, -1)].map(m => ({
  label: period.weeks ? periodForKey(w, m).label : monthLabel(m), cells: cellMap(budgetCalc, m),
 }))
 const keptNext = keptAvailable && priorCalc.months.includes(nextMonth) ? cellMap(priorCalc, nextMonth) : null
 const workingNext = keptNext && nextMonth > forecast.actualsThrough ? cellMap(currentCalc, nextMonth) : null
 const frozenBudget = cellMap(budget.body.calculation, month)
 const frozenPrior = priorBody?.calculation ? cellMap(priorBody.calculation, month) : null
 const payrollLines = new Set([...lines(s), ...budget.body.lines].filter(l => l.payroll).map(l => l.id))
 const lineById = new Map<string, Data>([...comparison.lines, ...lines(s), ...budget.body.lines].map(l => [l.id, l])), deptById = new Map<string, Data>([...comparison.departments, ...departments(s), ...budget.body.departments].map(d => [d.id, d]))
 const money = (n: number) => formatMoney(n, currentCalc.currency)
 const keys = rowKey === undefined ? new Set([...actual.keys(), ...planned.keys(), ...kept.keys(), ...comparison.keys]) : [rowKey]
 const rows = []
 for (const k of keys) {
  const [line, department] = k.split('|')
  // The calculations already contain only authorized slices. Department detail
  // controls their evidence below; viewers still receive the permitted sums.
  const a = actual.get(k)?.amount ?? 0
  const comparisons = comparison.comparisons(k, a)
  // Zero inside a version is meaningful. A missing period or a different
  // currency cannot be subtracted from this month's actual.
  const bud = budgetAvailable ? comparisons[0].amount : null
  const f = keptAvailable ? kept.get(k)?.amount ?? 0 : null
  if (a === 0 && !f && comparisons.every(v => !v.amount) && !actual.get(k)?.sources.some(s => s.kind === 'actual')) continue
  const l = lineById.get(line), d = deptById.get(department)
  const v = comparisons[0].variance
  const forecastVariance = f === null ? null : a - f
  const revenue = l?.type === 'revenue'
  const payroll = payrollLines.has(line) || hasPosition(frozenBudget.get(k)) || hasPosition(frozenPrior?.get(k))
  const detail = seesActualDetail(c.x, department, payroll)
  const citations = detail ? (await rowsFor(c.db,s,month,line,department,entity,c.x)) : []
  const planSources = detail ? (planned.get(k)?.sources ?? []).map(x => x.trace) : []
  const forecastSources = detail ? (kept.get(k)?.sources ?? []).map(x => x.trace) : []
  // A budgeted item in the neighbouring month that matches the difference
  // suggests timing. It stays a hypothesis until the department confirms it.
  const near = (amount: number) => v !== null && Math.sign(amount) === Math.sign(v) && Math.abs(v - amount) <= Math.max(100, Math.abs(v) / 20)
  const timingMatches = !v || !detail ? [] : adjacent.flatMap(({ cells, label }) =>
   (cells.get(k)?.sources ?? []).filter(src => near(src.amount) && !sameOrigin(src, planned.get(k))).map(source => ({ label, source })))
  const hypotheses = timingMatches.map(({ label, source }) => `Possibly timing: ${source.label} (${money(source.amount)}) is budgeted in ${label}. This is a hypothesis until the department confirms it.`)
  const planChanges: string[] = []
  if (detail && keptAvailable) {
   // Match only visible expense origins. A moved assumption is observable,
   // but does not establish why the accepted rows differed.
   for (const source of kept.get(k)?.sources ?? []) {
    if (source.kind !== 'expense' || !source.id || !source.amount) continue
    const origin = `${source.label} (${money(source.amount)}) in the kept forecast for ${label}`
    if (budgetAvailable && !sameOrigin(source, planned.get(k))) {
     for (const neighbour of adjacent) {
      const from = sameOrigin(source, neighbour.cells.get(k))
      if (from) planChanges.push(`${from.label} (${money(from.amount)}) in the approved budget for ${neighbour.label} is the same expense as ${origin}.`)
     }
    }
    const moved = sameOrigin(source, workingNext?.get(k))
    if (moved && !sameOrigin(source, keptNext?.get(k))) {
     planChanges.push(`${origin} is the same expense as ${moved.label} (${money(moved.amount)}) in the working forecast for ${adjacent[0].label}.`)
    }
   }
  }
  const favourable = !v ? null : revenue ? v > 0 : v < 0
  const direction = !v ? 'on budget' : `${v > 0 ? 'above' : 'below'} budget by ${money(Math.abs(v))} (${favourable ? 'favourable' : 'unfavourable'})`
  const budgetFact = bud === null ? `actual ${money(a)}. No comparable budget (${budgetCalc.currency !== currentCalc.currency ? 'different currency' : 'outside its horizon'})` : `actual ${money(a)} against budget ${money(bud)}, ${direction}`
  const observation = [
   `${l?.name ?? 'Unknown line'} · ${d?.name ?? 'No department'}, ${label}: ${budgetFact}.`,
   f === null ? 'No comparable forecast was kept for this month.' : `Actual minus the forecast kept before close: ${money(a)} − ${money(f)} = ${money(a - f)}.`,
   citations.length ? '' : detail ? 'No accepted rows map to this line and department.' : 'Row-level detail is restricted to finance and this department.',
  ].filter(Boolean).join(' ')
  const draft = [
   observation,
   citations.length ? `Actuals come from accepted rows including ${citations.slice(0, 3).map(r => `${r.file} line ${r.line} (${r.description || r.reference || r.account}, ${money(r.amount)})`).join('; ')}.` : '',
   detail && planSources.length ? `The budget came from: ${planSources.slice(0, 3).join(' | ')}.` : '',
   ...planChanges,
   ...hypotheses,
  ].filter(Boolean).join(' ')
  const id = explanationId(forecast, entity, month, k)
  const saved = find(s, 'explanation', id)
  const inScope = withinExplanationScope(s, c.x, forecast, department)
  const explanation: Data | null = saved && inScope && (!payroll || seesPayDetail(c.x, department)) ? { ...saved, ...(saved.citationIds ? { citationIds: detail ? saved.citationIds : [] } : {}), ...(saved.claims ? { claims: saved.claims.map((claim: Data) => ({ ...claim, citationIds: detail ? claim.citationIds : [] })) } : {}) } : null
  const canWriteExplanation = inScope && (c.x.role === 'finance' || c.x.role === 'contributor' && c.x.departments.includes(department)) &&
   withinExplanationScope(s, c.x, forecast, department, true)
  let suggestedExplanation = null
  if (!saved && !payroll && canWriteExplanation && citations.length && v !== null && bud !== null && materialVariance(v, bud)) {
   // Pack readers see confirmed text. Keep private ledger descriptions and
   // plan labels in the separately filtered Review evidence.
   const facts = `Evidence: Actual ${money(a)} against budget ${money(bud)}, ${direction}.`
   const timingMonths = timingMatches.filter(({ source }) => source.kind !== 'restricted' && source.kind !== 'position').map(match => match.label)
   const possibleCauses = [...new Set(timingMonths)].map(m =>
    `Hypothesis: An item budgeted for ${m} has a similar amount, so timing may explain the variance.`)
   suggestedExplanation = { text: [facts, ...possibleCauses].join('\n'), citationIds: citations.slice(0, MAX_EXPLANATION_CITATIONS).map(row => row.id) }
  }
  const explanationRevision = canWriteExplanation && explanation ? s.get(key('explanation', id))?.revision ?? null : null
  rows.push({ key: k, line, lineName: l?.name ?? line, lineType: l?.type, payroll, department, departmentName: d?.name ?? 'No department',
   actual: a, budget: bud, priorForecast: f, variance: v, forecastVariance, favourable, citations, planSources, forecastSources,
   observation, planChanges, hypotheses, draft, suggestedExplanation, explanation, explanationRevision, canWriteExplanation, comparisons })
 }
 return { rows, forecast, budget, prior, priorBody, currency: currentCalc.currency, versions: comparison.versions, label, period, budgetAvailable, keptAvailable }
}

export async function variance(c: Context, month: string, scenario?: string) {
 const { rows, forecast, budget, prior, priorBody, currency, versions, label, period, budgetAvailable, keptAvailable } = await varianceProjection(c, month, scenario)
 const cutoff = (key: string | null) => key ? periodForKey(workspace(c.s), key).endDate : null
 rows.sort((p, q) => Math.abs(q.variance ?? 0) - Math.abs(p.variance ?? 0) || p.key.localeCompare(q.key))
 const names = await actorNames(c.db, [budget.body.approvedBy?.email, ...rows.flatMap(row => [row.explanation?.writtenBy, row.explanation?.confirmedBy])])
 return {
  gaugeFreshness: [...(await gaugeFreshness(c, budget.body.inputs?.revenue ?? [], { months: [month] })).map(row => ({ ...row, version: 'Approved budget' })), ...(await gaugeFreshness(c, priorBody?.inputs?.revenue ?? [], { months: [month] })).map(row => ({ ...row, version: 'Prior forecast' }))],
  month, label, period, currency, rows, versions, actorNames: names,
  forecast: { id: forecast.id, name: forecast.name, revision: forecast.revision, actualsThrough: forecast.actualsThrough, actualsThroughDate: cutoff(forecast.actualsThrough) },
  budget: { snapshot: budget.id, sha256: budget.sha256, approvedBy: budget.body.approvedBy, approvedAt: budget.body.approvedAt, revision: budget.body.revision, currency: budget.body.calculation.currency, available: budgetAvailable },
  priorForecast: prior ? prior.snapshot : null,
  keptForecast: prior ? {
   month, snapshot: prior.snapshot, revision: priorBody?.scenario?.revision, currency: priorBody?.calculation?.currency,
   actualsThrough: priorBody?.calculation?.actualsThrough, actualsThroughDate: cutoff(priorBody?.calculation?.actualsThrough), available: keptAvailable,
  } : null,
 }
}

export async function varianceRow(c: Context, month: string, scenario: string, key: string) {
 const { currency, rows: [row] } = await varianceProjection(c, month, scenario, key)
 return row ? { month, currency, row } : null
}

/** AGENT-007: citations bind accepted rows visible in this exact variance, never client-supplied evidence. */
async function explanationCitations(c: Context, month: string, line: string, department: string, ids: unknown,scenario?:string): Promise<string[]> {
 if (ids === undefined) return []
 requireThat(Array.isArray(ids) && ids.length <= MAX_EXPLANATION_CITATIONS && ids.every(id => typeof id === 'string' && id.length > 0), `Citation IDs must be an array of at most ${MAX_EXPLANATION_CITATIONS} row IDs`)
 const unique = [...new Set(ids as string[])]
 if (!unique.length) return []
 const row = (await variance(c,month,scenario)).rows.find(row => row.line === line && row.department === department)
 const visible = new Set(row?.citations.map(row => row.id) ?? [])
 requireThat(unique.every(id => visible.has(id)), 'A citation is not an accepted row visible in this variance')
 return unique
}

export async function review(c: Context, op: string, b: Data): Promise<Data | undefined> {
 const { s, x } = c
 if (op === 'pack-action-department') {
  requireCapability(x, 'publishing', s)
  const pack = get(s, 'pack', b.pack)
  requireThat(pack.decisions.some((d: Data) => d.id === b.decision), 'Action not found', 404)
  const department = b.department ? get(s, 'department', b.department).id : ''
  const id = `${pack.id}|${b.decision}`
  put(s, 'pack-action-department', id, { pack: pack.id, decision: b.decision, department, by: x.actor.email, at: c.now })
  c.activity.push({ action: op, record: id, detail: { pack: pack.id, decision: b.decision, department } })
  return get(s, 'pack-action-department', id)
 }
 if (op === 'explanation' || op === 'explanation-confirm') {
  requireMember(x)
  const month = typeof b.month === 'string' ? b.month : ''
  const forecast=forecastFor(s,month,(b.scenario??b.forecast))
  scenarioAccess(s,x,forecast.id)
  const line = get(s, 'line', b.line).id
  const department = b.department ? get(s, 'department', b.department).id : ''
  requireDepartment(x, department)
  requireThat(withinExplanationScope(s, x, forecast, department) && withinExplanationScope(s, x, forecast, department, true), 'Variance explanations require full department access within this forecast', 403)
  const id = explanationId(forecast, ledgerEntity(s, forecast.id), month, `${line}|${department}`)
  const prior = find(s, 'explanation', id)
  const currentRevision = s.get(key('explanation', id))?.revision ?? null
  requireThat(b.expectedRevision === undefined || b.expectedRevision === currentRevision, 'The explanation changed. Reload Review to see the current version.', 409)
  if (op === 'explanation') {
   requireThat(!prior || prior.status !== 'confirmed' || x.role === 'finance', 'This explanation is confirmed; finance can reopen it', 409)
   const citationIds = await explanationCitations(c, month, line, department, b.citationIds,(b.scenario??b.forecast))
   put(s, 'explanation', id, { month, line, department, text: text(b.text, 'Explanation', 4000), citationIds, status: 'draft', writtenBy: x.actor.email, at: c.now })
   await mentions(c, b.text, department, `Variance explanation · ${month} · ${get(s, 'line', line).name}`, 'review', id)
  } else {
   requireThat(prior, 'Write the explanation first', 409)
   await explanationCitations(c, month, line, department, prior.citationIds,forecast.id)
   put(s, 'explanation', id, { ...prior, status: 'confirmed', confirmedBy: x.actor.email, confirmedAt: c.now })
  }
  c.activity.push({ action: op, record: id, detail: { month, line, department } })
  return get(s, 'explanation', id)
 }
 if (op === 'pack-create') {
  requireCapability(x, 'publishing', s)
  const month = typeof b.month === 'string' ? b.month : ''
  const forecast = forecastFor(s,month,(b.scenario??b.forecast))
  const period = await packPeriod(c, forecast, b), template = packTemplate(c, b.template), last = period.months.at(-1)!
  requireThat(!all(s, 'pack').some(p => p.month === last && p.forecast===forecast.id && p.status === 'draft' && (p.period ?? 'month') === period.period), `A draft pack for ${period.label} already exists`, 409)
  const id = uid(), draft = { months: period.months, forecast: forecast.id, template: template.id }
  const { fingerprint } = await packNumbers(c, draft)
  put(s, 'pack', id, { month: last, period: period.period, months: period.months, label: period.label, forecast: forecast.id, status: 'draft', title: `${period.label} review`, template: template.id, sections: template.sections, decisions: [], generated: { fingerprint, at: c.now, by: x.actor.email }, refreshes: [], createdBy: x.actor.email, createdAt: c.now })
  c.activity.push({ action: op, record: id, detail: { month: last, period: period.period, template: template.id } })
  return get(s, 'pack', id)
 }
 if (op === 'pack-refresh') {
  requireCapability(x, 'publishing', s)
  const pack = get(s, 'pack', b.pack)
  requireThat(pack.status === 'draft', 'A published pack cannot be refreshed; start a new pack for the period', 409)
  const { fingerprint } = await packNumbers(c, pack)
  const changed = fingerprint !== pack.generated?.fingerprint
  const forecast = get(s, 'scenario', pack.forecast), entity = ledgerEntity(s, forecast.id)
  const commentary = all(s, 'explanation').filter(e => (pack.months ?? [pack.month]).includes(e.month) &&
   e.id === explanationId(forecast, entity, e.month, `${e.line}|${e.department}`)).length
  put(s, 'pack', pack.id, { ...pack, generated: { fingerprint, at: c.now, by: x.actor.email }, refreshes: [...(pack.refreshes ?? []), { at: c.now, by: x.actor.email, before: pack.generated?.fingerprint ?? null, after: fingerprint, changed }] })
  c.activity.push({ action: op, record: pack.id, detail: { changed, commentaryKept: commentary } })
  return { pack: get(s, 'pack', pack.id), changed, commentaryKept: commentary }
 }
 if (op === 'pack-decision') {
  requireCapability(x, 'publishing', s)
  const pack = get(s, 'pack', b.pack)
  requireThat(pack.status === 'draft', 'A published pack cannot change; record follow-up on its actions', 409)
  const proposal = b.proposal ? linkedProposal(s, pack.forecast, b.proposal).id : ''
  const decision = { id: uid(), department: b.department ? get(s, 'department', b.department).id : '', text: text(b.text, 'Decision or action', 2000), owner: typeof b.owner === 'string' ? b.owner.slice(0, 200) : '', due: typeof b.due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.due) ? b.due : '', status: 'open', ...(proposal ? { proposal } : {}) }
  put(s, 'pack', pack.id, { ...pack, decisions: [...pack.decisions, decision] })
  c.activity.push({ action: op, record: pack.id, detail: { decision: decision.text } })
  return get(s, 'pack', pack.id)
 }
 if (op === 'pack-publish') {
  requireCapability(x, 'publishing', s)
  const pack = get(s, 'pack', b.pack)
  requireThat(pack.status === 'draft', 'This pack is already published', 409)
  const w = workspace(s)
  const { numbers, fingerprint } = await packNumbers(c, pack)
  requireThat(b.fingerprint === undefined || b.fingerprint === fingerprint, 'The numbers changed after you reviewed this pack; refresh it and review the changes before publishing', 409)
  const sections: string[] = pack.sections ?? [...PACK_SECTIONS]
  const snapshotId = uid()
  c.snapshots.push({ id: snapshotId, kind: 'pack', scenario: pack.forecast, label: pack.title, body: {
   ...templateBody(numbers, sections),
   title: pack.title, company: w.name, month: pack.month, period: pack.period ?? 'month', months: pack.months ?? [pack.month], label: pack.label ?? monthLabel(pack.month), status: 'published',
   template: pack.template ?? 'default', sections, fingerprint,
   decisions: sections.includes('decisions') ? pack.decisions : [], publishedBy: { email: x.actor.email, name: x.actor.name }, publishedAt: c.now,
  } })
  put(s, 'pack', pack.id, { ...pack, status: 'published', snapshot: snapshotId, publishedBy: x.actor.email, publishedAt: c.now })
  c.activity.push({ action: op, record: pack.id, detail: { month: pack.month, snapshot: snapshotId } })
  return get(s, 'pack', pack.id)
 }
 if (op === 'action-status') {
  requireCapability(x, 'publishing', s)
  const pack = get(s, 'pack', b.pack)
  requireThat(pack.decisions.some((d: Data) => d.id === b.decision), 'Action not found', 404)
  const status = b.status === 'done' ? 'done' : 'open'
  put(s, 'pack', pack.id, { ...pack, progress: { ...(pack.progress ?? {}), [b.decision]: { status, by: x.actor.email, at: c.now, note: typeof b.note === 'string' ? b.note.slice(0, 1000) : '' } } })
  c.activity.push({ action: op, record: pack.id, detail: { decision: b.decision, status } })
  return get(s, 'pack', pack.id)
 }
 return undefined
}

export const canReadPack = (x: Access) => x.role !== null
