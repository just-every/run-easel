// The production task pane uses native sessions on a simulated Office host.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { installExcelHost } from './excel-host.mjs'
import { builtBrowserRuntime } from './built-browser-runtime.mjs'
import { api, noOverflow } from './browser-journey.mjs'
const { chromium } = await import(process.env.EASEL_PLAYWRIGHT_MODULE ?? '@playwright/test')
const evidence = resolve(process.env.EASEL_EVIDENCE ?? '.cache/easel-excel')
await mkdir(evidence, { recursive: true })
const messages = []
let server, browser
// page.evaluate has no default timeout. A stalled Office host/fetch must fail
// this journey with its phase, rather than consume the entire Verify job.
const office = async (page, label, action, input) => {
 console.log(`Excel host: ${label}`)
 let timer
 try {
  return await Promise.race([
   page.evaluate(action, input),
   new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`Excel host timed out: ${label}`)), 30000) }),
  ])
 } finally { clearTimeout(timer) }
}
try {
 server = await builtBrowserRuntime({ https: true, bindings: { AUTH_LOCAL: 'false', MAIL_PROVIDER: 'resend', MAIL_API_KEY: 'synthetic-easel-1' }, outbound: async request => {
  if (new URL(request.url).hostname === 'api.resend.com') { messages.push(await request.json()); return Response.json({ id: 'synthetic-easel-2' }) }
  return new Response('Unexpected provider', { status: 502 })
 } })
 browser = await chromium.launch({ headless: true, ...(process.env.EASEL_CHROMIUM_PATH ? { executablePath: process.env.EASEL_CHROMIUM_PATH } : {}), args: ['--no-sandbox', '--use-mock-keychain', '--password-store=basic', '--ignore-certificate-errors', '--disable-gpu'] })
 const owner = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 } })
 assert.equal((await owner.request.post(`${server.origin}/auth/bootstrap`, { headers: { origin: server.origin }, data: { token: server.bootstrap, displayName: 'Finance' }, maxRedirects: 0 })).status(), 303)
 const cmd = (op, body) => api(owner, server.origin, `command/${op}`, body)
 await cmd('workspace', { name: 'synthetic-easel-1', currency: 'USD', planStart: '2026-01' })
 const dept = await cmd('department', { name: 'Sales' }), line = await cmd('line', { name: 'Revenue', type: 'revenue' })
 const scenario = (await api(owner, server.origin, 'state')).scenarios[0].id
 const row = await cmd('schedule', { scenario, name: 'Excel revenue', department: dept.id, line: line.id, values: { '2026-01': '100', '2026-02': '200' } })
 const report = await cmd('report-save', { name: 'Excel report', scenario, department: '', audience: 'board', report: { row: 'department', period: 'month', through: '2026-02', lines: [line.id], comparisons: [], highlightBps: 1000 } })
 const manifest = await owner.request.get(`${server.origin}/api/office/manifest/Excel`)
 assert.equal(manifest.status(), 200)
 const { parseStringPromise } = await import('xml2js')
 const xml = await parseStringPromise(await manifest.text())
 const taskpane = xml.OfficeApp.DefaultSettings[0].SourceLocation[0].$.DefaultValue
 const openPane = async context => {
  const page = await context.newPage()
  await page.addInitScript(installExcelHost)
  await page.route('https://appsforoffice.microsoft.com/**', route => route.fulfill({ contentType: 'text/javascript', body: '' }))
  return page
 }
 const excel = await openPane(owner)
 const openWorkbook = async () => {
  await excel.goto(taskpane)
  await excel.waitForFunction(() => Boolean(window.easelExcelReady))
  await office(excel, 'initialize shared runtime', () => window.easelExcelReady)
  const metadata = await office(excel, 'read function metadata', async () => (await fetch('/excel/functions.json')).json())
  const valueFunction = metadata.functions.find(f => f.name === 'VALUE').id
  const reportFunction = metadata.functions.find(f => f.name === 'REPORT').id
  await office(excel, 'open workbook values and report', ({ scenario, report, valueFunction, reportFunction }) => {
   window.excelHost.cell('A1', valueFunction, ['Revenue', 'Sales', '2026-01', scenario])
   window.excelHost.cell('B1', valueFunction, ['Revenue', 'Sales', '2026-02', scenario])
   window.excelHost.cell('A3', reportFunction, [report, '2026-01', 'budget'])
   return window.excelHost.command('refreshWorkbook')
  }, { scenario, report: report.id, valueFunction, reportFunction })
 }
 const snapshot = () => excel.evaluate(() => window.excelHost.snapshot())
 await openWorkbook()
 let book = await snapshot()
 assert.deepEqual([book.values.A1, book.values.B1, book.sum, book.startup], [100, 200, 300, 'load'])
 assert.deepEqual(book.values.A3, [['Row', 'FY2026 budget (USD)'], ['Sales', '$100.00'], ['No department', '$0.00']])
 const write = async (month, value) => {
  const current = await api(owner, server.origin, `scenario/${scenario}`)
  return cmd('excel-write', { scenario, revision: current.scenario.revision, schedule: row.id, month, value })
 }
 await write('2026-01', '125'); await write('2026-02', '250')
 await office(excel, 'refresh selection', () => { window.excelHost.select("'Plan'!$A$1:$A$1"); return window.excelHost.command('refreshSelection') })
 book = await snapshot(); assert.deepEqual([book.values.A1, book.values.B1, book.sum], [125, 200, 325])
 await excel.getByRole('button', { name: 'Refresh workbook', exact: true }).click()
 await excel.waitForFunction(() => window.excelHost.snapshot().sum === 375)
 book = await snapshot(); assert.deepEqual([book.values.A1, book.values.B1, book.sum], [125, 250, 375])
 assert.equal(book.values.A3[1][1], '$125.00')
 await write('2026-01', '175')
 await openWorkbook()
 book = await snapshot(); assert.deepEqual([book.values.A1, book.values.B1, book.sum], [175, 250, 425])
 for (const width of [1440, 390]) {
  await excel.setViewportSize({ width, height: 1000 })
  await noOverflow(excel, `Excel task pane ${width}`)
  await excel.screenshot({ path: join(evidence, `excel-taskpane-${width}.png`), fullPage: true })
 }
 await excel.close()
 const other = await cmd('department', { name: 'Engineering' })
 await cmd('schedule', { scenario, name: 'Engineering input', department: other.id, line: line.id, values: { '2026-01': '300' } })
 await cmd('member', { email: 'excel@example.test', name: 'Excel contributor', role: 'contributor', departments: [dept.id] })
 await api(owner, server.origin, 'invite', { email: 'excel@example.test' })
 const message = messages.find(m => m.to.includes('excel@example.test'))
 assert.ok(message)
 const token = new URL(message.text.match(/https:\/\/\S+\/auth\/confirm\?token=\S+/)[0]).searchParams.get('token')
 const contributor = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 } })
 assert.equal((await contributor.request.post(`${server.origin}/auth/confirm`, { headers: { origin: server.origin }, data: { token }, maxRedirects: 0 })).status(), 303)
 const setup = await owner.newPage(); await setup.goto(`${server.origin}/setup`); await setup.getByRole('checkbox').check(); await setup.getByRole('button', { name: 'Finish setup' }).click()
 // click() waits for navigation commit, not document load. Closing mid-load
 // can strand Chromium's target-close command on a slower runner.
 await setup.waitForURL(server.origin + '/app', { waitUntil: 'load', timeout: 30000 })
 await setup.close()
 await cmd('request-submissions', { scenario, departments: [dept.id] })
 const pane = await openPane(contributor)
 await pane.goto(taskpane)
 const writeBack = pane.getByRole('region', { name: 'Write budget inputs' })
 const picker = writeBack.getByLabel('Budget input', { exact: true })
 const review = async value => {
  await picker.selectOption(row.id)
  await writeBack.getByLabel('Month', { exact: true }).selectOption('2026-01')
  await writeBack.getByLabel('New amount (USD)', { exact: true }).fill(value)
  await writeBack.getByRole('button', { name: 'Review change', exact: true }).click()
 }
 const apply = async status => {
  const [response] = await Promise.all([
   pane.waitForResponse(response => response.url() === `${server.origin}/api/easel/command/excel-write` && response.request().method() === 'POST'),
   writeBack.getByRole('button', { name: 'Submit change', exact: true }).click(),
  ])
  assert.equal(response.status(), status)
  return response.json()
 }
 const [targets] = await Promise.all([
  pane.waitForResponse(response => response.url() === `${server.origin}/api/easel/excel/write-targets?scenario=${scenario}`),
  writeBack.getByRole('button', { name: 'Load budget inputs', exact: true }).click(),
 ])
 assert.equal(targets.status(), 200)
 const before = await api(contributor, server.origin, `scenario/${scenario}`)
 await review('150')
 assert.deepEqual(await picker.locator('option').allTextContents(), ['Choose an input', 'Excel revenue · Sales · Revenue'])
 await writeBack.getByText(/2026-01\. Current amount 175\.00\. New amount 150 USD\. Save directly to the budget\./).waitFor()
 assert.equal((await api(contributor, server.origin, `scenario/${scenario}`)).scenario.revision, before.scenario.revision)
 const direct = await apply(200)
 assert.equal(direct.mode, 'entry')
 assert.equal(direct.scenario.revision, before.scenario.revision + 1)
 await writeBack.getByRole('status').filter({ hasText: `Budget input saved at revision ${direct.scenario.revision}` }).waitFor()
 const after = await api(contributor, server.origin, `scenario/${scenario}`)
 const saved = after.inputs.schedule.find(input => input.id === row.id)
 assert.equal(saved.values['2026-01'], 15000)
 assert.equal(saved.gridRevisions['2026-01'].by, 'excel@example.test')
 const page = await contributor.newPage()
 await page.goto(`${server.origin}/app?tab=plan`)
 const grid = page.getByRole('region', { name: 'Planning grid', exact: true })
 const input = grid.getByLabel('Excel revenue Jan 2026 grid amount', { exact: true })
 await input.waitFor(); assert.equal(await input.inputValue(), '150.00')
 for (const width of [1440, 390]) {
  await page.setViewportSize({ width, height: 1000 })
  await noOverflow(page, `Excel direct entry ${width}`)
  await grid.screenshot({ path: join(evidence, `excel-entry-${width}.png`) })
 }
 await page.close()
 await pane.bringToFront()
 await review('160')
 const submission = await api(contributor, server.origin, 'command/submit', { scenario, department: dept.id })
 assert.equal(submission.submittedRevision, direct.scenario.revision)
 assert.match((await apply(409)).error, /submission status changed/)
 await writeBack.getByRole('alert').filter({ hasText: 'The submission status changed' }).waitFor()
 await writeBack.getByRole('button', { name: 'Reload budget inputs', exact: true }).click()
 await pane.setViewportSize({ width: 390, height: 1000 })
 await review('175')
 await writeBack.getByText(/2026-01\. Current amount 150\.00\. New amount 175 USD\. Submit a proposal for finance review\./).waitFor()
 await noOverflow(pane, 'Excel write-back review at 390')
 await pane.screenshot({ path: join(evidence, 'excel-write-review-390.png'), fullPage: true })
 const proposed = await apply(200)
 assert.equal(proposed.mode, 'proposal')
 assert.equal(proposed.proposal.proposalStatus, 'submitted')
 assert.equal(proposed.proposal.branchedFrom.revision, direct.scenario.revision)
 await writeBack.getByRole('status').filter({ hasText: 'Proposal submitted for finance review' }).waitFor()
 const proposedView = await api(contributor, server.origin, `scenario/${proposed.proposal.id}`)
 assert.equal(proposedView.inputs.schedule.find(input => input.originId === row.originId).values['2026-01'], 17500)
 const budgetView = () => api(contributor, server.origin, `scenario/${scenario}`)
 assert.equal((await budgetView()).scenario.revision, direct.scenario.revision)
 assert.equal((await budgetView()).inputs.schedule.find(input => input.id === row.id).values['2026-01'], 15000)

 await review('190')
 await write('2026-02', '260')
 assert.match((await apply(409)).error, /plan changed/)
 await writeBack.getByRole('alert').filter({ hasText: 'The plan changed' }).waitFor()
 const staleBudget = await budgetView()
 assert.equal(staleBudget.scenario.revision, direct.scenario.revision + 1)
 assert.deepEqual(staleBudget.inputs.schedule.find(input => input.id === row.id).values, { '2026-01': 15000, '2026-02': 26000 })

 await writeBack.getByRole('button', { name: 'Reload budget inputs', exact: true }).click()
 await review('195')
 await writeBack.getByText(/New amount 195 USD/).waitFor()
 const setCurrency = currency => cmd('workspace', { name: 'synthetic-easel-1', currency, planStart: '2026-01' })
 await setCurrency('CAD')
 assert.equal((await budgetView()).scenario.revision, staleBudget.scenario.revision)
 assert.match((await apply(409)).error, /budget currency changed/)
 await writeBack.getByRole('alert').filter({ hasText: 'The budget currency changed' }).waitFor()
 await writeBack.getByRole('button', { name: 'Reload budget inputs', exact: true }).click()
 await writeBack.getByLabel('New amount (CAD)', { exact: true }).waitFor()
 assert.deepEqual((await budgetView()).inputs.schedule.find(input => input.id === row.id).values, { '2026-01': 15000, '2026-02': 26000 })
 await setCurrency('USD')

 const plans = (await api(contributor, server.origin, 'state')).scenarios
 assert.deepEqual(plans.filter(plan => plan.kind === 'proposal').map(plan => plan.id), [proposed.proposal.id])
 await pane.close()

 const payroll = await cmd('line', { name: 'Payroll', type: 'operating-expense', payroll: true })
 await cmd('position', { scenario, title: 'Restricted role', holder: 'Restricted person', department: dept.id, line: payroll.id, start: '2026-01', annualSalary: '120000' })
 await cmd('member', { email: 'excel@example.test', name: 'Excel viewer', role: 'viewer' })
 const expired = await openPane(contributor)
 await expired.goto(taskpane); await expired.waitForFunction(() => Boolean(window.easelExcelReady)); await office(expired, 'initialize viewer runtime', () => window.easelExcelReady)
 await expired.getByRole('button', { name: 'Load budget inputs', exact: true }).click()
 await expired.getByRole('alert').filter({ hasText: 'Viewers cannot write back' }).waitFor()
 await office(expired, 'refresh viewer value', scenario => {
  window.excelHost.cell('A1', 'VALUE', ['Revenue', 'Sales', '2026-01', scenario])
  return window.excelHost.command('refreshWorkbook')
 }, scenario)
 assert.equal((await expired.evaluate(() => window.excelHost.snapshot())).values.A1, 150)
 await office(expired, 'refresh viewer report and payroll', ({ scenario, report }) => {
  window.excelHost.cell('A3', 'REPORT', [report, '2026-01', 'budget'])
  window.excelHost.cell('A5', 'VALUE', ['Payroll', 'Sales', '2026-01', scenario])
  return window.excelHost.command('refreshWorkbook')
 }, { scenario, report: report.id })
 const viewerBook = await expired.evaluate(() => window.excelHost.snapshot())
 assert.equal(viewerBook.values.A5, 10000)
 assert.deepEqual(viewerBook.values.A3, [['Row', 'FY2026 budget (USD)'], ['Engineering', '$300.00'], ['Sales', '$150.00'], ['No department', '$0.00']])
 assert.doesNotMatch(JSON.stringify(viewerBook), /Restricted|120000|sources|trace|inputs/)
 await contributor.clearCookies()
 await office(expired, 'refresh after session expiry', () => window.excelHost.command('refreshWorkbook'))
 assert.equal((await expired.evaluate(() => window.excelHost.snapshot())).values.A1.code, 'unavailable')
 assert.equal((await expired.evaluate(() => window.excelHost.snapshot())).sum, 'unavailable')
 await expired.close()
 console.log('Production Excel host assets: workbook, selection, report ranges, simulated dependency and reopen, expired authority')
 console.log('Excel task-pane write-back: scoped inputs, next-revision direct entry in Plan, submitted proposal, and stale status/revision refusals')
} finally {
 try { await Promise.all((browser?.contexts() ?? []).map(context => context.close())) }
 finally { try { await browser?.close() } finally { await server?.close() } }
}
console.log('Excel browser journey teardown complete')
