import { ToolRefusal, type ResourceDefinition } from '../modules/agent-door/index.ts'
import type { ResourceContext, ResourceEventAccess } from '../modules/agent-door/types.ts'
import { nativeAction, nativeContext, recordClasses } from './native.ts'
import { Fault, find, type Data } from '../easel/types'
import { proposalUri } from '../easel/proposal-events'
import { canSeeScenario } from '../easel/scenario-access'
import { readFence } from '../easel/store'

const families = ['scenarios', 'proposals'] as const
const variancePrefix = 'easel://variance/'

function decodeSegment(encoded: string) {
 try {
  const value = decodeURIComponent(encoded)
  return value && encodeURIComponent(value) === encoded ? value : null
 } catch { return null }
}

type Family = typeof families[number]

function scenarioId(uri: string, family: Family) {
 const prefix = `easel://${family}/`
 if (!uri.startsWith(prefix)) return null
 const encoded = uri.slice(prefix.length)
 return decodeSegment(encoded)
}

export function scenarioLink(record: Data) {
 const uri = record.kind === 'proposal' ? proposalUri(record.id) : `easel://scenarios/${encodeURIComponent(record.id)}`
 return { uri, name: String(record.name ?? 'Scenario') }
}

export function varianceLinks(view: Data) {
 return view.rows.map((row: Data) => ({
  uri: variancePrefix + [view.forecast.id, view.month, row.key].map(encodeURIComponent).join('/'),
  name: `${row.lineName} · ${row.departmentName} · ${view.month}`,
 }))
}

const varianceResource: ResourceDefinition = {
 uriTemplate: `${variancePrefix}{forecast}/{month}/{key}`, name: 'Variance row',
 description: 'Closed-month Review amounts and source evidence under the sponsoring person’s live grants.',
 mimeType: 'application/json', scope: 'planning:read', classes: ['standard', 'sensitive'],
 classify: ({ json }) => recordClasses(json, (json as { row: { payroll: boolean } }).row.payroll),
 async read(uri, ctx) {
  const [scenario, month, key] = uri.slice(variancePrefix.length).split('/').map(decodeSegment)
  if (!scenario || !month || !key) return null
  try {
   const { result } = await nativeAction('variance', { scenario, month, rowKey: key }, ctx, true)
   return result.record ? { json: result.record, untrusted: true } : null
  } catch (error) {
   if (error instanceof ToolRefusal && ['forbidden', 'resource_unavailable'].includes(error.code)) return null
   throw error
  }
 },
}

/** Resource contents use the native view, erasure projection and live read fence. */
export function planningResources(): ResourceDefinition[] {
 const scenarios = families.map<ResourceDefinition>(family => ({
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
 return [...scenarios, varianceResource]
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
