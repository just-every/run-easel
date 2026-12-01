import { useEffect, useState } from 'react'
import { Action, api, ApiError, command, Field, Form, money, monthLabel, type D } from './shared'

const KINDS = [{ value: 'hire-start', label: 'Delay a hire (months)' }, { value: 'spend-cut', label: 'Cut spend (percent)' }, { value: 'collection-days', label: 'Collect a contract sooner (days)' }, {value:'pipeline-price',label:'Raise pipeline planning price (percent)'}]
const field = { 'hire-start': 'position', 'spend-cut': 'expense', 'collection-days': 'revenue', 'pipeline-price':'revenue' } as const

/** Finance reads the decision items the constraint watch opened, marks adjustable levers and asks for responses. */
export function ConstraintWatch({ state, forecast, refresh }: { state: D; forecast: D; refresh: () => Promise<unknown> }) {
 const [view, setView] = useState<D | null>(null), [inputs, setInputs] = useState<D | null>(null), [kind, setKind] = useState('hire-start'), [error, setError] = useState('')
 const currency = state.workspace.currency
 const load = async () => {
  setError('')
  try {
   const next = await api('constraints')
   setView(next)
   try { setInputs((await api(`scenario/${forecast.id}`)).inputs) }
   catch (e) {
    setInputs(null)
    if (!(e instanceof ApiError && e.status === 409 && next.items.some((item: D) => item.projection && item.status === 'open' && item.forecast === forecast.id))) throw e
   }
  } catch (e) { setError((e as Error).message) }
 }
 useEffect(() => { void load() }, [forecast.id, forecast.revision])
 const candidates = (inputs?.[field[kind as keyof typeof field]] ?? []).filter((r: D) => kind !== 'collection-days' || r.kind === 'contract').filter((r: D) => kind !== 'spend-cut' || ['recurring', 'one-off'].includes(r.kind)).filter((r:D)=>kind!=='pipeline-price'||r.pipeline&&!r.pipeline.closed)
 if (!view && !error) return null
 return <section className="card" aria-label="Constraint watch">
  <h2>Constraint watch</h2>
  <p className="muted">After every refresh, close and promoted change the agent checks the agreed cash floor, runway minimum, financing covenants and department spending limits. A breach opens one decision item naming the crossing month, the gap and the input changes behind it. Responses use only the levers you mark adjustable here, are recalculated before they are offered and arrive as draft proposals; nothing changes until you submit and promote one.</p>
  {error && <p role="alert" className="error">{error}</p>}
  {view && <>
   {view.items.length === 0 && <p>No decision items: the forecast keeps every agreed constraint.</p>}
   {view.items.map((item: D) => <div key={item.id} className="pack" aria-label={item.projection ? 'Decision item projected cash floor' : `Decision item ${item.constraint}`}>
    <h3>{item.label ?? (item.constraint === 'cash-floor' ? 'Cash floor' : 'Runway minimum')} · {item.status}</h3>
    <p>{item.summary}</p>
    {item.projection && <>
     <p>The official forecast shows {money(item.projection.baselineClosingCents, item.projection.currency)} closing cash in {monthLabel(item.month)} at revision {item.forecastRevision}. <a href="/app?tab=pipeline">Review the observed changes in Pipeline</a>.</p>
     <ul className="plain">{item.projection.deals.map((deal: D) => <li key={deal.deal}>
      <strong>{deal.name}</strong> · {item.projection.provider === 'hubspot' ? 'HubSpot' : item.projection.provider === 'salesforce' ? 'Salesforce' : 'Orbit'} deal {deal.deal}
      <br />Close date {deal.before.closeDate} → {deal.after.closeDate}
      <br />Stage {deal.before.stageName} → {deal.after.stageName}
     </li>)}</ul>
    </>}
    {item.causes?.changes?.length > 0 && <><p className="muted">Input changes since {item.causes.reference}:</p><ul className="plain">{item.causes.changes.slice(0, 8).map((c: D) => <li key={`${c.kind}:${c.origin}`}>{c.name} · {c.change}{c.fields.slice(0, 3).map((f: D) => ` · ${f.field} ${f.from ?? '—'} → ${f.to ?? '—'}`).join('')}</li>)}</ul></>}
    {item.status === 'open' && !item.projection && ['cash-floor', 'runway'].includes(item.constraint) && !item.responses?.length && <>
     <Action label="Find responses" run={async () => { await command('constraint-respond', { item: item.id, revision: forecast.revision }); await load(); await refresh() }} />
    </>}
    {item.responses?.length > 0 && <><p className="muted">Draft proposals bound to forecast revision {item.forecastRevision} (promote one under Scenarios, or reject them all):</p>
     <ul className="plain">{item.responses.map((r: D) => <li key={r.proposal}>{r.changes.join('; ')} — lowest cash {money(r.newLowestCash.closingCents, currency)} in {monthLabel(r.newLowestCash.month)}; revenue forgone {money(r.cost.revenueForgoneCents, currency)}</li>)}</ul></>}
    {item.status === 'open' && item.responses?.length > 0 && <Form submit="Reject every response" onSubmit={async (v, form) => { await command('constraint-reject', { item: item.id, reason: v.reason }); form.reset(); await load(); await refresh() }}><Field label="Reason for rejecting every response" name="reason" /></Form>}
   </div>)}
   <details><summary>Department spending limits</summary>
    <p>Monthly operating expense and cost of sales totals, including payroll. The finance person saving a limit owns its decision item.</p>
    {view.departmentLimits.map((rule: D) => <p key={rule.id}>{state.departments.find((d: D) => d.id === rule.department)?.name} · {monthLabel(rule.month)} · {money(rule.limitCents, currency)} <Action label="Remove limit" run={async () => { await command('department-limit-delete', rule); await load() }} /></p>)}
    <Form submit="Save department limit" onSubmit={async v => { await command('department-limit-save', v); await load() }}>
     <Field label="Limit department" name="department" options={state.departments.map((d: D) => ({ value: d.id, label: d.name }))} />
     <Field label="Limit month" name="month" type="month" defaultValue={state.workspace.planStart} />
     <Field label="Spending limit" name="limit" />
    </Form>
   </details>
   <h3>Adjustable levers</h3>
   {view.levers.length === 0 && <p className="muted">None marked: the agent changes nothing it was not allowed to.</p>}
   <ul className="plain">{view.levers.map((l: D) => <li key={l.id}>{l.label} · up to {l.max} {l.kind === 'hire-start' ? 'months' : ['spend-cut','pipeline-price'].includes(l.kind) ? 'percent' : 'days'} <Action kind="quiet" label={`Remove ${l.label}`} run={async () => { await command('lever-delete', { id: l.id }); await load() }} /></li>)}</ul>
   <Form key={kind} submit="Mark adjustable" onSubmit={async (v, form) => { await command('lever-save', { kind, scenario: forecast.id, origin: v.origin, max: v.max }); form.reset(); await load() }}>
    <label>Lever<select aria-label="Lever kind" value={kind} onChange={e => setKind(e.target.value)}>{KINDS.map(k => <option key={k.value} value={k.value}>{k.label}</option>)}</select></label>
    <Field label="Input" name="origin" options={candidates.map((r: D) => ({ value: r.originId, label: kind === 'hire-start' ? `${r.title} (starts ${monthLabel(r.start)})` : r.name }))} />
    <Field label="Largest change" name="max" hint="Months, percent or days, as the lever kind says." />
   </Form>
  </>}
 </section>
}
