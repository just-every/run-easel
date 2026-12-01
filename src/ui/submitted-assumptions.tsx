import { useState } from 'react'
import { Action, api, decimalText, money, monthLabel, type D } from './shared'

const KIND_LABELS: Record<string, string> = {
 revenue: 'Revenue', position: 'Positions', expense: 'Expenses', schedule: 'Monthly schedules',
 allocation: 'Shared-cost allocations', 'asset-category': 'Asset categories', asset: 'Assets',
 debt: 'Debt', equity: 'Equity', 'tax-policy': 'Tax policy', 'workbook-model': 'Workbook sources', formula: 'Formulas',
}
const FIELD_LABELS: Record<string, string> = {
 startVolume: 'Starting volume', rateCents: 'Rate per unit', startCustomers: 'Starting customers',
 arpaCents: 'Monthly revenue per customer', growthBps: 'Monthly growth', churnBps: 'Monthly churn',
 startSeats: 'Starting seats', startUsage: 'Starting monthly usage', collectionLag: 'Collection lag (months)', values: 'Monthly amounts',
 bps: 'Share', maximumLeverageBps: 'Maximum debt / EBITDA ratio',
}
const HUNDREDTHS = new Set(['startVolume', 'startCustomers', 'newPerMonth', 'newPerRep', 'startSeats', 'startUsage', 'monthlyHours', 'expectedHours'])
const STORED_KEYS = new Set(['id', 'originId', 'scenario'])
const PERIOD = /^\d{4}-(?:0[1-9]|1[0-2])$/

function label(key: string) {
 if (PERIOD.test(key)) return monthLabel(key)
 if (Object.hasOwn(FIELD_LABELS, key)) return FIELD_LABELS[key]
 return key.replace(/Cents$|Bps$/i, '').replace(/([a-z0-9])([A-Z])/g, '$1 $2')
  .replace(/^(.)/, first => first.toUpperCase())
}

function AssumptionFields({ fields, state, currency, parent }: { fields: D; state: D; currency: string; parent?: string }) {
 const entries = Object.entries(fields).filter(([, value]) => value !== null && value !== '' &&
  (typeof value !== 'object' || Object.keys(value).length > 0))
 return <dl className="assumption-fields">
  {entries.map(([key, value]) => {
   const rows = parent === 'dimensions' ? state.dimensionMembers : /department$/i.test(key) ? state.departments : /line$/i.test(key) ? state.lines : []
   const displayKey = parent === 'dimensions' ? state.dimensions.find((d: D) => d.id === key)?.name ?? key :
    parent === 'cells' || parent === 'overrides' ? key : label(key)
   const isMonth = PERIOD.test(key)
   let display
   if (Array.isArray(value)) display = <ol>{value.map((item, i) => <li key={i}>{typeof item === 'object' && item !== null ?
    <AssumptionFields fields={item} state={state} currency={currency} parent={key} /> : String(item)}</li>)}</ol>
   else if (typeof value === 'object') display = <AssumptionFields fields={value} state={state} currency={currency} parent={key} />
   else if (typeof value === 'number' && (key.endsWith('Cents') || parent === 'overrides' ||
    isMonth && (parent === 'values' || parent?.endsWith('Cents')))) display = money(value, currency)
   else if (typeof value === 'number' && key === 'maximumLeverageBps') display = `${decimalText(Math.floor(value / 100))}${String(value % 100).padStart(2, '0')}×`
   else if (typeof value === 'number' && (/bps$/i.test(key) || isMonth && parent?.endsWith('Bps'))) display = `${decimalText(value)}%`
   else if (typeof value === 'number' && HUNDREDTHS.has(key)) display = decimalText(value)
   else if (typeof value === 'boolean') display = value ? 'Yes' : 'No'
   else display = rows.find((row: D) => row.id === value)?.name ?? (typeof value === 'string' && PERIOD.test(value) ? monthLabel(value) : String(value))
   return <div key={key}><dt>{displayKey}</dt><dd>{display}</dd></div>
  })}
 </dl>
}

export function SubmittedAssumptions({ path, name, state }: { path: string; name: string; state: D }) {
 const [capture, setCapture] = useState<{ content: { revision: number }; currency: string; inputs: Record<string, D[]> } | null>(null)
 const groups = Object.entries(capture?.inputs ?? {}).filter(([, inputs]) => inputs.length > 0)
 return <>
  <Action kind="quiet" label={capture ? 'Close submitted assumptions' : `Review ${name} submitted assumptions`}
   run={async () => setCapture(capture ? null : await api(path))} />
  {capture && <section className="assumption-capture" aria-label={`${name} submitted assumptions`}>
   <h4>{name} submitted assumptions</h4>
   <p className="muted">Submitted revision {capture.content.revision} · Read only</p>
   {groups.length === 0 && <p>No assumptions were captured for this department.</p>}
   {groups.map(([kind, inputs]) => <div key={kind}>
    <h5>{KIND_LABELS[kind] ?? label(kind)}</h5>
    {inputs.map(input => <details key={input.id}>
     <summary>{input.name || input.title || (kind === 'workbook-model' ? 'Captured workbook cells' : KIND_LABELS[kind])}</summary>
     <AssumptionFields fields={Object.fromEntries(Object.entries(input).filter(([key]) => !STORED_KEYS.has(key) && key !== 'name' && key !== 'title'))}
      state={state} currency={input.currency || capture.currency} />
    </details>)}
   </div>)}
  </section>}
 </>
}
