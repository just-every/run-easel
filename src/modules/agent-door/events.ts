import { retire } from './retired-refs.ts'
import type { AgentEvent, EventActor, Principal, ResourceDefinition, ResourceEventAccess, Runtime, ToolDefinition } from './types.ts'
import { templateMatches } from './registry.ts'
import { businessRole, matchingRefs } from './people.ts'
import { ToolRefusal } from './errors.ts'

export async function appendEvents(rt: Runtime, drafts: Array<{ type: string; uri: string; actor: EventActor; data?: Record<string, unknown> }>, decisionId?: string) {
  const events: AgentEvent[] = drafts.map(event => ({ ...event.data, id: crypto.randomUUID(), type: event.type, uri: event.uri, actor: event.actor, at: new Date(rt.now()).toISOString() }))
  if (!events.length) return
  const rows = await rt.options.db.batch(await Promise.all(events.map(async event => {
    const stored = await retire(rt.options.db, event)
    return rt.options.db.prepare(`INSERT INTO agent_door_events(id,uri,event) SELECT ?,?,${stored.sql} WHERE NOT EXISTS(SELECT 1 FROM agent_door_audit WHERE id=? AND json_extract(row,'$.tombstone') IS NOT NULL)`).bind(event.id, event.uri, stored.value, decisionId ?? null)
  })))
  for (const [index, event] of events.entries()) if (rows[index]?.meta.changes) await rt.options.onEvent?.(event)
}
export function eventResource(rt: Runtime, uri: string) {
  return rt.options.resources?.find(resource => templateMatches(resource.uriTemplate, uri))
}
export async function resourceEventVisible(rt: Runtime, principal: Principal, resource: ResourceDefinition, uri: string, access?: ResourceEventAccess): Promise<boolean> {
  if (resource.scope && !principal.scopes.includes(resource.scope)) return false
  if (access) return access.canRead(uri)
  try { return !!await resource.read(uri, { ...principal, db: rt.options.db }) } catch { return false }
}
export async function eventVisible(rt: Runtime, principal: Principal, event: AgentEvent, access?: ResourceEventAccess): Promise<boolean> {
  if (event.tombstone) return false
  const { person } = principal
  const resource = eventResource(rt, event.uri)
  if (resource) return resourceEventVisible(rt, principal, resource, event.uri, access)
  if (event.uri.startsWith(`${rt.options.origin}/agents/approvals/`)) {
    const row = await rt.options.db.prepare('SELECT saved FROM agent_door_approvals WHERE id=?').bind(event.uri.split('/').pop()).first<{ saved: string }>()
    if (!row) return false
    const saved = JSON.parse(row.saved)
    return person.id === saved.principal.person.id || (await matchingRefs(rt, person, saved.principal.person.id, saved.approvers)).length > 0
  }
  if (event.uri.startsWith(`${rt.options.origin}/agents/reviews/`)) {
    const row = await rt.options.db.prepare('SELECT saved FROM agent_door_reviews WHERE id=?').bind(event.uri.split('/').pop()).first<{ saved: string }>()
    if (!row) return false
    const saved = JSON.parse(row.saved)
    return (await matchingRefs(rt, person, saved.principal.person.id, saved.reviewers)).length > 0
  }
  if (event.uri.startsWith(`${rt.options.origin}/agents/policy/`)) return !!businessRole(rt.options.people, person)
  return false
}
export async function listEvents(rt: Runtime, principal: Principal, after: string | undefined, limit: number) {
  const position = after ? await rt.options.db.prepare('SELECT sequence FROM agent_door_events WHERE id=?').bind(after).first<{ sequence: number }>() : null
  if (after !== undefined && !position) throw new ToolRefusal('invalid_cursor', 'This cursor is not in the retained event log. Replay without after to restart.')
  const access = await rt.options.resourceEventAccess?.({ ...principal, db: rt.options.db })
  const events: AgentEvent[] = []
  let sequence = position?.sequence ?? 0, cursor = after ?? null
  // Scan bounded pages, advancing over invisible records without exposing them.
  while (events.length < limit) {
    const rows = (await rt.options.db.prepare('SELECT sequence,id,event FROM agent_door_events WHERE sequence>? ORDER BY sequence LIMIT 200').bind(sequence).all<{ sequence: number; id: string; event: string }>()).results
    if (!rows.length) break
    for (const row of rows) {
      sequence = row.sequence
      const event: AgentEvent = JSON.parse(row.event)
      if (await eventVisible(rt, principal, event, access)) { events.push(event); cursor = row.id }
      if (events.length === limit) break
    }
    if (rows.length < 200) break
  }
  if (events.length && rt.options.projectEventActors) {
    const actors = await rt.options.projectEventActors(events.map(event => event.actor))
    for (const [index, event] of events.entries()) event.actor = actors[index]!
  }
  await access?.fence()
  return { events, cursor }
}
export const eventsToolInfo = (seed: string): Pick<ToolDefinition, 'name' | 'title' | 'description' | 'scope' | 'readOnly' | 'classes' | 'clauses'> => ({
  name: `${seed}.events.list`, title: 'List events', description: 'Read retained changes visible to the sponsoring person.', scope: 'events:read', readOnly: true,
  classes: ['standard'], clauses: ['BASE-AGENT-010'],
})
export const eventsTool = (rt: Runtime): ToolDefinition => ({
  ...eventsToolInfo(rt.options.seed),
  inputSchema: { type: 'object', properties: { after: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 200 } }, additionalProperties: false },
  outputSchema: { type: 'object', properties: { events: { type: 'array', items: { type: 'object' } }, cursor: { type: ['string', 'null'] } }, required: ['events', 'cursor'], additionalProperties: false },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(args, ctx) { return { result: await listEvents(rt, { person: ctx.person, agent: ctx.agent, scopes: [...ctx.scopes], clientId: ctx.clientId, consent: ctx.consent }, args.after as string | undefined, Number(args.limit ?? 100)) } },
})
