import { useState } from 'react'
import { Action, api, money, Table, type D } from './shared'
import { FilePicker } from './file-picker'
const fileBase64 = async (file:File) => { const bytes = new Uint8Array(await file.arrayBuffer()); let raw = ''; for (let i=0;i<bytes.length;i+=0x8000) raw += String.fromCharCode(...bytes.subarray(i,i+0x8000)); return btoa(raw) }

/** Original provider exports plus an explicit buyer mapping, reviewed before saving. */
export function IncumbentImport({state,refresh}:{state:D;refresh:()=>Promise<void>}) {
 const [provider,setProvider] = useState('adaptive'), [files,setFiles] = useState<File[]>([]), [recipe,setRecipe] = useState<D|null>(null), [preview,setPreview] = useState<D|null>(null), [error,setError] = useState('')
 const body = async () => {
  if (!recipe) throw Error('Choose the buyer mapping first')
  const listed = recipe.files ?? files.map(f=>({name:f.name}))
  if (provider === 'liveplan' && (listed.length !== files.length || files.some(file=>!listed.some((meta:D)=>meta.name===file.name)))) throw Error('List every attached LivePlan export and its scenario in the buyer mapping')
  const originals = await Promise.all(listed.map(async (meta:D)=>{
   const file = files.find(f=>f.name===meta.name)
   if (!file) throw Error(`Choose the original export ${meta.name}`)
   return {...meta,base64:await fileBase64(file)}
  }))
  return {provider,files:originals,options:recipe.options ?? {},mapping:recipe.mapping ?? {}}
 }
 const label = (kind:string,id:string,source:string) => preview?.created?.find((r:D)=>r.kind===kind && r.id===id)?.name ?? (kind==='scenario' ? preview?.versions : kind==='line' ? state.lines : state.departments)?.find((r:D)=>r.id===id)?.name ?? source
 const review = async () => {try {setError('');setPreview(await api('import/incumbent/preview',await body()))}catch(e){setError((e as Error).message);setPreview(null)}}
 return <section className="card"><h2>Move in an existing planning model</h2>
  <p>Choose the original exports and a buyer mapping. Preview creates no records. {provider === 'liveplan' ? 'Use the monthly Forecast Only CSVs from LivePlan Premium. Review the rows and amounts before accepting.' : provider === 'oracle-planning' ? 'Each Oracle Scenario and Version pair becomes a working scenario with monthly schedules. See the guide for the Oracle export settings.' : 'Each source version becomes a separate working scenario. Payroll must reconcile from positions before acceptance.'} <a href={`https://run-easel.com/docs/move-in${provider === 'liveplan' ? '#liveplan' : provider === 'oracle-planning' ? '#oracle-cloud-epm-planning' : ''}`} target="_blank" rel="noreferrer">Export formats and mapping</a></p>
  <label>Planning export provider<select aria-label="Planning export provider" value={provider} onChange={e=>{setProvider(e.target.value);setPreview(null)}}>{[['adaptive','Adaptive Planning'],['planful','Planful'],['anaplan','Anaplan'],['runway','Runway'],['pigment','Pigment'],['oracle-planning','Oracle Cloud EPM Planning'],['sap-planning','SAP Analytics Cloud'],['liveplan','LivePlan']].map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
  <label>Original planning exports<input aria-label="Original planning exports" type="file" multiple accept={provider === 'liveplan' ? '.csv' : provider === 'oracle-planning' ? '.zip,.csv' : '.xml,.csv,.xlsx,.json'} onChange={e=>{setFiles([...e.target.files ?? []]);setPreview(null)}} /></label>
  <FilePicker label="Buyer mapping JSON" button="Choose buyer mapping" accept=".json" filename={recipe ? 'Mapping loaded' : undefined} onFile={async f=>{setPreview(null);try{const value=JSON.parse(await f.text());if(!value || typeof value!=='object' || Array.isArray(value) || (value.files !== undefined && !Array.isArray(value.files))) throw Error();setRecipe(value);setError('')}catch{setRecipe(null);setError('Choose a valid mapping JSON file')}}} />
  <button type="button" disabled={!files.length || !recipe} onClick={()=>void review()}>Preview planning model</button>
  {error && <p role="alert" className="error">{error}</p>}
  {preview && <div>{preview.replayed
   ? <p role="status">This import already exists. Status {preview.status}.</p>
   : <p>{preview.versions.length} versions · {preview.ready ? 'All account totals reconciled' : 'Resolve mappings and account differences before accepting'}</p>}
   {preview.receipt && <>
    <Table caption="LivePlan receipt" heads={['Entity','In export','Carried','Reported as uncarried']}>{Object.entries(preview.receipt.counts as Record<string,D>).map(([entity,count])=><tr key={entity}><th scope="row">{entity}</th><td>{count.in}</td><td>{count.carried}</td><td>{count.reportedNotCarried}</td></tr>)}</Table>
    <ul>{preview.receipt.unavailable.map((item:string)=><li key={item}>{item}</li>)}</ul>
    {preview.receipt.totals.some((r:D)=>r.actual!==r.expected) && <Table caption="LivePlan totals that differ from the detail" heads={['Source','Export total','Detail total']}>{preview.receipt.totals.filter((r:D)=>r.actual!==r.expected).map((r:D)=><tr key={r.location}><td>{r.location}</td><td>{money(r.expected,state.workspace.currency)}</td><td>{money(r.actual,state.workspace.currency)}</td></tr>)}</Table>}
   </>}
   <Table caption="Records to create" heads={['Kind','Name']}>{(preview.created ?? []).map((r:D)=><tr key={r.id}><td>{r.kind}</td><td>{r.name}</td></tr>)}</Table>
   {(preview.unresolved ?? []).length>0 && <p role="alert">Missing mappings: {preview.unresolved.join(', ')}</p>}
   <Table caption="Incumbent account reconciliation" heads={['Version','Account','Level','Month',preview.provider === 'sap-planning' ? 'Mapped export' : 'Export','Native','Difference']}>{(preview.reconciliation ?? []).map((r:D,i:number)=><tr key={i}><td>{label('scenario',r.scenario,r.version)}</td><td>{label('line',r.line,r.account)}</td><td>{label('department',r.department,r.level)}</td><td>{r.month}</td><td>{r.exported===null?'Unavailable':money(r.exported,state.workspace.currency)}</td><td>{money(r.imported,state.workspace.currency)}</td><td>{r.difference===null?'Unavailable':money(r.difference,state.workspace.currency)}</td></tr>)}</Table>
   <Table caption={preview.provider === 'sap-planning' ? 'Conversions and unmapped items' : 'Items without a mapped equivalent'} heads={['Source','Reason']}>{(preview.unmapped ?? []).map((r:D,i:number)=><tr key={i}><td style={{overflowWrap:'anywhere',wordBreak:'break-word',verticalAlign:'top'}}>{r.location}</td><td style={{whiteSpace:'normal',overflowWrap:'anywhere',minWidth:260,verticalAlign:'top'}}>{r.reason}</td></tr>)}</Table>
   {preview.ready && <Action label="Accept reviewed planning model" run={async()=>{await api('import/incumbent/commit',{...await body(),fingerprint:preview.fingerprint,acknowledgeUncarried:provider==='liveplan' || undefined});setPreview(null);await refresh()}} />}
  </div>}
  {(state.moveImports ?? []).length>0 && <Table caption="Incumbent imports" heads={['Provider','Versions','Status','Actions']}>{state.moveImports.map((imp:D)=><tr key={imp.id}><td>{imp.provider}</td><td>{imp.scenarios.length}</td><td>{imp.status}</td><td>{imp.status==='importing' && <Action label="Continue model import" run={async()=>{await api('import/incumbent/resume',{id:imp.id});await refresh()}} />}{['imported','undoing'].includes(imp.status) && <Action label={imp.status==='undoing'?'Continue model undo':'Undo model import'} kind="danger" confirm="Remove records this import created? Later independent changes are kept." run={async()=>{await api('import/incumbent/undo',{id:imp.id});await refresh()}} />}</td></tr>)}</Table>}
 </section>
}
