import test from 'node:test'
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { allAgentAudit, seedAgentAudit, seedExpenseReview } from './agent-audit-fixture.mjs'

function auditDoors(h) {
 let id = 0
 const rpc = async (name, args, who) => {
  const response = await h.mf.dispatchFetch(h.origin + '/mcp', { method: 'POST', headers: { origin: h.origin, cookie: who, 'content-type': 'application/json', 'mcp-protocol-version': '2025-11-25', traceparent: 'synthetic-easel-audit-trace' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args, _meta: { traceparent: 'synthetic-easel-audit-trace' } } }) })
  assert.equal(response.status, 200)
  const result = await response.json(); assert.ok(!result.error, JSON.stringify(result)); return result.result
 }
 const policy = async (disposition, reviewers = ['role:owner']) => {
  const r = await h.send('/agents/api/policy', { document: { schema: 'rer-agent-policy/1', catalogue: 'rer-agent-classes/1', rules: [{ id: disposition, class: '*', do: disposition, ...(disposition === 'approval' ? { approver: ['role:owner'], wait: 'P1D' } : {}) }], ...(disposition === 'review' ? { reviewers } : {}), spend: { none: true } } }, h.owner, 'PUT')
  assert.equal(r.status, 200, r.text)
 }
 return { rpc, policy }
}

test('Agent audit person door filters interleaved public calls across cursors and retains approval attribution', async t => {
 const h = await harness(); t.after(() => h.close())
 const { rpc, policy } = auditDoors(h)
 const fixture = await seedAgentAudit({ ...h, rpc, policy, approve: async (path, evidence, who, status) => assert.equal((await h.send(path + '/approve', evidence, who)).status, status) })
 const expected = fixture.rows.filter(row => row.agent.id === fixture.agent && row.classes.some(item => item.class === 'sensitive'))
 assert.ok(expected.length > 4)
 const first = await h.get(`/agents/api/audit?agent=${encodeURIComponent(fixture.agent)}&class=sensitive`)
 assert.deepEqual(first.rows, []); assert.ok(first.cursor)
 assert.deepEqual(await allAgentAudit(h.get, { agent: fixture.agent, class: 'sensitive' }), expected)
 assert.deepEqual(await allAgentAudit(h.get, { agent: fixture.agent }), fixture.rows.filter(row => row.agent.id === fixture.agent))
 assert.deepEqual(await allAgentAudit(h.get, { class: 'sensitive' }), fixture.rows.filter(row => row.classes.some(item => item.class === 'sensitive')))
 assert.deepEqual(await allAgentAudit(h.get, { agent: 'synthetic-easel-missing' }), [])
 const executed = expected.find(row => row.approval?.id === fixture.approval && row.outcome === 'done')
 assert.ok(executed); assert.ok(executed.resource); assert.ok(executed.rules.length); assert.ok(executed.scopes.length)
 assert.ok(fixture.rows.some(row => row.trace === 'synthetic-easel-audit-trace'))
 assert.equal((await h.send('/agents/audit', undefined, h.owner)).status, 200)
 assert.equal((await h.send('/agents/audit', {}, h.owner)).status, 405)
 for (const path of ['/agents/audit', '/agents/api/audit']) {
  await h.get(path, '', 401); await h.get(path, fixture.planner, 403)
  const response = await h.mf.dispatchFetch(h.origin + path, { headers: { cookie: h.owner, authorization: 'Bearer synthetic-easel-agent' } })
  assert.equal(response.status, 403, 'Agent credentials never inherit the accompanying person session')
  assert.ok(!(await response.text()).includes(fixture.agent))
 }
 const editor = await h.person(['synthetic-easel-editor', 'example.test'].join('@'), 'finance')
 for (const path of ['/agents/audit', '/agents/api/audit']) assert.equal((await h.send(path, undefined, editor)).status, 200, 'Native editors retain audit authority')
 console.log('PROBE BASE-AGENT-009 point5 API: /mcp autonomous and held calls, named native approval and /agents/api/audit -> exact agent and class rows beyond empty cursor page, full fields, separate preparer and approver; unauthorized and agent credentials refused')
})

test('Agents review restores a draft one-off expense at its exact revision with reviewer attribution', async t => {
 const h = await harness(); t.after(() => h.close())
 const { rpc, policy } = auditDoors(h)
 await h.command('workspace', { name: 'Expense review studio', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const department = await h.command('department', { name: 'Sales' })
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 const { forecast } = await h.command('approve-budget', { scenario: budget.id, revision: budget.revision })
 const planner = await h.person('expense-planner@example.test', 'contributor', [department.id])
 const outsider = await h.person('expense-outsider@example.test', 'contributor', [department.id])
 const outsiderId = (await h.get('/auth/session', outsider)).operator.id
 const reviewer = (await h.get('/auth/session')).operator
 const { original, edit, view, agentEdit } = await seedExpenseReview({
  ...h, rpc, policy: disposition => policy(disposition, ['role:owner', `person:${outsiderId}`]), planner, forecast, department,
 })
 const review = async (id, who = h.owner) => (await h.get('/agents/api/reviews', who)).reviews.find(row => row.id === id)
 const undo = id => `/agents/api/reviews/${id}/undo`
 const id = await agentEdit()
 const edited = await view()
 assert.equal(edited.inputs.expense[0].amountCents, 73456)
 assert.equal((await review(id)).undo.available, true)
 assert.equal((await review(id, outsider)).undo.available, true)
 assert.equal((await h.send(undo(id), {}, '')).status, 401)
 assert.equal((await h.send(undo(id), {}, planner)).status, 403)
 const bearer = await h.mf.dispatchFetch(h.origin + undo(id), { method: 'POST', headers: { origin: h.origin, cookie: h.owner, authorization: 'Bearer synthetic-easel-agent' } })
 assert.equal(bearer.status, 403)
 const outside = await h.send(undo(id), {}, outsider)
 assert.equal(outside.status, 409)
 assert.equal(outside.value.code, 'forbidden')
 assert.deepEqual((await view()).inputs.expense, edited.inputs.expense)

 const result = await h.send(undo(id), {}, h.owner)
 assert.equal(result.status, 200, result.text)
 assert.equal(result.value.review.state, 'undone')
 assert.equal(result.value.review.marked_by, reviewer.id)
 assert.equal(result.value.review.undo.available, false)
 const restored = await view()
 assert.deepEqual(restored.inputs.expense, [original])
 assert.equal(restored.scenario.revision, edited.scenario.revision + 1)
 const activity = () => h.get(`/api/easel/activity?record=${original.id}`)
 const changes = (await activity()).filter(row => row.action === 'record-changed')
 assert.equal(changes[0].actor, reviewer.email)
 assert.deepEqual(changes[0].detail.authority, { type: 'person', name: reviewer.displayName, via: 'session' })
 assert.equal(changes[0].detail.after.amountCents, -32005)
 assert.equal(changes[1].detail.authority.label, 'MCP client for expense-planner')
 assert.equal(changes[1].detail.after.amountCents, 73456)
 const repeated = await h.send(undo(id), {}, h.owner)
 assert.equal(repeated.status, 200, repeated.text)
 assert.deepEqual(repeated.value.review, result.value.review)
 assert.equal((await view()).scenario.revision, restored.scenario.revision)

 const stale = await agentEdit()
 await h.command('expense', { ...edit, amount: '900.09' })
 const later = await view(), beforeRefusal = await activity()
 const refused = await h.send(undo(stale), {}, h.owner)
 assert.equal(refused.status, 409)
 assert.equal(refused.value.code, 'undo_unavailable')
 assert.equal((await review(stale)).state, 'open')
 assert.equal(later.inputs.expense[0].amountCents, 90009)
 assert.deepEqual((await view()).inputs.expense, later.inputs.expense)
 assert.equal((await view()).scenario.revision, later.scenario.revision)
 assert.deepEqual(await activity(), beforeRefusal)

 const added = await agentEdit({ id: undefined })
 assert.equal((await review(added)).undo.available, false, 'A new expense has no prior value to restore')
 const beforeConversion = await view()
 const recurring = await agentEdit({ kind: 'recurring' })
 assert.equal((await review(recurring)).undo.available, true, 'The original one-off expense can be restored after a kind change')
 assert.equal((await h.send(undo(recurring), {}, h.owner)).status, 200)
 assert.deepEqual((await view()).inputs.expense, beforeConversion.inputs.expense)
 await h.command('expense', { ...edit, kind: 'recurring' }, planner)
 const changedRecurring = await agentEdit({ kind: 'recurring' })
 assert.equal((await review(changedRecurring)).undo.available, false, 'An edit of an existing recurring expense is outside this Undo')
 await h.command('expense', edit, planner)
 const toSubmit = await agentEdit({ amount: '500.00' })
 const draft = await view()
 const submitted = await h.command('proposal-submit', { id: edit.scenario }, planner)
 assert.equal(submitted.revision, draft.scenario.revision, 'Submission keeps the reviewed revision')
 const afterSubmit = await h.send(undo(toSubmit), {}, h.owner)
 assert.equal(afterSubmit.status, 409)
 assert.equal(afterSubmit.value.code, 'undo_unavailable')
 assert.deepEqual((await view()).inputs.expense, draft.inputs.expense)
})
