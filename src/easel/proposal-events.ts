import type { AgentEvent, EventActor } from '../modules/agent-door/types'
import { erasureMaps } from './erasure'
import { transformErased } from './erasure-map.mjs'
import { uid, type Actor, type Row } from './types'

export const proposalUri = (id: string) => `easel://proposals/${encodeURIComponent(id)}`
type ProposalEventType = 'proposal.created' | 'proposal.updated' | 'proposal.submitted' | 'proposal.promoted' | 'proposal.declined' | 'proposal.deleted'

function proposalEventType(before: Row | undefined, after: Row | undefined): ProposalEventType {
 if (!after) return 'proposal.deleted'
 if (!before) return 'proposal.created'
 if (before.value.proposalStatus !== after.value.proposalStatus) {
  switch (after.value.proposalStatus) {
   case 'submitted': return 'proposal.submitted'
   case 'promoted': return 'proposal.promoted'
   case 'declined': return 'proposal.declined'
  }
 }
 return 'proposal.updated'
}

function eventActor(actor: Actor): EventActor {
 const person = { id: actor.id, name: actor.name }
 if (!actor.agent) return { kind: 'person', person }
 const agent = { id: actor.agent.id ?? actor.token?.id ?? actor.agent.via, name: actor.agent.name }
 const sponsor = actor.agent.sponsor ?? person
 return { kind: 'agent', agent, for: sponsor, label: `${agent.name} for ${sponsor.name}` }
}

export async function projectEventActors(db: D1Database, actors: EventActor[]): Promise<EventActor[]> {
 const maps = await erasureMaps(db)
 if (!maps.length) return actors
 const identity = (person: { id: string; name: string }) => {
  const [id, name] = transformErased([person.id, person.name], maps)
  return { id, name }
 }
 return actors.map(actor => {
  if (actor.kind === 'business') return actor
  if (actor.kind === 'person') return { ...actor, person: identity(actor.person) }
  const agent = identity(actor.agent), sponsor = identity(actor.for)
  return { ...actor, agent, for: sponsor, label: `${agent.name} for ${sponsor.name}` }
 })
}

/** Record only proposal metadata. The resource reader controls access to the plan itself. */
export function proposalEventStatement(db: D1Database, actor: Actor, at: string, before?: Row, after?: Row) {
 const row = after ?? before
 if (row?.kind !== 'scenario' || row.value.kind !== 'proposal') return null
 const event: AgentEvent = { id: uid(), type: proposalEventType(before, after), uri: proposalUri(row.id), actor: eventActor(actor), at }
 return db.prepare('INSERT INTO agent_door_events(id,uri,event) VALUES(?,?,?)').bind(event.id, event.uri, JSON.stringify(event))
}
