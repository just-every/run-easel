import test from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import {harness} from './harness.mjs'
import {pipelineProvider,pipelineFixture,pipelineInput,pipelineSlipCash,hubspotGrant,salesforceGrant} from './pipeline-fixture.mjs'
import {readWorkbook,proveFormulas} from './spreadsheet-proof.mjs'
import {restoreModelRecords} from './restore-flow.mjs'

test('REV-001 quarterly stage totals count accepted deals once and follow reviewed probabilities and fiscal close dates',async t=>{
 const edge=pipelineProvider(),h=await harness({outbound:edge.outbound,now:()=> '2026-01-15T12:00:00.000Z'});t.after(()=>h.close())
 const f=await pipelineFixture(h),path=`/api/easel/pipeline/${f.scenario}`
 const post=async(op,body)=>{const r=await h.send(`/api/easel/${op}`,body,h.owner);assert.equal(r.status,200,r.text);return r.value}
 const summary=async()=> (await h.get(path)).quarterly
 const stages=(view,id)=>view.quarters.find(q=>q.id===id).stages
 const update=async(mode,slippageDays)=>{
  const revision=(await h.get(path)).revision
  const source=await post('pipeline/sources',{provider:'salesforce',scenario:f.scenario,revision})
  const body=pipelineInput(f,source,revision,'salesforce')
  body.stages[0]={...body.stages[0],mode,slippageDays}
  const preview=await post('pipeline/preview',body)
  await post('pipeline/stage',body)
  const held=await summary()
  assert.match(held.unavailable,/await finance (?:review|acceptance)/)
  assert.ok(held.quarters.every(q=>q.stages.length===0))
  await post('pipeline/accept',{...body,digest:preview.digest,reason:'Reviewed stage probability and close-date assumption'})
  return summary()
 }
 const initial=await summary()
 assert.match(initial.unavailable,/Accept a reviewed CRM source/)
 await post('connections/pipeline/salesforce/connect',salesforceGrant)
 const crm=await update('crm',0)
 assert.equal(crm.unavailable,null)
 assert.equal((await h.get(path)).deals.length,2,'both products remain visible in accepted deal detail')
 const expected={provider:'salesforce',stageId:'Custom commit',stage:'Custom commit',openDealCount:1,faceValueCents:130000,weightedCents:78000,probabilityBps:6000,mode:'crm'}
 assert.deepEqual(stages(crm,'FY2026 Q2'),[expected])
 const finance=await h.person('quarterly-finance@example.test','finance',[],false)
 assert.deepEqual((await h.get(path,finance)).quarterly,crm)
 const viewer=await h.person('quarterly-viewer@example.test','viewer')
 assert.equal((await h.get(path,viewer)).quarterly,undefined)

 const overridden={...expected,weightedCents:52000,probabilityBps:4000,mode:'override'}
 assert.deepEqual(stages(await update('override',0),'FY2026 Q2'),[overridden])
 const slipped=await update('override',31)
 assert.deepEqual(stages(slipped,'FY2026 Q2'),[])
 assert.deepEqual(stages(slipped,'FY2026 Q3'),[overridden],'June 25 maps to the reviewed July Salesforce period')

 await restoreModelRecords(h,['connection','pipeline-import','pipeline-observation','pipeline-review','revenue','scenario'])
 // Portable backups keep the accepted records but omit sealed provider credentials.
 await h.db.prepare("DELETE FROM e_connection_secrets WHERE id='pipeline-salesforce'").run()
 const restored=await summary()
 assert.match(restored.unavailable,/Reconnect and review/)
 assert.ok(restored.quarters.every(q=>q.stages.length===0))
 assert.equal((await h.get(path)).deals.length,2,'historical detail survives without credentials')
 assert.equal((await h.get('/api/easel/connections/pipeline/salesforce')).connected,false)
 await post('connections/pipeline/salesforce/connect',salesforceGrant)
 const reconnected=await summary()
 assert.match(reconnected.unavailable,/Review and accept the connected CRM source/)
 assert.ok(reconnected.quarters.every(q=>q.stages.length===0))
 assert.deepEqual(await update('override',31),slipped,'a fresh acceptance restores the same totals')
})

test('AGENT-001 a HubSpot deal observed six months late opens one cited first cash-floor warning without revising the forecast', async t => {
 const edge = pipelineProvider(), h = await harness({ outbound: edge.outbound, now: () => '2026-01-15T12:00:00.000Z' })
 t.after(() => h.close())
 const f = await pipelineFixture(h)
 const post = async (path, body, cookie = h.owner, status = 200) => {
  const response = await h.send('/api/easel/' + path, body, cookie)
  assert.equal(response.status, status, response.text)
  return response.value
 }
 const view = () => h.get(`/api/easel/scenario/${f.scenario}`)
 const items = async () => (await h.get('/api/easel/constraints')).items
 const pipeline = () => h.get(`/api/easel/pipeline/${f.scenario}`)
 await post('connections/pipeline/hubspot/connect', hubspotGrant)
 const read = { provider: 'hubspot', scenario: f.scenario, revision: (await view()).scenario.revision }
 const body = pipelineInput(f, await post('pipeline/sources', read), read.revision)
 const preview = await post('pipeline/preview', body)
 await post('pipeline/stage', body)
 await post('pipeline/accept', { ...body, digest: preview.digest, reason: 'Reviewed HubSpot bookings' })
 const approved = await h.command('approve-budget', { scenario: f.scenario, revision: (await view()).scenario.revision })
 f.scenario = approved.forecast.id
 await pipelineSlipCash(h, f)
 const original = await view(), accepted = await pipeline()
 const observe = { provider: 'hubspot', scenario: f.scenario, revision: original.scenario.revision }
 await post('pipeline/observe', observe)
 assert.deepEqual(await items(), [])
 edge.slipped = true
 await post('pipeline/sources', observe)
 assert.deepEqual(await items(), [], 'reading mapping data alone opens no item')
 const sales = await h.person('sales@example.test', 'contributor', [f.department.id])
 await post('pipeline/observe', observe, sales, 403)
 await h.get('/api/easel/constraints', sales, 403)
 edge.duplicateDeal = true
 assert.match((await post('pipeline/observe', observe, h.owner, 502)).error, /repeated a record/)
 assert.deepEqual(await items(), [], 'an ambiguous provider read opens no item')
 assert.equal((await pipeline()).revision, observe.revision)
 edge.duplicateDeal = false
 edge.fail = true
 await post('pipeline/observe', observe, h.owner, 502)
 assert.equal((await h.get('/api/easel/connections/pipeline/hubspot')).httpStatus, 429)
 edge.fail = false
 await post('pipeline/observe', observe)
 await post('pipeline/observe', observe)
 const [item, ...duplicates] = await items()
 assert.deepEqual(duplicates, [])
 assert.deepEqual([item.status, item.constraint, item.month, item.forecastRevision], ['open', 'cash-floor', '2026-04', observe.revision])
 assert.deepEqual([item.breach.floorCents, item.breach.closingCents, item.breach.gapCents, item.projection.baselineClosingCents], [420000, 406000, 14000, 450500])
 assert.equal(item.projection.provider, 'hubspot')
 assert.match(item.projection.sourceDigest, /^[a-f0-9]{64}$/)
 assert.deepEqual(item.projection.deals, [{
  deal: 'deal-a', origin: 'crm:hubspot:deal-a:deal', name: 'Acme qualified',
  before: { closeDate: '2026-04-01', stage: 'qualified', stageName: 'Qualified' },
  after: { closeDate: '2026-10-01', stage: 'proposal', stageName: 'Proposal' },
 }])
 const activity = await h.get('/api/easel/activity')
 assert.equal(activity.filter(row => row.action === 'decision-item-opened' && row.record === item.id).length, 1)
 const connection = await h.get('/api/easel/connections/pipeline/hubspot')
 assert.equal(connection.error, null, 'a successful observation clears the failed read')
 assert.equal(connection.httpStatus, null)
 assert.deepEqual((await pipeline()).deals, accepted.deals)
 assert.equal((await pipeline()).revision, observe.revision)
 await h.get(`/api/easel/scenario/${f.scenario}`, h.owner, 409)
 await h.command('constraint-respond', { item: item.id, revision: observe.revision }, h.owner, 409)
 edge.slipped = false
 await post('pipeline/observe', observe)
 assert.equal((await items()).find(row => row.id === item.id).status, 'cleared')
 assert.deepEqual(await view(), original, 'reverting the observation exposes the same official forecast and inputs')
 edge.slipped = true
 const moved = pipelineInput(f, await post('pipeline/observe', observe), observe.revision)
 const review = await post('pipeline/preview', moved)
 await post('pipeline/stage', moved)
 await post('pipeline/observe', observe)
 assert.equal((await items()).filter(row => row.status === 'open').length, 1)
 await post('pipeline/accept', { ...moved, digest: review.digest, reason: 'Finance accepted the slipped close date and stage' })
 assert.equal((await items()).find(row => row.id === item.id).status, 'cleared')
 assert.ok((await view()).scenario.revision > observe.revision, 'only finance acceptance applies the observed slip')
})

test('REV-001 a mapped CRM CSV replaces a deal in the working forecast and moves its traced revenue and collections',async t=>{
 const h=await harness({now:()=> '2026-01-15T12:00:00.000Z'});t.after(()=>h.close())
 const f=await pipelineFixture(h)
 const budget=(await h.get('/api/easel/state')).scenarios[0]
 const {forecast}=await h.command('approve-budget',{scenario:budget.id,revision:budget.revision})
 const view=()=>h.get(`/api/easel/scenario/${forecast.id}`)
 const pipeline=()=>h.get(`/api/easel/pipeline/${forecast.id}`)
 const post=async(op,body,status=200,cookie=h.owner)=>{
  const response=await h.send('/api/easel/pipeline/'+op,body,cookie)
  assert.equal(response.status,status,response.text)
  return response.value
 }
 const header='Export key,Title,Phase,Net,Expected,SKU,Rep,ISO,Result,Internal note\r\n'
 const deal=date=>`C-42,"Renewal, North",Review,"1,250.02",${date},Support,R-1,USD,open,Source-only note\r\n`
 const before=await view()
 const file={provider:'csv',scenario:forecast.id,revision:before.scenario.revision,csv:header+deal('2026-04-24'),
  columns:{id:'Export key',name:'Title',stage:'Phase',amount:'Net',closeDate:'Expected',product:'SKU',owner:'Rep',currency:'ISO',status:'Result'}}
 const sales=await h.person('csv-sales@example.test','contributor',[f.department.id])
 await post('sources',file,403,sales)
 await post('sources',{...file,csv:file.csv+deal('2026-07-25')},400)
 await post('sources',{...file,csv:file.csv.replace('USD','EUR')},400)
 await post('sources',{...file,csv:file.csv.replace('2026-04-24','2026-04-31')},400)
 await post('sources',{...file,csv:header+',,,,,,,,,\r\n'},400)
 const inventory=await post('sources',file)
 assert.deepEqual(inventory.stages,[{id:'Review',name:'Review',probabilityBps:null}])
 assert.equal(inventory.deals[0].name,'Renewal, North')
 assert.deepEqual(inventory.unmappedColumns,['Internal note'])
 assert.doesNotMatch(JSON.stringify(inventory),/Source-only note/)
 const input={...file,coverageTarget:'1000',stages:[{stage:'Review',mode:'override',probability:'40',slippageDays:7}],
  products:[{product:'Support',line:f.revenue.id,department:f.department.id,rule:'one-time',dsoDays:31}],owners:[{owner:'R-1'}],periods:[]}
 const accept=(body,digest,status=200)=>post('accept',{...body,digest,reason:'Reviewed the complete CRM export'},status)
 const preview=await post('preview',input)
 assert.deepEqual(preview.bookings.map(b=>[b.deal,b.month,b.amountCents]),[['C-42','2026-05',50001]])
 assert.deepEqual(preview.file.unmappedColumns,inventory.unmappedColumns)
 assert.deepEqual(await view(),before,'column mapping and weighted preview leave the forecast unchanged')
 await accept(input,preview.digest,409)
 await post('stage',input)
 assert.match((await pipeline()).blocked,/await mapping/)
 const discard={provider:'csv',scenario:forecast.id,revision:input.revision,digest:preview.digest}
 await post('discard',{...discard,digest:'stale-preview'},409)
 assert.equal((await post('discard',discard)).discarded,true)
 assert.equal((await pipeline()).blocked,null)
 await accept(input,preview.digest,409)
 await post('stage',input)
 await accept({...input,csv:input.csv+'\r\n'},preview.digest,409)
 const firstImport=await accept(input,preview.digest)
 assert.equal(firstImport.import.status,'accepted')

 const verifyPeriods=(plan,booking,receipt)=>{
  const [driver]=plan.inputs.revenue
  assert.equal(plan.inputs.revenue.length,1)
  assert.equal(driver.pipeline.deal,'C-42')
  const revenue=plan.calculation.cells.filter(c=>c.line===f.revenue.id&&c.amount)
  assert.deepEqual(revenue.map(c=>[c.month,c.amount]),[[booking,50001]])
  assert.match(revenue[0].sources[0].trace,/csv deal C-42.*40\.00%.*7 days/)
  assert.deepEqual(plan.calculation.cash.filter(r=>r.collections).map(r=>[r.month,r.collections]),[[receipt,50001]])
  const collection=plan.calculation.contracts.rows.find(r=>r.originId===driver.originId&&r.month===receipt)
  assert.match(collection.trace,/csv deal C-42.*DSO 31 days.*collections \$500\.01/)
  return driver.originId
 }
 const initial=await view(), origin=verifyPeriods(initial,'2026-05','2026-06')
 assert.equal((await pipeline()).blocked,null)
 const moved={...input,revision:initial.scenario.revision,csv:header+deal('2026-07-25')}
 const correction=await post('preview',moved)
 assert.deepEqual(correction.changes.map(c=>[c.origin,c.before.start,c.after.start]),[[origin,'2026-05','2026-08']])
 await post('stage',moved)
 const accepted=await accept(moved,correction.digest)
 const refreshed=await view()
 assert.equal(verifyPeriods(refreshed,'2026-08','2026-09'),origin)
 assert.equal((await pipeline()).deals.length,1)
 assert.equal((await h.get(`/api/easel/scenario/${budget.id}`)).inputs.revenue.length,0)

 const alternate=await h.command('branch',{from:budget.id,name:'Separate deal source'})
 const won={...moved,scenario:alternate.id,revision:alternate.revision,csv:moved.csv.replace(',open,',',won,')}
 const wonPreview=await post('preview',won)
 assert.deepEqual(wonPreview.bookings.map(b=>[b.month,b.amountCents]),[['2026-07',125002]])
 await post('stage',won)
 await accept(won,wonPreview.digest)
 assert.equal((await h.db.prepare("SELECT COUNT(*) AS count FROM e_records WHERE kind='pipeline-outcome'").first()).count,0,
  'a won deal cannot complete another scenario’s open-stage observation')
 assert.equal(verifyPeriods(await view(),'2026-08','2026-09'),origin)

 const replay={...moved,revision:refreshed.scenario.revision}
 const unchanged=await post('preview',replay)
 await post('stage',replay)
 assert.equal((await accept(replay,unchanged.digest)).unchanged,true)
 assert.equal((await view()).scenario.revision,refreshed.scenario.revision)
 assert.equal((await pipeline()).imports.length,2)

 const remapped={...replay,csv:replay.csv.replace('Title,','Deal caption,').replace('Source-only note','New source-only note'),columns:{...file.columns,name:'Deal caption'}}
 const remappedPreview=await post('preview',remapped)
 assert.deepEqual(remappedPreview.changes,[])
 await post('stage',remapped)
 const remappedImport=await accept(remapped,remappedPreview.digest)
 const remappedView=await pipeline()
 assert.deepEqual(remappedView.reviews.find(r=>r.provider==='csv').file,remappedPreview.file)
 assert.equal(verifyPeriods(await view(),'2026-08','2026-09'),origin)
 await post('undo',{id:remappedImport.import.id,revision:remappedView.revision})
 const revertedMapping=await pipeline()
 assert.deepEqual(revertedMapping.reviews.find(r=>r.provider==='csv').file,correction.file)

 const outcome={...replay,revision:revertedMapping.revision,csv:won.csv}
 const outcomePreview=await post('preview',outcome)
 await post('stage',outcome)
 const outcomeImport=await accept(outcome,outcomePreview.digest)
 assert.equal((await h.db.prepare("SELECT json_extract(value,'$.scenario') AS scenario FROM e_records WHERE kind='pipeline-outcome'").first()).scenario,forecast.id)
 await post('undo',{id:outcomeImport.import.id,revision:(await pipeline()).revision})
 assert.equal(await h.db.prepare("SELECT id FROM e_records WHERE kind='pipeline-outcome'").first(),null)
 await post('undo',{id:accepted.import.id,revision:(await pipeline()).revision})
 const restored=await pipeline()
 assert.deepEqual(restored.deals.map(d=>[d.id,d.month,d.weightedCents]),[[origin,'2026-05',50001]])
 assert.equal(restored.blocked,null)
 assert.equal(verifyPeriods(await view(),'2026-05','2026-06'),origin)
 assert.deepEqual(restored.reviews.find(r=>r.provider==='csv').file.columns,file.columns)

 await post('undo',{id:firstImport.import.id,revision:restored.revision})
 const cleared=await pipeline()
 assert.deepEqual(cleared.deals,[])
 assert.equal(cleared.blocked,null)
 assert.equal(cleared.reviews.find(r=>r.provider==='csv'),undefined)
 const empty={...input,csv:header,revision:cleared.revision,stages:[],products:[],owners:[]}
 const emptyPreview=await post('preview',empty)
 assert.deepEqual(emptyPreview.bookings,[])
 await post('stage',empty)
 const emptyImport=await accept(empty,emptyPreview.digest)
 assert.equal(emptyImport.import.status,'accepted','an empty first export adds an undoable source baseline')
 const emptyView=await pipeline()
 assert.equal(emptyView.blocked,null)
 assert.deepEqual(emptyView.deals,[])
 await post('undo',{id:emptyImport.import.id,revision:emptyView.revision})
 const afterEmptyUndo=await pipeline()
 assert.equal(afterEmptyUndo.blocked,null)
 assert.equal(afterEmptyUndo.reviews.find(r=>r.provider==='csv'),undefined)
 assert.deepEqual((await h.get(`/api/easel/pipeline/${alternate.id}`)).deals.map(d=>[d.deal,d.month,d.weightedCents]),[['C-42','2026-07',125002]])

 const other=await harness();t.after(()=>other.close())
 await pipelineFixture(other)
 await other.get(`/api/easel/pipeline/${forecast.id}`,other.owner,404)
 assert.equal((await other.send('/api/easel/pipeline/status',{id:firstImport.import.id,revision:afterEmptyUndo.revision},other.owner)).status,404)
})

import {privateSlackProvider} from './private-slack-runtime.mjs'

test('AGENT-003 a changed CRM close date asks the mapped owner once in private Slack and a native answer becomes a dated draft', async t => {
 let now = '2026-01-15T12:00:00.000Z'
 const crm = pipelineProvider(), slack = privateSlackProvider()
 let beforePrivatePost
 const h = await harness({ now: () => now, outbound: async request => {
  const url = new URL(request.url)
  if (url.hostname === 'api.hubapi.com') return crm.outbound(request)
  if (url.pathname === '/api/conversations.info' && beforePrivatePost) await beforePrivatePost()
  return slack.fetch(request)
 } })
 t.after(() => h.close())
 const f = await pipelineFixture(h)
 const sales = await h.person('sales@example.test', 'contributor', [f.department.id], false)
 const other = await h.person('other@example.test', 'contributor', [f.department.id], false)
 const post = async (path, data, cookie = h.owner) => {
  const response = await h.send(`/api/easel/${path}`, data, cookie)
  assert.equal(response.status, 200, response.text)
  return response.value
 }
 const pipeline = () => h.get(`/api/easel/pipeline/${f.scenario}`)
 const view = (id = f.scenario) => h.get(`/api/easel/scenario/${id}`)
 const questions = async (cookie = h.owner) => (await h.get('/api/easel/owner-questions', cookie)).questions
 const read = async op => post(`pipeline/${op}`, { provider: 'hubspot', scenario: f.scenario, revision: (await pipeline()).revision })
 const accept = async source => {
  const input = pipelineInput(f, source, (await pipeline()).revision)
  input.owners[0].member = 'sales@example.test'
  const preview = await post('pipeline/preview', input)
  await post('pipeline/stage', input)
  await post('pipeline/accept', { ...input, digest: preview.digest, reason: 'Reviewed sales dates and owner mapping' })
 }
 await post('connections/pipeline/hubspot/connect', hubspotGrant)
 await accept(await read('sources'))
 f.scenario = (await h.command('approve-budget', { scenario: f.scenario, revision: (await view()).scenario.revision })).forecast.id
 // Seed the record shape from before CRM connections and accepted dates had revisions.
 await h.db.batch([
  h.db.prepare("UPDATE e_records SET value=json_remove(value, '$.revision') WHERE kind='connection' AND id='pipeline-hubspot'"),
  h.db.prepare("UPDATE e_records SET value=json_remove(value, '$.pipelineSources.hubspot.connectionRevision') WHERE kind='scenario' AND id=?").bind(f.scenario),
  h.db.prepare("UPDATE e_records SET value=json_remove(value, '$.pipeline.closeDateReview') WHERE kind='revenue' AND json_extract(value, '$.scenario')=?").bind(f.scenario),
 ])
 const connected = await post('slack-private/connection/connect', { key: slack.key, consent: true, revision: '' })
 const connectionRevision = connected.connection.revision
 await post('slack-private/bind', { email: 'sales@example.test', user: 'USALES', revision: '', connectionRevision })

 crm.moved = true
 await read('observe')
 assert.equal(slack.posts.length, 0, 'Owner questions are off by default')
 await h.command('owner-question-settings', { enabled: true })
 await read('observe')
 assert.deepEqual(await questions(), [], 'An unconsented private mapping sends no question through another channel')
 assert.equal(slack.posts.length, 0)

 const privateStatus = await h.get('/api/easel/slack-private', sales)
 const binding = privateStatus.bindings[0]
 await post('slack-private/consent', { email: binding.email, user: binding.user, team: binding.team, revision: binding.revision, connectionRevision, consent: true }, sales)
 await read('observe')
 assert.equal(slack.posts.length, 0, 'An older grant needs a current review before sending mapped deal details')
 crm.moved = false
 await accept(await read('sources'))
 crm.moved = true
 await read('sources')
 assert.deepEqual(await questions(), [], 'A read-only source listing does not ask the owner')
 const observed = await read('observe')
 await read('observe')
 crm.changed = true
 await read('observe')
 crm.changed = false
 const [question] = await questions(sales)
 assert.equal((await questions()).length, 1)
 assert.equal(question.expectedDate, '2026-07-01')
 assert.equal(question.crmObservation.previousDate, '2026-04-01')
 assert.equal(question.dueAt, '2026-01-18T12:00:00.000Z')
 assert.match(question.source, /hubspot deal deal-a, CRM owner owner-1/)
 assert.deepEqual(await questions(other), [])
 assert.equal(slack.posts.length, 1)
 assert.equal(slack.posts[0].channel, 'DSALES')
 assert.match(slack.posts[0].text, /Can you confirm Acme qualified will close on 2026-07-01\?/)
 assert.match(slack.posts[0].text, /Yes, No or a new date/)
 const link = new URL(slack.posts[0].text.match(/https?:\/\/\S+$/)[0])
 assert.equal(link.origin, h.origin)
 assert.equal(link.searchParams.get('tab'), 'review')
 assert.equal(link.searchParams.get('record'), question.id)
 assert.equal(slack.posts[0].blocks[0].text.type, 'plain_text')
 assert.deepEqual(slack.posts[0].blocks[1].text, { type: 'mrkdwn', text: `<${link.href.replaceAll('&', '&amp;')}|Open it in Easel>` })
 await h.get('/api/easel/owner-questions', '', 401)

 now = '2026-01-16T14:23:00.000Z'
 const reply = { id: question.id, revision: question.revision, choice: 'new-date', date: '2026-08-15' }
 await h.command('owner-question-answer', reply, other, 404)
 await h.command('owner-question-answer', { ...reply, revision: reply.revision + 1 }, other, 404)
 await h.command('owner-question-answer', reply, '', 401)
 const answered = await h.command('owner-question-answer', reply, sales)
 assert.deepEqual(answered.answer, { choice: 'new-date', date: '2026-08-15', by: 'sales@example.test', at: now, source: question.source, note: '', override: false })
 await read('observe')
 const draft = { id: question.id, revision: answered.revision }
 await h.command('owner-question-propose', draft, h.owner, 409)
 await accept(observed)
 await read('observe')
 assert.equal(slack.posts.length, 1, 'Replays after answer and source acceptance still send only one question')
 const accepted = await view()
 const proposal = await h.command('owner-question-propose', draft)
 assert.equal(proposal.proposalStatus, 'draft')
 assert.equal(proposal.branchedFrom.revision, accepted.scenario.revision)
 assert.equal(proposal.ownerAssumption.answeredBy, 'sales@example.test')
 assert.equal(proposal.ownerAssumption.answeredAt, now)
 assert.equal(proposal.ownerAssumption.crmObservation.sourceDigest, question.crmObservation.sourceDigest)
 const proposed = await view(proposal.id)
 const deal = state => state.inputs.revenue.find(row => row.pipeline?.deal === 'deal-a')
 assert.equal(deal(proposed).startDate, '2026-08-15')
 assert.equal(deal(proposed).start, '2026-08')
 assert.equal(proposed.calculation.cells.find(cell => cell.line === f.revenue.id && cell.department === f.department.id && cell.month === '2026-08').amount, 50000)
 assert.equal(deal(await view()).startDate, '2026-07-01')
 const exported = await h.mf.dispatchFetch(h.origin + '/api/easel/export', { headers: { cookie: h.owner } })
 assert.equal(exported.status, 200)
 const archive = await JSZip.loadAsync(await exported.arrayBuffer())
 const { records } = JSON.parse(await archive.file('model.json').async('string'))
 const exportedQuestion = records.find(r => r.kind === 'owner-question' && r.id === question.id).value
 assert.deepEqual(exportedQuestion.crmObservation, question.crmObservation)
 assert.deepEqual(exportedQuestion.answer, { ...answered.answer, proposal: proposal.id })
 assert.deepEqual(records.find(r => r.kind === 'scenario' && r.id === proposal.id).value.ownerAssumption, proposal.ownerAssumption)
 assert.equal(archive.file('tables/e_connection_secrets.csv'), null)

 crm.moved = false
 const back = await read('observe')
 const returned = (await questions(sales)).find(q => q.crmObservation.previousDate === '2026-07-01')
 const returnedAnswer = await h.command('owner-question-answer', { id: returned.id, revision: returned.revision, choice: 'yes' }, sales)
 await accept(back)
 crm.moved = true
 const repeated = await read('observe')
 await read('observe')
 assert.equal(slack.posts.length, 3, 'A repeated date pair after a new review gets one fresh question')
 await accept(repeated)
 crm.moved = false
 const returnedAgain = await read('observe')
 await accept(returnedAgain)
 assert.equal(slack.posts.length, 4)
 await h.command('owner-question-propose', { id: returned.id, revision: returnedAnswer.revision }, h.owner, 409)

 await post('connections/pipeline/hubspot/disconnect', {})
 await post('connections/pipeline/hubspot/connect', hubspotGrant)
 crm.moved = true
 await read('observe')
 assert.equal(slack.posts.length, 4, 'A reconnected CRM needs a new reviewed owner map')
 await accept(await read('sources'))
 crm.moved = false
 beforePrivatePost = async () => {
  beforePrivatePost = undefined
  await h.command('owner-question-settings', { enabled: false })
 }
 await read('observe')
 assert.equal(slack.posts.length, 4, 'Stopping questions during Slack verification blocks the outbound message')
 assert.equal(h.messages.some(message => message.subject.includes('Confirm Acme qualified')), false)
 assert.deepEqual(slack.shared, [])

 await h.command('owner-question-settings', { enabled: true })
 await accept(await read('sources'))
 const currentBinding = (await h.get('/api/easel/slack-private', sales)).bindings[0]
 await post('slack-private/revoke', { email: currentBinding.email, revision: currentBinding.revision }, sales)
 crm.moved = true
 await read('observe')
 assert.equal((await questions()).length, 5, 'Revocation leaves the new date without an automatic question')
 assert.equal(slack.posts.length, 4)
})

test('REV-001 reviewed CRM pipeline reaches revenue, deferred cash, marginal commission, coverage work and private dashboards with native sealed custody',async t=>{
 let now='2026-01-15T12:00:00.000Z'
 const edge=pipelineProvider(),h=await harness({outbound:edge.outbound,now:()=>now,bindings:{ORBIT_ORIGIN:'https://orbit.example.test'}});t.after(()=>h.close())
 const f=await pipelineFixture(h)
 const post=async(path,b,cookie=h.owner,status=200)=>{const r=await h.send('/api/easel/'+path,b,cookie);assert.equal(r.status,status,r.text);return r.value}
 const view=(cookie=h.owner)=>h.get(`/api/easel/scenario/${f.scenario}`,cookie)
 const source=async(provider='hubspot')=>post('pipeline/sources',{provider,scenario:f.scenario,revision:(await h.get(`/api/easel/pipeline/${f.scenario}`)).revision})
 const accept=async body=>{const p=await post('pipeline/preview',body);await post('pipeline/stage',body);await post('pipeline/accept',{...body,digest:p.digest,reason:'Reviewed source, mappings and dated weighted bookings'});return p}
 const sales=await h.person('sales@example.test','contributor',[f.department.id],false),other=await h.person('other@example.test','contributor',[f.other.id]),board=await h.person('board@example.test','viewer'),finance=await h.person('finance@example.test','finance',[],false)
 for(const cookie of[sales,other,board])await post('connections/pipeline/hubspot/connect',hubspotGrant,cookie,403)
 await post('connections/pipeline/hubspot/connect',hubspotGrant)
 const status=await h.get('/api/easel/connections/pipeline/hubspot'),sealed=await h.db.prepare("SELECT sealed FROM e_connection_secrets WHERE id='pipeline-hubspot'").first()
 assert.equal(status.connected,true);assert.ok(!JSON.stringify(status).includes(hubspotGrant.refreshToken));assert.ok(!sealed.sealed.includes(hubspotGrant.refreshToken))
 let current=await view(),src=await source(),body=pipelineInput(f,src,current.scenario.revision)
 await post('pipeline/preview',body,finance,403)
 const preview=await post('pipeline/preview',body)
 assert.deepEqual(await view(),current,'preview makes no model change')
 assert.deepEqual(preview.bookings.map(r=>[r.deal,r.month,r.amountCents]),[['deal-a','2026-04',50000],['deal-b','2026-05',96000],['deal-c','2026-05',100000]])
 await post('pipeline/accept',{...body,digest:preview.digest,reason:'No stage'},h.owner,409)
 await post('pipeline/stage',body)
 await h.get(`/api/easel/scenario/${f.scenario}`,h.owner,409)
 edge.changed=true;await post('pipeline/accept',{...body,digest:preview.digest,reason:'Stale source'},h.owner,409);edge.changed=false
 await post('pipeline/accept',{...body,digest:preview.digest,reason:'Finance reviewed all source changes'})
 current=await view()
 const cell=(v,line,month)=>v.calculation.cells.find(c=>c.line===line&&c.department===f.department.id&&c.month===month)
 assert.equal(cell(current,f.revenue.id,'2026-04').amount,50000)
 assert.equal(cell(current,f.revenue.id,'2026-05').amount,196000)
 assert.match(cell(current,f.revenue.id,'2026-05').sources.find(s=>s.id.includes('deal-b')).trace,/deal deal-b.*finance override.*16 days.*2026-05-01/)
 assert.equal(cell(current,f.salary.id,'2026-05').amount,43120,'100 salary + 292 marginal commission + 39.20 employer tax')
 assert.match(cell(current,f.salary.id,'2026-05').sources[0].trace,/Period quota.*attainment.*marginal tiers/)
 assert.equal(current.calculation.cash.find(r=>r.month==='2026-05').collections,196000)
 await post('pipeline/preview',{...body,revision:current.scenario.revision,owners:body.owners.map(o=>({...o,position:''}))},finance,403)
 const reviewingFinance=await h.person('reviewer@example.test','finance')
 const privateReport=await h.command('dashboard-save',{name:'Private source-impact sentinel',scenario:f.scenario,audience:'private',widgets:[{metric:'revenue',display:'table'}]})
 const beforeUndo=await h.get(`/api/easel/pipeline/${f.scenario}`)
 const jobsBefore=(await h.db.prepare("SELECT id FROM ik_jobs WHERE namespace='easel-crm-pipeline'").all()).results.length
 edge.changed=true
 await accept(pipelineInput(f,await source(),(await view()).scenario.revision))
 let journalView=await h.get(`/api/easel/pipeline/${f.scenario}`),latestImport=journalView.imports.at(-1)
 // Use the highest accepted plan revision; import IDs need no ordering.
 latestImport=journalView.imports.sort((a,b)=>b.acceptedRevision-a.acceptedRevision)[0].id
 const targetEdit={...pipelineInput(f,await source(),journalView.revision),coverageTarget:'2000'}
 await accept(targetEdit)
 await post('pipeline/undo',{id:latestImport,revision:(await view()).scenario.revision},h.owner,409)
 const targetJournal=await h.get(`/api/easel/pipeline/${f.scenario}`)
 const targetImport=targetJournal.imports.filter(i=>i.status==='accepted').sort((a,b)=>b.acceptedRevision-a.acceptedRevision)[0]
 await post('pipeline/undo',{id:targetImport.id,revision:targetJournal.revision})
 journalView=await h.get(`/api/easel/pipeline/${f.scenario}`)
 await post('pipeline/undo',{id:latestImport,revision:journalView.revision},finance,403)
 await post('pipeline/undo',{id:latestImport,revision:journalView.revision-1},h.owner,409)
 const undone=await post('pipeline/undo',{id:latestImport,revision:journalView.revision})
 assert.equal(undone.job.state,'undone')
 assert.deepEqual((await h.get(`/api/easel/pipeline/${f.scenario}`)).deals,beforeUndo.deals,'journal undo restores every accepted pipeline value exactly')
 await h.get(`/api/easel/scenario/${f.scenario}`,h.owner,409)
 edge.changed=false
 await accept(pipelineInput(f,await source(),(await h.get(`/api/easel/pipeline/${f.scenario}`)).revision))
 current=await view()
 assert.ok((await h.db.prepare("SELECT id FROM ik_jobs WHERE namespace='easel-crm-pipeline'").all()).results.length>jobsBefore)
 const revision=current.scenario.revision
 await accept({...body,revision});assert.equal((await view()).scenario.revision,revision,'identical refresh never revises source arithmetic')
 const storedReview=await h.get(`/api/easel/pipeline/${f.scenario}`,reviewingFinance)
 assert.doesNotMatch(JSON.stringify(storedReview),/Private source-impact sentinel/)
 assert.ok(!JSON.stringify(storedReview).includes(privateReport.id))
 await h.get(`/api/easel/dashboards/${privateReport.id}`,reviewingFinance,404)
 await h.command('revenue',{...current.inputs.revenue[0],scenario:f.scenario},h.owner,409)
 const approval=await h.command('approve-budget',{scenario:f.scenario,revision}),frozen=await view()
 assert.equal((await h.get(`/api/easel/pipeline/${f.scenario}`)).quarterly,undefined,'the live quarter summary is for working pipeline scenarios')
 f.scenario=approval.forecast.id
 await h.command('forecast-window',{scenario:f.scenario,revision:approval.forecast.revision,months:24})
 const frozenSnapshots=await Promise.all((await h.get('/api/easel/state')).snapshots.map(s=>h.get(`/api/easel/snapshot/${s.id}`)))
 const rule=await h.command('metric-rule-save',{name:'Review sales coverage',kind:'pipeline-coverage',department:f.department.id,owner:'sales@example.test',dueDays:3,enabled:true,coveragePercent:'300'})
 const tasks=await h.get('/api/easel/metric-tasks')
 assert.equal(tasks.tasks.length,1);assert.equal(tasks.tasks[0].owner,'sales@example.test');assert.equal(tasks.tasks[0].due,'2026-01-18');assert.match(tasks.tasks[0].evidence.sources.join(' '),/deal-a.*deal-b/)
 assert.equal((await h.get('/api/easel/metric-tasks',sales)).tasks.length,1)
 assert.equal((await h.get('/api/easel/metric-tasks',other)).tasks.length,0)
 await h.command('metric-task-complete',{id:tasks.tasks[0].id,revision:1},other,404)
 const dashboard=await h.command('dashboard-save',{name:'Board pipeline coverage',scenario:f.scenario,audience:'board',widgets:[{metric:'pipelineCoverage',display:'table'},{metric:'revenue',display:'tile'}]})
 let dash=await h.get(`/api/easel/dashboards/${dashboard.id}`,board)
 assert.equal(dash.rows[0].pipelineCoverage,14600)
 assert.doesNotMatch(JSON.stringify(dash),/deal-a|Private CRM commission sentinel|commissionPosition/)
 await h.command('dashboard-layout',{dashboard:dashboard.id,revision:0,definitionRevision:dashboard.revision,widgets:[{metric:'revenue',display:'table'},{metric:'pipelineCoverage',display:'tile'}]},board)
 assert.equal((await h.get(`/api/easel/dashboards/${dashboard.id}`,board)).widgets[0].metric,'revenue')
 const stageBaseline=await h.command('reforecast-save',{from:f.scenario,revision:(await view()).scenario.revision,name:'Pipeline stage baseline'})
 const stageReport=await h.command('report-save',{name:'Board pipeline stages',scenario:f.scenario,audience:'board',report:{row:'stage',period:'month',through:'2026-12',lines:[f.revenue.id],comparison:stageBaseline.id,comparisons:[stageBaseline.id]}})
 const stageView=await h.get(`/api/easel/dashboards/${stageReport.id}/report`,board)
 assert.equal(stageView.metric,'pipelineBookings')
 assert.equal(stageView.monthly.find(r=>r.row==='hubspot:qualified'&&r.month==='2026-04').comparison,50000)
 assert.ok(stageView.rows.every(r=>r.priorYearActual===null))
 assert.equal(stageView.monthly.find(r=>r.row==='hubspot:qualified'&&r.month==='2026-04').budget,50000)
 assert.equal(stageView.monthly.find(r=>r.row==='hubspot:proposal'&&r.month==='2026-05').budget,96000)
 assert.ok(stageView.monthly.every(r=>r.actual===null),'unclassified GL actuals never become invented stage totals')
 await h.stepUp(board)
 const biToken=await post('tokens/issue',{label:'Pipeline BI reader',kind:'service',scope:'read'},board)
 const feed=async format=>h.mf.dispatchFetch(`${h.origin}/api/easel/dataset/${stageReport.id}?format=${format}`,{headers:{authorization:`Bearer ${biToken.token}`}})
 const stageDataset=await (await feed('json')).json()
 assert.equal(stageDataset.rows.find(r=>r.row_id==='hubspot:qualified'&&r.month==='2026-04'&&r.series===stageView.sourceName).amount_minor,50000)
 assert.doesNotMatch(JSON.stringify(stageDataset),/deal-a|commission|Private CRM/)
 assert.match(await (await feed('csv')).text(),/hubspot:qualified/)
 const stageBook=await readWorkbook(await (await feed('xlsx')).arrayBuffer());proveFormulas(stageBook)
 await h.get(`/api/easel/dataset/${stageReport.id}?format=json`,other,404)
 const sheet=await h.mf.dispatchFetch(`${h.origin}/api/easel/dashboards/${dashboard.id}/document.xlsx`,{headers:{cookie:board}})
 assert.equal(sheet.status,200);const workbook=await readWorkbook(await sheet.arrayBuffer());proveFormulas(workbook);assert.doesNotMatch(JSON.stringify(workbook.worksheets.map(s=>s.getSheetValues())),/deal-a|Private CRM/)
 let fw=await view();src=await source();body=pipelineInput(f,src,fw.scenario.revision)
 await accept(body);assert.equal((await h.get('/api/easel/metric-tasks')).tasks.length,1,'unchanged refresh does not duplicate an open task')
 const alternative=await h.command('branch',{from:f.scenario,name:'Independent pipeline alternative'})
 // A sub-cent ratio breach must not disappear when display rounds to 100%.
 let exactBody=pipelineInput(f,await source(),(await view()).scenario.revision);exactBody.coverageTarget='1460.01';await accept(exactBody)
 const exactRule=await h.command('metric-rule-save',{name:'Exact coverage boundary',kind:'pipeline-coverage',department:f.department.id,owner:'sales@example.test',dueDays:3,enabled:true,coveragePercent:'100'})
 const exactTask=(await h.get('/api/easel/metric-tasks')).tasks.find(t=>t.rule===exactRule.id)
 assert.equal(exactTask.evidence.weightedCents,146000);assert.equal(exactTask.evidence.targetCents,146001);assert.equal(exactTask.evidence.coverageBps,10000)
 await h.command('metric-rule-save',{...exactRule,enabled:false,coveragePercent:'100'})
 edge.moved=true;src=await source();body=pipelineInput(f,src,(await view()).scenario.revision)
 await post('pipeline/observe',{provider:'hubspot',scenario:f.scenario,revision:body.revision})
 await h.get(`/api/easel/scenario/${f.scenario}`,h.owner,409)
 const heldQuarterly=(await h.get(`/api/easel/pipeline/${f.scenario}`)).quarterly
 assert.match(heldQuarterly.unavailable,/await mapping and finance acceptance/)
 assert.ok(heldQuarterly.quarters.every(q=>q.stages.length===0))
 const moved=await post('pipeline/preview',body);assert.equal(moved.bookings.find(r=>r.deal==='deal-a').month,'2026-07')
 await accept(body)
 const quarterly=(await h.get(`/api/easel/pipeline/${f.scenario}`)).quarterly
 assert.deepEqual(quarterly.quarters.find(q=>q.id==='FY2026 Q2').stages.map(r=>r.stage),['Proposal'],'closed and slipped deals are excluded from their old quarter')
 assert.deepEqual(quarterly.quarters.find(q=>q.id==='FY2026 Q3').stages.map(r=>r.stage),['Qualified'])
 await h.get(`/api/easel/scenario/${alternative.id}`,h.owner,409)
 const alternativeSource=await post('pipeline/sources',{provider:'hubspot',scenario:alternative.id,revision:alternative.revision})
 await accept({...pipelineInput(f,alternativeSource,alternative.revision),scenario:alternative.id})
 await h.get(`/api/easel/scenario/${alternative.id}`)
 fw=await view();assert.equal(cell(fw,f.revenue.id,'2026-04').amount,0);assert.equal(cell(fw,f.revenue.id,'2026-07').amount,50000)
 assert.deepEqual(await h.get(`/api/easel/scenario/${approval.budget?.id??frozen.scenario.id}`),frozen)
 for(const sn of frozenSnapshots)assert.deepEqual(await h.get(`/api/easel/snapshot/${sn.id}`),sn)
 for(const cookie of[board,other,finance,sales])assert.doesNotMatch(JSON.stringify(await view(cookie)),/Private CRM commission sentinel|commissionPosition|commissionRateBps|Commission planning estimate: contract/)
 const oauth=await post('connections/pipeline/salesforce/begin',salesforceGrant),authorization=new URL(oauth.authorizationUrl)
 assert.equal(authorization.origin,salesforceGrant.instance);assert.equal(authorization.searchParams.get('scope'),'api refresh_token')
 const callback='/api/easel/connections/pipeline/salesforce/callback?'+new URLSearchParams({code:'synthetic-salesforce-code',state:authorization.searchParams.get('state')})
 await h.get(callback,finance,403)
 const completed=await h.send(callback,undefined,h.owner);assert.equal(completed.status,303)
 await h.get(callback,h.owner,409)
 const sf=await source('salesforce')
 const suggested=sf.mappingSuggestions.find(p=>p.product==='subscription')
 assert.equal(suggested.line,f.subscription.id);assert.match(suggested.reason,/normalized name/);assert.equal(suggested.requiresFinanceApproval,true)
 const sfBody=pipelineInput(f,sf,(await view()).scenario.revision,'salesforce')
 const sfPreview=await accept(sfBody)
 edge.malformedProduct=true
 await post('pipeline/sources',{provider:'salesforce',scenario:f.scenario,revision:(await h.get(`/api/easel/pipeline/${f.scenario}`)).revision},h.owner,502)
 assert.match((await h.get('/api/easel/connections/pipeline/salesforce')).error,/invalid source schema/)
 await h.get(`/api/easel/scenario/${f.scenario}`,h.owner,409)
 edge.malformedProduct=false
 await accept(pipelineInput(f,await source('salesforce'),(await h.get(`/api/easel/pipeline/${f.scenario}`)).revision,'salesforce'))

 assert.deepEqual(sfPreview.bookings.map(b=>[b.product,b.month,b.amountCents]),[['setup','2026-06',4000],['subscription','2026-06',48000]])
 fw=await view();assert.equal(cell(fw,f.subscription.id,'2026-06').amount,4000)
 const recurring=fw.calculation.contracts.rows.filter(r=>r.originId.includes('sf-deal:item-sub')&&r.month>='2026-06'&&r.month<='2027-05')
 assert.deepEqual(recurring.map(r=>r.revenue),Array(12).fill(4000),'the subscription product recognizes its weighted total in twelve exact installments')
 assert.equal(recurring.at(-1).deferredRevenue,0);assert.equal(cell(fw,f.subscription.id,'2027-06').amount,0)
 assert.ok(fw.calculation.balanceSheet.every(r=>r.balanceDifference===0));assert.ok(fw.calculation.cashFlow.every(r=>r.difference===0))
 assert.equal(fw.calculation.contracts.rows.find(r=>r.originId.includes('sf-deal:item-sub')&&r.month==='2026-06').deferredRevenue,44000)
 assert.match(cell(fw,f.subscription.id,'2026-06').sources[0].trace,/finance override of CRM 60.00%.*Salesforce fiscal period period-6/)
 assert.equal(fw.calculation.cash.find(r=>r.month==='2026-06').collections,52000)
 for(const cookie of[h.owner,board]){
  const response=await h.mf.dispatchFetch(`${h.origin}/api/easel/scenario/${f.scenario}/document.xlsx`,{headers:{cookie}})
  assert.equal(response.status,200);const book=await readWorkbook(await response.arrayBuffer());proveFormulas(book)
  if(cookie===board)assert.doesNotMatch(JSON.stringify(book.worksheets.map(s=>s.getSheetValues())),/Private CRM commission sentinel|commissionPosition|Commission planning estimate: contract/)
 }
 const privateArchive=await h.mf.dispatchFetch(h.origin+'/api/easel/export',{headers:{cookie:reviewingFinance}})
 assert.equal(privateArchive.status,200)
 const privateZip=await JSZip.loadAsync(await privateArchive.arrayBuffer())
 for(const file of Object.values(privateZip.files).filter(f=>!f.dir)){const data=await file.async('string');assert.ok(!data.includes(privateReport.id),'historical review metadata does not expose private report IDs in exports');assert.ok(!data.includes('Private source-impact sentinel'))}
 const archive=await h.mf.dispatchFetch(h.origin+'/api/easel/export',{headers:{cookie:h.owner}}),zip=await JSZip.loadAsync(await archive.arrayBuffer())
 for(const file of Object.values(zip.files).filter(f=>!f.dir)){const text=await file.async('string');for(const secret of[hubspotGrant.refreshToken,hubspotGrant.clientSecret,salesforceGrant.clientSecret,'synthetic-crm-refresh','synthetic-crm-access',sealed.sealed])assert.ok(!text.includes(secret),'Portable export excludes CRM custody')}
 edge.missingName=true
 await post('pipeline/sources',{provider:'hubspot',scenario:f.scenario,revision:fw.scenario.revision},h.owner,502)
 assert.match((await h.get('/api/easel/connections/pipeline/hubspot')).error,/invalid source schema/)
 await h.get(`/api/easel/scenario/${f.scenario}`,h.owner,409)
 edge.missingName=false
 await accept(pipelineInput(f,await source(),fw.scenario.revision))
 edge.fail=true
 await post('pipeline/sources',{provider:'hubspot',scenario:f.scenario,revision:fw.scenario.revision},h.owner,502)
 const health=await h.get('/api/easel/connections/pipeline/hubspot');assert.equal(health.rateLimit,'Retry after 30 seconds');assert.doesNotMatch(JSON.stringify(health),/Private provider diagnostic/)
 await h.get(`/api/easel/scenario/${f.scenario}`,h.owner,409)
 const blocked=(await h.get('/api/easel/metric-tasks')).rules.find(r=>r.id===rule.id);assert.match(blocked.blocked,/Pipeline source/)
 edge.fail=false
 const recovered=await post('pipeline/sources',{provider:'hubspot',scenario:f.scenario,revision:fw.scenario.revision});await accept(pipelineInput(f,recovered,fw.scenario.revision))
 // A changed commission assignment can affect cash, but its position links
 // never become public constraint-cause evidence for finance without Pay.
 await h.command('scenario-cash',{scenario:f.scenario,basis:'estimate',opening:'5000',collectionLag:0,paymentLag:0})
 await h.command('cash-constraints',{floor:'4600',runwayMinimum:'0'})
 const alternate=await h.command('position',{scenario:f.scenario,title:'Private alternate commission position',department:f.department.id,line:f.salary.id,start:'2026-01',annualSalary:'0',onCostPercent:'0',employmentType:'1099',commissionPercent:'100'})
 const reassigned=pipelineInput(f,await source(),(await view()).scenario.revision);reassigned.owners[0].position=alternate.originId;await accept(reassigned)
 const causes=(await h.get('/api/easel/constraints',finance)).items
 assert.ok(causes.some(i=>i.constraint==='cash-floor'))
 assert.doesNotMatch(JSON.stringify(causes),/commissionPosition|Private alternate commission position/)
 assert.ok(!JSON.stringify(causes).includes(f.position.originId),'constraint causes omit the private prior commission link')
 await accept(pipelineInput(f,await source(),(await view()).scenario.revision))
 await h.command('cash-constraints',{floor:'0',runwayMinimum:'0'})
 // Provider ownership reaches the existing sourced-answer and promotion doors.
 let native=await view(),owned=pipelineInput(f,await source(),native.scenario.revision);owned.owners[0].member='sales@example.test';await accept(owned)
 native=await view();const acme=native.inputs.revenue.find(r=>r.pipeline?.deal==='deal-a')
 await h.command('owner-question-settings',{enabled:true})
 const question=await h.command('owner-question-ask',{scenario:f.scenario,scenarioRevision:native.scenario.revision,kind:'revenue',originId:acme.originId,field:'startDate',owner:'sales@example.test',source:'CRM reviewed owner map',question:'Will Acme sign on the planned date?',dueAt:'2026-02-01T12:00:00.000Z'})
 assert.match(question.source,/hubspot deal deal-a, CRM owner owner-1/)
 await h.command('owner-question-answer',{id:question.id,revision:question.revision,choice:'new-date',date:'2026-08-15'},sales)
 const answered=(await h.get('/api/easel/owner-questions')).questions.find(q=>q.id===question.id)
 const proposal=await h.command('owner-question-propose',{id:question.id,revision:answered.revision})
 assert.equal((await view()).inputs.revenue.find(r=>r.originId===acme.originId).start,'2026-07','an answer creates a draft, never changes the official plan')
 const answeredPlan=await h.get(`/api/easel/scenario/${proposal.id}`)
 assert.equal(answeredPlan.inputs.revenue.find(r=>r.originId===acme.originId).start,'2026-08')
 assert.match(cell(answeredPlan,f.revenue.id,'2026-08').sources.find(s=>s.id===acme.originId).trace,/native owner sales@example.test answered 2026-08-15/)
 const submitted=await h.command('proposal-submit',{id:proposal.id});await h.command('proposal-promote',{id:proposal.id,revision:submitted.revision})
 assert.equal((await view()).inputs.revenue.find(r=>r.originId===acme.originId).start,'2026-08')
 // An explicitly adjustable pipeline price produces a recalculated proposal,
 // bounded by finance, without a CRM mutation or an official plan edit.
 await h.command('scenario-cash',{scenario:f.scenario,basis:'estimate',opening:'5000',collectionLag:0,paymentLag:0})
 native=await view();const costs=await h.command('line',{name:'One-time planning spend',type:'operating-expense'})
 const spendCents=native.calculation.cash.at(-1).closing-380000
 await h.command('expense',{scenario:f.scenario,department:f.department.id,line:costs.id,name:'December planning spend',kind:'one-off',start:'2026-12',amount:(spendCents/100).toFixed(2)})
 await h.command('cash-constraints',{floor:'4000',runwayMinimum:'0'})
 await h.command('lever-save',{kind:'pipeline-price',scenario:f.scenario,origin:acme.originId,max:100})
 const item=(await h.get('/api/easel/constraints')).items.find(i=>i.constraint==='cash-floor'),beforeResponse=await view()
 const response=await h.command('constraint-respond',{item:item.id,revision:beforeResponse.scenario.revision})
 assert.ok(response.responses.length>0);assert.deepEqual(await view(),beforeResponse)
 for(const r of response.responses){const proposed=await h.get(`/api/easel/scenario/${r.proposal}`);assert.ok(proposed.calculation.cash.every(row=>row.closing>=400000));assert.match(r.changes.join(' '),/planning price/)}
 await h.command('constraint-reject',{item:item.id,reason:'Keep this response as reviewed evidence; no planning price change approved'})
 await h.command('cash-constraints',{floor:'0',runwayMinimum:'0'})
 // Open-stage probabilities are retained before close and measured from
 // reviewed outcomes. Six kept forecasts gate a backtested finance proposal.
 edge.learning=true;edge.mixedLearning=true;await accept(pipelineInput(f,await source(),(await view()).scenario.revision))
 const lineAccounts=new Map((await h.get('/api/easel/state')).lines.map((l,i)=>[l.id,String(4100+i)]))
 for(const[line,account]of lineAccounts)await h.command('account-map',{account,target:line})
 await h.command('department-map',{source:'Sales',department:f.department.id})
 const close=async month=>{
  const v=await view(),lineTypes=new Map(v.lines.map(l=>[l.id,l.type])),end=new Date(Date.UTC(2026,Number(month.slice(5)),0)).toISOString().slice(0,10)
  const csv='Date,Account,Department,Amount\n'+v.calculation.cells.filter(c=>c.month===month&&c.amount).map(c=>`${end},${lineAccounts.get(c.line)},Sales,${((lineTypes.get(c.line)==='revenue'?-c.amount:c.amount)/100).toFixed(2)}`).join('\n')+'\n'
  const input={filename:`synthetic-pipeline-${month}.csv`,csv,dateFormat:'YYYY-MM-DD',columns:{date:'Date',account:'Account',department:'Department',amount:'Amount'}}
  const p=await h.kit('actuals','preview',input);await h.kit('actuals','commit',{...input,fingerprint:p.fingerprint})
  await h.command('close-month',{scenario:f.scenario,month})
 }
 await close('2026-01')
 now='2026-07-15T12:00:00.000Z'
 const datedRule=await h.command('metric-rule-save',{name:'Current fiscal planning quarter',kind:'pipeline-coverage',department:f.department.id,owner:'sales@example.test',dueDays:3,enabled:true,coveragePercent:'300'})
 assert.equal((await h.get('/api/easel/metric-tasks')).tasks.find(t=>t.rule===datedRule.id).evidence.from,'2026-10')
 await h.command('metric-rule-save',{...datedRule,enabled:false,coveragePercent:'300'})
 now='2026-01-15T12:00:00.000Z'
 edge.proposal=true;await accept(pipelineInput(f,await source(),(await view()).scenario.revision))
 edge.outcomes=true;await accept(pipelineInput(f,await source(),(await view()).scenario.revision))
 for(const month of['2026-02','2026-03','2026-04','2026-05','2026-06','2026-07'])await close(month)
 const learned=await h.get(`/api/easel/forecast-learning/${f.scenario}`),stage=learned.measures.find(m=>m.key.startsWith('stage-probability:hubspot:qualified'))
 const proposalStage=learned.measures.find(m=>m.key.startsWith('stage-probability:hubspot:proposal'))
 assert.equal(proposalStage.samples,3)
 assert.equal(stage.samples,3);assert.equal(stage.unit,'basis points');assert.equal(stage.meanDays,5000);assert.equal(stage.backtest.keptForecasts,7);assert.equal(stage.suggestion.eligible,true)
 const beforeLearning=await view(),learning=await h.command('learning-propose',{scenario:f.scenario,measure:stage.key,evidence:stage.evidenceSha})
 assert.deepEqual(await view(),beforeLearning)
 const learnedInput=(await h.get(`/api/easel/scenario/${learning.id}`)).inputs.revenue.find(r=>r.pipeline?.deal==='deal-a');assert.equal(learnedInput.pipeline.probabilityBps,10000)
 const learningSubmitted=await h.command('proposal-submit',{id:learning.id});await h.command('proposal-promote',{id:learning.id,revision:learningSubmitted.revision})
 assert.equal((await view()).inputs.revenue.find(r=>r.pipeline?.deal==='deal-a').pipeline.probabilityBps,10000)
 const mixed=(await h.get(`/api/easel/pipeline/${f.scenario}`)).quarterly.quarters.find(q=>q.id==='FY2026 Q3').stages.find(s=>s.stageId==='qualified')
 assert.deepEqual(mixed,{provider:'hubspot',stageId:'qualified',stage:'Qualified',openDealCount:2,faceValueCents:101000,weightedCents:100500,
  probabilityBps:null,mode:null,probabilities:[{probabilityBps:5000,mode:'override'},{probabilityBps:10000,mode:'override'}]},
 'the stage shows both probabilities when a promoted revision changes only its future booking')
 // Refreshing freshness alone is not a financial revision. A correction to a
 // closed booking needs explicit finance consent and never rewrites actuals.
 let stable=pipelineInput(f,await source(),(await view()).scenario.revision)
 stable.stages.find(s=>s.stage==='qualified').probability='100'
 await accept({...stable,reviewedClosedChanges:true})
 const beforeHealth=await view()
 stable={...stable,revision:beforeHealth.scenario.revision,nextExpectedAt:'2027-01-31T12:00:00.000Z'}
 const healthOnly=await accept(stable)
 assert.equal(healthOnly.changes.length,0);assert.equal((await view()).scenario.revision,beforeHealth.scenario.revision)
 edge.restated=true
 const closedBody={...stable,revision:(await view()).scenario.revision},closedPreview=await post('pipeline/preview',closedBody)
 assert.ok(closedPreview.closedChangeOrigins.some(id=>id.includes('deal-b')))
 const beforeCorrection=await view()
 await post('pipeline/stage',closedBody)
 await post('pipeline/accept',{...closedBody,digest:closedPreview.digest,reason:'Review required'},h.owner,409)
 await post('pipeline/accept',{...closedBody,digest:closedPreview.digest,reason:'Reviewed corrected CRM booking and its future planning effects',reviewedClosedChanges:true})
 const lastJournal=(await h.get(`/api/easel/pipeline/${f.scenario}`)).imports.filter(i=>i.status==='accepted').sort((a,b)=>b.acceptedRevision-a.acceptedRevision)[0].id
 await post('pipeline/undo',{id:lastJournal,revision:(await view()).scenario.revision},h.owner,409)
 const corrected=await view()
 assert.equal(cell(corrected,f.revenue.id,'2026-05').amount,cell(beforeCorrection,f.revenue.id,'2026-05').amount)
 assert.ok(corrected.calculation.contracts.actualsIssues.some(r=>r.month==='2026-05'),'CRM/ledger recognition differences remain visible')
 for(const sn of frozenSnapshots)assert.deepEqual(await h.get(`/api/easel/snapshot/${sn.id}`),sn)
 await h.stepUp();const token=await post('tokens/issue',{label:'CRM native fence proof',kind:'personal',scope:'write'})
 const refused=await h.mf.dispatchFetch(`${h.origin}/api/easel/connections/pipeline/hubspot/disconnect`,{method:'POST',headers:{authorization:`Bearer ${token.token}`,origin:h.origin,'content-type':'application/json'},body:'{}'})
 assert.equal(refused.status,403,'a write token never administers provider custody')
 const tokenRead=await h.mf.dispatchFetch(`${h.origin}/api/easel/pipeline/${f.scenario}`,{headers:{authorization:`Bearer ${token.token}`}})
 assert.equal(tokenRead.status,200)
 assert.equal((await tokenRead.json()).quarterly,undefined,'a finance write token receives no company-wide stage totals')
 await post('connections/pipeline/orbit/connect',{key:'synthetic-orbit-key',currency:'USD',consent:true,readOnly:true})
 await post('pipeline/sources',{provider:'orbit',scenario:f.scenario,revision:(await view()).scenario.revision},h.owner,502)
 assert.match((await h.get('/api/easel/connections/pipeline/orbit')).error,/does not expose close date, owner and product/)
 for(const [status,failure,expected] of [[204,false,'confirmed'],[403,false,'unconfirmed'],[302,false,'unconfirmed'],[200,true,'unconfirmed']]){
  edge.revocation=status;edge.revocationFailure=failure
  const revoked=await post('connections/pipeline/hubspot/disconnect',{})
  assert.equal(revoked.providerRevocation.status,expected);assert.equal(revoked.providerRevocation.httpStatus,failure?500:status)
  assert.equal(await h.db.prepare("SELECT id FROM e_connection_secrets WHERE id='pipeline-hubspot'").first(),null)
  assert.ok(edge.calls.some(c=>c.method==='DELETE'&&c.url.endsWith('/oauth/v1/refresh-tokens/'+hubspotGrant.refreshToken)))
  edge.revocationFailure=false;await post('connections/pipeline/hubspot/connect',hubspotGrant)
 }
 edge.revocation=503
 await post('connections/pipeline/salesforce/disconnect',{})
 const disconnected=await h.get('/api/easel/connections/pipeline/salesforce');assert.equal(disconnected.providerRevocation.status,'unconfirmed');assert.equal(disconnected.providerRevocation.httpStatus,503)
 assert.equal(await h.db.prepare("SELECT id FROM e_connection_secrets WHERE id='pipeline-salesforce'").first(),null)
 await h.command('member',{email:'sales@example.test',name:'Sales',role:'contributor',departments:[f.other.id],active:true})
 assert.equal((await h.get('/api/easel/metric-tasks',sales)).tasks.length,0,'live department revocation hides old task evidence')
})
