// CYCLE-001: edit the native calendar and dispatch through the fake mail edge.
import assert from 'node:assert/strict'
import { builtBrowserRuntime } from './built-browser-runtime.mjs'
import { noOverflow } from './browser-journey.mjs'

const { chromium } = await import(process.env.EASEL_PLAYWRIGHT_MODULE ?? '@playwright/test')
let now = '2026-10-26T12:00:00.000Z'
const messages = []
const runtime = await builtBrowserRuntime({
 https: true,
 now: () => now,
 bindings: { AUTH_LOCAL: 'false', MAIL_PROVIDER: 'resend', MAIL_API_KEY: crypto.randomUUID() },
 outbound: async request => {
  assert.equal(new URL(request.url).origin, 'https://api.resend.com')
  messages.push(await request.json())
  return Response.json({ id: crypto.randomUUID() })
 },
})
let browser
try {
 browser = await chromium.launch({ headless: true, ...(process.env.EASEL_CHROMIUM_PATH ? { executablePath: process.env.EASEL_CHROMIUM_PATH } : {}), args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic'] })
 const context = await browser.newContext({ ignoreHTTPSErrors: true })
 const get = async (path, who = context) => {
  const response = await who.request.get(runtime.origin + '/api/easel/' + path)
  assert.equal(response.status(), 200, path)
  return response.json()
 }
 const post = async (path, data, status = 200, who = context) => {
  const response = await who.request.post(runtime.origin + path, { headers: { origin: runtime.origin }, data, maxRedirects: 0 })
  assert.equal(response.status(), status, path)
  return status === 200 ? response.json() : null
 }
 const command = (op, data) => post('/api/easel/command/' + op, data)
 await post('/auth/bootstrap', { token: runtime.bootstrap, displayName: 'Fran Finance' }, 303)
 const page = await context.newPage()
 await page.goto(runtime.origin + '/setup')
 await page.getByLabel('I confirm this owner account is ready to use.', { exact: true }).check()
 await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
 await page.waitForURL('**/app')
 await command('workspace', { name: 'Harbour Analytics', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const engineering = await command('department', { name: 'Engineering' })
 const person = async (email, name) => {
  await command('member', { email, name, role: 'contributor', departments: [engineering.id] })
  await post('/api/easel/invite', { email })
  const invitation = messages.find(m => m.to.includes(email))
  assert.ok(invitation)
  const link = new URL(invitation.text.match(/https:\/\/\S+\/auth\/confirm\?token=\S+/)[0])
  const assignee = await browser.newContext({ ignoreHTTPSErrors: true })
  await post('/auth/confirm', { token: link.searchParams.get('token') }, 303, assignee)
  return assignee
 }
 const originalEmail = 'original@example.test', revisedEmail = 'revised@example.test'
 const original = await person(originalEmail, 'Original planner')
 const revised = await person(revisedEmail, 'Revised planner')

 await page.goto(runtime.origin + '/app?tab=cycle')
 const calendar = page.locator('#planning-calendar')
 const tasks = calendar.getByRole('table', { name: 'Planning tasks', exact: true })
 const button = (scope, name) => scope.getByRole('button', { name, exact: true })
 const field = name => calendar.getByLabel(name, { exact: true })
 const edited = []
 for (const width of [1440, 390]) {
  await page.setViewportSize({ width, height: 1000 })
  const name = `Headcount review ${width}`
  const prior = await command('calendar-task-save', { kind: 'review-headcount', name, department: engineering.id, owner: originalEmail, due: '2026-10-30' })
  await page.reload()
  const row = tasks.getByRole('row').filter({ hasText: name })
  await button(row, 'Edit task').click()
  assert.equal(await field('Owner').inputValue(), originalEmail)
  assert.equal(await field('Due date').inputValue(), '2026-10-30')
  if (width === 390) {
   await command('member', { email: originalEmail, name: 'Original planner', role: 'contributor', departments: [engineering.id], active: false })
   await page.reload()
   await button(row, 'Edit task').click()
   await calendar.getByText('The current owner is no longer eligible. Choose a new owner to save changes.', { exact: true }).waitFor()
   assert.equal(await field('Owner').inputValue(), '')
   assert.equal(await field('Owner').evaluate(select => select.validity.valueMissing), true)
  }
  await field('Owner').selectOption(revisedEmail)
  await field('Due date').fill('2026-11-03')
  await noOverflow(page, `CYCLE-001 editing at ${width}`)
  await button(calendar, 'Save task changes').click()
  await row.getByText('Revised planner', { exact: true }).waitFor()
  await page.reload()
  await row.getByText('Revised planner', { exact: true }).waitFor()
  assert.match(await row.innerText(), /11\/03\/2026[\s\S]*EST/)
  const task = (await get('calendar')).tasks.find(t => t.id === prior.id)
  assert.equal(task.revision, prior.revision + 1)
  assert.equal(task.department, engineering.id)
  assert.equal(task.kind, 'review-headcount')
  edited.push(task)
 }
 await command('member', { email: originalEmail, name: 'Original planner', role: 'contributor', departments: [engineering.id], active: true })
 assert.deepEqual((await get('calendar', original)).tasks, [])
 assert.ok(!(await get('calendar', original)).ownersByDepartment)
 assert.deepEqual((await get('calendar', revised)).tasks.map(t => t.id).sort(), edited.map(t => t.id).sort())
 assert.ok((await get('notifications', original)).notifications.every(n => !edited.some(t => t.id === n.record)))
 assert.deepEqual((await get('notifications', revised)).notifications.filter(n => n.event === 'calendar-task').map(n => n.record).sort(), edited.map(t => t.id).sort())

 await field('Send reminders, escalations and digests').check()
 await button(calendar, 'Save reminders').click()
 await calendar.getByText(/Reminders are on/).waitFor()
 const worker = await runtime.mf.getWorker()
 const run = async at => { now = at; await worker.scheduled({ cron: '*/15 * * * *' }) }
 const reminders = () => messages.filter(m => m.subject.startsWith('Reminder: Headcount review'))
 await run('2026-10-29T13:00:00.000Z') // Original 09:00 EDT
 await run('2026-11-02T13:59:00.000Z') // One minute before revised 09:00 EST
 assert.deepEqual(reminders(), [])
 await run('2026-11-02T14:00:00.000Z')
 await run('2026-11-02T14:15:00.000Z')
 assert.deepEqual(reminders().map(m => [m.to, m.subject]).sort(), edited.map(t => [[revisedEmail], `Reminder: ${t.name} is due 2026-11-03`]).sort())
 const deliveries = (await get('calendar')).deliveries.filter(d => d.kind === 'reminder')
 assert.equal(deliveries.length, edited.length)
 for (const delivery of deliveries) {
  assert.equal(delivery.recipient, revisedEmail)
  assert.equal(delivery.scheduledAt, '2026-11-02T14:00:00.000Z')
  assert.equal(delivery.dispatchedAt, delivery.scheduledAt)
  assert.equal(delivery.status, 'accepted')
 }
 await page.reload()
 const delivered = calendar.getByRole('table', { name: 'Reminder and escalation deliveries', exact: true })
 await delivered.getByText(revisedEmail, { exact: true }).first().waitFor()
 assert.equal(await delivered.getByText(revisedEmail, { exact: true }).count(), edited.length)
 console.log('CYCLE-001: edits persist at desktop and phone widths, and only the new owner gets each reminder once at the revised company time')
} finally {
 await browser?.close()
 await runtime.close()
}
