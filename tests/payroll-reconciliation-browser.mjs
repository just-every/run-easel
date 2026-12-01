// PEOPLE-001: accepted records reach Overview through the production Worker.
import assert from 'node:assert/strict'
import { builtBrowserRuntime } from './built-browser-runtime.mjs'
import { command } from './browser-runtime.mjs'
import { api, noOverflow, track } from './browser-journey.mjs'

const { chromium } = await import(process.env.EASEL_PLAYWRIGHT_MODULE ?? '@playwright/test')
if (!process.argv.includes('--existing-build')) await command(process.cwd(), ['build'])
const invitations = []
const runtime = await builtBrowserRuntime({
 https: true,
 bindings: { AUTH_LOCAL: 'false', MAIL_PROVIDER: 'resend', MAIL_API_KEY: crypto.randomUUID() },
 outbound: async request => {
  assert.equal(new URL(request.url).hostname, 'api.resend.com')
  invitations.push(await request.json())
  return Response.json({ id: crypto.randomUUID() })
 },
})
const { origin } = runtime
let browser
try {
 browser = await chromium.launch({ headless: true, executablePath: process.env.EASEL_CHROMIUM_PATH || undefined, args: ['--no-sandbox', '--ignore-certificate-errors'] })
 const owner = await browser.newContext({ ignoreHTTPSErrors: true })
 const call = (path, body) => api(owner, origin, path, body)
 const cmd = (op, body) => call(`command/${op}`, body)
 const postAuth = async (context, path, data) => {
  const response = await context.request.post(origin + path, { headers: { origin }, data, maxRedirects: 0 })
  assert.equal(response.status(), 303)
 }
 await postAuth(owner, '/auth/bootstrap', { token: runtime.bootstrap, displayName: 'Finance owner' })
 const ownerPage = await owner.newPage()
 track(ownerPage)
 await ownerPage.goto(origin + '/setup')
 await ownerPage.getByLabel('I confirm this owner account is ready to use.', { exact: true }).check()
 await ownerPage.getByRole('button', { name: 'Finish setup', exact: true }).click()
 await ownerPage.waitForURL('**/app')

 await cmd('workspace', { name: 'Harbour Analytics', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const engineering = await cmd('department', { name: 'Engineering' })
 const sales = await cmd('department', { name: 'Sales' })
 const salaries = await cmd('line', { name: 'Salaries', type: 'operating-expense', payroll: true })
 const benefits = await cmd('line', { name: 'Benefits', type: 'operating-expense', payroll: true })
 const scenario = (await call('state')).scenarios[0].id
 const email = 'board@example.test'
 await cmd('member', { email, name: 'Board reader', role: 'viewer' })
 await call('invite', { email })
 const invitation = invitations.find(mail => mail.to.includes(email))
 assert.ok(invitation, 'The viewer receives a native sign-in invitation')
 const token = new URL(invitation.text.match(/https?:\/\/\S+\/auth\/confirm\?token=\S+/)[0]).searchParams.get('token')
 const viewer = await browser.newContext({ ignoreHTTPSErrors: true })
 await postAuth(viewer, '/auth/confirm', { token })
 const viewerPage = await viewer.newPage()
 track(viewerPage)

 const accept = async (kit, input) => {
  const { fingerprint } = await call(`import/${kit}/preview`, input)
  await call(`import/${kit}/commit`, { ...input, fingerprint })
 }
 const employee = 'EASEL-PRIVATE-EMPLOYEE'
 const position = await cmd('position', { scenario, title: 'Private role', holder: 'Private Morgan', department: engineering.id, line: salaries.id, annualSalary: '126000', start: '2026-01', plannedStartDate: '2026-01-01' })
 const payroll = { provider: 'Synthetic payroll', scenario }
 await accept('payroll', { ...payroll, kind: 'roster', asOf: '2026-01-31', filename: 'roster.csv', positionMap: { [employee]: position.originId },
  csv: `Employee ID,Name,Department,Title,Employment Type,Salary,Start\n${employee},Private Morgan,Engineering,Private role,W-2,137219,2026-01-02\n` })
 const register = (line, filename, rows) => accept('payroll', { ...payroll, kind: 'register', line, filename,
  csv: `Employee ID,Department,Pay Date,Gross Wages,Employer Taxes,Benefits,Fees\n${rows.join('\n')}\n` })
 await register(salaries.id, 'salaries.csv', [
  `${employee},Engineering,2026-01-15,900.05,100,25,5`,
  `${employee},Engineering,2026-01-31,100,0,0,0`,
  `${employee},Engineering,2026-02-15,600.12,0,0,0`,
 ])
 await register(benefits.id, 'benefits.csv', ['E02,Engineering,2026-02-15,0,0,300.04,0'])
 await cmd('account-map', { account: '5000', target: salaries.id })
 await cmd('account-map', { account: '5100', target: benefits.id })
 await cmd('department-map', { source: 'Engineering', department: engineering.id })
 await cmd('department-map', { source: 'Sales', department: sales.id })
 await accept('actuals', { filename: 'posted-payroll.csv', dateFormat: 'YYYY-MM-DD', amountMode: 'debit-positive',
  columns: { date: 'Date', account: 'Account', department: 'Department', amount: 'Amount', description: 'Description' },
  csv: 'Date,Account,Department,Amount,Description\n2026-01-15,5000,Engineering,1000.00,Private journal memo\n2026-01-31,5000,Engineering,130.05,Payroll adjustment\n2026-01-31,5000,Sales,500.17,Posting with no register\n2026-02-28,5100,Engineering,310.17,Posted benefits\n' })

 const viewPath = `headcount/${scenario}`
 const activity = await call('activity')
 const compare = page => page.getByRole('region', { name: 'Payroll reconciliation', exact: true })
 const selectMonth = (page, month) => compare(page).getByLabel('Payroll reconciliation month', { exact: true }).selectOption(month)
 const rows = card => card.getByRole('table', { name: 'Payroll costs against the ledger', exact: true }).locator('tbody tr').allTextContents()
 const january = ['EngineeringSalaries$1,130.05$1,130.05$0.00Match', 'SalesSalariesUnavailable$500.17UnavailableMissing payroll record']
 const february = ['EngineeringBenefits$300.04$310.17-$10.13Mismatch', 'EngineeringSalaries$600.12UnavailableUnavailableMissing ledger posting']
 const assertSafe = value => assert.doesNotMatch(JSON.stringify(value), /Private Morgan|Private role|137219|EASEL-PRIVATE-EMPLOYEE|Private journal memo|grossWagesCents|employerTaxesCents|benefitsCents|feesCents/)
 for (const width of [1440, 390]) {
  for (const page of [ownerPage, viewerPage]) {
   await page.setViewportSize({ width, height: 1000 })
   const pending = page.waitForResponse(r => r.url().endsWith(`/api/easel/${viewPath}`))
   await page.goto(origin + '/app?tab=overview')
   const response = await pending
   assert.equal(response.status(), 200)
   const view = await response.json()
   const card = compare(page)
   await card.getByRole('cell', { name: 'Mismatch', exact: true }).waitFor()
   assert.deepEqual(await rows(card), february)
   await selectMonth(page, '2026-01')
   await card.getByRole('cell', { name: 'Match', exact: true }).waitFor()
   assert.deepEqual(await rows(card), january)
   await noOverflow(page, `Payroll reconciliation at ${width}`)
   assertSafe(await card.innerText())
   assertSafe(view.payrollReconciliation)
   assert.ok(view.payrollReconciliation.every(row => !Object.hasOwn(row, 'runs')))
   if (page === viewerPage) {
    assertSafe(view)
    assert.doesNotMatch(await page.locator('main').innerText(), /Private Morgan|Private role|137,219|Private journal memo/)
   } else {
    assert.equal(view.history[0].name, 'Private Morgan')
   }
   await page.getByLabel('Department', { exact: true }).selectOption(sales.id)
   assert.deepEqual(await rows(card), january.slice(1))
  }
 }
 assert.deepEqual(await call('activity'), activity, 'Overview comparison writes no activity or source decisions')

 // An existing native viewer session is narrowed by a live department grant.
 await cmd('member', { email, name: 'Board reader', role: 'viewer', groupOnly: true })
 await cmd('group-save', { name: 'Engineering read access', members: [email], departments: { read: [engineering.id] } })
 const scoped = await api(viewer, origin, viewPath)
 assert.ok(scoped.payrollReconciliation.length > 0)
 assert.ok(scoped.payrollReconciliation.every(row => row.department === engineering.id))
 assert.deepEqual([scoped.months, scoped.history, scoped.positions], [[], [], []])
 for (const width of [1440, 390]) {
  await viewerPage.setViewportSize({ width, height: 1000 })
  await viewerPage.reload()
  await selectMonth(viewerPage, '2026-01')
  assert.deepEqual(await rows(compare(viewerPage)), january.slice(0, 1))
 }
 console.log('PEOPLE-001: exact matches, differences, missing sources and live viewer scope passed at 1440/390')
} finally {
 await browser?.close()
 await runtime.close()
}
