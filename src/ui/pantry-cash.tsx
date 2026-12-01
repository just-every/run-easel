import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Action, api, decimalText, Field, Form, money, Table, useDate, type D } from './shared'

function minor(value: unknown) {
 const text = String(value ?? '').trim()
 if (!/^\d+(\.\d{1,2})?$/.test(text)) throw Error('Use a nonnegative amount with at most two decimal places')
 const [whole, fraction = ''] = text.split('.')
 const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
 if (!Number.isSafeInteger(amount)) throw Error('Amount exceeds exact minor units')
 return amount
}

// These are no-write reviews: a source conflict belongs beside this review,
// rather than refreshing the application and discarding finance's allocation.
async function cashResponse(path: string, body: D) {
 const response = await fetch(`/api/easel/pantry/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
 if (!response.ok) { const value: D = await response.json(); throw Error(value.error ?? 'Cash source read failed') }
 return response
}
async function cashJson(path: string, body: D) { return (await cashResponse(path, body)).json() as Promise<D> }

type CollectionItem = { id: string; amount: number; installments: { date: string; amount: number }[] }

function collectionItems(source: D) {
 const items = new Map<string, CollectionItem>()
 for (const item of source.unresolved) {
  if (item.collectionCurveAllowed) items.set(item.id, { id: item.id, amount: item.amount, installments: [] })
 }
 for (const event of source.events) {
  if (event.collectionMethod !== 'finance') continue
  const item: CollectionItem = items.get(event.id) ?? { id: event.id, amount: 0, installments: [] }
  item.amount += event.amount
  item.installments.push({ date: event.date, amount: event.amount })
  items.set(item.id, item)
 }
 return [...items.values()].sort((a, b) => a.id.localeCompare(b.id))
}

function InvoiceCollectionFields({ invoice, currency, onEdit }: { invoice: CollectionItem; currency: string; onEdit: () => void }) {
 const [count, setCount] = useState(Math.max(1, invoice.installments.length))
 return <fieldset className="wide" onChange={onEdit}>
  <legend>Invoice {invoice.id} · {money(invoice.amount, currency)} open</legend>
  <input type="hidden" name={`count-${invoice.id}`} value={count} />
  {Array.from({ length: count }, (_, i) => <div className="row" key={i}>
   <Field label={`Collection date ${i + 1}`} name={`date-${invoice.id}-${i}`} type="date" defaultValue={invoice.installments[i]?.date} required={false} />
   <Field label={`Collection amount ${i + 1}`} name={`amount-${invoice.id}-${i}`} defaultValue={decimalText(invoice.installments[i]?.amount)} required={false} />
  </div>)}
  <div className="row">
   <button type="button" className="quiet" disabled={count >= 24} onClick={() => { onEdit(); setCount(n => n + 1) }}>Add collection installment</button>
   {count > 1 && <button type="button" className="quiet" onClick={() => { onEdit(); setCount(n => n - 1) }}>Remove last collection installment</button>}
  </div>
 </fieldset>
}

export function PantryCashReview({ scenario, basis, start, render }: { scenario: string; basis: string; start: string; render: (view: D) => ReactNode }) {
 const [review, setReview] = useState<D | null>(null), [result, setResult] = useState<D | null>(null), [request, setRequest] = useState<D | null>(null)
 const date = useDate(), generation = useRef(0)
 useEffect(() => () => { generation.current++ }, [])
 const [timingDirty, setTimingDirty] = useState(false), [exportError, setExportError] = useState('')
 const invalidate = () => { generation.current++; setResult(null); setRequest(null); setExportError('') }
 const editTiming = () => { invalidate(); setTimingDirty(true) }
 const invoices = review ? collectionItems(review.source) : []
 return <div aria-label="Combined cash source review">
  <Form submit="Review Pantry open items" onSubmit={async values => {
   invalidate(); setReview(null)
   const current = generation.current
   const [source, plan] = await Promise.all([cashJson('cash', values), api(`scenario/${scenario}`)])
   if (current !== generation.current) return
   setTimingDirty(false)
   setReview({ source, collectionCurves: [], revision: plan.scenario.revision, days: (plan.calculation.dailyCash ?? []).filter((r: D) => r.date > source.asOf && (r.collections > 0 || r.payments > 0)) })
  }}>
   <div onChange={() => { invalidate(); setReview(null) }}><Field label="Open-item observation date (UTC)" name="asOf" type="date" defaultValue={new Date().toISOString().slice(0, 10)} /></div>
  </Form>
  {review && <>
   <h3>Review open items</h3>
   <p>Observed {date(review.source.asOf)} · {review.source.currency}. Invoice dates use fully paid customer history or finance-entered installments. Bills use their due dates.</p>
   <Table caption="Pantry open cash items" heads={['Source item', 'Cash date', 'Amount', 'Collection or payment timing']}>
    {review.source.events.map((e: D) => <tr key={`${e.kind}-${e.id}-${e.date}`}><td className="wrap">{e.kind === 'invoice' ? 'Invoice' : 'Bill'} {e.id}</td><td>{date(e.date)}</td><td className="num">{money(e.amount, review.source.currency)}</td><td>{e.collectionMethod === 'finance' ? 'Finance-entered installment' : e.kind === 'invoice' ? `${e.lateDays} days late · ${e.paidInvoiceCount} paid invoices` : 'Due date'}</td></tr>)}
   </Table>
   {!review.source.complete && <div role="alert"><p>Resolve every open-item date before combining cash.</p><ul>{review.source.unresolved.map((e: D) => <li key={`${e.kind}-${e.id}`}>{e.id}: {e.reason}</li>)}</ul></div>}
   {!!invoices.length && <Form submit="Preview collection timing" onSubmit={async values => {
    editTiming()
    const current = generation.current
    const collectionCurves = invoices.flatMap(({ id }) => {
     const installments = []
     for (let i = 0; i < Number(values[`count-${id}`]); i++) {
      const date = values[`date-${id}-${i}`], amount = values[`amount-${id}-${i}`]
      if (date || amount) installments.push({ date, amount: minor(amount) })
     }
     return installments.length ? [{ invoiceId: id, installments }] : []
    })
    const source = await cashJson('cash', { asOf: review.source.asOf, collectionCurves })
    if (current === generation.current) {
     setTimingDirty(false)
     setReview({ ...review, source, collectionCurves })
    }
   }}>
    <h3 className="wide">Set invoice collection timing</h3>
    <p className="wide">Enter the expected dates and amounts after the observation date. The installments for each invoice must add up to its open balance.</p>
    {invoices.map(invoice => <InvoiceCollectionFields key={invoice.id} invoice={invoice} currency={review.source.currency} onEdit={editTiming} />)}
   </Form>}
   {review.source.complete && !timingDirty &&
    <details open={!result}><summary>Review planned cash replacements</summary><Form key={review.source.digest + review.revision} submit="Preview combined cash" onSubmit={async values => {
     invalidate()
     const replacements = review.days.map((r: D, i: number) => ({ date: r.date, collections: minor(values[`collections-${i}`]), payments: minor(values[`payments-${i}`]) })).filter((r: D) => r.collections || r.payments)
     const body = { scenario, revision: review.revision, asOf: review.source.asOf, sourceFingerprint: review.source.digest, collectionCurves: review.collectionCurves, basis, ...(start ? { start } : {}), replacements, additionalCollections: minor(values.additionalCollections), additionalPayments: minor(values.additionalPayments) }
     const current = generation.current
     const next = await cashJson('cash-forecast', body)
     if (current === generation.current) { setRequest(body); setResult(next) }
    }}>
     <div className="wide" onChange={invalidate}>
      <h3>Allocate source cash</h3>
      <p>Enter how much of each dated plan amount the source replaces. Mark the rest explicitly as additional cash. Every source cent must be accounted for; no automatic matching is applied.</p>
      <p>Source collections: {money(review.source.events.filter((e: D) => e.kind === 'invoice').reduce((n: number, e: D) => n + e.amount, 0), review.source.currency)} · source payments: {money(review.source.events.filter((e: D) => e.kind === 'bill').reduce((n: number, e: D) => n + e.amount, 0), review.source.currency)}</p>
      <Table caption="Dated planned cash replacements" heads={['Planned cash date', 'Planned collections', 'Replace collections', 'Planned payments', 'Replace payments']}>
       {review.days.map((r: D, i: number) => <tr key={r.date}><td>{date(r.date)}</td><td className="num">{money(r.collections, review.source.currency)}</td><td><input aria-label={`Replace collections on ${r.date}`} name={`collections-${i}`} defaultValue="0.00" inputMode="decimal" /></td><td className="num">{money(r.payments, review.source.currency)}</td><td><input aria-label={`Replace payments on ${r.date}`} name={`payments-${i}`} defaultValue="0.00" inputMode="decimal" /></td></tr>)}
      </Table>
      <Field label="Additional source collections" name="additionalCollections" defaultValue="0.00" />
      <Field label="Additional source payments" name="additionalPayments" defaultValue="0.00" />
     </div>
    </Form></details>}
  </>}
  {exportError && <p role="alert" className="error">{exportError}</p>}
  {result && request && <div aria-label="Combined cash forecast">
   <h3>Combined cash forecast</h3>
   <Action label="Download combined cash Excel" run={async () => {
    const current = generation.current
    try {
     const response = await cashResponse('cash-forecast', { ...request, format: 'xlsx' })
     const bytes = await response.blob()
     if (current !== generation.current) return
     const url = URL.createObjectURL(bytes), link = document.createElement('a')
     link.href = url; link.download = 'easel-combined-cash.xlsx'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
     if (current === generation.current) { invalidate(); setExportError((error as Error).message) }
    }
   }} />
   {render(result)}
  </div>}
 </div>
}
