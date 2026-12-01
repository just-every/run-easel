import test from 'node:test'
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { billingGrant } from './billing-fixture.mjs'

const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10)
const months = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`)
const csv = (month, rows) => ({ filename: `gl-${month}.csv`, csv: `Date,Account,Department,Amount\n${rows.map(([account, amount]) => `${month}-28,${account},Sales,${amount}`).join('\n')}\n`, columns: { date: 'Date', account: 'Account', department: 'Department', amount: 'Amount' }, dateFormat: 'YYYY-MM-DD', amountMode: 'debit-positive' })

function churnBillingHistory() {
 const timestamp = date => Date.parse(`${date}T00:00:00Z`) / 1000
 const subscriptions = new Map(), invoices = [], lines = new Map()
 const invoice = (customer, subscription, month, next, cents, ends) => {
  const id = `invoice-${customer}-${subscription}-${month}`
  if (!subscriptions.has(subscription)) subscriptions.set(subscription, {
   id: subscription, customer, currency: 'usd', created: timestamp(`${month}-01`),
   status: ends ? 'canceled' : 'active', ended_at: ends ? timestamp(ends) : null,
  })
  invoices.push({ id, customer, currency: 'usd', created: timestamp(`${month}-01`), status: 'open', total_excluding_tax: cents, total: cents, amount_paid: 0 })
  lines.set(id, [{ id: `line-${id}`, currency: 'usd', amount: cents, subscription, period: { start: timestamp(`${month}-01`), end: timestamp(`${next}-01`) }, price: { id: 'monthly' } }])
 }
 for (const [i, month] of months.slice(0, 8).entries()) {
  const next = months[i + 1]
  // Eight customers stay while two leave and are replaced each month.
  for (let n = 1; n <= 8; n++) invoice(`kept-${n}`, `subscription-kept-${n}`, month, next, n === 1 && i < 2 ? 6000 : 10000)
  // One retained customer drops an add-on in March. Losing a subscription is not losing that customer.
  if (i < 2) invoice('kept-1', 'add-on', month, next, 4000, '2026-03-01')
  for (let n = 1; n <= 2; n++) invoice(`replacement-${i}-${n}`, `subscription-${i}-${n}`, month, next, 10000, `${next}-01`)
 }
 return async request => {
  const url = new URL(request.url)
  assert.equal(url.origin, 'https://api.stripe.com')
  const list = data => Response.json({ data, has_more: false })
  const cutoff = Number(url.searchParams.get('created[lt]'))
  if (url.pathname === '/v1/subscriptions') return list([...subscriptions.values()].filter(s => s.created < cutoff))
  if (url.pathname === '/v1/invoices') return list(cutoff ? invoices.filter(i => i.created < cutoff) : invoices.slice(0, 1))
  if (url.pathname === '/v1/credit_notes') return list([])
  if (url.pathname === '/v1/prices/monthly') return Response.json({ id: 'monthly', type: 'recurring', currency: 'usd', recurring: { usage_type: 'licensed', interval: 'month', interval_count: 1 } })
  const id = url.pathname.split('/')[3]
  if (url.pathname.endsWith('/lines') && lines.has(id)) return list(lines.get(id))
  assert.fail(`Unexpected Stripe read ${url.pathname}`)
 }
}

test('AGENT-004 reviewed customer churn improves kept forecasts and changes the working rate only on promotion', async t => {
 const h = await harness({ now: () => '2026-09-15T12:00:00.000Z', outbound: churnBillingHistory() }); t.after(() => h.close())
 await h.command('workspace', { name: 'Subscription Co', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const department = await h.command('department', { name: 'Sales' })
 const line = await h.command('line', { name: 'Subscription revenue', type: 'revenue' })
 await h.command('account-map', { account: '400', target: line.id })
 await h.command('department-map', { source: 'Sales', department: department.id })
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 const driver = { kind: 'customers', department: department.id, line: line.id, start: '2026-01', startCustomers: '10', newPerMonth: '2', arpa: '100', churnPercent: '0' }
 const reviewed = await h.command('revenue', { ...driver, scenario: budget.id, name: 'Subscriptions' })
 const other = await h.command('revenue', { ...driver, scenario: budget.id, name: 'Unreviewed subscribers', startCustomers: '1', newPerMonth: '0', arpa: '300', churnPercent: '5' })
 const { forecast } = await h.command('approve-budget', { scenario: budget.id, revision: (await h.get(`/api/easel/scenario/${budget.id}`)).scenario.revision })
 await closeMonths(h, forecast, 8, () => [['400', '-1300.00']])
 const scenario = id => h.get(`/api/easel/scenario/${id}`)
 const current = () => scenario(forecast.id)
 const learning = () => h.get(`/api/easel/forecast-learning/${forecast.id}`)
 const measureKey = `customer-churn:${reviewed.originId}`
 const churn = async () => (await learning()).measures.find(m => m.key === measureKey)
 const input = (view, origin = reviewed.originId) => view.inputs.revenue.find(r => r.originId === origin)
 const kept = await Promise.all((await current()).scenario.priorForecasts.map(k => h.get(`/api/easel/snapshot/${k.snapshot}`)))
 const post = async (path, body) => {
  const r = await h.send(`/api/easel/${path}`, body, h.owner)
  assert.equal(r.status, 200, r.text)
  return r.value
 }
 await post('connections/stripe/connect', billingGrant)
 const pull = async (from, to) => {
  const view = await current()
  const explanations = Object.fromEntries(months.map(month => [month, 'Ledger includes $300 from an unrelated subscription driver.']))
  const payload = { scenario: forecast.id, driver: input(view).id, scenarioRevision: view.scenario.revision, from, to, explanations }
  const preview = await post('billing/preview', payload)
  assert.equal(await churn(), undefined, 'preview alone supplies no evidence')
  return post('billing/accept', { ...payload, digest: preview.digest })
 }
 assert.match((await learning()).churn, /review and accept closed months/i)
 await pull('2026-02', '2026-05')
 const short = await churn()
 assert.equal(short.rateBps, 2000)
 assert.equal(short.backtest.keptForecasts, 5, 'unreviewed months cannot add backtests')
 assert.equal(short.suggestion.eligible, false)
 assert.match(short.suggestion.reasons.join(' '), /at least 6 kept forecasts with comparable reviewed billing/)
 await h.command('learning-propose', { scenario: forecast.id, measure: measureKey, evidence: short.evidenceSha }, h.owner, 409)
 await post('billing/undo', { scenario: forecast.id, driver: input(await current()).id, scenarioRevision: (await current()).scenario.revision })
 assert.equal(await churn(), undefined, 'undone billing reviews supply no evidence')
 const accepted = await pull('2026-02', '2026-08')
 assert.deepEqual(accepted.bridge.map(row => [row.openingCustomers, row.churnedCustomers]), Array.from({ length: 7 }, () => [10, 2]))

 const measure = await churn()
 assert.deepEqual((await learning()).measures.map(m => m.key), [measureKey])
 assert.deepEqual([measure.samples, measure.rateBps, measure.suggestion.effectiveFrom], [7, 2000, '2026-09'])
 assert.match(measure.evidence, /14 customer losses across 70 opening customers/)
 assert.equal(measure.backtest.keptForecasts, 8)
 assert.equal(measure.backtest.baselineError, 4060000)
 assert.deepEqual(measure.backtest.forecasts[0], { month: '2026-01', baseline: 700000, revised: 0 })
 assert.deepEqual(measure.backtest.forecasts.at(-1), { month: '2026-08', baseline: 160000, revised: 112000 }, 'the August revision preserves the customer base forecast through July')
 assert.ok(measure.backtest.revisedError < measure.backtest.baselineError)
 assert.equal(measure.backtest.lowerOn, 8)
 assert.equal(measure.suggestion.eligible, true, measure.suggestion.reasons.join(' '))
 const before = await current()
 const propose = { scenario: forecast.id, measure: measureKey, evidence: measure.evidenceSha }
 const contributor = await h.person('sales@example.test', 'contributor', [department.id])
 await h.get(`/api/easel/forecast-learning/${forecast.id}`, contributor, 403)
 await h.command('learning-propose', propose, contributor, 403)
 await h.command('learning-propose', { ...propose, evidence: short.evidenceSha }, h.owner, 409)
 const proposal = await h.command('learning-propose', propose)
 assert.equal(proposal.proposalStatus, 'draft')
 assert.deepEqual(proposal.learning.changes, [{ kind: 'revenue', originId: reviewed.originId, name: 'Subscriptions', field: 'churnBps', from: 0, to: 2000 }])
 assert.match(proposal.request, /20\.00%.*Backtest on 8 kept forecasts.*monthly recurring revenue error/)
 const draft = await scenario(proposal.id)
 assert.equal(input(draft).churnBps, 2000)
 assert.equal(input(draft, other.originId).churnBps, 500)
 const september = view => view.calculation.cells.find(c => c.line === line.id && c.month === '2026-09').sources.find(s => s.id === reviewed.originId).amount
 assert.deepEqual([september(before), september(draft)], [120000, 100000])
 assert.deepEqual(await current(), before)
 const submitted = await h.command('proposal-submit', { id: proposal.id, revision: draft.scenario.revision })
 assert.deepEqual(await current(), before)
 await h.command('proposal-promote', { id: proposal.id, revision: submitted.revision }, contributor, 403)
 await h.command('proposal-promote', { id: proposal.id, revision: submitted.revision })
 const promoted = await current()
 assert.equal(input(promoted).churnBps, 2000)
 assert.equal(september(promoted), 100000)
 assert.deepEqual(promoted.calculation.cells.filter(c => c.basis === 'actual'), before.calculation.cells.filter(c => c.basis === 'actual'))
 for (const snapshot of kept) assert.deepEqual(await h.get(`/api/easel/snapshot/${snapshot.id}`), snapshot)
 assert.equal((await churn()).suggestion.eligible, false, 'the working forecast already uses the learned rate')
})

test('AGENT-004 deals that close 34 days late produce a backtested slippage proposal that changes nothing until finance promotes it', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Slippage Co', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const sales = await h.command('department', { name: 'Sales' })
 const revenue = await h.command('line', { name: 'Contract revenue', type: 'revenue' })
 const software = await h.command('line', { name: 'Software', type: 'operating-expense' })
 await h.command('account-map', { account: '400', target: revenue.id })
 await h.command('account-map', { account: '461', target: software.id })
 await h.command('department-map', { source: 'Sales', department: sales.id })
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 const contract = (month, startDate, scenario = budget.id, extra = {}) => ({ scenario, name: `Deal ${month}`, kind: 'contract', line: revenue.id, department: sales.id, start: startDate.slice(0, 7), startDate, termMonths: '12', contractValue: '12000', billingCadence: 'monthly', dsoDays: '0', ...extra })
 const planned = months.slice(0, 11).map(m => `${m}-10`)
 for (const [i, d] of planned.entries()) await h.command('revenue', contract(months[i], d))
 await h.command('expense', { scenario: budget.id, name: 'Tools', kind: 'recurring', department: sales.id, line: software.id, start: '2026-01', amount: '100' })
 // A one-off planned in March that really lands in April: a timing difference.
 await h.command('expense', { scenario: budget.id, name: 'Conference deposit', kind: 'one-off', department: sales.id, line: software.id, start: '2026-03', amount: '5000' })
 const { forecast } = await h.command('approve-budget', { scenario: budget.id, revision: (await h.get(`/api/easel/scenario/${budget.id}`)).scenario.revision })

 // Reality: the same contracts all started 34 days after the forecast expected.
 const reality = await h.command('branch', { from: forecast.id, name: 'What actually happened' })
 for (const r of (await h.get(`/api/easel/scenario/${reality.id}`)).inputs.revenue) { const startDate = addDays(r.startDate, 34); await h.command('revenue', contract(r.name, startDate, reality.id, { id: r.id, name: r.name })) }
 const actualRevenue = (await h.get(`/api/easel/scenario/${reality.id}`)).calculation.lineTotals[revenue.id]

 for (const month of months.slice(0, 8)) {
  const rows = [['461', month === '2026-04' ? '5100.00' : '100.00']]
  if (actualRevenue[month]) rows.push(['400', `-${(actualRevenue[month] / 100).toFixed(2)}`])
  const body = csv(month, rows), preview = await h.kit('actuals', 'preview', body)
  await h.kit('actuals', 'commit', { ...body, fingerprint: preview.fingerprint })
  await h.command('close-month', { scenario: forecast.id, month })
 }
 const learn = () => h.get(`/api/easel/forecast-learning/${forecast.id}`)
 const before = await learn()
 assert.equal(before.kept.length, 8)
 assert.deepEqual(before.measures, [], 'without deal history there is nothing measured')
 assert.ok(before.decomposition.length > 0)
 for (const k of before.kept) assert.equal(k.timing + k.driver + k.permanent, k.gross, `error split is exact for ${k.month}`)
 assert.deepEqual(before.kept.slice(0, 3).map(k => k.timing), [1000000, 1000000, 1000000], 'the deposit that moved from March to April nets to zero inside each window: timing, not permanent')
 assert.equal(before.kept[3].timing, 0)

 // Deal history: expected against actual close, averaging 34 days late.
 const slips = [30, 38, 34, 34, 34, 30, 38, 34, 34, 34, 34]
 await h.command('deal-outcomes-save', { rows: slips.map((d, i) => ({ deal: `synthetic-easel-${i + 1}`, name: `Deal ${months[i]}`, plannedClose: planned[i], actualClose: addDays(planned[i], d) })) })
 const analysis = await learn()
 const close = analysis.measures.find(m => m.key === 'close-slippage')
 assert.equal(close.samples, 11); assert.equal(close.meanDays, 34)
 assert.equal(close.backtest.keptForecasts, 8)
 assert.ok(close.backtest.revisedError < close.backtest.baselineError, 'lower error on past kept forecasts')
 assert.equal(close.backtest.worseOn, 0)
 assert.equal(close.suggestion.eligible, true, close.suggestion.reasons.join(';'))
 assert.ok(analysis.kept.some(k => k.driver > 0), 'part of the error is attributed to the measured driver')
 for (const k of analysis.kept) assert.equal(k.timing + k.driver + k.permanent, k.gross)

 // Only finance reads, proposes or records history.
 const viewer = await h.person('board@example.test', 'viewer')
 const contributor = await h.person('sales@example.test', 'contributor', [sales.id])
 for (const cookie of [viewer, contributor]) {
  await h.get(`/api/easel/forecast-learning/${forecast.id}`, cookie, 403)
  await h.command('deal-outcomes-save', { rows: [{ deal: 'x', name: 'x', plannedClose: '2026-01-01', actualClose: '2026-01-02' }] }, cookie, 403)
  await h.command('learning-propose', { scenario: forecast.id, measure: 'close-slippage', evidence: close.evidenceSha }, cookie, 403)
 }
 await h.command('deal-outcomes-save', { rows: [{ deal: 'bad', name: 'Bad', plannedClose: '2026-02-30', actualClose: '2026-03-01' }] }, h.owner, 400)

 // The agent proposes; nothing changes.
 const forecastBefore = await h.get(`/api/easel/scenario/${forecast.id}`)
 const keptBefore = await Promise.all(forecastBefore.scenario.priorForecasts.map(p => h.get(`/api/easel/snapshot/${p.snapshot}`)))
 await h.command('learning-propose', { scenario: forecast.id, measure: 'close-slippage', evidence: 'stale' }, h.owner, 409)
 const proposal = await h.command('learning-propose', { scenario: forecast.id, measure: 'close-slippage', evidence: close.evidenceSha })
 assert.equal(proposal.kind, 'proposal'); assert.equal(proposal.proposalStatus, 'draft')
 assert.equal(proposal.learning.days, 34)
 assert.equal(proposal.learning.changes.length, 3, 'only contracts that had not started by September move')
 assert.match(proposal.request, /34 days.*Backtest on 8 kept forecasts/)
 assert.deepEqual(await h.get(`/api/easel/scenario/${forecast.id}`), forecastBefore)
 for (const sn of keptBefore) assert.deepEqual(await h.get(`/api/easel/snapshot/${sn.id}`), sn)
 const draft = await h.get(`/api/easel/scenario/${proposal.id}`)
 const moved = Object.fromEntries(draft.inputs.revenue.map(r => [r.name, r.startDate]))
 assert.deepEqual([moved['Deal 2026-08'], moved['Deal 2026-09'], moved['Deal 2026-11']], ['2026-08-10', '2026-10-14', '2026-12-14'], 'started deals keep their dates; open ones move 34 days')
 assert.deepEqual((await h.get('/api/easel/deal-history')).deals.length, 11)

 // Finance promotes the exact reviewed revision through the ordinary doors.
 const submitted = await h.command('proposal-submit', { id: proposal.id, summary: 'Learned from deal history' })
 await h.command('proposal-promote', { id: proposal.id, revision: submitted.revision })
 const after = await h.get(`/api/easel/scenario/${forecast.id}`)
 assert.notDeepEqual(after.calculation.lineTotals, forecastBefore.calculation.lineTotals)
 assert.equal(after.inputs.revenue.find(r => r.name === 'Deal 2026-09').startDate, '2026-10-14')
 for (const sn of keptBefore) assert.deepEqual(await h.get(`/api/easel/snapshot/${sn.id}`), sn, 'kept forecasts stay reproducible after promotion')
})

const GL = (month, rows) => csv(month, rows)
async function closeMonths(h, forecast, count, rowsFor) {
 for (const month of months.slice(0, count)) {
  const body = GL(month, rowsFor(month).filter(([, amount]) => Number(amount) !== 0)), preview = await h.kit('actuals', 'preview', body)
  await h.kit('actuals', 'commit', { ...body, fingerprint: preview.fingerprint })
  await h.command('close-month', { scenario: forecast.id, month })
 }
}

test('AGENT-004 hire start slippage from accepted roster history and collection lag from paid invoices are backtested and proposed through the same doors', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Lag Co', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const eng = await h.command('department', { name: 'Sales' })
 const payroll = await h.command('line', { name: 'Payroll', type: 'operating-expense', payroll: true })
 const revenue = await h.command('line', { name: 'Contract revenue', type: 'revenue' })
 const software = await h.command('line', { name: 'Software', type: 'operating-expense' })
 for (const [account, target] of [['477', payroll.id], ['400', revenue.id], ['461', software.id]]) await h.command('account-map', { account, target })
 await h.command('department-map', { source: 'Sales', department: eng.id })
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 const hires = []
 for (const [i, month] of months.slice(0, 10).entries()) hires.push(await h.command('position', { scenario: budget.id, title: `Hire ${i + 1}`, department: eng.id, line: payroll.id, start: month, plannedStartDate: `${month}-05`, annualSalary: '120000', onCostPercent: '0' }))
 const contracts = []
 for (const [i, month] of months.slice(0, 9).entries()) contracts.push(await h.command('revenue', { scenario: budget.id, name: `Contract ${i + 1}`, kind: 'contract', line: revenue.id, department: eng.id, start: month, startDate: `${month}-10`, termMonths: '12', contractValue: '12000', billingCadence: 'monthly', dsoDays: '0' }))
 await h.command('expense', { scenario: budget.id, name: 'Tools', kind: 'recurring', department: eng.id, line: software.id, start: '2026-01', amount: '100' })
 const { forecast } = await h.command('approve-budget', { scenario: budget.id, revision: (await h.get(`/api/easel/scenario/${budget.id}`)).scenario.revision })

 // Reality: every hire starts 40 days after the plan.
 const reality = await h.command('branch', { from: forecast.id, name: 'What actually happened' })
 for (const p of (await h.get(`/api/easel/scenario/${reality.id}`)).inputs.position) { const plannedStartDate = addDays(p.plannedStartDate, 40); await h.command('position', { scenario: reality.id, id: p.id, title: p.title, department: eng.id, line: payroll.id, start: plannedStartDate.slice(0, 7), plannedStartDate, annualSalary: '120000', onCostPercent: '0' }) }
 const actual = (await h.get(`/api/easel/scenario/${reality.id}`)).calculation.lineTotals
 const origins = Object.fromEntries((await h.get(`/api/easel/scenario/${forecast.id}`)).inputs.position.map(p => [p.title, p.originId]))
 const header = 'Employee ID,Name,Department,Title,Employment Type,Salary,Start,Termination\n'
 const staff = [1, 2, 3, 4].map(i => [`E${i}`, `Hire ${i}`, addDays(`${months[i - 1]}-05`, 40)])
 const roster = { scenario: forecast.id, kind: 'roster', provider: 'Justworks', asOf: '2026-05-31', filename: 'roster.csv', positionMap: Object.fromEntries(staff.map(([id, title]) => [id, origins[title]])), csv: header + staff.map(([id, title, start]) => `${id},Synthetic ${id},Sales,${title},W-2,120000,${start},`).join('\n') + '\n' }
 const rosterPreview = await h.kit('payroll', 'preview', roster)
 await h.kit('payroll', 'commit', { ...roster, fingerprint: rosterPreview.fingerprint })

 // Paid invoices: each monthly invoice was paid 20 days after its date although plans assume DSO 0.
 const deals = []
 for (const [i, c] of contracts.slice(0, 6).entries()) for (let j = 0; j < 12; j++) {
  const invoice = `${new Date(Date.UTC(2026, i + j, 10)).toISOString().slice(0, 10)}`
  deals.push({ deal: `synthetic-easel-${i + 1}-${j + 1}`, name: `Invoice ${i + 1}.${j + 1}`, plannedClose: `${months[i]}-10`, actualClose: `${months[i]}-10`, contract: c.originId, invoiceDate: invoice, paidDate: addDays(invoice, 20), amount: '1000' })
 }
 await h.command('deal-outcomes-save', { rows: deals })
 const planRevenue = (await h.get(`/api/easel/scenario/${forecast.id}`)).calculation.lineTotals[revenue.id]
 await closeMonths(h, forecast, 8, month => [['461', '100.00'], ['477', ((actual[payroll.id][month] ?? 0) / 100).toFixed(2)], ['400', `-${((planRevenue[month] ?? 0) / 100).toFixed(2)}`]])
 const learn = await h.get(`/api/easel/forecast-learning/${forecast.id}`)
 const hire = learn.measures.find(m => m.key === 'hire-slippage'), lag = learn.measures.find(m => m.key === 'collection-lag')
 assert.deepEqual([hire.samples, hire.meanDays], [4, 40])
 assert.ok(hire.backtest.revisedError < hire.backtest.baselineError); assert.equal(hire.backtest.worseOn, 0); assert.equal(hire.suggestion.eligible, true, hire.suggestion.reasons.join(';'))
 assert.deepEqual([lag.samples, lag.meanDays], [72, 20])
 assert.ok(lag.backtest.revisedError < lag.backtest.baselineError); assert.equal(lag.backtest.worseOn, 0); assert.equal(lag.suggestion.eligible, true, lag.suggestion.reasons.join(';'))
 assert.equal(learn.measures.find(m => m.key === 'close-slippage').meanDays, 0, 'deals that closed on time measure zero days')
 assert.equal(learn.measures.find(m => m.key === 'close-slippage').suggestion.eligible, false)

 // Hire slippage needs pay detail: a finance analyst without it sees neither the measure nor payroll error rows.
 const analyst = await h.person('analyst@example.test', 'finance', [], false)
 const safe = await h.get(`/api/easel/forecast-learning/${forecast.id}`, analyst)
 assert.deepEqual(safe.measures.map(m => m.key), ['close-slippage', 'collection-lag'])
 assert.ok(!safe.decomposition.some(r => r.line === payroll.id)); assert.doesNotMatch(JSON.stringify(safe), /Synthetic E|Hire [0-9]/)
 await h.command('learning-propose', { scenario: forecast.id, measure: 'hire-slippage', evidence: hire.evidenceSha }, analyst, 409)

 const before = await h.get(`/api/easel/scenario/${forecast.id}`)
 const hirePlan = await h.command('learning-propose', { scenario: forecast.id, measure: 'hire-slippage', evidence: hire.evidenceSha })
 const lagPlan = await h.command('learning-propose', { scenario: forecast.id, measure: 'collection-lag', evidence: lag.evidenceSha })
 assert.deepEqual(hirePlan.learning.changes.map(c => [c.name, c.from, c.to]).sort(), [['Hire 10', '2026-10', '2026-11'], ['Hire 9', '2026-09', '2026-10']])
 assert.deepEqual(lagPlan.learning.changes.map(c => [c.name, c.from, c.to]), [['Contract 9', 0, 20]])
 assert.deepEqual(await h.get(`/api/easel/scenario/${forecast.id}`), before)
})

test('Owner questions preserve sourced answers, recalculate reviewed proposals, and escalate unanswered inputs without inventing an answer', async t => {
 let now = '2026-11-01T12:00:00.000Z'
 const slack = []
 const h = await harness({ now: () => now, bindings: { SLACK_WEBHOOK_URL: 'https://chat.example.test/synthetic-easel-1' }, outbound: async request => { slack.push(await request.json()); return new Response('ok') } }); t.after(() => h.close())
 const cmd = (op, body, cookie, status) => h.command(op, body, cookie, status)
 await cmd('workspace', { name: 'Owner assumptions', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01', horizon: 24 })
 const sales = await cmd('department', { name: 'Sales' })
 const line = await cmd('line', { name: 'Service contracts', type: 'revenue' })
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 await cmd('scenario-cash', { scenario: budget.id, basis: 'estimate', opening: '100000', collectionLag: 0, paymentLag: 0 })
 const contract = await cmd('revenue', { scenario: budget.id, name: 'Acme service agreement', kind: 'contract', line: line.id, department: sales.id, start: '2026-12', startDate: '2026-12-15', termMonths: 12, contractValue: '120000', billingCadence: 'monthly', dsoDays: 0 })
 const forecast = (await cmd('approve-budget', { scenario: budget.id, revision: (await h.get(`/api/easel/scenario/${budget.id}`)).scenario.revision })).forecast
 const owner = await h.person('sales@example.test', 'contributor', [sales.id]), other = await h.person('other@example.test', 'contributor', [sales.id]), board = await h.person('board@example.test', 'viewer')
 const questions = cookie => h.get('/api/easel/owner-questions', cookie)
 await cmd('owner-question-settings', { enabled: true }, owner, 403)
 await cmd('owner-question-settings', { enabled: true })
 const ask = (originId, extra = {}) => cmd('owner-question-ask', { scenario: forecast.id, scenarioRevision: forecast.revision, kind: 'revenue', originId, field: 'startDate', owner: 'sales@example.test', source: 'Finance reviewed contract synthetic-easel-1; Sales owns delivery date', question: 'Can Acme service begin on 15 December? Yes, No or a new date.', dueAt: '2026-11-03T12:00:00.000Z', ...extra })
 await h.send('/api/easel/notifications/preference', { mode: 'chat', channel: 'slack' }, owner).then(r => assert.equal(r.status, 200, JSON.stringify(r.value)))
 let q = await ask(contract.originId)
 assert.equal(slack.length, 1)
 assert.match(slack[0].text, /You have an Easel notification/)
 assert.doesNotMatch(JSON.stringify(slack), /Acme|December|120000|Sales owns/, 'shared Slack retains the approved generic notice boundary')
 assert.equal((await questions(owner)).questions.length, 1)
 assert.equal((await questions(other)).questions.length, 0)
 assert.equal((await questions(board)).questions.length, 0)
 await cmd('owner-question-answer', { id: q.id, revision: q.revision, choice: 'new-date', date: '2027-01-15', owner: 'sales@example.test' }, other, 404)
 await cmd('owner-question-answer', { id: q.id, revision: q.revision + 1, choice: 'yes' }, owner, 409)
 q = await cmd('owner-question-answer', { id: q.id, revision: q.revision, choice: 'new-date', date: '2027-01-15' }, owner)
 assert.deepEqual([q.answer.by, q.answer.at, q.answer.date, q.answer.source], ['sales@example.test', now, '2027-01-15', q.source])
 const original = await h.get(`/api/easel/scenario/${forecast.id}`)
 await cmd('owner-question-propose', { id: q.id, revision: q.revision }, owner, 403)
 const p = await cmd('owner-question-propose', { id: q.id, revision: q.revision })
 const proposal = await h.get(`/api/easel/scenario/${p.id}`)
 assert.equal(proposal.inputs.revenue[0].startDate, '2027-01-15')
 assert.equal(proposal.inputs.revenue[0].ownerAssumption.question, q.id)
 assert.equal(proposal.calculation.profit.find(r => r.month === '2026-12').revenue, 0)
 assert.ok(original.calculation.profit.find(r => r.month === '2026-12').revenue > 0)
 assert.deepEqual((await h.get(`/api/easel/scenario/${forecast.id}`)).calculation, original.calculation)
 await cmd('proposal-submit', { id: p.id, revision: proposal.scenario.revision })
 const reviewed = (await h.get(`/api/easel/scenario/${p.id}`)).scenario
 await cmd('proposal-promote', { id: p.id, revision: reviewed.revision })
 assert.equal((await h.get(`/api/easel/scenario/${forecast.id}`)).inputs.revenue[0].startDate, '2027-01-15')
 // A second unanswered question escalates once, preserving both source and forecast.
 const current = await h.get(`/api/easel/scenario/${forecast.id}`)
 const pending = await ask(contract.originId, { scenarioRevision: current.scenario.revision })
 const before = current.calculation
 now = '2026-11-04T12:00:00.000Z'
 await (await h.mf.getWorker()).scheduled({ cron: '*/15 * * * *' })
 const escalated = (await questions()).questions.find(row => row.id === pending.id)
 assert.ok(escalated.escalatedAt); assert.equal(escalated.answer, undefined)
 assert.equal(h.messages.filter(m => m.subject.startsWith('Unanswered owner assumption:')).length, 1)
 await (await h.mf.getWorker()).scheduled({ cron: '*/15 * * * *' })
 assert.equal(h.messages.filter(m => m.subject.startsWith('Unanswered owner assumption:')).length, 1)
 assert.deepEqual((await h.get(`/api/easel/scenario/${forecast.id}`)).calculation, before)
 await cmd('owner-question-override', { id: escalated.id, revision: escalated.revision, choice: 'no' }, h.owner, 400)
 const overridden = await cmd('owner-question-override', { id: escalated.id, revision: escalated.revision, choice: 'no', note: 'Finance confirmed the customer cannot commit; keep the existing forecast until separately reviewed.' })
 assert.equal(overridden.answer.override, true); assert.equal(overridden.answer.date, null)
 await cmd('owner-question-propose', { id: overridden.id, revision: overridden.revision }, h.owner, 400)
 await cmd('owner-question-settings', { enabled: false })
 await cmd('owner-question-answer', { id: overridden.id, revision: overridden.revision, choice: 'yes' }, owner, 409)
 assert.deepEqual((await h.get(`/api/easel/scenario/${forecast.id}`)).calculation, before)
})
