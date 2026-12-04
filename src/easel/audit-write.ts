// Capture native values at the same atomic write boundary as the model and kit.
import type { D1Sql, TargetRow } from '../modules/import-kit/src/d1/index'
import type { Activity } from './store'
import type { Actor, Row } from './types'

// Layouts are personal presentation preferences, not model assumptions. Keep
// attribution/revisions without copying private widget arrangements to audit.
const auditValue = (row?: Row) => row?.kind === 'dashboard-layout'
 ? { dashboard: row.value.dashboard, owner: row.value.owner, revision: row.value.revision }
 : row?.value ?? null

export function actorAuthority(actor: Actor) {
 if (actor.installer) return { type: 'installer', name: actor.name, via: 'company-setup' }
 if (actor.agent?.sponsor) return { type: 'agent', name: actor.agent.name, id: actor.agent.id, via: actor.agent.via, for: actor.agent.sponsor, label: `${actor.agent.name} for ${actor.agent.sponsor.name}`, approvers: actor.agent.approvers ?? [], idempotencyKey: actor.agent.idempotencyKey ?? null, operationId: actor.agent.operationId ?? null }
 if (actor.scheduler) return { type: 'scheduler', name: actor.email, via: 'schedule', attributedTo: actor.scheduler.email }
 return { type: actor.agent ? 'agent' : 'person', name: actor.agent?.name ?? actor.name, via: actor.sheetAddon ? 'google-sheets-addon' : actor.token ? 'api-token' : actor.agent?.via ?? 'session', ...(actor.sheetAddon ? { connectionId: actor.sheetAddon.id } : {}), ...(actor.token ? { tokenId: actor.token.id } : {}) }
}

export function changeEvent(before?: Row, after?: Row): Activity {
 const row = after ?? before!
 return { action: 'record-changed', record: row.id, scenario: (after?.value ?? before?.value)?.scenario ?? (row.kind === 'scenario' ? row.id : undefined), detail: {
  kind: row.kind, before: auditValue(before), after: auditValue(after),
  beforeRecordRevision: before?.revision ?? null, afterRecordRevision: after?.revision ?? null,
 } }
}

export function eventStatement(db: D1Database, actor: Actor, event: Activity) {
 const d = event.detail!
 return db.prepare('INSERT INTO e_activity(at,actor,action,record,scenario,before_revision,after_revision,detail) VALUES(?,?,?,?,?,?,?,?)').bind(
  new Date().toISOString(), actor.email, event.action, event.record, event.scenario ?? null, null, null,
  JSON.stringify({ ...d, authority: actorAuthority(actor) }),
 )
}

/** SELECT the old value before the kit mutates it; the journal executes these
 * statements inside its authorized, revision-fenced native batch. */
export function importAudit(actor: Actor, destination: string, kind: string, id: string, after?: TargetRow): D1Sql[] {
 const actual = kind === 'actual', table = actual ? 'e_actuals' : 'e_records'
 const where = actual ? 'destination=? AND id=?' : 'destination=? AND kind=? AND id=?'
 const params = actual ? [destination, id] : [destination, kind, id]
 const query = (field: string) => `(SELECT ${field} FROM ${table} WHERE ${where})`
 const value = after ? JSON.stringify(after.value) : null
 const scenario = (after?.value as any)?.scenario ?? (kind === 'scenario' ? id : null)
 return [{ sql: `INSERT INTO e_activity(at,actor,action,record,scenario,before_revision,after_revision,detail)
  SELECT ?,?,'record-changed',?,COALESCE(?,json_extract(${query('value')},'$.scenario')),NULL,NULL,
  json_object('kind',?,'destination',?,'before',json(${query('value')}),'after',json(?),'beforeRecordRevision',${query('revision')},'afterRecordRevision',?,'authority',json(?))`,
  params: [new Date().toISOString(), actor.email, id, scenario, ...params, kind, destination, ...params, value, ...params, after?.revision ?? null, JSON.stringify(actorAuthority(actor))],
 }]
}
