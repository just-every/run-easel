import { createAgentDoor } from '../modules/agent-door/index.ts'
import { createBusinessSettings } from '../modules/business-settings/index.ts'
import { runtimeBindings, operatorAuth, type Bindings } from '../auth.server'
import { doorTrust } from './trust.ts'
import { easelPeople } from './people.ts'
import { nativeContext } from './native.ts'
import { scopesFor } from './credentials.ts'
import { localCredential } from './credentials.ts'
import { planningTools } from './tools.ts'
import { agentLimits, notTools, specialist } from './catalogue.ts'
import { planningInstructions, planningPrompts } from './prompts.ts'
import { planningResourceEventAccess, planningResources } from './resources.ts'
import { agentAuditPage } from './audit-page.ts'
import { projectEventActors } from '../easel/proposal-events'
export async function agentResponse(request: Request, original: Bindings) {
 const path = new URL(request.url).pathname
 const businessPath = ['/api/rer/business-settings', '/rer-business-logo', '/rer-business.css'].includes(path)
 if (!businessPath && !['/mcp', '/api/easel/mcp', '/api/rer/agent-policy', '/api/rer/agent-access/revoke', '/api/rer/agent-decisions', '/agents', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'].includes(path) && !path.startsWith('/agents/')) return null
 const env = runtimeBindings(original), trust = doorTrust(env)
 if (businessPath) return createBusinessSettings({ db: env.DB, trust: env.RER_BUSINESS_TRUST, business: { settings: 1, values: ['display_name'], team: { roles: { admin: 'admin', member: 'member' } } }, team: operatorAuth(env).businessTeam }).handle(request)
 const door = createAgentDoor({ seed: 'easel', name: 'Easel', specialist, db: env.DB, origin: env.AUTH_ORIGIN, trust,
  capabilities: ['tools', 'policy', 'pause', 'audit', 'idempotency', 'prompts', 'resources', 'events', 'subscriptions'], prompts: planningPrompts, limits: agentLimits,
  people: easelPeople(env, !!trust), tools: planningTools(), resources: planningResources(), notTools, paths: ['/api/easel/mcp'],
  currentScopes: async principal => { try { return scopesFor((await nativeContext({ ...principal, db: env.DB })).x.actor) } catch { return [] } },
  resourceEventAccess: planningResourceEventAccess,
  projectEventActors: actors => projectEventActors(env.DB, actors),
  localCredentials: request => localCredential(request, env),

 })
 // Reuse the unchanged person door for exactly the same live audit authority.
 if (path === '/agents/audit') {
  if (request.method !== 'GET') return new Response(null, { status: 405 })
  const url = new URL(request.url); url.pathname = '/agents/api/audit'; url.search = ''
  const admission = await door.handle(new Request(url, request))
  if (!admission?.ok) return admission
  await admission.body?.cancel()
  return agentAuditPage()
 }
 const response = await door.handle(request)
 // The shared door owns transport and admission. Only its public discovery
 // instructions gain the seed's registry-generated planning guide.
 if (response?.headers.get('content-type')?.includes('application/json') && ['/mcp', '/api/easel/mcp'].includes(path)) {
  const body = await response.clone().json() as { result?: { instructions?: string } }
  if (typeof body.result?.instructions === 'string') return Response.json({ ...body, result: { ...body.result, instructions: planningInstructions() } }, { status: response.status, headers: response.headers })
 }
 return response
}
