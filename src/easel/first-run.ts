import type { FirstRunContent } from '@runeditrun/rer/modules/first-run'
import { access } from './access'
import type { Context } from './context'
import { month } from './months'
import { setup } from './setup'
import { firstRunInstaller, modelIsFresh, saveFirstRun } from './store'
import { all, put, requireThat, text, type State } from './types'

const missingOpeningCash = 'Opening cash was not supplied during setup. Replace the zero placeholder with a finance estimate or an imported balance before relying on cash figures.'

function names(value: unknown, key: string, defaultName: string): string[] {
 if (value === undefined) return [defaultName]
 requireThat(Array.isArray(value) && value.length <= 50, `company.${key} must list up to 50 objects with names`)
 const provided = value.map(entry => text(entry?.name, `company.${key} name`, 160))
 const reserved = new Set(provided.map(name => name.toLowerCase()))
 const used = new Set<string>()
 return provided.length ? provided.map(name => {
  const distinct = used.has(name.toLowerCase()) ? availableName(name, reserved) : name
  used.add(distinct.toLowerCase())
  reserved.add(distinct.toLowerCase())
  return distinct
 }) : [defaultName]
}

function availableName(name: string, used: ReadonlySet<string>): string {
 let distinct = name
 for (let suffix = 2; used.has(distinct.toLowerCase()); suffix++) distinct = `${name} (${suffix})`
 return distinct
}

export async function hasFirstPlan(db: D1Database): Promise<boolean> {
 return !!await db.prepare("SELECT 1 FROM e_records WHERE kind='workspace' AND id='main' AND json_extract(value, '$.firstRun')=1").first()
}

export async function applyFirstRun({ DB: db }: { DB: D1Database }, content: FirstRunContent) {
 if (!await modelIsFresh(db)) return
 const name = text(content.name, 'company.name', 120)
 const timeZone = text(content.timeZone, 'company.timeZone')
 const requestedLocale = text(content.locale, 'company.locale')
 const region = new Intl.Locale(requestedLocale).region
 const locale = region === 'GB' ? 'en-GB' : region === 'AU' ? 'en-AU' : 'en-US'
 const now = new Date()
 const year = new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone }).format(now)
 const planStart = month(content.planStart ?? `${year}-01`, 'company.planStart')
 const departments = names(content.departments, 'departments', 'Operations')
 const revenueLines = names(content.offers, 'offers', 'Revenue')
 const state: State = new Map()
 const context: Context = { s: state, x: access(state, firstRunInstaller), db, activity: [], snapshots: [], now: now.toISOString() }
 const workspace = setup(context, 'workspace', {
  name, timeZone, locale, currency: content.currency, planStart, fiscalYearStart: Number(planStart.slice(5)),
  dateFormat: locale === 'en-US' ? 'MM/DD/YYYY' : 'DD/MM/YYYY',
 })!
 put(state, 'workspace', 'main', { ...workspace, firstRun: true })
 const [budget] = all(state, 'scenario')
 put(state, 'scenario', budget.id, { ...budget, cash: { ...budget.cash, note: missingOpeningCash } })
 for (const name of departments) setup(context, 'department', { name })
 for (const name of revenueLines) setup(context, 'line', { name, type: 'revenue' })
 const usedLineNames = new Set(revenueLines.map(name => name.toLowerCase()))
 for (const [name, payroll] of [['Operating expenses', false], ['Payroll', true]] as const) {
  setup(context, 'line', { name: availableName(name, usedLineNames), type: 'operating-expense', payroll })
 }
 context.activity.push({
  action: 'first-run', record: budget.id, scenario: budget.id,
  detail: { source: 'company setup answers', planStart, planStartAssumed: content.planStart === undefined, requestedLocale, locale, currency: workspace.currency },
 })
 await saveFirstRun(db, state, context.activity, context.now)
}
