import { agentEnabled } from './agents/governance'
import { canReadQuestion } from './agents/owner-questions'
import type { privateSlackCapture } from './agents/private-slack'
import { canReceiveChainNotice } from './approval-chains'
// Notifications from discussions and events (CYCLE-003). Commands record one
// notification per event and recipient inside their own fenced save; delivery
// follows each person's single preference: immediate email (default), the
// 08:00 company-zone daily digest, or chat only, where a shared channel gets
// only a generic notice and a sign-in link.
import type { Bindings } from '../auth.server'
import { access, requireMember } from './access'
import { canSeeScenario } from './scenario-access'
import { CHAT_CHANNELS, chatReady } from './calendar-channels'
import { financeEmails, seesPlanningTask } from './calendar'
import type { Context } from './context'
import { scopedReader } from './group-projections'
import { seesMetricTask } from './metric-rules'
import { all, choice, find, put, requireThat, uid, type Actor, type Data } from './types'

export const MODES = ['email', 'digest', 'chat'] as const
export const EVENT_LABEL: Record<string, string> = { 'pantry-restatement': 'Closed ledger correction', 'refresh-failed': 'Source refresh failed', 'approval-step-pending': 'Department review pending', mention: 'You were mentioned', returned: 'Submission returned', 'approval-pending': 'Budget ready for approval', 'metric-task': 'New task assigned to you', 'calendar-task': 'New task assigned to you', 'action-chase': 'Update due on your action', 'cash-alert': 'Cash alert', 'decision-item': 'Decision needed', 'owner-question': 'Owner assumption question', 'owner-question-escalation': 'Unanswered owner assumption' }
export const preference = (c: Context, email: string): Data => find(c.s, 'notification-preference', email) ?? { mode: 'email', channel: null }

/** Whether `email` may currently read a department's detail (finance always). */
export async function canRead(c: Context, email: string, department: string) {
 const native = await c.db.prepare("SELECT role FROM oa_operators WHERE email=? AND status='active'").bind(email).first<{ role: string }>()
 if (!native) return false
 if (['owner', 'admin'].includes(native.role)) return true
 const m = find(c.s, 'member', email)
 return !!m?.active && (!department ? m.role !== null : m.role === 'contributor' && m.departments?.includes(department))
}

export function notify(c: Context, event: keyof typeof EVENT_LABEL, recipients: string[], detail: { title: string; tab: string; record: string; department: string; body?: string }, options: { includeActor?: boolean; nativeOnly?: boolean; privateSlack?: ReturnType<typeof privateSlackCapture> } = {}) {
 const ids: string[] = []
 // A person is not told about their own action, except for alerts about the plan itself.
 for (const recipient of [...new Set(recipients)].filter(r => options.includeActor || r !== c.x.actor.email)) {
  const id = uid()
  ids.push(id)
  put(c.s, 'notification', id, { event, recipient, ...detail, ...(options.nativeOnly ? { nativeOnly: true } : {}), ...(options.privateSlack ? { privateSlack: options.privateSlack } : {}), createdAt: c.now, status: 'new', attempts: 0, key: crypto.randomUUID(), history: [] })
  c.activity.push({ action: 'notification-recorded', record: id, detail: { event, recipient, tab: detail.tab, target: detail.record } })
 }
 return ids
}

/** Mentions are `@email`; only people who can read the department may be mentioned. */
export async function mentions(c: Context, body: string, department: string, title: string, tab: string, record: string) {
 const emails = [...new Set([...body.matchAll(/@([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)].map(m => m[1].toLowerCase()))]
 for (const email of emails) requireThat(await canRead(c, email, department), `${email} cannot read this department; mention someone who can`)
 notify(c, 'mention', emails, { title, tab, record, department })
}

export async function financeRecipients(c: Context) { return financeEmails(c.db) }

export async function notificationView(c: Context, env: Bindings) {
 requireMember(c.x)
 const channels = []
 for (const ch of CHAT_CHANNELS) if (await chatReady(c, env, ch)) channels.push(ch)
 const permitted: Data[] = []
 for (const n of all(c.s, 'notification').filter(n => n.recipient === c.x.actor.email)) {
  if (isCycleRecordNotice(n)) {
   permitted.push(visibleCycleNotice(c, n) ?? { id: n.id, event: n.event, tab: n.tab, record: n.record, createdAt: n.createdAt, title: 'Open notification record', status: 'unavailable', label: 'Record unavailable' })
  } else if (!['owner-question', 'owner-question-escalation', 'cash-alert', 'refresh-failed', 'pantry-restatement'].includes(n.event) && !(n.event === 'approval-pending' && n.tab === 'scenarios') || await canReadNotification(c, n)) permitted.push(n)
 }
 return { preference: preference(c, c.x.actor.email), channels, notifications: permitted.map((n): Data => ({ ...n, message: undefined, privateSlack: undefined })).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 50) }
}

const isCycleRecordNotice = (n: Data) => n.tab === 'cycle' && ['mention', 'returned', 'metric-task', 'calendar-task'].includes(n.event)

function visibleCycleNotice(c: Context, n: Data): Data | undefined {
 if (!c.x.role || scopedReader(c.x)) return
 if (n.event === 'calendar-task') {
  const task = find(c.s, 'calendar-task', n.record)
  if (task && seesPlanningTask(c, task.department, [task.owner])) return { ...n, title: task.name, department: task.department }
  return
 }
 if (n.event === 'metric-task') {
  const task = find(c.s, 'metric-task', n.record)
  if (task && seesMetricTask(c, task)) return n
  return
 }
 const record = find(c.s, n.event === 'mention' ? 'comment' : 'submission', n.record)
 const scenario = record && find(c.s, 'scenario', record.scenario)
 if (scenario && canSeeScenario(c.x, scenario) && (c.x.role === 'finance' || c.x.departments.includes(record.department))) return n
}

export async function savePreference(c: Context, env: Bindings, b: Data) {
 requireMember(c.x)
 const mode = choice(b.mode, MODES, 'notification preference')
 const channel = mode === 'chat' ? choice(b.channel, CHAT_CHANNELS, 'chat channel') : null
 if (channel) requireThat(await chatReady(c, env, channel), 'That chat channel is not connected by the owner')
 const prior = find(c.s, 'notification-preference', c.x.actor.email)
 put(c.s, 'notification-preference', c.x.actor.email, { mode, channel, updatedAt: c.now, revision: (prior?.revision ?? 0) + 1 })
 c.activity.push({ action: 'notification-preference', record: c.x.actor.email, detail: { mode, channel } })
 return get(c)
}
const get = (c: Context) => preference(c, c.x.actor.email)

export async function canReadNotification(c: Context, n: Data) {
 if (n.event === 'calendar-task') {
  const task = find(c.s, 'calendar-task', n.record)
  if (!task || task.status !== 'open' || task.owner !== n.recipient || task.revision !== n.taskRevision) return false
 }
 if (isCycleRecordNotice(n)) {
  const native = await c.db.prepare("SELECT id,email,display_name AS name,role AS baseRole,version FROM oa_operators WHERE email=? AND status='active'").bind(n.recipient).first<Omit<Actor, 'session'>>()
  return !!native && !!visibleCycleNotice({ ...c, x: access(c.s, { ...native, session: '' }) }, n)
 }
 if (n.event === 'approval-pending' && n.tab === 'scenarios') {
  const proposal = find(c.s, 'scenario', n.record)
  const native = await c.db.prepare("SELECT id,email,display_name AS name,role,version FROM oa_operators WHERE email=? AND status='active' AND role IN ('owner','admin')").bind(n.recipient).first<{ id: string; email: string; name: string; role: 'owner' | 'admin'; version: number }>()
  return !!proposal && proposal.kind === 'proposal' && proposal.status === 'working' && proposal.proposalStatus === 'submitted' && !!native && canSeeScenario(access(c.s, { ...native, baseRole: native.role, session: '' }), proposal)
 }
 if (n.event === 'action-chase' && !agentEnabled(c.s, 'chases') || ['owner-question', 'owner-question-escalation'].includes(n.event) && !agentEnabled(c.s, 'questions')) return false
 if (['cash-alert', 'refresh-failed', 'pantry-restatement'].includes(n.event)) {
  const current = await c.db.prepare("SELECT role FROM oa_operators WHERE email=? AND status='active'").bind(n.recipient).first<{role:string}>()
  return !!current && ['owner', 'admin'].includes(current.role)
 }
 if (['owner-question', 'owner-question-escalation'].includes(n.event)) { const q = find(c.s, 'owner-question', n.record); return !!q && q.status !== 'canceled' && (n.event !== 'owner-question' || q.status === 'open') && await canReadQuestion(c, q, n.recipient) }
 return n.event === 'approval-step-pending' ? canReceiveChainNotice(c, n) : canRead(c, n.recipient, n.department) }
