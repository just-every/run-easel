import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { harness } from './harness.mjs'
import { moveFixture } from './move-fixtures.mjs'

const route = '/api/easel/import/incumbent'
const setup = (h, name) => h.command('workspace', { name, currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })

test('SAP CSV previews and reconciles monthly facts before accepting, deduplicating and undoing', async t => {
 const h = await harness()
 t.after(() => h.close())
 await setup(h, 'Northstar Software')
 const viewer = await h.person('sap-viewer@example.test', 'viewer')
 const before = await h.get('/api/easel/state')
 const fixture = await moveFixture('sap-planning')
 const preview = await h.kit('incumbent', 'preview', fixture)
 assert.equal(preview.ready, true)
 assert.deepEqual(await h.get('/api/easel/state'), before)
 assert.deepEqual(preview.versions.map(v => [v.sourceVersion, v.name]), [['public.Budget', 'Budget'], ['public.Forecast', 'Forecast']])
 assert.deepEqual(preview.created.filter(r => r.kind === 'department').map(r => r.name), ['Commercial, North', 'Équipe "Nord"'])
 assert.deepEqual(preview.created.filter(r => r.kind === 'line').map(r => r.name), ['Subscription revenue', 'Marketing programs'])
 assert.equal(preview.reconciliation.length, 15)
 assert.ok(preview.reconciliation.every(r => r.difference === 0))
 const monthly = (version, account, level) => preview.reconciliation.filter(r => r.version === version && r.account === account && r.level === level).map(r => [r.month, r.exported])
 assert.deepEqual(monthly('public.Budget', '400100', 'CC_NORTH'), [['2026-01', 12635025], ['2026-02', 13321570], ['2026-03', 14125000]])
 assert.deepEqual(monthly('public.Budget', '620200', 'CC_NORTH'), [['2026-01', 1804554], ['2026-02', 0], ['2026-03', -72540]])
 assert.deepEqual(monthly('public.Budget', '400100', 'CC_NORDE'), [['2026-01', 4528176], ['2026-02', 4801964], ['2026-03', 5168000]])
 assert.deepEqual(monthly('public.Forecast', '620200', 'CC_NORTH'), [['2026-01', 1762951], ['2026-02', 1835982], ['2026-03', 1912069]])
 assert.deepEqual(preview.unmapped.map(row => row.location), ['FY26-FactData.csv:Comment', 'FY26-FactData.csv:CostCenterDescription', 'FY26-FactData.csv:11', 'FY26-FactData.csv:17'])
 assert.match(preview.unmapped[2].reason, /Blank SAP amount/)
 assert.match(preview.unmapped[3].reason, /Repeated SAP fact.*:16/)

 const safe = await h.kit('incumbent', 'preview', fixture, viewer)
 assert.equal(safe.fingerprint, undefined)
 assert.equal(safe.unmapped, undefined)
 const reviewed = { ...fixture, fingerprint: preview.fingerprint }
 await h.kit('incumbent', 'commit', reviewed, viewer, 403)
 const renamed = { ...fixture, files: [{ ...fixture.files[0], name: 'Renamed.csv' }] }
 await h.kit('incumbent', 'commit', { ...renamed, fingerprint: preview.fingerprint }, h.owner, 409)
 const accepted = await h.kit('incumbent', 'commit', reviewed)
 assert.equal(accepted.import.status, 'imported')
 for (const scenario of accepted.import.scenarios) {
  const view = await h.get(`/api/easel/scenario/${scenario}`)
  for (const row of preview.reconciliation.filter(r => r.scenario === scenario)) {
   const cell = view.calculation.cells.find(c => c.line === row.line && c.department === row.department && c.month === row.month)
   assert.equal(cell?.amount ?? 0, row.exported)
  }
  assert.ok(view.inputs.schedule.every(s => s.provenance.locations.every(location => /FY26-FactData\.csv:\d+:SignedData/.test(location))))
 }
 const replay = await h.send(`${route}/commit`, reviewed, h.owner)
 assert.equal(replay.status, 409)
 assert.match(replay.text, /SAP CSV is already imported/)
 const changedMapping = { ...renamed.mapping, levels: {} }
 await h.kit('incumbent', 'preview', { ...renamed, mapping: changedMapping }, h.owner, 409)
 const overlapping = { ...renamed, files: [...renamed.files, { name: 'Second-Part.csv', text: 'VersionID,DateID,AccountID,CostCenterID,CompanyCodeID,CurrencyID,SignedData\npublic.Budget,202604,400100,CC_NORTH,1000,USD,121141.18\n' }] }
 await h.kit('incumbent', 'preview', overlapping, h.owner, 409)
 assert.equal((await h.get('/api/easel/state')).moveImports.length, 1)

 assert.equal((await h.kit('incumbent', 'undo', { id: accepted.import.id })).import.status, 'undone')
 for (const scenario of accepted.import.scenarios) await h.get(`/api/easel/scenario/${scenario}`, h.owner, 404)
 const afterUndo = await h.kit('incumbent', 'preview', renamed)
 assert.equal(afterUndo.ready, true)
 assert.equal((await h.kit('incumbent', 'commit', { ...renamed, fingerprint: afterUndo.fingerprint })).import.status, 'imported')
})

test('SAP import stays in its installation and rejects foreign entities, currencies and malformed facts', async t => {
 const first = await harness()
 t.after(() => first.close())
 const second = await harness()
 t.after(() => second.close())
 await setup(first, 'Northstar Software')
 await setup(second, 'Harbor Analytics')
 const fixture = await moveFixture('sap-planning')
 const csv = await readFile(new URL('../fixtures/sap-planning/FY26-FactData.csv', import.meta.url), 'utf8')
 const before = await first.get('/api/easel/state')
 const invalid = [
  [csv.replace(',1000,USD,126350.25', ',2000,USD,126350.25'), /\.csv:2: SAP company differs/],
  [csv.replace(',1000,USD,126350.25', ',1000,EUR,126350.25'), /\.csv:2: SAP row currency must match USD/],
  [csv.replace('public.Budget,202601', 'public.Budget,202613'), /\.csv:2: SAP Date must be a calendar month/],
  [csv.replace('126350.25', '126350.251'), /\.csv:2: SAP amount must be an unformatted decimal/],
  [csv.replace(/(18359\.82[^\n]*\n.*)18359\.82/, (_, preceding) => `${preceding}18999.99`), /\.csv:17: multiple distinct SAP facts/],
  [csv.replace('133215.7000,', '133215.7000,"broken'), /\.csv: CSV/],
 ]
 for (const [text, message] of invalid) {
  const response = await first.send(`${route}/preview`, { ...fixture, files: [{ name: 'Broken.csv', text }] }, first.owner)
  assert.equal(response.status, 400, response.text)
  assert.match(response.text, message)
 }
 assert.deepEqual(await first.get('/api/easel/state'), before)
 const preview = await first.kit('incumbent', 'preview', fixture)
 const reviewed = { ...fixture, fingerprint: preview.fingerprint }
 const accepted = await first.kit('incumbent', 'commit', reviewed)
 const secondBefore = await second.get('/api/easel/state')
 await second.kit('incumbent', 'status', { id: accepted.import.id }, second.owner, 404)
 await second.get(`/api/easel/scenario/${accepted.import.scenarios[0]}`, second.owner, 404)
 const foreignMapping = { ...fixture, mapping: { ...fixture.mapping, accounts: { ...fixture.mapping.accounts, '400100': preview.reconciliation[0].line } } }
 await second.kit('incumbent', 'preview', foreignMapping, second.owner, 404)
 assert.deepEqual(await second.get('/api/easel/state'), secondBefore)

 const otherPreview = await second.kit('incumbent', 'preview', fixture)
 const otherImport = await second.kit('incumbent', 'commit', { ...fixture, fingerprint: otherPreview.fingerprint })
 assert.equal(otherImport.import.status, 'imported')
 await second.kit('incumbent', 'undo', { id: otherImport.import.id })
 assert.equal((await first.kit('incumbent', 'status', { id: accepted.import.id })).import.status, 'imported')
})

test('SAP recognizes the documented fact-data response CSV and reports an incomplete page', async t => {
 const h = await harness()
 t.after(() => h.close())
 await setup(h, 'Harbor Analytics')
 const factData = 'Version,Date,Account,SignedData,nextLink\npublic.Actual,202601,400100,83042.55,\n'
 const request = {
  provider: 'sap-planning', files: [{ name: 'FactData.csv', text: factData }], options: { currency: 'USD' },
  mapping: { levels: { company: 'create' }, accounts: { '400100': { name: 'Services', type: 'revenue' } } },
 }
 const preview = await h.kit('incumbent', 'preview', request)
 assert.equal(preview.ready, true)
 assert.equal(preview.reconciliation[0].exported, 8304255)
 assert.equal(preview.reconciliation[0].level, 'company')
 const incomplete = { ...request, files: [{ name: 'FactData.csv', text: factData + ',,,,/providers/example/FactData?nextEntity=2\n' }] }
 const response = await h.send(`${route}/preview`, incomplete, h.owner)
 assert.equal(response.status, 400)
 assert.match(response.text, /additional pages/)
 assert.doesNotMatch(response.text, /nextEntity/)
})
