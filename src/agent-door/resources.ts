import { ToolRefusal, type ResourceDefinition } from '../modules/agent-door/index.ts'
import type { ResourceContext, ResourceEventAccess } from '../modules/agent-door/types.ts'
import { nativeAction, nativeContext, recordClasses } from './native.ts'
import { Fault, find, type Data } from '../easel/types'
import { proposalUri } from '../easel/proposal-events'
import { canSeeScenario } from '../easel/scenario-access'
import { readFence } from '../easel/store'

const families = ['scenarios', 'proposals'] as const
type Family = typeof families[number]

function scenarioId(uri: string, family: Family) {
 const prefix = `easel://${family}/`
 if (!uri.startsWith(prefix)) return null
 const encoded = uri.slice(prefix.length)
 try {
  const id = decodeURIComponent(encoded)
  return id && encodeURIComponent(id) === encoded ? id : null
 } catch { return null }
}

export function scenarioLink(record: Data) {
 const uri = record.kind === 'proposal' ? proposalUri(record.id) : `easel://scenarios/${encodeURIComponent(record.id)}`
 return { uri, name: String(record.name ?? 'Scenario') }
}

/** Resource contents use the native view, erasure projection and live read fence. */
export function planningResources(): ResourceDefinition[] {
 return families.map(family => ({
  uriTemplate: `easel://${family}/{id}`, name: family === 'proposals' ? 'Planning proposal' : 'Planning scenario',
  description: 'Current native scenario view under the sponsoring person’s live grants.',
  mimeType: 'application/json', scope: 'planning:read', classes: ['standard', 'sensitive'],
  classify: record => recordClasses(record.json),
  async read(uri, ctx) {
   const id = scenarioId(uri, family)
   if (!id) return null
   const { result } = await nativeAction('scenario', { scenario: id }, ctx, true)
   if (family === 'proposals' && result.scenario?.kind !== 'proposal') return null
   return { json: result, untrusted: true }
  },
 }))
}

export async function planningResourceEventAccess(ctx: ResourceContext): Promise<ResourceEventAccess> {
 const { x, s, revision } = await nativeContext(ctx)
 return {
  canRead(uri) {
   const proposalId = scenarioId(uri, 'proposals')
   const id = proposalId ?? scenarioId(uri, 'scenarios')
   const scenario = id && find(s, 'scenario', id)
   return !!scenario && (!proposalId || scenario.kind === 'proposal') && canSeeScenario(x, scenario)
  },
  async fence() {
   try { await readFence(ctx.db, x.actor, revision) }
   catch (error) {
    if (error instanceof Fault && error.status === 409) throw new ToolRefusal('revision_conflict', error.message)
    throw error
   }
  },
 }
}
