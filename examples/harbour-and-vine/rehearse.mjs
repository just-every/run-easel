import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { chromium } from '@playwright/test'
import { fileRecords } from '@runeditrun/rer/modules/portability/files'
import JSZip from 'jszip'
import { api, session } from '../../tests/browser-journey.mjs'
import { readWorkbook } from '../../tests/spreadsheet-proof.mjs'

const [mode, checkout = '.', port = '8787'] = process.argv.slice(2)
if (mode === 'compare-archives') {
 assert.equal(process.argv.length, 5, 'Usage: node rehearse.mjs compare-archives BEFORE.rer AFTER.rer')
 const inspect = async path => {
  let contentHash, rows = 0
  const rowids = createHash('sha256')
  for await (const record of fileRecords(path)) {
   if (record.kind === 'part') for (const item of record.items) {
    if (item.kind !== 'row') continue
    rows++
    rowids.update(JSON.stringify(item.rowid ?? null) + '\n')
   }
   if (record.kind === 'closing') contentHash = record.contentHash
  }
  return { contentHash, rows, rowids: rowids.digest('hex') }
 }
 const [before, after] = await Promise.all([inspect(checkout), inspect(port)])
 assert.ok(before.rows > 0 && before.rows === after.rows && before.contentHash === after.contentHash && before.rowids === after.rowids,
  'The verified archives differ in portable content')
 console.log(`Harbour & Vine archive comparison: all portable content matched (${before.rows} rows)`)
 process.exit(0)
}
assert.ok(['seed', 'check', 'check-tabs'].includes(mode), 'Usage: node rehearse.mjs seed|check|check-tabs [checkout] [port]')
const root = resolve(checkout), origin = `http://127.0.0.1:${port}`
const july = '2026-07'
const fitzroyName = 'Fitzroy wine bar', carltonName = 'Carlton bottle shop'
const managerEmail = 'sales@dev.localhost'
const brand = 'Harbour & Vine'

const browser = await chromium.launch({ executablePath: process.env.EASEL_CHROMIUM_PATH })
try {
 const lobby = await browser.newPage()
 const deadline = Date.now() + 120000
 let status
 do {
  status = (await lobby.goto(origin, { waitUntil: 'domcontentloaded' }))?.status()
  if (status !== 503) break
  await pause(1000)
 } while (Date.now() < deadline)
 assert.equal(status, 200, 'The app must be ready at the rehearsal port')
 await lobby.getByRole('heading', { name: brand + ' Dev', exact: true }).waitFor()
 await lobby.getByText('Harbour & Vine’s venue budgets and bottle-shop forecasts, in one private workspace.', { exact: true }).waitFor()
 assert.equal(await lobby.locator('html').evaluate(el => getComputedStyle(el).getPropertyValue('--rer-accent').trim()), '#6b2546')
 await lobby.getByRole('link', { name: 'Sign in', exact: true }).click()
 await lobby.getByText(brand, { exact: true }).first().waitFor()
 await lobby.close()

 const owner = await session(browser, root, origin, 'owner', 1440)
 const read = path => api(owner.context, origin, path)
 const command = (op, values) => api(owner.context, origin, `command/${op}`, values)
 if (mode === 'seed') {
  assert.equal((await read('state')).workspace, null, 'Use a fresh installation for the seed step')
  await command('workspace', { name: brand, currency: 'AUD', fiscalYearStart: 7, planStart: july, locale: 'en-AU', dateFormat: 'DD/MM/YYYY', timeZone: 'Australia/Melbourne' })
  const { scenarios: [budget] } = await read('state')
  const fitzroy = await command('department', { name: fitzroyName })
  const carlton = await command('department', { name: carltonName })
  const sales = await command('line', { name: 'Till sales', type: 'revenue' })
  const payroll = await command('line', { name: 'Venue payroll', type: 'operating-expense', payroll: true })
  const channel = await command('dimension', { name: 'Sales Channel' })
  const dineIn = await command('dimension-member', { dimension: channel.id, name: 'On-premise' })
  const takeaway = await command('dimension-member', { dimension: channel.id, name: 'Takeaway bottles' })
  for (const [site, member, amount] of [[fitzroy, dineIn, '28000'], [carlton, takeaway, '17500']]) {
   await command('schedule', { scenario: budget.id, name: site.name + ' July sales', line: sales.id, department: site.id, dimensions: { [channel.id]: member.id }, values: { [july]: amount } })
  }
  await command('position', { scenario: budget.id, title: 'Venue manager', holder: 'Synthetic employee', department: fitzroy.id, line: payroll.id, start: july, annualSalary: '82000', onCostPercent: '15' })
  assert.equal(budget.cash.collectionLag, 1)
  await command('scenario-cash', { scenario: budget.id, basis: 'estimate', opening: '35000', collectionLag: 0, paymentLag: 1, note: 'Till sales settle within the month for monthly planning.' })
  await command('member', { email: managerEmail, name: 'Maya Tran', role: 'contributor', departments: [fitzroy.id] })
  await command('request-submissions', { scenario: budget.id, departments: [fitzroy.id, carlton.id], due: '2026-06-19' })
 }

 const state = await read('state')
 const budget = state.scenarios.find(s => s.kind === 'budget')
 const fitzroy = state.departments.find(d => d.name === fitzroyName)
 const carlton = state.departments.find(d => d.name === carltonName)
 const sales = state.lines.find(l => l.name === 'Till sales')
 const channel = state.dimensions.find(d => d.name === 'Sales Channel')
 const dineIn = state.dimensionMembers.find(m => m.name === 'On-premise')
 const { name, currency, fiscalYearStart, planStart, locale, dateFormat, timeZone } = state.workspace
 assert.deepEqual([name, currency, fiscalYearStart, planStart, locale, dateFormat, timeZone], [brand, 'AUD', 7, july, 'en-AU', 'DD/MM/YYYY', 'Australia/Melbourne'])
 assert.deepEqual([budget.cash.basis, budget.cash.openingCents, budget.cash.collectionLag, budget.cash.paymentLag], ['estimate', 3500000, 0, 1])
 const view = await read(`scenario/${budget.id}`)
 assert.deepEqual(view.inputs.schedule.map(row => row.department).sort(), [fitzroy.id, carlton.id].sort())
 assert.ok(view.inputs.position.some(row => row.holder === 'Synthetic employee' && row.department === fitzroy.id))

 const manager = await session(browser, root, origin, 'sales', 390)
 const managerRead = path => api(manager.context, origin, path)
 const managerPost = (op, body) => manager.context.request.post(`${origin}/api/easel/command/${op}`, { headers: { origin }, data: body })
 const staff = await managerRead('state')
 assert.equal(staff.me.role, 'contributor')
 assert.deepEqual(staff.me.departments, [fitzroy.id])
 assert.equal(staff.me.payDetail, false)
 const visible = await managerRead(`scenario/${budget.id}`)
 assert.deepEqual(visible.inputs.schedule.map(row => row.department), [fitzroy.id])
 assert.doesNotMatch(JSON.stringify(visible.inputs.position), /Synthetic employee|8200000/)
 assert.equal((await manager.context.request.get(origin + '/api/easel/export')).status(), 403)
 const sale = { scenario: budget.id, revision: visible.scenario.revision, name: 'Fitzroy revised target', line: sales.id, dimensions: { [channel.id]: dineIn.id }, values: { [july]: '28500' } }
 assert.equal((await managerPost('schedule', { ...sale, department: carlton.id })).status(), 403)
 if (mode === 'seed') {
  const own = visible.inputs.schedule[0]
  const result = await managerPost('schedule', { ...sale, id: own.id, department: fitzroy.id })
  assert.equal(result.status(), 200, await result.text())
  await manager.page.goto(origin + '/app?tab=cycle')
  const submitted = manager.page.waitForResponse(r => r.url().endsWith('/command/submit'))
  await manager.page.getByRole('button', { name: 'Submit ' + fitzroyName, exact: true }).click()
  const response = await submitted
  assert.equal(response.status(), 200, await response.text())
 }
 if (mode === 'check-tabs') {
  await manager.page.goto(origin + '/app?tab=settings')
  await manager.page.getByRole('button', { name: 'Cash', exact: true }).waitFor()
  assert.equal(await manager.page.getByRole('button', { name: 'Cash', exact: true }).getAttribute('aria-current'), 'page')
  assert.equal(await manager.page.getByRole('heading', { name: 'Plan', exact: true }).count(), 0)
  assert.equal(await manager.page.getByRole('link', { name: 'Download open export (ZIP)' }).count(), 0)
 }
 const cash = (await read(`scenario/${budget.id}`)).calculation.cash.find(row => row.month === july)
 assert.equal(cash.collections, 4600000, 'Both venues’ July receipts arrive in July')

 const reportPath = `dimension-report/${budget.id}`
 const filter = new URLSearchParams({ dimension: channel.id, member: dineIn.id })
 const allChannels = await read(`${reportPath}?dimension=${channel.id}`)
 const filtered = await read(`${reportPath}?${filter}`)
 const amount = (report, name) => report.dimensions[0].members.find(m => m.name === name).amounts[july]
 assert.equal(amount(allChannels, 'Takeaway bottles'), 1750000)
 assert.equal(amount(filtered, 'Takeaway bottles'), 0)
 assert.equal(amount(filtered, 'On-premise'), 2850000)
 const xlsx = await owner.context.request.get(`${origin}/api/easel/${reportPath}/document.xlsx?${filter}`)
 assert.equal(xlsx.status(), 200)
 const workbook = await readWorkbook(await xlsx.body())
 const sheet = workbook.getWorksheet('Sales Channel')
 const excelAmount = name => {
  const row = sheet.getSheetValues().findIndex(values => values?.[1] === name)
  return sheet.getRow(row).getCell(2).result
 }
 assert.equal(excelAmount('On-premise'), 2850000)
 assert.equal(excelAmount('Takeaway bottles'), 0)

 await owner.page.goto(origin + '/app?tab=settings')
 const pending = owner.page.waitForEvent('download')
 await owner.page.getByRole('link', { name: 'Download open export (ZIP)' }).click()
 const download = await pending
 const zip = await JSZip.loadAsync(await readFile(await download.path()))
 const manifest = JSON.parse(await zip.file('manifest.json').async('string'))
 assert.deepEqual(manifest.files.map(file => file.path).sort(), Object.values(zip.files).filter(file => !file.dir && file.name !== 'manifest.json').map(file => file.name).sort())
 for (const file of manifest.files) {
  assert.equal(createHash('sha256').update(await zip.file(file.path).async('uint8array')).digest('hex'), file.sha256)
 }
 const model = JSON.parse(await zip.file('model.json').async('string'))
 const records = model.records
 assert.ok(records.some(r => r.kind === 'schedule' && r.value.name === sale.name && r.value.dimensions[channel.id] === dineIn.id))
 assert.ok(records.some(r => r.kind === 'submission' && r.value.department === fitzroy.id && r.value.status === 'submitted'))
 console.log(`Harbour & Vine ${mode}: branded lobby and sign-in, category filter and Excel, open ZIP, till cash timing and contributor scope passed`)
} finally {
 await browser.close()
}
