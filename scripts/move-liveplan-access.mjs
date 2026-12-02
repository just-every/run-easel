import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

/** Map only reviewed LivePlan identities, through Easel's existing SCIM and member commands. */
export async function moveLivePlanAccess({ roster, department, request, origin, apply = false, fingerprint }) {
 if (!Array.isArray(roster) || !roster.length) throw new Error('Choose a nonempty owner-reviewed roster')
 const ids = new Set(), byEmail = new Map()
 for (const row of roster) {
  if (!row || typeof row.id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(row.id) || ids.has(row.id)
   || typeof row.email !== 'string' || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(row.email)
   || typeof row.name !== 'string' || !row.name.trim() || row.name !== row.name.trim() || row.name.length > 120
   || row.actualsAccess !== undefined && typeof row.actualsAccess !== 'boolean'
   || !['active', 'pending', 'removed'].includes(row.status) || !['owner', 'contributor', 'guest'].includes(row.role)) throw new Error('Each reviewed roster row needs a unique ID, name, email, source role and source status')
  ids.add(row.id)
  const email = row.email.toLowerCase()
  byEmail.set(email, [...byEmail.get(email) ?? [], row])
 }
 const state = await request('/api/easel/state?memberRevisions=1')
 if (!state.me?.owner) throw new Error('Use the signed-in Easel owner session')
 if (!state.departments.some(row => row.id === department)) throw new Error('Choose the existing Easel department for the reviewed contributor scope')
 const operators = new Map((await request('/auth/operators')).map(({ email, role, status }) => [email, { role, status }]))
 const results = [], pending = []
 const staged = (person, row) => person?.active && person.groupOnly && ['viewer', 'contributor'].includes(person.role)
  && !person.departments.length && person.name === row.name && person.additionalGrants === false
 const lookup = async (field, value) => {
  const filter = field + ' eq ' + JSON.stringify(value)
  const list = await request('/scim/v2/Users?filter=' + encodeURIComponent(filter))
  return list.Resources[0]
 }
 for (const [email, rows] of byEmail) {
  if (rows.some(other => ['status', 'role', 'name', 'actualsAccess'].some(key => rows[0][key] !== other[key]))) {
   for (const entry of rows) results.push({ id: entry.id, reason: 'Conflicting roster rows for the same email; owner review required' })
   continue
  }
  const operator = operators.get(email)
  const member = state.members.find(person => person.email === email)
  const native = await lookup('userName', email)
  // On replay keep the source ID already provisioned, including rosters
  // accepted before duplicate observations had a deterministic order.
  const row = rows.find(entry => entry.id === native?.externalId) ?? [...rows].sort((a, b) => a.id < b.id ? -1 : 1)[0]
  for (const repeated of rows.filter(entry => entry !== row)) results.push({ id: repeated.id, reason: 'Duplicate roster row' })
  const item = { id: row.id }
  results.push(item)
  if (row.status !== 'active') {
   item.reason = row.status === 'pending' ? 'Source invitation is pending' : 'Source access has been removed'
   if (member?.active || native?.active || operator?.role === 'admin' && operator.status === 'active' || state.me.email === email) {
    item.destinationActive = true
    item.reason += '. Destination access is active; owner review required'
   }
   continue
  }
  if (row.role === 'owner') {
   if (state.me.email === email && state.me.name === row.name) item.carried = 'existing-owner'
   else item.reason = 'The source owner must match the already claimed Easel owner'
   continue
  }
  if (row.actualsAccess !== true) {
   item.reason = 'Collaborator lacks reviewed access to actuals; the Easel role can read financial results'
   continue
  }
  const role = row.role === 'guest' ? 'viewer' : 'contributor'
  const departments = role === 'contributor' ? [department] : []
  const matching = member?.active === true && member.role === role && !member.groupOnly && member.name === row.name
   && member.departments.length === departments.length && departments.every(id => member.departments.includes(id))
  const protectedAccount = operator && (operator.role !== 'member' || operator.status !== 'active')
  if (protectedAccount || member?.additionalGrants || native && (!operator || native.externalId !== row.id || !native.active
   || native.displayName !== row.name || !matching && !staged(member, row)) || !native && (member || operator)) {
   item.reason = 'The destination identity or Easel access differs from the reviewed row'
   continue
  }
  let conflictingId = false
  for (const entry of rows) {
   if (entry.id === native?.externalId) continue
   const holder = await lookup('externalId', entry.id)
   if (holder && holder.userName !== email) { conflictingId = true; break }
  }
  if (conflictingId) {
   item.reason = 'A reviewed source ID already belongs to a different destination identity'
   continue
  }
  if (matching) {
   item.carried = 'existing'
   continue
  }
  item.carried = 'would-provision'
  pending.push({ item, row, email, member, native, role, departments })
 }
 const ordered = [...roster].sort((a, b) => a.id.localeCompare(b.id, 'en'))
 const decisions = new Map(results.map(item => [item.id, item.carried ? 'eligible' : [item.reason, !!item.destinationActive]]))
 const review = createHash('sha256').update(JSON.stringify([origin, state.me.email, department, ordered.map(row =>
  [row.id, row.email.toLowerCase(), row.name, row.status, row.role, row.actualsAccess, decisions.get(row.id)])])).digest('hex')
 if (apply && fingerprint !== review) throw new Error('The roster, destination or eligible access differs from the reviewed fingerprint; preview again')
 if (apply) for (const { item, row, email, member, native, role, departments } of pending) {
  delete item.carried
  try {
   let current = member
   if (!native) {
    await request('/scim/v2/Users', { userName: email, displayName: row.name, externalId: row.id, active: true })
    current = (await request('/api/easel/state?memberRevisions=1')).members.find(person => person.email === email)
   }
   if (!staged(current, row) || !current.revision) {
    item.reason = 'The destination membership changed; owner review required'
    continue
   }
   await request('/api/easel/command/member', { email, name: row.name, role, departments, groupOnly: false, active: true, expectedRevision: current.revision, requirePlainAccess: true })
   item.carried = 'active'
  } catch (error) {
   if (error.status !== 409 && error.status !== 412) throw error
   item.reason = 'The destination identity or its permissions changed; owner review required'
  }
 }
 const carried = results.filter(row => row.carried).length
 return { fingerprint: review, in: roster.length, carried, reportedNotCarried: roster.length - carried, rows: results }
}

async function main() {
 const [operation, base, rosterFile, department, sessionFile, scimFile, fingerprint] = process.argv.slice(2)
 if (!['preview', 'commit'].includes(operation) || ![base, rosterFile, department, sessionFile, scimFile].every(Boolean)) {
  throw new Error('Usage: node scripts/move-liveplan-access.mjs preview|commit BASE ROSTER DEPARTMENT_ID SESSION_COOKIE_FILE SCIM_BEARER_FILE [REVIEWED_FINGERPRINT]')
 }
 const url = new URL(base)
 if (url.username || url.password || url.pathname !== '/' || url.search || url.hash
  || url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname))) throw new Error('Choose an HTTPS Easel origin or a loopback HTTP origin')
 const [roster, session, scim] = await Promise.all([rosterFile, sessionFile, scimFile].map(file => readFile(file, 'utf8')))
 const request = async (path, payload) => {
  const scimRoute = path.startsWith('/scim/v2/')
  const credentials = scimRoute ? { authorization: 'Bearer ' + scim.trim() } : { cookie: session.trim() }
  const response = await fetch(new URL(path, url), {
   method: payload ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
   headers: { ...credentials, origin: url.origin, 'content-type': scimRoute ? 'application/scim+json' : 'application/json' },
   ...(payload ? { body: JSON.stringify(payload) } : {}),
  })
  if (!response.ok) throw Object.assign(new Error(`${payload ? 'POST' : 'GET'} ${path.split('?')[0]} returned HTTP ${response.status}`), { status: response.status })
  return response.json()
 }
 const receipt = await moveLivePlanAccess({ roster: JSON.parse(roster), department, request, origin: url.origin, fingerprint, apply: operation === 'commit' })
 console.log(JSON.stringify(receipt))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
 try { await main() }
 catch (error) { console.error(error instanceof Error ? error.message : 'Roster operation failed'); process.exitCode = 1 }
}
