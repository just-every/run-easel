import assert from 'node:assert/strict'
import { builtBrowserRuntime } from './built-browser-runtime.mjs'

const { chromium } = await import(process.env.EASEL_PLAYWRIGHT_MODULE ?? '@playwright/test')
const messages = []
const runtime = await builtBrowserRuntime({ https: true,
 bindings: { AUTH_LOCAL: 'false', MAIL_PROVIDER: 'resend', MAIL_API_KEY: 'synthetic-easel-1' },
 outbound: async request => {
  assert.equal(new URL(request.url).hostname, 'api.resend.com')
  messages.push(await request.json())
  return Response.json({ id: crypto.randomUUID() })
 },
})
let browser
try {
 browser = await chromium.launch({ headless: true, executablePath: process.env.EASEL_CHROMIUM_PATH, args: ['--no-sandbox'] })
 const owner = await browser.newContext({ ignoreHTTPSErrors: true })
 const viewer = await browser.newContext({ ignoreHTTPSErrors: true })
 const send = async (who, path, body, expected = 200, method = body === undefined ? 'GET' : 'POST') => {
  const response = await who.request.fetch(runtime.origin + path, { method, data: body, maxRedirects: 0,
   headers: { origin: runtime.origin, 'mcp-protocol-version': '2025-11-25' },
  })
  assert.equal(response.status(), expected, path)
  return expected === 200 ? response.json() : null
 }
 const command = (op, body, expected) => send(owner, `/api/easel/command/${op}`, body, expected)
 await send(owner, '/auth/bootstrap', { token: runtime.bootstrap, displayName: 'Synthetic Finance' }, 303)
 await command('workspace', { name: 'Synthetic event company', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const department = await command('department', { name: 'Sales' })
 const line = await command('line', { name: 'Software', type: 'operating-expense' })
 const email = 'synthetic-events@example.test'
 await command('member', { email, name: 'Synthetic viewer', role: 'viewer' })
 await send(owner, '/api/easel/invite', { email })
 const invitation = messages.find(message => message.to.includes(email))
 assert.ok(invitation)
 const token = new URL(invitation.text.match(/https:\/\/\S+\/auth\/confirm\?token=\S+/)[0]).searchParams.get('token')
 await send(viewer, '/auth/confirm', { token }, 303)
 await send(owner, '/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1',
  rules: [{ id: 'all', class: '*', do: 'autonomous' }], spend: { none: true },
 } }, 200, 'PUT')

 const state = await send(owner, '/api/easel/state')
 const from = state.scenarios.find(scenario => scenario.kind === 'budget').id
 const create = name => command('proposal-create', { from, name, request: 'Review a synthetic expense', privateSandbox: true })
 const watched = await create('Watched proposal'), control = await create('Still shared proposal')
 const share = (proposal, mode, revision = proposal.revision, expected) => command('scenario-share', { scenario: proposal.id, revision, email, mode }, expected)
 await share(watched, 'read')
 await share(control, 'read')
 const uri = proposal => `easel://proposals/${proposal.id}`
 const uris = [uri(watched), uri(control)]

 let id = 0
 const replay = async (who, after, limit = 100) => {
  const { result, error } = await send(who, '/mcp', { jsonrpc: '2.0', id: ++id, method: 'tools/call',
   params: { name: 'easel.events.list', arguments: { after, limit } },
  })
  assert.ok(result?.structuredContent && !result.isError, JSON.stringify(error ?? result?._meta))
  return result.structuredContent
 }
 const cookie = (await viewer.cookies()).map(({ name, value }) => `${name}=${value}`).join('; ')
 const listen = async path => {
  const response = await runtime.mf.dispatchFetch(runtime.origin + path, { method: 'POST', signal: AbortSignal.timeout(15000),
   headers: { origin: runtime.origin, cookie, 'content-type': 'application/json', 'mcp-protocol-version': '2025-11-25' },
   body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'subscriptions/listen', params: { notifications: { resourceSubscriptions: uris } } }),
  })
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /text\/event-stream/)
  const reader = response.body.getReader(), decoder = new TextDecoder()
  let buffer = ''
  const next = async () => {
   while (!buffer.includes('\n\n')) {
    const chunk = await reader.read()
    assert.ok(!chunk.done, 'The event stream remains open')
    buffer += decoder.decode(chunk.value, { stream: true })
   }
   const boundary = buffer.indexOf('\n\n')
   const message = JSON.parse(buffer.slice(0, boundary).replace(/^data: /, ''))
   buffer = buffer.slice(boundary + 2)
   return message
  }
  return { next, close: () => reader.cancel() }
 }
 const ack = async stream => {
  const message = await stream.next()
  assert.equal(message.method, 'notifications/subscriptions/acknowledged')
  assert.deepEqual(message.params.notifications.resourceSubscriptions, uris)
 }
 const update = async (stream, expectedUri) => {
  const message = await stream.next()
  assert.equal(message.method, 'notifications/resources/updated')
  assert.equal(message.params.uri, expectedUri)
  const eventId = message.params._meta['com.runeditrun/eventId']
  assert.equal(typeof eventId, 'string')
  return eventId
 }

 const page = await owner.newPage()
 await page.goto(runtime.origin + '/setup')
 await page.getByLabel('I confirm this owner account is ready to use.', { exact: true }).check()
 await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
 await page.waitForURL('**/app')
 await page.goto(runtime.origin + '/app?tab=plan')
 await page.getByLabel('Scenario', { exact: true }).selectOption(watched.id)
 await page.getByText('Proposal: Review a synthetic expense', { exact: false }).waitFor()
 const expenses = page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'Expenses', exact: true }) })
 await expenses.getByLabel('Expense name').fill('Browser software expense')
 await expenses.getByLabel('Expense line').selectOption(line.id)
 await expenses.getByLabel('Department', { exact: true }).selectOption(department.id)
 await expenses.getByLabel('Amount', { exact: true }).fill('120')
 await expenses.getByLabel('Start month', { exact: true }).fill('2026-01')
 const saveExpense = async label => {
  const saved = page.waitForResponse(response => response.url().endsWith('/api/easel/command/expense'))
  await expenses.getByRole('button', { name: label, exact: true }).click()
  assert.equal((await saved).status(), 200)
 }

 const baseline = (await replay(viewer)).cursor
 assert.ok(baseline)
 const stream = await listen('/mcp')
 let firstId
 try {
  await ack(stream)
  const beforeEdit = Date.now()
  await saveExpense('Add expense')
  firstId = await update(stream, uri(watched))
  assert.ok(Date.now() - beforeEdit < 10000, 'The edit notifies the agent within ten seconds')
 } finally { await stream.close() }
 const firstPage = await replay(viewer, baseline, 1)
 assert.equal(firstPage.cursor, firstId)
 assert.deepEqual(firstPage.events.map(({ id, uri, type }) => ({ id, uri, type })),
  [{ id: firstId, uri: uris[0], type: 'proposal.updated' }])
 assert.deepEqual(Object.keys(firstPage.events[0]).sort(), ['actor', 'at', 'id', 'type', 'uri'])
 assert.equal(firstPage.events[0].actor.kind, 'person')
 assert.equal(firstPage.events[0].actor.person.name, 'Synthetic Finance')
 assert.ok(Number.isFinite(Date.parse(firstPage.events[0].at)))

 await expenses.getByRole('row').filter({ hasText: 'Browser software expense' }).getByRole('button', { name: 'Edit', exact: true }).click()
 await expenses.getByLabel('Amount', { exact: true }).fill('180')
 await saveExpense('Save expense')
 const catchUp = await replay(viewer, firstId)
 assert.equal(catchUp.events.length, 1)
 assert.equal(catchUp.events[0].type, 'proposal.updated')
 assert.equal(catchUp.events[0].uri, uris[0])
 assert.notEqual(catchUp.cursor, firstId)
 assert.deepEqual(await replay(viewer, firstId), catchUp)

 const reconnect = await listen('/api/easel/mcp')
 try {
  await ack(reconnect)
  await share(watched, 'remove', watched.revision, 409)
  assert.deepEqual(await replay(viewer, catchUp.cursor), { events: [], cursor: catchUp.cursor })
  const { scenario } = await send(owner, `/api/easel/scenario/${watched.id}`)
  await share(watched, 'remove', scenario.revision)
  await command('proposal-submit', { id: watched.id })
  await command('proposal-submit', { id: control.id })
  const controlId = await update(reconnect, uris[1])
  const visible = await replay(viewer, baseline)
  assert.deepEqual(visible.events.map(({ id, uri, type }) => ({ id, uri, type })),
   [{ id: controlId, uri: uris[1], type: 'proposal.submitted' }])
  assert.equal(visible.cursor, controlId)
  const ownerView = await replay(owner, catchUp.cursor)
  assert.deepEqual(ownerView.events.map(({ uri, type }) => ({ uri, type })), [
   { uri: uris[0], type: 'proposal.updated' },
   { uri: uris[0], type: 'proposal.submitted' },
   { uri: uris[1], type: 'proposal.submitted' },
  ])
 } finally { await reconnect.close() }
 console.log('PROBE BASE-AGENT-010: browser edits stream within ten seconds and replay by the same ID; revoking one proposal filters live and retained events')
} finally {
 await browser?.close()
 await runtime.close()
}
