// CYCLE-001: finance sets a dated task and turns reminders on; the assignee
// sees and completes it; a viewer has no calendar. CYCLE-003: the contributor
// follows notifications to the exact records and loses access when reassigned.
// Both at desktop and phone widths.
import assert from 'node:assert/strict'
import { mkdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { command, fresh, freePort, start } from './browser-runtime.mjs'
import { api, noOverflow, session } from './browser-journey.mjs'
import { seedParallelMonth } from './parallel-month-fixture.mjs'

const { chromium } = await import(process.env.EASEL_PLAYWRIGHT_MODULE ?? '@playwright/test')
const existing = process.argv.includes('--existing'), root = existing ? process.cwd() : await fresh()
const evidence = resolve(process.env.EASEL_EVIDENCE ?? '.cache/easel-calendar')
await mkdir(evidence, { recursive: true })
let server, browser
const cycle = page => page.getByRole('navigation', { name: 'Easel' }).getByRole('button', { name: 'Budget cycle', exact: true }).click()
const calendar = page => page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'Planning calendar', exact: true }) })
const notifications = page => page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'Notifications', exact: true }) })
const unavailable = page => page.getByRole('alert').filter({ hasText: 'This notification’s record is unavailable' }).and(page.locator(':focus'))
async function followRecord(page, id, target) {
 const href = `/app?tab=cycle&record=${encodeURIComponent(id)}`
 await notifications(page).locator(`a[href="${href}"]`).first().click()
 await page.waitForURL(url => url.pathname + url.search === href)
 await target.and(page.locator(':focus')).waitFor()
 assert.ok(await target.evaluate(el => {
  const { top, bottom } = el.getBoundingClientRect()
  return bottom > 0 && top < window.innerHeight
 }), 'The focused record is in the viewport')
 return href
}
try {
 const port = await freePort()
 await command(root, ['setup', '--owner-email', 'owner@example.test', '--port', String(port)])
 server = await start(root, port)
 browser = await chromium.launch({ headless: true, ...(process.env.EASEL_CHROMIUM_PATH ? { executablePath: process.env.EASEL_CHROMIUM_PATH } : {}), args: ['--use-mock-keychain', '--password-store=basic'] })
 const setup = await session(browser, root, server.origin, 'owner', 1440)
 await setup.page.goto(server.origin + '/app?tab=cycle&record=missing')
 await unavailable(setup.page).waitFor()
 const call = (p, b) => api(setup.context, server.origin, p, b)
 const kit = (op, b) => call(`import/actuals/${op}`, b)
 const member = department => call('command/member', { email: 'sales@dev.localhost', name: 'Delivery planner', role: 'contributor', departments: [department] })
 const metricName = 'Investigate delivery overspend'
 const { department } = await seedParallelMonth((op, b) => call(`command/${op}`, b), call, kit, {
  async beforeActuals({ department }) {
   await member(department.id)
   await (await session(browser, root, server.origin, 'sales', 1440)).context.close()
   await call('command/metric-rule-save', { kind: 'overspend', name: metricName, department: department.id, owner: 'sales@dev.localhost', percent: '10', amount: '0', dueDays: 3 })
  },
 })
 const metricTask = (await call('metric-tasks')).tasks.find(task => task.name === metricName)
 assert.ok(metricTask, 'Closing the month triggered the assigned task')
 const otherDepartment = await call('command/department', { name: 'Operations' })
 await call('command/member', { email: 'board@dev.localhost', name: 'Board', role: 'viewer' })
 const history = Array.from({ length: 12 }, (_, month) => `2025-${String(month + 1).padStart(2, '0')}-01,500,Consulting,350`)
 const prior = { filename: 'prior-year.csv', csv: ['Date,Account,Department,Amount', ...history].join('\n'), columns: { date: 'Date', account: 'Account', department: 'Department', amount: 'Amount' }, dateFormat: 'YYYY-MM-DD', amountMode: 'debit-positive' }
 await kit('commit', { ...prior, fingerprint: (await kit('preview', prior)).fingerprint })
 const budget = await call('command/budget-from-actuals', { name: 'Next budget from actuals' })
 await call('command/request-submissions', { scenario: budget.id, departments: [department.id], due: '2026-10-30' })
 for (const width of [1440, 390]) {
  const commentText = `Width ${width}: @sales@dev.localhost please check hosting`
  const comment = await call('command/comment', { scenario: budget.id, department: department.id, text: commentText })
  await call('command/comment', { scenario: budget.id, department: department.id, text: 'Another note for @sales@dev.localhost in the same budget and department' })
  const finance = await session(browser, root, server.origin, 'owner', width)
  try {
   const page = finance.page
   await cycle(page)
   const card = calendar(page)
   await card.getByText(/company zone, America\/New_York/).waitFor()
   await card.getByLabel('Task', { exact: true }).selectOption('review-headcount')
   await card.getByLabel('Task name', { exact: true }).fill(`Review headcount ${width}`)
   await card.getByLabel('Department', { exact: true }).selectOption(department.id)
   await card.getByLabel('Owner', { exact: true }).selectOption('sales@dev.localhost')
   await card.getByLabel('Due date', { exact: true }).fill('2026-10-30')
   await card.getByRole('button', { name: 'Add task', exact: true }).click()
   const row = card.getByRole('row').filter({ hasText: `Review headcount ${width}` })
   await row.waitFor()
   assert.match(await row.innerText(), /EDT[\s\S]*Escalates[\s\S]*EST/)
   await card.getByLabel('Send reminders, escalations and digests', { exact: true }).check()
   await card.getByRole('button', { name: 'Save reminders', exact: true }).click()
   await card.getByText(/Reminders are on, sent as scheduler:calendar/).waitFor()
   await noOverflow(page, `CYCLE-001 finance calendar ${width}`)
   await card.screenshot({ path: join(evidence, `calendar-finance-${width}.png`) })
  } finally { await finance.context.close() }
  const owner = await session(browser, root, server.origin, 'sales', width)
  try {
   const page = owner.page
   await api(owner.context, server.origin, 'command/submit', { scenario: budget.id, department: department.id })
   const reason = `Please revise the hosting costs for review at ${width}`
   const returned = await call('command/return-submission', { scenario: budget.id, department: department.id, reason })
   await cycle(page)
   const card = calendar(page)
   const taskName = `Review headcount ${width}`
   const task = (await api(owner.context, server.origin, 'calendar')).tasks.find(task => task.name === taskName)
   assert.ok(task)
   const row = card.getByRole('row').filter({ hasText: taskName })
   const calendarHref = await followRecord(page, task.id, row)
   await row.getByRole('button', { name: 'Mark complete', exact: true }).click()
   await row.getByText('Completed', { exact: true }).waitFor()
   assert.equal(await card.getByRole('heading', { name: 'New planning task', exact: true }).count(), 0)
   await noOverflow(page, `CYCLE-001 assignee calendar ${width}`)
   await card.screenshot({ path: join(evidence, `calendar-assignee-${width}.png`) })
   const commentItem = page.getByRole('listitem').filter({ has: page.getByText(commentText, { exact: false }) })
   const commentHref = await followRecord(page, comment.id, commentItem)
   assert.equal(await page.getByLabel('Budget', { exact: true }).inputValue(), budget.id)
   const submissionRow = page.getByRole('table', { name: 'Department submissions' }).getByRole('row').filter({ hasText: reason })
   const returnHref = await followRecord(page, returned.id, submissionRow)
   assert.equal(await page.getByLabel('Budget', { exact: true }).inputValue(), budget.id)
   assert.match(await submissionRow.innerText(), /returned/)
   const metricItem = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: `${metricName} open`, exact: true }) })
   const metricHref = await followRecord(page, metricTask.id, metricItem)
   assert.match(await metricItem.innerText(), /450.00.*400.00.*50.00/)
   const notes = notifications(page)
   await notes.getByLabel('Notify me', { exact: true }).selectOption('digest')
   const saved = page.waitForResponse(r => r.url().endsWith('/api/easel/notifications') && r.ok())
   await notes.getByRole('button', { name: 'Save notification preference', exact: true }).click()
   await saved
   assert.equal((await api(owner.context, server.origin, 'notifications')).preference.mode, 'digest')
   await noOverflow(page, `CYCLE-003 notifications ${width}`)
   await notes.screenshot({ path: join(evidence, `notifications-${width}.png`) })
   await api(owner.context, server.origin, 'notifications/preference', { mode: 'email' })
   await member(otherDepartment.id)
   for (const href of [commentHref, returnHref, metricHref, calendarHref]) {
    await page.goto(server.origin + href)
    await unavailable(page).waitFor()
    await notifications(page).getByRole('link', { name: 'Open notification record', exact: true }).and(page.locator(`a[href="${href}"]`)).first().waitFor()
    assert.equal(await page.getByText(commentText, { exact: false }).count(), 0)
    assert.equal(await page.getByText(reason, { exact: false }).count(), 0)
    assert.equal(await page.getByText(metricName, { exact: false }).count(), 0)
    assert.equal(await page.getByText(taskName, { exact: false }).count(), 0)
   }
   await noOverflow(page, `CYCLE-003 unavailable notification ${width}`)
   await member(department.id)
  } finally { await owner.context.close() }
  const board = await session(browser, root, server.origin, 'board', width)
  try {
   await cycle(board.page)
   assert.equal(await board.page.getByRole('heading', { name: 'Planning calendar', exact: true }).count(), 0)
  } finally { await board.context.close() }
  console.log(`CYCLE-001 ${width}: task, reminders, completion and viewer exclusion; CYCLE-003 exact focus, inaccessible records and digest preference`)
 }
 await setup.context.close()
} finally {
 await browser?.close()
 await server?.close()
 if (!existing) await rm(root, { recursive: true, force: true })
}
