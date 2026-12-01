import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import JSZip from 'jszip'
import { harness } from './harness.mjs'

const name = 'ExportedData_Account.1-1.csv'
const fixture = file => readFile(new URL(`../fixtures/oracle-planning/${file}`, import.meta.url), 'utf8')
const period = { currency: 'USD', fiscalYearStart: 7, planStart: '2026-07' }
const records = async h => (await h.db.batch(['e_records', 'ik_jobs'].map(table => h.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`)))).map(r => r.results)

test('Oracle Planning ZIP and CSV move in as reconciled monthly scenarios and stay in the signed-in company', async t => {
 const h = await harness(); t.after(() => h.close())
 const other = await harness(); t.after(() => other.close())
 await h.command('workspace', { ...period, name: 'Nordik' })
 await other.command('workspace', { ...period, name: 'Southbank' })
 const foreignDepartment = await other.command('department', { name: 'Foreign department' })
 const existingDepartment = await h.command('department', { name: 'Ventes Québec' })
 const before = await records(h), otherBefore = await records(other)

 const [csv, recipe] = await Promise.all([fixture(name), fixture('manifest.json').then(JSON.parse)])
 recipe.mapping.levels['Ventes Québec'] = existingDepartment.id
 const archive = new JSZip().file(name, csv)
 const base64 = await archive.generateAsync({ type: 'base64', compression: 'DEFLATE' })
 const zip = { ...recipe, files: [{ name: 'ExportedData.zip', base64 }] }
 const extracted = { ...recipe, files: [{ name, text: csv }] }
 const preview = await h.kit('incumbent', 'preview', zip)
 assert.ok(preview.ready)
 assert.deepEqual(await records(h), before, 'Preview leaves the model and journal unchanged')
 assert.deepEqual(preview.versions.map(v => v.name), ['Plan · Working', 'Prévision · Working'])
 assert.ok(preview.reconciliation.every(r => r.exported === r.imported && r.status === 'reconciled'))
 assert.equal(preview.reconciliation.length, 35)
 assert.equal(preview.unmapped.filter(r => r.reason.startsWith('Repeated Oracle cell')).length, 4)
 assert.ok(preview.unmapped.some(r => r.location.endsWith(':YearTotal')))
 assert.ok(preview.unmapped.some(r => r.location.endsWith(':Q3')))
 const exact = await h.kit('incumbent', 'preview', extracted)
 assert.equal(exact.id, preview.id, 'The downloaded and extracted versions identify the same source')
 assert.notEqual(exact.fingerprint, preview.fingerprint, 'The reviewed fingerprint binds the uploaded original')
 await h.kit('incumbent', 'commit', { ...extracted, fingerprint: preview.fingerprint }, h.owner, 409)

 const substitutions = [
  [csv.replace('125000.50', '125000.51'), /:15:Jul.*conflicts with Oracle cell.*:2:Jul/],
  [csv.replace('125000.50', '125000.501'), /:2:Jul.*at most two places/],
  [csv.replace('Nordik', 'Southbank'), /:2.*expected only the Oracle Company member Nordik/],
  [csv.replace('FY27,Plan', ',Plan'), /:2.*blank member/],
 ]
 for (const [modified, diagnostic] of substitutions) {
  const rejected = await h.kit('incumbent', 'preview', { ...recipe, files: [{ name, text: modified }] }, h.owner, 400)
  assert.match(JSON.stringify(rejected), diagnostic)
 }
 const foreign = structuredClone(zip)
 foreign.mapping.levels['Ventes Québec'] = foreignDepartment.id
 await h.kit('incumbent', 'preview', foreign, h.owner, 404)
 await h.kit('incumbent', 'commit', { ...zip, fingerprint: preview.fingerprint }, other.owner, 401)
 assert.deepEqual(await records(h), before)
 assert.deepEqual(await records(other), otherBefore)

 const accepted = await h.kit('incumbent', 'commit', { ...zip, fingerprint: preview.fingerprint })
 assert.equal(accepted.import.status, 'imported')
 const state = await h.get('/api/easel/state')
 const [plan, forecast] = await Promise.all(accepted.import.scenarios.map(id => h.get(`/api/easel/scenario/${id}`)))
 const line = name => state.lines.find(item => item.name === name).id
 const values = (view, account, department = existingDepartment.id) => view.inputs.schedule.find(s => s.line === line(account) && s.department === department)?.values
 assert.deepEqual(values(plan, 'Subscription revenue'), { '2026-07': 12500050, '2026-08': 13050075, '2026-09': 14125025, '2027-01': 15150050 })
 assert.deepEqual(values(forecast, 'Subscription revenue'), { '2026-07': 12000050, '2026-08': 12300075, '2026-09': 13125025 })
 assert.deepEqual(values(plan, 'Services revenue'), { '2026-07': 987500, '2026-09': 1120050 })
 assert.deepEqual(values(plan, 'Vendor credits'), { '2026-07': -25025, '2026-08': -13000 })
 assert.equal(values(plan, 'Software and tools')['2026-08'], 0)
 const engineering = state.departments.find(d => d.name === 'Ingénierie').id
 assert.equal(values(plan, 'Cloud hosting', engineering)['2026-08'], 1210025)
 assert.ok(plan.inputs.schedule.some(s => s.provenance.locations.includes(`ExportedData.zip!${name}:2:Jan`)))

 const imported = await records(h)
 await h.kit('incumbent', 'commit', { ...zip, fingerprint: preview.fingerprint }, h.owner, 409)
 const renamed = { ...extracted, files: [{ name: 'Renamed.csv', text: csv }] }
 renamed.mapping = { ...recipe.mapping, accounts: { ...recipe.mapping.accounts, '4000': line('Subscription revenue') } }
 assert.match(JSON.stringify(await h.kit('incumbent', 'preview', renamed, h.owner, 409)), /already imported/)
 assert.deepEqual(await records(h), imported, 'Duplicate attempts leave all imported records unchanged')
 for (const id of accepted.import.scenarios) await other.get(`/api/easel/scenario/${id}`, other.owner, 404)
 await other.kit('incumbent', 'status', { id: accepted.import.id }, other.owner, 404)
 assert.deepEqual(await records(other), otherBefore)

 const undone = await h.kit('incumbent', 'undo', { id: accepted.import.id })
 assert.equal(undone.import.status, 'undone')
 for (const id of accepted.import.scenarios) await h.get(`/api/easel/scenario/${id}`, h.owner, 404)
 assert.ok((await h.kit('incumbent', 'preview', extracted)).ready)
})
