import { runWebhooks } from './easel/webhooks'
import { runGaugeSchedule } from './easel/gauge-schedule'
import { runPantrySchedule } from './easel/pantry-schedule'
import { runMissions } from './easel/agents/missions'
import { runOwnerQuestionSchedule } from './easel/agents/owner-question-schedule'
import { runSheetSchedules } from './easel/sheet-schedule'
import { runBiDrops } from './easel/bi-drops'
import { runSavedReportSchedules } from './easel/saved-report-dispatch'
import { withDemo } from './modules/demo/index.mjs'
import { withFirstRun, type FirstRunContent } from '@runeditrun/rer/modules/first-run'
import firstRun from './first-run.json'
import { applyFirstRun, hasFirstPlan } from './easel/first-run'
import { seedDemo } from './demo'
import start from '@tanstack/react-start/server-entry'
import { dispatch } from './base/dispatch'
import { authResponse, operatorAuth, runtimeBindings, type Bindings } from './auth.server'
import { agentResponse } from './agent-door/index.ts'
import { api } from './easel/api'
import { staticAssetResponse } from './base/static-assets'
import { lobbyResponse } from './base/lobby'
import { setupStateResponse } from './base/setup-state'
import { identity } from './identity'
import { runCalendarSchedule } from './easel/calendar-dispatch'
import { runActionChases } from './easel/decision-followup'
import { runCashAlertSchedule } from './easel/cash-alert-schedule'

const { content } = firstRun as { content?: FirstRunContent }

const worker = {
  async fetch(request, env, execution) {
    const agent = await agentResponse(request, env)
    if (agent) return agent
    const asset = await staticAssetResponse(request, env)
    if (asset) return asset
    const firstPlan = content && env.RER_DEMO !== '1' ? () => hasFirstPlan(env.DB) : undefined
    const auth = await authResponse(request, env, firstPlan)
    if (auth) return auth
    const state = await setupStateResponse(request, runtimeBindings(env))
    if (state) return state
    const bindings = runtimeBindings(env)
    const lobby = await lobbyResponse(request, bindings, identity, undefined, firstPlan ? request => operatorAuth(bindings).getSession(request) : undefined, firstPlan)
    if (lobby) return lobby
    return dispatch(request, () => api.fetch(request, env, execution), async () => {
      const response = await start.fetch(request), headers = new Headers(response.headers)
      const policy = headers.get('cache-control')
      headers.set('cache-control', policy ? `${policy}, no-transform` : 'no-transform')
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
    })
  },
  async scheduled(_controller, env) {
    await runGaugeSchedule(env); await runPantrySchedule(env); await runCalendarSchedule(env)
    await runActionChases(env); await runOwnerQuestionSchedule(env)
    await runSavedReportSchedules(env); await runCashAlertSchedule(env); await runSheetSchedules(env); await runBiDrops(env); await runMissions(env); await runWebhooks(env)
  },
} satisfies ExportedHandler<Bindings>

export default withDemo(withFirstRun<Bindings, typeof worker>(worker, { content, apply: applyFirstRun }), { seed: seedDemo })
