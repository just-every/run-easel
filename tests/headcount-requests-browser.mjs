// PEOPLE-005: the production Plan screen with native sessions and real D1.
import assert from 'node:assert/strict'
import { builtBrowserRuntime } from './built-browser-runtime.mjs'
import { api, noOverflow } from './browser-journey.mjs'

const { chromium } = await import(process.env.EASEL_PLAYWRIGHT_MODULE ?? '@playwright/test')
const messages = []
const runtime = await builtBrowserRuntime({
 https: true,
 bindings: { AUTH_LOCAL: 'false', MAIL_PROVIDER: 'resend', MAIL_API_KEY: 'synthetic-test-mail' },
 outbound: async request => {
  assert.equal(new URL(request.url).hostname, 'api.resend.com')
  messages.push(await request.json())
  return Response.json({ id: crypto.randomUUID() })
 },
})
const { origin } = runtime
const inviteEmail = 'sales@example.test'
const card = page => page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'Headcount requests', exact: true }) })
const showPlan = async page => {
 await page.goto(`${origin}/app?tab=plan`)
 await card(page).getByRole('heading', { name: 'Headcount requests' }).waitFor()
}
let browser
try {
 browser = await chromium.launch({ headless: true, ...(process.env.EASEL_CHROMIUM_PATH ? { executablePath: process.env.EASEL_CHROMIUM_PATH } : {}) })
 const finance = await browser.newContext({ ignoreHTTPSErrors: true })
 const planner = await browser.newContext({ ignoreHTTPSErrors: true })
 const authenticate = async (context, path, body) => {
  const response = await context.request.post(`${origin}/auth/${path}`, { headers: { origin }, data: body, maxRedirects: 0 })
  assert.equal(response.status(), 303)
 }
 await authenticate(finance, 'bootstrap', { token: runtime.bootstrap, displayName: 'Fran Finance' })
 const cmd = (op, body) => api(finance, origin, `command/${op}`, body)
 await cmd('workspace', { name: 'Harbour Analytics', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const sales = await cmd('department', { name: 'Sales' })
 await cmd('department', { name: 'Engineering' })
 const payroll = await cmd('line', { name: 'Payroll', type: 'operating-expense', payroll: true })
 const region = await cmd('dimension', { name: 'Region' })
 const east = await cmd('dimension-member', { dimension: region.id, name: 'East' })
 const budget = (await api(finance, origin, 'state')).scenarios[0]
 await cmd('position', { scenario: budget.id, title: 'Sales director', holder: 'Jordan Reeves', line: payroll.id, department: sales.id, start: '2026-01', annualSalary: '173421', onCostPercent: '12' })
 const budgetView = await api(finance, origin, `scenario/${budget.id}`)
 const { forecast } = await cmd('approve-budget', { scenario: budget.id, revision: budgetView.scenario.revision })
 await cmd('member', { email: inviteEmail, name: 'Sam Sales', role: 'contributor', departments: [sales.id] })
 await api(finance, origin, 'invite', { email: inviteEmail })
 const invite = messages.find(message => message.to.includes(inviteEmail))
 assert.ok(invite, 'The invitation reached the mail boundary')
 const confirmation = new URL(invite.text.match(/https:\/\/\S+\/auth\/confirm\?token=\S+/)[0])
 await authenticate(planner, 'confirm', { token: confirmation.searchParams.get('token') })

 const financePage = await finance.newPage(), plannerPage = await planner.newPage()
 financePage.on('dialog', dialog => dialog.accept())
 await financePage.goto(`${origin}/setup`)
 await financePage.getByLabel('I confirm this owner account is ready to use.', { exact: true }).check()
 await financePage.getByRole('button', { name: 'Finish setup', exact: true }).click()
 await financePage.getByRole('navigation', { name: 'Easel' }).waitFor()
 const view = () => api(finance, origin, `scenario/${forecast.id}`)

 for (const width of [1440, 390]) {
  await Promise.all([financePage, plannerPage].map(page => page.setViewportSize({ width, height: 1000 })))
  const before = await view()
  const title = `Account executive ${width}`
  await showPlan(plannerPage)
  const plannerCard = card(plannerPage)
  const plannerRequest = plannerCard.locator('details').filter({ hasText: title })
  assert.deepEqual(await plannerCard.getByLabel('Department', { exact: true }).locator('option').allTextContents(), ['Choose…', 'Sales'])
  await plannerCard.getByLabel('Role title').fill(title)
  await plannerCard.getByLabel('Number of hires').fill('2')
  await plannerCard.getByLabel('Planned start date').fill('2026-03-18')
  await plannerCard.getByLabel('Dimension: Region').selectOption(east.id)
  await plannerCard.getByRole('button', { name: 'Submit headcount request' }).click()
  await plannerRequest.getByText(/2 hires · 2026-03-18 · Awaiting costing/).waitFor()

  await showPlan(financePage)
  const review = card(financePage).locator('details').filter({ hasText: title })
  await review.locator('summary').click()
  await review.getByText('Region: East', { exact: true }).waitFor()
  await review.getByLabel('Annual salary per hire').fill('86543.21')
  await review.getByRole('button', { name: 'Save headcount cost' }).click()
  const promote = review.getByRole('button', { name: 'Promote headcount revision 2' })
  await promote.waitFor()
  await review.getByText(/Annual base salary per hire \$86,543\.21/).waitFor()
  await review.getByText('Salary line Payroll', { exact: true }).waitFor()
  await noOverflow(financePage, `Headcount costing at ${width}px`)
  assert.equal((await view()).scenario.revision, before.scenario.revision)

  await showPlan(plannerPage)
  await plannerRequest.getByText(/Ready to promote/).waitFor()
  await plannerRequest.locator('summary').click()
  assert.equal(await plannerRequest.getByLabel('Annual salary per hire').count(), 0)
  assert.equal(await plannerRequest.getByRole('button', { name: /Promote headcount/ }).count(), 0)
  assert.doesNotMatch(await plannerPage.locator('body').innerText(), /Jordan Reeves|\$86,543\.21/)
  await noOverflow(plannerPage, `Restricted headcount planning at ${width}px`)

  await promote.click()
  await review.getByText(/Promoted/).waitFor()
  const after = await view()
  assert.equal(after.scenario.revision, before.scenario.revision + 1)
  assert.equal(after.calculation.headcount[sales.id]['2026-03'], before.calculation.headcount[sales.id]['2026-03'] + 2)
  const hires = after.inputs.position.filter(position => position.title === title)
  assert.equal(hires.length, 2)
  assert.ok(hires.every(position => !position.holder && position.plannedStartDate === '2026-03-18' && position.annualSalaryCents === 8654321))
  assert.deepEqual(hires.map(position => position.dimensions), [{ [region.id]: east.id }, { [region.id]: east.id }])
  console.log(`PEOPLE-005 ${width}px: restricted submission, finance costing and reviewed promotion passed`)
 }
} finally {
 await browser?.close()
 await runtime.close()
}
