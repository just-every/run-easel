import type { AgentEvent, Principal, Runtime } from './types.ts'
import { authenticate } from './credentials.ts'
import { decide } from './policy/decide.ts'
import { eventResource, eventVisible, resourceEventVisible } from './events.ts'
import { livePrincipal } from './execution.ts'
import { policyRefusal, policyState } from './policy-store.ts'
import { answered } from './policy/document.ts'
import { rpcError, type Rpc } from './wire.ts'
import { offers } from './capabilities.mjs'

export const subscriptionLifetimeMs = 120000
export async function subscriptions(rt: Runtime, request: Request, rpc: Rpc, principal: Principal): Promise<Response> {
  const requested = rpc.params?.notifications as { toolsListChanged?: unknown; resourceSubscriptions?: unknown } | undefined
  if (Array.isArray(requested?.resourceSubscriptions) && requested.resourceSubscriptions.length && !offers(rt.options.capabilities, 'resources')) return rpcError(rpc.id, -32000, 'Capability not declared', 200, { code: 'capability_not_declared', capability: 'resources' })
  const position = (await rt.options.db.prepare('SELECT COALESCE(MAX(sequence),0) AS seq FROM agent_door_events').first<{ seq: number }>())!.seq
  const requestedUris = principal.scopes.includes('events:read') && Array.isArray(requested?.resourceSubscriptions) ? requested.resourceSubscriptions : []
  const uris: string[] = []
  if (requestedUris.length) {
    try {
      const access = await rt.options.resourceEventAccess?.({ ...principal, db: rt.options.db })
      for (const uri of new Set(requestedUris)) {
        const resource = typeof uri === 'string' && eventResource(rt, uri)
        if (resource && await resourceEventVisible(rt, principal, resource, uri, access)) uris.push(uri)
      }
      await access?.fence()
    } catch {
      // An authority change while opening the stream admits no resource URIs.
      uris.length = 0
    }
  }
  const filter = { ...(requested?.toolsListChanged === true ? { toolsListChanged: true } : {}), ...(uris.length ? { resourceSubscriptions: uris } : {}) }
  const meta = { 'io.modelcontextprotocol/subscriptionId': rpc.id }
  const listed = async () => {
    const state = await policyState(rt)
    return rt.tools.filter(tool => tool.exposure !== 'invoke' && tool.classes.every(cls => answered(state.document, cls))).map(tool => tool.name).join(',')
  }
  let cursor = position, lastTools = await listed(), stopped = false, timer: ReturnType<typeof setTimeout> | undefined
  const started = rt.now(), encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (value: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(value)}\n\n`))
      const notify = (method: string, params: object, eventId?: string) => send({ jsonrpc: '2.0', method, params: { ...params, _meta: { ...meta, ...(eventId ? { 'com.runeditrun/eventId': eventId } : {}) } } })
      const close = () => {
        if (stopped) return
        stopped = true
        if (timer) clearTimeout(timer)
        try { send({ jsonrpc: '2.0', id: rpc.id, result: { resultType: 'complete', _meta: meta } }); controller.close() } catch { /* Consumer closed its stream. */ }
      }
      request.signal.addEventListener('abort', close, { once: true })
      notify('notifications/subscriptions/acknowledged', { notifications: filter })
      const tick = async () => {
        if (stopped) return
        try {
          const state = await policyState(rt), authenticated = await authenticate(rt.options, request, state.business)
          const person = authenticated && await livePrincipal(rt, authenticated)
          if (!person || policyRefusal(rt, state, ['standard']) || rt.now() - started >= subscriptionLifetimeMs) return close()
          const decision = decide({ document: state.document, revision: state.revision, call: { seed: rt.options.seed, specialist: person.agent.specialist ?? null, agent: person.agent.id, classes: [{ class: 'standard', facts: { measure: 1 } }] }, usageToday: () => 0 })
          if (decision.result === 'blocked' || decision.result === 'approval') return close()
          if (uris.length && person.scopes.includes('events:read')) {
            const rows = (await rt.options.db.prepare(
              'SELECT sequence,event FROM agent_door_events WHERE sequence>? AND uri IN (SELECT value FROM json_each(?)) ORDER BY sequence LIMIT 200',
            ).bind(cursor, JSON.stringify(uris)).all<{ sequence: number; event: string }>()).results
            if (rows.length) {
              const access = await rt.options.resourceEventAccess?.({ ...person, db: rt.options.db })
              const visible: AgentEvent[] = []
              for (const row of rows) {
                const event: AgentEvent = JSON.parse(row.event)
                if (await eventVisible(rt, person, event, access)) visible.push(event)
              }
              await access?.fence()
              for (const event of visible) notify('notifications/resources/updated', { uri: event.uri }, event.id)
            }
            cursor = rows.at(-1)?.sequence ?? cursor
          }
          if (filter.toolsListChanged) {
            const next = await listed()
            if (next !== lastTools) { lastTools = next; notify('notifications/tools/list_changed', {}) }
          }
          if (!stopped) timer = setTimeout(() => { void tick() }, 1000)
        } catch { close() }
      }
      timer = setTimeout(() => { void tick() }, 1000)
    },
    cancel() { stopped = true; if (timer) clearTimeout(timer) },
  })
  return new Response(stream, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' } })
}
