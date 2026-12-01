import { ledgerEntity } from './ledger-scope'
import { sourceGuardBlock } from './agents/source-guard'
import { get, put, requireThat, type Data } from './types'
import { activeCalculationJob } from './calculation-jobs'
import { CalculationPending } from './calculation-status'
import { unfinishedWorkbook } from './calculation-dispatch'
import { calculateNativeContext } from './native-context'
import { ledgerContext } from './ledger-context'
import { actualCells } from './actuals-read'
import type { Context } from './context'
import type { ReadEstimatedPayroll } from './daily-cash'
import { calculate } from './engine'
import { assertHistorySources, historySourceMonths } from './history-sources'
import { model } from './model'

/** Every working calculation uses the same historical dependency checks.
 * Frozen models continue to read their immutable captured arithmetic. */
export const workingCalculation = (c: Context, scenario: string, through?: string, readPayroll?: ReadEstimatedPayroll) => calculateWorking(c, scenario, through, undefined, readPayroll)

/** Compare a fresh CRM observation against the reviewed forecast in memory. */
export async function projectPipelineCash(c: Context, scenario: string, provider: string, rows: Data[]) {
 const baseline = await calculateWorking(c, scenario, undefined, provider)
 const projected = { ...c, s: new Map(c.s) }
 for (const row of rows) put(projected.s, 'revenue', row.id, row)
 return { baseline, projected: await calculateWorking(projected, scenario, undefined, provider) }
}

async function calculateWorking(c: Context, scenario: string, through?: string, observedProvider?: string, readPayroll?: ReadEstimatedPayroll) {
 const blocked = sourceGuardBlock(c,get(c.s,'scenario',scenario),undefined,through,observedProvider)
 requireThat(!blocked, blocked ?? '', 409)
 const pending = await activeCalculationJob(c, scenario, c.calculationJob)
 if (pending) throw new CalculationPending([scenario], pending)
 if (!c.calculationJob && unfinishedWorkbook(c.s, scenario)) throw new CalculationPending([scenario])
 const m = model(c.s, scenario)
 if (m.inputs.formula?.length) return calculateNativeContext(c,scenario,through,readPayroll)
 const consumed = historySourceMonths(m)
 await assertHistorySources(c, consumed,scenario)
 const close = through ?? m.scenario.actualsThrough ?? undefined
 const actuals = close || consumed.length ? await actualCells(c.db, c.s, close,ledgerEntity(c.s,scenario)) : []
 const ledger = close ? await ledgerContext(c, close, m.scenario.ledgerAllocations ?? [], m.scenario.balanceLedger === true,ledgerEntity(c.s,scenario)) : undefined
 return calculate(m, actuals, ledger, readPayroll)
}
