import { sha256 } from '../modules/import-kit/src/d1/index'
import { parseCsv, parseCsvRows } from './csv'
import { addMonths, month } from './months'
import { decodeMoveText, emptyMoveExport, type MoveArtifact } from './move-source'
import { requireThat, text, type Data } from './types'
import { cents, formatHundredths } from './units'
import { zipEntries } from './zip'

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const requiredPov = ['Year', 'Scenario', 'Version', 'Entity']
const dataHeaders = ['Account', 'Point-of-View', 'Data Load Cube Name']
const maxBytes = 6_000_000

async function csvParts(originals: { file: MoveArtifact; bytes: Uint8Array }[], unmapped: { location: string; reason: string }[]) {
 const parts: { name: string; bytes: Uint8Array }[] = []
 let remaining = maxBytes
 for (const { file, bytes } of originals) {
  if (/\.csv$/i.test(file.name)) {
   parts.push({ name: file.name, bytes })
   remaining -= bytes.length
   requireThat(remaining >= 0, 'Split Oracle Planning CSV exports larger than 6 MB')
   continue
  }
  requireThat(/\.zip$/i.test(file.name), `${file.name}: choose an Oracle Planning ZIP or CSV export`)
  const entries = [...zipEntries(bytes, file.name)].filter(([name]) => !name.endsWith('/'))
  const csv = entries.filter(([name]) => /\.csv$/i.test(name))
  requireThat(csv.length > 0 && parts.length + csv.length <= 40, `${file.name}: choose a ZIP with 1 to 40 CSV parts`)
  for (const [name] of entries) if (!/\.csv$/i.test(name)) {
   unmapped.push({ location: `${file.name}!${name}`, reason: 'Only CSV parts from the ZIP are imported' })
  }
  for (const [name, read] of csv) {
   const contents = await read(remaining)
   remaining -= contents.length
   parts.push({ name: `${file.name}!${name}`, bytes: contents })
  }
 }
 requireThat(parts.length <= 40, 'Choose at most 40 Oracle Planning CSV parts')
 return parts
}

/** Compare source values at full precision, then round each imported cell once. */
function oracleAmount(raw: string, location: string) {
 requireThat(raw.length <= 128, `${location}: export amount is too long`)
 const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(raw)
 requireThat(match, `${location}: expected a decimal amount`)
 const [, sign, wholeDigits, fractionDigits = ''] = match
 const whole = wholeDigits.replace(/^0+(?=\d)/, '')
 const fraction = fractionDigits.replace(/0+$/, '')
 requireThat(whole.length <= 12, `${location}: export amount is too large`)
 const label = `${location}: export amount`
 const baseline = cents(`${sign}${whole}.${fraction.slice(0, 2).padEnd(2, '0')}`, label, { negative: true })
 const adjustment = Number(fraction[2] ?? '0') >= 5 ? (sign ? -1 : 1) : 0
 const normalized = formatHundredths(baseline + adjustment)
 cents(normalized, label, { negative: true })
 const exact = whole === '0' && !fraction ? '0' : `${sign}${whole}${fraction ? `.${fraction}` : ''}`
 return { exact, normalized, rounded: fraction.length > 2 }
}

/** Oracle Export Data, with Account on rows and Period on columns. */
export async function parseOraclePlanning(originals: { file: MoveArtifact; bytes: Uint8Array }[], options: Data) {
 const cube = text(options.cube, 'Oracle cube name')
 const pov: unknown = options.pov
 requireThat(Array.isArray(pov) && pov.every(d => typeof d === 'string' && d.trim() === d && d.length > 0) && new Set(pov).size === pov.length && requiredPov.every(d => pov.includes(d)),
  'List the Point-of-View dimensions in export order, including Year, Scenario, Version and Entity')
 const fixed = options.fixed ?? {}
 requireThat(fixed && typeof fixed === 'object' && !Array.isArray(fixed) && Object.keys(fixed).every(d => pov.includes(d) && !requiredPov.includes(d)),
  'Fixed members must belong to additional Point-of-View dimensions')
 const fixedMembers = pov.filter(d => !requiredPov.includes(d)).map(d => [d, text(Object.hasOwn(fixed, d) ? fixed[d] : undefined, `Fixed Oracle ${d} member`)] as const)
 const fiscalYears = options.fiscalYears
 requireThat(fiscalYears && typeof fiscalYears === 'object' && !Array.isArray(fiscalYears), 'Map Oracle fiscal year members to their starting calendar month')

 const source = emptyMoveExport()
 const versions = new Map<string, string>(), accounts = new Set<string>(), entities = new Set<string>()
 const seen = new Map<string, { exact: string; year: string; location: string }>()
 const parts = await csvParts(originals, source.unmapped)
 for (const { name, bytes } of parts) {
  const { headers, rows } = parseCsv(decodeMoveText(bytes, name), { allowQuotePadding: true })
  const columns = new Map(headers.map((header, index) => [header, index]))
  const periodColumns = headers.filter(h => months.includes(h))
  requireThat(dataHeaders.every(h => columns.has(h)) && periodColumns.length > 0, `${name}: expected Account, English month columns, Point-of-View and Data Load Cube Name`)
  for (const header of headers.filter(h => !dataHeaders.includes(h) && !months.includes(h))) {
   source.unmapped.push({ location: `${name}:${header}`, reason: 'Only monthly Period columns are imported' })
  }
  for (const [dimension, member] of fixedMembers) {
   source.unmapped.push({ location: `${name}:Point-of-View`, reason: `Fixed Oracle member ${dimension} = ${member} is retained in the original` })
  }
  source.unmapped.push({ location: `${name}:Data Load Cube Name`, reason: `Oracle cube ${cube} is retained in the original` })
  let missing = 0
  for (const row of rows) {
   const location = `${name}:${row.line}`
   requireThat(row.cells.length === headers.length, `${location}: the row does not match its headings`)
   const cell = (header: string) => row.cells[columns.get(header)!].trim()
   requireThat(cell('Data Load Cube Name') === cube, `${location}: expected data from Oracle cube ${cube}`)
   const povRows = parseCsvRows(cell('Point-of-View'), { allowQuotePadding: true })
   requireThat(povRows.length === 1 && povRows[0].cells.length === pov.length && povRows[0].cells.every(v => v.trim()),
    `${location}: Point-of-View does not match the configured dimension order or contains a blank member`)
   const values = new Map(pov.map((dimension, index) => [dimension, povRows[0].cells[index].trim()]))
   for (const [dimension, member] of fixedMembers) {
    requireThat(values.get(dimension) === member, `${location}: expected only the Oracle ${dimension} member ${member}`)
   }
   const account = text(cell('Account'), `${location}: account`)
   const entity = values.get('Entity')!, scenario = values.get('Scenario')!, version = values.get('Version')!, year = values.get('Year')!
   const fiscalStart = month(Object.hasOwn(fiscalYears, year) ? fiscalYears[year] : undefined, `${location}: start of Oracle fiscal year ${year}`)
   const fiscalStartIndex = Number(fiscalStart.slice(5)) - 1
   const versionId = JSON.stringify([scenario, version])
   let populated = false
   for (const header of periodColumns) {
    const amount = cell(header)
    if (!amount || /^#missing$/i.test(amount)) { missing++; continue }
    populated = true
    const pointer = `${location}:${header}`
    const { exact, normalized, rounded } = oracleAmount(amount, pointer)
    const period = addMonths(fiscalStart, (months.indexOf(header) - fiscalStartIndex + 12) % 12)
    const key = JSON.stringify([versionId, account, entity, period])
    const duplicate = seen.get(key)
    if (duplicate) {
     requireThat(duplicate.year === year && duplicate.exact === exact, `${pointer}: conflicts with Oracle cell ${duplicate.location}`)
     source.unmapped.push({ location: pointer, reason: `Repeated Oracle cell already read at ${duplicate.location}` })
     continue
    }
    seen.set(key, { exact, year, location: pointer })
    accounts.add(account)
    entities.add(entity)
    versions.set(versionId, `${scenario} · ${version}`)
    source.data.push({ version: versionId, level: entity, account, month: period, amount: normalized, location: pointer })
    if (rounded) source.unmapped.push({ location: pointer, reason: `Oracle amount ${amount} rounded to ${normalized}` })
    requireThat(source.data.length <= 5000, 'Split this Oracle export into smaller version bundles (at most 5,000 monthly cells)')
   }
   if (!populated) source.unmapped.push({ location, reason: 'The Oracle row has no monthly values to import' })
  }
  if (missing) source.unmapped.push({ location: name, reason: `${missing} blank or #MISSING monthly cells left empty` })
 }
 source.accounts = [...accounts].map(id => ({ id, name: id }))
 source.levels = [...entities].map(id => ({ id, name: id }))
 source.versions = [...versions].map(([id, name]) => ({ id, name }))
 return { source, csvHashes: [...new Set(parts.map(part => sha256(part.bytes)))].sort() }
}
