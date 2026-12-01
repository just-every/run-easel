// CYCLE-007: emitted production Worker, real D1 and native sign-in. Mail alone
// is a network-edge fake; every configuration and decision uses the built UI.
import assert from 'node:assert/strict'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { unstable_splitSqlQuery } from 'wrangler'
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { freePort } from './browser-runtime.mjs'
import { noOverflow, settle, track } from './browser-journey.mjs'
const { chromium } = await import(process.env.EASEL_PLAYWRIGHT_MODULE ?? '@playwright/test')
const evidence = resolve(process.env.EASEL_EVIDENCE ?? '.cache/easel-approval-chains')
await mkdir(evidence, { recursive: true })
const scratch = await mkdtemp(join(tmpdir(), 'easel-approval-browser-')), port = await freePort(), origin = `https://127.0.0.1:${port}`
const configPath = resolve('dist/server/wrangler.json'), workerDir = dirname(configPath), config = JSON.parse(await readFile(configPath, 'utf8')), entry = resolve(workerDir, config.main), scripts = [], messages = []
async function enumerate(path) { for (const file of await readdir(path, { withFileTypes: true })) { const full = join(path, file.name); if (file.isDirectory()) await enumerate(full); else if (/\.m?js$/.test(file.name)) scripts.push(full) } }
await enumerate(workerDir)
const mf = new Miniflare({ ...convertV4MiniflareOptions({
 host: '127.0.0.1', port, https: true, inspectorPort: 0, modules: [entry, ...scripts.filter(p => p !== entry)].map(path => ({ type: 'ESModule', path })), modulesRoot: workerDir,
 compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags, d1Databases: { DB: 'easel-approval-browser' },
 bindings: { AUTH_ORIGIN: origin, OWNER_EMAIL: 'owner@example.test', SESSION_SECRET: 'synthetic-easel-session-01234567890123456789', SETUP_TOKEN: 'synthetic-easel-bootstrap-01234567890123456789', MAIL_PROVIDER: 'resend', MAIL_API_KEY: 'synthetic-easel-1', MAIL_FROM: 'Easel <easel@example.test>' },
 assets: { directory: resolve(workerDir, config.assets.directory), binding: 'ASSETS', run_worker_first: true, routerConfig: { has_user_worker: true }, assetConfig: { html_handling: config.assets.html_handling, not_found_handling: config.assets.not_found_handling } },
 outboundService: async request => { assert.equal(new URL(request.url).hostname, 'api.resend.com'); messages.push(await request.json()); return Response.json({ id: crypto.randomUUID() }) },
}), resourcePersistencePath: scratch })
let browser
const sessions = []
try {
 await mf.ready
 const db = await mf.getD1Database('DB')
 for (const file of (await readdir('migrations/core')).filter(f => f.endsWith('.sql')).sort()) await db.batch(unstable_splitSqlQuery(await readFile(`migrations/core/${file}`, 'utf8')).map(sql => db.prepare(sql)))
 // Keep the emitted Worker's health and first-claim proof in the native flow
 // that already starts it, rather than launching a second smoke-test Worker.
 const health = await (await mf.dispatchFetch(`${origin}/health`)).json()
 assert.equal(health.status, 'ok')
 assert.equal(health.ok, true)
 assert.deepEqual(await (await mf.dispatchFetch(`${origin}/setup/state`)).json(), { state: 'unclaimed' })
 browser = await chromium.launch({ headless: true, ...(process.env.EASEL_CHROMIUM_PATH ? { executablePath: process.env.EASEL_CHROMIUM_PATH } : {}), args: ['--use-mock-keychain', '--password-store=basic'] })
 const make = async () => { const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 } }), page = await context.newPage(); track(page); page.on('dialog', d => d.accept()); const session = { context, page }; sessions.push(session); return session }
 const owner = await make()
 const post = async (session, path, body, status = 200) => { const r = await session.context.request.post(origin + path, { headers: { origin }, data: body, maxRedirects: 0 }); assert.equal(r.status(), status, `${path}: ${await r.text()}`); return status === 200 ? r.json() : null }
 const cmd = (op, body, session = owner) => post(session, `/api/easel/command/${op}`, body)
 const get = async (session, path) => { const r = await session.context.request.get(origin + '/api/easel/' + path); assert.equal(r.status(), 200); return r.json() }
 await post(owner, '/auth/bootstrap', { token: 'synthetic-easel-bootstrap-01234567890123456789', displayName: 'Fran Finance' }, 303)
 await cmd('workspace', { name: 'Harbour Analytics', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const sales = await cmd('department', { name: 'Sales' }), eng = await cmd('department', { name: 'Engineering' }), line = await cmd('line', { name: 'Services', type: 'revenue' })
 const budget = (await get(owner, 'state')).scenarios[0]
 await cmd('entity-save', { name: 'Canadian operations', scenario: budget.id, currency: 'CAD', group: budget.id, reporting: 'USD' })
 const retainer = { scenario: budget.id, department: sales.id, line: line.id, name: 'Service retainers', kind: 'volume', start: '2026-01', startVolume: '10', rate: '250' }
 const savedRetainer = await cmd('revenue', retainer)
 await cmd('revenue', { ...retainer, department: eng.id, name: 'Engineering services', rate: '990' })
 await cmd('schedule', { scenario: budget.id, department: sales.id, line: line.id, name: 'Service credits', values: { '2026-01': '-12.34', '2026-02': '0' } })
 const member = async (email, name, role, departments) => {
  await cmd('member', { email, name, role, departments }); const before = messages.length
  await post(owner, '/api/easel/invite', { email })
  const message = messages.slice(before).find(m => m.to.includes(email)); assert.ok(message, 'Invitation reaches the mail boundary')
  const token = new URL(message.text.match(/https:\/\/\S+\/auth\/confirm\?token=\S+/)[0]).searchParams.get('token')
  const session = await make(); await post(session, '/auth/confirm', { token }, 303); return session
 }
 const submitter = await member('submitter@example.test', 'Sam Sales', 'contributor', [sales.id])
 const head = await member('head@example.test', 'Dana Department Head', 'contributor', [sales.id])
 const planner = await member('planner@example.test', 'Pat Planner', 'finance', [])
 await cmd('member', { email: 'head@example.test', name: 'Dana Department Head', role: 'contributor', departments: [], groupOnly: true })
 let group = await cmd('group-save', { name: 'Department heads', members: ['head@example.test'], departments: { read: [sales.id] } })
 await cmd('group-save', { name: 'Sales readers', members: ['head@example.test'], departments: { read: [sales.id] } })
 await owner.page.goto(origin + '/setup'); await owner.page.getByLabel('I confirm this owner account is ready to use.', { exact: true }).check(); await owner.page.getByRole('button', { name: 'Finish setup', exact: true }).click()
 const open = async session => { await session.page.goto(origin + '/app?tab=cycle'); await session.page.getByRole('heading', { name: 'Department approval chains', exact: true }).waitFor(); await settle(session.page) }
 const panel = session => session.page.getByRole('article', { name: 'Sales approval chain', exact: true })
 const reviewButton = session => panel(session).getByRole('button', { name: 'Review Sales submitted assumptions', exact: true })
 const assumptions = session => panel(session).getByRole('region', { name: 'Sales submitted assumptions', exact: true })
 const headApproval = () => panel(head).getByRole('button', { name: 'Approve Sales: Department head', exact: true })
 const action = async (session, op, click) => { const response = session.page.waitForResponse(r => r.url().endsWith(`/command/${op}`)); await click(); const r = await response; assert.equal(r.status(), 200, await r.text()); await settle(session.page); return r.json() }
 const shoot = async (session, name, width) => { await noOverflow(session.page, `${name} ${width}`); await panel(session).screenshot({ path: join(evidence, `${name}-${width}.png`) }) }
 const submit = async () => { await open(submitter); await action(submitter, 'submit', () => submitter.page.getByRole('button', { name: 'Submit Sales', exact: true }).click()) }
 const headApprove = async () => { await open(head); await action(head, 'approval-step', () => headApproval().click()) }
 const showRetainer = async (session, rate) => {
  await reviewButton(session).click()
  const capture = assumptions(session)
  await capture.getByText('Service retainers', { exact: true }).click()
  const details = capture.locator('details').filter({ hasText: 'Service retainers' })
  await details.getByText(rate, { exact: true }).waitFor()
  await details.getByText('10.00', { exact: true }).waitFor()
  return capture
 }
 for (const width of [1440, 390]) {
  for (const s of sessions) await s.page.setViewportSize({ width, height: 1000 })
  await open(owner)
  await panel(owner).getByText('Configure Sales approval chain', { exact: true }).click()
  await panel(owner).getByLabel('Step 1 name', { exact: true }).fill('Department head')
  await panel(owner).getByLabel('Step 1 groups', { exact: true }).selectOption(group.id)
  if (width === 1440) await panel(owner).getByRole('button', { name: 'Add review step', exact: true }).click()
  await panel(owner).getByLabel('Step 2 name', { exact: true }).fill('Finance planner')
  await panel(owner).getByLabel('Step 2 people', { exact: true }).selectOption('planner@example.test')
  await shoot(owner, 'configure', width)
  await action(owner, 'approval-chain-save', () => panel(owner).getByRole('button', { name: 'Save Sales chain', exact: true }).click())
  if (width === 1440) {
   await owner.page.getByLabel('Departments', { exact: true }).selectOption(sales.id)
   await action(owner, 'request-submissions', () => owner.page.getByRole('button', { name: 'Request submissions', exact: true }).click())
  }
  // A second signed-in person changes the plan while finance still reviews it.
  await open(owner)
  const priorRevision = (await get(owner, 'state')).scenarios.find(s => s.id === budget.id).revision
  await cmd('revenue', { scenario: budget.id, department: sales.id, line: line.id, name: `Renewals ${width}`, kind: 'volume', start: '2026-01', startVolume: '2', rate: '125' }, submitter)
  const currentRevision = (await get(owner, 'state')).scenarios.find(s => s.id === budget.id).revision
  assert.ok(currentRevision > priorRevision)
  const refused = owner.page.waitForResponse(r => r.url().endsWith('/command/approve-budget'))
  await owner.page.getByRole('button', { name: `Approve and freeze revision ${priorRevision}`, exact: true }).click()
  assert.equal((await refused).status(), 409)
  await owner.page.getByText('The budget changed after you reviewed it; review its current revision', { exact: true }).waitFor()
  await owner.page.getByRole('button', { name: `Approve and freeze revision ${currentRevision}`, exact: true }).waitFor()
  assert.equal((await get(owner, 'state')).scenarios.find(s => s.id === budget.id).status, 'working', 'A refused approval never retries or freezes the newer revision')
  await owner.page.screenshot({ path: join(evidence, `stale-approval-refreshed-${width}.png`), fullPage: false })
  await owner.page.getByRole('navigation', { name: 'Easel' }).getByRole('button', { name: 'Overview', exact: true }).click()
  await submit()
  await owner.page.getByRole('navigation', { name: 'Easel' }).getByRole('button', { name: 'Budget cycle', exact: true }).click()
  await owner.page.getByRole('table', { name: 'Department submissions', exact: true }).getByText('reviewing', { exact: true }).waitFor()
  const proposal = await cmd('proposal-create', { from: budget.id, name: `Sales response ${width}`, request: 'Renew the services plan' }, submitter)
  await cmd('proposal-submit', { id: proposal.id }, submitter)
  await owner.page.getByRole('navigation', { name: 'Easel' }).getByRole('button', { name: 'Scenarios', exact: true }).click()
  const proposalRow = owner.page.getByRole('table', { name: 'Proposals', exact: true }).getByRole('row').filter({ hasText: `Sales response ${width}` })
  await proposalRow.getByText('submitted', { exact: true }).waitFor()
  assert.equal(new URL(owner.page.url()).searchParams.get('tab'), 'scenarios')
  await proposalRow.scrollIntoViewIfNeeded()
  await owner.page.screenshot({ path: join(evidence, `new-proposal-after-switch-${width}.png`), fullPage: false })
  await owner.page.goBack()
  await owner.page.getByRole('heading', { name: 'Department approval chains', exact: true }).waitFor()
  assert.equal(new URL(owner.page.url()).searchParams.get('tab'), 'cycle')
  await open(head); await shoot(head, 'waiting-first-step', width)
  await open(planner); assert.equal(await panel(planner).getByRole('button', { name: 'Approve Sales: Finance planner', exact: true }).count(), 0)
  assert.equal(await reviewButton(planner).count(), 0)
  const capture = await showRetainer(head, width === 1440 ? 'CAD 250.00' : 'CAD 375.50')
  await capture.getByText('Service credits', { exact: true }).click()
  await capture.getByText('-CAD 12.34', { exact: true }).waitFor()
  await capture.getByText('CAD 0.00', { exact: true }).waitFor()
  assert.equal(await capture.getByText('Engineering services', { exact: true }).count(), 0)
  assert.equal(await capture.locator('input, select, textarea, [contenteditable=true]').count(), 0)
  await shoot(head, 'submitted-assumptions', width)
  const rate = width === 1440 ? '375.50' : '412.75'
  await cmd('revenue', { ...retainer, id: savedRetainer.id, rate })
  assert.equal(await capture.getByText(`CAD ${rate}`, { exact: true }).count(), 0)
  const staleStep = head.page.waitForResponse(r => r.url().endsWith('/command/approval-step'))
  await headApproval().click()
  assert.equal((await staleStep).status(), 409)
  await panel(head).getByRole('alert').getByText('The submitted content changed; review the restarted chain', { exact: true }).waitFor()
  await settle(head.page)
  await showRetainer(head, `CAD ${rate}`)
  await panel(head).getByRole('button', { name: 'Close submitted assumptions', exact: true }).click()
  group = await cmd('group-save', { ...group, payDetail: undefined, members: [] })
  assert.ok((await get(head, 'state')).me.readDepartments.includes(sales.id), 'Removing the reviewer leaves their separate department read grant')
  const denied = head.page.waitForResponse(r => new URL(r.url()).pathname.startsWith(`/api/easel/approval-chains/${budget.id}/${sales.id}/`))
  await reviewButton(head).click()
  assert.equal((await denied).status(), 403)
  await panel(head).getByRole('alert').getByText('You are not a current reviewer for this step', { exact: true }).waitFor()
  assert.equal(await assumptions(head).count(), 0)
  await open(head)
  assert.equal(await reviewButton(head).count(), 0)
  group = await cmd('group-save', { ...group, payDetail: undefined, members: ['head@example.test'] })
  await headApprove(); await open(planner)
  await panel(planner).getByLabel('Reason to return Sales', { exact: true }).fill(`Review the assumptions at ${width}`)
  await action(planner, 'return-submission', () => panel(planner).getByRole('button', { name: 'Return Sales', exact: true }).click())
  await panel(planner).getByText('Sales review history', { exact: true }).click(); await shoot(planner, 'returned-history', width)
  assert.match(await panel(planner).innerText(), /prior decision\(s\) voided/)
  await submit(); await headApprove(); await open(planner)
  await action(planner, 'approval-step', () => panel(planner).getByRole('button', { name: 'Approve Sales: Finance planner', exact: true }).click())
  await shoot(planner, 'completed', width)
  const result = (await get(owner, `approval-chains/${budget.id}`)).departments.find(d => d.department === sales.id)
  assert.equal(result.submission.status, 'submitted'); assert.equal(result.submission.review.decisions.length, 2)
  if (width === 1440) await cmd('return-submission', { scenario: budget.id, department: sales.id, reason: 'Next planning review' })
  console.log(`CYCLE-007 ${width}: submitted assumptions, stale approval refusal, reviewer removal, ordered review and no page overflow passed`)
 }
} catch (error) {
 for (let i = 0; i < sessions.length; i++) await sessions[i].page.screenshot({ path: join(evidence, `failed-${i}.png`), fullPage: true }).catch(() => {})
 throw error
} finally { await browser?.close(); await mf.dispose(); await rm(scratch, { recursive: true, force: true }) }
