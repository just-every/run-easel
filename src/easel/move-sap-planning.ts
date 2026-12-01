import { parseCsv } from './csv'
import { emptyMoveExport, moveText, type MoveArtifact } from './move-source'
import { Fault, requireThat, text, type Data } from './types'
import { cents, formatHundredths } from './units'

/** SAP Analytics Cloud monthly account-model fact data, with source member IDs. */
export function parseSapPlanning(files: MoveArtifact[], options: Data, currency: string) {
 requireThat(options.currency === currency, `Choose a SAP export in the company's reporting currency (${currency})`)
 const columns = options.columns ?? {}
 const reverseSignAccounts = options.reverseSignAccounts ?? []
 requireThat(Array.isArray(reverseSignAccounts), 'List SAP account IDs in options.reverseSignAccounts')
 const reversed = new Set(reverseSignAccounts.map(id => text(id, 'SAP account ID to reverse')))
 const source = emptyMoveExport()
 const versions = new Set<string>(), accounts = new Set<string>(), departments = new Set<string>()
 const facts = new Map<string, { value: string; location: string }>()
 let rowsRead = 0

 for (const file of files) {
  requireThat(/\.csv$/i.test(file.name), `${file.name}: choose an original SAP fact-data CSV`)
  const { headers, rows } = readSapCsv(file)
  rowsRead += rows.length
  requireThat(rowsRead <= 5000, 'Split SAP exports into bundles of at most 5,000 CSV rows')
  const heading = (key: string, ...defaults: string[]) => {
   const name = text(columns[key] ?? defaults.find(name => headers.includes(name)) ?? defaults[0], `SAP ${key} heading`)
   requireThat(headers.includes(name), `${file.name}: missing SAP heading ${name}`)
   return name
  }
  const optionalHeading = (key: string, ...defaults: string[]) => columns[key] !== undefined || defaults.some(name => headers.includes(name)) ? heading(key, ...defaults) : undefined
  const versionColumn = heading('version', 'Version', 'VersionID'), accountColumn = heading('account', 'Account', 'AccountID')
  const dateColumn = heading('date', 'Date', 'DateID'), amountColumn = heading('amount', 'SignedData')
  const departmentColumn = optionalHeading('department', 'CostCenter', 'CostCenterID')
  const currencyColumn = optionalHeading('currency', 'Currency', 'CurrencyID')
  const entityHeaders = headers.filter(name => /^(company|companycode|entity|legalentity)(id)?$/i.test(name.replaceAll(/[ _-]/g, '')))
  const entityColumn = optionalHeading('entity', ...entityHeaders)
  requireThat(entityHeaders.every(name => name === entityColumn), `${file.name}: export only one company dimension`)
  requireThat(Boolean(entityColumn) === (options.entity !== undefined), `${file.name}: pair the SAP company heading with options.entity, or export just one company without that heading`)
  const entity = entityColumn && text(options.entity, 'SAP company member ID')
  const mappedColumns = [versionColumn, accountColumn, dateColumn, amountColumn, departmentColumn, currencyColumn, entityColumn].filter(Boolean)
  requireThat(new Set(mappedColumns).size === mappedColumns.length && !mappedColumns.includes('nextLink'), `${file.name}: use distinct SAP headings for each mapped field`)
  const extras = headers.filter(name => !mappedColumns.includes(name) && name !== 'nextLink').sort()
  for (const name of extras) source.unmapped.push({ location: `${file.name}:${name}`, reason: `SAP column ${name} is retained in the original only` })

  for (const row of rows) {
   const location = `${file.name}:${row.line}`
   requireThat(row.cells.length === headers.length, `${location}: the row does not match its headings`)
   const values = Object.fromEntries(headers.map((name, index) => [name, row.cells[index].trim()]))
   requireThat(!values.nextLink, `${location}: SAP export has additional pages; download a complete fact-data export before importing`)
   requireThat(!entityColumn || values[entityColumn] === entity, `${location}: SAP company differs from options.entity; export a single company`)
   const amountText = values[amountColumn]
   requireThat(!currencyColumn || (!amountText && !values[currencyColumn]) || values[currencyColumn] === currency, `${location}: SAP row currency must match ${currency}`)
   if (!amountText) {
    source.unmapped.push({ location, reason: 'Blank SAP amount skipped. An exported zero would be kept.' })
    continue
   }
   const version = text(values[versionColumn], `${location}: SAP version`)
   const account = text(values[accountColumn], `${location}: SAP account`)
   const level = departmentColumn ? text(values[departmentColumn], `${location}: SAP department`) : 'company'
   const date = /^(\d{4})-?(0[1-9]|1[0-2])$/.exec(values[dateColumn])
   requireThat(date, `${location}: SAP Date must be a calendar month as YYYYMM or YYYY-MM`)
   const month = `${date[1]}-${date[2]}`
   const amountLocation = `${location}:${amountColumn}`
   const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(amountText)
   requireThat(match, `${location}: SAP amount must be an unformatted decimal`)
   const [, sign, whole, fraction = ''] = match
   const exactFraction = fraction.replace(/0+$/, '')
   const absoluteWhole = whole.replace(/^0+(?=\d)/, '')
   const absolute = cents(`${absoluteWhole}.${fraction.slice(0, 2).padEnd(2, '0')}`, `${amountLocation}: SAP amount`)
   const rounded = absolute + (fraction.charAt(2) >= '5' ? 1 : 0)
   const sourceSign = sign === '-' ? -1 : 1
   const reverseSign = reversed.has(account)
   const amount = formatHundredths(sourceSign * (reverseSign ? -rounded : rounded))
   const key = JSON.stringify([version, account, level, month])
   // Compare exact source decimals so rounding cannot hide a conflicting fact.
   const exactSign = absoluteWhole === '0' && !exactFraction ? '' : sign
   const value = JSON.stringify([exactSign, absoluteWhole, exactFraction, extras.filter(name => values[name]).map(name => [name, values[name]])])
   const prior = facts.get(key)
   if (prior) {
    requireThat(value === prior.value, `${location}: multiple distinct SAP facts for one version, account, department and month (first at ${prior.location}); filter the export to that grain`)
    source.unmapped.push({ location, reason: `Repeated SAP fact skipped (first at ${prior.location})` })
    continue
   }
   facts.set(key, { value, location })
   const conversions = []
   if (exactFraction.length > 2) conversions.push('rounded to cents, half away from zero')
   if (reverseSign) conversions.push('sign reversed by buyer mapping')
   if (conversions.length) source.unmapped.push({ location: amountLocation, reason: `SAP amount ${conversions.join(' and ')}. The exact source value is retained in the original.` })
   versions.add(version); accounts.add(account); departments.add(level)
   source.data.push({ version, account, level, month, amount, location: amountLocation })
  }
 }

 for (const account of reversed) requireThat(accounts.has(account), `SAP account ${account} in options.reverseSignAccounts has no booked facts in these files`)
 source.versions = Array.from(versions, id => ({ id, name: id.replace(/^(public|private)\./, '') || id }))
 source.accounts = Array.from(accounts, id => ({ id, name: id }))
 source.levels = Array.from(departments, id => ({ id, name: id === 'company' ? 'Company' : id }))
 return source
}

function readSapCsv(file: MoveArtifact) {
 const csv = moveText(file)
 try { return parseCsv(csv.replace(/^sep=,\r?\n/i, '\n')) }
 catch (error) {
  if (error instanceof Fault) throw new Fault(error.status, `${file.name}: ${error.message}`)
  throw error
 }
}
