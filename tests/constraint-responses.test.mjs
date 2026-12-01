import test from 'node:test'
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { restoreModelRecords } from './restore-flow.mjs'

test('AGENT-001 AGENT-002 a promoted change that breaks the cash floor opens one decision item that cites its causes, and the agent offers three recalculated responses from adjustable levers only', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Constraint Co', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const sales = await h.command('department', { name: 'Sales' })
 const revenue = await h.command('line', { name: 'Consulting', type: 'revenue' })
 const payroll = await h.command('line', { name: 'Salaries', type: 'operating-expense', payroll: true })
 const software = await h.command('line', { name: 'Software', type: 'operating-expense' })
 const marketing = await h.command('line', { name: 'Marketing', type: 'operating-expense' })
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 await h.command('scenario-cash', { scenario: budget.id, basis: 'estimate', opening: '200000', collectionLag: 0, paymentLag: 0 })
 await h.command('revenue', { scenario: budget.id, name: 'Consulting', kind: 'volume', department: sales.id, line: revenue.id, start: '2026-01', startVolume: '10', rate: '5000', growthPercent: '0', collectionLag: 0 })
 const recurring = (name, line, amount) => h.command('expense', { scenario: budget.id, name, kind: 'recurring', department: sales.id, line: line.id, start: '2026-01', amount })
 const sw = await recurring('Software', software, '10000'), mk = await recurring('Marketing', marketing, '10000')
 const conference = await h.command('expense', { scenario: budget.id, name: 'Conference', kind: 'one-off', department: sales.id, line: marketing.id, start: '2026-06', amount: '30000' })
 const hire = (title, start) => h.command('position', { scenario: budget.id, title, holder: `Private ${title}`, department: sales.id, line: payroll.id, start, annualSalary: '240000', onCostPercent: '0' })
 const [a, b, c] = [await hire('Account executive A', '2026-05'), await hire('Account executive B', '2026-06'), await hire('Account executive C', '2026-07')]
 const { forecast } = await h.command('approve-budget', { scenario: budget.id, revision: (await h.get(`/api/easel/scenario/${budget.id}`)).scenario.revision })
 await h.command('cash-constraints', { floor: '100000', runwayMinimum: '0' })
 const items = () => h.get('/api/easel/constraints')
 assert.deepEqual((await items()).items, [], 'the approved plan keeps cash above the agreed floor')
 const planner = await h.person('sales@example.test', 'contributor', [sales.id]), board = await h.person('board@example.test', 'viewer')
 for (const cookie of [planner, board]) { await h.get('/api/easel/constraints', cookie, 403); await h.command('lever-save', { kind: 'spend-cut', scenario: forecast.id, origin: sw.originId, max: 50 }, cookie, 403) }

 // A promoted proposal brings all three hires two months earlier: the floor breaks in September.
 const proposal = await h.command('proposal-create', { from: forecast.id, name: 'Hire earlier', request: 'Start the three account executives in March, April and May' })
 for (const [row, start] of (await h.get(`/api/easel/scenario/${proposal.id}`)).inputs.position.map((p, i) => [p, ['2026-03', '2026-04', '2026-05'][['Account executive A', 'Account executive B', 'Account executive C'].indexOf(p.title)]])) await h.command('position', { scenario: proposal.id, id: row.id, title: row.title, holder: row.holder, department: sales.id, line: payroll.id, start, annualSalary: '240000', onCostPercent: '0' })
 const submitted = await h.command('proposal-submit', { id: proposal.id })
 await h.command('proposal-promote', { id: proposal.id, revision: submitted.revision })
 const opened = (await items()).items
 assert.deepEqual(opened.map(i => i.constraint).sort(), ['cash-floor', 'runway'], 'cash exhausted in December also breaks the zero-month runway minimum')
 const item = opened.find(i => i.constraint === 'cash-floor')
 assert.deepEqual([item.constraint, item.status, item.month, item.breach.gapCents, item.forecastRevision], ['cash-floor', 'open', '2026-09', 11000000, (await h.get(`/api/easel/scenario/${forecast.id}`)).scenario.revision])
 assert.equal(item.causes.reference, 'the approved budget')
 assert.deepEqual(item.causes.changes.map(x => [x.name, x.fields.find(f => f.field === 'start').from, x.fields.find(f => f.field === 'start').to]).sort(), [['Account executive A', '2026-05', '2026-03'], ['Account executive B', '2026-06', '2026-04'], ['Account executive C', '2026-07', '2026-05']])
 const noPay = await h.person('finance-no-pay@example.test', 'finance', [], false)
 assert.doesNotMatch(JSON.stringify((await h.get('/api/easel/constraints', noPay)).items), /Account executive [ABC]|Private Account/)
 assert.ok(h.messages.some(m => /Decision needed/.test(m.subject)), 'the owner who agreed the floor is told')
 const revision = (await h.get(`/api/easel/scenario/${forecast.id}`)).scenario.revision
 await h.command('constraint-check', {})
 assert.equal((await h.get(`/api/easel/scenario/${forecast.id}`)).scenario.revision, revision, 'the agent changes nothing in the plan')
 assert.equal((await items()).items.length, 2, 'one item per breached constraint, however often it is checked')

 // Responses come only from levers finance marked adjustable.
 await h.command('constraint-respond', { item: item.id, revision }, h.owner, 409)
 await h.command('lever-save', { kind: 'spend-cut', scenario: forecast.id, origin: sw.originId, max: 50 })
 await h.command('lever-save', { kind: 'spend-cut', scenario: forecast.id, origin: mk.originId, max: 50 })
 for (const row of [a, b]) await h.command('lever-save', { kind: 'hire-start', scenario: forecast.id, origin: row.originId, max: 8 })
 await h.command('lever-save', { kind: 'hire-start', scenario: forecast.id, origin: sw.originId, max: 3 }, h.owner, 404)
 await h.command('constraint-respond', { item: item.id, revision: revision - 1 }, h.owner, 409)
 const before = await h.get(`/api/easel/scenario/${forecast.id}`)
 const answered = await h.command('constraint-respond', { item: item.id, revision })
 assert.ok(answered.responses.length >= 3 && answered.responses.length <= 5, `${answered.responses.length} responses`)
 assert.deepEqual(await h.get(`/api/easel/scenario/${forecast.id}`), before, 'responses are draft proposals; the forecast is untouched')
 const startOf = (view, origin) => view.inputs.position.find(p => p.originId === origin).start
 for (const r of answered.responses) {
  const view = await h.get(`/api/easel/scenario/${r.proposal}`)
  assert.equal(view.scenario.kind, 'proposal'); assert.equal(view.scenario.proposalStatus, 'draft'); assert.equal(view.scenario.branchedFrom.revision, revision)
  assert.ok(view.calculation.cash.every(m => m.closing >= 10000000), `every month stays at or above the $100,000 floor: ${r.name}`)
  assert.equal(r.restores, true); assert.ok(r.newLowestCash.closingCents >= 10000000)
  assert.equal(startOf(view, c.originId), '2026-05', 'a lever that is not adjustable is never touched')
  assert.equal(view.inputs.expense.find(e => e.originId === conference.originId).amountCents, 3000000)
  assert.ok(r.changes.length >= 1 && r.cost.revenueForgoneCents !== undefined)
 }
 assert.ok(answered.responses.some(r => r.changes.length === 1), 'the least change is a single lever')
 assert.ok(answered.responses.some(r => r.changes.length === 2), 'and combinations appear when no single lever is enough')
 await h.command('constraint-respond', { item: item.id, revision }, h.owner, 409)

 // The owner picks one; finance promotes that exact revision through the ordinary doors.
 const chosen = answered.responses[0], pick = await h.get(`/api/easel/scenario/${chosen.proposal}`)
 const ready = await h.command('proposal-submit', { id: chosen.proposal })
 await h.command('proposal-promote', { id: chosen.proposal, revision: ready.revision })
 assert.deepEqual((await items()).items.map(i => i.status), ['cleared', 'cleared'])
 const after = await h.get(`/api/easel/scenario/${forecast.id}`)
 assert.ok(after.calculation.cash.every(m => m.closing >= 10000000))
 const other = answered.responses[1]; await h.command('proposal-submit', { id: other.proposal }); await h.command('proposal-promote', { id: other.proposal, revision: 2 }, h.owner, 409)
 void pick

 // Rejecting every response needs a reason and closes the drafts.
 await h.command('cash-constraints', { floor: '300000', runwayMinimum: '0' })
 const second = (await items()).items.find(i => i.status === 'open' && i.constraint === 'cash-floor')
 assert.ok(second, 'a stricter floor opens a new item')
 const revision2 = (await h.get(`/api/easel/scenario/${forecast.id}`)).scenario.revision
 const levers = (await items()).levers
 assert.ok(levers.length >= 3)
 await h.command('constraint-reject', { item: second.id, reason: '' }, h.owner, 400)
 await h.command('constraint-respond', { item: second.id, revision: revision2 }, h.owner, 409).catch(() => {})
 const rejected = await h.command('constraint-reject', { item: second.id, reason: 'The board will raise money instead.' })
 assert.equal(rejected.status, 'rejected')
})


test('AGENT-002 Review offers a 7% spending cut or one day faster collection, and finance promotes the chosen revision', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'January studio', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const department = await h.command('department', { name: 'Operations' })
 const costs = await h.command('line', { name: 'Events', type: 'operating-expense' })
 const fees = await h.command('line', { name: 'Fees', type: 'revenue' })
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 const read = id => h.get(`/api/easel/scenario/${id}`)
 await h.command('scenario-cash', { scenario: budget.id, basis: 'estimate', opening: '1000', collectionLag: 0, paymentLag: 0 })
 const bill = await h.command('expense', { scenario: budget.id, name: 'January event', kind: 'one-off', department: department.id, line: costs.id, start: '2026-01', amount: '1000' })
 const invoice = await h.command('revenue', { scenario: budget.id, name: 'Service fee', kind: 'contract', department: department.id, line: fees.id, start: '2026-01', startDate: '2026-01-01', termMonths: '1', billingCadence: 'annual', contractValue: '70', dsoDays: '31' })
 const { forecast } = await h.command('approve-budget', { scenario: budget.id, revision: (await read(budget.id)).scenario.revision })
 await h.command('cash-constraints', { floor: '70', runwayMinimum: '0' })
 const before = await read(forecast.id)
 assert.equal(before.calculation.cash[0].closing, 0)
 assert.equal(before.calculation.contracts.invoices[0].collectionDate, '2026-02-01')
 const reviewItem = async () => (await h.get('/api/easel/constraints')).items.find(i => i.constraint === 'cash-floor')
 const search = { item: (await reviewItem()).id, revision: before.scenario.revision }

 const spend = { scenario: forecast.id, kind: 'spend-cut', origin: bill.originId }
 await h.command('lever-save', { ...spend, max: 6 })
 const refused = await h.command('constraint-respond', search, h.owner, 409)
 assert.match(refused.error, /No combination/, 'a 6% cut leaves only $60 at January close')
 const spendLever = await h.command('lever-save', { ...spend, max: 20 })
 const daysLever = await h.command('lever-save', { scenario: forecast.id, kind: 'collection-days', origin: invoice.originId, max: 10 })
 await h.command('constraint-respond', search)
 const { responses } = await reviewItem()
 assert.equal(responses.length, 2)
 const cut = responses.find(r => r.levers[0].lever === spendLever.id)
 const collect = responses.find(r => r.levers[0].lever === daysLever.id)
 assert.deepEqual(cut.levers, [{ lever: spendLever.id, level: 7, unit: 'percent' }])
 assert.deepEqual(cut.changes, ['January event: cut 7%'])
 assert.deepEqual(collect.levers, [{ lever: daysLever.id, level: 1, unit: 'days' }])
 assert.deepEqual(collect.changes, ['Service fee: collect 1 day sooner'])

 const draft = await read(cut.proposal)
 assert.equal(draft.scenario.proposalStatus, 'draft')
 assert.equal(draft.scenario.branchedFrom.revision, search.revision)
 assert.equal(draft.inputs.expense[0].amountCents, 93000)
 assert.equal(draft.calculation.cash[0].closing, 7000)
 const earlier = await read(collect.proposal)
 assert.equal(earlier.calculation.contracts.invoices[0].collectionDate, '2026-01-31')
 assert.equal(earlier.calculation.cash[0].closing, 7000)
 assert.deepEqual(await read(forecast.id), before)
 const ready = await h.command('proposal-submit', { id: cut.proposal })
 assert.deepEqual(await read(forecast.id), before)
 await h.command('proposal-promote', { id: cut.proposal, revision: ready.revision })
 const after = await read(forecast.id)
 assert.deepEqual(after.calculation.cash, draft.calculation.cash)
 assert.equal(after.inputs.expense[0].amountCents, 93000)
 assert.equal(after.calculation.contracts.invoices[0].collectionDate, '2026-02-01')
 assert.equal((await reviewItem()).status, 'cleared')
})

test('AGENT-002 finance gets the smallest feasible credit draw with its interest, and only promotion changes the forecast', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Credit response studio', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const department = await h.command('department', { name: 'Operations' })
 const expense = await h.command('line', { name: 'Operating costs', type: 'operating-expense' })
 const interest = await h.command('line', { name: 'Interest', type: 'operating-expense' })
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 const read = id => h.get(`/api/easel/scenario/${id}`)
 await h.command('scenario-cash', { scenario: budget.id, basis: 'estimate', opening: '100000', collectionLag: 0, paymentLag: 0 })
 await h.command('expense', { scenario: budget.id, name: 'Summer vendor bill', department: department.id, line: expense.id, kind: 'one-off', start: '2026-06', amount: '100000' })
 const debt = { scenario: budget.id, name: 'Operations revolver', debtKind: 'credit', department: department.id, line: interest.id, start: '2026-01', maturity: '2027-01', limit: '175000', annualRate: '12', draws: { '2026-01': '25000', '2026-08': '50000' } }
 const facility = await h.command('debt', debt)
 const other = await h.command('debt', { ...debt, name: 'Unmarked standby facility', draws: {} })
 const { forecast } = await h.command('approve-budget', { scenario: budget.id, revision: (await read(budget.id)).scenario.revision })
 await h.command('cash-constraints', { floor: '100000', runwayMinimum: '0' })
 const before = await read(forecast.id)
 const item = (await h.get('/api/easel/constraints')).items.find(i => i.constraint === 'cash-floor')
 assert.equal(item.breach.month, '2026-06')
 const search = { item: item.id, revision: before.scenario.revision }
 const mark = { kind: 'credit-draw', scenario: forecast.id, origin: facility.originId, increment: '50000', cap: '75000' }
 const viewer = await h.person('board@example.test', 'viewer')
 await h.command('lever-save', mark, viewer, 403)
 await h.get('/api/easel/constraints', viewer, 403)
 await h.command('lever-save', { ...mark, increment: '0' }, h.owner, 400)
 await h.command('lever-save', { ...mark, cap: '49999.99' }, h.owner, 400)
 await h.command('constraint-respond', search, h.owner, 409)
 const saved = await h.command('lever-save', mark)
 assert.equal(saved.incrementCents, 5000000)
 assert.equal(saved.capCents, 7500000)
 const refused = await h.command('constraint-respond', search, h.owner, 409)
 assert.match(refused.error, /No combination/, 'the only permitted increment is $50,000, which falls short')
 assert.deepEqual(await read(forecast.id), before)

 await h.command('lever-save', { ...mark, increment: '150000', cap: '200000' })
 await h.command('constraint-respond', search, h.owner, 409) // $150,000 fits in June but collides with the planned August draw.
 const lever = await h.command('lever-save', { ...mark, cap: '200000' })
 assert.equal(lever.id, saved.id)
 const answered = await h.command('constraint-respond', search)
 assert.equal(answered.responses.length, 1)
 const [response] = answered.responses
 assert.deepEqual(response.levers, [{ lever: lever.id, level: 10000000, unit: 'cents', month: '2026-06' }])
 assert.equal(response.cost.additionalInterestCents, 700000)
 assert.ok(response.moved.some(c => c.line === interest.id && c.month === '2026-06' && c.before === 25000 && c.after === 125000))
 const draft = await read(response.proposal)
 assert.equal(draft.scenario.proposalStatus, 'draft')
 assert.equal(draft.scenario.branchedFrom.revision, search.revision)
 assert.deepEqual(draft.inputs.debt.find(d => d.originId === facility.originId).drawsCents, { '2026-01': 2500000, '2026-06': 10000000, '2026-08': 5000000 })
 assert.deepEqual(draft.inputs.debt.find(d => d.originId === other.originId).drawsCents, {})
 const june = draft.calculation.financing.rows.find(r => r.originId === facility.originId && r.month === '2026-06')
 assert.ok(june.opening + june.draw <= june.limit, 'the additional draw fits even with the existing balance')
 const august = draft.calculation.financing.rows.find(r => r.originId === facility.originId && r.month === '2026-08')
 assert.equal(august.opening + august.draw, august.limit, 'the later planned draw also fits')
 assert.ok(draft.calculation.cash.every(m => m.closing >= 10000000))
 assert.deepEqual(await read(forecast.id), before, 'finding the response writes only a proposal')
 await h.get(`/api/easel/scenario/${response.proposal}`, viewer, 404)

 const ready = await h.command('proposal-submit', { id: response.proposal })
 assert.deepEqual(await read(forecast.id), before, 'submitting the proposal leaves the forecast unchanged')
 await h.command('proposal-promote', { id: response.proposal, revision: ready.revision + 1 }, h.owner, 409)
 await h.command('proposal-promote', { id: response.proposal, revision: ready.revision }, viewer, 403)
 await h.command('proposal-promote', { id: response.proposal, revision: ready.revision })
 const after = await read(forecast.id)
 assert.deepEqual(after.calculation.financing, draft.calculation.financing)
 assert.deepEqual(after.calculation.cash, draft.calculation.cash)
 assert.equal((await h.get('/api/easel/constraints')).items.find(i => i.id === item.id).status, 'cleared')
 await restoreModelRecords(h, ['lever', 'decision-item', 'scenario', 'debt'])
})

test('AGENT-002 finds the smallest credit draw even when the floor is thousands of increments away', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Fine draw increments', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const department = await h.command('department', { name: 'Operations' })
 const expense = await h.command('line', { name: 'Operating costs', type: 'operating-expense' })
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 await h.command('scenario-cash', { scenario: budget.id, basis: 'estimate', opening: '0', collectionLag: 0, paymentLag: 0 })
 await h.command('expense', { scenario: budget.id, name: 'Vendor bill', department: department.id, line: expense.id, kind: 'one-off', start: '2026-11', amount: '10000' })
 const facility = await h.command('debt', { scenario: budget.id, name: 'Revolver', debtKind: 'credit', department: department.id, line: expense.id, start: '2026-01', maturity: '2027-01', limit: '20000', annualRate: '12' })
 const budgetView = await h.get(`/api/easel/scenario/${budget.id}`)
 const { forecast } = await h.command('approve-budget', { scenario: budget.id, revision: budgetView.scenario.revision })
 await h.command('cash-constraints', { floor: '0', runwayMinimum: '0' })
 const { items } = await h.get('/api/easel/constraints')
 const item = items.find(i => i.constraint === 'cash-floor')
 await h.command('lever-save', { kind: 'credit-draw', scenario: forecast.id, origin: facility.originId, increment: '1', cap: '20000' })

 const { responses: [response] } = await h.command('constraint-respond', { item: item.id, revision: forecast.revision })
 // $10,204 would lose $204.08 to two interest payments and leave cash below zero.
 assert.equal(response.levers[0].level, 1020500)
 assert.equal(response.levers[0].month, '2026-11')
 assert.equal(response.cost.additionalInterestCents, 20410)
 assert.equal(response.newLowestCash.closingCents, 0) // Months before the bill close at zero.
 assert.ok(response.moved.some(cell => cell.month === '2026-12' && cell.before === 0 && cell.after === 10205))
 const draft = await h.get(`/api/easel/scenario/${response.proposal}`)
 assert.equal(draft.calculation.cash.at(-1).closing, 90)
})

test('Native covenant and department breaches cite exact gaps, notify once and clear without editing the forecast', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Covenant studio', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const d = await h.command('department', { name: 'Operations' })
 const line = await h.command('line', { name: 'Operating costs', type: 'operating-expense' })
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 await h.command('scenario-cash', { scenario: budget.id, basis: 'estimate', opening: '1000', collectionLag: 0, paymentLag: 0 })
 const spend = await h.command('expense', { scenario: budget.id, name: 'Unplanned vendor', department: d.id, line: line.id, kind: 'recurring', start: '2026-01', amount: '100' })
 const { forecast } = await h.command('approve-budget', { scenario: budget.id, revision: (await h.get(`/api/easel/scenario/${budget.id}`)).scenario.revision })
 const debt = { scenario: forecast.id, name: 'Credit facility', debtKind: 'credit', department: d.id, line: line.id, start: '2026-01', maturity: '2026-12', limit: '500', draws: { '2026-01': '100' }, annualRate: '0', covenants: { minimumCash: '1100', minimumLiquidity: '1500', maximumLeverage: '3' } }
 const source = await h.command('debt', debt)
 await h.command('department-limit-save', { department: d.id, month: '2026-01', limit: '99' })
 const original = await h.get(`/api/easel/scenario/${forecast.id}`)
 let items = (await h.get('/api/easel/constraints')).items
 assert.equal(items.length, 4)
 const limit = items.find(i => i.constraint.startsWith('department:'))
 assert.equal(limit.breach.gapCents, 100); assert.equal(limit.owner, 'owner@example.test')
 assert.ok(limit.breach.rows.some(row => row.origin === spend.originId))
 assert.ok(limit.breach.rows.every(row => !('amount' in row)), 'Decision causes retain source identity without individual compensation amounts')
 for (const kind of ['minimum-cash', 'minimum-liquidity', 'maximum-leverage']) {
  const item = items.find(i => i.constraint === `covenant:${source.originId}:${kind}`)
  assert.equal(item.month, '2026-01'); assert.equal(item.breach.gap, 10000)
  assert.ok(item.causes.changes.some(row => row.origin === source.originId))
 }
 const messages = h.messages.length
 await h.command('constraint-check', {})
 assert.equal(h.messages.length, messages)
 assert.deepEqual(await h.get(`/api/easel/scenario/${forecast.id}`), original)
 const viewer = await h.person('viewer@example.test', 'viewer')
 await h.command('department-limit-save', { department: d.id, month: '2026-01', limit: '200' }, viewer, 403)
 await h.command('department-limit-save', { department: d.id, month: '2026-01', limit: '100' })
 assert.equal((await h.get('/api/easel/constraints')).items.find(i => i.id === limit.id).status, 'cleared')
 await h.command('debt', { ...debt, id: source.id, covenants: {} })
 await h.command('constraint-check', {})
 assert.ok((await h.get('/api/easel/constraints')).items.every(i => i.status === 'cleared'))
 await h.command('department-limit-delete', { department: d.id, month: '2026-01' })
})
