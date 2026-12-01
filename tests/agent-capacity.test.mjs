import test from 'node:test'
import assert from 'node:assert/strict'
import { harness } from './harness.mjs'
import { agentCapacityJourney, capacitySigning } from './agent-capacity-journey.mjs'

// Both policies can use a second real minute when a read burst runs too late.
test('Agent capacity and Pause fence both MCP paths while people retain access under both policies', { timeout: 420000 }, async t => {
 const signing = await capacitySigning()
 const h = await harness({ bindings: signing.bindings })
 t.after(() => h.close())
 await agentCapacityJourney({ origin: h.origin, cookie: h.owner, signing,
  proof: line => console.log(`PROBE ${line}`),
  approve: async ({ approval, native }) => {
   const current = (await native(`/agents/api/approvals/${approval.id}`)).approval
   assert.equal(current.state, 'pending')
   const decided = await native(`/agents/api/approvals/${approval.id}/approve`, { revision: current.revision, summary_sha256: current.summary_sha256 })
   assert.equal(decided.approval.state, 'executed')
  },
 })
})
