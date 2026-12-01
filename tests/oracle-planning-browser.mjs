import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { api, noOverflow, settle, track } from './browser-journey.mjs'
import { builtBrowserRuntime } from './built-browser-runtime.mjs'
import { moveFixture } from './move-fixtures.mjs'

const { chromium } = await import(process.env.EASEL_PLAYWRIGHT_MODULE ?? '@playwright/test')
const evidence = resolve(process.env.EASEL_EVIDENCE ?? '.cache/easel-oracle-planning')
await mkdir(evidence, { recursive: true })
const fixture = await moveFixture('oracle-planning')
const { files, ...mapping } = fixture
const runtime = await builtBrowserRuntime()
let browser
try {
 browser = await chromium.launch({ headless: true, ...(process.env.EASEL_CHROMIUM_PATH ? { executablePath: process.env.EASEL_CHROMIUM_PATH } : {}) })
 const context = await browser.newContext()
 const claim = await context.request.post(`${runtime.origin}/auth/bootstrap`, { headers: { origin: runtime.origin }, data: { token: runtime.bootstrap, displayName: 'Fran Finance' }, maxRedirects: 0 })
 assert.equal(claim.status(), 303)
 const page = await context.newPage()
 track(page)
 page.on('dialog', dialog => dialog.accept())
 await page.goto(`${runtime.origin}/setup`)
 await page.getByLabel('I confirm this owner account is ready to use.', { exact: true }).check()
 await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
 await page.waitForURL('**/app')
 await api(context, runtime.origin, 'command/workspace', { name: 'Nordik', currency: 'USD', fiscalYearStart: 7, planStart: '2026-07' })

 const nav = page.getByRole('navigation', { name: 'Easel' })
 const panel = page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'Move in an existing planning model' }) })
 const action = async (op, label) => {
  const response = page.waitForResponse(r => r.url().endsWith(`/import/incumbent/${op}`) && r.request().method() === 'POST')
  await panel.getByRole('button', { name: label, exact: true }).click()
  const result = await response
  assert.equal(result.status(), 200, await result.text())
  await settle(page)
  return result.json()
 }
 for (const width of [1440, 390]) {
  await page.setViewportSize({ width, height: 1000 })
  await page.goto(`${runtime.origin}/app`)
  await nav.getByRole('button', { name: 'Actuals', exact: true }).click()
  await panel.getByLabel('Planning export provider').selectOption('oracle-planning')
  await panel.getByLabel('Original planning exports').setInputFiles(files.map(file => ({ name: file.name, mimeType: 'application/zip', buffer: Buffer.from(file.base64, 'base64') })))
  await panel.getByLabel('Buyer mapping JSON').setInputFiles({ name: 'oracle-mapping.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(mapping)) })
  const preview = await action('preview', 'Preview planning model')
  assert.ok(preview.ready)
  assert.equal(preview.versions.length, 2)
  await panel.getByRole('cell', { name: 'Oracle amount 18000.255 rounded to 18000.26', exact: true }).waitFor()
  await noOverflow(page, `Oracle preview ${width}`)
  await panel.screenshot({ path: join(evidence, `preview-${width}.png`) })

  const { import: accepted } = await action('commit', 'Accept reviewed planning model')
  assert.equal(accepted.status, 'imported')
  await nav.getByRole('button', { name: 'Plan', exact: true }).click()
  await page.getByLabel('Scenario', { exact: true }).selectOption(accepted.scenarios[0])
  const table = page.getByRole('table', { name: 'Schedules', exact: true })
  await table.getByRole('row', { name: /Subscription revenue.*Ventes Québec/ }).getByText(/ExportedData\.zip!/).waitFor()
  const scenario = await api(context, runtime.origin, `scenario/${accepted.scenarios[0]}`)
  assert.equal(scenario.inputs.schedule.find(row => row.name === 'Subscription revenue · Ventes Québec').values['2027-01'], 15150050)
  await noOverflow(page, `Oracle schedules ${width}`)
  await table.screenshot({ path: join(evidence, `schedules-${width}.png`) })

  await nav.getByRole('button', { name: 'Actuals', exact: true }).click()
  const { import: undone } = await action('undo', 'Undo model import')
  assert.equal(undone.status, 'undone')
  assert.equal((await context.request.get(`${runtime.origin}/api/easel/scenario/${accepted.scenarios[0]}`)).status(), 404)
  console.log(`Oracle Planning ${width}: ZIP upload, reconciliation, schedules with source locations and undo passed`)
 }
} finally {
 await browser?.close()
 await runtime.close()
}
