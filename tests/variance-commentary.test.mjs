import test from 'node:test'
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { readWorkbook } from './spreadsheet-proof.mjs'
import { restoreModelRecords } from './restore-flow.mjs'
import { createPortability } from '@runeditrun/rer/modules/portability'
import { easelPolicy } from '../scripts/installer/easel-policy.mjs'

test('AGENT-007 department owners can edit and confirm a cited ledger draft, and unconfirmed commentary never publishes', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Commentary sources', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const eng = await h.command('department', { name: 'Engineering' }), sales = await h.command('department', { name: 'Sales' })
 const cloud = await h.command('line', { name: 'Cloud', type: 'operating-expense' })
 const travel = await h.command('line', { name: 'Travel', type: 'operating-expense' })
 const salary = await h.command('line', { name: 'Payroll', type: 'operating-expense', payroll: true })
 const supplies = await h.command('line', { name: 'Supplies', type: 'operating-expense' })
 const insurance = await h.command('line', { name: 'Insurance', type: 'operating-expense' })
 const author = await h.person('engineering@example.test', 'contributor', [eng.id], false)
 const board = await h.person('board@example.test', 'viewer')
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 await h.command('expense', { scenario: budget.id, name: 'Hosting plan', department: eng.id, line: cloud.id, kind: 'recurring', start: '2026-01', amount: '1000' })
 await h.command('expense', { scenario: budget.id, name: 'Reserved compute', department: eng.id, line: cloud.id, kind: 'one-off', start: '2026-02', amount: '300' })
 await h.command('expense', { scenario: budget.id, name: 'Travel plan', department: eng.id, line: travel.id, kind: 'one-off', start: '2026-01', amount: '20000' })
 await h.command('expense', { scenario: budget.id, name: 'Insurance plan', department: eng.id, line: insurance.id, kind: 'one-off', start: '2026-01', amount: '200' })
 const { forecast } = await h.command('approve-budget', { scenario: budget.id, revision: (await h.get(`/api/easel/scenario/${budget.id}`)).scenario.revision })
 for (const [account, target] of [['500', cloud.id], ['510', travel.id], ['520', supplies.id], ['600', salary.id]]) await h.command('account-map', { account, target })
 for (const dept of [eng, sales]) await h.command('department-map', { source: dept.name, department: dept.id })
 const body = { filename: 'source-rows.csv', csv: 'Date,Account,Department,Amount,Description\n2026-01-31,500,Engineering,1300,Additional compute\n2026-01-31,500,Sales,2500,Sales infrastructure\n2026-01-31,510,Engineering,20200,Conference travel\n2026-01-31,520,Engineering,40,Office supplies\n2026-01-31,600,Engineering,7400,synthetic-private-payroll\n2026-02-28,500,Engineering,1600,February compute\n', columns: { date: 'Date', account: 'Account', department: 'Department', amount: 'Amount', description: 'Description' }, dateFormat: 'YYYY-MM-DD', amountMode: 'debit-positive' }
 const preview = await h.kit('actuals', 'preview', body)
 await h.kit('actuals', 'commit', { ...body, fingerprint: preview.fingerprint })
 await h.get('/api/easel/variance/2026-01', author, 409)
 for (const month of ['2026-01', '2026-02']) await h.command('close-month', { scenario: forecast.id, month })
 const january = await h.get('/api/easel/variance/2026-01')
 const row = january.rows.find(r => r.line === cloud.id && r.department === eng.id)
 assert.equal(row.actual, 130000); assert.equal(row.budget, 100000)
 assert.equal(row.citations[0].description, 'Additional compute')
 const id = row.citations[0].id
 assert.equal(typeof id, 'string'); assert.ok(id.length > 0)
 const february = await h.get('/api/easel/variance/2026-02')
 const departmentReview = await h.get('/api/easel/variance/2026-01', author)
 const ownRow = departmentReview.rows.find(r => r.key === row.key)
 assert.deepEqual(ownRow.suggestedExplanation, row.suggestedExplanation)
 assert.deepEqual(ownRow.suggestedExplanation.citationIds, [id])
 assert.match(ownRow.suggestedExplanation.text, /^Evidence: Actual \$1,300.00 against budget \$1,000.00/m)
 assert.match(ownRow.suggestedExplanation.text, /^Hypothesis: .*Feb 2026.*timing/m)
 assert.equal(ownRow.explanation, null, 'Opening Review does not save the draft')
 assert.equal(departmentReview.rows.find(r => r.department === sales.id).suggestedExplanation, null)
 assert.ok(january.rows.find(r => r.department === sales.id).suggestedExplanation, 'Material unbudgeted actuals can be drafted')
 for (const line of [travel, supplies, insurance, salary]) assert.equal(january.rows.find(r => r.line === line.id).suggestedExplanation, null, line.name)
 assert.ok((await h.get('/api/easel/variance/2026-01', board)).rows.every(r => r.citations.length === 0 && !r.suggestedExplanation))
 const reviewedNote = 'Engineering verified the compute invoice.'
 const explanation = { month: '2026-01', line: cloud.id, department: eng.id, text: `${ownRow.suggestedExplanation.text} ${reviewedNote}`, citationIds: [id, id] }
 const saved = await h.command('explanation', explanation, author)
 assert.deepEqual(saved.citationIds, [id]); assert.equal(saved.status, 'draft')
 // The same refusal applies to invented rows and real rows in another scope.
 const invalid = ['synthetic-unknown-row', january.rows.find(r => r.department === sales.id).citations[0].id, january.rows.find(r => r.line === travel.id).citations[0].id, february.rows.find(r => r.line === cloud.id && r.department === eng.id).citations[0].id]
 const records = () => h.db.prepare('SELECT * FROM e_records ORDER BY kind,id').all().then(r => r.results)
 const before = await records()
 for (const citationId of invalid) await h.command('explanation', { ...explanation, citationIds: [citationId] }, author, 400)
 for (const citationIds of [null, 'synthetic-row', [12], [''], Array(101).fill(id)]) await h.command('explanation', { ...explanation, citationIds }, author, 400)
 await h.command('explanation', explanation, board, 403)
 await h.command('explanation', { ...explanation, line: salary.id, citationIds: [january.rows.find(r => r.line === salary.id).citations[0].id] }, author, 400)
 assert.deepEqual(await records(), before, 'Rejected commentary leaves every product record unchanged')
 // Non-detail readers retain commentary, but not its accepted-row identifiers.
 const restricted = (await h.get('/api/easel/variance/2026-01', board)).rows.find(r => r.key === row.key)
 assert.deepEqual(restricted.explanation.citationIds, [])
 const savedRow = (await h.get('/api/easel/variance/2026-01', author)).rows.find(r => r.key === row.key)
 assert.equal(savedRow.suggestedExplanation, null)
 assert.equal(savedRow.explanation.text, explanation.text)
 await h.command('explanation', { ...explanation, expectedRevision: null }, author, 409)
 await h.command('explanation', { ...explanation, expectedRevision: savedRow.explanationRevision }, author)
 await h.command('explanation-confirm', { ...explanation, expectedRevision: savedRow.explanationRevision }, author, 409)
 // Public MCP clients use the same source checker and cannot confirm drafts.
 const mcp = async args => (await h.send('/api/easel/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'explanation', arguments: args } }, author)).value
 assert.equal((await mcp({ ...explanation, citationIds: ['synthetic-invented-model-row'] })).result.isError, true)
 assert.equal((await mcp({ ...explanation, citationIds: [id] })).result.isError, false)
 // A mapping change invalidates the saved citation before confirmation.
 await h.command('account-map', { account: '500', target: travel.id })
 const remapped = await records()
 await h.command('explanation-confirm', explanation, author, 400)
 assert.deepEqual(await records(), remapped)
 await h.command('account-map', { account: '500', target: cloud.id })
 const pack = await h.command('pack-create', { month: '2026-01' })
 const published = await h.command('pack-publish', { pack: pack.id })
 const frozen = await h.get(`/api/easel/snapshot/${published.snapshot}`, board)
 assert.equal(frozen.body.variances.find(r => r.line === 'Cloud' && r.department === 'Engineering').explanation, null)
 const documents = async (packId, includesNote) => {
  for (const format of ['html', 'csv', 'xlsx']) {
   const response = await h.mf.dispatchFetch(h.origin + `/api/easel/pack/${packId}/document.${format}`, { headers: { cookie: board } })
   assert.equal(response.status, 200)
   const text = format === 'xlsx' ? JSON.stringify((await readWorkbook(await response.arrayBuffer())).worksheets.map(s => s.getSheetValues())) : await response.text()
   assert.equal(text.includes(reviewedNote), includesNote, `${format} reflects confirmation at publication`)
  }
 }
 await documents(pack.id, false)
 // Confirmation does not retrofit an already published immutable pack.
 const latest = (await h.get('/api/easel/variance/2026-01', author)).rows.find(r => r.key === row.key)
 await h.command('explanation-confirm', { month: explanation.month, line: cloud.id, department: eng.id, expectedRevision: latest.explanationRevision }, author)
 assert.deepEqual(await h.get(`/api/easel/snapshot/${published.snapshot}`, board), frozen)
 await documents(pack.id, false)
 const next = await h.command('pack-create', { month: '2026-01' })
 // Confirmation cannot authorize a later pack against differently mapped sources.
 await h.command('account-map', { account: '500', target: travel.id })
 const beforeRefusedPack = await records()
 await h.command('pack-publish', { pack: next.id }, h.owner, 409)
 assert.deepEqual(await records(), beforeRefusedPack)
 await h.command('account-map', { account: '500', target: cloud.id })
 const confirmed = await h.command('pack-publish', { pack: next.id })
 const confirmedSnapshot = await h.get(`/api/easel/snapshot/${confirmed.snapshot}`, board)
 const commentary = confirmedSnapshot.body.variances.find(r => r.line === 'Cloud' && r.department === 'Engineering').explanation
 assert.equal(commentary.text, explanation.text); assert.equal(commentary.status, 'confirmed')
 assert.deepEqual(commentary.citationIds, [id]); assert.equal(commentary.confirmedBy, 'engineering@example.test')
 await documents(next.id, true)
 // Human-written commentary remains supported without structured citations.
 const manual = await h.command('explanation', { ...explanation, text: 'Finance reviewed the cost change', citationIds: undefined })
 assert.deepEqual(manual.citationIds, []); assert.equal(manual.status, 'draft')
})

test('AGENT-007 keeps draft commentary in its forecast and pay evidence out of published packs', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Forecast review', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const department = (await h.command('department', { name: 'Engineering' })).id
 const line = (await h.command('line', { name: 'Staffing', type: 'operating-expense' })).id
 const author = await h.person('department@example.test', 'contributor', [department], false)
 const board = await h.person('reader@example.test', 'viewer')
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 const alternative = await h.command('branch', { from: budget.id, name: 'Alternative budget', budget: true })
 const approve = async (scenario, amount) => {
  await h.command('expense', { scenario, name: 'Staffing agency', department, line, kind: 'recurring', start: '2026-01', amount })
  const { forecast } = await h.command('approve-budget', { scenario, revision: (await h.get(`/api/easel/scenario/${scenario}`)).scenario.revision })
  return forecast.id
 }
 const official = await approve(budget.id, '1000'), alternate = await approve(alternative.id, '800')
 await h.command('position', { scenario: alternate, department, line, title: 'February hire', annualSalary: '24000', start: '2026-02', end: '2026-02' })
 await h.command('account-map', { account: '500', target: line })
 await h.command('department-map', { source: 'Engineering', department })
 const body = {
  filename: 'staffing.csv',
  csv: 'Date,Account,Department,Amount,Description\n2026-01-31,500,Engineering,1300,Agency invoice\n2026-02-28,500,Engineering,2400,February compensation details\n2026-03-31,500,Engineering,1500,March agency invoice\n',
  columns: { date: 'Date', account: 'Account', department: 'Department', amount: 'Amount', description: 'Description' },
  dateFormat: 'YYYY-MM-DD', amountMode: 'debit-positive',
 }
 const preview = await h.kit('actuals', 'preview', body)
 await h.kit('actuals', 'commit', { ...body, fingerprint: preview.fingerprint })
 for (const scenario of [official, alternate]) for (const month of ['2026-01', '2026-02', '2026-03']) await h.command('close-month', { scenario, month })
 const row = async (scenario, month = '2026-01', cookie = author) => (await h.get(`/api/easel/variance/${month}?scenario=${scenario}`, cookie)).rows.find(r => r.line === line && r.department === department)
 const confirm = async (scenario, month, draft, cookie) => {
  const target = { scenario, month, line, department }
  await h.command('explanation', { ...target, ...draft }, cookie)
  await h.command('explanation-confirm', target, cookie)
 }
 const officialDraft = (await row(official)).suggestedExplanation
 assert.match(officialDraft.text, /budget \$1,000\.00/)
 await confirm(official, '2026-01', officialDraft, author)
 const alternateJanuary = await row(alternate)
 assert.equal(alternateJanuary.explanation, null)
 assert.match(alternateJanuary.suggestedExplanation.text, /budget \$800\.00/)
 await confirm(alternate, '2026-01', alternateJanuary.suggestedExplanation, author)
 assert.equal((await row(official)).explanation.text, officialDraft.text)
 const february = await row(alternate, '2026-02')
 assert.equal(february.payroll, true, 'The kept forecast identifies positions added after budget approval')
 assert.deepEqual(february.citations, [])
 assert.equal(february.suggestedExplanation, null)
 const financeFebruary = await row(alternate, '2026-02', h.owner)
 assert.equal(financeFebruary.suggestedExplanation, null)
 const payNote = 'Reviewed February compensation details'
 await confirm(alternate, '2026-02', { text: payNote, citationIds: [financeFebruary.citations[0].id] }, h.owner)
 const publish = async body => {
  const pack = await h.command('pack-create', body)
  const published = await h.command('pack-publish', { pack: pack.id })
  return (await h.get(`/api/easel/snapshot/${published.snapshot}`, board)).body.variances.find(r => r.line === 'Staffing')
 }
 assert.equal((await publish({ scenario: alternate, month: '2026-02' })).explanation, null)
 const quarter = await publish({ scenario: alternate, period: 'quarter', month: '2026-03' })
 assert.match(quarter.explanation.text, /budget \$800\.00/)
 assert.ok(!quarter.explanation.text.includes(payNote))
 assert.deepEqual(quarter.evidence, ['staffing.csv line 2', 'staffing.csv line 4'])
 await restoreModelRecords(h, ['explanation'])
})

test('AGENT-007 opt-in model drafts reserve budget before one fixed-endpoint call and require human confirmation', async t => {
 let h, mode = 'valid', release, entered
 const calls = [], key = 'synthetic-easel-1'
 h = await harness({ outbound: async request => {
  assert.equal(request.url, 'https://api.openai.com/v1/responses')
  assert.equal(request.method, 'POST'); assert.equal(request.headers.get('authorization'), `Bearer ${key}`)
  const body = await request.json(), source = JSON.parse(body.input)
  calls.push(body)
  const pending = await h.db.prepare("SELECT value FROM e_records WHERE kind='commentary-run' AND json_extract(value,'$.status')='pending'").all()
  assert.equal(pending.results.length, 1, 'Durable intent exists before model egress')
  assert.ok(JSON.parse(pending.results[0].value).reserveMicroUsd > 0)
  assert.equal(body.store, false); assert.equal(body.tools, undefined)
  assert.ok(!JSON.stringify(body).includes('synthetic-private-payroll'))
  assert.ok(!JSON.stringify(body).includes(key))
  assert.ok(source.acceptedRows.every(row => row.description !== 'synthetic-other-department'))
  if (mode === 'held') { entered(); await new Promise(resolve => { release = resolve }) }
  if (mode === 'unknown') return Response.json({ status: 'incomplete', output: [] })
  const citationId = mode === 'invalid' ? 'synthetic-easel-unknown-row' : source.acceptedRows[0].id
  return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ claims: [
   { text: 'Accepted compute costs exceeded the approved plan.', label: 'evidence', citationIds: [citationId] },
   { text: 'Additional capacity might explain the change.', label: 'hypothesis', citationIds: [] },
  ] }) }] }] })
 } }); t.after(() => h.close())
 const post = async (path, body, cookie = h.owner, status = 200) => { const r = await h.send(`/api/easel/commentary/${path}`, body, cookie); assert.equal(r.status, status, r.text); return r.value }
 await h.command('workspace', { name: 'Model commentary', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const eng = await h.command('department', { name: 'Engineering' }), sales = await h.command('department', { name: 'Sales' })
 const cloud = await h.command('line', { name: 'Cloud', type: 'operating-expense' }), payroll = await h.command('line', { name: 'Payroll', type: 'operating-expense', payroll: true })
 const author = await h.person('commentary@example.test', 'contributor', [eng.id], false), viewer = await h.person('commentary-board@example.test', 'viewer')
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 await h.command('expense', { scenario: budget.id, name: 'Cloud plan', line: cloud.id, department: eng.id, amount: '1000', kind: 'recurring', start: '2026-01' })
 const { forecast } = await h.command('approve-budget', { scenario: budget.id, revision: (await h.get(`/api/easel/scenario/${budget.id}`)).scenario.revision })
 await h.command('account-map', { account: '500', target: cloud.id }); await h.command('account-map', { account: '600', target: payroll.id })
 for (const dept of [eng, sales]) await h.command('department-map', { source: dept.name, department: dept.id })
 const actuals = { filename: 'model-sources.csv', csv: 'Date,Account,Department,Amount,Description\n2026-01-31,500,Engineering,1300,Additional compute\n2026-02-28,500,Engineering,1400,February compute\n2026-01-31,500,Sales,2000,synthetic-other-department\n2026-01-31,600,Engineering,7600,synthetic-private-payroll\n', columns: { date: 'Date', account: 'Account', department: 'Department', amount: 'Amount', description: 'Description' }, dateFormat: 'YYYY-MM-DD', amountMode: 'debit-positive' }
 const imported = await h.kit('actuals', 'preview', actuals)
 await h.kit('actuals', 'commit', { ...actuals, fingerprint: imported.fingerprint })
 for (const month of ['2026-01', '2026-02']) await h.command('close-month', { scenario: forecast.id, month })
 const scope = { month: '2026-01', line: cloud.id, department: eng.id }
 await post('preview', scope, author, 409)
 const config = { model: 'synthetic-easel-model', inputUsdPerMillion: '1', outputUsdPerMillion: '2', monthlyUsd: '1', enabled: true, consent: true }
 await post('settings/configure', config, author, 403)
 await post('settings/configure', { ...config, consent: false }, h.owner, 400)
 await post('settings/configure', config)
 await post('connection/connect', { key, consent: true })
 const sealed = (await h.db.prepare('SELECT sealed FROM e_connection_secrets WHERE id=?').bind('model:variance-commentary').first()).sealed
 assert.ok(!sealed.includes(key))
 await post('preview', scope, author, 409)
 await post('settings/resume', {})
 await post('preview', scope, viewer, 403)
 await post('preview', { ...scope, line: payroll.id }, h.owner, 403)
 await post('preview', { ...scope, department: sales.id }, author, 403)
 const preview = await post('preview', scope, author)
 assert.deepEqual(calls, [], 'Preview never sends a model request')
 assert.equal(preview.request.model, config.model)
 const source = JSON.parse(preview.request.input)
 assert.equal(source.acceptedRows.length, 1); assert.equal(source.actual, 130000); assert.equal(source.budget, 100000)
 await post('generate', { ...scope, fingerprint: preview.fingerprint }, author, 400)
 assert.deepEqual(calls, [])
 const generated = await post('generate', { ...scope, fingerprint: preview.fingerprint, consent: true }, author)
 assert.equal(generated.status, 'draft'); assert.equal(calls.length, 1)
 assert.deepEqual(calls[0], preview.request, 'The network receives exactly the reviewed payload')
 const saved = (await h.get('/api/easel/variance/2026-01', author)).rows.find(r => r.line === cloud.id && r.department === eng.id).explanation
 assert.equal(saved.status, 'draft'); assert.equal(saved.agent, 'Variance commentary')
 assert.deepEqual(saved.citationIds, [source.acceptedRows[0].id]); assert.deepEqual(saved.claims.map(c => c.label), ['evidence', 'hypothesis'])
 const pack = await h.command('pack-create', { month: scope.month }), published = await h.command('pack-publish', { pack: pack.id })
 const frozen = await h.get(`/api/easel/snapshot/${published.snapshot}`)
 assert.equal(frozen.body.variances.find(r => r.line === 'Cloud' && r.department === 'Engineering').explanation, null)
 await post('generate', { ...scope, fingerprint: preview.fingerprint, consent: true }, author, 409)
 assert.equal(calls.length, 1, 'A consumed request cannot be silently retried')
 mode = 'invalid'
 const febScope = { ...scope, month: '2026-02' }, invalidPreview = await post('preview', febScope, author)
 const refused = await post('generate', { ...febScope, fingerprint: invalidPreview.fingerprint, consent: true }, author)
 assert.equal(refused.status, 'refused'); assert.equal(calls.length, 2)
 assert.equal((await h.get('/api/easel/variance/2026-02', author)).rows.find(r => r.line === cloud.id).explanation, null)
 // Fresh settings invalidate an already-shown request; no model call follows.
 const stale = await post('preview', scope, author)
 await post('settings/configure', config)
 await post('generate', { ...scope, fingerprint: stale.fingerprint, consent: true }, author, 409)
 assert.equal(calls.length, 2)
 mode = 'unknown'
 const unknownPreview = await post('preview', scope, author)
 const unknown = await post('generate', { ...scope, fingerprint: unknownPreview.fingerprint, consent: true }, author)
 assert.equal(unknown.status, 'unknown'); assert.equal(calls.length, 3)
 await post('generate', { ...scope, fingerprint: unknownPreview.fingerprint, consent: true }, author, 409)
 assert.equal(calls.length, 3)
 const govern = (op, body = {}, cookie = h.owner, status = 200) => h.send(`/api/easel/agents/settings/${op}`, body, cookie).then(r => { assert.equal(r.status, status, r.text); return r.value })
 await govern('stop', {}, viewer, 403)
 await govern('configure', { monthlyUsd: '1', agents: { commentary: true }, consent: true })
 for (const name of ['approve-budget', 'proposal-promote', 'close-month', 'pack-publish', 'connection-connect', 'pay', 'hire']) {
  const r = await h.send('/api/easel/mcp', { jsonrpc: '2.0', id: 1, method: ['tools', 'call'].join('/'), params: { name, arguments: {} } }, h.owner)
  assert.equal(r.value.error.code, -32602, `${name} is refused to agents`)
 }
 await govern('configure', { monthlyUsd: '0', agents: {}, consent: true })
 const globalBudgetPreview = await post('preview', scope, author)
 await post('generate', { ...scope, fingerprint: globalBudgetPreview.fingerprint, consent: true }, author, 409)
 assert.equal(calls.length, 3, 'Shared monthly budget prevents egress before reservation')
 await govern('configure', { monthlyUsd: '1', agents: { commentary: false }, consent: true })
 await post('preview', scope, author, 409)
 await govern('configure', { monthlyUsd: '1', agents: { commentary: true }, consent: true })
 const reserved = (await h.get('/api/easel/commentary/status')).reservedMicroUsd
 assert.equal(reserved, preview.reserveMicroUsd + invalidPreview.reserveMicroUsd + unknownPreview.reserveMicroUsd)
 await post('settings/configure', { ...config, monthlyUsd: '0.000001' })
 const overBudget = await post('preview', scope, author)
 await post('generate', { ...scope, fingerprint: overBudget.fingerprint, consent: true }, author, 409)
 assert.equal(calls.length, 3)
 await post('settings/configure', config)
 mode = 'held'
 const stoppedPreview = await post('preview', scope, author)
 const atProvider = new Promise(resolve => { entered = resolve })
 const running = post('generate', { ...scope, fingerprint: stoppedPreview.fingerprint, consent: true }, author)
 await atProvider
 await post('settings/stop', {})
 release()
 assert.equal((await running).status, 'refused', 'A stop while the model runs prevents acceptance of its draft')
 assert.deepEqual((await h.get('/api/easel/variance/2026-01', author)).rows.find(r => r.line === cloud.id && r.department === eng.id).explanation, saved)
 await post('preview', scope, author, 409)
 assert.equal(calls.length, 4)
 await post('./settings/resume', {})
 const globalPreview = await post('preview', febScope, author)
 const globalEntered = new Promise(resolve => { entered = resolve })
 const globalRunning = post('generate', { ...febScope, fingerprint: globalPreview.fingerprint, consent: true }, author)
 await globalEntered
 await govern('stop')
 await govern('resume')
 release()
 assert.equal((await globalRunning).status, 'refused', 'A global stop invalidates an in-flight result even after resume')
 assert.equal(calls.length, 5)
 await govern('stop')
 await post('preview', scope, author, 409)
 await govern('resume')
 const globalStatus = await h.get('/api/easel/agents/status')
 assert.equal(globalStatus.reservedMicroUsd, reserved + stoppedPreview.reserveMicroUsd + globalPreview.reserveMicroUsd)
 const events = await h.get('/api/easel/activity')
 assert.ok(events.some(e => e.action === 'commentary-model-intent' && e.actor === 'commentary@example.test' && e.detail.model === config.model && e.detail.reserveMicroUsd > 0))
 assert.ok(events.some(e => e.action === 'commentary-model-outcome' && e.detail.status === 'unknown'))
 assert.ok(!JSON.stringify(events).includes(key)); assert.ok(!JSON.stringify(await h.get('/api/easel/state')).includes(key))
 const archiveService = await createPortability({ db: h.db, policy: easelPolicy }), archiveId = await archiveService.exports.create()
 try {
  while ((await archiveService.exports.advance(archiveId, { maxParts: 16 })).phase === 'building') {}
  const archive = await new Response(await archiveService.exports.download(archiveId)).text()
  assert.ok(!JSON.parse(archive.split('\n')[0]).tables.some(table => table.name === 'e_connection_secrets'))
  assert.ok(!archive.includes(key)); assert.ok(!archive.includes(sealed))
 } finally { await archiveService.exports.abort(archiveId) }
 await h.command('explanation-confirm', scope, author)
 assert.deepEqual(await h.get(`/api/easel/snapshot/${published.snapshot}`), frozen)
 const region = await h.command('dimension', { name: 'Region' })
 const east = await h.command('dimension-member', { dimension: region.id, name: 'East' })
 await h.command('member', { email: 'commentary@example.test', name: 'Scoped writer', role: 'contributor', departments: [eng.id], dimensionMembers: { [region.id]: [east.id] } })
 await post('settings/resume', {})
 await h.get('/api/easel/variance/2026-01', author, 403)
 await post('preview', scope, author, 403)
 assert.equal(calls.length, 5, 'A scoped writer cannot bypass the ordinary variance door by requesting a model draft')
})
