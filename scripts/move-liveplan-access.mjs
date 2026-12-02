import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

/** Map only reviewed LivePlan identities, through Easel's existing SCIM and member commands. */
export async function moveLivePlanAccess({ roster, department, request, apply = false }) {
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
 const results = []
 for (const [email, rows] of byEmail) {
  const [row, ...repeats] = rows
  if (repeats.some(other => ['status', 'role', 'name', 'actualsAccess'].some(key => row[key] !== other[key]))) {
   for (const entry of rows) results.push({ id: entry.id, reason: 'Conflicting roster rows for the same email; owner review required' })
   continue
  }
  for (const repeated of repeats) results.push({ id: repeated.id, reason: 'Duplicate roster row' })
  const item = { id: row.id }
  results.push(item)
  if (row.status !== 'active') {
   item.reason = row.status === 'pending' ? 'Source invitation is pending' : 'Source access has been removed'
   continue
  }
  if (row.role === 'owner') {
   if (state.me.email === email && state.me.name === row.name) item.carried = 'existing-owner'
   else item.reason = 'The source owner must match the already claimed Easel owner'
   continue
  }

  if (row.role === 'guest' && row.actualsAccess !== true) {
   item.reason = 'Guest lacks reviewed access to actuals; the ordinary Easel viewer role can read financial results'
   continue
  }
  const role = row.role === 'guest' ? 'viewer' : 'contributor'
  const departments = role === 'contributor' ? [department] : []
  const requestPath = '/scim/v2/Users?filter=' + encodeURIComponent('userName eq ' + JSON.stringify(email))
  const list = await request(requestPath)
  const native = list.Resources[0]
  const member = state.members.find(person => person.email === email)
  const matching = member?.active === true && member.role === role && !member.groupOnly && member.name === row.name
   && member.departments.length === departments.length && departments.every(id => member.departments.includes(id))
  const initial = member?.active === true && member.groupOnly && !member.departments.length && member.name === row.name
  if (native && (native.externalId !== row.id || !native.active || native.displayName !== row.name || !matching && !initial)
   || !native && member) {
   item.reason = 'The destination identity or Easel access differs from the reviewed row'
   continue
  }
  if (matching) {
   item.carried = 'existing'
   continue
  }
  if (apply) {
   let current = member
   if (!native) {
    await request('/scim/v2/Users', { userName: email, displayName: row.name, externalId: row.id, active: true })
    current = (await request('/api/easel/state?memberRevisions=1')).members.find(person => person.email === email)
   }
   if (!current?.active || !current.groupOnly || current.departments.length || current.name !== row.name || !current.revision) {
    item.reason = 'The destination membership changed; owner review required'
    continue
   }
   await request('/api/easel/command/member', { email, name: row.name, role, departments, groupOnly: false, active: true, expectedRevision: current.revision })
   item.carried = 'active'
  } else item.carried = 'would-provision'
 }
 const carried = results.filter(row => row.carried).length
 return { in: roster.length, carried, reportedNotCarried: roster.length - carried, rows: results }
}

async function main() {
 const [operation, base, rosterFile, department, sessionFile, scimFile] = process.argv.slice(2)
 if (!['preview', 'commit'].includes(operation) || ![base, rosterFile, department, sessionFile, scimFile].every(Boolean)) {
  throw new Error('Usage: node scripts/move-liveplan-access.mjs preview|commit BASE ROSTER DEPARTMENT_ID SESSION_COOKIE_FILE SCIM_BEARER_FILE')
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
  if (!response.ok) throw new Error(`${payload ? 'POST' : 'GET'} ${path.split('?')[0]} returned HTTP ${response.status}`)
  return response.json()
 }
 const receipt = await moveLivePlanAccess({ roster: JSON.parse(roster), department, request, apply: operation === 'commit' })
 console.log(JSON.stringify(receipt))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
 try { await main() }
 catch (error) { console.error(error instanceof Error ? error.message : 'Roster operation failed'); process.exitCode = 1 }
}
