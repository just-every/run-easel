import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { readDevKey, signInAs } from '../../src/modules/operator-auth/dev/sign-in-as.mjs'
import { api, noOverflow, settle, track } from '../../tests/browser-journey.mjs'
import { command, freePort, fresh, start } from '../../tests/browser-runtime.mjs'
import { proveFormulas, readWorkbook } from '../../tests/spreadsheet-proof.mjs'

const example = fileURLToPath(new URL('.', import.meta.url))
const profile = JSON.parse(await readFile(join(example, 'branding.json'), 'utf8'))
const root = await fresh()
let server, browser
try {
 await copyFile(join(example, 'branding.json'), join(root, 'src/branding.json'))
 execFileSync('git', ['apply', join(example, 'theme.patch')], { cwd: root })
 const port = await freePort()
 await command(root, ['setup', '--owner-email', 'owner@fernleaf.example', '--port', String(port)])
 assert.deepEqual(JSON.parse(await readFile(join(root, 'src/branding.json'), 'utf8')), profile)
 server = await start(root, port)
 const { origin } = server
 browser = await chromium.launch({ headless: true, executablePath: process.env.EASEL_CHROMIUM_PATH })
 const context = await browser.newContext({ viewport: { width: 390, height: 1000 }, acceptDownloads: true })
 const page = await context.newPage()
 track(page)
 await page.goto(server.openUrl).catch(() => { throw new Error('The local owner link did not open') })
 await page.waitForURL(origin + '/setup')
 await expect(page.locator('[data-rer-name]')).toHaveText(profile.name)
 const finish = page.getByRole('button', { name: 'Finish setup', exact: true })
 await expect(finish).toHaveCSS('background-color', 'rgb(36, 91, 59)')
 await page.getByRole('checkbox').check()
 await finish.click()
 await page.waitForURL(origin + '/app')
 const signIn = await context.newPage()
 await signIn.goto(origin + '/signin')
 await expect(signIn.getByRole('heading', { name: `Sign in to ${profile.name}` })).toBeVisible()
 await signIn.close()

 const call = (actor, op, body) => api(actor, origin, `command/${op}`, body)
 const owner = (op, body) => call(context, op, body)
 const read = path => api(context, origin, path)
 const tab = name => page.getByRole('navigation', { name: profile.name }).getByRole('button', { name, exact: true })
 const section = heading => page.locator('section.card').filter({ has: page.getByRole('heading', { name: heading, exact: true }) })

 await expect(page).toHaveTitle(`${profile.name} Dev`)
 await expect(page.getByText(profile.planIntro)).toBeVisible()
 await noOverflow(page, 'Fernleaf setup at 390px')
 await page.getByLabel('Company name', { exact: true }).fill(profile.name)
 await page.getByLabel('Company time zone', { exact: true }).selectOption('America/Los_Angeles')
 await page.getByLabel('First plan month', { exact: true }).fill('2027-01')
 await page.getByRole('button', { name: 'Create the plan' }).click()
 await expect(tab('Cash')).toHaveCSS('background-color', 'rgb(36, 91, 59)')

 const departments = []
 for (const name of ['Commercial Grounds', 'Residential Routes', 'Irrigation & Enhancements']) {
  departments.push(await owner('department', { name }))
 }
 const [commercial] = departments
 const line = await owner('line', { name: 'Grounds service revenue', type: 'revenue' })
 const dimension = await owner('dimension', { name: 'Service category' })
 const category = name => owner('dimension-member', { dimension: dimension.id, name })
 const contract = await category('Contract maintenance')
 await category('Enhancement projects')
 const storm = await category('Storm response')
 const state = await read('state')
 assert.deepEqual(
  [state.workspace.name, state.workspace.currency, state.workspace.fiscalYearStart, state.workspace.planStart, state.workspace.timeZone],
  [profile.name, 'USD', 1, '2027-01', 'America/Los_Angeles'],
 )
 const budget = state.scenarios.find(s => s.kind === 'budget')
 await tab('Plan').click()
 await page.getByLabel('Scenario', { exact: true }).selectOption(budget.id)

 for (const [name, member, amount] of [
  ['January site maintenance', contract, '12500'],
  ['January storm cleanup', storm, '4700'],
 ]) {
  const form = section('Monthly budget inputs').locator(':scope > details')
  if (await form.getAttribute('open') === null) await form.locator('summary').click()
  await form.getByLabel('Monthly schedule name').fill(name)
  await form.getByLabel('Monthly schedule line').selectOption(line.id)
  await form.getByLabel('Monthly schedule department').selectOption(commercial.id)
  await form.getByLabel('Dimension: Service category').selectOption(member.id)
  await form.getByLabel('Jan 2027 amount', { exact: true }).fill(amount)
  await form.getByRole('button', { name: 'Add monthly schedule', exact: true }).click()
  await expect(section('Monthly schedules').getByRole('cell', { name, exact: true })).toBeVisible()
  await settle(page)
 }

 const reports = section('Dimension planning and reports')
 await reports.getByLabel('Report dimension').selectOption(dimension.id)
 await expect(reports.getByRole('row', { name: /Service category: Contract maintenance/ })).toContainText('$12,500.00')
 await expect(reports.getByRole('row', { name: /Service category: Storm response/ })).toContainText('$4,700.00')
 const search = reports.getByRole('searchbox', { name: 'Search report members' })
 const memberSelect = reports.getByLabel('Report member', { exact: true })
 await search.fill('no matching service')
 await expect(reports.getByRole('status')).toHaveText('No report members match this search.')
 await expect(memberSelect.locator('option')).toHaveText(['All members'])
 await search.fill('  STORM  ')
 await expect(memberSelect.locator('option')).toHaveText(['All members', 'Storm response'])
 await memberSelect.selectOption(storm.id)
 await expect(reports.getByRole('row', { name: /Service category: Contract maintenance/ })).not.toContainText('$12,500.00')
 await expect(reports.getByRole('row', { name: /Service category: Storm response/ })).toContainText('$4,700.00')
 const download = reports.getByRole('link', { name: 'Download dimension report Excel' })
 const query = new URLSearchParams({ dimension: dimension.id, member: storm.id })
 const path = `/api/easel/dimension-report/${budget.id}/document.xlsx?${query}`
 await expect(download).toHaveAttribute('href', path)
 const file = page.waitForEvent('download')
 await download.click()
 const saved = await file
 assert.equal(await saved.failure(), null)
 const book = await readWorkbook(await readFile(await saved.path()))
 proveFormulas(book)
 const cells = book.getWorksheet('Cells')
 assert.equal(cells.getCell('E1').value, 'Amount (USD minor units)')
 assert.ok(cells.rowCount > 1)
 const amounts = []
 cells.eachRow((row, rowNumber) => {
  if (rowNumber === 1) return
  assert.equal(row.getCell(1).value, line.id)
  assert.equal(row.getCell(2).value, commercial.id)
  assert.deepEqual(JSON.parse(row.getCell(3).value), { [dimension.id]: storm.id })
  if (row.getCell(5).value !== 0) amounts.push([row.getCell(4).value, row.getCell(5).value])
 })
 assert.deepEqual(amounts, [['2027-01', 470000]])
 const categoryRows = book.getWorksheet('Service category')
 const january = new Map()
 categoryRows.eachRow((row, rowNumber) => {
  if (rowNumber > 1) january.set(row.getCell(1).value, row.getCell(2).result)
 })
 assert.equal(january.get('Storm response'), 470000)
 assert.equal(january.get('Contract maintenance'), 0)
 await noOverflow(page, 'Fernleaf dimension reporting at 390px')
 await page.setViewportSize({ width: 1440, height: 1000 })
 await noOverflow(page, 'Fernleaf dimension reporting at 1440px')

 await owner('member', { name: 'Commercial crew lead', email: 'sales@dev.localhost', role: 'contributor', departments: [commercial.id] })
 await owner('member', { name: 'Operations manager', email: 'engineering@dev.localhost', role: 'contributor', groupOnly: true })
 const key = await readDevKey(root)
 const signInAsPerson = async as => {
  const login = await signInAs({ origin, key, as, returnTo: '/app' })
  const person = await browser.newContext({ viewport: { width: 390, height: 1000 } })
  await person.addCookies(login.cookies.map(cookie => ({ ...cookie, url: origin })))
  return person
 }
 const reviewer = await signInAsPerson('engineering')
 const crewLead = await signInAsPerson('sales')
 const group = await owner('group-save', { name: 'Operations review', members: ['engineering@dev.localhost'], departments: { read: departments.map(d => d.id) } })
 for (const department of departments) {
  await owner('approval-chain-save', { department: department.id, version: null, steps: [{ name: 'Operations review', groups: [group.id] }] })
 }
 await owner('request-submissions', { scenario: budget.id, departments: [commercial.id] })
 await call(crewLead, 'submit', { scenario: budget.id, department: commercial.id })
 const row = (await read(`approval-chains/${budget.id}`)).departments.find(d => d.department === commercial.id)
 assert.equal(row.submission.status, 'reviewing')
 const approval = { scenario: budget.id, revision: (await read(`scenario/${budget.id}`)).scenario.revision }
 const blocked = await context.request.post(origin + '/api/easel/command/approve-budget', { headers: { origin }, data: approval })
 assert.equal(blocked.status(), 409)
 assert.match((await blocked.json()).error, /Commercial Grounds.*Operations review/)
 const reviewPage = await reviewer.newPage()
 reviewPage.on('dialog', dialog => dialog.accept())
 await reviewPage.goto(origin + '/app')
 await reviewPage.getByRole('navigation', { name: profile.name }).getByRole('button', { name: 'Budget cycle', exact: true }).click()
 const chain = reviewPage.getByRole('article', { name: 'Commercial Grounds approval chain' })
 await chain.getByRole('button', { name: 'Approve Commercial Grounds: Operations review' }).click()
 await expect(chain.getByText('approved', { exact: true })).toBeVisible()
 await noOverflow(reviewPage, 'Fernleaf operations review at 390px')
 const approved = await owner('approve-budget', approval)
 assert.equal(approved.budget.status, 'frozen')
 const snapshot = await read(`snapshot/${approved.snapshot}`)
 const submission = snapshot.body.submissions.find(s => s.department === commercial.id)
 assert.equal(submission.review.decisions[0].by, 'engineering@dev.localhost')
 assert.deepEqual(submission.review.decisions[0].content, row.submission.review.content)
 console.log('Fernleaf passed: branded setup, category entry and rollups, member search, filtered Excel, and operations review before finance approval.')
} finally {
 await browser?.close()
 await server?.close()
 await rm(root, { recursive: true, force: true })
}
