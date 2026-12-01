// AGENT-004 on the production Worker and real D1. Only Stripe HTTP is faked.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { command } from './browser-runtime.mjs'
import { builtBrowserRuntime } from './built-browser-runtime.mjs'
import { api, noOverflow } from './browser-journey.mjs'
import { billingGrant } from './billing-fixture.mjs'
import { churnBillingHistory, churnExplanations, months, prepareChurnForecast } from './forecast-learning-fixture.mjs'

const { chromium } = await import(process.env.EASEL_PLAYWRIGHT_MODULE ?? '@playwright/test')
const evidence = resolve(process.env.EASEL_EVIDENCE ?? '.cache/easel-forecast-learning')
await mkdir(evidence, { recursive: true })
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10)
if (!process.argv.includes('--existing-build')) await command(process.cwd(), ['build'])
let server, browser, context
async function openOwner() {
 context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, ignoreHTTPSErrors: true })
 const response = await context.request.post(server.origin + '/auth/bootstrap', {
  headers: { origin: server.origin }, data: { token: server.bootstrap, displayName: 'Fran Finance' }, maxRedirects: 0,
 })
 assert.equal(response.status(), 303)
 const page = await context.newPage()
 await page.goto(server.origin + '/setup')
 await page.getByLabel('I confirm this owner account is ready to use.', { exact: true }).check()
 await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
 await page.waitForURL('**/app')
 return page
}
const call = (path, body) => api(context, server.origin, path, body)
const cmd = (op, body) => call(`command/${op}`, body)
try {
 browser = await chromium.launch({ headless: true, ...(process.env.EASEL_CHROMIUM_PATH ? { executablePath: process.env.EASEL_CHROMIUM_PATH } : {}), args: ['--use-mock-keychain', '--password-store=basic'] })
 const bindings = { AUTH_LOCAL: 'false', MAIL_PROVIDER: 'none' }
 server = await builtBrowserRuntime({ https: true, bindings })
 const page = await openOwner()
 await cmd('workspace', { name: 'Slippage Co', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const sales = await cmd('department', { name: 'Sales' })
 const revenue = await cmd('line', { name: 'Contract revenue', type: 'revenue' })
 const software = await cmd('line', { name: 'Software', type: 'operating-expense' })
 await cmd('account-map', { account: '400', target: revenue.id }); await cmd('account-map', { account: '461', target: software.id })
 await cmd('department-map', { source: 'Sales', department: sales.id })
 const budget = (await call('state')).scenarios[0]
 const contract = (startDate, scenario, extra = {}) => ({ scenario, name: `Deal ${startDate.slice(0, 7)}`, kind: 'contract', line: revenue.id, department: sales.id, start: startDate.slice(0, 7), startDate, termMonths: '12', contractValue: '12000', billingCadence: 'monthly', dsoDays: '0', ...extra })
 const planned = months.slice(0, 11).map(m => `${m}-10`)
 for (const d of planned) await cmd('revenue', contract(d, budget.id))
 await cmd('expense', { scenario: budget.id, name: 'Tools', kind: 'recurring', department: sales.id, line: software.id, start: '2026-01', amount: '100' })
 const forecast = (await cmd('approve-budget', { scenario: budget.id, revision: (await call(`scenario/${budget.id}`)).scenario.revision })).forecast
 const reality = await cmd('branch', { from: forecast.id, name: 'What actually happened' })
 for (const r of (await call(`scenario/${reality.id}`)).inputs.revenue) await cmd('revenue', contract(addDays(r.startDate, 34), reality.id, { id: r.id, name: r.name }))
 const actual = (await call(`scenario/${reality.id}`)).calculation.lineTotals[revenue.id]
 for (const month of months.slice(0, 8)) {
  const rows = ['461,100.00', ...(actual[month] ? [`400,-${(actual[month] / 100).toFixed(2)}`] : [])]
  const body = { filename: `gl-${month}.csv`, csv: `Date,Account,Department,Amount\n${rows.map(r => `${month}-28,${r.split(',')[0]},Sales,${r.split(',')[1]}`).join('\n')}\n`, columns: { date: 'Date', account: 'Account', department: 'Department', amount: 'Amount' }, dateFormat: 'YYYY-MM-DD', amountMode: 'debit-positive' }
  await call('import/actuals/commit', { ...body, fingerprint: (await call('import/actuals/preview', body)).fingerprint })
  await cmd('close-month', { scenario: forecast.id, month })
 }
 const slips = [30, 38, 34, 34, 34, 30, 38, 34, 34, 34, 34]
 const deals = slips.map((d, i) => `synthetic-easel-${i + 1},Deal ${months[i]},${planned[i]},${addDays(planned[i], d)}`).join('\n')

 for (const width of [1440, 390]) {
  await page.setViewportSize({ width, height: 1000 })
  await page.reload(); await page.locator('h1').first().waitFor()
  await page.getByRole('navigation', { name: 'Easel' }).getByRole('button', { name: 'Review', exact: true }).click()
  const card = page.getByRole('region', { name: 'Forecast learning' }).or(page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'Forecast learning', exact: true }) }))
  await card.first().waitFor()
  const section = card.first()
  await section.getByRole('cell', { name: /^Jan 2026/ }).waitFor()
  if (width === 1440) {
   assert.match(await section.innerText(), /No assumption is measured yet/)
   await section.getByLabel('Deal history', { exact: true }).fill(deals)
   await section.getByRole('button', { name: 'Save deal history', exact: true }).click()
  }
  await section.getByRole('heading', { name: 'Deal close-date slippage: +34 days', exact: true }).waitFor()
  assert.match(await section.innerText(), /Backtest on 8 kept forecasts: error \$[\d,]+\.\d\d now, \$[\d,]+\.\d\d with this revision; lower on 8, higher on 0/)
  assert.match(await section.innerText(), /Stage probabilities: No reviewed open-to-closed CRM stage outcomes yet/)
  assert.match(await section.innerText(), /Churn: Review and accept closed months in Billing for a customer driver to measure churn/)
  await noOverflow(page, `AGENT-004 learning ${width}`)
  await section.screenshot({ path: join(evidence, `forecast-learning-${width}.png`) })
  if (width === 1440) {
   const before = await call(`scenario/${forecast.id}`)
   page.once('dialog', dialog => dialog.accept())
   await section.getByRole('button', { name: 'Create proposal', exact: true }).click()
   await section.getByRole('status').filter({ hasText: 'Draft proposal' }).waitFor()
   const state = await call('state')
   const proposals = state.scenarios.filter(s => s.kind === 'proposal')
   assert.equal(proposals.length, 1); assert.equal(proposals[0].proposalStatus, 'draft')
   assert.deepEqual(await call(`scenario/${forecast.id}`), before)
   await section.screenshot({ path: join(evidence, 'forecast-learning-proposal-1440.png') })
  }
 }

 await context.close(); context = undefined
 await server.close(); server = undefined
 server = await builtBrowserRuntime({ https: true, bindings, outbound: churnBillingHistory() })
 const churnPage = await openOwner()
 const { forecast: churnForecast, reviewed } = await prepareChurnForecast({
  command: cmd, get: path => call(path.replace('/api/easel/', '')), kit: (kit, op, body) => call(`import/${kit}/${op}`, body),
 })
 const working = () => call(`scenario/${churnForecast.id}`)
 const driver = view => view.inputs.revenue.find(r => r.originId === reviewed.originId)
 await call('connections/stripe/connect', billingGrant)
 await churnPage.goto(server.origin + '/app?tab=plan')
 await churnPage.getByLabel('Scenario', { exact: true }).selectOption(churnForecast.id)
 const billing = churnPage.locator('section.card').filter({ has: churnPage.getByRole('heading', { name: 'Subscription actuals', exact: true }) })
 await billing.getByText('Import Stripe Billing', { exact: true }).click()
 await billing.getByLabel('Subscription driver', { exact: true }).selectOption(driver(await working()).id)
 await billing.getByLabel('Billing from month', { exact: true }).fill('2026-02')
 await billing.getByLabel('Billing through month', { exact: true }).fill('2026-08')
 await billing.getByRole('button', { name: 'Preview subscription actuals', exact: true }).click()
 const customerCounts = billing.getByRole('table', { name: 'Monthly customer churn' })
 await customerCounts.getByRole('cell', { name: '2026-02', exact: true }).waitFor()
 assert.deepEqual(await customerCounts.getByRole('row').nth(1).getByRole('cell').allTextContents(), ['2026-02', '10', '2'])
 for (const month of months.slice(1, 8)) await billing.getByLabel(`Explanation for ${month}`, { exact: true }).fill(churnExplanations[month])
 await billing.getByRole('button', { name: 'Review billing explanations', exact: true }).click()
 await billing.getByRole('button', { name: 'Accept subscription actuals', exact: true }).click()
 await billing.getByText('2026-02 through 2026-08 · accepted subscription review', { exact: true }).waitFor()
 const before = await working()
 assert.equal(driver(before).churnBps, 0)
 await churnPage.goto(server.origin + '/app?tab=review')
 const learning = churnPage.getByRole('region', { name: 'Forecast learning' })
 const churn = learning.locator('.pack').filter({ has: churnPage.getByRole('heading', { name: /Customer churn.*Subscriptions: 20\.00%/ }) })
 for (const width of [1440, 390]) {
  await churnPage.setViewportSize({ width, height: 1000 })
  await churn.getByText('Monthly churn would change from 0.00% to 20.00% starting in Sep 2026.', { exact: true }).waitFor()
  assert.match(await churn.innerText(), /Backtest on 8 kept forecasts: monthly recurring revenue error.*lower on 8, higher on 0/)
  await noOverflow(churnPage, `AGENT-004 customer churn ${width}`)
  await churn.screenshot({ path: join(evidence, `customer-churn-${width}.png`) })
 }
 churnPage.once('dialog', dialog => dialog.accept())
 await churn.getByRole('button', { name: 'Create proposal', exact: true }).click()
 await learning.getByRole('status').filter({ hasText: 'Draft proposal' }).waitFor()
 const proposal = (await call('state')).scenarios.find(s => s.kind === 'proposal')
 assert.equal(proposal.proposalStatus, 'draft')
 assert.equal(driver(await call(`scenario/${proposal.id}`)).churnBps, 2000)
 assert.deepEqual(await working(), before)
 const submitted = await cmd('proposal-submit', { id: proposal.id, revision: proposal.revision })
 assert.deepEqual(await working(), before)
 await cmd('proposal-promote', { id: proposal.id, revision: submitted.revision })
 assert.equal(driver(await working()).churnBps, 2000)
 console.log('AGENT-004 deal slippage and reviewed customer churn passed at 1440 and 390')
} finally {
 await context?.close()
 await browser?.close()
 await server?.close()
}
