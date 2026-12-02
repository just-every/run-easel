import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import ExcelJS from 'exceljs'

// Expected amounts and source locations for five distinct source rows. Zero
// and missing stay distinct, including when a source label occurs twice.
export const livePlanSample = [
 { name: 'Abonnements – Équipe Nord', line: 'Abonnements – Équipe Nord', file: 'Operating plan-Revenue.csv', row: 2, january: 1300000, february: 1302113, march: 1304226 },
 { name: 'Installation, série "Éclat"', line: 'Installation, série "Éclat"', file: 'Operating plan-Revenue.csv', row: 3, january: 1373059, february: 1375172, march: 1377285 },
 { name: 'Field Services', line: 'Field Services [Revenue, row 6]', file: 'Operating plan-Revenue.csv', row: 6, january: 1592236, february: 1594349, march: 1596462 },
 { name: 'Pilote été – Zoë', line: 'Pilote été – Zoë', file: 'Operating plan-Revenue.csv', row: 11, january: undefined, february: undefined, march: 0 },
 { name: 'Accessibility audit refund', line: 'Accessibility audit refund', file: 'Operating plan-Expenses.csv', row: 17, january: 0, february: -109667, march: 0 },
]

export async function proveLivePlan(scenarios, get, expectedCells) {
 const views = await Promise.all(scenarios.map(id => get(`/api/easel/scenario/${id}`)))
 assert.equal(views.flatMap(view => view.inputs.schedule).length, 102)
 assert.equal(views.flatMap(view => view.inputs.schedule).flatMap(row => Object.values(row.values)).length, 1220)
 // Read the section originals independently of the Worker's CSV reader and
 // receipt. Match every schedule to its physical row, including booked zeroes.
 const directory = new URL('../fixtures/liveplan/', import.meta.url)
 const manifest = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8'))
 for (const file of manifest.files) {
  const sheet = await new ExcelJS.Workbook().csv.readFile(fileURLToPath(new URL(file.name, directory)), { map: value => value })
  const section = sheet.getCell(1, 1).text
  const view = views.find(view => view.scenario.name === file.version)
  const schedules = view.inputs.schedule.filter(row => row.provenance?.sourceFile === file.name)
  if (section === 'Personnel') {
   assert.equal(schedules.length, 0)
   continue
  }
  assert.equal(schedules.length, sheet.rowCount - 2)
  for (let line = 2; line < sheet.rowCount; line++) {
   const prefix = `${file.name}:${line}:`
   const schedule = schedules.find(row => row.provenance.locations[0].startsWith(prefix))
   assert.equal(schedule?.name, sheet.getCell(line, 1).text, prefix)
   for (let column = 2; column <= sheet.columnCount; column++) {
    const month = '2027-' + String(column - 1).padStart(2, '0')
    const raw = sheet.getCell(line, column).text
    assert.equal(schedule.values[month], raw === '' ? undefined : Math.round(Number(raw) * 100), prefix + month)
    assert.equal(schedule.provenance.periodLocations[month], raw === '' ? undefined : prefix + sheet.getCell(1, column).text)
   }
  }
 }
 const actualCells = new Map(views.flatMap(view => view.calculation.cells.map(row => [
  JSON.stringify([view.scenario.id, row.line, row.department, row.month]), row.amount,
 ])))
 for (const row of expectedCells) {
  assert.equal(actualCells.get(JSON.stringify([row.scenario, row.line, row.department, row.month])) ?? 0, row.exported, row.month)
 }
 assert.deepEqual(Object.fromEntries(['Revenue', 'Expenses', 'Direct Costs'].map(section => [section, views.flatMap(view => view.inputs.schedule).filter(row => row.provenance.locations[0].includes(`-${section}.csv:`)).length])), { Revenue: 42, Expenses: 36, 'Direct Costs': 24 })
 const operatingPlan = views.find(view => view.scenario.name === 'Operating plan')
 const { inputs, lines, departments } = operatingPlan
 for (const sample of livePlanSample) {
  const line = lines.find(line => line.name === sample.line)
  assert.ok(line, sample.line)
  const row = inputs.schedule.find(row => row.line === line.id && row.name === sample.name)
  assert.ok(row, sample.name)
  assert.equal(departments.find(dept => dept.id === row.department).name, 'LivePlan forecast')
  assert.equal(line.type, /Expenses/.test(sample.file) ? 'operating-expense' : 'revenue')
  for (const [month, label, amount] of [['2027-01', 'Jan', sample.january], ['2027-02', 'Feb', sample.february], ['2027-03', 'Mar', sample.march]]) {
   assert.equal(row.values[month], amount, `${sample.name} ${month}`)
   assert.equal(row.provenance.periodLocations[month], amount === undefined ? undefined : `${sample.file}:${sample.row}:${label} '27`)
  }
 }
 const long = inputs.schedule.find(s => s.name.startsWith('Multi-year support'))
 assert.ok(long.name.length > 200)
 assert.equal(inputs.schedule.filter(s => s.name === 'Field Services').length, 2)
 assert.ok(inputs.schedule.some(s => s.name.endsWith('https://example.com/forecast-context')))
 return operatingPlan
}
