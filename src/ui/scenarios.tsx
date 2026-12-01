import { Sandboxes, OfficialCases } from './sandboxes'
import { LongRange } from './long-range'
import { Modeler } from './modeler'
import { CashHealth } from './cash-health'
import { useEffect, useState } from 'react'
import type { compareView } from '../easel/views'
import { assumptionText } from './assumptions'
import type { Shared } from './app'
import { ScenarioComparison } from './reforecast-comparison'
import { SaveReforecast } from './reforecast-save'
import { Action, api, command, Field, Form, money, monthLabel, ScenarioPicker, Person, Table, type D } from './shared'
import { glue } from './dots'

type Comparison = Awaited<ReturnType<typeof compareView>>
const CHANGED_CELLS_PER_PAGE = 50
const ALL_CELLS = '*'

function ChangedCells({ comparison: { left, right, changedCells } }: { comparison: Comparison }) {
 const [filters, setFilters] = useState({ month: ALL_CELLS, line: ALL_CELLS, department: ALL_CELLS })
 const [page, setPage] = useState(0)
 const comparedName = (kind: 'lines' | 'departments', missing: string) => {
  const before = new Map(left[kind].map(item => [item.id, item.name]))
  const after = new Map(right[kind].map(item => [item.id, item.name]))
  return (id: string) => {
   const a = before.get(id) ?? missing, b = after.get(id) ?? missing
   return a === b ? a : `${a} → ${b}`
  }
 }
 const lineName = comparedName('lines', 'Deleted planning line')
 const departmentName = comparedName('departments', 'No department')
 const fields = [
  { key: 'month', label: 'Month', all: 'All months', name: monthLabel },
  { key: 'line', label: 'Line', all: 'All lines', name: lineName },
  { key: 'department', label: 'Department', all: 'All departments', name: departmentName },
 ] as const
 const matching = changedCells.filter(cell => fields.every(({ key }) => filters[key] === ALL_CELLS || cell[key] === filters[key]))
 const start = page * CHANGED_CELLS_PER_PAGE
 const end = Math.min(start + CHANGED_CELLS_PER_PAGE, matching.length)

 return <>
  <h3>Changed cells ({changedCells.length})</h3>
  {changedCells.length > 0 && <div className="row" role="group" aria-label="Filter changed cells">
   {fields.map(({ key, label, all, name }) => {
    const options = [...new Set(changedCells.map(cell => cell[key]))]
    if (key !== 'month') options.sort((a, b) => name(a).localeCompare(name(b)))
    return <label key={key} style={{ minWidth: 0, maxWidth: '100%' }}>{label}<select aria-label={label} value={filters[key]} onChange={e => {
     setFilters({ ...filters, [key]: e.target.value })
     setPage(0)
    }}><option value={ALL_CELLS}>{all}</option>{options.map(id => <option key={id} value={id}>{name(id)}</option>)}</select></label>
   })}
  </div>}
  <div className="row">
   <span role="status">{matching.length > 0 ? `Showing ${start + 1}–${end} of ${matching.length} changed cells` : changedCells.length > 0 ? 'No changed cells match these filters.' : 'No changed cells.'}</span>
   {changedCells.length > CHANGED_CELLS_PER_PAGE && <div role="group" aria-label="Changed cell pages" className="row">
    <button type="button" className="quiet" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous page</button>
    <button type="button" className="quiet" disabled={end >= matching.length} onClick={() => setPage(page + 1)}>Next page</button>
   </div>}
  </div>
  {matching.length > 0 && <Table caption="Changed cells" heads={['Month', 'Line', 'Department', 'Before', 'After', 'Difference']}>
   {matching.slice(start, end).map(c => <tr key={`${c.line}|${c.department}|${c.month}`}>
    <td>{monthLabel(c.month)}</td><td>{lineName(c.line)}</td><td>{departmentName(c.department)}</td>
    <td className="num">{money(c.before, left.workspace.currency)}</td><td className="num">{money(c.after, right.workspace.currency)}</td><td className="num">{money(c.difference, left.workspace.currency)}</td>
   </tr>)}
  </Table>}
 </>
}

/** Branches, proposals and side-by-side comparison. */
export function Scenarios({ state, refresh }: Shared) {
 const me = state.me
 const plans = state.scenarios.filter((s: D) => s.kind !== 'proposal')
 const working = state.scenarios.filter((s: D) => s.status === 'working' && s.kind !== 'proposal' && !s.sandbox)
 // The cash tree's "cells moved · Open" arrives with the pair to compare.
 const asked = (name: string) => { const id = typeof window === 'undefined' ? null : new URL(window.location.href).searchParams.get(name); return state.scenarios.some((s: D) => s.id === id) ? id! : '' }
 const [a, setA] = useState(asked('compareFrom') || (plans.find((s: D) => s.kind === 'forecast')?.id ?? plans[0]?.id ?? ''))
 const [b, setB] = useState(asked('compareTo') || (plans.find((s: D) => s.kind === 'scenario')?.id ?? plans[1]?.id ?? ''))
 const [cmp, setCmp] = useState<Comparison | null>(null)
 const [error, setError] = useState('')
 const leftCurrency = cmp?.left.workspace.currency ?? state.workspace.currency
 const rightCurrency = cmp?.right.workspace.currency ?? state.workspace.currency
 const validA = state.scenarios.some((s: D) => s.id === a) ? a : (plans.find((s: D) => s.kind === 'forecast')?.id ?? plans[0]?.id ?? '')
 const validB = state.scenarios.some((s: D) => s.id === b) ? b : (plans.find((s: D) => s.kind === 'scenario' && s.id !== validA)?.id ?? plans.find((s: D) => s.id !== validA)?.id ?? '')
 useEffect(() => { if (a !== validA) setA(validA); if (b !== validB) setB(validB) }, [a, b, validA, validB])
 useEffect(() => { let live = true; setCmp(null); setError(''); if (a && b && a !== b && a === validA && b === validB) api(`compare?a=${a}&b=${b}`).then(v => { if (live) setCmp(v) }, e => { if (live) setError(e.message) }); return () => { live = false } }, [a, b, validA, validB, state])
 const proposals = state.scenarios.filter((s: D) => s.kind === 'proposal')
 return <>
  <Sandboxes state={state} refresh={refresh} go={() => {}} />
  <section className="card">
   <h2>Scenarios</h2>
   <Table caption="Scenarios" heads={['Name', 'Kind', 'Status', 'Revision', 'Made from', '']}>
    {plans.map((s: D) => <tr key={s.id}><td>{glue(s.name)}</td><td>{s.sandbox ? 'Private sandbox' : s.kind}{s.official ? ` · Official ${s.official}` : ''}</td><td>{s.status === 'frozen' && s.kind === 'budget' ? 'approved' : s.status}</td><td className="num">{s.revision}</td><td>{s.branchedFrom ? `${s.branchedFrom.name} r${s.branchedFrom.revision}` : s.imported ? `${s.imported.file} (${s.imported.sheet})` : '—'}</td><td>
     {me.role === 'finance' && !s.sandbox && s.kind === 'scenario' && working.filter((w: D) => w.id !== s.id && w.kind !== 'scenario').map((w: D) => <Action key={w.id} kind="quiet" label={`Use as ${w.name}`} confirm={`Replace every assumption in ${w.name} (revision ${w.revision}) with ${s.name}?`} run={async () => { await command('scenario-adopt', { from: s.id, into: w.id, revision: w.revision }); await refresh() }} />)}
     {me.role === 'finance' && !s.sandbox && s.kind === 'scenario' && <Action kind="danger" label="Delete" confirm={`Delete ${s.name}?`} run={async () => { await command('scenario-delete', { id: s.id }); await refresh() }} />}
    </td></tr>)}
   </Table>
   {me.role === 'finance' && <Form submit="Branch scenario" onSubmit={async v => { await command('branch', v); await refresh() }}>
    <Field label="Branch from" name="from" options={plans.map((s: D) => ({ value: s.id, label: s.name }))} />
    <Field label="Scenario name" name="name" defaultValue="Downside" />
   </Form>}
   {me.role === 'finance' && <SaveReforecast scenarios={state.scenarios} refresh={refresh} />}
  </section>

  {me.role === 'finance' && <Modeler state={state} refresh={refresh} />}
  <section className="card">
   <h2>Compare</h2>
   <div className="row"><ScenarioPicker label="From" scenarios={state.scenarios} value={a} onChange={setA} /><ScenarioPicker label="To" scenarios={state.scenarios} value={b} onChange={setB} /></div>
   {error && <p role="alert" className="error">{error}</p>}
   {cmp && <>
    <p><a href={`/api/easel/compare.xlsx?a=${a}&b=${b}`} download>Download comparison (Excel)</a></p>
    <ScenarioComparison comparison={cmp} />
    <CashHealth title={`Cash health: ${cmp.left.scenario.name}`} health={cmp.left.cashHealth} currency={leftCurrency} />
    <CashHealth title={`Cash health: ${cmp.right.scenario.name}`} health={cmp.right.cashHealth} currency={rightCurrency} />
    <h3>Changed assumptions ({cmp.changedInputs.length})</h3>
    <ul className="plain">{cmp.changedInputs.map((c: D, i: number) => <li key={i}>{assumptionText(c, cmp)}</li>)}</ul>
    <ChangedCells key={`${cmp.left.scenario.id}|${cmp.right.scenario.id}`} comparison={cmp} />
   </>}
  </section>

  <OfficialCases state={state} refresh={refresh} go={() => {}} />

  <LongRange state={state} refresh={refresh} />

  <section className="card">
   <h2>Proposals</h2>
   <p className="muted">A proposal is a copy of a working plan bound to that plan's exact revision. You (or an agent working for you) change it; finance reviews the changed cells and promotes that exact revision, or nothing changes.</p>
   <Table caption="Proposals" heads={['Proposal', 'Request', 'For', 'By', 'Status', 'Revision', '']}>
    {proposals.map((p: D) => <tr key={p.id}><td>{p.name}</td><td className="wrap">{p.request}</td><td>{p.branchedFrom.name} r{p.branchedFrom.revision}</td><td><Person state={state} email={p.createdBy} /></td><td>{p.proposalStatus}</td><td className="num">{p.revision}</td><td>
     {p.proposalStatus === 'draft' && p.createdBy === me.email && <Action label="Submit for approval" run={async () => { await command('proposal-submit', { id: p.id }); await refresh() }} />}
     {p.proposalStatus === 'submitted' && me.role === 'finance' && <>
      <Action label={`Compare`} kind="quiet" run={async () => { setA(p.branchedFrom.scenario); setB(p.id) }} />
      <Action label={`Promote revision ${p.revision}`} confirm={`Apply this proposal at revision ${p.revision} to ${p.branchedFrom.name}?`} run={async () => { await command('proposal-promote', { id: p.id, revision: p.revision }); await refresh() }} />
      <Form className="row" submit="Decline" onSubmit={async v => { await command('proposal-decline', { id: p.id, reason: v.reason }); await refresh() }}><Field label="Reason to decline" name="reason" /></Form>
     </>}
    </td></tr>)}
   </Table>
   {me.role !== 'viewer' && working.length > 0 && <Form submit="Start a proposal" onSubmit={async v => { await command('proposal-create', v); await refresh() }}>
    <Field label="Change which plan" name="from" options={working.map((s: D) => ({ value: s.id, label: `${s.name} (revision ${s.revision})` }))} />
    <Field label="Proposal name" name="name" />
    <Field label="What should change" name="request" type="textarea" />
   </Form>}
  </section>
 </>
}
