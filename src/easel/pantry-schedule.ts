import { runtimeBindings, type Bindings } from '../auth.server'
import type { Context } from './context'
import { refreshCadences, refreshDate, refreshDue, refreshScheduler } from './gauge-schedule'
import { workspace } from './model'
import { month } from './months'
import { financeRecipients, notify } from './notify'
import { deliverNotifications } from './notify-dispatch'
import { pantryAuthority, pantryKey, pantryObservationAuthority, pantryStatus } from './pantry-connection'
import { pantryChanges } from './pantry-import'
import { pantryDigest } from './pantry-provider'
import { recordPantryRestatements } from './pantry-restatements'
import { load, readFence } from './store'
import { all, choice, Fault, find, get, put, requireThat, uid, type Data } from './types'

export async function pantrySchedule(c: Context, env: Bindings, b: Data) {
 pantryAuthority(c)
 const connection = get(c.s, 'connection', 'pantry')
 requireThat(connection.connected, 'Connect Pantry before saving a refresh schedule', 409)
 const cadence = choice(b.cadence, refreshCadences, 'Pantry refresh cadence')
 if (cadence !== 'manual') {
  requireThat(b.consent === true, 'Approve scheduled read-only Pantry ledger refreshes')
  requireThat((await pantryStatus(c, env)).connected, 'Connect Pantry before enabling scheduled refreshes', 409)
 }
 const fromMonth = month(b.fromMonth, 'Pantry refresh start month')
 const zone = workspace(c.s).timeZone ?? 'America/New_York'
 requireThat(fromMonth <= refreshDate(c.now, zone).slice(0, 7), 'Choose a Pantry refresh start month no later than this month')
 const refreshSchedule = { id: uid(), cadence, fromMonth, owner: c.x.actor.email, ownerId: c.x.actor.id, savedAt: c.now }
 put(c.s, 'connection', 'pantry', { ...connection, refreshSchedule })
 c.activity.push({ action: 'pantry-schedule-saved', record: 'pantry', detail: { cadence, fromMonth, zone } })
}

export async function refreshPantry(c: Context, env: Bindings) {
 pantryObservationAuthority(c)
 const connection = get(c.s, 'connection', 'pantry')
 requireThat(connection.connected, 'Connect Pantry before refreshing its ledger', 409)
 const w = workspace(c.s), zone = w.timeZone ?? 'America/New_York'
 const from = `${connection.refreshSchedule?.fromMonth ?? w.planStart}-01`, to = refreshDate(c.now, zone)
 requireThat(from <= to, 'Set a Pantry refresh start month no later than this month')
 let observation: Awaited<ReturnType<typeof pantryChanges>>
 try {
  const key = await pantryKey(c, env, { observation: true })
  observation = await pantryChanges(c, key, from, to)
 } catch (e) {
  if (!(e instanceof Fault)) throw e
  put(c.s, 'connection', 'pantry', { ...connection, lastChecked: c.now, error: e.message })
  c.activity.push({ action: 'pantry-refresh-failed', record: 'pantry', detail: { from, to, error: e.message } })
  notify(c, 'refresh-failed', await financeRecipients(c), { title: 'Pantry ledger refresh failed', tab: 'settings', record: 'pantry', department: '', body: e.message }, { includeActor: true })
  return
 }
 const { source, deltas } = observation
 const lastGood = { from, to, rowCount: source.rows.length, accountCount: source.chart.count, changedRows: deltas.length,
  fingerprint: pantryDigest({ currency: source.currency, ledger: source.digest, chart: source.chart.digest, periods: source.periods, trialBalance: source.trialBalance }) }
 put(c.s, 'connection', 'pantry', { ...connection, lastChecked: c.now, lastRefresh: c.now, error: null, lastGood })
 c.activity.push({ action: 'pantry-refreshed', record: 'pantry', detail: lastGood })
 await recordPantryRestatements(c, connection.origin, from, to, deltas)
}

export async function runPantrySchedule(original: Bindings) {
 const env = runtimeBindings(original), initial = await load(env.DB)
 const connection = find(initial.state, 'connection', 'pantry'), schedule = connection?.refreshSchedule
 if (!connection?.connected || !schedule || schedule.cadence === 'manual') return
 const worker = await refreshScheduler(env, schedule)
 if (!worker) return
 const { open, commit } = worker
 try {
  let c = await open()
  pantryObservationAuthority(c)
  const row = get(c.s, 'connection', 'pantry')
  const current = row.refreshSchedule
  if (current.id !== schedule.id) return
  const run = refreshDue(c.s, current, c.now)
  if (!run) return
  // Reserve first so concurrent ticks cannot repeat the provider read.
  put(c.s, 'connection', 'pantry', { ...row, refreshSchedule: { ...current, lastRun: run.scheduledAt },
   scheduledAt: run.scheduledAt, scheduleZone: run.zone, dispatchedAt: c.now,
   error: 'Scheduled Pantry refresh pending; outcome not yet confirmed' })
  await commit(c)
  c = await open()
  const reserved = get(c.s, 'connection', 'pantry')
  if (reserved.refreshSchedule?.id !== schedule.id || reserved.refreshSchedule.lastRun !== run.scheduledAt ||
   reserved.error !== 'Scheduled Pantry refresh pending; outcome not yet confirmed') return
  await readFence(c.db, c.x.actor, c.revision)
  await refreshPantry(c, env)
  const ids = all(c.s, 'notification').filter(n => !c.before.has(`notification:${n.id}`)).map(n => n.id)
  await commit(c)
  await deliverNotifications(ids, env, open, commit)
 } catch (e) {
  // Another save or revoked authority wins the fence. The next occurrence
  // may try again; this occurrence's outcome remains unknown if reserved.
  if (!(e instanceof Fault) || ![403, 409].includes(e.status)) throw e
 }
}
