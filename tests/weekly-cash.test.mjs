import test from 'node:test'
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { readWorkbook, proveFormulas } from './spreadsheet-proof.mjs'

test('FIN-007 reviewed New Year payroll replaces one estimate across weeks and leaves the month-end difference visible', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Holiday payroll', currency: 'USD', fiscalYearStart: 10, planStart: '2026-10' })
 const department = (await h.command('department', { name: 'Operations' })).id
 const payroll = (await h.command('line', { name: 'Payroll', type: 'operating-expense', payroll: true })).id
 const spend = (await h.command('line', { name: 'Software', type: 'operating-expense' })).id
 const scenario = (await h.get('/api/easel/state')).scenarios[0].id
 await h.command('scenario-cash', { scenario, basis: 'estimate', opening: '10000', collectionLag: 0, paymentLag: 0 })
 await h.command('position', { scenario, department, line: payroll, start: '2027-01', title: 'Private payroll sentinel', annualSalary: '1200', onCostPercent: 0, payDay: 1, secondPayDay: 15 })
 await h.command('expense', { scenario, department, line: spend, start: '2027-01', kind: 'one-off', name: 'Software renewal', amount: '23', paymentMethod: 'date', paymentDate: '2027-01-01' })
 await h.command('weekly-cash-override', { scenario, start: '2027-01-01', adjustment: '0.19', note: 'Customer timing' })
 const planPath = `/api/easel/scenario/${scenario}`
 const start = '2026-12-25', cashPath = `/api/easel/weekly-cash/${scenario}`
 const planned = await h.get(planPath), baseline = await h.get(`${cashPath}?start=${start}`)
 const headers = 'Planned Pay Date,Run Date,Amount,Currency\n'
 const run = '2027-01-01,2026-12-31,51.23,USD'
 const request = { csv: headers + run, revision: planned.scenario.revision, start }
 const post = (body = request, actor = h.owner) => h.send(`${cashPath}/payroll-schedule`, body, actor)
 const reviewed = await post()
 assert.equal(reviewed.status, 200, reviewed.text)
 const view = reviewed.value
 assert.equal(view.weeks.length, 13)
 assert.deepEqual(view.payrollSchedule, [{ plannedDate: '2027-01-01', runDate: '2026-12-31', estimatedPayments: 5000, payments: 5123 }])
 assert.deepEqual(baseline.weeks.slice(0, 4).map(w => w.payments), [0, 7300, 0, 5000])
 assert.deepEqual(view.weeks.slice(0, 4).map(w => w.payments), [5123, 2300, 0, 5000], 'the run moves once; same-day software and the second paycheck stay put')
 assert.equal(view.weeks[1].note, 'Customer timing')
 assert.equal(view.reconciliation[0].monthly, baseline.reconciliation[0].monthly)
 assert.equal(view.reconciliation[0].difference, -5123, 'December weekly cash reflects the early run')
 assert.equal(view.reconciliation[1].difference, -104, 'January retains the difference in amount and the existing override')
 assert.doesNotMatch(reviewed.text, /Private payroll sentinel|Software renewal/)
 assert.deepEqual((await post()).value, view, 'repeating the review cannot double the run')

 const workbookRequest = { ...request, fingerprint: view.fingerprint, format: 'xlsx' }
 const exportWorkbook = body => h.mf.dispatchFetch(h.origin + cashPath + '/payroll-schedule', { method: 'POST', headers: { cookie: h.owner, origin: h.origin, 'content-type': 'application/json' }, body: JSON.stringify(body) })
 const xlsx = await exportWorkbook(workbookRequest)
 assert.equal(xlsx.status, 200)
 const book = await readWorkbook(await xlsx.arrayBuffer()); proveFormulas(book)
 assert.equal(book.getWorksheet('Weekly cash').getCell('E4').value, 5123)
 assert.equal(book.getWorksheet('Reconciliation').getCell('F3').result, -5123)
 assert.deepEqual(book.getWorksheet('Payroll replacements').getRow(3).values.slice(1), ['2027-01-01', 5000, '2026-12-31', 5123])

 const split = { ...request, csv: headers + '2027-01-01,2026-12-31,30.11,USD\n2027-01-01,2027-01-01,21.12,USD' }
 const splitReview = await post(split)
 assert.equal(splitReview.status, 200, splitReview.text)
 assert.deepEqual(splitReview.value.payrollSchedule, [
  { plannedDate: '2027-01-01', runDate: '2026-12-31', estimatedPayments: 5000, payments: 3011 },
  { plannedDate: '2027-01-01', runDate: '2027-01-01', estimatedPayments: 0, payments: 2112 },
 ])
 assert.deepEqual(splitReview.value.weeks.slice(0, 4).map(w => w.payments), [3011, 4412, 0, 5000], 'each split run is counted once and the estimate is removed once')
 assert.deepEqual(splitReview.value.reconciliation.slice(0, 2).map(r => r.difference), [-3011, -104])
 const splitExport = await exportWorkbook({ ...split, fingerprint: splitReview.value.fingerprint, format: 'xlsx' })
 assert.equal(splitExport.status, 200)
 const splitBook = await readWorkbook(await splitExport.arrayBuffer())
 proveFormulas(splitBook)
 assert.equal(splitBook.getWorksheet('Reconciliation').getCell('F3').result, -3011)
 assert.deepEqual(splitBook.getWorksheet('Payroll replacements').getRows(3, 2).map(row => row.values.slice(1)), [
  ['2027-01-01', 5000, '2026-12-31', 3011],
  ['2027-01-01', 0, '2027-01-01', 2112],
 ])
 const duplicateRun = await post({ ...split, csv: split.csv + '\n2027-01-01,2026-12-31,10.00,USD' })
 assert.equal(duplicateRun.status, 400)
 assert.match(duplicateRun.text, /pair only once/)
 for (const [body, status, error] of [
  [{ csv: headers + run + '\n' + run }, 400, /only once/],
  [{ csv: headers + run.replace('2026-12-31', '2026-02-30') }, 400, /real calendar date/],
  [{ csv: headers + run.replace('2026-12-31', '2026-09-30') }, 409, /plan horizon/],
  [{ csv: headers + run.replace('51.23', '51.234') }, 400, /two decimal places|at most 2 decimal places/],
  [{ csv: headers + run.replace('51.23', '"51,23"') }, 400, /use a decimal point/i],
  [{ csv: headers.trimEnd() + ',Provider Run ID\n' + run + ',holiday-1' }, 400, /unexpected column.*Provider Run ID/i],
  [{ csv: headers + run.replace('USD', 'EUR') }, 409, /currencies differ/],
  [{ csv: headers + run.replace('2027-01-01', '2027-01-02') }, 409, /no positive payroll estimate/],
  [{ ...workbookRequest, csv: headers + run.replace('51.23', '51.24') }, 409, /changed/],
  [{ revision: planned.scenario.revision - 1 }, 409, /scenario changed/],
 ]) {
  const refused = await post({ ...request, ...body })
  assert.equal(refused.status, status, refused.text)
  assert.match(refused.text, error)
 }
 const viewer = await h.person('payroll-viewer@example.test', 'viewer')
 assert.equal((await post(request, viewer)).status, 403)
 assert.deepEqual(await h.get(planPath), planned, 'the file does not change monthly forecasts or scenario revision')
 assert.deepEqual(await h.get(`${cashPath}?start=${start}`, viewer), baseline)
 await h.command('approve-budget', { scenario, revision: planned.scenario.revision })
 const frozen = await h.get(planPath)
 assert.equal((await post({ ...request, revision: frozen.scenario.revision })).status, 409)
 assert.deepEqual(await h.get(`${cashPath}?start=${start}`), baseline)
})

test('FIN-007 payroll review replaces a quarterly bonus settlement but preserves other assumed spend', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Quarterly payroll', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const { id: department } = await h.command('department', { name: 'Operations' })
 const { id: payroll } = await h.command('line', { name: 'Payroll', type: 'operating-expense', payroll: true })
 const { id: spend } = await h.command('line', { name: 'Software', type: 'operating-expense' })
 const { id: scenario } = (await h.get('/api/easel/state')).scenarios[0]
 await h.command('scenario-cash', { scenario, basis: 'estimate', opening: '10000', collectionLag: 0, paymentLag: 0 })
 await h.command('position', { scenario, department, line: payroll, start: '2026-03', title: 'Payroll estimate', annualSalary: '1200', onCostPercent: 0, payDay: 31 })
 await h.command('expense', { scenario, department, line: payroll, start: '2026-01', kind: 'bonus', name: 'Quarterly bonus', amount: '25', payMonth: '2026-03' })
 await h.command('expense', { scenario, department, line: spend, start: '2026-03', kind: 'one-off', name: 'Software renewal', amount: '23' })
 const { scenario: { revision } } = await h.get(`/api/easel/scenario/${scenario}`)
 const start = '2026-03-24', cash = `/api/easel/weekly-cash/${scenario}`
 const baseline = await h.get(`${cash}?start=${start}`)
 assert.deepEqual(baseline.weeks.slice(0, 2).map(w => w.payments), [0, 14800])
 const review = await h.send(`${cash}/payroll-schedule`, { revision, start, csv: 'Planned Pay Date,Run Date,Amount,Currency\n2026-03-31,2026-03-30,125.00,USD' }, h.owner)
 assert.equal(review.status, 200, review.text)
 assert.equal(review.value.payrollSchedule[0].estimatedPayments, 12500)
 assert.deepEqual(review.value.weeks.slice(0, 2).map(w => [w.payments, w.assumedDates]), [[12500, false], [2300, true]])
 assert.equal(review.value.reconciliation[0].difference, 0)
})

test('FIN-007 dated plan collections, payroll, spend and funding reconcile to monthly cash; noted overrides carry forward without changing frozen versions', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Harbor services', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const dept = await h.command('department', { name: 'Operations' })
 const revenue = await h.command('line', { name: 'Service revenue', type: 'revenue' })
 const salary = await h.command('line', { name: 'Payroll', type: 'operating-expense', payroll: true })
 const spend = await h.command('line', { name: 'Software', type: 'operating-expense' })
 const interest = await h.command('line', { name: 'Interest', type: 'operating-expense' })
 const scenario = (await h.get('/api/easel/state')).scenarios[0].id
 await h.command('scenario-cash', { scenario, basis: 'estimate', opening: '10000', receivables: '100', payables: '50', collectionLag: 0, paymentLag: 0 })
 await h.command('revenue', { scenario, name: 'Customer agreement', kind: 'contract', department: dept.id, line: revenue.id, start: '2026-01', startDate: '2026-01-15', termMonths: '12', contractValue: '12000', billingCadence: 'monthly', dsoDays: '10' })
 const positionBody = { scenario, title: 'Private payroll sentinel', holder: 'Private person sentinel', department: dept.id, line: salary.id, start: '2026-01', annualSalary: '12000.12', onCostPercent: '0', payDay: '15', secondPayDay: '31', payMonthOffset: '0' }
 const position = await h.command('position', positionBody)
 const expenseBody = { scenario, name: 'Annual software', kind: 'one-off', department: dept.id, line: spend.id, start: '2026-01', amount: '120', paymentMethod: 'date', paymentDate: '2026-01-09' }
 const expense = await h.command('expense', expenseBody)
 await h.command('debt', { scenario, name: 'Equipment loan', debtKind: 'term', line: interest.id, department: dept.id, start: '2026-01', maturity: '2026-12', opening: '1200', rateKind: 'fixed', annualRate: '0', amortization: 'equal-principal', amortizationStart: '2026-01', termMonths: '12', draws: {}, repayments: {} })
 const path = (start = '2026-01-01', id = scenario) => `/api/easel/weekly-cash/${id}?start=${start}`
 const plan = await h.get(`/api/easel/scenario/${scenario}`)
 const daily = plan.calculation.dailyCash
 assert.deepEqual(daily.find(r => r.date === '2026-01-09'), { date: '2026-01-09', collections: 0, payments: 12000, assumed: false }, 'planned spend settles on its explicit date, without assuming month end')
 assert.equal(plan.inputs.expense[0].paymentDate, '2026-01-09')
 assert.match(plan.calculation.cells.find(c => c.line === spend.id && c.month === '2026-01').sources[0].trace, /planned payment on 2026-01-09/)
 assert.deepEqual(daily.find(r => r.date === '2026-01-15'), { date: '2026-01-15', collections: 0, payments: 50001, assumed: false }, 'first semimonthly run receives the odd cent')
 assert.equal(daily.find(r => r.date === '2026-01-25').collections, 100000, 'contract invoice date plus exact DSO')
 assert.equal(daily.find(r => r.date === '2026-02-15').payments, 50001)
 assert.equal(daily.find(r => r.date === '2026-02-28').payments, 50000 + 10000, 'second run clamps to February end and preserves the monthly payroll total')
 for (const invalid of [{ secondPayDay: '15' }, { secondPayDay: '14' }, { secondPayDay: '32' }, { payDay: '', secondPayDay: '31' }]) {
  await h.command('position', { ...positionBody, ...invalid, id: position.id }, h.owner, 400)
 }
 for (const invalid of [{ paymentDate: '' }, { paymentDate: '2026-02-30' }, { paymentDate: '2026-02-01' }, { paymentDate: '2025-12-31' }, { kind: 'recurring' }, { line: salary.id }, { paymentMethod: 'lag' }, { dpoDays: '10' }]) {
  await h.command('expense', { ...expenseBody, ...invalid, id: expense.id }, h.owner, 400)
 }
 assert.deepEqual((await h.get(`/api/easel/scenario/${scenario}`)).calculation, plan.calculation, 'invalid schedule edits do not change any output')
 const view = await h.get(path())
 assert.equal(view.weeks.length, 13)
 assert.equal(view.weeks[1].payments, 12000, 'the one-off lands in its planned week')
 assert.equal(view.weeks[1].assumedDates, false)
 assert.equal(view.weeks.find(w => w.start <= '2026-01-15' && w.end >= '2026-01-15').payments, 50001)
 assert.equal(view.weeks.find(w => w.start <= '2026-01-25' && w.end >= '2026-01-25').collections, 100000)
 assert.equal(view.weeks.find(w => w.start <= '2026-01-31' && w.end >= '2026-01-31').payments, 50000 + 10000 + 5000, 'second payroll run, principal and opening payables retain monthly sums; dated spend is not charged twice')
 assert.ok(view.weeks.find(w => w.start <= '2026-01-31' && w.end >= '2026-01-31').assumedDates)
 for (const r of view.reconciliation) assert.equal(r.difference, 0, `${r.month}: dated cash equals monthly closing to the cent`)
 for (const [i, w] of view.weeks.entries()) {
  assert.equal(w.closing, w.opening + w.collections - w.payments + w.adjustment)
  if (i) assert.equal(w.opening, view.weeks[i - 1].closing)
 }
 const override = { scenario, start: '2026-01-22', adjustment: '-25.01', note: 'Customer timing reviewed with finance' }
 await h.command('weekly-cash-override', override)
 const changed = await h.get(path())
 assert.equal(changed.weeks[3].adjustment, -2501); assert.equal(changed.weeks[3].note, override.note)
 assert.equal(changed.weeks[4].opening, view.weeks[4].opening - 2501)
 for (const r of changed.reconciliation) assert.equal(r.difference, -2501)
 assert.deepEqual((await h.get(`/api/easel/scenario/${scenario}`)).calculation.cash, plan.calculation.cash, 'weekly override never silently changes monthly assumptions')
 assert.equal((await h.get(path('2026-02-01'))).weeks[0].opening, changed.reconciliation[0].weekly, 'later windows retain earlier noted adjustments')
 // Moving the window keeps adjustments on their original week-end dates.
 const shifted = await h.get(path('2026-01-20'))
 assert.equal(shifted.weeks.find(w => w.start <= '2026-01-28' && w.end >= '2026-01-28').adjustment, -2501)
 await h.command('weekly-cash-override', { ...override, adjustment: '0', note: 'Cancelled timing adjustment' })
 assert.equal((await h.get(path())).reconciliation[0].difference, 0)
 await h.command('weekly-cash-override', { ...override, note: '' }, h.owner, 400)
 await h.command('weekly-cash-override', { ...override, start: '2026-02-30' }, h.owner, 400)
 await h.command('weekly-cash-override', { ...override, start: '2026-12-30' }, h.owner, 409)
 await h.get(path('2025-12-01'), h.owner, 400)
 const last = await h.get(path('2026-12-01'))
 assert.ok(last.weeks.some(w => !w.available)); assert.ok(last.weeks.filter(w => !w.available).every(w => w.closing === undefined), 'outside horizon is unavailable, never a zero forecast')
 const board = await h.person('board@example.test', 'viewer')
 assert.deepEqual(await h.get(path(), board), await h.get(path()))
 const download = await h.mf.dispatchFetch(`${h.origin}/api/easel/weekly-cash/${scenario}/document.xlsx?start=2026-01-01`, { headers: { cookie: board } })
 assert.equal(download.status, 200)
 const book = await readWorkbook(await download.arrayBuffer()); proveFormulas(book)
 assert.equal(book.getWorksheet('Weekly cash').getCell('G4').result, (await h.get(path())).weeks[0].closing)
 assert.equal(book.getWorksheet('Reconciliation').getCell('F3').result, 0)
 assert.doesNotMatch(JSON.stringify(book.worksheets.map(s => s.getSheetValues())), /Private payroll sentinel|Private person sentinel/)
 assert.doesNotMatch(JSON.stringify(await h.get(path(), board)), /Private payroll sentinel|Private person sentinel/)
 await h.command('weekly-cash-override', override, board, 403)
 await h.command('expense', { ...expenseBody, id: expense.id }, board, 403)
 const dim = await h.command('dimension', { name: 'Region' })
 const east = await h.command('dimension-member', { dimension: dim.id, name: 'East' })
 await h.command('group-save', { name: 'Regional cash reader', members: ['board@example.test'], departments: { read: [dept.id], edit: [], owners: [] }, dimensions: { [dim.id]: { read: [east.id], edit: [] } }, capabilities: [] })
 await h.command('member', { email: 'board@example.test', name: 'Board', role: 'viewer', groupOnly: true })
 await h.get(path(), board, 403)
 await h.get(`/api/easel/weekly-cash/${scenario}/document.xlsx?start=2026-01-01`, board, 403)
 await h.command('member', { email: 'board@example.test', name: 'Board', role: 'viewer', groupOnly: false })
 const token = await h.command('branch', { from: scenario, name: 'Private cash plan' })
 // Prior earned payroll remains accrued until both runs; a position bonus is paid
 // once on the first bonus-period pay day, without shifting it by the regular offset.
 const branch = await h.get(`/api/easel/scenario/${token.id}`)
 await h.command('position', { ...positionBody, scenario: token.id, id: branch.inputs.position[0].id, start: '2025-12', payMonthOffset: '1', bonusPercent: '10', bonusMonth: '2026-02' })
 const offset = (await h.get(`/api/easel/scenario/${token.id}`)).calculation
 assert.equal(offset.workingCapital.opening.accruedLiabilities, 100001)
 assert.equal(offset.dailyCash.find(r => r.date === '2026-01-15').payments, 50001)
 assert.equal(offset.dailyCash.find(r => r.date === '2026-02-15').payments, 50001 + 120001, 'bonus paid once on first pay day, not offset or split')
 assert.equal(offset.dailyCash.find(r => r.date === '2026-02-28').payments, 50000 + 10000)
 for (const r of (await h.get(path('2026-01-01', token.id))).reconciliation) assert.equal(r.difference, 0)
 await h.command('position', { ...positionBody, scenario: token.id, id: branch.inputs.position[0].id, payDay: '30', secondPayDay: '31' })
 const coalesced = (await h.get(`/api/easel/scenario/${token.id}`)).calculation
 assert.equal(coalesced.dailyCash.find(r => r.date === '2026-02-28').payments, 100001 + 10000, 'two dates clamped to the same day combine exactly without dropping either run')
 // Approval captures the dated schedule and overrides; later edits cannot recompute it.
 const approval = await h.command('approve-budget', { scenario, revision: (await h.get(`/api/easel/scenario/${scenario}`)).scenario.revision })
 const frozen = await h.get(path())
 await h.command('weekly-cash-override', override, h.owner, 409)
 await h.command('weekly-cash-override', { ...override, scenario: approval.forecast.id, adjustment: '100' })
 assert.deepEqual(await h.get(path()), frozen)
 const forecast = await h.get(`/api/easel/scenario/${approval.forecast.id}`)
 await h.command('expense', { ...expenseBody, scenario: approval.forecast.id, id: forecast.inputs.expense[0].id, paymentDate: '2026-01-02' })
 assert.deepEqual(await h.get(path()), frozen, 'changing the working spend date cannot rewrite approved weekly cash')
 await h.command('scenario-cash', { scenario: token.id, basis: 'estimate', opening: '50000', collectionLag: 0, paymentLag: 0 })
 assert.deepEqual(await h.get(path()), frozen)
})

test('FIN-007 explicit one-off dates honor retail boundaries and accepted actual amounts without inventing aggregate timing', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Retail dated cash', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01', calendar: '4-4-5', retailStartDate: '2026-01-25' })
 const department = await h.command('department', { name: 'Operations' })
 const line = await h.command('line', { name: 'Planned supplier spend', type: 'operating-expense' })
 const scenario = (await h.get('/api/easel/state')).scenarios[0].id
 await h.command('scenario-cash', { scenario, basis: 'estimate', opening: '1000', collectionLag: 0, paymentLag: 2 })
 const body = { scenario, department: department.id, line: line.id, kind: 'one-off', start: '2026-01', name: 'Retail one-off', amount: '100.01', paymentMethod: 'date', paymentDate: '2026-02-21' }
 const expense = await h.command('expense', body)
 const planned = await h.get(`/api/easel/scenario/${scenario}`)
 assert.deepEqual(planned.calculation.dailyCash, [{ date: '2026-02-21', collections: 0, payments: 10001, assumed: false }])
 assert.equal(planned.calculation.cash[0].payments, 10001, 'explicit same-period date overrides the two-period scenario lag')
 assert.equal(planned.calculation.cash[2].payments, 0)
 for (const paymentDate of ['2026-01-24', '2026-02-22', '2026-02-30']) await h.command('expense', { ...body, id: expense.id, paymentDate }, h.owner, 400)
 const approved = await h.command('approve-budget', { scenario, revision: planned.scenario.revision })
 await h.command('account-map', { account: '500', target: line.id })
 await h.command('department-map', { source: 'Operations', department: department.id })
 const actuals = { filename: 'synthetic-easel-1.csv', csv: 'Date,Account,Department,Amount\n2026-02-01,500,Operations,150.03\n2026-03-01,500,Operations,20.01\n', columns: { date: 'Date', account: 'Account', department: 'Department', amount: 'Amount' }, dateFormat: 'YYYY-MM-DD', amountMode: 'debit-positive' }
 const preview = await h.kit('actuals', 'preview', actuals)
 await h.kit('actuals', 'commit', { ...actuals, fingerprint: preview.fingerprint })
 await h.command('close-month', { scenario: approved.forecast.id, month: '2026-01' })
 let closed = await h.get(`/api/easel/scenario/${approved.forecast.id}`)
 assert.equal(closed.calculation.dailyCash.find(r => r.date === '2026-02-21').payments, 15003, 'closed actual amount keeps the unique reviewed same-period date')
 for (const row of (await h.get(`/api/easel/weekly-cash/${approved.forecast.id}?start=2026-01-25`)).reconciliation) assert.equal(row.difference, 0)
 await h.command('close-month', { scenario: approved.forecast.id, month: '2026-02' })
 closed = await h.get(`/api/easel/scenario/${approved.forecast.id}`)
 assert.equal(closed.calculation.dailyCash.find(r => r.date === '2026-05-23').payments, 2001, 'a later aggregate actual uses its own period plus scenario lag, never the earlier one-off date')
 const cloned = closed.inputs.expense[0]
 await h.command('expense', { ...body, scenario: approved.forecast.id, id: cloned.id, paymentDate: '2026-02-20' })
 await h.command('expense', { ...body, scenario: approved.forecast.id, name: 'Conflicting supplier date', paymentDate: '2026-02-19' })
 await h.get(`/api/easel/scenario/${approved.forecast.id}`, h.owner, 409)
 assert.deepEqual((await h.get(`/api/easel/scenario/${scenario}`)).calculation, planned.calculation, 'working actuals and date changes never rewrite approved cash')
})

test('Pantry open-item preview dates invoices from fully paid customer history and bills from due dates without changing planned cash',async t=>{
 const {pantryProvider,pantryGrant}=await import('./pantry-provider.mjs'),provider=pantryProvider()
 const bankGrant={environment:'sandbox',clientId:'synthetic-easel-31',secret:'synthetic-easel-32',accessToken:'synthetic-easel-33',consent:true}
 const outbound=async request=>{
  if(new URL(request.url).hostname==='pantry.example.test')return provider.outbound(request)
  const url=new URL(request.url),body=await request.json()
  assert.equal(url.origin,'https://sandbox.plaid.com');assert.equal(body.access_token,bankGrant.accessToken)
  if(url.pathname==='/accounts/balance/get')return Response.json({accounts:[{account_id:'synthetic-easel-34',type:'depository',balances:{current:6000,iso_currency_code:'USD'}},{account_id:'synthetic-easel-35',type:'depository',balances:{current:4000,iso_currency_code:'USD'}}]})
  assert.equal(url.pathname,'/transactions/get');return Response.json({transactions:[],total_transactions:0})
 }
 const h=await harness({outbound,bindings:{PANTRY_ORIGIN:'https://pantry.example.test'},now:()=> '2026-02-01T12:00:00Z'});t.after(()=>h.close())
 await h.command('workspace',{name:'Open-item planning',currency:'USD',fiscalYearStart:1,planStart:'2026-01'})
 const before=await h.get('/api/easel/state')
 assert.equal((await h.send('/api/easel/connections/pantry/connect',pantryGrant,h.owner)).status,200)
 const read=()=>h.send('/api/easel/pantry/cash',{asOf:'2026-02-01'},h.owner)
 const result=await read();assert.equal(result.status,200,result.text)
 assert.equal(result.value.complete,true)
 assert.deepEqual(result.value.events.map(e=>[e.kind,e.date,e.amount]),[['bill','2026-02-15',2000],['invoice','2026-02-22',5000]])
 assert.equal(result.value.events.find(e=>e.kind==='invoice').lateDays,12)
 const scenario=(await h.get('/api/easel/state')).scenarios[0].id
 const dept=await h.command('department',{name:'Operations'})
 const revenue=await h.command('line',{name:'Service revenue',type:'revenue'})
 const spend=await h.command('line',{name:'Supplier spend',type:'operating-expense'})
 const payroll=await h.command('line',{name:'Payroll',type:'operating-expense',payroll:true})
 const interest=await h.command('line',{name:'Interest',type:'operating-expense'})
 await h.command('scenario-cash',{scenario,basis:'estimate',opening:'10000',collectionLag:0,paymentLag:0})
 const base={scenario,department:dept.id,start:'2026-02'}
 await h.command('revenue',{...base,line:revenue.id,name:'Customer schedule',kind:'contract',startDate:'2026-02-10',termMonths:12,contractValue:'600',billingCadence:'monthly',dsoDays:12})
 await h.command('expense',{...base,line:spend.id,name:'Existing bill estimate',kind:'one-off',amount:'20',paymentMethod:'date',paymentDate:'2026-02-15'})
 await h.command('expense',{...base,line:spend.id,name:'New planned spend',kind:'one-off',amount:'10',paymentMethod:'date',paymentDate:'2026-02-20'})
 await h.command('position',{...base,line:payroll.id,title:'Private payroll',annualSalary:'1200',payDay:15,secondPayDay:28,onCostPercent:0})
 await h.command('debt',{...base,start:'2026-01',line:interest.id,name:'Scheduled loan',debtKind:'term',maturity:'2026-12',opening:'1200',rateKind:'fixed',annualRate:0,amortization:'equal-principal',amortizationStart:'2026-01',termMonths:12,draws:{},repayments:{}})
 await h.command('weekly-cash-override',{scenario,start:'2026-02-02',adjustment:'1.23',note:'Reviewed timing'})
 const planned=await h.get(`/api/easel/scenario/${scenario}`)
 const request={scenario,revision:planned.scenario.revision,asOf:'2026-02-01',start:'2026-02-02',sourceFingerprint:result.value.digest,replacements:[{date:'2026-02-22',collections:5000,payments:0},{date:'2026-02-15',collections:0,payments:2000}],additionalCollections:0,additionalPayments:0}
 const combined=await h.send('/api/easel/pantry/cash-forecast',request,h.owner)
 assert.equal(combined.status,200,combined.text)
 const baseline=await h.get(`/api/easel/weekly-cash/${scenario}?start=2026-02-02`)
 assert.deepEqual(combined.value.weeks,baseline.weeks,'Source invoices and bills replace reviewed plan events once; dated payroll, loan and new spend remain')
 assert.deepEqual(combined.value.reconciliation,baseline.reconciliation)
 assert.equal(combined.value.weeks[0].note,'Reviewed timing')
 assert.equal(combined.value.reconciliation[0].difference,123)
 assert.match(combined.value.basis,/Reviewed Pantry/)
 for(const invalid of [{sourceFingerprint:'changed'},{revision:request.revision-1},{additionalCollections:1},{replacements:[...request.replacements,request.replacements[0]]},{replacements:[{date:'2026-02-21',collections:5000,payments:0},request.replacements[1]]}])assert.equal((await h.send('/api/easel/pantry/cash-forecast',{...request,...invalid},h.owner)).status,invalid.additionalCollections||invalid.replacements?.length===3?400:409)
 assert.equal((await h.send('/api/easel/connections/plaid/connect',bankGrant,h.owner)).status,200)
 assert.equal((await h.send('/api/easel/connections/plaid/refresh',{},h.owner)).status,200)
 const bankCombined=await h.send('/api/easel/pantry/cash-forecast',{...request,basis:'bank'},h.owner)
 assert.equal(bankCombined.status,200,bankCombined.text)
 const bankPlan=await h.get(`/api/easel/weekly-cash/${scenario}?start=2026-02-02&basis=bank`)
 assert.deepEqual(bankCombined.value.weeks,bankPlan.weeks,'Ledger source is counted once with two bank accounts, semimonthly payroll, debt and planned spend')
 assert.equal(bankCombined.value.bank.accountCount,2)
 assert.equal(bankCombined.value.bank.balanceCents,1000000)
 const payrollSchedule = { csv: 'Planned Pay Date,Run Date,Amount,Currency\n2026-02-15,2026-02-16,52.22,USD', revision: request.revision, basis: 'bank' }
 const payrollPath = `/api/easel/weekly-cash/${scenario}/payroll-schedule`
 const bankPayroll = await h.send(payrollPath, payrollSchedule, h.owner)
 assert.equal(bankPayroll.status, 200, bankPayroll.text)
 assert.equal(bankPayroll.value.weeks[0].opening, bankPlan.weeks[0].opening)
 assert.deepEqual(bankPayroll.value.weeks.slice(1, 3).map(w => w.payments), [2000, 6222])
 assert.equal(bankPayroll.value.reconciliation[0].difference, bankPlan.reconciliation[0].difference - 222)
 const historicalPayroll = await h.send(payrollPath, { ...payrollSchedule, csv: payrollSchedule.csv.replace('2026-02-16', '2026-02-01') }, h.owner)
 assert.equal(historicalPayroll.status, 409)
 assert.match(historicalPayroll.text, /after the bank observation/)
 const xlsx=await h.mf.dispatchFetch(h.origin+'/api/easel/pantry/cash-forecast',{method:'POST',headers:{cookie:h.owner,origin:h.origin,'content-type':['application','json'].join('/')},body:JSON.stringify({...request,format:'xlsx'})})
 assert.equal(xlsx.status,200)
 const book=await readWorkbook(await xlsx.arrayBuffer());proveFormulas(book)
 assert.equal(book.getWorksheet('Weekly cash').getCell('H4').value,'Reviewed timing')
 assert.deepEqual((await h.get(`/api/easel/scenario/${scenario}`)),planned,'Combined source reads never save or mutate the monthly plan')
 provider.reversed=true;assert.equal((await h.send('/api/easel/pantry/cash-forecast',request,h.owner)).status,409);const reversed=await read();assert.equal(reversed.value.complete,false);assert.equal(reversed.value.events.some(e=>e.kind==='invoice'),false);assert.match(reversed.value.unresolved[0].reason,/paid invoice history/);provider.reversed=false
 assert.equal((await h.send('/api/easel/pantry/cash',{asOf:'2026-01-31'},h.owner)).status,400)
 assert.deepEqual((await h.get(`/api/easel/scenario/${scenario}`)),planned)
 const board=await h.person('cash-viewer@example.test','viewer')
 assert.equal((await h.send('/api/easel/pantry/cash',{asOf:'2026-02-01'},board)).status,403)
 assert.equal((await h.send('/api/easel/pantry/cash-forecast',request,board)).status,403)
 provider.status=429;const failed=await read();assert.equal(failed.status,502);assert.doesNotMatch(failed.text,/synthetic-easel-1/)
 provider.status=200
 await h.command('approve-budget',{scenario,revision:planned.scenario.revision})
 const frozen=await h.get(`/api/easel/scenario/${scenario}`)
 assert.equal((await h.send('/api/easel/pantry/cash-forecast',{...request,revision:frozen.scenario.revision},h.owner)).status,409)
 assert.deepEqual(await h.get(`/api/easel/scenario/${scenario}`),frozen)

 const subsidiary = await h.command('branch', { from: scenario, name: 'Subsidiary cash plan' })
 await h.command('entity-save', { name: 'USD subsidiary', scenario: subsidiary.id, currency: 'USD' })
 const entityPlan = await h.get(`/api/easel/scenario/${subsidiary.id}`)
 const entityPath = `/api/easel/weekly-cash/${subsidiary.id}/payroll-schedule`
 const entityInput = { ...payrollSchedule, revision: entityPlan.scenario.revision }
 const entityBank = await h.send(entityPath, entityInput, h.owner)
 assert.equal(entityBank.status, 409, 'A matching currency does not make the installation bank balance local to an entity')
 assert.match(entityBank.text, /bank balance is not assigned to this entity/)
 for (const path of [`/api/easel/weekly-cash/${subsidiary.id}`, `/api/easel/weekly-cash/${subsidiary.id}/document.xlsx`]) {
  const bankRead = await h.get(`${path}?basis=bank`, h.owner, 409)
  assert.match(bankRead.error, /bank balance is not assigned to this entity/)
 }
 const entityPayroll = await h.send(entityPath, { ...entityInput, basis: 'plan' }, h.owner)
 assert.equal(entityPayroll.status, 200, entityPayroll.text)
 assert.equal(entityPayroll.value.payrollSchedule[0].estimatedPayments, 5000)
})
