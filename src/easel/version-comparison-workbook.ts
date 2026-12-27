import { columnName } from './xlsx'
import type { Cell, Sheet } from './xlsx-write'
import type { Data } from './types'

export function versionComparisonSheet(view: Data): Sheet {
 const versions: Data[] = view.versions
 const rows: Cell[][] = [['Actual − version · minor units · differences are blank outside the horizon or across currencies. The working forecast already includes closed actuals.'],
  ['Line', 'Department', `Actual (${view.currency})`, ...versions.flatMap(v => [`${v.name} (${v.currency}) · revision ${v.revision}${v.kind === 'forecast' ? ' · working' : ''}`, `Difference: ${v.name}`])]]
 for (const v of view.rows) {
  const r = rows.length + 1
  rows.push([v.lineName, v.departmentName, v.actual, ...versions.flatMap((version, i) => {
   const value = v.comparisons.find((entry: Data) => entry.id === version.id)
   return [value.amount, value.variance === null ? null : { formula: `C${r}-${columnName(4 + i * 2)}${r}`, value: value.variance }]
  })])
 }
 return { name: 'Version comparison', rows }
}
