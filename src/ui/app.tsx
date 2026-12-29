import { CalculationState } from './calculation-state'
import { SavedReports } from './saved-reports'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Dashboards } from './dashboards'
import { Activity } from './activity'
import { Actuals } from './actuals'
import { Cycle, CycleRecordUnavailable } from './cycle'
import { Overview } from './overview'
import { Plan } from './plan'
import { Pipeline } from './pipeline'
import { Review } from './review'
import { Scenarios } from './scenarios'
import { Settings } from './settings'
import { ClosingCashChart } from './chart'
import { DateFormatContext, addMonths, api, ApiError, type D } from './shared'
import { SetupPlan } from './starter-models'
import { CashDrivers } from './tree/cash-drivers'
import { TopBar, PageHead } from './top-bar'
import branding from '../branding.json'

const SECTIONS = [
 { label: 'Forecast', tabs: [
   { id: 'cash', label: 'Cash', roles: ['finance', 'contributor', 'viewer'] },
   { id: 'overview', label: 'Overview', roles: ['finance', 'contributor', 'viewer'] },
   { id: 'plan', label: 'Plan', roles: ['finance', 'contributor'] },
   { id: 'scenarios', label: 'Scenarios', roles: ['finance', 'contributor', 'viewer'] },
 ] },
 { label: 'Inputs', tabs: [
   { id: 'actuals', label: 'Actuals', roles: ['finance'] },
   { id: 'pipeline', label: 'Pipeline', roles: ['finance'] },
 ] },
 { label: 'Approvals', tabs: [
   { id: 'cycle', label: 'Budget cycle', roles: ['finance', 'contributor', 'viewer'] },
   { id: 'review', label: 'Review', roles: ['finance', 'contributor', 'viewer'] },
 ] },
 { label: 'Reporting', tabs: [
   { id: 'reports', label: 'Reports', roles: ['finance', 'contributor', 'viewer'] },
   { id: 'dashboards', label: 'Dashboards', roles: ['finance', 'contributor', 'viewer'] },
 ] },
 { label: 'Workspace', tabs: [
   { id: 'activity', label: 'Activity', roles: ['finance'] },
   { id: 'settings', label: 'Settings', roles: ['finance'] },
 ] },
]
const TABS = SECTIONS.flatMap(section => section.tabs)

function Navigation({ role, tab, go }: { role: string; tab: string; go: Shared['go'] }) {
 return <nav className="tabs" aria-label={branding.name}>
  {SECTIONS.map(section => {
   const tabs = section.tabs.filter(t => t.roles.includes(role))
   if (!tabs.length) return null
   return <div key={section.label} role="group" aria-label={section.label} className="tab-group">
    <span aria-hidden="true">{section.label}</span>
    {tabs.map(t => <button key={t.id} type="button" aria-current={tab === t.id ? 'page' : undefined} onClick={() => go(t.id)}>{t.label}</button>)}
   </div>
  })}
 </nav>
}

export type Shared = { state: D; refresh: () => Promise<void>; go: (tab: string) => void }

function appLocation(): { tab?: string; cycleRecord?: string; reportId?: string } {
 // The server renders the loading state without a browser URL.
 if (typeof window === 'undefined') return {}
 const params = new URLSearchParams(window.location.search)
 const tab = params.has('departmentStatement') ? 'review' : params.has('calendar') ? 'cycle' : TABS.find(t => t.id === params.get('tab'))?.id
 // Other tabs remember where to return without carrying the report in their URLs.
 const reportId = tab === 'reports' ? params.get('report') ?? undefined : window.history.state?.easelReport
 return { tab, cycleRecord: tab === 'cycle' ? params.get('record') ?? undefined : undefined, reportId }
}

export function App() {
 const [state, setState] = useState<D | null>(null)
 const [error, setError] = useState('')
 const [signedOut, setSignedOut] = useState(false)
 const request = useRef(0)
 const [calculation, setCalculation] = useState<D | null>(null)
 const [{ tab: requestedTab, cycleRecord, reportId }, setLocation] = useState(appLocation)
 const tab = requestedTab ?? (state?.workspace?.firstRun && ['finance', 'contributor'].includes(state.me.role) ? 'plan' : 'cash')
 const refresh = useCallback(async () => {
  const current = ++request.current
  try { const next = await api('state'); if (current === request.current) { setState(next); setError(''); setSignedOut(false) } }
  catch (e) { if (current === request.current) { setError((e as Error).message); setSignedOut(e instanceof ApiError && e.status === 401) } }
 }, [])
 const go = useCallback((next: string, report = reportId) => {
  const url = new URL(window.location.href)
  url.searchParams.set('tab', next)
  if (next !== 'review') url.searchParams.delete('departmentStatement')
  if (next !== 'cycle') url.searchParams.delete('calendar')
  url.searchParams.delete('record')
  if (next === 'reports' && report !== undefined) url.searchParams.set('report', report)
  else url.searchParams.delete('report')
  window.history.pushState({ ...window.history.state, easelReport: report }, '', url)
  setLocation(appLocation())
 }, [reportId])
 useEffect(() => { void refresh() }, [refresh, tab, cycleRecord])
 useEffect(() => {
  const conflict = () => { void refresh() }
  const back = () => setLocation(appLocation())
  window.addEventListener('easel-conflict', conflict)
  window.addEventListener('popstate', back)
  return () => { window.removeEventListener('easel-conflict', conflict); window.removeEventListener('popstate', back) }
 }, [refresh])
 useEffect(() => {
  const progress = (event: Event) => { const job = (event as CustomEvent).detail; setCalculation(job.status === 'completed' ? null : job); if (job.status === 'completed') void refresh() }
  window.addEventListener('easel-calculation', progress)
  return () => window.removeEventListener('easel-calculation', progress)
 }, [refresh])
 if (signedOut) return <main className="shell"><section className="card solo"><h1>Sign in to {branding.name}</h1><p>Your session is needed to open this plan.</p><a href={`/signin?returnTo=${encodeURIComponent(`/app${window.location.search}`)}`}>Sign in</a></section></main>
 if (!state) return <main className="shell"><p className="status" role={error ? 'alert' : 'status'}>{error || 'Loading the plan…'}</p></main>
 const role = state.me.role
 const header = (nav?: ReactNode) => <TopBar state={state} nav={nav} />
 if (!role) return <main className="shell">{header()}<section className="card solo"><h2 className="lead">Waiting for finance</h2>{cycleRecord && <CycleRecordUnavailable />}<p className="muted">You are signed in, but finance has not added you to this plan yet. Ask them to add you under Settings → People.</p><EmptyYear start={state.workspace?.planStart} /></section></main>
 if (!state.workspace) return <main className="shell">{header()}{cycleRecord && <CycleRecordUnavailable />}{role === 'finance' ? <SetupPlan refresh={refresh} /> : <section className="card solo"><h2 className="lead">Finance is still setting up the plan.</h2><EmptyYear /></section>}</main>
 const shared: Shared = { state, refresh, go }
 return <DateFormatContext.Provider value={state.workspace.dateFormat ?? 'MM/DD/YYYY'}><main className="shell" lang={state.workspace.locale ?? 'en-US'}>
  {header(<Navigation role={role} tab={tab} go={go} />)}
  {state.workspace.calendar && state.workspace.calendar !== 'calendar-month' && <p className="note">{state.workspace.calendar} retail calendar. YYYY-MM inputs and headings are consecutive accounting-period keys, not Gregorian months. See Overview → Fiscal summaries → Accounting periods for dates.</p>}
  {tab !== 'cash' && <PageHead state={state} />}
  {error && <p role="alert" className="error">{error}</p>}
  {calculation && <CalculationState state={state} job={calculation} continueImport={() => { setCalculation(null); go('actuals') }} reload={async () => { setCalculation(null); await refresh() }} />}
  {!calculation && <>
  {tab === 'cash' && <CashDrivers {...shared} />}
  {tab === 'overview' && <Overview {...shared} />}
  {tab === 'reports' && <SavedReports {...shared} reportId={reportId} selectReport={id => go('reports', id)} />}
  {tab === 'dashboards' && <Dashboards {...shared} />}
  {tab === 'plan' && <Plan {...shared} />}
  {tab === 'pipeline' && <Pipeline {...shared} />}
  {tab === 'actuals' && <Actuals {...shared} />}
  {tab === 'cycle' && <Cycle key={cycleRecord} {...shared} record={cycleRecord} />}
  {tab === 'scenarios' && <Scenarios {...shared} />}
  {tab === 'review' && <Review {...shared} />}
  {tab === 'settings' && <Settings {...shared} />}
  {tab === 'activity' && <Activity state={state} />}
  </>}
 </main></DateFormatContext.Provider>
}

/** The empty graph-paper year behind a waiting state: decoration only. */
function EmptyYear({ start }: { start?: string }) {
 const now = new Date(), year = now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1
 const first = start ?? `${year}-07`
 return <div className="empty-year"><ClosingCashChart decorative ticks label="" months={Array.from({ length: 12 }, (_, i) => addMonths(first, i))} series={[]} /></div>
}
