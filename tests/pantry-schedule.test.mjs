import assert from 'node:assert/strict'
import test from 'node:test'
import { harness } from './harness.mjs'
import { pantryGrant, pantryProvider } from './pantry-provider.mjs'
import { readWorkbook } from './spreadsheet-proof.mjs'

test('CONNECT-005 Pantry schedule retains the last good ledger and opens one review for a closed-month correction', async t => {
 let now = '2026-03-07T10:00:00.000Z'
 const provider = pantryProvider()
 provider.accounts[0].name = 'Cash, "main"\naccount'
 const h = await harness({ now: () => now, outbound: provider.outbound, bindings: { PANTRY_ORIGIN: 'https://pantry.example.test' } })
 t.after(() => h.close())
 const connection = '/api/easel/connections/pantry'
 const post = async (op, values = {}, status = 200, cookie = h.owner) => {
  const r = await h.send(`${connection}/${op}`, values, cookie)
  assert.equal(r.status, status, r.text)
  return r.value
 }
 const run = async at => { now = at; await (await h.mf.getWorker()).scheduled({ cron: '*/15 * * * *' }) }
 const range = { from: '2026-01-01', to: '2026-01-31' }
 const importInput = async () => {
  const { fingerprint, sourceFingerprint } = await h.kit('pantry', 'preview', range)
  return { ...range, fingerprint, sourceFingerprint }
 }

 await h.command('workspace', { name: 'Harbour Services', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01', timeZone: 'America/Chicago' })
 const revenue = await h.command('line', { name: 'Services', type: 'revenue' })
 const department = await h.command('department', { name: 'Operations' })
 await h.command('department-map', { source: department.name, department: department.id })
 await h.command('account-map', { account: '1000', target: 'cash' })
 await h.command('account-map', { account: '4000', target: revenue.id })
 const viewer = await h.person('pantry-review-viewer@example.test', 'viewer')
 await post('connect', pantryGrant)
 await h.kit('pantry', 'commit', await importInput())
 const { results: accepted } = await h.db.prepare('SELECT value FROM e_actuals ORDER BY account').all()
 assert.deepEqual(accepted.map(({ value }) => {
  const row = JSON.parse(value)
  return [row.pantryAccount, row.accountName, row.accountType, row.pantryEntry, row.pantryLine, row.pantryRevision, row.sourceDimensions]
 }), provider.accounts.map((account, i) => [
  account.id, account.name, account.type, 'synthetic-easel-4', `synthetic-easel-${i + 5}`, provider.revision,
  { department: 'Operations', class: 'Operations', location: 'East', project: '' },
 ]))
 const budget = (await h.get('/api/easel/state')).scenarios.find(s => s.kind === 'budget')
 const { forecast } = await h.command('approve-budget', { scenario: budget.id, revision: budget.revision })
 const closed = await h.command('close-month', { scenario: forecast.id, month: '2026-01' })
 const keptId = closed.priorForecasts[0].snapshot
 const pack = await h.command('pack-create', { month: '2026-01' })
 const published = await h.command('pack-publish', { pack: pack.id })
 const packPath = `/api/easel/snapshot/${published.snapshot}`, keptPath = `/api/easel/snapshot/${keptId}`
 const beforePack = await h.get(packPath), beforeKept = await h.get(keptPath)
 const variancePath = '/api/easel/variance/2026-01'
 const variance = () => h.get(variancePath)
 const actual = async () => (await variance()).rows.find(row => row.line === revenue.id && row.department === department.id).actual
 assert.equal(await actual(), 10000)
 assert.deepEqual((await variance()).pantryFreshness, { stale: true, lastRefresh: null, coverage: null, message: null })

 const schedule = { cadence: 'nightly', fromMonth: '2026-01', consent: true }
 assert.equal((await h.get(connection)).schedule, 'manual')
 await post('schedule', { ...schedule, consent: false }, 400)
 await post('schedule', schedule, 403, viewer)
 await post('refresh', {}, 403, viewer)
 await h.get(connection, viewer, 403)
 await post('schedule', schedule)
 const baselineReads = provider.reads.length
 await run('2026-03-08T07:59:00.000Z')
 assert.equal(provider.reads.length, baselineReads)
 await run('2026-03-08T08:05:00.000Z')
 const good = await h.get(connection)
 assert.equal(good.timeZone, 'America/Chicago')
 assert.equal(good.scheduledAt, '2026-03-08T08:00:00.000Z')
 assert.equal(good.dispatchedAt, now)
 assert.equal(good.lastRefresh, now)
 assert.equal(good.stale, false)
 assert.equal(good.lastGood.rowCount, 2)
 assert.equal(good.lastGood.accountCount, 2)
 assert.equal(good.lastGood.to, '2026-03-08')
 assert.deepEqual(good.restatements, [])
 const current = (await variance()).pantryFreshness
 assert.deepEqual(current, { stale: false, lastRefresh: now, coverage: { from: '2026-01-01', to: '2026-03-08' }, message: null })
 assert.equal((await h.get(variancePath, viewer)).pantryFreshness, undefined)
 now = '2026-03-09T07:59:00.000Z'
 assert.equal((await h.get(connection)).stale, false, 'The source is current until the next local slot')
 now = '2026-03-09T08:00:00.000Z'
 assert.equal((await h.get(connection)).stale, true, 'The source becomes stale at the next local slot even without a new attempt')
 assert.deepEqual((await variance()).pantryFreshness, { ...current, stale: true })
 provider.status = 503
 const mailBeforeFailure = h.messages.length
 await run(now)
 const failed = await h.get(connection)
 assert.equal(failed.stale, true)
 assert.match(failed.error, /Pantry refused the read \(HTTP 503\)/)
 assert.equal(failed.lastRefresh, good.lastRefresh)
 assert.deepEqual(failed.lastGood, good.lastGood)
 assert.equal(await actual(), 10000)
 assert.deepEqual((await variance()).pantryFreshness, { ...current, stale: true, message: failed.error })
 const workbook = async cookie => {
  const response = await h.mf.dispatchFetch(h.origin + variancePath + '/document.xlsx', { headers: { cookie } })
  assert.equal(response.status, 200)
  return readWorkbook(await response.arrayBuffer())
 }
 const sheet = (await workbook(h.owner)).getWorksheet('Pantry freshness')
 assert.deepEqual(sheet.getRow(2).values.slice(1), ['Pantry ledger', 'Stale', current.lastRefresh, '2026-01-01', '2026-03-08', failed.error])
 assert.equal((await workbook(viewer)).getWorksheet('Pantry freshness'), undefined)
 const failedMail = h.messages.slice(mailBeforeFailure)
 assert.equal(failedMail.length, 1)
 assert.match(failedMail[0].text, /Pantry ledger refresh failed/)
 assert.match(failedMail[0].text, /HTTP 503/)
 assert.match(failedMail[0].text, /tab=settings&record=pantry/)
 assert.ok(!failedMail[0].text.includes(pantryGrant.key))
 const failedReads = provider.reads.length
 await run('2026-03-09T09:20:00.000Z')
 assert.equal(provider.reads.length, failedReads)
 assert.equal(h.messages.length, mailBeforeFailure + 1)

 provider.status = 200
 provider.amount = 15000
 provider.revision = 'synthetic-easel-revision-2'
 const mailBeforeCorrection = h.messages.length
 await run('2026-03-10T08:05:00.000Z')
 const corrected = await h.get(connection)
 assert.equal(corrected.stale, false)
 assert.equal(corrected.error, null)
 assert.equal(corrected.lastGood.changedRows, 2)
 assert.equal(corrected.restatements.length, 1)
 const [item] = corrected.restatements
 assert.equal(item.status, 'open')
 assert.equal(item.month, '2026-01')
 assert.deepEqual(item.reviewRange, range)
 assert.equal(item.accounts.find(a => a.code === '4000').line, revenue.name)
 assert.equal(item.accounts.find(a => a.code === '4000').cents, -5000)
 assert.deepEqual(item.publishedPacks.map(p => p.id), [pack.id])
 assert.deepEqual(item.keptForecasts.map(f => f.id), [keptId])
 assert.equal(h.messages.length, mailBeforeCorrection + 1)
 assert.ok(h.messages.at(-1).text.includes(`tab=settings&record=${item.id}`))
 const readsBeforeRace = provider.reads.length
 now = '2026-03-11T08:05:00.000Z'
 const worker = await h.mf.getWorker()
 await Promise.all([worker.scheduled({ cron: '*/15 * * * *' }), worker.scheduled({ cron: '*/15 * * * *' })])
 assert.equal(provider.reads.length - readsBeforeRace, 7, 'Concurrent cron invocations read one complete ledger')
 assert.deepEqual((await h.get(connection)).restatements, [item])
 assert.equal(h.messages.length, mailBeforeCorrection + 1)
 assert.deepEqual(await h.get(packPath), beforePack)
 assert.deepEqual(await h.get(keptPath), beforeKept)
 assert.equal(await actual(), 10000)

 const decision = { id: item.id, fingerprint: item.fingerprint }
 await h.kit('pantry', 'commit', await importInput(), h.owner, 409)
 await post('restatement', { ...decision, decision: 'approved' }, 403, viewer)
 await post('restatement', { ...decision, fingerprint: 'stale', decision: 'approved' }, 409)
 await post('restatement', { ...decision, decision: 'rejected' })
 await h.kit('pantry', 'commit', await importInput(), h.owner, 409)
 assert.equal((await post('refresh')).restatements[0].status, 'rejected')
 assert.equal(h.messages.length, mailBeforeCorrection + 1)

 provider.amount = 17500
 provider.revision = 'synthetic-easel-revision-3'
 const [updated] = (await post('refresh')).restatements
 assert.equal(updated.id, item.id)
 assert.equal(updated.status, 'open')
 assert.notEqual(updated.fingerprint, item.fingerprint)
 const reviewed = await post('restatement', { id: updated.id, fingerprint: updated.fingerprint, decision: 'approved' })
 assert.equal(reviewed.restatements[0].status, 'approved')
 assert.equal(await actual(), 10000, 'Approval leaves accepted actuals in place until a reviewed import')
 await h.kit('pantry', 'commit', await importInput())
 assert.equal(await actual(), 17500)
 assert.deepEqual(await h.get(packPath), beforePack)
 assert.deepEqual(await h.get(keptPath), beforeKept)
 assert.equal((await post('refresh')).restatements[0].status, 'resolved')
 await post('schedule', { ...schedule, fromMonth: '2026-02' })
 assert.equal((await post('refresh')).stale, false, 'The new configured range reconciled successfully')
 assert.deepEqual((await variance()).pantryFreshness, {
  stale: true, lastRefresh: now, coverage: { from: '2026-02-01', to: '2026-03-11' },
  message: 'The latest refresh did not cover this entire period.',
 })
 const oldAttribution = await h.db.prepare("SELECT destination,id,value FROM e_actuals WHERE account='1000' LIMIT 1").first()
 await h.db.prepare("UPDATE e_actuals SET value=json_set(value,'$.pantryLine','another-line') WHERE destination=? AND id=?")
  .bind(oldAttribution.destination,oldAttribution.id).run()
 const inconsistent = await h.kit('pantry', 'preview', range, h.owner, 409)
 assert.match(inconsistent.error, /inconsistent source attribution/)
 await h.db.prepare('UPDATE e_actuals SET value=? WHERE destination=? AND id=?')
  .bind(oldAttribution.value,oldAttribution.destination,oldAttribution.id).run()
 provider.date = '2026-02-15'
 provider.revision = 'synthetic-easel-revision-4'
 await h.db.prepare("UPDATE e_actuals SET value=json_remove(value,'$.pantryAccount')").run()
 await h.kit('pantry', 'preview', range, h.owner, 409)
 await h.kit('pantry', 'preview', { from: '2026-02-01', to: '2026-02-28' }, h.owner, 409)
 const [moved] = (await post('refresh')).restatements
 assert.equal(moved.id, item.id)
 assert.equal(moved.status, 'open')
 assert.equal(moved.correctingFile, true, 'A posting moved out of a closed period is still flagged from its new range')
 assert.equal(await actual(), 17500)
 // Restores retain connection metadata and actuals, with no credential.
 await h.db.prepare("DELETE FROM e_connection_secrets WHERE id='pantry'").run()
 assert.match((await h.get(connection)).error, /Reconnect Pantry after restore/)
 assert.equal((await post('connect', pantryGrant)).connected, true)
 assert.equal((await h.get(connection)).schedule, 'manual', 'Replacement requires fresh standing consent')
 await post('disconnect')
 assert.equal((await variance()).pantryFreshness.message, 'Reconnect Pantry to refresh these actuals.')
 assert.equal(await actual(), 17500)
 assert.deepEqual(await h.get(packPath), beforePack)
})
