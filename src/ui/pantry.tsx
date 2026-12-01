import { useEffect, useState } from 'react'
import { Action, api, Field, Form, money, Table, type D } from './shared'

const connectionPath=['connections','pantry'].join('/')
const importPath=['import','pantry'].join('/')

const pantryCadences = [{value:'manual',label:'Manual'},{value:'hourly',label:'Hourly'},{value:'nightly',label:'Nightly at 03:00'},{value:'weekly',label:'Monday at 03:00'}]
const reviewLabels:Record<string,string> = {open:'Awaiting review',approved:'Approved for import',rejected:'Rejected',resolved:'No remaining difference'}

export function PantryConnection({currency}:{currency:string}) {
 const [connection,setConnection]=useState<D|null>(null),[error,setError]=useState('')
 const load=async()=>{setError('');try{setConnection(await api(connectionPath))}catch(e){setError((e as Error).message)}}
 useEffect(()=>{void load()},[])
 useEffect(()=>{
  if (!connection) return
  const record = new URL(window.location.href).searchParams.get('record')
  if (record === 'pantry' || record?.startsWith('pantry-')) document.getElementById(record)?.scrollIntoView({ block: 'start' })
 },[connection?.origin, connection?.restatements?.length])
 const update=async (op:string,values:D={})=>setConnection(await api(`${connectionPath}/${op}`,values))
 return <section className="card" id="pantry">
  <h2>Pantry connection</h2>
  {error && <p role="alert" className="error">{error}</p>}
  {connection && <>
   <Table caption="Pantry connection" heads={['Setting','Value']}>
    <tr><td>Status</td><td>{connection.connected?'Connected':'Disconnected'}</td></tr>
    <tr><td>Origin</td><td>{connection.origin??'Not configured'}</td></tr>
    <tr><td>Read scopes</td><td>{connection.scopes.join(', ')}</td></tr>
    <tr><td>Schedule</td><td>{pantryCadences.find(c=>c.value===connection.schedule)?.label} · {connection.timeZone}</td></tr>
    {(connection.connected || connection.lastGood) && <tr><td>Ledger freshness</td><td>{connection.stale?'Stale':'Current'}</td></tr>}
    {(connection.connected || connection.lastGood) && <tr><td>Last successful refresh</td><td>{connection.lastRefresh??'No successful Pantry refresh yet'}</td></tr>}
    {connection.lastGood && <tr><td>Last reconciled ledger</td><td>{connection.lastGood.from} through {connection.lastGood.to} · {connection.lastGood.rowCount} posted rows · {connection.lastGood.accountCount} accounts</td></tr>}
    {connection.scheduledAt && <tr><td>Last scheduled refresh</td><td>{connection.scheduledAt} · dispatched {connection.dispatchedAt} · {connection.scheduleZone}</td></tr>}
    {connection.owner && <tr><td>Owner</td><td>{connection.owner}</td></tr>}
    {connection.suffix && <tr><td>Last credential suffix</td><td>••••{connection.suffix}</td></tr>}
   </Table>
   {connection.error && <p role="alert" className="error">{connection.error}</p>}
   {!connection.configured && <p>Ask the installation owner to configure PANTRY_ORIGIN before connecting.</p>}
   {connection.configured && !connection.connected && <Form submit="Connect Pantry" onSubmit={async(v,form)=>{await api(`${connectionPath}/connect`,v);form.reset();await load()}}>
    <Field label="Pantry read credential" name="key" type="password" />
    <Field label="Allow read-only Pantry accounts, periods, posted journals and financial reports" name="consent" type="checkbox" />
   </Form>}
   {connection.connected && <>
    <p className="muted">Refresh reconciles posted rows to Pantry’s trial balances. Review ledger changes before accepting them in Actuals.</p>
    <Form key={connection.refreshSchedule?.id} submit="Save Pantry schedule" onSubmit={v=>update('schedule',v)}>
     <Field label="Pantry refresh cadence" name="cadence" defaultValue={connection.schedule} options={pantryCadences} />
     <Field label="Pantry refresh start month" name="fromMonth" type="month" defaultValue={connection.refreshSchedule?.fromMonth??connection.defaultFromMonth} hint="Reads from the first day of this month through today in the company time zone." />
     <Field label="Allow scheduled read-only Pantry ledger refreshes" name="consent" type="checkbox" required={false} />
    </Form>
    <div className="actions">
     <Action label="Refresh Pantry ledger now" run={()=>update('refresh')} />
     <Action label="Reload Pantry status" kind="quiet" run={load} />
     <Action label="Disconnect Pantry" kind="danger" run={()=>update('disconnect')} />
    </div>
   </>}
   <p className="muted">{connection.ownerStep}</p>
   {connection.restatements.length>0 && <><h3>Pantry closed-month corrections</h3>
    {connection.restatements.map((r:D)=><div className="card-row" key={r.id} id={r.id}>
     <h4>{r.month} · {reviewLabels[r.status] ?? r.status}</h4>
     <p>{r.changedRows} changed ledger rows · observed {r.observedAt}</p>
     {r.accounts ? <>
      <Table caption={`Pantry correction for ${r.month}`} heads={['Account','Source department','Affected line','Debit-positive change']}>
       {r.accounts.map((a:D,i:number)=><tr key={i}><td>{a.code} · {a.name}</td><td>{a.department}</td><td>{a.line??'Unmapped'}</td><td>{money(a.cents,currency)}</td></tr>)}
      </Table>
      <p>Published packs covering this month</p>
      {r.publishedPacks.length ? <ul>{r.publishedPacks.map((p:D)=><li key={p.id}><a href={`/api/easel/pack/${p.id}/document.html`}>{p.title}</a></li>)}</ul> : <p>None</p>}
      <p>Kept forecasts covering this month</p>
      {r.keptForecasts.length ? <ul>{r.keptForecasts.map((f:D)=><li key={f.id}><a href={`/api/easel/snapshot/${f.id}`}>{f.name} · {f.month}</a></li>)}</ul> : <p>None</p>}
      {r.decidedAt && <p>Reviewed by {r.decidedBy} at {r.decidedAt}.</p>}
      {r.correctingFile && <p>A change to an accepted date, account or dimension requires a correcting file in Actuals.</p>}
      {connection.connected && r.status==='approved' && !r.correctingFile && <p><a href={`/app?tab=actuals&record=${encodeURIComponent(r.id)}#pantry-import`}>Review and accept the approved change in Actuals</a></p>}
      {connection.connected && r.status==='open' && <div className="actions">
       <Action label="Approve Pantry correction" run={()=>update('restatement',{id:r.id,fingerprint:r.fingerprint,decision:'approved'})} />
       <Action label="Reject Pantry correction" kind="quiet" run={()=>update('restatement',{id:r.id,fingerprint:r.fingerprint,decision:'rejected'})} />
      </div>}
     </> : <p>Pay detail permission is required to review the changes.</p>}
    </div>)}
   </>}
  </>}
 </section>
}

export function PantryImport({state,refresh}:{state:D;refresh:()=>Promise<void>}) {
 const [connection,setConnection]=useState<D|null>(null),[preview,setPreview]=useState<D|null>(null),[range,setRange]=useState<D|null>(null)
 useEffect(()=>{api(connectionPath).then(setConnection,()=>setConnection(null))},[state])
 const correction = connection?.restatements.find((r:D)=>r.status==='approved' && !r.correctingFile &&
  r.id===new URL(window.location.href).searchParams.get('record'))
 useEffect(()=>{if(correction) document.getElementById('pantry-import')?.scrollIntoView({block:'start'})},[correction?.id])
 if(!connection?.connected)return null
 return <section className="card" id="pantry-import">
  <h2>Pull Pantry actuals</h2>
  <p>Pantry ledger refresh is {connection.stale?'stale':'current'}. Last successful refresh {connection.lastRefresh??'unavailable'}. <a href="/app?tab=settings&amp;record=pantry">Pantry connection</a></p>
  <p className="muted">Choose a posted-date range to backfill or refresh. Preview reconciles the ledger with both boundary trial balances. Unchanged amounts are never imported twice. Map new accounts in Settings, then preview again.</p>
  <Form key={correction?.id} submit="Preview Pantry actuals" onSubmit={async v=>{setPreview(null);setRange(v);setPreview(await api(`${importPath}/preview`,v))}}>
   <Field label="Pantry from date" name="from" type="date" defaultValue={correction?.reviewRange?.from??correction?.affectedFrom??`${state.workspace.planStart}-01`} />
   <Field label="Pantry through date" name="to" type="date" defaultValue={correction?.reviewRange?.to??correction?.affectedTo??new Date().toISOString().slice(0,10)} />
  </Form>
  {preview && <>
   <p role="status">{preview.unchanged?'Pantry is unchanged; no rows to accept.':`${preview.changedRows} changed rows. Boundary trial balances agree.`}</p>
   <Table caption="Pantry source periods" heads={['From','Through','Status']}>{preview.source.periods.map((p:D)=><tr key={p.id}><td>{p.start}</td><td>{p.end}</td><td>{p.status}</td></tr>)}</Table>
   {!preview.unchanged && <>
    <Table caption="Pantry account review" heads={['Account','Name','Mapping','Net']}>
     {preview.accounts.map((a:D)=><tr key={a.account}><td>{a.account}</td><td>{a.name}</td><td>{a.mappingStatus==='ambiguous'?'Conflicting rules':a.target?(a.ruleIds.length?'Automatic rule':'Single account'):'Not mapped'}</td><td>{money(a.net,state.workspace.currency)}</td></tr>)}
    </Table>
    {(preview.unmappedAccounts.length>0||preview.unmappedDepartments.length>0) && <p role="alert">Map every account and department in Settings, then preview again.</p>}
    {!!preview.restatementsRequired?.length && <p role="alert">Review the closed-month changes for {preview.restatementsRequired.join(', ')} in <a href="/app?tab=settings&amp;record=pantry">Connections</a> before accepting.</p>}
    {!preview.unmappedAccounts.length && !preview.unmappedDepartments.length && !preview.restatementsRequired?.length && <Action label="Accept reviewed Pantry rows" run={async()=>{
     await api(`${importPath}/commit`,{...range,fingerprint:preview.fingerprint,sourceFingerprint:preview.sourceFingerprint})
     setPreview(null);await refresh()
    }} />}
   </>}
  </>}
 </section>
}
