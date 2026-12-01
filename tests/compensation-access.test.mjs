import test from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { harness } from './harness.mjs'
import { restoreModelRecords } from './restore-flow.mjs'

// The Excel/Sheets client uses the same authenticated public workbook pull as the app.
const workbookText = async (h, path, cookie) => {
 const response = await h.mf.dispatchFetch(h.origin + path, { headers: { cookie } })
 assert.equal(response.status, 200)
 const zip = await JSZip.loadAsync(await response.arrayBuffer())
 return (await Promise.all(Object.values(zip.files).filter(f => !f.dir).map(f => f.async('string')))).join('\n')
}
const privateName = 'Salary Sentinel'; const annual = '17342100'
const safe = value => { const text = typeof value === 'string' ? value : JSON.stringify(value); assert.ok(!text.includes(privateName), 'Individual identity stays private'); assert.ok(!text.includes(annual), 'Annual salary stays private') }

test('PEOPLE-005 separate owner pay grants filter plans, frozen reads, Excel pulls, tokens, MCP and REPORT-005 dispatch immediately', async t => {
 const h = await harness({ mailResponse: message => message.subject.includes('Monthly statement') && message.to.includes('granted@example.test') ? Response.json({error:'refused'}, {status:400}) : Response.json({id:crypto.randomUUID()}) }); t.after(() => h.close())
 await h.command('workspace', { name: 'Harbour Analytics', currency: 'USD', planStart: '2026-01', fiscalYearStart: 1 })
 const sales = await h.command('department', { name: 'Sales' }), eng = await h.command('department', { name: 'Engineering' })
 const payroll = await h.command('line', { name: 'Payroll', type: 'operating-expense', payroll: true })
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 await h.command('position', { scenario: budget.id, department: sales.id, line: payroll.id, title: 'Sales director', holder: privateName, annualSalary: '173421', start: '2026-01', payDay:'15', payMonthOffset:'1' })
 await h.command('position', { scenario: budget.id, department: eng.id, line: payroll.id, title: 'Engineer', holder: 'Other private employee', annualSalary: '998877', start: '2026-01' })
 const analyst = await h.person('analyst@example.test', 'finance', [], false)
 const head = await h.person('head@example.test', 'contributor', [sales.id], false)
 const viewer = await h.person('viewer@example.test', 'viewer', [], false)
 const grantedHead = await h.person('granted@example.test', 'contributor', [sales.id])
 for (const cookie of [analyst, head, viewer]) {
  const view = await h.get(`/api/easel/scenario/${budget.id}`, cookie); safe(view); assert.equal(view.inputs.position.length, 0)
  assert.equal(view.calculation.cells.find(c => c.department === sales.id && c.month === '2026-01').amount, 1445175)
  safe(await workbookText(h, `/api/easel/scenario/${budget.id}/document.xlsx`, cookie))
  safe(await h.get(`/api/easel/scenario/${budget.id}/document.csv`, cookie))
  safe(await h.get('/api/easel/state', cookie))
 }
 await h.get('/api/easel/export', analyst, 403); await h.get('/api/easel/activity', analyst, 403)
 await h.command('pay-detail', { email:'head@example.test',granted:true }, analyst, 403)
 await h.command('pay-detail', { email:'viewer@example.test',granted:true }, h.owner, 409)
 await h.command('position', { scenario:budget.id, department:sales.id,line:payroll.id,title:'No grant',annualSalary:'123',start:'2026-01' }, analyst, 403)
 await h.command('line', {id:payroll.id,name:payroll.name,type:payroll.type,payroll:false}, analyst, 403)
 const privateSchedule=await h.command('schedule',{scenario:budget.id,department:sales.id,line:payroll.id,name:privateName,values:{'2026-02':'1'}})
 const publicLine=await h.command('line',{name:'Software',type:'operating-expense'})
 await h.command('schedule',{scenario:budget.id,id:privateSchedule.id,department:sales.id,line:publicLine.id,name:'Moved schedule',values:{'2026-02':'1'}},analyst,403)
 const granted = await h.get(`/api/easel/scenario/${budget.id}`, grantedHead)
 assert.equal(granted.inputs.position.length, 1); assert.equal(granted.inputs.position[0].holder, privateName); assert.ok(!JSON.stringify(granted).includes('Other private employee'))
 await h.stepUp(analyst)
 const token = (await h.send('/api/easel/tokens/issue', { label:'Excel client',kind:'personal',scope:'read' }, analyst)).value
 assert.ok(token.token)
 const tokenRead = async () => {
  const response = await h.mf.dispatchFetch(h.origin + `/api/easel/scenario/${budget.id}`, {headers:{authorization:`Bearer ${token.token}`}})
  assert.equal(response.status,200); return response.json()
 }
 safe(await tokenRead())
 await h.command('pay-detail', { email:'analyst@example.test',granted:true })
 assert.equal((await h.get(`/api/easel/scenario/${budget.id}`, analyst)).inputs.position.length, 2)
 safe(await tokenRead()) // old credentials cannot acquire later permission
 await h.stepUp(analyst)
 const payToken = (await h.send('/api/easel/tokens/issue', { label:'Pay client',kind:'service',scope:'read' }, analyst)).value
 await h.command('pay-detail', { email:'analyst@example.test',granted:false })
 const revoked = await h.mf.dispatchFetch(h.origin + `/api/easel/scenario/${budget.id}`, {headers:{authorization:`Bearer ${payToken.token}`}})
 safe(await revoked.json())
 const rpc = await h.send('/api/easel/mcp', {jsonrpc:'2.0', id:1,method:'tools/call',params:{name:'scenario',arguments:{scenario:budget.id}}}, analyst)
 assert.equal(rpc.status,200); safe(rpc.value)
 const approved = await h.command('approve-budget', {scenario:budget.id,revision:(await h.get(`/api/easel/scenario/${budget.id}`)).scenario.revision})
 const approval = (await h.get('/api/easel/state')).snapshots.find(sn=>sn.kind==='approval')
 for (const cookie of [analyst, head, viewer]) safe(await h.get(`/api/easel/snapshot/${approval.id}`,cookie))
 await h.command('account-map',{account:'5000',target:payroll.id}); await h.command('department-map',{source:'Sales',department:sales.id})
 const input={filename:'payroll.csv',csv:`Date,Account,Department,Amount,Description\n2026-01-31,5000,Sales,14000.00,${privateName}\n`,columns:{date:'Date',account:'Account',department:'Department',amount:'Amount',description:'Description'},amountMode:'debit-positive',dateFormat:'YYYY-MM-DD'}
 const preview=await h.kit('actuals','preview',input); await h.kit('actuals','commit',{...input,fingerprint:preview.fingerprint})
 await h.command('close-month',{scenario:approved.forecast.id,month:'2026-01'})
 const statement=(await h.get('/api/easel/department-statements',head)).find(s=>s.department===sales.id)
 for (const cookie of [analyst,head]) { const view=await h.get(`/api/easel/department-statements/${statement.id}`,cookie); safe(view); assert.equal(view.rows[0].actual,1400000); assert.equal(view.rows[0].citations.length,0); safe(await workbookText(h,`/api/easel/department-statements/${statement.id}/document.xlsx`,cookie)) }
 const emails=h.messages.filter(m=>m.subject.includes('Monthly statement'))
 safe(emails.find(m=>m.to.includes('head@example.test')).text)
 assert.ok(emails.find(m=>m.to.includes('granted@example.test')).text.includes(privateName))
 await h.command('pay-detail',{email:'granted@example.test',granted:false})
 safe(await h.get(`/api/easel/department-statements/${statement.id}`,grantedHead))
 const count=h.messages.length
 await h.command('department-statement-retry',{id:statement.id})
 assert.equal(h.messages.length,count,'Changed pay audience cannot resend a stored sensitive body')
 const blocked=await h.get(`/api/easel/department-statements/${statement.id}`)
 assert.equal(blocked.deliveries.find(d=>d.recipient==='granted@example.test').status,'blocked')
 safe(await h.get('/api/easel/variance/2026-01',head))
 const pack=await h.command('pack-create',{month:'2026-01',title:'January review'})
 const published=await h.command('pack-publish',{pack:pack.id})
 for (const ext of ['html','csv']) safe(await h.get(`/api/easel/pack/${pack.id}/document.${ext}`,viewer))
 safe(await workbookText(h,`/api/easel/pack/${pack.id}/document.xlsx`,viewer))
 assert.ok(published.snapshot)
})

test("Readers without Pay detail see one restricted payroll total per cell, never each person's amount", async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Harbour Analytics', currency: 'USD', planStart: '2026-01', fiscalYearStart: 1 })
 const sales = await h.command('department', { name: 'Sales' })
 const payroll = await h.command('line', { name: 'Payroll', type: 'operating-expense', payroll: true })
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 for (const [title, annualSalary] of [['Account executive', '60000'], ['Sales director', '120000']]) await h.command('position', { scenario: budget.id, department: sales.id, line: payroll.id, title, holder: privateName, annualSalary, start: '2026-01' })
 const analyst = await h.person('analyst@example.test', 'finance', [], false)
 const head = await h.person('head@example.test', 'contributor', [sales.id], false)
 const january = view => view.calculation.cells.find(c => c.line === payroll.id && c.department === sales.id && c.month === '2026-01')
 assert.deepEqual(january(await h.get(`/api/easel/scenario/${budget.id}`)).sources.map(s => [s.kind, s.amount]).sort((a, b) => a[1] - b[1]), [['position', 500000], ['position', 1000000]])
 const { snapshot } = await h.command('approve-budget', { scenario: budget.id, revision: (await h.get(`/api/easel/scenario/${budget.id}`)).scenario.revision })
 for (const cookie of [analyst, head]) {
  for (const view of [await h.get(`/api/easel/scenario/${budget.id}`, cookie), (await h.get(`/api/easel/snapshot/${snapshot}`, cookie)).body]) {
   const cell = january(view)
   assert.equal(cell.amount, 1500000)
   assert.deepEqual(cell.sources.map(s => [s.kind, s.amount]), [['restricted', 1500000]])
  }
 }
})

test('PEOPLE-005 planners submit dated headcount without pay and only the reviewed costing revision changes the forecast', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Harbour Analytics', currency: 'USD', planStart: '2026-01', fiscalYearStart: 1 })
 const sales = await h.command('department', { name: 'Sales' })
 const engineering = await h.command('department', { name: 'Engineering' })
 const payroll = await h.command('line', { name: 'Payroll', type: 'operating-expense', payroll: true })
 const software = await h.command('line', { name: 'Software', type: 'operating-expense' })
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 await h.command('scenario-cash', { scenario: budget.id, basis: 'estimate', opening: '400000' })
 await h.command('position', { scenario: budget.id, department: sales.id, line: payroll.id, title: 'Sales director', holder: privateName, annualSalary: '173421', onCostPercent: '12', start: '2026-01' })
 const { forecast } = await h.command('approve-budget', { scenario: budget.id, revision: (await h.get(`/api/easel/scenario/${budget.id}`)).scenario.revision })
 await h.command('cash-constraints', { floor: '150000', runwayMinimum: '0' })
 const planner = await h.person('planner@example.test', 'contributor', [sales.id], false)
 const analyst = await h.person('analyst@example.test', 'finance', [], false)
 const outsider = await h.person('engineering@example.test', 'contributor', [engineering.id])
 const forecastView = (cookie = h.owner) => h.get(`/api/easel/scenario/${forecast.id}`, cookie)
 const requests = async (cookie = h.owner) => (await h.get('/api/easel/state', cookie)).headcountProposals
 const baseline = await forecastView()
 const request = { scenario: forecast.id, revision: forecast.revision, department: sales.id, role: 'Account executive', count: 2, plannedStartDate: '2026-03-18' }
 await h.command('headcount-submit', { ...request, department: engineering.id }, planner, 403)
 await h.command('headcount-submit', { ...request, count: 1.5 }, planner, 400)
 await h.command('headcount-submit', { ...request, plannedStartDate: '2026-02-30' }, planner, 400)
 await h.command('headcount-submit', { ...request, scenario: budget.id }, planner, 409)
 const submitted = await h.command('headcount-submit', request, planner)
 const second = await h.command('headcount-submit', { ...request, role: 'Sales associate' }, planner)
 const submittedRow = (await requests(planner)).find(row => row.id === submitted.id)
 assert.deepEqual([submittedRow.role, submittedRow.count, submittedRow.plannedStartDate], [request.role, request.count, request.plannedStartDate])
 safe(submittedRow)
 assert.deepEqual(await requests(outsider), [])
 const cost = { id: submitted.id, revision: submitted.revision, line: payroll.id, annualSalary: '87654.36' }
 await h.command('headcount-cost', cost, analyst, 403)
 await h.command('headcount-cost', cost, planner, 403)
 await h.command('headcount-cost', { ...cost, line: software.id }, h.owner, 409)
 await h.command('headcount-promote', { id: submitted.id, revision: submitted.revision }, h.owner, 409)
 const costed = await h.command('headcount-cost', cost)
 const recosted = await h.command('headcount-cost', { ...cost, revision: costed.revision, annualSalary: '90000' })
 assert.equal((await requests()).find(row => row.id === submitted.id).cost.annualSalaryCents, 9000000)
 for (const cookie of [planner, analyst]) {
  const row = (await requests(cookie)).find(row => row.id === submitted.id)
  assert.equal(row.status, 'costed')
  assert.equal(row.cost, undefined)
  safe(row)
  const view = await forecastView(cookie)
  safe(view)
  assert.deepEqual(view.inputs.position, [])
 }
 const promote = { id: submitted.id, revision: recosted.revision }
 await h.command('headcount-promote', promote, analyst, 403)
 await h.command('headcount-promote', promote, planner, 403)
 await h.command('headcount-promote', { ...promote, revision: costed.revision }, h.owner, 409)
 const unchanged = await forecastView()
 assert.equal(unchanged.scenario.revision, baseline.scenario.revision)
 assert.deepEqual(unchanged.calculation, baseline.calculation)
 assert.deepEqual(unchanged.inputs.position, baseline.inputs.position)
 assert.deepEqual((await h.get('/api/easel/constraints')).items, [])
 await h.command('headcount-promote', promote)
 await h.command('headcount-promote', promote, h.owner, 409)
 await h.command('headcount-cost', { ...cost, id: second.id }, h.owner, 409)
 const applied = await forecastView()
 assert.equal(applied.scenario.revision, baseline.scenario.revision + 1)
 const hires = applied.inputs.position.filter(p => p.title === request.role)
 assert.equal(hires.length, request.count)
 assert.equal(new Set(hires.map(p => p.originId)).size, request.count)
 for (const hire of hires) assert.deepEqual([hire.holder, hire.department, hire.plannedStartDate, hire.annualSalaryCents], ['', sales.id, request.plannedStartDate, 9000000])
 const restricted = await forecastView(planner)
 safe(restricted)
 assert.deepEqual(restricted.inputs.position, [])
 assert.equal(restricted.calculation.headcount[sales.id]['2026-02'], 1)
 assert.equal(restricted.calculation.headcount[sales.id]['2026-03'], 3)
 const marchPayroll = v => v.calculation.cells.find(c => c.line === payroll.id && c.department === sales.id && c.month === '2026-03').amount
 assert.equal(marchPayroll(restricted) - marchPayroll(baseline), 1500000)
 const floorBreach = (await h.get('/api/easel/constraints')).items.find(item => item.constraint === 'cash-floor')
 assert.equal(floorBreach?.forecastRevision, applied.scenario.revision)
 assert.deepEqual(floorBreach.causes.changes.filter(change => change.kind === 'position' && change.change === 'added').map(change => change.origin).sort(), hires.map(hire => hire.originId).sort())
 assert.equal((await requests(planner)).find(row => row.id === submitted.id).cost, undefined)
})

test('PEOPLE-005 costed headcount requests and published packs survive a real archive round trip', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Harbour Analytics', currency: 'USD', planStart: '2026-01', fiscalYearStart: 1 })
 const sales = await h.command('department', { name: 'Sales' })
 const payroll = await h.command('line', { name: 'Payroll', type: 'operating-expense', payroll: true })
 const software = await h.command('line', { name: 'Software', type: 'operating-expense' })
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 const { forecast } = await h.command('approve-budget', { scenario: budget.id, revision: budget.revision })
 const planner = await h.person('planner@example.test', 'contributor', [sales.id], false)
 await h.command('account-map', { account: '5000', target: software.id })
 await h.command('department-map', { source: 'Sales', department: sales.id })
 const actuals = { filename: 'actuals.csv', csv: 'Date,Account,Department,Amount\n2026-01-31,5000,Sales,120.00\n', columns: { date: 'Date', account: 'Account', department: 'Department', amount: 'Amount' }, amountMode: 'debit-positive', dateFormat: 'YYYY-MM-DD' }
 const preview = await h.kit('actuals', 'preview', actuals)
 await h.kit('actuals', 'commit', { ...actuals, fingerprint: preview.fingerprint })
 await h.command('close-month', { scenario: forecast.id, month: '2026-01' })
 const current = (await h.get(`/api/easel/scenario/${forecast.id}`)).scenario
 const request = await h.command('headcount-submit', { scenario: current.id, revision: current.revision, department: sales.id, role: 'Account executive', count: 2, plannedStartDate: '2026-03-18' }, planner)
 const costed = await h.command('headcount-cost', { id: request.id, revision: request.revision, line: payroll.id, annualSalary: '90000' })
 await h.command('headcount-cost', { id: request.id, revision: costed.revision, line: payroll.id, annualSalary: '95000' })
 const events = await h.get(`/api/easel/activity?record=${request.id}&action=headcount-cost`)
 assert.deepEqual(events.map(event => [event.beforeRevision, event.afterRevision, event.detail.requestRevision]), [[null, null, 3], [null, null, 2]])
 const pack = await h.command('pack-create', { month: '2026-01' })
 await h.command('pack-publish', { pack: pack.id })
 await restoreModelRecords(h, ['headcount-proposal', 'pack'])
})

test('PEOPLE-005 headcount requests respect live entity and dimension scope', async t => {
 const h = await harness(); t.after(() => h.close())
 await h.command('workspace', { name: 'Harbour Analytics', currency: 'USD', planStart: '2026-01', fiscalYearStart: 1 })
 const sales = await h.command('department', { name: 'Sales' })
 const payroll = await h.command('line', { name: 'Payroll', type: 'operating-expense', payroll: true })
 const domestic = (await h.get('/api/easel/state')).scenarios[0]
 const foreign = await h.command('branch', { from: domestic.id, name: 'European budget', budget: true })
 const home = await h.command('entity-save', { scenario: domestic.id, name: 'North America', currency: 'USD' })
 const abroad = await h.command('entity-save', { scenario: foreign.id, name: 'Europe', currency: 'EUR', group: domestic.id })
 const approve = async budget => (await h.command('approve-budget', { scenario: budget.id, revision: (await h.get(`/api/easel/scenario/${budget.id}`)).scenario.revision })).forecast
 const homeForecast = await approve(domestic), foreignForecast = await approve(foreign)
 const email = 'planner@example.test'
 const planner = await h.person(email, 'contributor', [sales.id], false)
 const grant = member => h.command('member', { email, name: 'Sales planner', role: 'contributor', departments: [sales.id], dimensionMembers: { [home.dimension]: [member] } })
 await grant(home.member)
 const request = { department: sales.id, role: 'Account executive', count: 1, plannedStartDate: '2026-03-18' }
 const submit = (forecast, body, cookie, status = 200) => h.command('headcount-submit', { ...request, scenario: forecast.id, revision: forecast.revision, ...body }, cookie, status)
 await submit(foreignForecast, {}, planner, 404)
 await submit(homeForecast, { dimensions: { [home.dimension]: abroad.member } }, planner, 409)
 const visible = await submit(homeForecast, {}, planner)
 const hidden = await submit(foreignForecast, { role: 'European account executive' }, h.owner)
 const cost = await h.command('headcount-cost', { id: hidden.id, revision: hidden.revision, line: payroll.id, annualSalary: '71234' })
 const requests = async () => (await h.get('/api/easel/state', planner)).headcountProposals
 assert.deepEqual((await requests()).map(row => [row.id, row.dimensions, row.cost]), [[visible.id, { [home.dimension]: home.member }, undefined]])
 const before = await h.get(`/api/easel/scenario/${homeForecast.id}`)
 await h.command('headcount-promote', { id: hidden.id, revision: cost.revision })
 assert.deepEqual(await h.get(`/api/easel/scenario/${homeForecast.id}`), before)
 const forecast = await h.get(`/api/easel/scenario/${foreignForecast.id}`)
 assert.deepEqual(forecast.inputs.position.map(hire => hire.dimensions), [{ [abroad.dimension]: abroad.member }])
 await grant(abroad.member)
 assert.deepEqual(await requests(), [])
})
