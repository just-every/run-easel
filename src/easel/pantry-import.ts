import type { Bindings } from '../auth.server'
import { actualsCommand } from './actuals'
import type { Context, KitStep } from './context'
import { parseCsv } from './csv'
import { acceptedLedgerFilter, ledgerWhere } from './ledger-scope'
import { pantryKey } from './pantry-connection'
import { pantryCents, pantryDigest, readPantryLedger, type PantryKey, type PantryLedgerRow } from './pantry-provider'
import { closedPantryChanges, pantryReviewId } from './pantry-restatements'
import { workspace } from './model'
import { all, find, requireThat, type Data } from './types'

const csv=(value: unknown)=>`"${String(value??'').replaceAll('"','""')}"`
const decimal=(n:number)=>`${n<0?'-':''}${Math.floor(Math.abs(n)/100)}.${String(Math.abs(n)%100).padStart(2,'0')}`
const pantryReference=(entry: string,line: string,revision: string)=>`Pantry ${entry} line ${line} revision ${revision}`

export type PantryDelta = Omit<PantryLedgerRow, 'accountId'> & { accountId: string | null; acceptedAmount?: number; correctingFile?: boolean }

export async function pantryChanges(c: Context, key: PantryKey, from: string, to: string) {
 const lineDates = new Map<string, string>()
 const source = await readPantryLedger(key, from, to, lineDates)
 requireThat(workspace(c.s).currency === source.currency, 'Pantry and Easel currencies differ; no exchange rate is inferred', 409)
 const scope = ledgerWhere(), accepted = acceptedLedgerFilter(c.s)
 const old = await c.db.prepare(`SELECT value FROM e_actuals WHERE json_extract(value,'$.pantryOrigin')=? AND ${scope.sql} AND ${accepted.sql}
  AND (json_extract(value,'$.date') BETWEEN ? AND ? OR json_extract(value,'$.pantryLine') IN (SELECT value FROM json_each(?)))`)
  .bind(key.origin, ...scope.params, ...accepted.params, from, to, JSON.stringify(source.rows.map(row=>row.id))).all<{ value: string }>()
 const prior = new Map<string, PantryDelta>()
 for (const item of old.results) {
  const row = JSON.parse(item.value)
  requireThat(row.reference === pantryReference(row.pantryEntry,row.pantryLine,row.pantryRevision).slice(0,200),
   'An earlier Pantry import has inconsistent source attribution. Review its journal before pulling these dates again.',409)
  const earlier = prior.get(row.pantryLine)
  prior.set(row.pantryLine, {
   id: row.pantryLine, entryId: row.pantryEntry, revision: row.pantryRevision, date: row.date,
   accountId: row.pantryAccount ?? earlier?.accountId ?? null, account: row.account, accountName: row.accountName, accountType: row.accountType,
   class_name: row.sourceDimensions?.class ?? (row.department === '(blank)' ? '' : row.department), location_name: row.sourceDimensions?.location ?? '',
   project_name: row.sourceDimensions?.project ?? '', amount: pantryCents((earlier?.amount ?? 0) + row.amount),
  })
 }
 const deltas: PantryDelta[] = []
 for (const row of source.rows) {
  const before = prior.get(row.id)
  const moved = before && before.amount !== 0 && (before.account !== row.account.trim() || before.date !== row.date ||
   (before.accountId && before.accountId !== row.accountId) || before.accountType !== row.accountType.trim() ||
   before.class_name !== row.class_name || before.location_name !== row.location_name || before.project_name !== row.project_name)
  if (moved) {
   deltas.push({ ...before, amount: -before.amount, acceptedAmount: before.amount, correctingFile: true }, { ...row, correctingFile: true })
  } else if (row.amount !== (before?.amount ?? 0)) deltas.push({ ...row, amount: pantryCents(row.amount - (before?.amount ?? 0)), acceptedAmount: before?.amount ?? 0 })
  prior.delete(row.id)
 }
 // Distinguish a removed posting from one moved outside the requested range.
 for (const before of prior.values()) if (before.amount) deltas.push({
  ...before, amount: -before.amount, acceptedAmount: before.amount,
  ...(lineDates.has(before.id) ? { correctingFile: true } : {}),
 })
 return { source, deltas }
}

/** Accept only a reviewed delta through the ordinary actuals journal. */
export async function pantryImport(c: Context,env: Bindings,op:string,b:Data):Promise<KitStep|undefined> {
 const key=await pantryKey(c,env)
 requireThat(['preview','commit'].includes(op),'Use the ordinary actuals journal to resume or undo Pantry imports',404)
 requireThat(typeof b.to === 'string' && b.to <= c.now.slice(0,10),'A Pantry import cannot include future posted dates')
 const { source, deltas } = await pantryChanges(c, key, b.from, b.to)
 requireThat(!deltas.some(row => row.correctingFile), 'Pantry changed an accepted source account, date or dimension; review a correcting file explicitly', 409)
 const closed = closedPantryChanges(c, deltas)
 const blocked = closed.filter(change => {
  const review = find(c.s, 'pantry-restatement', pantryReviewId(key.origin, change.month))
  return review?.status !== 'approved' || review.fingerprint !== change.fingerprint
 }).map(change => change.month)
 if (op === 'commit') {
  requireThat(!blocked.length, `Review the Pantry closed-month correction in Connections before importing ${blocked.join(', ')}`, 409)
  requireThat(!all(c.s, 'batch').some(batch => batch.file?.startsWith('pantry-') && ['importing', 'undoing'].includes(batch.status)), 'Finish the Pantry import in progress before starting another', 409)
 }
 const rows=[['Date','Account','Account name','Account type','Department','Amount','Reference'],...deltas.map(r=>[r.date,r.account,r.accountName,r.accountType,r.class_name,decimal(r.amount),pantryReference(r.entryId,r.id,r.revision)])]
 const file=rows.map(r=>r.map(csv).join(',')).join('\n')
 // The journal indexes provenance by physical CSV line, including quoted newlines.
 const metadata = Object.fromEntries(parseCsv(file).rows.map(({ line }, index) => {
  const row = deltas[index]
  return [line, {
   pantryOrigin:key.origin, pantryLine:row.id, pantryEntry:row.entryId, pantryRevision:row.revision, pantryAccount:row.accountId ?? null,
   sourceDimensions:{department:row.class_name,class:row.class_name,location:row.location_name,project:row.project_name},
  }]
 }))
 const digest=pantryDigest({source:source.digest,deltas,metadata})
 if(!deltas.length){requireThat(op==='preview','Pantry has no changed posted amounts to accept',409);return {result:{source:{...source,rows:undefined},sourceFingerprint:digest,changedRows:0,unchanged:true}}}
 const input={filename:`pantry-${source.from}-${source.to}-${digest.slice(0,12)}.csv`,csv:file,columns:{date:'Date',account:'Account',accountName:'Account name',accountType:'Account type',department:'Department',amount:'Amount',reference:'Reference'},dateFormat:'YYYY-MM-DD',amountMode:'debit-positive',fingerprint:b.fingerprint,acknowledgeRejected:0}
 if(op==='commit')requireThat(b.sourceFingerprint===digest,'Pantry changed after preview; review again',409)
 const step=await actualsCommand(c,op,input,metadata)
 requireThat(step,'Unknown actuals step',404)
 if(op==='preview')step.result={...step.result,source:{...source,rows:undefined},sourceFingerprint:digest,changedRows:deltas.length,restatementsRequired:blocked}
 return step
}
