import { ToolRefusal, type ResourceDefinition } from '../modules/agent-door/index.ts'
import { nativeAction, recordClasses } from './native.ts'
import type { Data } from '../easel/types'

const families = ['scenarios', 'proposals'] as const
const variancePrefix = 'easel://variance/'

function decodeSegment(encoded: string) {
 try {
  const value = decodeURIComponent(encoded)
  return value && encodeURIComponent(value) === encoded ? value : null
 } catch { return null }
}

export function scenarioLink(record: Data) {
 const family = record.kind === 'proposal' ? 'proposals' : 'scenarios'
 return { uri: `easel://${family}/${encodeURIComponent(record.id)}`, name: String(record.name ?? 'Scenario') }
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
   const { result } = await nativeAction('variance', { scenario, month }, ctx, true)
   const row = result.rows.find((record: Data) => record.key === key)
   return row ? { json: { month: result.month, currency: result.currency, row }, untrusted: true } : null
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
   const id = decodeSegment(uri.slice(`easel://${family}/`.length))
   if (!id) return null
   const { result } = await nativeAction('scenario', { scenario: id }, ctx, true)
   if (family === 'proposals' && result.scenario?.kind !== 'proposal') return null
   return { json: result, untrusted: true }
  },
 }))
 return [...scenarios, varianceResource]
}
