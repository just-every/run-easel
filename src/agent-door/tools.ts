import { ToolRefusal, type ToolDefinition, type UndoContext } from '../modules/agent-door/index.ts'
import { deletionReplay } from './deletion.ts'
import { planningTarget } from './targets.ts'
import { outputSchema } from './schemas.ts'
import { catalogue } from './catalogue.ts'
import { nativeAction, nativeContext, nativeAdmission, type NativeAdmission, recordClasses } from './native.ts'
import { scenarioLink } from './resources.ts'
import { access } from '../easel/access'
import { backgroundScenario } from '../easel/calculation-dispatch'
import type { Context } from '../easel/context'
import { plan } from '../easel/plan'
import { load, save } from '../easel/store'
import { versionStructure } from '../easel/structure-versions'
import { Fault, find, key as recordKey, requireThat, type Actor, type Data } from '../easel/types'
import { formatHundredths } from '../easel/units'

type ExpenseUndo = { prior: Data; proposalRevision: number; expenseRevision: string }

function expenseUndo(c: Awaited<ReturnType<typeof nativeContext>>, result: Data): ExpenseUndo | undefined {
 const prior = find(c.before, 'expense', result.id)
 if (prior?.kind !== 'one-off') return
 const proposal = find(c.s, 'scenario', prior.scenario)!
 const expense = c.s.get(recordKey('expense', prior.id))!
 return { prior, proposalRevision: proposal.revision, expenseRevision: expense.revision }
}

async function undoExpense(saved: unknown, ctx: UndoContext, reviewer: () => Promise<Actor>) {
 const { prior, proposalRevision, expenseRevision } = saved as ExpenseUndo
 try {
  const actor = await reviewer()
  if (!actor.session || actor.token || actor.sheetAddon || actor.id !== ctx.person.id) throw new ToolRefusal('forbidden')
  const { state, revision } = await load(ctx.db)
  const proposal = find(state, 'scenario', prior.scenario)
  const expense = state.get(recordKey('expense', prior.id))
  if (proposal?.kind !== 'proposal' || proposal.status !== 'working' || proposal.proposalStatus !== 'draft' ||
      proposal.revision !== proposalRevision || expense?.revision !== expenseRevision) throw new ToolRefusal('undo_unavailable')
  const input = { ...prior, amount: formatHundredths(prior.amountCents), dimensions: prior.dimensions ?? {} }
  requireThat(!backgroundScenario(state, 'expense', input), 'This expense requires a background calculation', 409)
  const before = new Map(state)
  const c: Context = { db: ctx.db, s: state, x: access(state, actor), activity: [], snapshots: [], now: new Date(ctx.now()).toISOString() }
  await plan(c, 'expense', input)
  await versionStructure(c, before, revision)
  await save(ctx.db, actor, before, state, revision, c.activity, c.snapshots, c.x.role === 'finance')
 } catch (error) {
  if (error instanceof Fault) throw new ToolRefusal([401, 403, 404].includes(error.status) ? 'forbidden' : 'undo_unavailable')
  throw error
 }
}

export function planningTools(reviewer: () => Promise<Actor>): ToolDefinition[] {
 // A door is built per request. These read-only admission snapshots never
 // become persistent effects or outlive a pending HTTP request.
 const admissions = new Map<string, NativeAdmission>()
 const key = (ctx: Parameters<ToolDefinition['classify']>[1], tool: string) => `${ctx.operationId}\0${tool}`
 const admitted = (ctx: Parameters<ToolDefinition['classify']>[1], tool: string) => {
  const value = admissions.get(key(ctx, tool))
  if (!value) throw new ToolRefusal('native_admission_missing')
  return value
 }
 return catalogue.map(tool => ({
 name: tool.name, title: tool.name, description: tool.description, scope: tool.scope, readOnly: tool.readOnly,
 inputSchema: { ...tool.inputSchema, type: 'object' }, outputSchema: outputSchema(tool.nativeName), classes: tool.classes, clauses: tool.clauses, untrusted: true,
 target: (args, ctx) => planningTarget(tool.nativeName, args, ctx),
 async classify(args, ctx) {
  if (tool.nativeName === 'input-delete') { const retained = await deletionReplay(args, ctx); if (retained) { admissions.set(key(ctx, tool.name), nativeAdmission(retained.c)); return recordClasses(retained.input) } }
  // Native status reads expire interrupted jobs. Classification must never do that.
  if (tool.nativeName === 'calculation_status') { const c = await nativeContext(ctx); admissions.set(key(ctx, tool.name), nativeAdmission(c)); return recordClasses(null) }
  const { c, result } = await nativeAction(tool.nativeName, args, ctx, false)
  admissions.set(key(ctx, tool.name), nativeAdmission(c))
  if (!tool.classes.includes('sensitive')) return recordClasses(null)
  const changed = [...c.s.values()].filter(row => c.before.get(`${row.kind}:${row.id}`)?.revision !== row.revision)
  const removed = [...c.before.values()].filter(row => !c.s.has(`${row.kind}:${row.id}`))
  const records = tool.readOnly ? result : [...changed.map(row => row.value), ...removed.map(row => row.value)]
  const linked = args.commissionPosition ? [...c.s.values()].find(row => row.kind === 'position' && row.value.originId === args.commissionPosition)?.value : null
  const classes = recordClasses([records, linked])
  if (tool.nativeName === 'variance' && [...c.s.values()].some(row => row.kind === 'line' && row.value.payroll)) return [{ class: 'standard', facts: { measure: 1 } }, { class: 'sensitive', facts: { measure: 1, kind: 'payroll' } }]
  return classes
 },
 ...(!tool.readOnly ? {
  revisionType: 'integer' as const,
  async revision(_args: Data, ctx: Parameters<NonNullable<ToolDefinition['revision']>>[1]) { return (await nativeContext(ctx)).revision },
  async summary(args: Data, ctx: Parameters<NonNullable<ToolDefinition['summary']>>[1]) {
   const { c, result } = await nativeAction(tool.nativeName, args, ctx, false, admitted(ctx, tool.name))
   const id = String(args.scenario ?? args.from ?? args.id ?? result.id ?? '')
   const target = find(c.before, 'scenario', id)
   return { target: { id, name: String(target?.name ?? result.name ?? result.title ?? tool.description.split('.')[0]) }, items: [String(result.name ?? result.title ?? result.text ?? tool.nativeName), `Planning revision ${c.revision}`] }
  },
 } : {}),
 ...(tool.nativeName === 'expense' ? { undo: (saved: unknown, ctx: UndoContext) => undoExpense(saved, ctx, reviewer) } : {}),
 async run(args, ctx) {
  try {
   // Approved reads run again on later requests; re-read native authority and
   // fence that current view instead of depending on an earlier request's map.
   const admission = tool.readOnly ? nativeAdmission(await nativeContext(ctx)) : admitted(ctx, tool.name)
   const { c, result } = await nativeAction(tool.nativeName, args, ctx, true, admission)
   const record = tool.nativeName === 'scenario' ? result.scenario : ['proposal-create', 'proposal-submit'].includes(tool.nativeName) ? result : null
   const undo = tool.nativeName === 'expense' ? expenseUndo(c, result) : undefined
   return { result, ...(record?.id ? { resources: [scenarioLink(record)] } : {}), ...(undo ? { undo } : {}) }
  } finally { admissions.delete(key(ctx, tool.name)) }
 },
}))
}
