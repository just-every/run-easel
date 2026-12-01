// EASEL-011: compare more than 200 moved cells through the signed-in app.
import assert from 'node:assert/strict'
import { builtBrowserRuntime } from './built-browser-runtime.mjs'
import { api, noOverflow } from './browser-journey.mjs'

const { chromium, expect } = await import(process.env.EASEL_PLAYWRIGHT_MODULE ?? '@playwright/test')
const runtime = await builtBrowserRuntime()
let browser
try {
 browser = await chromium.launch({ headless: true, ...(process.env.EASEL_CHROMIUM_PATH ? { executablePath: process.env.EASEL_CHROMIUM_PATH } : {}) })
 const context = await browser.newContext()
 const { origin, bootstrap } = runtime
 const signIn = await context.request.post(`${origin}/auth/bootstrap`, {
  headers: { origin }, data: { token: bootstrap, displayName: 'Fran Finance' }, maxRedirects: 0,
 })
 assert.equal(signIn.status(), 303)
 const page = await context.newPage()
 await page.goto(`${origin}/setup`)
 await page.getByRole('checkbox').check()
 await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
 await page.waitForURL('**/app')

 const cmd = (op, body) => api(context, origin, `command/${op}`, body)
 await cmd('workspace', { name: 'Harbour Analytics', currency: 'USD', planStart: '2026-01', horizon: 60 })
 const { scenarios: [budget] } = await api(context, origin, 'state')
 const hosting = await cmd('line', { name: 'Cloud hosting', type: 'operating-expense' })
 const software = await cmd('line', {
  name: 'Software subscriptions for design, customer support, and IT operations across regional offices',
  type: 'operating-expense',
 })
 const engineering = await cmd('department', { name: 'Engineering' })
 const sales = await cmd('department', { name: 'Sales' })
 const revisedAmounts = new Map()
 for (const line of [hosting, software]) for (const department of [engineering, sales]) {
  const runsThroughDecember = line === hosting && department === engineering
  const expense = await cmd('expense', {
   scenario: budget.id, name: `${line.name} for ${department.name}`, kind: 'recurring',
   line: line.id, department: department.id, start: '2026-01', end: runsThroughDecember ? '2030-12' : '2030-11',
   amount: runsThroughDecember ? '1200.50' : '100.00',
  })
  revisedAmounts.set(expense.originId, runsThroughDecember ? '1450.75' : '125.25')
 }
 const copy = await cmd('branch', { from: budget.id, name: 'Unchanged budget' })
 const revised = await cmd('branch', { from: budget.id, name: 'Revised expenses' })
 const { inputs } = await api(context, origin, `scenario/${revised.id}`)
 for (const expense of inputs.expense) await cmd('expense', { ...expense, amount: revisedAmounts.get(expense.originId) })
 const { changedCells } = await api(context, origin, `compare?a=${budget.id}&b=${revised.id}`)
 assert.equal(changedCells.length, 237)
 assert.deepEqual(changedCells.at(-1), {
  month: '2030-12', line: hosting.id, department: engineering.id, before: 120050, after: 145075, difference: 25025,
 })

 const query = new URLSearchParams({ tab: 'scenarios', compareFrom: budget.id, compareTo: revised.id })
 for (const width of [1440, 390]) {
  await page.setViewportSize({ width, height: 1000 })
  await page.goto(`${origin}/app?${query}`)
  const compare = page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'Compare', exact: true }) })
  const filters = compare.getByRole('group', { name: 'Filter changed cells' })
  const table = compare.getByRole('table', { name: 'Changed cells', exact: true })
  const showing = compare.getByRole('status')
  const previous = compare.getByRole('button', { name: 'Previous page', exact: true })
  const next = compare.getByRole('button', { name: 'Next page', exact: true })
  const lastRow = ['Dec 2030', 'Cloud hosting', 'Engineering', '$1,200.50', '$1,450.75', '$250.25']

  await expect(showing).toHaveText('Showing 1–50 of 237 changed cells')
  await expect(table.getByRole('row')).toHaveCount(51)
  await expect(previous).toBeDisabled()
  const lineFilter = filters.getByLabel('Line', { exact: true })
  await expect(lineFilter.locator('option', { hasText: software.name })).toHaveCount(1)
  const filterFits = await lineFilter.evaluate(select => {
   const group = select.closest('[role="group"]')
   return select.getBoundingClientRect().right <= group.getBoundingClientRect().right
  })
  assert.ok(filterFits, `Line filter extends past its group at ${width}px`)
  for (const range of ['51–100', '101–150', '151–200', '201–237']) {
   await next.click()
   await expect(showing).toHaveText(`Showing ${range} of 237 changed cells`)
  }
  await expect(table.getByRole('row')).toHaveCount(38)
  await expect(table.getByRole('row').last().getByRole('cell')).toHaveText(lastRow)
  await expect(next).toBeDisabled()
  await previous.click()
  await expect(showing).toHaveText('Showing 151–200 of 237 changed cells')

  await lineFilter.selectOption({ label: 'Cloud hosting' })
  await expect(showing).toHaveText('Showing 1–50 of 119 changed cells')
  await expect(previous).toBeDisabled()
  await filters.getByLabel('Department', { exact: true }).selectOption({ label: 'Engineering' })
  await expect(showing).toHaveText('Showing 1–50 of 60 changed cells')
  await filters.getByLabel('Month', { exact: true }).selectOption({ label: 'Dec 2030' })
  await expect(showing).toHaveText('Showing 1–1 of 1 changed cells')
  await expect(table.getByRole('row')).toHaveCount(2)
  await expect(table.getByRole('row').last().getByRole('cell')).toHaveText(lastRow)
  await noOverflow(page, `EASEL-011 at ${width}px`)

  await filters.getByLabel('Department', { exact: true }).selectOption({ label: 'Sales' })
  await expect(showing).toHaveText('No changed cells match these filters.')
  await expect(table).toHaveCount(0)
  await compare.getByLabel('To', { exact: true }).selectOption(copy.id)
  await expect(showing).toHaveText('No changed cells.')
  await compare.getByLabel('To', { exact: true }).selectOption(revised.id)
  await expect(showing).toHaveText('Showing 1–50 of 237 changed cells')
 }
 console.log('EASEL-011 browser comparison passed at 1440px and 390px')
} finally {
 await browser?.close()
 await runtime.close()
}
