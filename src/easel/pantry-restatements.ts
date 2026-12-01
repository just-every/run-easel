import { requirePayDetail } from './access'
import { resolveAccount } from './account-rules'
import type { Context } from './context'
import { datePeriod, periodForKey } from './fiscal-calendar'
import { ledgerEntity } from './ledger-scope'
import { workspace } from './model'
import { financeRecipients, notify } from './notify'
import { pantryAuthority } from './pantry-connection'
import type { PantryDelta } from './pantry-import'
import { pantryCents, pantryDigest } from './pantry-provider'
import { all, choice, find, get, put, requireThat, type Data } from './types'

export const pantryReviewId = (origin: string, month: string) => `pantry-${month}-${pantryDigest(origin).slice(0, 12)}`

// Pantry imports into the company's unbound ledger. Entity-owned closes do
// not authorize or trigger restatements of that ledger.
export function closedPantryChanges(c: Context, deltas: PantryDelta[]) {
 const calendar = workspace(c.s)
 const forecasts = all(c.s, 'scenario').filter(s => s.kind === 'forecast' && s.status === 'working' && s.actualsThrough && !ledgerEntity(c.s, s.id))
 const byMonth = new Map<string, PantryDelta[]>()
 for (const row of deltas) {
  const month = datePeriod(calendar, row.date)
  if (month < calendar.planStart || !forecasts.some(f => month <= f.actualsThrough)) continue
  const monthRows = byMonth.get(month) ?? []
  monthRows.push(row)
  byMonth.set(month, monthRows)
 }
 return [...byMonth].sort(([a], [b]) => a.localeCompare(b)).map(([month, rows]) => {
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id) || a.amount - b.amount)
  const fingerprint = pantryDigest(rows)
  const affected = forecasts.filter(f => month <= f.actualsThrough)
  return { month, rows, fingerprint, affected }
 })
}

export async function recordPantryRestatements(c: Context, origin: string, from: string, to: string, deltas: PantryDelta[]) {
 const changed = closedPantryChanges(c, deltas)
 const changedMonths = new Set(changed.map(r => r.month))
 for (const prior of all(c.s, 'pantry-restatement')) {
  if (prior.origin !== origin || prior.affectedFrom < from || prior.affectedTo > to ||
   prior.reviewRange?.from < from || prior.reviewRange?.to > to ||
   changedMonths.has(prior.month) || prior.status === 'resolved') continue
  put(c.s, 'pantry-restatement', prior.id, { ...prior, status: 'resolved', resolvedAt: c.now })
  c.activity.push({ action: 'pantry-restatement-resolved', record: prior.id, detail: { month: prior.month } })
 }
 if (!changed.length) return
 const recipients = await financeRecipients(c)
 const packs = all(c.s, 'pack').filter(p => p.status === 'published')
 for (const { month, rows, fingerprint, affected } of changed) {
  const id = pantryReviewId(origin, month), prior = find(c.s, 'pantry-restatement', id)
  const period = periodForKey(workspace(c.s), month)
  const reviewRange = rows.some(row => row.correctingFile) ? undefined : {
   from: from > period.startDate ? from : period.startDate,
   to: to < period.endDate ? to : period.endDate,
  }
  if (prior?.fingerprint === fingerprint && prior.status !== 'resolved') {
   if (reviewRange && !prior.reviewRange) put(c.s, 'pantry-restatement', id, { ...prior, reviewRange })
   continue
  }
  const accounts = new Map<string, Data>()
  for (const row of rows) {
   const department = row.class_name.trim() || '(blank)'
   const key = JSON.stringify([row.account, row.accountType, department])
   const account = accounts.get(key) ?? { code: row.account, name: row.accountName, type: row.accountType, department, cents: 0 }
   account.cents = pantryCents(account.cents + row.amount)
   accounts.set(key, account)
  }
  const publishedPacks = packs.filter(p => affected.some(f => f.id === p.forecast) && (p.months ?? [p.month]).includes(month))
   .map(p => ({ id: p.id, title: p.title }))
  const keptForecasts = affected.flatMap(f => (f.priorForecasts ?? []).filter((p: Data) => p.month >= month)
   .map((p: Data) => ({ id: p.snapshot, name: f.name, month: p.month })))
  put(c.s, 'pantry-restatement', id, { origin, month, fingerprint, status: 'open', observedAt: c.now,
   accounts: [...accounts.values()], publishedPacks, keptForecasts, reviewRange,
   affectedFrom: rows[0].date, affectedTo: rows.at(-1)!.date, changedRows: rows.length, correctingFile: rows.some(r => r.correctingFile) })
  c.activity.push({ action: 'pantry-restatement-opened', record: id, detail: { month, fingerprint, changedRows: rows.length } })
  notify(c, 'pantry-restatement', recipients, { title: `Pantry correction for ${month}`, tab: 'settings', record: id, department: '' }, { includeActor: true })
 }
}

export function pantryRestatements(c: Context, origin: string | undefined) {
 return all(c.s, 'pantry-restatement').filter(r => r.origin === origin).sort((a, b) => b.month.localeCompare(a.month))
  .map(r => {
   if (!c.x.payDetail) return { id: r.id, month: r.month, status: r.status, observedAt: r.observedAt, changedRows: r.changedRows }
   return { ...r, accounts: r.accounts.map((a: Data) => {
    const target = resolveAccount(c.s, a.code, a.type).target
    return { ...a, line: target ? find(c.s, 'line', target)?.name ?? target : null }
   }) }
  })
}

export function decidePantryRestatement(c: Context, b: Data, origin: string) {
 pantryAuthority(c)
 requirePayDetail(c.x)
 const review = get(c.s, 'pantry-restatement', b.id, 'Pantry correction')
 requireThat(review.origin === origin && review.status === 'open' && review.fingerprint === b.fingerprint, 'The Pantry correction changed; reload Connections and review again', 409)
 const decision = choice(b.decision, ['approved', 'rejected'] as const, 'Pantry correction decision')
 put(c.s, 'pantry-restatement', review.id, { ...review, status: decision, decidedAt: c.now, decidedBy: c.x.actor.email })
 c.activity.push({ action: `pantry-restatement-${decision}`, record: review.id, detail: { month: review.month, fingerprint: review.fingerprint } })
}
