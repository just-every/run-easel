import { requireAgent } from './governance'
// AGENT-004 commands. The agent's only write is a draft proposal that cites
// its backtest; the forecast changes only when finance submits and promotes
// that exact proposal revision through the ordinary doors.
import { requireFinance } from '../access'
import type { Context } from '../context'
import { requireDimensionAccess } from '../dimensions'
import { model, scenarioInputs } from '../model'
import { addMonths } from '../months'
import { bump, plan } from '../plan'
import { formatBps, formatMoney } from '../units'
import { get, put, requireThat, text, type Data } from '../types'
import { dealOutcomes } from './deal-outcomes'
import { forecastLearning } from './forecast-learning'
import { measuredValue, revise } from './learning-measures'

export async function learningCommands(c: Context, op: string, b: Data): Promise<Data | undefined> {
 const deals = dealOutcomes(c, op, b)
 if (deals) return deals
 if (op !== 'learning-propose') return undefined
 requireAgent(c, 'learning')
 requireFinance(c.x)
 const analysis = await forecastLearning(c, b.scenario)
 const measure = analysis.measures.find(m => m.key === b.measure)
 requireThat(measure, 'No history measures this assumption yet', 409)
 const { key } = measure
 requireThat(measure.suggestion.eligible, `Not suggested: ${measure.suggestion.reasons.join('; ')}`, 409)
 requireThat(b.evidence === measure.evidenceSha, 'The evidence changed since you reviewed the backtest; review it again', 409)
 const forecast = get(c.s, 'scenario', analysis.scenario.id)
 const firstOpen = addMonths(forecast.actualsThrough, 1), value = measuredValue(measure)
 const isChurn = 'rateBps' in measure
 const adjustment = isChurn ? { rateBps: value, effectiveFrom: firstOpen } : { days: value }
 const description = isChurn ? formatBps(value) : `${value > 0 ? '+' : ''}${value} ${measure.unit}`
 const effect = isChurn ? `Set monthly churn from ${firstOpen} for the reviewed customer driver.` : `${measure.suggestion.affectedCount} input(s) that have not started move.`
 const money = (n: number) => formatMoney(n, analysis.currency)
 const request = text(`${measure.label}: ${description} from ${measure.samples} reviewed observations (${measure.evidence}). Backtest on ${measure.backtest.keptForecasts} kept forecasts: absolute ${isChurn ? 'monthly recurring revenue ' : ''}error ${money(measure.backtest.baselineError)} before, ${money(measure.backtest.revisedError)} with this revision; lower on ${measure.backtest.lowerOn}, higher on ${measure.backtest.worseOn}. ${effect}`, 'Request', 2000)
 const proposal = (await plan(c, 'proposal-create', { from: forecast.id, name: `Learned: ${measure.label} ${description}`.slice(0, 200), request }))!
 const inputs = { revenue: scenarioInputs(c.s, proposal.id, 'revenue'), position: scenarioInputs(c.s, proposal.id, 'position') }
 const revised = revise(key, value, inputs, model(c.s, proposal.id).workspace, firstOpen)
 const byOrigin = new Map(revised.changes.map(x => [x.originId, x]))
 for (const kind of ['revenue', 'position'] as const) for (const input of revised.inputs[kind]) {
  if (byOrigin.get(input.originId)?.kind !== kind) continue
  if (isChurn) requireDimensionAccess(c.s, c.x, input.dimensions, input.department)
  put(c.s, kind, input.id, input)
 }
 put(c.s, 'scenario', proposal.id, { ...get(c.s, 'scenario', proposal.id), learning: { measure: key, ...adjustment, samples: measure.samples, evidenceSha: measure.evidenceSha, backtest: { keptForecasts: measure.backtest.keptForecasts, baselineError: measure.backtest.baselineError, revisedError: measure.backtest.revisedError, lowerOn: measure.backtest.lowerOn, worseOn: measure.backtest.worseOn }, changes: revised.changes, forecastRevision: forecast.revision } })
 bump(c, get(c.s, 'scenario', proposal.id), 'learning-proposal', proposal.id, { measure: key, ...adjustment, changes: revised.changes.length })
 return get(c.s, 'scenario', proposal.id)
}
