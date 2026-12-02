import { parseCsv } from './csv'
import { parseMonthHeader } from './months'
import { emptyMoveExport, moveText, type MoveArtifact } from './move-source'
import { Fault, requireThat, text, type Data } from './types'
import { cents, formatHundredths } from './units'

const lineTypes = new Map([
 ['Revenue', 'revenue'],
 ['Direct Costs', 'cost-of-sales'],
 ['Expenses', 'operating-expense'],
])

export const livePlanUnavailable = [
 'Collaborators, roles and invite states: use the owner-reviewed roster and existing identity provider.',
 'Forecast formulas, assumptions, hierarchy, notes and underlying detail: the CSV contains visible values only.',
 'Actuals, accounting transactions and opening balances: export these separately from the accounting source.',
 'Plan prose, comments, reference files and access links: they are outside the Forecast CSV.',
 'Archived or deleted records, source IDs and timestamps: they are absent from the Forecast CSV.',
]

type Count = { in: number; carried: number; reportedNotCarried: number }

export function parseLivePlan(files: MoveArtifact[], options: Data, months: string[], currency: string, existingLines: string[]) {
 requireThat(typeof options === 'object' && !Array.isArray(options) && Object.keys(options).every(key => ['currency', 'decimalSeparator', 'subtotalRows'].includes(key)), 'Use only LivePlan currency, decimalSeparator and subtotalRows options')
 requireThat(options.currency === currency, `Choose LivePlan exports in the company's reporting currency (${currency})`)
 const separator = options.decimalSeparator ?? '.'
 requireThat(separator === '.' || separator === ',', 'Choose the LivePlan decimal separator (. or ,)')
 const source = emptyMoveExport()
 const allVersions = new Set<string>(), versions = new Set<string>(), sectionMonths = new Set<string>()
 const counts: Record<string, Count> = Object.create(null)
 const totals: { location: string; expected: number; actual: number }[] = []
 const mappings: Data = { levels: { company: { name: 'LivePlan forecast' } }, accounts: Object.create(null) }
 const names = new Set(existingLines.map(name => name.toLowerCase()))
 const fileRows = options.subtotalRows ?? {}
 requireThat(typeof fileRows === 'object' && !Array.isArray(fileRows), 'Describe subtotal rows by original filename')
 requireThat(Object.keys(fileRows).every(name => files.some(file => file.name === name)), 'Attach each LivePlan export referenced by subtotalRows')
 const mark = (entity: string, location: string, reason?: string) => {
  const count = counts[entity] ??= { in: 0, carried: 0, reportedNotCarried: 0 }
  count.in++
  if (reason) {
   count.reportedNotCarried++
   source.unmapped.push({ location, reason })
  } else count.carried++
 }
 const amount = (raw: string, location: string) => {
  const value = separator === ',' ? raw.replace(',', '.') : raw
  requireThat((separator === '.' || !raw.includes('.')) && /^-?\d+(?:\.\d{1,2}0*)?$/.test(value), `${location}: expected an unformatted LivePlan amount exact to cents`)
  return cents(value.replace(/(\.\d\d)0+$/, '$1'), location, { negative: true })
 }
 source.levels.push({ id: 'company', name: 'LivePlan forecast' })

 for (const file of files) {
  requireThat(/\.csv$/i.test(file.name), `${file.name}: attach the original Forecast section CSV`)
  const version = text(file.version, `${file.name}: source scenario`)
  let csv: ReturnType<typeof parseCsv>
  try { csv = parseCsv(moveText(file), { keepEmptyRecords: true }) }
  catch (error) {
   if (error instanceof Fault) throw new Fault(error.status, `${file.name}: ${error.message}`)
   throw error
  }
  const [section, ...headings] = csv.headers
  requireThat(headings.length > 0, `${file.name}: the Forecast export needs period columns`)
  allVersions.add(version)
  const type = lineTypes.get(section)
  const monthsByColumn = headings.map(heading => {
   const label = heading.replaceAll('’', "'")
   if (!/^(?:\d{4}-\d{2}|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)[\s'-]+(?:\d{2}|\d{4}))$/i.test(label)) return null
   return parseMonthHeader(label)
  })
  const monthly = monthsByColumn.filter(Boolean)
  for (const month of monthly) {
   const key = JSON.stringify([version, section, month])
   requireThat(!sectionMonths.has(key), `${file.name}: multiple columns cover ${month} for the same scenario and section`)
   sectionMonths.add(key)
  }
  const subtotalRows = Object.hasOwn(fileRows, file.name) ? fileRows[file.name] : []
  requireThat(Array.isArray(subtotalRows) && subtotalRows.every(line => Number.isInteger(line) && csv.rows.some(r => r.line === line)), `${file.name}: subtotalRows must refer to original CSV row numbers`)
  const totalRow = type && csv.rows.at(-1)?.cells[0].trim() === 'Totals' ? csv.rows.at(-1) : undefined
  const laborHeadings = section === 'Direct Costs' ? csv.rows.filter(row=>row.cells[0].trim()==='Direct Labor') : []
  requireThat(laborHeadings.length <= 1, `${file.name}: multiple Direct Labor headings; collapse the labor detail in LivePlan`)
  const laborHeading = laborHeadings[0]?.line
  const totalsByColumn = new Map<number, number>()
  const occurrences = new Map<string, number>()
  let mappedRows = 0

  for (const row of csv.rows) {
   const location = `${file.name}:${row.line}`
   requireThat(row.cells.length === csv.headers.length, `${location}: the row does not match its headings`)
   const [name, ...values] = row.cells
   const reason = !type ? `${section} rows have no supported LivePlan mapping to Easel schedules`
    : row === totalRow ? 'LivePlan section totals are reconciliation checks rather than schedule inputs'
    : laborHeading !== undefined && row.line > laborHeading ? 'Direct Labor detail is kept in the original only; the parent carries the aggregate'
    : subtotalRows.includes(row.line) ? 'Owner identified an exported subtotal or breakdown; kept in the original only'
    : !name.trim() ? 'Blank forecast item label'
    : !values.some((value, i) => value.trim() && months.includes(monthsByColumn[i] ?? '')) ? 'No booked monthly values in the Easel plan horizon' : undefined
   mark(`${section} rows`, location, reason)

   const occurrence = (occurrences.get(name) ?? 0) + 1
   if (!reason || reason === 'No booked monthly values in the Easel plan horizon') occurrences.set(name, occurrence)
   const account = JSON.stringify([section, name, occurrence])
   if (!reason) {
    // Easel line names must be unique. The schedule keeps the exact source label.
    if (!Object.hasOwn(mappings.accounts, account)) {
     let line = name.trim()
     if (line.length > 200 || names.has(line.toLowerCase())) {
      let number = 1
      do {
       const suffix = ` [${section}, row ${row.line}${number === 1 ? '' : ', ' + number}]`
       line = name.trim().slice(0, 200 - suffix.length) + suffix
       number++
      } while (names.has(line.toLowerCase()))
      source.unmapped.push({ location, reason: 'A long or repeated label was shortened or disambiguated on the planning line; the schedule keeps the original label' })
     }
     names.add(line.toLowerCase())
     source.accounts.push({ id: account, name: line, type })
     mappings.accounts[account] = { name: line, type }
    }
    mappedRows++
   }
   for (const [i, raw] of values.entries()) {
    const value = raw.trim(), month = monthsByColumn[i], pointer = `${location}:${headings[i]}`
    const valueReason = !value ? 'Blank source cell; no amount was entered'
     : !month ? 'Annual or unrecognized period column; no monthly value can be inferred'
     : !months.includes(month) ? 'Source period is outside the Easel plan horizon' : reason
    mark('Forecast value slots', pointer, valueReason)
    if (valueReason) continue
    const minor = amount(value, pointer)
    const imported = (totalsByColumn.get(i) ?? 0) + minor
    requireThat(Number.isSafeInteger(imported), `${pointer}: section sum exceeds the supported exact range`)
    totalsByColumn.set(i, imported)
    source.data.push({ version, account, level: 'company', month: month!, amount: formatHundredths(minor), location: pointer, sourceName: name, sourceSchedule: file.name })
   }
  }

  if (!type || !monthly.some(month => months.includes(month!))) continue
  requireThat(totalRow, `${file.name}: expected the final Totals row. Export the whole section with groups and detail collapsed.`)
  if (mappedRows) versions.add(version)
  for (const [i, month] of monthsByColumn.entries()) {
   if (!month || !months.includes(month) || !totalsByColumn.has(i) && !totalRow.cells[i + 1].trim()) continue
   const location = `${file.name}:${totalRow.line}:${headings[i]}`
   totals.push({ location, expected: amount(totalRow.cells[i + 1].trim(), location), actual: totalsByColumn.get(i) ?? 0 })
  }
 }
 for (const version of allVersions) mark('Forecast scenarios', version, versions.has(version) ? undefined : 'Scenario has no transferable monthly forecast rows')
 source.versions = [...versions].map(id => ({ id, name: id }))
 return { source, mappings, report: { counts, totals, unavailable: livePlanUnavailable } }
}
