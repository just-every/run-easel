import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { builtBrowserRuntime } from './built-browser-runtime.mjs'
import { noOverflow } from './browser-journey.mjs'

const runtime = await builtBrowserRuntime({ https: true, bindings: { AUTH_LOCAL: 'false' } })
const fixturePath = name => fileURLToPath(new URL(`../fixtures/sap-planning/${name}`, import.meta.url))
let browser
try {
 browser = await chromium.launch({ headless: true, executablePath: process.env.EASEL_CHROMIUM_PATH })
 const context = await browser.newContext({ ignoreHTTPSErrors: true })
 const send = async (path, body, status = 200) => {
  const response = await context.request.fetch(runtime.origin + path, {
   method: body === undefined ? 'GET' : 'POST', headers: { origin: runtime.origin }, data: body, maxRedirects: 0,
  })
  assert.equal(response.status(), status, await response.text())
  return status === 200 ? response.json() : null
 }
 await send('/auth/bootstrap', { token: runtime.bootstrap, displayName: 'Fran Finance' }, 303)
 const page = await context.newPage()
 page.on('dialog', dialog => dialog.accept())
 await page.goto(runtime.origin + '/setup')
 await page.getByLabel('I confirm this owner account is ready to use.', { exact: true }).check()
 await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
 await page.waitForURL('**/app')
 await send('/api/easel/command/workspace', { name: 'Northstar Software', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })

 for (const width of [1440, 390]) {
  await page.setViewportSize({ width, height: 1000 })
  await page.goto(runtime.origin + '/app?tab=actuals')
  const panel = page.locator('section.card').filter({ has: page.getByRole('heading', { name: 'Move in an existing planning model', exact: true }) })
  await panel.getByLabel('Planning export provider').selectOption({ label: 'SAP Analytics Cloud' })
  await panel.getByLabel('Original planning exports').setInputFiles(fixturePath('FY26-FactData.csv'))
  await panel.getByLabel('Buyer mapping JSON').setInputFiles(fixturePath('manifest.json'))
  await panel.getByRole('button', { name: 'Preview planning model' }).click()
  const accept = panel.getByRole('button', { name: 'Accept reviewed planning model' })
  await accept.waitFor()
  assert.equal(await panel.getByRole('table', { name: 'Incumbent account reconciliation' }).locator('tbody tr').count(), 15)
  assert.match(await panel.innerText(), /Blank SAP amount skipped/)
  await panel.getByRole('columnheader', { name: 'Mapped export' }).waitFor()
  assert.match(await panel.getByRole('table', { name: 'Conversions and unmapped items' }).innerText(), /sign reversed by buyer mapping/)
  await noOverflow(page, `SAP preview at ${width}px`)
  await accept.click()
  const undo = panel.getByRole('button', { name: 'Undo model import' })
  await undo.waitFor()
  const state = await send('/api/easel/state')
  const imported = state.moveImports.find(item => item.provider === 'sap-planning')
  const scenario = await send(`/api/easel/scenario/${imported.scenarios[0]}`)
  assert.ok(scenario.inputs.schedule.some(schedule => schedule.values['2026-01'] === 12635025))
  await undo.click()
  await panel.getByRole('cell', { name: 'undone', exact: true }).waitFor()
  await send(`/api/easel/scenario/${imported.scenarios[0]}`, undefined, 404)
  console.log(`SAP planning preview, acceptance and undo passed at ${width}px`)
 }
} finally {
 await browser?.close()
 await runtime.close()
}
