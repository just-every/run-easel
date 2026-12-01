import { GaugeFreshness } from './gauge-freshness'
import { WeeklyCash } from './weekly-cash'
import { FiscalSummary } from './fiscal-summary'
import { Headcount } from './headcount'
import { useDate } from './shared'
import { ActualHistoryOverlay } from './history'
import { FinancingSchedule } from './financing'
import { CashAgreement, CashHealth } from './cash-health'
import { CashAlerts } from './cash-alerts'
import { useEffect, useState, type ReactNode } from 'react'
import type { Shared } from './app'
import type { closedActualRows } from '../easel/views'
import { revealHorizontally } from './scroll'
import { AssetSchedule } from './assets'
import { Statements } from './statements'
import { ReportingCurrency } from './translation'
import { ClosingCashChart } from './chart'
import { api, kindLabel, money, monthLabel, ScenarioPicker, Person, Table, type D } from './shared'
import { Dots, glue } from './dots'

export const defaultScenario = (scenarios: D[]) => (scenarios.find(s => s.kind === 'forecast' && !s.alternativeBudget) ?? scenarios.find(s => s.kind === 'budget' && !s.alternativeBudget) ?? scenarios[0])?.id ?? ''

/** The newest working scenario branched from `id`: the dashed line beside it on the Closing cash chart. */
const comparisonFor = (scenarios: D[], id: string) => scenarios.filter(s => s.kind === 'scenario' && s.status === 'working' && s.branchedFrom?.scenario === id).at(-1)

/** The plan as a profit and loss by month, with the arithmetic behind any cell one click away. */
export function Overview({ state, refresh }: Shared) {
 const displayDate = useDate()
 const plans = state.scenarios.filter((s: D) => s.kind !== 'proposal' || s.status === 'working')
 const [id, setId] = useState(defaultScenario(plans))
 const [view, setView] = useState<D | null>(null)
 const [other, setOther] = useState<D | null>(null)
 const [department, setDepartment] = useState('')
 const [trace, setTrace] = useState<{ line: D; month: string } | null>(null)
 const [error, setError] = useState('')
 const comparison = comparisonFor(state.scenarios, id)
 useEffect(() => { if (!id) return; let live = true; setView(null); api(`scenario/${id}?includeModelRevision=1`).then(v => { if (live) setView(v) }, e => { if (live) setError(e.message) }); return () => { live = false } }, [id, state])
 useEffect(() => { let live = true; setOther(null); if (comparison) api(`scenario/${comparison.id}`).then(v => { if (live) setOther(v) }, e => setError(e.message)); return () => { live = false } }, [comparison?.id, state])
 if (!id) return <section className="card"><p>No scenario yet.</p></section>
 const currency = view?.workspace.currency ?? state.workspace.currency
 const lines = view?.lines ?? []
 const departments = view?.departments ?? []
 const calc = view?.calculation
 const sc = view?.scenario
 const cells = new Map<string, D[]>()
 for (const c of calc?.cells ?? []) {
  if (department && c.department !== department) continue
  const key = `${c.line}|${c.month}`
  const group = cells.get(key) ?? []
  group.push(c)
  cells.set(key, group)
 }
 const cell = (line: string, month: string) => cells.get(`${line}|${month}`) ?? []
 const sum = (line: string, month: string) => cell(line, month).reduce((a, c) => a + c.amount, 0)
 const deptName = (d: string) => departments.find((x: D) => x.id === d)?.name ?? 'No department'
 const actual = (m: string) => m <= (calc?.actualsThrough ?? '')
 const closing = (c: D) => calc.months.map((m: string) => c.cash.find((x: D) => x.month === m)?.closing ?? 0)
 const series = calc ? [{ name: sc.name, values: closing(calc) }, ...(other?.calculation ? [{ name: other.scenario.name, values: closing(other.calculation) }] : [])] : []
 const last = series[0]?.values.at(-1)
 const traceCells = trace ? cell(trace.line.id, trace.month) : []
 const traceActual = trace && sc?.status === 'working' && traceCells.some(c => c.basis === 'actual')
 const tracePath = traceActual ? `scenario/${encodeURIComponent(id)}/actual-rows?${new URLSearchParams({ month: trace.month, line: trace.line.id, revision: String(view?.modelRevision), ...(department ? { department } : {}) })}` : ''
 return <>
  <div className="row spread controls">
   <div className="row">
    <ScenarioPicker scenarios={plans} value={id} onChange={v => { setId(v); setTrace(null) }} />
    <label className="inline">Department<select aria-label="Department" value={department} onChange={e => { setDepartment(e.target.value); setTrace(null) }}><option value="">All departments</option>{departments.map((d: D) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
    <a href={`/api/easel/scenario/${id}/document.xlsx${department ? `?department=${encodeURIComponent(department)}` : ''}`} download>Download Excel</a>
    <a href={`/api/easel/scenario/${id}/document.csv`} download>Download CSV</a>
   </div>
   {sc && <Dots as="p" className="muted">
    {`Revision ${sc.revision}`}
    {sc.status === 'frozen' ? sc.kind === 'reforecast' ? 'frozen' : <>approved by <Person state={state} email={sc.approval?.by} /> at <span className="date-token">{displayDate(sc.approval?.at)}</span></> : sc.status}
    {sc.status === 'frozen' && sc.kind === 'reforecast' && <>saved by <Person state={state} email={sc.reforecast?.by} /> at <span className="date-token">{displayDate(sc.reforecast?.at)}</span></>}
    {sc.actualsThrough && `actuals through ${monthLabel(sc.actualsThrough)}`}
    {sc.branchedFrom && `branched from ${glue(sc.branchedFrom.name)} at revision ${sc.branchedFrom.revision}`}
   </Dots>}
  </div>
  {error && <p role="alert" className="error">{error}</p>}
  <GaugeFreshness rows={view?.gaugeFreshness} department={department} />
  <div className={trace ? 'overview has-trace' : 'overview'}>
   <div className="overview-main">
    {!department && view?.cashHealth && <CashHealth health={view.cashHealth} currency={currency} />}
    {!department && <CashAgreement state={state} refresh={refresh} />}
    {!department && <CashAlerts state={state} />}
    {view && <FiscalSummary view={view} department={department} />}
    {calc && !department && <section className="card">
     <ClosingCashChart ticks axis={calc.months.length > 12 ? 'years' : 'every'} months={calc.months} actualsThrough={calc.actualsThrough} currency={currency} series={series}
      label={`Closing cash by month, ${series.map(s => s.name).join(' and ')}${last === undefined ? '' : `; ${money(last, currency)} at ${monthLabel(calc.months.at(-1))}`}.`} />
    </section>}
    {calc && <section className="card">
     <h2>Profit and loss</h2>
     <p className="muted">Shaded months are actuals. Choose an amount to see its details.</p>
     <Table caption="Profit and loss by month" heads={['Line', ...calc.months.map((m: string) => <span className={actual(m) ? 'actual' : ''}>{monthLabel(m)}</span>), 'Total']}>
      {(['revenue', 'cost-of-sales', 'operating-expense'] as const).flatMap(type => [
       <tr key={type}><th scope="rowgroup">{kindLabel[type]}</th><td colSpan={calc.months.length + 1} /></tr>,
       ...lines.filter((l: D) => l.type === type).map((l: D) => <tr key={l.id}><td className="indent">{l.name}</td>{calc.months.map((m: string) => {
        const v = sum(l.id, m), chosen = trace?.line.id === l.id && trace?.month === m
        const hasActual = cell(l.id, m).some(c => c.basis === 'actual')
        return <td key={m} className={`num${actual(m) ? ' actual' : ''}`}>
         {v === 0 && !hasActual ? '—' : <button className="cell" type="button" aria-pressed={chosen} aria-label={`${l.name} ${monthLabel(m)}: how it was calculated`} onClick={e => {
          const button = e.currentTarget
          revealHorizontally(button, true)
          setTrace({ line: l, month: m })
          requestAnimationFrame(() => revealHorizontally(button, true))
         }}>{money(v, currency)}</button>}
        </td>
       })}<td className="num">{money(calc.months.reduce((a: number, m: string) => a + sum(l.id, m), 0), currency)}</td></tr>),
      ])}
      {!department && <tr className="total"><td>Profit</td>{calc.profit.map((p: D) => <td key={p.month} className={`num${actual(p.month) ? ' actual' : ''}`}>{money(p.profit, currency)}</td>)}<td className="num">{money(calc.profit.reduce((a: number, p: D) => a + p.profit, 0), currency)}</td></tr>}
     </Table>
    </section>}
    {calc && !department && <section className="card">
     <h2>Cash</h2>
     <Table caption="Monthly cash" heads={['', ...calc.months.map(monthLabel)]}>
      {(['opening', 'collections', 'payments', 'closing'] as const).map(k => <tr key={k} className={k === 'closing' ? 'total' : ''}><td>{k[0].toUpperCase() + k.slice(1)}</td>{calc.cash.map((m: D) => <td key={m.month} className="num">{money(m[k], currency)}</td>)}</tr>)}
     </Table>
     <p className="muted trace">{calc.cash[0]?.trace}</p>
     {calc.warnings.length > 0 && <><h3>Check these</h3><ul className="plain">{calc.warnings.map((w: string) => <li key={w}>{w}</li>)}</ul></>}
    </section>}
    {view && !department && <WeeklyCash key={id} state={state} refresh={refresh} scenario={id} editable={sc?.status === 'working'} />}
    {calc && !department && <FinancingSchedule calculation={calc} currency={currency} />}
    {calc && !department && <Statements calculation={calc} currency={currency} />}
    {calc && !department && <ReportingCurrency state={state} refresh={refresh} scenario={id} />}
    {view && <Headcount scenario={id} state={state} department={department} />}
    {view && <ActualHistoryOverlay view={view} department={department} />}
    {calc && <AssetSchedule calculation={{ ...calc, assets: (calc.assets ?? []).filter((a: D) => !department || a.department === department) }} currency={currency} />}
   </div>
   {trace && calc && <TracePanel heading={`${trace.line.name}, ${monthLabel(trace.month)}`} onClose={() => setTrace(null)}>
    {tracePath ? <ActualTrace key={tracePath} path={tracePath} total={sum(trace.line.id, trace.month)} currency={currency} /> :
     <CalculationTrace sources={traceCells.flatMap(c => c.sources.map((s: D) => ({ ...s, department: deptName(c.department) })))} currency={currency} />}
   </TracePanel>}
  </div>
 </>
}

/** A chosen amount's arithmetic: a card beside the P&L on wide screens, a bottom sheet on phones. */
function TracePanel({ heading, children, onClose }: { heading: string; children: ReactNode; onClose: () => void }) {
 return <section className="card trace-panel" aria-live="polite" aria-label={heading}>
  <span className="grab" aria-hidden="true" />
  <h2>{heading}</h2>
  {children}
  <button type="button" className="quiet" onClick={onClose}>Close</button>
 </section>
}

function CalculationTrace({ sources, currency }: { sources: D[]; currency: string }) {
 return <ul>{sources.map((s, i) => { const at = s.trace.lastIndexOf(' = '); return <li key={i}>
  <p className="trace-from"><Dots>{s.department}{s.label}</Dots><span>{money(s.amount, currency)}</span></p>
  <p className="trace-math">{at < 0 ? s.trace : <>{s.trace.slice(0, at + 3)}<strong>{s.trace.slice(at + 3)}</strong></>}</p>
 </li> })}</ul>
}

type ActualDetail = Awaited<ReturnType<typeof closedActualRows>>
type LedgerRow = ActualDetail['rows'][number]

function ActualTrace({ path, total, currency }: { path: string; total: number; currency: string }) {
 const [detail, setDetail] = useState<ActualDetail | null>(null)
 const [error, setError] = useState('')
 useEffect(() => {
  let live = true
  api(path).then(result => { if (live) setDetail(result) }, e => { if (live) setError(e.message) })
  return () => { live = false }
 }, [path])
 return <>
  <p className="trace-from"><span>Actual total</span><span>{money(total, currency)}</span></p>
  {error ? <p role="alert" className="error">{error}</p> : detail === null ? <p className="muted">Loading ledger rows…</p> : <>
   {detail.rows.length > 0 && <LedgerRows rows={detail.rows} currency={currency} label="Accepted ledger rows" />}
   {detail.allocations?.length ? <><h3>Allocation adjustments</h3><CalculationTrace sources={detail.allocations} currency={currency} /></> : null}
   {detail.sharedRows?.length ? <>
    <h3>Ledger rows behind shared costs</h3>
    <p className="muted">These original amounts are apportioned in the allocation adjustments above.</p>
    <LedgerRows rows={detail.sharedRows} currency={currency} label="Shared cost ledger rows" />
   </> : null}
  </>}
 </>
}

function LedgerRows({ rows, currency, label }: { rows: LedgerRow[]; currency: string; label: string }) {
 const displayDate = useDate()
 return <ul aria-label={label}>{rows.map(row => <li key={row.id}>
    <p className="trace-from"><span>{row.description || row.account}</span><span>{money(row.amount, currency)}</span></p>
    <p className="trace-math"><Dots>{displayDate(row.date)}{row.reference}</Dots></p>
    <p className="trace-math"><Dots>{row.file}{`Row ${row.line}`}</Dots></p>
    {row.providerUrl && <a href={row.providerUrl} target="_blank" rel="noreferrer">Open transaction</a>}
 </li>)}</ul>
}
