import assert from 'node:assert/strict'
import test from 'node:test'
import JSZip from 'jszip'
import { performance } from 'node:perf_hooks'
import { harness } from './harness.mjs'
import { moveFixture } from './move-fixtures.mjs'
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
 const signedOut = await h.send('/api/easel/import/incumbent/preview', subtotal, '')
 assert.equal(signedOut.status, 401)
 assert.equal((await h.get('/api/easel/state')).moveImports.length, 0)
})
