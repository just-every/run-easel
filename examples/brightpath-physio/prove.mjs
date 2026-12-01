// Run from the branded, local installation. "seed" populates a new plan.
// "check" signs in and reads the persisted plan and its filtered workbook.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { readDevKey, signInAs } from '../../src/modules/operator-auth/dev/sign-in-as.mjs'
import { api, session, settle } from '../../tests/browser-journey.mjs'
import { readWorkbook } from '../../tests/spreadsheet-proof.mjs'

const mode = process.argv[2]
assert.ok(['seed', 'check'].includes(mode), 'Choose seed or check')
const port = Number(process.argv[3] ?? 8787)
assert.ok(Number.isInteger(port) && port > 0 && port <= 65535)
const origin = `http://127.0.0.1:${port}`
const file = name => fileURLToPath(new URL(name, import.meta.url))
const brand = JSON.parse(await readFile(file('branding.json'), 'utf8'))
const clinics = ['Headingley', 'Horsforth', 'Chapel Allerton', 'Roundhay']
const browser = await chromium.launch({ executablePath: process.env.EASEL_CHROMIUM_PATH })
try {
 const lobby = await browser.newPage()
 await lobby.goto(origin)
 await expect(lobby.locator('[data-rer-name]')).toHaveText(brand.name)
 await lobby.close()
 const { page, context } = await session(browser, process.cwd(), origin, 'owner', 1440)
 const signIn = await context.newPage()
 await signIn.goto(origin + '/signin')
 await expect(signIn.getByRole('heading', { name: 'Sign in to ' + brand.name })).toBeVisible()
 await signIn.close()
 const read = path => api(context, origin, path)
 const command = (op, body) => api(context, origin, 'command/' + op, body)
 const nav = async name => {
  await page.getByRole('navigation', { name: brand.name }).getByRole('button', { name, exact: true }).click()
  await settle(page)
 }
 const section = name => page.locator('section.card').filter({ has: page.getByRole('heading', { name, exact: true }) })
 const pick = (area, label, value) => area.getByLabel(label, { exact: true }).selectOption(value)
 async function actor(as) {
  const login = await signInAs({ origin, as, key: await readDevKey(process.cwd()) })
  const ctx = await browser.newContext()
  await ctx.addCookies(login.cookies.map(cookie => ({ ...cookie, url: origin })))
  return ctx
 }
 if (mode === 'seed') {
  assert.ok(!(await read('state')).workspace, 'Use a new local plan. Use check for an existing installation.')
  await expect(page.getByText(brand.planIntro)).toBeVisible()
  await page.getByLabel('Company name', { exact: true }).fill(brand.name)
  await page.getByLabel('Reporting currency', { exact: true }).fill('GBP')
  for (const [label, value] of [['Fiscal year starts in month','4'], ['Company time zone','Europe/London'], ['Date display','DD/MM/YYYY'], ['Language and region','en-GB']]) await pick(page, label, value)
  await page.getByLabel('First plan month').fill('2026-04')
  await page.getByRole('button', { name: 'Create the plan' }).click()
  await expect(page.getByRole('navigation', { name: brand.name }).getByRole('button', { name: 'Cash', exact: true })).toHaveCSS('background-color', 'rgb(0, 103, 94)')
  const departments = []
  for (const name of clinics) {
   const dep = await command('department', { name })
   await command('department-map', { source: name, department: dep.id })
   departments.push(dep.id)
  }
  const line = await command('line', { name: 'Treatment fees', type: 'revenue' })
  await command('account-map', { account: '4000', target: line.id })
  const dim = await command('dimension', { name: 'Funding route' })
  async function addMember(name, source) {
   const member = await command('dimension-member', { dimension: dim.id, name })
   await command('dimension-map', { dimension: dim.id, member: member.id, sourceKind: 'tracking-option', source, match: 'exact' })
   return member.id
  }
  await addMember('Self-pay', 'SELF')
  await page.reload()
  await nav('Actuals')
  const upload = section('Upload actuals (CSV)')
  await upload.getByLabel('Actuals file').setInputFiles(file('november-fees.csv'))
  await pick(upload, 'Tracking option column', 'Funding Route')
  const preview = async () => {
   const pending = page.waitForResponse(r => r.url().endsWith('/import/actuals/preview'))
   await upload.getByRole('button', { name: 'Preview', exact: true }).click()
   const response = await pending
   assert.equal(response.status(), 200)
   return response.json()
  }
  const first = await preview()
  assert.equal(first.dimensionExceptions.length, 4)
  await expect(upload.getByRole('table', { name: 'Unresolved source dimensions' })).toContainText('PMI')
  const insured = await addMember('Private insurance', 'PMI')
  const reviewed = await preview()
  assert.deepEqual([reviewed.accepted, reviewed.rejected, reviewed.dimensionExceptions, reviewed.net], [8, [], [], -10180000])
  await upload.getByRole('button', { name: 'Accept 8 rows' }).click()
  await expect(section('Imports').getByRole('cell', { name: 'accepted', exact: true })).toBeVisible()
  const budget = (await read('state')).scenarios.find(s => s.kind === 'budget')
  await nav('Plan')
  await pick(page, 'Scenario', budget.id)
  const monthly = section('Monthly budget inputs')
  await monthly.getByText('Add an entered monthly schedule', { exact: true }).click()
  await monthly.getByLabel('Monthly schedule name').fill('December insured sessions')
  await pick(monthly, 'Monthly schedule line', line.id)
  await pick(monthly, 'Monthly schedule department', departments[0])
  await pick(monthly, 'Dimension: Funding route', insured)
  await monthly.getByLabel('Dec 2026 amount', { exact: true }).fill('13200')
  await monthly.getByRole('button', { name: 'Add monthly schedule' }).click()
  await expect(section('Monthly schedules')).toContainText('December insured sessions')
  for (const [i, email] of ['sales@dev.localhost','horsforth@brightpath.example','chapel@brightpath.example','roundhay@brightpath.example'].entries()) {
   await command('member', { name: clinics[i] + ' lead', email, role: 'contributor', departments: [departments[i]] })
  }
  await command('member', { name: 'Clinical director', email: 'engineering@dev.localhost', role: 'contributor', groupOnly: true })
  const director = await actor('engineering')
  const lead = await actor('sales')
  const group = await command('group-save', { name: 'Clinical review', members: ['engineering@dev.localhost'], departments: { read: departments } })
  for (const department of departments) {
   await command('approval-chain-save', { department, version: null, steps: [{ name: 'Capacity review', groups: [group.id] }] })
  }
  // Pilot the first submission without freezing outstanding clinic budgets.
  const pilot = { scenario: budget.id, department: departments[0] }
  await command('request-submissions', { scenario: budget.id, departments: [pilot.department] })
  await api(lead, origin, 'command/submit', pilot)
  const chains = await read('approval-chains/' + budget.id)
  const row = chains.departments.find(d => d.department === pilot.department)
  assert.equal(row.submission.status, 'reviewing')
  const revision = (await read('scenario/' + budget.id)).scenario.revision
  const blocked = await context.request.post(origin + '/api/easel/command/approve-budget', { headers: { origin }, data: { scenario: budget.id, revision } })
  assert.equal(blocked.status(), 409)
  assert.match((await blocked.json()).error, /Headingley.*Capacity review/)
  await api(director, origin, 'command/approval-step', { ...pilot, step: row.steps[0].id, pass: row.submission.review.pass, digest: row.submission.review.content.digest })
 }

 const state = await read('state')
 assert.deepEqual([state.workspace.name, state.workspace.currency, state.workspace.locale, state.workspace.dateFormat, state.workspace.timeZone, state.workspace.planStart], [brand.name, 'GBP', 'en-GB', 'DD/MM/YYYY', 'Europe/London', '2026-04'])
 const lead = await actor('sales')
 const leadState = await api(lead, origin, 'state')
 const headingley = state.departments.find(d => d.name === 'Headingley')
 assert.equal(leadState.me.role, 'contributor')
 assert.deepEqual(leadState.me.departments, [headingley.id])
 assert.equal((await lead.request.get(origin + '/api/easel/actuals')).status(), 403)
 const november = (await read('actuals')).months.find(m => m.period === '2026-11')
 assert.deepEqual([november.rows, november.balanced, november.unmapped, november.revenue], [8, true, 0, 10180000])
 const budget = state.scenarios.find(s => s.kind === 'budget')
 const chains = (await read('approval-chains/' + budget.id)).departments
 for (const name of clinics) {
  const dep = state.departments.find(d => d.name === name)
  const row = chains.find(d => d.department === dep.id)
  assert.deepEqual(row.configuration.steps.map(step => step.name), ['Capacity review'], name)
  if (name === 'Headingley') assert.equal(row.submission.review.decisions[0].by, 'engineering@dev.localhost')
 }
 const dim = state.dimensions.find(d => d.name === 'Funding route')
 const insured = state.dimensionMembers.find(m => m.name === 'Private insurance' && m.dimension === dim.id)
 await nav('Plan')
 await pick(page, 'Scenario', budget.id)
 const report = section('Dimension planning and reports')
 await pick(report, 'Report dimension', dim.id)
 await expect(report.getByRole('rowheader', { name: 'Funding route: Self-pay' })).toBeVisible()
 await report.getByRole('searchbox', { name: 'Search report members' }).fill('INSUR')
 await expect(report.getByLabel('Report member').locator('option')).toHaveText(['All members', 'Private insurance'])
 await pick(report, 'Report member', insured.id)
 for (const [actuals, month, pence] of [[false, '2026-12', 1320000], [true, '2026-11', 4072000]]) {
  await report.getByLabel('Accepted dimension actuals').setChecked(actuals)
  await expect(report.getByRole('row', { name: /Funding route: Private insurance/ })).toContainText(actuals ? '40,720.00' : '13,200.00')
  const downloaded = page.waitForEvent('download')
  await report.getByRole('link', { name: 'Download dimension report Excel' }).click()
  const book = await readWorkbook(await readFile(await (await downloaded).path()))
  const cells = book.getWorksheet('Cells')
  assert.equal(cells.getCell('E1').value, 'Amount (GBP minor units)')
  let sum = 0
  cells.eachRow((row, index) => {
   if (index === 1) return
   assert.equal(JSON.parse(row.getCell(3).value)[dim.id], insured.id)
   if (row.getCell(4).value === month) sum += row.getCell(5).value
  })
  assert.equal(sum, pence)
 }
 console.log('Brightpath verified: eight ledger postings, four clinics, director review, and insured actuals and plan Excel totals.')
} finally {
 await browser.close()
}
