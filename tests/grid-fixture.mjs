import { acceptHistory, historyFile } from './history-fixture.mjs'

export async function emptyGridFixture(command, get) {
 await command('workspace', { name: 'Ridgeline Studio', currency: 'USD', fiscalYearStart: 1, planStart: '2025-01' })
 const department = await command('department', { name: 'Sales and marketing' })
 const other = await command('department', { name: 'Service delivery' })
 const scenario = (await get('state')).scenarios.find(s => s.kind === 'budget').id
 const months = Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, '0')}`)
 const line = await command('line', { name: 'Campaigns', type: 'operating-expense' })
 const dimension = await command('dimension', { name: 'Region' })
 const root = await command('dimension-member', { dimension: dimension.id, name: 'Domestic' })
 const region = await command('dimension-member', { dimension: dimension.id, name: 'East', parent: root.id })
 await command('member', { email: 'sales@dev.localhost', name: 'Sam Sales', role: 'contributor', departments: [department.id] })
 await command('request-submissions', { scenario, departments: [department.id, other.id] })
 return { scenario, department, other, months, line, dimension, region }
}

export async function gridFixture(command, kit, base) {
 const { scenario, department, months, line: campaignLine, dimension, region } = base
 const rows = []
 for (const [i, name] of ['Software subscriptions', 'Travel and events', 'Campaigns'].entries()) {
  const line = name === campaignLine.name ? campaignLine : await command('line', { name, type: 'operating-expense' })
  rows.push(await command('schedule', { scenario, name, department: department.id, line: line.id, dimensions: { [dimension.id]: region.id }, values: Object.fromEntries(months.map(m => [m, '0'])) }))
  await command('account-map', { account: String(500 + i), target: line.id })
 }
 const driver = await command('line', { name: 'Sales capacity', type: 'revenue' })
 await command('revenue', { scenario, name: 'Ramped sales', kind: 'volume', department: department.id, line: driver.id, start: months[0], startVolume: '12', rate: '125', growthPercent: '2' })
 await command('department-map', { source: 'Sales', department: department.id })
 await acceptHistory(kit, historyFile('prior-year-spend.csv', rows.flatMap((_, r) => months.map((m, i) => `2024${m.slice(4)}-15,${500 + r},Sales,${i + 1},Prior spend`))))
 return { ...base, rows: rows.sort((a, b) => a.name.localeCompare(b.name)), driver }
}
