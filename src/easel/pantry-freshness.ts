import type { Bindings } from '../auth.server'
import type { Context } from './context'
import { periodForKey } from './fiscal-calendar'
import { scopedReader } from './group-projections'
import { acceptedLedgerFilter, ledgerEntity, ledgerWhere } from './ledger-scope'
import { workspace } from './model'
import { pantryStatus } from './pantry-connection'
import { Fault } from './types'

/** Live source health for finance's variance view. It stays outside pack calculations and captures. */
export async function pantryReviewFreshness(c: Context, env: Bindings, month: string, forecast: string) {
 const { actor, role, capabilities } = c.x
 if (role !== 'finance' || capabilities && !capabilities.includes('connections') ||
  actor.token || actor.agent || actor.scheduler || actor.sheetAddon || scopedReader(c.x) || ledgerEntity(c.s, forecast)) return null

 const scope = ledgerWhere(), accepted = acceptedLedgerFilter(c.s)
 const { results } = await c.db.prepare(`SELECT DISTINCT json_extract(value,'$.pantryOrigin') AS origin
  FROM e_actuals WHERE period=? AND json_extract(value,'$.pantryOrigin') IS NOT NULL AND ${scope.sql} AND ${accepted.sql}`)
  .bind(month, ...scope.params, ...accepted.params).all<{ origin: string }>()
 if (!results.length) return null

 const unavailable = { stale: true, lastRefresh: null, coverage: null }
 try {
  const status = await pantryStatus(c, env)
  if (results.some(r => r.origin !== status.origin)) return { ...unavailable, message: 'The Pantry source used for these actuals is no longer connected.' }
  const period = periodForKey(workspace(c.s), month)
  const coverage = status.lastGood ? { from: status.lastGood.from, to: status.lastGood.to } : null
  const covered = !!coverage && coverage.from <= period.startDate && coverage.to >= period.endDate
  const message = status.error ?? (!status.connected ? 'Reconnect Pantry to refresh these actuals.' :
   coverage && !covered ? 'The latest refresh did not cover this entire period.' : null)
  return { stale: status.stale || !covered, lastRefresh: status.lastRefresh ?? null, coverage, message }
 } catch (error) {
  if (!(error instanceof Fault) || error.status !== 503) throw error
  return { ...unavailable, message: error.message }
 }
}
