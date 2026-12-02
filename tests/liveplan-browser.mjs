import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { moveLivePlanAccess } from '../scripts/move-liveplan-access.mjs'
import { api } from './browser-journey.mjs'
import { builtBrowserRuntime } from './built-browser-runtime.mjs'
import { fakeIdentityProvider } from './enterprise-idp.mjs'
import { oidcSignIn } from './enterprise-identity-flow.mjs'
import { moveFixture } from './move-fixtures.mjs'
import { livePlanSample, proveLivePlan } from './liveplan-proof.mjs'

const { chromium } = await import(process.env.EASEL_PLAYWRIGHT_MODULE ?? '@playwright/test')
const start = performance.now()
const roster = JSON.parse(await readFile(new URL('../fixtures/liveplan/access-roster.json', import.meta.url), 'utf8'))
const [sourceOwner, contributor, guest] = roster
const idp = fakeIdentityProvider()
const [provider] = JSON.parse(idp.bindings.EASEL_OIDC_PROVIDERS)
provider.subjectEmails = { contributor: contributor.email, guest: guest.email }
const runtime = await builtBrowserRuntime({
 bindings: {
  ...idp.bindings,
  OWNER_EMAIL: sourceOwner.email,
  EASEL_OIDC_PROVIDERS: JSON.stringify([provider]),
  EASEL_SCIM_CONFIG: JSON.stringify({ ownerEmail: sourceOwner.email, role: 'contributor' }),
 },
 outbound: idp.provider,
})
let browser
try {
 browser = await chromium.launch({ headless: true, ...(process.env.EASEL_CHROMIUM_PATH ? { executablePath: process.env.EASEL_CHROMIUM_PATH } : {}) })
 const owner = await browser.newContext()
 const get = async (context, path) => {
  const response = await context.request.get(runtime.origin + path)
  assert.equal(response.status(), 200, path)
  return response.json()
 }
 const claim = await owner.request.post(`${runtime.origin}/auth/bootstrap`, {
  headers: { origin: runtime.origin },
  data: { token: runtime.bootstrap, displayName: sourceOwner.name },
  maxRedirects: 0,
 })
 assert.equal(claim.status(), 303)
 const page = await owner.newPage()
 await page.goto(`${runtime.origin}/setup`)
 await page.getByLabel('I confirm this owner account is ready to use.', { exact: true }).check()
 await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
 await page.waitForURL('**/app')
 await api(owner, runtime.origin, 'command/workspace', { name: 'Cascadia Instrument Works', currency: 'USD', fiscalYearStart: 1, planStart: '2027-01' })
 const setup = performance.now()
 console.log('Local Worker, D1, owner and workspace ready')
 const fixture = await moveFixture('liveplan')
 const initial = await get(owner, '/api/easel/state')
 const preview = await api(owner, runtime.origin, 'import/incumbent/preview', fixture)
 assert.ok(preview.ready)
 assert.deepEqual(await get(owner, '/api/easel/state'), initial)
 const request = async (path, body) => {
  const scim = path.startsWith('/scim/v2/')
  if (!scim && !body) return get(owner, path)
  const response = await owner.request.fetch(runtime.origin + path, {
   method: body ? 'POST' : 'GET',
   headers: { origin: runtime.origin, ...(scim ? { authorization: 'Bearer ' + idp.bearer, 'content-type': 'application/scim+json' } : {}) },
   data: body,
  })
  assert.ok(response.ok(), `${path.split('?')[0]} returned ${response.status()}`)
  return response.json()
 }
 const previewed = performance.now()
 console.log('Forecast preview reconciled')
 const reviewed = { ...fixture, fingerprint: preview.fingerprint, acknowledgeUncarried: true }
 const { import: accepted } = await api(owner, runtime.origin, 'import/incumbent/commit', reviewed)
 assert.equal(accepted.status, 'imported')
 const acceptedAt = performance.now()
 console.log('Forecast accepted')
 const modelState = await get(owner, '/api/easel/state')
 const dept = modelState.departments.find(department => department.name === 'LivePlan forecast')
 const rosterOptions = { roster, department: dept.id, request }
 const rosterPreview = await moveLivePlanAccess(rosterOptions)
 assert.equal(rosterPreview.carried, 3)
 assert.deepEqual(await get(owner, '/api/easel/state'), modelState)
 const mailTokens = async () => (await runtime.db.prepare('SELECT count(*) AS count FROM oa_tokens').first()).count
 const beforeMail = await mailTokens()
 const access = await moveLivePlanAccess({ ...rosterOptions, apply: true, fingerprint: rosterPreview.fingerprint })
 assert.deepEqual([access.in, access.carried, access.reportedNotCarried], [6, 3, 3])
 assert.deepEqual(access.rows.filter(row => row.reason).map(row => row.id).sort(), ['lp-access-04', 'lp-access-05', 'lp-access-06'])
 const withPeople = await get(owner, '/api/easel/state')
 const restrictedRoster = await moveLivePlanAccess({ ...rosterOptions, roster: [{ ...guest, actualsAccess: false }] })
 assert.equal(restrictedRoster.carried, 0)
 assert.match(restrictedRoster.rows[0].reason, /lacks reviewed access to actuals/)
 assert.deepEqual(withPeople.members.map(({ email, name, role, active, payDetail }) => ({ email, name, role, active, payDetail })), [
  { email: contributor.email, name: contributor.name, role: 'contributor', active: true, payDetail: false },
  { email: guest.email, name: guest.name, role: 'viewer', active: true, payDetail: false },
 ])
 const peopleAt = performance.now()
 console.log('Access roster applied')
 const ownerView = await proveLivePlan(accepted.scenarios, path => get(owner, path), preview.reconciliation)
 const nav = page.getByRole('navigation', { name: 'Easel' })
 await page.goto(`${runtime.origin}/app?tab=settings`)
 await page.getByRole('heading', { name: 'People', exact: true }).waitFor()
 for (const person of [contributor, guest]) await page.getByText(person.name, { exact: true }).first().waitFor()
 await nav.getByRole('button', { name: 'Plan', exact: true }).click()
 await page.getByLabel('Scenario', { exact: true }).selectOption(ownerView.scenario.id)
 const schedules = page.getByRole('table', { name: 'Schedules', exact: true })
 for (const sample of livePlanSample) await schedules.getByRole('row', { name: new RegExp(`${sample.file}:${sample.row}:`) }).first().waitFor()

 const identity = await owner.request.post(`${runtime.origin}/auth/settings/identity`, { headers: { origin: runtime.origin }, data: { idpSignIn: true } })
 assert.equal(identity.status(), 200)
 const signIn = async sub => {
  const response = await oidcSignIn(runtime, idp, { sub })
  assert.equal(response.status, 303)
  const cookie = response.headers.getSetCookie().find(value => value.startsWith('operator_session_local_') && !value.split(';')[0].endsWith('='))
  assert.ok(cookie)
  const context = await browser.newContext({ extraHTTPHeaders: { cookie: cookie.split(';')[0] } })
  return context
 }
 const staff = await signIn('contributor')
 assert.equal((await get(staff, '/api/easel/state')).me.role, 'contributor')
 await proveLivePlan(accepted.scenarios, path => get(staff, path), preview.reconciliation)
 const viewer = await signIn('guest')
 assert.equal((await get(viewer, '/api/easel/state')).me.role, 'viewer')
 const readOnly = await get(viewer, `/api/easel/scenario/${ownerView.scenario.id}`)
 for (const sample of livePlanSample) {
  const line = ownerView.lines.find(line => line.name === sample.line)
  const cell = readOnly.calculation.cells.find(row => row.line === line.id && row.month === '2027-03')
  assert.equal(cell?.amount ?? 0, sample.march)
 }
 assert.equal(readOnly.inputs.schedule.length, 0)
 assert.equal((await runtime.mf.dispatchFetch(`${runtime.origin}/api/easel/scenario/${ownerView.scenario.id}`)).status, 401)
 const replayStart = performance.now()
 const replay = await api(owner, runtime.origin, 'import/incumbent/commit', reviewed)
 assert.equal(replay.replayed, true)
 const peopleReplay = await moveLivePlanAccess({ ...rosterOptions, apply: true, fingerprint: rosterPreview.fingerprint })
 assert.ok(peopleReplay.rows.every(row => row.reason || row.carried.startsWith('existing')))
 assert.deepEqual(await get(owner, '/api/easel/state'), withPeople)
 assert.equal(await mailTokens(), beforeMail)
 const done = performance.now()
 console.log(JSON.stringify({
  counts: { ...accepted.receipt.counts, 'Owner roster': { in: access.in, carried: access.carried, reportedNotCarried: access.reportedNotCarried } },
  sampleRows: livePlanSample.map(row => `${row.file}:${row.row}`),
  messages: 0,
  ms: {
   setup: Math.round(setup - start), preview: Math.round(previewed - setup),
   commit: Math.round(acceptedAt - previewed), roster: Math.round(peopleAt - acceptedAt),
   verification: Math.round(replayStart - peopleAt), replay: Math.round(done - replayStart), total: Math.round(done - start),
  },
 }))
} finally {
 await browser?.close()
 await runtime.close()
}
