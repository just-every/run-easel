import type { Bindings } from '../auth.server'
import type { Context } from './context'
import { pantryKey } from './pantry-connection'
import { pantryCents, pantryDate, pantryDigest, pantryId, pantryPages } from './pantry-provider'
import { scenarioAccess } from './scenario-access'
import { workspace } from './model'
import { cashDate, weeklyCash } from './weekly-cash'
import { requireThat, type Data } from './types'

const day=86400000
const addDays=(date:string,n:number)=>new Date(Date.parse(`${date}T00:00:00Z`)+n*day).toISOString().slice(0,10)

type Installment = { date: string; amount: number }

function collectionCurves(value: unknown, asOf: string) {
 const curves = new Map<string, Installment[]>()
 if (value === undefined) return curves
 requireThat(Array.isArray(value), 'Review the invoice collection curves')
 for (const curve of value) {
  requireThat(typeof curve?.invoiceId === 'string' && /^[A-Za-z0-9_-]{1,120}$/.test(curve.invoiceId), 'Choose an open Pantry invoice')
  requireThat(!curves.has(curve.invoiceId), 'Review one collection curve per invoice')
  requireThat(Array.isArray(curve.installments) && curve.installments.length >= 1 && curve.installments.length <= 24, 'Enter 1 to 24 collection installments per invoice')
  const dates = new Set<string>()
  const installments = curve.installments.map((row: Data) => {
   const date = cashDate(row?.date), amount = row?.amount
   requireThat(date > asOf && !dates.has(date), 'Use distinct collection dates after the observation date')
   requireThat(Number.isSafeInteger(amount) && amount > 0, 'Use positive integer minor units for collection installments')
   dates.add(date)
   return { date, amount }
  })
  curves.set(curve.invoiceId, installments)
 }
 return curves
}

/** A no-write source preview. Credits and reversed payments never masquerade as
 * paid-invoice lateness; source dates and minor units remain exact. */
export async function pantryCash(c:Context,env:Bindings,b:Data) {
 const key=await pantryKey(c,env),asOf=pantryDate(b.asOf)
 requireThat(asOf===c.now.slice(0,10),'Read current open balances on today’s UTC date; historical open balances are not inferred')
 const curves=collectionCurves(b.collectionCurves,asOf)
 const business=await pantryPages(key,'business');requireThat(business.length===1&&business[0].currency===workspace(c.s).currency,'Pantry and Easel currencies differ or are unavailable',409)
 const invoices=await pantryPages(key,'invoices','invoices'),bills=await pantryPages(key,'bills','bills'),payments=await pantryPages(key,'payments','payments')
 const history=new Map<string,number[]>(),paid=new Map<string,{date:string;amount:number}[]>()
 for(const payment of payments) {
  const date=pantryDate(payment.payment_date)
  requireThat(Object.hasOwn(payment,'reversal_id')&&(payment.reversal_id===null||typeof payment.reversal_id==='string'),'Pantry payment reversal state is missing',502)
  if(payment.direction!=='received'||payment.reversal_id||date>asOf)continue
  requireThat(Array.isArray(payment.allocations),'Pantry payment allocations are missing',502)
  for(const a of payment.allocations) {
   if(a.target_kind!=='invoice'||a.voided_on)continue
   const amount=pantryCents(a.amount_cents);requireThat(amount>=0,'Pantry returned a negative payment allocation',502)
   const id=pantryId(a.target_id);paid.set(id,[...(paid.get(id)??[]),{date,amount}])
  }
 }
 for(const invoice of invoices) {
  const due=pantryDate(invoice.due_date),issue=pantryDate(invoice.issue_date),total=pantryCents(invoice.total_cents),open=pantryCents(invoice.open_cents),customer=pantryId(invoice.customer_id)
  requireThat(total>=0&&open>=0&&open<=total,'Pantry invoice balance is invalid',502)
  if(invoice.kind!=='invoice'||invoice.status!=='issued'||issue>asOf||open!==0||!total)continue
  const allocations=(paid.get(invoice.id)??[]).sort((a,b)=>a.date.localeCompare(b.date));let settled=0
  for(const a of allocations){settled=pantryCents(settled+a.amount);if(settled>=total){const late=Math.max(0,Math.round((Date.parse(a.date)-Date.parse(due))/day));history.set(customer,[...(history.get(customer)??[]),late]);break}}
 }
 const events:Data[]=[],unresolved:Data[]=[]
 for(const invoice of invoices) {
  if(invoice.kind!=='invoice'||invoice.status!=='issued'||pantryDate(invoice.issue_date)>asOf||pantryCents(invoice.open_cents)===0)continue
  const customer=pantryId(invoice.customer_id),samples=history.get(customer)??[]
  const item={kind:'invoice',id:pantryId(invoice.id),amount:pantryCents(invoice.open_cents),customer}
  const lateDays=samples.length?Math.floor(samples.reduce((n,v)=>n+v,0)/samples.length+0.5):0
  const date=samples.length?addDays(pantryDate(invoice.due_date),lateDays):null
  if(date && date>asOf) {
   events.push({...item,date,lateDays,paidInvoiceCount:samples.length})
   continue
  }
  const installments=curves.get(item.id)
  if(installments) {
   let remaining=item.amount
   for(const installment of installments) {
    remaining-=installment.amount
    if(remaining<0)break
   }
   requireThat(remaining===0,`Collection installments for invoice ${item.id} must equal its current open balance; review Pantry open items again`,409)
   events.push(...installments.map(installment=>({...item,...installment,collectionMethod:'finance'})))
   curves.delete(item.id)
  } else {
   unresolved.push({...item,collectionCurveAllowed:true,...(date?{date,lateDays,paidInvoiceCount:samples.length}:{}),reason:date?'Expected collection date has passed; review before forecasting':'No fully paid invoice history; finance must review a collection assumption'})
  }
 }
 requireThat(curves.size===0,'A reviewed invoice is no longer open or now has usable payment history; review Pantry open items again',409)
 for(const bill of bills) {
  const amount=pantryCents(bill.open_cents);requireThat(amount>=0&&amount<=pantryCents(bill.total_cents),'Pantry bill balance is invalid',502)
  if(bill.status!=='posted'||pantryDate(bill.bill_date)>asOf||!amount)continue
  const event={kind:'bill',id:pantryId(bill.id),date:pantryDate(bill.due_date),amount}
  if(event.date<=asOf)unresolved.push({...event,reason:'Bill due date has passed; review before forecasting'})
  else events.push(event)
 }
 events.sort((a,b)=>a.date.localeCompare(b.date)||a.id.localeCompare(b.id))
 const {id:businessId,currency}=business[0]
 // Reconnecting requires a new review even when the replacement source has identical open items.
 const digest=pantryDigest({connection:key.connectionFingerprint,businessId,currency,asOf,events,unresolved})
 return {asOf,currency,events,unresolved,complete:!unresolved.length,digest,basis:'Pantry open-item source preview only. Current open balances are read now; paid history is bounded by the observation date. No plan, monthly forecast, bank balance or weekly override is changed.'}
}

/** Read-only combined view. Finance accounts for every source cent explicitly;
 * no heuristic matches a customer or bill to a planning assumption. */
export async function pantryCashForecast(c:Context,env:Bindings,b:Data) {
 const source=await pantryCash(c,env,b)
 requireThat(source.complete,'Resolve every open-item date before forecasting',409)
 requireThat(b.sourceFingerprint===source.digest,'Pantry changed after review; preview the source again',409)
 const scenario=scenarioAccess(c.s,c.x,b.scenario)
 requireThat(scenario&&scenario.revision===b.revision,'The scenario changed after review; review again',409)
 requireThat(Array.isArray(b.replacements)&&b.replacements.length<=500,'Review the planned cash replacements')
 const cents=(value:unknown)=>{requireThat(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0,'Use exact nonnegative minor units');return value}
 const seen=new Set<string>()
 const remove=b.replacements.map((r:Data)=>{requireThat(r&&typeof r==='object'&&!Array.isArray(r),'Review a dated cash replacement');const date=cashDate(r.date);requireThat(!seen.has(date),'Review each replacement date once');seen.add(date);return {date,collections:cents(r.collections),payments:cents(r.payments)}})
 const total=(values:number[])=>{const n=values.reduce((n,v)=>n+v,0);requireThat(Number.isSafeInteger(n),'Cash exceeds exact minor units');return n}
 for(const [kind,field,extra] of [['invoice','collections','additionalCollections'],['bill','payments','additionalPayments']]){
  requireThat(total(remove.map((r:Data)=>r[field]))+cents(b[extra])===total(source.events.filter(e=>e.kind===kind).map(e=>e.amount)),'Account for every source cent as replaced planned cash or explicitly additional cash')
 }
 const view=await weeklyCash(c,b.scenario,b.start,b.basis??'plan',{asOf:source.asOf,currency:source.currency,digest:source.digest,remove,add:source.events.map(e=>({date:e.date,collections:e.kind==='invoice'?e.amount:0,payments:e.kind==='bill'?e.amount:0}))})
 return view
}
