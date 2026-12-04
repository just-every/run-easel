import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createPortability } from '@runeditrun/rer/modules/portability'
import { exportArchive, importArchive } from '@runeditrun/rer/modules/portability/files'
import { easelPolicy } from '../scripts/installer/easel-policy.mjs'
import { harness } from './harness.mjs'

const company = {
 name: 'Northstar Field Studio', timeZone: 'Europe/London', locale: 'en-GB', currency: 'GBP',
 offers: [{ name: 'Land surveys', price: 175.55 }, { name: 'Land Surveys', price: 245.99 }, { name: 'Land surveys (2)' }, { name: 'Payroll' }],
 departments: [{ name: 'Design' }, { name: 'design' }],
}
const companyHarness = (content = company) => harness({ bindings: { TEST_COMPANY: JSON.stringify(content) } })

test('Company setup preserves all supplied offers and departments without inventing financial inputs', async t => {
 const h = await companyHarness()
 t.after(() => h.close())
 await h.get('/api/easel/state', '', 401)
 const state = await h.get('/api/easel/state')
 assert.equal(state.workspace.name, company.name)
 assert.equal(state.workspace.currency, 'GBP')
 assert.equal(state.workspace.dateFormat, 'DD/MM/YYYY')
 const revenue = state.lines.filter(line => line.type === 'revenue').map(line => line.name)
 assert.deepEqual(revenue.sort(), ['Land Surveys (3)', 'Land surveys', 'Land surveys (2)', 'Payroll'].sort())
 assert.deepEqual(state.departments.map(dept => dept.name).sort(), ['Design', 'design (2)'].sort())
 assert.equal(state.lines.filter(line => line.payroll).length, 1)
 assert.notEqual(state.lines.find(line => line.payroll).name, 'Payroll')
 assert.equal(state.scenarios.length, 1)
 const budget = await h.get(`/api/easel/scenario/${state.scenarios[0].id}`)
 assert.deepEqual(budget.inputs.revenue, [])
 assert.ok(budget.calculation.profit.every(month => month.profit === 0))
 assert.equal(budget.scenario.cash.openingCents, 0)
})

test('A company backup replaces untouched first content and restores the plan and installer audit', async t => {
 const source = await companyHarness()
 t.after(() => source.close())
 const destination = await companyHarness({ ...company, name: 'Destination Field Studio' })
 t.after(() => destination.close())
 assert.equal((await destination.get('/api/easel/state')).workspace.name, 'Destination Field Studio')
 const dir = await mkdtemp(join(tmpdir(), 'easel-first-run-backup-'))
 t.after(() => rm(dir, { recursive: true, force: true }))
 const sourcePortability = await createPortability({ db: source.db, policy: easelPolicy })
 const destinationPortability = await createPortability({ db: destination.db, policy: easelPolicy })
 const path = join(dir, 'company.rer')
 const exported = await exportArchive(sourcePortability, path, [])
 const restored = await importArchive(destinationPortability, path, [])
 assert.deepEqual(restored.tables, exported.tables)
 assert.ok(!exported.tables.some(({ name }) => name.startsWith('rer_first_run')))
 const sourceState = await source.get('/api/easel/state')
 const restoredState = await destination.get('/api/easel/state')
 for (const field of ['workspace', 'scenarios', 'departments', 'lines']) {
  assert.deepEqual(restoredState[field], sourceState[field])
 }
 const activity = await destination.db.prepare("SELECT detail FROM e_activity WHERE action='first-run'").all()
 assert.equal(activity.results.length, 1)
 assert.equal(JSON.parse(activity.results[0].detail).authority.type, 'installer')
})

test('Finance can correct the initial fiscal calendar before using the seeded budget', async t => {
 const h = await companyHarness()
 t.after(() => h.close())
 const original = await h.get('/api/easel/state')
 const [budget] = original.scenarios
 assert.match(original.workspace.planStart, /-01$/)
 const workspace = { name: company.name, planStart: '2026-07', fiscalYearStart: 7, calendar: '4-4-5', retailStartDate: '2026-07-05' }
 await h.command('workspace', workspace)
 const corrected = await h.get('/api/easel/state')
 assert.equal(corrected.workspace.planStart, '2026-07')
 assert.equal(corrected.workspace.calendar, '4-4-5')
 assert.equal(corrected.scenarios[0].id, budget.id)
 assert.equal(corrected.scenarios[0].name, 'FY2027 budget')
 assert.equal(corrected.scenarios[0].revision, budget.revision + 1)
 const view = await h.get(`/api/easel/scenario/${budget.id}`)
 assert.equal(view.calculation.months[0], '2026-07')
 await h.command('scenario-cash', { scenario: budget.id, basis: 'estimate', opening: '125.25' })
 await h.command('workspace', { ...workspace, planStart: '2027-07', retailStartDate: '2027-07-04' }, h.owner, 409)
 assert.equal((await h.get(`/api/easel/scenario/${budget.id}`)).scenario.cash.openingCents, 12525)
})

test('A finance opening balance replaces the setup placeholder without leaving a stale note', async t => {
 const h = await companyHarness()
 t.after(() => h.close())
 const [budget] = (await h.get('/api/easel/state')).scenarios
 const updated = await h.command('scenario-cash', {
  scenario: budget.id, basis: 'estimate', opening: '125.25', note: budget.cash.note,
 })
 assert.equal(updated.cash.openingCents, 12525)
 assert.equal(updated.cash.note, '', 'Keeping the note field untouched must not claim that a supplied balance is still missing')
 assert.equal(budget.cash.openingPlaceholder, true)
 assert.equal(updated.cash.openingPlaceholder, undefined)
})
