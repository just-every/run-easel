import { useEffect, useRef, useState } from 'react'
import type { Shared } from './app'
import { Action, api, command, Field, Form, money, Table, useDate, type D } from './shared'
import { CashSchedule } from './cash-schedule'
import { FilePicker } from './file-picker'
import { PantryCashReview } from './pantry-cash'

async function payrollResponse(scenario: string, body: D) {
 const response = await fetch(`/api/easel/weekly-cash/${scenario}/payroll-schedule`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
 if (!response.ok || response.status === 202) {
  const error = await response.json().catch(() => ({})) as D
  throw Error(error.error ?? (response.status === 202 ? 'The scenario is still calculating. Review the payroll schedule when it finishes.' : 'Payroll schedule review failed'))
 }
 return response
}

function PayrollScheduleReview({ scenario, revision, basis, start }: { scenario: string; revision: number; basis: string; start: string }) {
 const [file, setFile] = useState<File | null>(null), [review, setReview] = useState<{ view: D; csv: string } | null>(null)
 const selected = useRef<File | null>(null)
 const [exportError, setExportError] = useState('')
 const date = useDate()
 useEffect(() => () => { selected.current = null }, [])
 return <div aria-label="Payroll schedule review">
  <Form submit="Review payroll schedule" onSubmit={async () => {
   setReview(null); setExportError('')
   if (!file || file.size > 2_000_000) throw Error('Choose a payroll schedule CSV of at most 2 MB')
   try {
    const csv = await file.text()
    const view: D = await (await payrollResponse(scenario, { csv, revision, basis, start })).json()
    if (selected.current === file) setReview({ view, csv })
   } catch (error) {
    if (selected.current === file) throw error
   }
  }}>
   <FilePicker label="Payroll schedule CSV" button="Choose payroll schedule CSV" accept=".csv,text/csv" filename={file?.name} onFile={async next => { selected.current = next; setFile(next); setReview(null); setExportError('') }} />
   <p>Use the CSV headers <code>Planned Pay Date,Run Date,Amount,Currency</code>, YYYY-MM-DD dates, and a decimal point for cents. Each planned pay date replaces its full payroll estimate. For a split payroll, repeat the planned pay date with one total per run date. The preview lasts while you review this file.</p>
  </Form>
  {exportError && <p role="alert" className="error">{exportError}</p>}
  {review && <>
   <Table caption="Payroll estimate replacements" heads={['Planned pay date', 'Estimated payroll removed', 'Run date', 'Run amount']}>
    {review.view.payrollSchedule.map((row: D) => <tr key={`${row.plannedDate}/${row.runDate}`}><td>{date(row.plannedDate)}</td><td className="num">{money(row.estimatedPayments, review.view.currency)}</td><td>{date(row.runDate)}</td><td className="num">{money(row.payments, review.view.currency)}</td></tr>)}
   </Table>
   <Action label="Download payroll weekly cash Excel" run={async () => {
    try {
     const response = await payrollResponse(scenario, { csv: review.csv, revision, basis, start, fingerprint: review.view.fingerprint, format: 'xlsx' })
     const workbook = await response.blob()
     if (selected.current !== file) return
     const url = URL.createObjectURL(workbook), link = document.createElement('a')
     link.href = url; link.download = 'easel-payroll-weekly-cash.xlsx'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
     if (selected.current === file) { setReview(null); setExportError((error as Error).message) }
    }
   }} />
   <CashSchedule view={review.view} />
  </>}
 </div>
}

export function WeeklyCash({ state, refresh, scenario, editable }: Pick<Shared, 'state' | 'refresh'> & { scenario: string; editable: boolean }) {
 const [view, setView] = useState<D | null>(null), [start, setStart] = useState(''), [basis, setBasis] = useState('plan'), [error, setError] = useState(''), [source, setSource] = useState('plan')
 const date = useDate()
 const revision = state.scenarios.find((s: D) => s.id === scenario)?.revision
 const payrollAllowed = state.me.role === 'finance' && state.me.payDetail && editable
 const activeSource = source === 'payroll' && !payrollAllowed ? 'plan' : source
 useEffect(() => { setBasis('plan'); setStart(''); setSource('plan') }, [scenario, editable])
 useEffect(() => { let live = true; setView(null); setError(''); api(`weekly-cash/${scenario}?basis=${basis}${start ? `&start=${start}` : ''}`).then(v => { if (live) setView(v) }, e => { if (live) setError(e.message) }); return () => { live = false } }, [scenario, start, basis, state])
 return <section className="card" aria-label="13-week planned cash">
  <h2>13-week planned cash</h2>
  {state.me.role === 'finance' && editable && <label>Cash basis<select aria-label="Weekly cash basis" value={basis} onChange={e => { setBasis(e.target.value); setStart('') }}><option value="plan">Planned opening cash</option><option value="bank">Observed Plaid bank balance</option></select></label>}
  <label>First day<input aria-label="Weekly cash first day" type="date" value={start || (activeSource !== 'pantry' ? view?.start : '') || ''} onChange={e => setStart(e.target.value)} /></label>
  {state.me.role === 'finance' && editable && <label>Cash sources<select aria-label="Weekly cash sources" value={activeSource} onChange={e => setSource(e.target.value)}><option value="plan">Planning schedules</option><option value="pantry">Review Pantry open items with planning schedules</option>{payrollAllowed && <option value="payroll">Review uploaded payroll schedule</option>}</select></label>}
  {activeSource === 'pantry' && <PantryCashReview key={`${scenario}-${basis}-${start}-${revision}`} scenario={scenario} basis={basis} start={start} render={combined => <CashSchedule view={combined} />} />}
  {activeSource === 'payroll' && <PayrollScheduleReview key={`${scenario}-${basis}-${start}-${revision}`} scenario={scenario} revision={revision} basis={basis} start={start} />}
  {activeSource === 'plan' && error && <p role="alert" className="error">{error}</p>}
  {activeSource === 'plan' && view && !view.available && <p>{view.reason}</p>}
  {activeSource === 'plan' && view?.available && <>
   <a href={`/api/easel/weekly-cash/${scenario}/document.xlsx?start=${view.start}&basis=${basis}`} download>Download weekly cash Excel</a>
   <CashSchedule view={view} />
  </>}
  {view?.available && state.me.role === 'finance' && editable && <Form key={`${scenario}-${view.start}`} submit="Save weekly adjustment" onSubmit={async v => { await command('weekly-cash-override', { ...v, scenario }); await refresh() }}>
    <Field label="Week starting" name="start" type="select" options={view.weeks.filter((w: D) => w.available).map((w: D) => ({ value: w.start, label: `${date(w.start)}–${date(w.end)}` }))} />
    <Field label="Cash adjustment" name="adjustment" hint="Signed amount added at week end; replaces this week's prior adjustment." />
    <Field label="Adjustment note" name="note" />
   </Form>}
 </section>
}
