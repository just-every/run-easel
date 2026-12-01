import { contractDate } from './contract-revenue'
import { parseCsv } from './csv'
import type { PipelineSource } from './pipeline-provider'
import { choice, Fault, requireThat, text } from './types'
import { cents } from './units'

export const PIPELINE_CSV_LIMIT = 400_000
export const PIPELINE_CSV_COLUMNS = [
 ['id', 'Deal ID', true, /^(deal id|record id|opportunity id|id)$/i],
 ['name', 'Deal name', true, /^(deal name|opportunity name|name)$/i],
 ['stage', 'Stage', true, /^(deal stage|opportunity stage|stage)$/i],
 ['amount', 'Amount', true, /^(deal amount|amount|value)$/i],
 ['closeDate', 'Close date', true, /^(close date|closing date|closedate)$/i],
 ['status', 'Deal status', false, /^(deal status|status|outcome)$/i],
 ['product', 'Product', false, /^(product id|product)$/i],
 ['owner', 'Owner', false, /^(deal owner|owner id|owner)$/i],
 ['currency', 'Currency', false, /^(currency|currency code)$/i],
] as const

export function pipelineCsv(csv: unknown, mapping: unknown, currency: string) {
 requireThat(typeof csv === 'string', 'Choose a CRM CSV export')
 requireThat(new TextEncoder().encode(csv).byteLength <= PIPELINE_CSV_LIMIT, 'CRM CSV exceeds 400 KB; narrow the export', 413)
 requireThat(mapping && typeof mapping === 'object' && !Array.isArray(mapping), 'Map the CRM CSV columns')
 const { headers, rows } = parseCsv(csv, { keepEmptyRecords: true })
 requireThat(rows.length <= 5000, 'CRM CSV exceeds 5,000 deals; narrow the export')
 const columns = Object.fromEntries(PIPELINE_CSV_COLUMNS.flatMap(([key, label, required]) => {
  const column = (mapping as Record<string, unknown>)[key]
  if (!required && (column === undefined || column === '')) return []
  requireThat(typeof column === 'string' && headers.includes(column), `Choose a CSV column for ${label}`)
  return [[key, column]]
 }))
 const mapped = new Set(Object.values(columns))
 requireThat(mapped.size === Object.keys(columns).length, 'Map each CSV column to at most one deal field')
 const indexes = new Map(Object.entries(columns).map(([key, header]) => [key, headers.indexOf(header)]))
 const seen = new Set<string>(), stages = new Set<string>()
 const deals = rows.map(({ line, cells }) => {
  try {
   requireThat(cells.length === headers.length, 'Row needs the same number of columns as the header')
   const value = (key: string) => (cells[indexes.get(key) ?? -1] ?? '').trim()
   const id = text(value('id'), 'Deal ID'), stage = text(value('stage'), 'Stage')
   requireThat(!seen.has(id), 'Duplicate deal ID; export one row per deal')
   const date = value('closeDate')
   requireThat(/^\d{4}-\d{2}-\d{2}$/.test(date), 'Close date must be written YYYY-MM-DD')
   const closeDate = contractDate(date)
   const amount = value('amount')
   requireThat(/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(amount), 'Amount must be nonnegative with up to two decimal places')
   const amountCents = cents(amount, 'Deal amount')
   const status = indexes.has('status') ? choice(value('status').toLowerCase(), ['open', 'won', 'lost'] as const, 'deal status') : 'open'
   const product = value('product'), owner = value('owner')
   requireThat(product !== '*' && product.length <= 200 && owner.length <= 200, 'Invalid product or owner identifier')
   requireThat(!indexes.has('currency') || value('currency').toUpperCase() === currency, `Deal currency must be ${currency}`)
   seen.add(id)
   stages.add(stage)
   return { id, name: text(value('name'), 'Deal name'), stage, amountCents, owner, closeDate, closed: status !== 'open', won: status === 'won', currency,
    products: product ? [{ id: 'deal', product, name: product, amountCents, term: null }] : [] }
  } catch (error) {
   if (error instanceof Fault) throw new Fault(error.status, `CSV line ${line}: ${error.message}`)
   throw error
  }
 })
 const source: PipelineSource = { stages: [...stages].map(id => ({ id, name: id, probabilityBps: null })), deals, periods: [], currency }
 return { source, columns, unmappedColumns: headers.filter(header => !mapped.has(header)) }
}
