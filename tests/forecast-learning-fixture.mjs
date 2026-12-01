import assert from 'node:assert/strict'

export const months = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, '0')}`)
export const csv = (month, rows) => ({ filename: `gl-${month}.csv`, csv: `Date,Account,Department,Amount\n${rows.map(([account, amount]) => `${month}-28,${account},Sales,${amount}`).join('\n')}\n`, columns: { date: 'Date', account: 'Account', department: 'Department', amount: 'Amount' }, dateFormat: 'YYYY-MM-DD', amountMode: 'debit-positive' })

export async function closeMonths(h, forecast, count, rowsFor) {
 for (const month of months.slice(0, count)) {
  const body = csv(month, rowsFor(month).filter(([, amount]) => Number(amount) !== 0)), preview = await h.kit('actuals', 'preview', body)
  await h.kit('actuals', 'commit', { ...body, fingerprint: preview.fingerprint })
  await h.command('close-month', { scenario: forecast.id, month })
 }
}

export function churnBillingHistory() {
 const timestamp = date => Date.parse(`${date}T00:00:00Z`) / 1000
 const subscriptions = new Map(), invoices = [], lines = new Map()
 const invoice = (customer, subscription, month, next, cents, ends) => {
  const id = `invoice-${customer}-${subscription}-${month}`
  if (!subscriptions.has(subscription)) subscriptions.set(subscription, {
   id: subscription, customer, currency: 'usd', created: timestamp(`${month}-01`),
   status: ends ? 'canceled' : 'active', ended_at: ends ? timestamp(ends) : null,
  })
  invoices.push({ id, customer, currency: 'usd', created: timestamp(`${month}-01`), status: 'open', total_excluding_tax: cents, total: cents, amount_paid: 0 })
  lines.set(id, [{ id: `line-${id}`, currency: 'usd', amount: cents, subscription, period: { start: timestamp(`${month}-01`), end: timestamp(`${next}-01`) }, price: { id: 'monthly' } }])
 }
 for (const [i, month] of months.slice(0, 8).entries()) {
  const next = months[i + 1]
  // Eight customers stay while two leave and are replaced each month.
  for (let n = 1; n <= 8; n++) invoice(`kept-${n}`, `subscription-kept-${n}`, month, next, n === 1 && i < 2 ? 6000 : 10000)
  // One retained customer drops an add-on in March. Losing a subscription is not losing that customer.
  if (i < 2) invoice('kept-1', 'add-on', month, next, 4000, '2026-03-01')
  for (let n = 1; n <= 2; n++) invoice(`replacement-${i}-${n}`, `subscription-${i}-${n}`, month, next, 10000, `${next}-01`)
 }
 return async request => {
  const url = new URL(request.url)
  assert.equal(url.origin, 'https://api.stripe.com')
  const list = data => Response.json({ data, has_more: false })
  const cutoff = Number(url.searchParams.get('created[lt]'))
  if (url.pathname === '/v1/subscriptions') return list([...subscriptions.values()].filter(s => s.created < cutoff))
  if (url.pathname === '/v1/invoices') return list(cutoff ? invoices.filter(i => i.created < cutoff) : invoices.slice(0, 1))
  if (url.pathname === '/v1/credit_notes') return list([])
  if (url.pathname === '/v1/prices/monthly') return Response.json({ id: 'monthly', type: 'recurring', currency: 'usd', recurring: { usage_type: 'licensed', interval: 'month', interval_count: 1 } })
  const id = url.pathname.split('/')[3]
  if (url.pathname.endsWith('/lines') && lines.has(id)) return list(lines.get(id))
  assert.fail(`Unexpected Stripe read ${url.pathname}`)
 }
}

export const churnExplanations = Object.fromEntries(months.map(month => [month, 'Ledger includes $300 from an unrelated subscription driver.']))

export async function prepareChurnForecast(h) {
 await h.command('workspace', { name: 'Subscription Co', currency: 'USD', fiscalYearStart: 1, planStart: '2026-01' })
 const department = await h.command('department', { name: 'Sales' })
 const line = await h.command('line', { name: 'Subscription revenue', type: 'revenue' })
 await h.command('account-map', { account: '400', target: line.id })
 await h.command('department-map', { source: 'Sales', department: department.id })
 const budget = (await h.get('/api/easel/state')).scenarios[0]
 const driver = { kind: 'customers', department: department.id, line: line.id, start: '2026-01', startCustomers: '10', newPerMonth: '2', arpa: '100', churnPercent: '0' }
 const reviewed = await h.command('revenue', { ...driver, scenario: budget.id, name: 'Subscriptions' })
 const other = await h.command('revenue', { ...driver, scenario: budget.id, name: 'Unreviewed subscribers', startCustomers: '1', newPerMonth: '0', arpa: '300', churnPercent: '5' })
 const { forecast } = await h.command('approve-budget', { scenario: budget.id, revision: (await h.get(`/api/easel/scenario/${budget.id}`)).scenario.revision })
 await closeMonths(h, forecast, 8, () => [['400', '-1300.00']])
 return { forecast, reviewed, other, line, department }
}
