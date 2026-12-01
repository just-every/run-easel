import { hrisOwnerEvidence } from '../hris-source'
import { agentEnabled, requireAgent } from './governance'
import { canonicalJson, sha256 } from '../../modules/import-kit/src/d1/index'
import type { Bindings } from '../../auth.server'
// Deterministic owner questions: an authenticated answer is evidence, never
// permission for an agent to promote a forecast.
import { requireCapability, requireFinance, requireMember } from '../access'
import type { Context } from '../context'
import { notify } from '../notify'
import { financeEmails } from '../calendar'
import { scenarioInputs } from '../model'
import { bump, plan } from '../plan'
import { workingCalculation } from '../calculation'
import { pipelineBlock } from '../pipeline'
import { all, choice, Fault, find, get, integer, put, requireThat, text, uid, type Data } from '../types'
import { changedDate, crmDealInputs, crmOwnershipCurrent, datedInputs, linkedInput, questionOwner } from './owner-question-input'
import { privateSlackCapture, privateSlackReady } from './private-slack'

const native = (c: Context) => requireThat(!c.x.actor.token && !c.x.actor.scheduler, 'Use a signed-in session for owner assumptions', 403)
const finance = (c: Context) => { native(c); requireFinance(c.x); requireCapability(c.x, 'approvals', c.s) }
const officialForecast = (sc: Data) => sc.kind === 'forecast' && sc.status === 'working' && !sc.sandbox && !sc.alternativeBudget && !sc.entity
export const questionsEnabled = (c: Context) => find(c.s, 'owner-question-settings', 'main')?.enabled === true
export async function canReadQuestion(c: Context, q: Data, email = c.x.actor.email) {
 if (!questionsEnabled(c)) return false
 const person = await c.db.prepare("SELECT role FROM oa_operators WHERE email=? AND status='active'").bind(email).first<{role:string}>()
 if (!person) return false
 // Full-scope finance administers; the explicitly bound owner sees only the
 // question whose underlying input they can still read.
 if (['owner', 'admin'].includes(person.role)) return await questionOwner(c, email, q)
 return email === q.owner && await questionOwner(c, email, q)
}
function keep(c: Context, q: Data, extra: Data, action: string, detail: Data = {}) {
 const next = { ...q, ...extra, revision: q.revision + 1, history: [...q.history, { action, by: c.x.actor.email, at: c.now, ...detail }] }
 put(c.s, 'owner-question', q.id, next)
 c.activity.push({ action, record: q.id, scenario: q.scenario, detail })
 return get(c.s, 'owner-question', q.id)
}
function recordQuestion(c: Context, q: Data, privateSlack?: ReturnType<typeof privateSlackCapture>) {
 put(c.s, 'owner-question', q.id, q)
 const dateLabel = q.crmObservation ? 'Observed CRM close date' : 'Current assumption'
 const ids = notify(c, 'owner-question', [q.owner], { title: `Confirm ${q.inputName}`, body: `${q.question}\n${dateLabel}: ${q.expectedDate}. Answer Yes, No or a new date in Easel.\nOwnership source: ${q.source}\nEscalates at ${q.dueAt}.`, tab: 'review', record: q.id, department: q.department }, { includeActor: true, privateSlack })
 c.activity.push({ action: 'owner-question-ask', record: q.id, scenario: q.scenario, detail: { owner: q.owner, originId: q.originId, source: q.source } })
 return ids[0]
}

const CRM_REPLY_WINDOW_MS = 3 * 24 * 60 * 60 * 1000

/** Ask once per observed close-date change, using the last reviewed deal ownership. */
export async function observeDealQuestions(c: Context, env: Bindings, forecast: Data, provider: string, deals: Data[], sourceDigest: string) {
 if (!officialForecast(forecast) || !questionsEnabled(c) || !agentEnabled(c.s, 'questions')) return []
 const connectionRevision = forecast.pipelineSources?.[provider]?.connectionRevision
 if (!crmOwnershipCurrent(c, forecast, provider, connectionRevision)) return []
 const reviewedDeals = new Map<string, Data[]>()
 for (const input of scenarioInputs(c.s, forecast.id, 'revenue')) {
  if (input.pipeline?.provider !== provider) continue
  const dealInputs = reviewedDeals.get(input.pipeline.deal) ?? []
  dealInputs.push(input)
  reviewedDeals.set(input.pipeline.deal, dealInputs)
 }
 const pending = new Map(all(c.s, 'notification').filter(n => n.event === 'owner-question' && n.status === 'new').map(n => [n.record, n.id]))
 const ids: string[] = []
 for (const deal of deals) {
  const inputs = reviewedDeals.get(deal.id)
  if (deal.closed || !deal.owner || !inputs) continue
  const [first] = inputs, { member: owner, sourceCloseDate: previousDate } = first.pipeline
  if (!owner || !previousDate || deal.closeDate === previousDate || inputs.some(r => r.pipeline.closed || r.pipeline.owner !== deal.owner || r.pipeline.member !== owner || r.pipeline.sourceCloseDate !== previousDate)) continue
  const closeDateReview = first.pipeline.closeDateReview?.id ?? ''
  const id = `crm-${sha256(canonicalJson([forecast.id, provider, connectionRevision, deal.id, deal.owner, owner, closeDateReview, previousDate, deal.closeDate]))}`
  const existing = find(c.s, 'owner-question', id)
  if (existing) {
   // A replay can finish an intent whose dispatch never started.
   const notification = pending.get(id)
   if (existing.status === 'open' && notification) ids.push(notification)
   continue
  }
  const expectedDate = deal.closeDate
  const crmObservation = { provider, deal: deal.id, owner: deal.owner, previousDate, closeDate: expectedDate, closeDateReview, sourceDigest, connectionRevision, observedAt: c.now }
  const q = {
   id, revision: 1, scenario: forecast.id, scenarioRevision: forecast.revision, inputKind: 'revenue', field: 'startDate',
   originId: first.originId, inputName: deal.name, department: first.department, owner, expectedDate, crmObservation,
   source: `${provider} deal ${deal.id}, CRM owner ${deal.owner}; finance-reviewed owner map; observed ${c.now} (close date moved from ${previousDate})`,
   question: `Can you confirm ${deal.name} will close on ${expectedDate}?`, dueAt: new Date(Date.parse(c.now) + CRM_REPLY_WINDOW_MS).toISOString(),
   status: 'open', askedBy: c.x.actor.email, askedAt: c.now, history: [],
  }
  try { for (const input of inputs) changedDate(c, q, input, expectedDate) }
  catch (error) { if (error instanceof Fault && [400, 409].includes(error.status)) continue; throw error }
  const slack = privateSlackCapture(c, owner)
  if (!await questionOwner(c, owner, q) || !await privateSlackReady(c, env, owner, slack)) continue
  ids.push(recordQuestion(c, q, slack))
 }
 return ids
}

function proposalInputs(c: Context, q: Data, forecast: Data) {
 const crm = q.crmObservation
 if (crm) {
  const blocked = pipelineBlock(c, forecast)
  requireThat(officialForecast(forecast) && !blocked, blocked ?? 'Choose the official working company forecast', 409)
  requireThat(crmOwnershipCurrent(c, forecast, crm.provider, crm.connectionRevision), 'The CRM connection changed; review a current question', 409)
  const inputs = crmDealInputs(c, q.scenario, crm.provider, crm.deal)
  requireThat(inputs.length && inputs.every(r => !r.pipeline.closed && r.pipeline.owner === crm.owner && r.pipeline.member === q.owner &&
   r.pipeline.sourceCloseDate === crm.closeDate && r.pipeline.closeDateReview?.previous === crm.closeDateReview &&
   !r.pipeline.ownerDate && !r.pipeline.dateRevision && (!forecast.actualsThrough || r.start > forecast.actualsThrough)), 'The reviewed CRM date, owner or forecast input changed; review a current question', 409)
  return inputs
 }
 const { input } = linkedInput(c, q)
 requireThat(forecast.revision === q.scenarioRevision && sha256(canonicalJson(input)) === q.inputFingerprint, 'The forecast or source input changed; ask and review a new question', 409)
 return [input]
}
export async function ownerQuestionView(c: Context) {
 native(c); requireMember(c.x)
 const questions = []
 for (const q of all(c.s, 'owner-question')) if (await canReadQuestion(c, q)) questions.push(q)
 const fullFinance = c.x.role === 'finance' && !c.x.dimensionLimited
 const forecast = all(c.s, 'scenario').find(s => s.kind === 'forecast' && s.status === 'working' && !s.alternativeBudget && !s.entity)
 const owners = fullFinance ? (await c.db.prepare("SELECT email,display_name AS name FROM oa_operators WHERE status='active' ORDER BY display_name").all<any>()).results : []
 return { enabled: questionsEnabled(c), questions, inputs: fullFinance && forecast ? datedInputs(c, forecast.id).map(({input, ...row}) => { const imports=all(c.s,'payroll-import').filter(i=>i.scenario===forecast.id&&i.status==='imported'&&i.source?.startsWith('hris:')).sort((a,b)=>b.asOf.localeCompare(a.asOf));const observation=all(c.s,'roster-actual').find(r=>row.kind==='position'&&r.positionOrigin===row.originId&&r.ownerBinding&&imports.some(i=>i.destination===r.batch)&&imports.find(i=>i.provider===r.provider)?.destination===r.batch);return {...row,providerEvidence:observation?{observation:observation.id,provider:observation.provider,asOf:observation.asOf,...observation.ownerBinding}:null} }) : [], owners }
}
export async function escalateQuestions(c: Context) {
 if (!agentEnabled(c.s, 'questions')) return []
 const ids: string[] = []
 if (!questionsEnabled(c)) return ids
 for (const q of all(c.s, 'owner-question').filter(q => q.status === 'open' && !q.escalatedAt && q.dueAt <= c.now)) {
  const recipients = await financeEmails(c.db)
  const visible = []
  for (const email of recipients) if (await canReadQuestion(c, q, email)) visible.push(email)
  const sent = notify(c, 'owner-question-escalation', visible, { title: `Unanswered assumption: ${q.inputName}`, body: `${q.question}\nDue ${q.dueAt}. No answer or forecast change has been assumed.`, tab: 'review', record: q.id, department: q.department }, { includeActor: true })
  keep(c, q, { escalatedAt: c.now }, 'owner-question-escalated', { notifications: sent })
  ids.push(...sent)
 }
 return ids
}
export async function ownerQuestions(c: Context, op: string, b: Data): Promise<Data | undefined> {
 if (!op.startsWith('owner-question-')) return undefined
 native(c); requireMember(c.x)
 if (op === 'owner-question-settings') {
  finance(c); requireThat(typeof b.enabled === 'boolean', 'Choose whether owner questions are enabled')
  put(c.s, 'owner-question-settings', 'main', { enabled: b.enabled, configuredBy: c.x.actor.email, configuredAt: c.now })
  c.activity.push({ action: op, record: 'main', detail: { enabled: b.enabled } })
  return { enabled: b.enabled }
 }
 requireThat(questionsEnabled(c), 'Finance has stopped owner questions', 409)
 if (op === 'owner-question-escalate') { finance(c); return { notifications: await escalateQuestions(c) } }
 if (op === 'owner-question-ask' || op === 'owner-question-propose') requireAgent(c, 'questions')
 if (op === 'owner-question-ask') {
  finance(c)
  const forecast = get(c.s, 'scenario', b.scenario)
  requireThat(officialForecast(forecast), 'Choose the official working company forecast')
  requireThat(integer(b.scenarioRevision, 'Forecast revision', 1, Number.MAX_SAFE_INTEGER) === forecast.revision, 'The forecast changed; review the dated input again', 409)
  const row = datedInputs(c, forecast.id).find(i => i.kind === b.kind && i.originId === b.originId && i.field === b.field)
  requireThat(row, 'Choose an explicit dated input you can read')
  const due = Date.parse(b.dueAt)
  requireThat(Number.isFinite(due) && due > Date.parse(c.now), 'Choose a future escalation time')
  const id = uid(), owner = text(b.owner, 'Input owner', 254).toLowerCase()
  if(row.input.pipeline)requireThat(row.providerOwner && row.providerOwner===owner,'Use the finance-reviewed CRM owner → native person map for this deal',409)
  const providerEvidence=b.hrisObservation?hrisOwnerEvidence(c,b.hrisObservation,forecast.id,row.originId):null
  requireThat(!providerEvidence||row.kind==='position'&&owner===providerEvidence.ownerEmail,'Use the reviewed provider owner for this hire question',409)
  const source=providerEvidence?`${providerEvidence.provider} roster ${providerEvidence.asOf}; reviewed native owner ${providerEvidence.ownerEmail}`:text(b.source,'Reviewed ownership source',1000)
  const q = { providerEvidence, id, revision: 1, scenario: forecast.id, scenarioRevision: forecast.revision, inputKind: row.kind, originId: row.originId, field: row.field, inputName: row.name, department: row.department, owner, source, question: text(b.question, 'Structured question', 1000), expectedDate: row.value, dueAt: new Date(due).toISOString(), status: 'open', askedBy: c.x.actor.email, askedAt: c.now, inputFingerprint: sha256(canonicalJson(row.input)), history: [] }
  if(row.input.pipeline)q.source=row.ownershipSource!
  requireThat(await questionOwner(c, owner, q), 'The named owner must be active and permitted to read this input', 403)
  requireThat(!all(c.s, 'owner-question').some(v => v.scenario === q.scenario && v.originId === q.originId && v.field === q.field && v.status === 'open'), 'This input already has an unanswered question', 409)
  changedDate(c, q, row.input, row.value)
  recordQuestion(c, q)
  return get(c.s, 'owner-question', id)
 }
 const q = get(c.s, 'owner-question', b.id)
 requireThat(await canReadQuestion(c, q), 'Question not found', 404)
 requireThat(integer(b.revision, 'Question revision', 1, Number.MAX_SAFE_INTEGER) === q.revision, 'This question changed; reload it before answering', 409)
 if (op === 'owner-question-cancel') {
  finance(c); requireThat(q.status === 'open', 'Only an open question can be canceled', 409)
  const reason = text(b.reason, 'Cancellation reason', 1000)
  return keep(c, q, { status: 'canceled', canceledAt: c.now }, op, { reason })
 }
 if (op === 'owner-question-propose') {
  finance(c)
  requireThat(q.answer && ['yes', 'new-date'].includes(q.answer.choice), 'A negative or missing answer never becomes a date')
  requireThat(!q.answer.proposal, 'This answer already has a proposal', 409)
  if(q.providerEvidence)requireThat(canonicalJson(hrisOwnerEvidence(c,q.providerEvidence.observation,q.scenario,q.originId))===canonicalJson(q.providerEvidence),'Provider ownership evidence changed; ask and review a new question',409)
  const forecast = get(c.s, 'scenario', q.scenario)
  const next = proposalInputs(c, q, forecast).map(input => changedDate(c, q, input, q.answer.date))
  const p = (await plan(c, 'proposal-create', { from: forecast.id, revision: forecast.revision, name: `Owner assumption: ${q.inputName}`.slice(0, 200), request: `${q.question}\n${q.answer.by} answered ${q.answer.choice}: ${q.answer.date} at ${q.answer.at}. Source: ${q.source}${q.answer.note ? `\nFinance override: ${q.answer.note}` : ''}`.slice(0, 2000) }))!
  const copies = scenarioInputs(c.s, p.id, q.inputKind)
  const evidence = { question: q.id, source: q.source, owner: q.owner, answeredBy: q.answer.by, answeredAt: q.answer.at, choice: q.answer.choice, date: q.answer.date, note: q.answer.note ?? '', expectedDate: q.expectedDate, providerEvidence:q.providerEvidence??null, ...(q.crmObservation ? { crmObservation: q.crmObservation } : {}) }
  for (const input of next) {
   const copy = copies.find(i => i.originId === input.originId)!
   put(c.s, q.inputKind, copy.id, { ...input, id: copy.id, scenario: p.id, ownerAssumption: evidence })
  }
  const {providerEvidence:_providerEvidence,...sharedEvidence}=evidence
  put(c.s, 'scenario', p.id, { ...get(c.s, 'scenario', p.id), ownerAssumption: sharedEvidence })
  bump(c, get(c.s, 'scenario', p.id), 'owner-assumption-proposed', p.id, { question: q.id })
  await workingCalculation(c, p.id)
  keep(c, q, { answer: { ...q.answer, proposal: p.id } }, 'owner-question-proposed', { proposal: p.id })
  return get(c.s, 'scenario', p.id)
 }
 requireThat(op === 'owner-question-answer' || op === 'owner-question-override', 'Unknown owner question action', 404)
 requireThat(q.status !== 'canceled', 'This question was canceled', 409)
 const override = op === 'owner-question-override'
 if (override) finance(c)
 else { requireThat(c.x.actor.email === q.owner && await questionOwner(c, q.owner, q), 'Only the bound input owner may answer', 403); requireThat(q.status === 'open', 'The owner has already answered', 409) }
 const answerChoice = choice(b.choice, ['yes', 'no', 'new-date'] as const, 'Yes, No or a new date')
 const date = answerChoice === 'yes' ? q.expectedDate : answerChoice === 'new-date' ? b.date : null
 if (answerChoice === 'new-date' || q.crmObservation && answerChoice === 'yes') {
  const crm = q.crmObservation
  const inputs = crm ? crmDealInputs(c, q.scenario, crm.provider, crm.deal) : [linkedInput(c, q).input]
  for (const input of inputs) changedDate(c, q, input, date)
 }
 const note = override ? text(b.note, 'Finance override note', 1000) : ''
 const answer = { choice: answerChoice, date, by: c.x.actor.email, at: c.now, source: q.source, note, override }
 return keep(c, q, { status: override ? 'overridden' : 'answered', answer }, op, { answer })
}
