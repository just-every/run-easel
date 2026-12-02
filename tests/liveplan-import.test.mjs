import assert from 'node:assert/strict'
import test from 'node:test'
import JSZip from 'jszip'
import { performance } from 'node:perf_hooks'
import { harness } from './harness.mjs'
import { moveFixture } from './move-fixtures.mjs'
import { moveLivePlanAccess } from '../scripts/move-liveplan-access.mjs'
import { fakeIdentityProvider } from './enterprise-idp.mjs'
import { proveLivePlan } from './liveplan-proof.mjs'

test('MOVE-006 documented LivePlan CSVs reconcile forecasts and report every omission without writing on preview or replay', async t => {
 const started = performance.now()
 const h = await harness()
 t.after(() => h.close())
 await h.command('workspace', { name: 'Cascadia Instrument Works', currency: 'USD', fiscalYearStart: 1, planStart: '2027-01' })
 const fixture = await moveFixture('liveplan')
 const before = await h.get('/api/easel/state')
 const preview = await h.kit('incumbent', 'preview', fixture)
 const previewed = performance.now()
 assert.deepEqual(await h.get('/api/easel/state'), before)
 assert.equal(preview.ready, true)
 assert.deepEqual(preview.receipt.counts, {
  'Revenue rows': { in: 44, carried: 42, reportedNotCarried: 2 },
  'Forecast value slots': { in: 1380, carried: 1220, reportedNotCarried: 160 },
  'Expenses rows': { in: 38, carried: 36, reportedNotCarried: 2 },
  'Direct Costs rows': { in: 26, carried: 24, reportedNotCarried: 2 },
  'Personnel rows': { in: 7, carried: 0, reportedNotCarried: 7 },
  'Forecast scenarios': { in: 2, carried: 2, reportedNotCarried: 0 },
 })
 assert.ok(preview.receipt.totals.every(row => row.actual === row.expected))
 assert.equal(preview.reconciliation.length, 1220)
 assert.ok(preview.reconciliation.every(row => row.difference === 0))
 const reviewed = { ...fixture, fingerprint: preview.fingerprint, acknowledgeUncarried: true }
 await h.kit('incumbent', 'commit', { ...reviewed, acknowledgeUncarried: false }, h.owner, 409)
 await h.kit('incumbent', 'commit', { ...reviewed, fingerprint: 'unreviewed' }, h.owner, 409)
 assert.deepEqual(await h.get('/api/easel/state'), before)
 const accepted = await h.kit('incumbent', 'commit', reviewed)
 const imported = performance.now()
 assert.equal(accepted.import.status, 'imported')
 assert.deepEqual(accepted.import.receipt, preview.receipt)
 const state = await h.get('/api/easel/state')
 assert.equal(state.moveImports.length, 1)
 assert.equal(state.scenarios.length - before.scenarios.length, 2)
 await proveLivePlan(accepted.import.scenarios, path => h.get(path), preview.reconciliation)

 const exported = await h.mf.dispatchFetch(h.origin + '/api/easel/export', { headers: { cookie: h.owner } })
 assert.equal(exported.status, 200)
 const archive = await JSZip.loadAsync(await exported.arrayBuffer())
 const manifest = JSON.parse(await archive.file('manifest.json').async('string'))
 const originals = manifest.originals.filter(original => original.jobId === accepted.job.id)
 assert.equal(originals.length, fixture.files.length)
 const archivedBytes = await Promise.all(originals.map(original => archive.file(original.path).async('base64')))
 assert.deepEqual(archivedBytes.sort(), fixture.files.map(file => file.base64).sort())

 const replay = await h.kit('incumbent', 'preview', fixture)
 assert.equal(replay.status, 'imported')
 assert.equal(replay.replayed, true)
 assert.deepEqual(replay.receipt, preview.receipt)
 assert.equal((await h.kit('incumbent', 'commit', reviewed)).replayed, true)
 const renamed = { ...fixture, files: [{ ...fixture.files[0], name: 'Copy.csv' }] }
 await h.kit('incumbent', 'preview', renamed, h.owner, 409)
 await h.kit('incumbent', 'preview', {
  ...fixture, files: [{ name: 'Changed.csv', text: "Revenue,Jan '27\nDifferent line,1\nTotals,1\n", version: fixture.files[0].version }],
 }, h.owner, 409)
 assert.deepEqual(await h.get('/api/easel/state'), state)
 assert.equal(h.messages.length, 0)
 t.diagnostic(`Start and setup ${Math.round(previewed-started)} ms including preview; reviewed acceptance ${Math.round(imported-previewed)} ms including refusal checks`)

 const other = await harness()
 t.after(() => other.close())
 await other.command('workspace', { name: 'Independent buyer', currency: 'USD', fiscalYearStart: 1, planStart: '2027-01' })
 await other.kit('incumbent', 'status', { id: accepted.import.id }, other.owner, 404)
 const independent = await other.kit('incumbent', 'preview', fixture)
 assert.equal(independent.ready, true)
 assert.equal(independent.replayed, undefined)
 assert.equal((await other.get('/api/easel/state')).moveImports.length, 0)

 const undone = await h.kit('incumbent', 'undo', { id: accepted.import.id })
 assert.equal(undone.import.status, 'undone')
 for (const scenario of accepted.import.scenarios) await h.get(`/api/easel/scenario/${scenario}`, h.owner, 404)
 assert.equal((await h.kit('incumbent', 'preview', fixture)).ready, true)
})

test('MOVE-006 rejects invalid monthly data and reports nonmonthly values and unreconciled section totals', async t => {
 const h = await harness()
 t.after(() => h.close())
 await h.command('workspace', { name: 'Cascadia Instrument Works', currency: 'USD', fiscalYearStart: 1, planStart: '2027-01' })
 const req = text => ({ provider: 'liveplan', files: [{ name: 'Revenue.csv', version: 'Operating plan', text }], options: { currency: 'USD' } })
 const valid = req("Revenue,Jan '27\nService,6\nTotals,6\n")
 await h.kit('incumbent', 'preview', { ...valid, options: { currency: 'USD', tables: 1 } }, h.owner, 400)
 const duplicateMonth = req("Revenue,Jan '27,January 2027\nService,5,5\nTotals,5,5\n")
 await h.kit('incumbent', 'preview', duplicateMonth, h.owner, 400)
 const partial = req("Revenue,Jan '27\nService,5\nTotals,5\n")
 const secondPart = { name: 'Second period.csv', version: 'Operating plan', text: "Revenue,Feb '27\nService,6\nTotals,6\n" }
 const multiple = { ...partial, files: [...partial.files, secondPart] }
 const multiplePreview = await h.kit('incumbent', 'preview', multiple)
 assert.equal(multiplePreview.ready, true)
 assert.equal(multiplePreview.receipt.counts['Revenue rows'].carried, 2)
 await h.kit('incumbent', 'preview', { ...partial, files: [...partial.files, { ...secondPart, text: partial.files[0].text }] }, h.owner, 400)
 await h.kit('incumbent', 'preview', req("Revenue,Jan '27\nService,=1+5\nTotals,6\n"), h.owner, 400)
 await h.kit('incumbent', 'preview', req("Revenue,Jan '27\nService,6,7\nTotals,6\n"), h.owner, 400)
 const annual = await h.kit('incumbent', 'preview', req('Revenue,2027\nService,75\nTotals,75\n'))
 assert.equal(annual.ready, false)
 assert.ok(annual.unmapped.some(row => row.reason.includes('Annual')))
 assert.equal(annual.receipt.counts['Forecast value slots'].reportedNotCarried, 2)
 const subtotal = req("Revenue,Jan '27,Jan '28\nGroup,4,5\nService,4,5\nTotals,4,5\n")
 const unreconciled = await h.kit('incumbent', 'preview', subtotal)
 assert.equal(unreconciled.ready, false)
 assert.deepEqual(unreconciled.receipt.totals, [{ location: "Revenue.csv:4:Jan '27", expected: 400, actual: 800 }])
 const reviewed = await h.kit('incumbent', 'preview', { ...subtotal, options: { ...subtotal.options, subtotalRows: { 'Revenue.csv': [2] } } })
 assert.equal(reviewed.ready, true)
 assert.ok(reviewed.unmapped.some(row => row.reason.includes('outside')))
 const directLabor = req("Direct Costs,Jan '27\nComponents,70\nDirect Labor,50\nNamed crew,50\nTotals,120\n")
 const laborPreview = await h.kit('incumbent', 'preview', directLabor)
 assert.equal(laborPreview.ready, true)
 assert.equal(laborPreview.receipt.counts['Direct Costs rows'].carried, 2)
 assert.ok(laborPreview.unmapped.some(row => row.location === 'Revenue.csv:4' && row.reason.includes('aggregate')))
 assert.ok(laborPreview.created.every(row => row.name !== 'Named crew'))
 const viewer = await h.person('reviewer@example.test', 'viewer')
 const finance = await h.person('planner@example.test', 'finance', [], false)
 for (const cookie of [viewer, finance]) {
  await h.kit('incumbent', 'preview', valid, cookie, 403)
  await h.kit('incumbent', 'commit', valid, cookie, 403)
 }
 const signedOut = await h.send('/api/easel/import/incumbent/preview', subtotal, '')
 assert.equal(signedOut.status, 401)
 assert.equal((await h.get('/api/easel/state')).moveImports.length, 0)
})

test('MOVE-006 every supported section reconciles and imported lines coexist with native lines', async t => {
 const h = await harness()
 t.after(() => h.close())
 await h.command('workspace', { name: 'Bicycle shop', currency: 'USD', fiscalYearStart: 1, planStart: '2023-01' })
 // The first three months in LivePlan's published monthly spreadsheet example.
 const revenue = { name: 'Revenue.csv', version: 'Base', text: "Revenue,Jan '23,Feb '23,Mar '23\nNew Bikes,139200,139200,139200\nClothing,43200,44600,52800\nUsed Bikes,9600,9600,18000\nRepair and Service,0,0,0\nAccessories and Parts,0,0,0\nUniversity Patrol Service Contract,2250,2100,2250\nSubscription,4850,7059,9135\nTotals,199100,202559,221385\n" }
 const bundle = files => ({ provider: 'liveplan', options: { currency: 'USD' }, files })
 await t.test('a second section with no transferable detail cannot lose its booked total', async () => {
  const files = [revenue, { name: 'Expenses.csv', version: 'Base', text: "Expenses,Jan '23\nRent,\nTotals,1234.56\n" }]
  const body = bundle(files)
  const p = await h.kit('incumbent', 'preview', body)
  assert.equal(p.ready, false)
  assert.deepEqual(p.receipt.totals.at(-1), { location: "Expenses.csv:3:Jan '23", expected: 123456, actual: 0 })
  await h.kit('incumbent', 'commit', { ...body, fingerprint: p.fingerprint, acknowledgeUncarried: true }, h.owner, 409)
  assert.equal((await h.get('/api/easel/state')).moveImports.length, 0)
 })
 await t.test('a column outside the monthly format stays out even when it starts with a month', async () => {
  const body = bundle([{ ...revenue, text: "Revenue,Jan '23,Januarybudget 23\nService,8,900\nTotals,8,900\n" }])
  const p = await h.kit('incumbent', 'preview', body)
  assert.equal(p.ready, true)
  assert.deepEqual(p.receipt.counts['Forecast value slots'], { in: 4, carried: 1, reportedNotCarried: 3 })
  assert.equal(p.reconciliation.length, 1)
 })
 await t.test('a source label that already exists keeps both native lines and their types', async () => {
  const existing = await h.command('line', { name: 'New Bikes', type: 'operating-expense' })
  const body = bundle([revenue])
  const p = await h.kit('incumbent', 'preview', body)
  assert.equal(p.ready, true)
  assert.deepEqual(p.receipt.totals.map(row => row.actual), [19910000, 20255900, 22138500])
  const accepted = await h.kit('incumbent', 'commit', { ...body, fingerprint: p.fingerprint, acknowledgeUncarried: true })
  const view = await h.get('/api/easel/scenario/' + accepted.import.scenarios[0])
  const bikes = view.inputs.schedule.find(row => row.name === 'New Bikes')
  assert.equal(bikes.values['2023-01'], 13920000)
  assert.notEqual(bikes.line, existing.id)
  assert.equal(view.lines.find(line => line.id === bikes.line).type, 'revenue')
  assert.equal(view.lines.find(line => line.id === existing.id).type, 'operating-expense')
 })
 await t.test('a long original schedule label survives an ordinary edit and undo retains that edit', async () => {
  const label = 'Original label with accents • '.repeat(9).trim()
  const body = { ...bundle([{ name: 'Long.csv', version: 'Long', text: "Revenue,Jan '23\n" + label + ",5\nTotals,5\n" }]),
   mapping: { levels: { company: { name: 'Long scenario' } } } }
  const p = await h.kit('incumbent', 'preview', body)
  const accepted = await h.kit('incumbent', 'commit', { ...body, fingerprint: p.fingerprint, acknowledgeUncarried: true })
  const path = '/api/easel/scenario/' + accepted.import.scenarios[0]
  const [schedule] = (await h.get(path)).inputs.schedule
  const edited = await h.command('schedule', { id: schedule.id, scenario: schedule.scenario, line: schedule.line,
   department: schedule.department, name: schedule.name, values: { '2023-01': '7.50' } })
  assert.equal(edited.name, label)
  assert.deepEqual(edited.provenance, schedule.provenance)
  await h.kit('incumbent', 'undo', { id: accepted.import.id })
  assert.equal((await h.get(path)).inputs.schedule[0].values['2023-01'], 750)
  await h.kit('incumbent', 'preview', { ...body, mapping: { levels: { company: schedule.department } } }, h.owner, 409)
 })
})

test('MOVE-006 provisions only reviewed access and accounts for identity conflicts on replay', async t => {
 const idp = fakeIdentityProvider()
 const h = await harness({ bindings: idp.bindings, outbound: idp.provider })
 t.after(() => h.close())
 await h.command('workspace', { name: 'Cascadia', currency: 'USD', fiscalYearStart: 1, planStart: '2027-01' })
 const { id: department } = await h.command('department', { name: 'Sales' })
 const request = async (path, payload) => {
  if (!path.startsWith('/scim/v2/')) return payload ? h.command('member', payload) : h.get(path)
  const response = await h.mf.dispatchFetch(h.origin + path, {
   method: payload ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + idp.bearer, 'content-type': 'application/scim+json' },
   ...(payload ? { body: JSON.stringify(payload) } : {}),
  })
  assert.ok(response.ok, `SCIM returned ${response.status}`)
  return response.json()
 }
 const move = async (roster, apply = true) => {
  const options = { roster, department, request }
  const preview = await moveLivePlanAccess(options)
  return apply ? moveLivePlanAccess({ ...options, apply, fingerprint: preview.fingerprint }) : preview
 }
 const row = id => ({ id, email: id + '@example.test', name: id, status: 'active', role: 'contributor', actualsAccess: true })
 await t.test('roster commit is bound to the reviewed people, eligibility and department', async () => {
  const first = row('reviewed'), second = row('unreviewed-person')
  const options = { roster: [first], department, request }
  const preview = await moveLivePlanAccess(options)
  await assert.rejects(moveLivePlanAccess({ ...options, roster: [second], apply: true, fingerprint: preview.fingerprint }))
  assert.ok(!(await h.get('/api/easel/state')).members.some(m => m.email === second.email))
  await assert.rejects(moveLivePlanAccess({ ...options, apply: true }))
  const result = await moveLivePlanAccess({ ...options, apply: true, fingerprint: preview.fingerprint })
  assert.equal(result.carried, 1)
  const replay = await moveLivePlanAccess({ ...options, apply: true, fingerprint: preview.fingerprint })
  assert.equal(replay.rows[0].carried, 'existing')
  await h.command('pay-detail', { email: first.email, granted: true })
  await assert.rejects(moveLivePlanAccess({ ...options, apply: true, fingerprint: preview.fingerprint }))
 })
 await t.test('missing or denied actuals permission never activates a contributor', async () => {
  const before = await h.get('/api/easel/state')
  const receipt = await move([{ ...row('limited'), actualsAccess: false }, { ...row('unreviewed'), actualsAccess: undefined }])
  assert.deepEqual([receipt.in, receipt.carried, receipt.reportedNotCarried], [2, 0, 2])
  assert.deepEqual(await h.get('/api/easel/state'), before)
 })
 await t.test('changing duplicate observation order preserves the provisioned source identity', async () => {
  const first = row('duplicate'), second = { ...first, id: 'repeated' }
  assert.equal((await move([first, second])).carried, 1)
  const before = await h.get('/api/easel/state')
  const replay = await move([second, first])
  assert.equal(replay.rows.find(r => r.id === first.id).carried, 'existing')
  assert.deepEqual(await h.get('/api/easel/state'), before)
 })
 await t.test('an external ID already owned by another email is reported before provisioning', async () => {
  const old = row('transferred')
  await move([old])
  const changed = { ...old, email: 'another@example.test' }
  assert.equal((await move([changed], false)).carried, 0)
  const receipt = await move([changed, row('following')])
  assert.deepEqual([receipt.in, receipt.carried, receipt.reportedNotCarried], [2, 1, 1])
  const people = (await h.get('/api/easel/state')).members
  assert.ok(!people.some(m => m.email === changed.email))
  assert.ok(people.some(m => m.email === 'following@example.test' && m.active))
 })
 await t.test('existing pay or group grants require owner review before accepting the membership', async () => {
  const person = row('extra-grant')
  await move([person])
  await h.command('pay-detail', { email: person.email, granted: true })
  assert.equal((await move([person])).carried, 0)
  await h.command('pay-detail', { email: person.email, granted: false })
  await h.command('group-save', { name: 'Model administrators', members: [person.email], capabilities: ['model-structure'] })
  assert.equal((await move([person])).carried, 0)
 })
 await t.test('a promoted SCIM operator is an access conflict even when its planning membership matches', async () => {
  const person = row('promoted')
  await move([person])
  const operators = await h.get('/auth/operators')
  const operator = operators.find(op => op.email === person.email)
  const changed = await h.send('/auth/operator/role', { operatorId: operator.id, role: 'admin' }, h.owner)
  assert.equal(changed.status, 200)
  const receipt = await move([person])
  assert.equal(receipt.carried, 0)
  const effective = await h.get('/api/easel/access-report')
  assert.equal(effective.people.find(p => p.email === person.email).role, 'finance')
 })
 await t.test('a grant added after reviewing the staged membership fences the roster update', async () => {
  const person = row('staged')
  await request('/scim/v2/Users', { userName: person.email, displayName: person.name, externalId: person.id, active: true })
  const before = (await h.get('/api/easel/state?memberRevisions=1')).members.find(m => m.email === person.email)
  await h.command('pay-detail', { email: person.email, granted: true })
  await h.command('member', { email: person.email, name: person.name, role: 'contributor', departments: [department],
   groupOnly: false, active: true, expectedRevision: before.revision, requirePlainAccess: true }, h.owner, 409)
  const after = (await h.get('/api/easel/state')).members.find(m => m.email === person.email)
  assert.ok(after.groupOnly && after.payDetail)
 })
 await t.test('a removed source collaborator with active destination access is flagged for review', async () => {
  const person = row('formerly-active')
  await move([person])
  const before = await h.get('/api/easel/state')
  const receipt = await move([{ ...person, status: 'removed' }])
  assert.equal(receipt.carried, 0)
  assert.equal(receipt.rows[0].destinationActive, true)
  assert.deepEqual(await h.get('/api/easel/state'), before)
 })
 assert.equal(h.messages.length, 0)
})
