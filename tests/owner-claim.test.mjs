import assert from 'node:assert/strict'
import { test } from 'node:test'
import { signJws } from '../src/modules/agent-door/conformance/crypto.mjs'
import { harness } from './harness.mjs'

test('signed-out owner claim keeps the mailbox private and opens native owner confirmation', async t => {
 const issuer = 'https://claim-issuer.example.invalid'
 const installationId = crypto.randomUUID()
 const email = 'owner@example.test'
 const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
 const publicKey = await crypto.subtle.exportKey('jwk', keys.publicKey)
 const h = await harness({ unclaimed: true, bindings: {
  RER_OWNER_CLAIM_ISSUER: issuer,
  RER_OWNER_CLAIM_INSTALLATION_ID: installationId,
  RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify({ fixture: publicKey }),
 } })
 t.after(() => h.close())

 const path = '/auth/owner-claim'
 const page = await h.send(path)
 assert.equal(page.status, 200)
 assert.equal(page.text.includes(email), false, 'public claim HTML omits the configured owner address')
 assert.match(page.text, /Confirm to create your owner account and sign in/)
 assert.match(page.text, /<button disabled>Claim your workspace<\/button>/)
 assert.equal(page.cookie, undefined)
 assert.equal((await h.send('/auth/session')).status, 401)

 const now = Math.floor(Date.now() / 1000)
 const token = await signJws(keys.privateKey, 'fixture', 'rer-owner-claim+jwt', {
  v: 1, iss: issuer, aud: h.origin, installationId, email,
  jti: crypto.randomUUID(), iat: now, exp: now + 240,
 })
 const claim = { token, displayName: 'Synthetic Owner', returnTo: '/setup' }
 const claimed = await h.send(path, claim)
 assert.equal(claimed.status, 303)
 assert.equal(claimed.headers.get('location'), '/setup')
 assert.ok(claimed.cookie)
 const session = await h.get('/auth/session', claimed.cookie)
 assert.equal(session.operator.role, 'owner')
 assert.equal(session.operator.email, email)
 assert.equal(session.operator.displayName, claim.displayName)
 const setup = await h.get('/setup', claimed.cookie)
 assert.match(setup, /I confirm this owner account is ready to use/)
 assert.equal((await h.send(path, claim)).status, 409)
 assert.equal(h.messages.length, 0)
})
