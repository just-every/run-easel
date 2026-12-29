// REPORT-001: two private definitions, no transactions or scheduled deliveries.
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { command, fresh, freePort, start } from './browser-runtime.mjs'
import { api, noOverflow, session, settle } from './browser-journey.mjs'

const { chromium } = await import(process.env.EASEL_PLAYWRIGHT_MODULE ?? '@playwright/test')
const root = await fresh()
let browser, server
try {
 const port = await freePort()
 await command(root, ['setup', '--owner-email', 'owner@example.test', '--port', String(port)])
 server = await start(root, port)
 browser = await chromium.launch({ headless: true, executablePath: process.env.EASEL_CHROMIUM_PATH, args: ['--use-mock-keychain', '--password-store=basic'] })
 const { page, context } = await session(browser, root, server.origin, 'owner', 1440)
 const cmd = (op, body) => api(context, server.origin, `command/${op}`, body)
 await cmd('workspace', { name: 'Paper Lantern Studio', planStart: '2026-01', fiscalYearStart: 1, currency: 'USD' })
 const department = await cmd('department', { name: 'Studio' })
 const line = await cmd('line', { name: 'Prints', type: 'revenue' })
 const scenario = (await api(context, server.origin, 'state')).scenarios[0].id
 const save = (name, row, prior) => cmd('report-save', {
  id: prior?.id, revision: prior?.revision, name, scenario, audience: 'private', department: department.id,
  report: { row, period: prior ? 'month' : 'quarter', through: '2026-03', lines: [line.id] },
 })
 const first = await save('Spring review A', 'department')
 const second = await save('Spring review B', 'line')
 const reports = `${server.origin}/app?tab=reports`
 const picker = page.getByLabel('Saved report', { exact: true })
 const tab = name => page.getByRole('navigation', { name: 'Easel' }).getByRole('button', { name, exact: true }).click()
 const table = report => page.getByRole('table', { name: report.name, exact: true })
 const check = async (step, report, url = `${reports}&report=${report.id}`) => {
  await table(report).waitFor()
  await settle(page)
  assert.equal(page.url(), url)
  const id = await picker.inputValue()
  assert.equal(id, report.id)
  assert.equal(await picker.locator('option:checked').innerText(), report.name)
  const heading = await page.getByRole('heading', { name: report.name, exact: true }).innerText()
  const grouping = await page.locator('section.card').filter({ has: picker }).getByRole('status').innerText()
  const byLine = report.report.row === 'line'
  assert.equal(grouping, `${byLine ? 'Lines' : 'Departments'} by ${report.report.period} through 2026-03`)
  const groups = [...new Set(await table(report).getByRole('rowheader').allInnerTexts())]
  assert.deepEqual(groups, [byLine ? line.name : department.name])
  assert.equal(await table(report).getByRole('cell').first().innerText(), report.report.period === 'month' ? '2026-01' : 'FY2026 Q1')
  await noOverflow(page, step)
  console.log(step, { id, heading, grouping, groups })
 }

 await page.goto(reports)
 await check('Plain Reports', first, reports)
 await picker.selectOption(second.id)
 await check('Selected', second)
 const bookmark = page.url()
 await page.reload()
 await check('Reloaded', second)
 await page.goBack()
 await check('Back to plain Reports', first, reports)
 await page.goForward()
 await check('Forward to bookmark', second)
 await picker.selectOption(first.id)
 await check('Switched', first)
 await page.goBack()
 await check('Back', second)
 await page.goForward()
 await check('Forward', first)
 await page.goBack()
 await check('Back again', second)
 await tab('Overview')
 assert.equal(page.url(), `${server.origin}/app?tab=overview`)
 await tab('Reports')
 await check('Returned via tabs', second)

 // Hold real requests until the newer choice loads, then let them reach the app unchanged.
 for (const [label, slow, options] of [
  ['Late list', '**/api/easel/reports', { times: 1 }],
  ['Late report', `**/api/easel/dashboards/${first.id}/report`, {}],
 ]) {
  const gate = Promise.withResolvers()
  await page.route(slow, async route => { await gate.promise; await route.continue() }, options)
  try {
   const pending = page.waitForRequest(slow)
   await picker.selectOption(first.id)
   await pending
   const freshList = page.waitForResponse('**/api/easel/reports')
   await picker.selectOption(second.id)
   assert.equal((await freshList).status(), 200)
   await table(second).waitFor()
  } finally { gate.resolve() }
  await check(label, second)
  await page.unroute(slow)
 }

 await page.setViewportSize({ width: 390, height: 1000 })
 await picker.selectOption(first.id)
 await check('Switched away for amendment', first)
 const amended = await save('Revised spring review B', 'department', second)
 assert.equal(amended.id, second.id)
 await page.goBack()
 await check('Back after amendment', amended, bookmark)
 assert.equal(await picker.locator('option').first().getAttribute('value'), amended.id, 'The rename changed the order')
 await page.goto(bookmark)
 await check('Amended bookmark', amended, bookmark)
 await cmd('report-delete', { id: amended.id, revision: amended.revision })
 await page.reload()
 const unavailable = page.getByRole('alert').filter({ hasText: /saved report.*deleted.*choose another/i })
 await unavailable.waitFor()
 await settle(page)
 assert.equal(page.url(), bookmark)
 assert.equal(await picker.inputValue(), '')
 assert.equal(await page.getByRole('heading', { name: /spring review/i }).count(), 0)
 assert.equal(await table(first).count(), 0)
 assert.equal(await table(amended).count(), 0)
 assert.equal(await page.getByRole('table', { name: 'Office content preview' }).count(), 0)
 assert.equal(await page.getByRole('button', { name: 'Edit report', exact: true }).count(), 0)
 await noOverflow(page, 'Deleted report')
 await picker.selectOption(first.id)
 await check('Explicit recovery', first)
 assert.equal(await page.getByRole('alert').count(), 0)
 await page.goBack()
 await unavailable.waitFor()
 assert.equal(await picker.inputValue(), '')
 assert.equal(await table(first).count(), 0)
 await page.goForward()
 await check('Forward after recovery', first)
} finally {
 try { await browser?.close() } finally {
  try { await server?.close() } finally { await rm(root, { recursive: true, force: true }) }
 }
}
