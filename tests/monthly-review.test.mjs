import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'
import { convertV4MiniflareOptions, Miniflare } from 'miniflare'
import { unstable_splitSqlQuery } from 'wrangler'
import { evaluate, proveFormulas, readWorkbook } from './spreadsheet-proof.mjs'

// Only a disposable D1 binding. Seed two captures like the ones read by Review,
// without running an approval, a close or a publication.
async function projection(t) {
 const dir = await mkdtemp(join(tmpdir(), 'easel-review-'))
 const mf = new Miniflare({ ...convertV4MiniflareOptions({
  host: '127.0.0.1', port: 0, modules: true, script: 'export default {}', d1Databases: { DB: 'easel' },
 }), resourcePersistencePath: dir })
 t.after(async () => { await mf.dispose(); await rm(dir, { recursive: true, force: true }) })
 const db = await mf.getD1Database('DB')
 for (const file of ['0006_import_kit', '0007_easel', '0019_calculation_jobs']) {
  const sql = await readFile(`migrations/core/${file}.sql`, 'utf8')
  await db.batch(unstable_splitSqlQuery(sql).map(statement => db.prepare(statement)))
 }
 const outfile = join(dir, 'review.cjs')
 await build({ platform: 'node', target: 'node22', bundle: true, outfile, stdin: { resolveDir: process.cwd(), contents: `
  export { put, get } from './src/easel/types'
  export { model } from './src/easel/model'
  export { copyInputs, plan } from './src/easel/plan'
  export { readActuals } from './src/easel/actuals'
  export { workingCalculation } from './src/easel/calculation'
  export { sha256, snapshot } from './src/easel/store'
  export { variance } from './src/easel/review'
  export { varianceWorkbook } from './src/easel/report-workbooks'
  export { packNumbers } from './src/easel/pack-body'
  export { renderPack } from './src/easel/pack-formats'
  export { parseCsv } from './src/easel/csv'
 ` } })
 return { db, ...createRequire(import.meta.url)(outfile) }
}

test('EASEL-013 one rescheduled expense reconciles to signed rows, distinct kept revisions and the original download', async t => {
 const { db, put, get, model, copyInputs, plan, readActuals, workingCalculation, sha256, snapshot, variance, varianceWorkbook, packNumbers, renderPack, parseCsv } = await projection(t)
 const s = new Map(), c = { db, s, x: { role: 'finance', departments: [] }, activity: [] }
 const first = '2026-12', second = '2027-01', at = '2027-02-15T12:00:00Z'
 const workspace = { name: 'Sample workshop', currency: 'USD', fiscalYearStart: 12, planStart: first, horizon: 12, calendar: '4-4-5', retailStartDate: '2026-12-20' }
 put(s, 'workspace', 'main', workspace)
 put(s, 'line', 'supplies', { name: 'Supplies', type: 'operating-expense' })
 put(s, 'department', 'studio', { name: 'Studio' })
 put(s, 'account-map', '607', { target: 'supplies' })
 put(s, 'department-map', 'Studio', { department: 'studio' })
 const file = await readActuals({ filename: 'sample.csv', dateFormat: 'YYYY-MM-DD', csv: [
  'Date,Account,Department,Amount', '2027-01-16,607,Studio,64.10', '2027-01-17,607,Studio,240.35',
  '2027-02-13,607,Studio,70.20', '2027-02-13,607,Studio,-6.10', '2027-02-14,607,Studio,88.00',
 ].join('\n') }, workspace)
 assert.deepEqual(file.rejected, [])
 const destination = 'actuals:sample'
 put(s, 'batch', 'sample', { destination, status: 'accepted', file: file.file, sha256: file.sha, periods: [first, second, '2027-02'], accepted: file.normal.length })
 for (const r of file.normal) {
  await db.prepare('INSERT INTO e_actuals(destination,id,revision,value,period,account,department,amount,fingerprint,row_no) VALUES(?,?,?,?,?,?,?,?,?,?)')
   .bind(destination, r.sourceId, '1', JSON.stringify({ ...r, file: file.file, batch: destination }), r.period, r.account, r.department, r.amount, r.fingerprint, r.line).run()
 }
 const capture = async (id, kind, scenario, body) => {
  const text = JSON.stringify(body)
  await db.prepare('INSERT INTO e_snapshots(id,kind,scenario,label,actor,at,sha256,body) VALUES(?,?,?,?,?,?,?,?)')
   .bind(id, kind, scenario, id, 'Sample', at, await sha256(text), text).run()
  return snapshot(db, id)
 }
 put(s, 'scenario', 'budget', { name: 'Budget', kind: 'budget', status: 'frozen', revision: 4 })
 const expense = { line: 'supplies', department: 'studio', scenario: 'budget', start: first }
 put(s, 'expense', 'paper', { ...expense, name: 'Paper', kind: 'one-off', amountCents: 24035, originId: 'paper' })
 put(s, 'expense', 'ink', { ...expense, name: 'Ink', kind: 'recurring', amountCents: 6410, originId: 'ink' })
 const budget = await capture('approved', 'approval', 'budget', { ...model(s, 'budget'), revision: 4, calculation: await workingCalculation(c, 'budget') })
 put(s, 'scenario', 'work', { name: 'Working', kind: 'forecast', status: 'working', revision: 1, budgetSnapshot: budget.id, priorForecasts: [] })
 copyInputs(s, 'budget', 'work')
 const working = () => model(s, 'work')
 const edit = (origin, amount, start) => plan(c, 'expense', { ...working().inputs.expense.find(e => e.originId === origin), start, amount })
 const keep = async month => {
  const scenario = get(s, 'scenario', 'work')
  const kept = await capture(`kept-${month}`, 'forecast', 'work', { ...working(), month, calculation: await workingCalculation(c, 'work') })
  put(s, 'scenario', 'work', { ...scenario, revision: scenario.revision + 1, actualsThrough: month, priorForecasts: [...scenario.priorForecasts, { month, snapshot: kept.id }] })
  return kept
 }
 await edit('ink', '75.70', first)
 const original = await keep(first)
 await assert.rejects(variance(c, '2026-13'), /YYYY-MM/)
 await assert.rejects(variance(c, '2026-11'), /inside this forecast/)
 await assert.rejects(variance(c, second), /not closed/)
 const { numbers } = await packNumbers(c, { forecast: 'work', month: first })
 const pack = await capture('first-pack', 'pack', 'work', { ...numbers, month: first, publishedBy: { name: 'Sample' }, publishedAt: at, decisions: [] })
 const download = renderPack(pack, 'csv')
 await edit('paper', '240.35', second)
 const moved = await variance(c, first)
 assert.deepEqual(moved.rows[0].citations.map(r => r.line), [2])
 assert.match(moved.rows[0].planChanges[0], /Paper.*kept forecast.*working forecast/)
 assert.equal(working().inputs.expense.filter(e => e.originId === 'paper').length, 1)
 const pair = calc => [first, second].map(month => calc.lineTotals.supplies[month])
 assert.deepEqual(pair(budget.body.calculation), [30445, 6410])
 assert.deepEqual(pair(original.body.calculation), [31605, 7570])
 assert.deepEqual(pair(await workingCalculation(c, 'work')), [6410, 31605])
 const adjusted = await keep(second)
 assert.deepEqual(pair(adjusted.body.calculation), [6410, 31605])
 assert.deepEqual(pair(await workingCalculation(c, 'work')), [6410, 30445])
 const v = await variance(c, second), row = v.rows[0]
 assert.deepEqual([v.period.startDate, v.period.endDate], ['2027-01-17', '2027-02-13'])
 assert.deepEqual([v.keptForecast.actualsThroughDate, v.forecast.actualsThroughDate], ['2027-01-16', '2027-02-13'])
 assert.deepEqual([v.budget.revision, v.keptForecast.revision, v.forecast.revision], [4, 4, 5])
 assert.deepEqual([row.actual, row.budget, row.variance, row.priorForecast, row.forecastVariance], [30445, 6410, 24035, 31605, -1160])
 assert.match(row.hypotheses[0], /Paper.*hypothesis/)
 assert.equal(row.explanation, null)
 const book = await readWorkbook(varianceWorkbook(v))
 proveFormulas(book)
 const rows = book.getWorksheet('Accepted rows'), report = book.getWorksheet('Variances')
 assert.deepEqual(rows.getColumn(9).values.slice(3), [24035, 7020, -610])
 assert.deepEqual(['E3', 'G3', 'K3', 'L3'].map(address => evaluate(report, address)), [24035, -1160, 30445, 0])
 assert.match(JSON.stringify(book.getWorksheet('Review basis').getSheetValues()), /Unconfirmed hypothesis/)
 for (const sn of [budget, original, adjusted, pack]) assert.deepEqual(await snapshot(db, sn.id), sn)
 assert.equal(renderPack(await snapshot(db, pack.id), 'csv'), download)
 const csv = parseCsv(download), cells = csv.rows.find(r => r.cells[0] === 'variance').cells
 assert.deepEqual(['month', 'actual', 'budget', 'variance', 'prior_forecast', 'forecast_variance', 'kept_revision', 'evidence'].map(h => cells[csv.headers.indexOf(h)]),
  [first, '64.10', '304.45', '-240.35', '316.05', '-251.95', '2', 'sample.csv line 2'])
})
