const targetsPath = '/api/easel/excel/write-targets'

export function setupWriteBack(document, fetcher) {
 const node = name => document.getElementById(`excel-write-${name}`)
 const panel = document.getElementById('excel-write')
 const form = node('form'), fields = form.querySelector('fieldset'), load = node('load')
 const budget = node('budget'), input = node('input'), month = node('month'), amount = node('amount')
 const preview = node('preview'), review = node('review'), confirm = node('confirm')
 const status = node('status'), error = node('error'), currency = node('currency')
 let selection, reviewed

 const options = (select, placeholder, choices = []) => {
  const option = (value, label) => Object.assign(document.createElement('option'), { value, textContent: label })
  select.replaceChildren(option('', placeholder), ...choices.map(([value, label]) => option(value, label)))
 }
 const clearReview = () => { reviewed = undefined; review.hidden = true }
 const chooseMonth = () => {
  clearReview()
  amount.value = ''
  preview.disabled = amount.disabled = !month.value
 }
 const chooseInput = () => {
  const row = selection?.inputs.find(row => row.id === input.value)
  options(month, 'Choose a month', row?.months.map(({ month }) => [month, month]))
  month.disabled = !row
  chooseMonth()
 }
 const clearInputs = () => {
  selection = undefined
  options(input, 'Choose an input')
  input.disabled = true
  currency.textContent = ''
  chooseInput()
 }
 const request = async (path, init) => {
  const response = await fetcher(path, { credentials: 'same-origin', cache: 'no-store', ...init })
  const result = await response.json().catch(() => null)
  if (response.status === 202) throw new Error('This budget is recalculating. Reload budget inputs when it is ready.')
  if (!response.ok || !result) throw new Error(result?.error ?? 'Unable to reach Easel. Sign in and reload budget inputs.')
  return result
 }
 const run = async action => {
  load.disabled = fields.disabled = true
  error.textContent = ''
  try { await action() }
  catch (err) { error.textContent = err.message }
  finally { load.disabled = fields.disabled = false }
 }
 const loadInputs = async () => {
  clearInputs()
  if (!budget.value) return
  selection = await request(`${targetsPath}?${new URLSearchParams({ scenario: budget.value })}`)
  options(input, 'Choose an input', selection.inputs.map(row => [row.id, row.label]))
  currency.textContent = `(${selection.currency})`
  input.disabled = !selection.inputs.length
  if (input.disabled && !status.textContent) status.textContent = 'No budget inputs are available to edit for this budget.'
 }

 load.addEventListener('click', () => run(async () => {
  const previousBudget = budget.value
  clearInputs()
  status.textContent = ''
  form.hidden = true
  const { budgets } = await request(targetsPath)
  if (!budgets.length) { status.textContent = 'No working budgets are available.'; return }
  options(budget, 'Choose a budget', budgets.map(item => [item.id, item.name]))
  if (budgets.some(item => item.id === previousBudget)) budget.value = previousBudget
  else if (budgets.length === 1) budget.value = budgets[0].id
  form.hidden = false
  load.textContent = 'Reload budget inputs'
  await loadInputs()
 }))
 budget.addEventListener('change', () => run(async () => { status.textContent = ''; await loadInputs() }))
 input.addEventListener('change', chooseInput)
 month.addEventListener('change', chooseMonth)
 amount.addEventListener('input', clearReview)

 form.addEventListener('submit', event => {
  event.preventDefault()
  const row = selection?.inputs.find(row => row.id === input.value)
  const cell = row?.months.find(cell => cell.month === month.value)
  if (!cell) return
  const { id, name, revision } = selection.budget
  const value = amount.value
  const current = cell.amount ?? 'blank'
  reviewed = { scenario: id, revision, schedule: row.id, month: cell.month, value, expectedMode: row.mode, expectedCurrency: selection.currency }
  const outcome = row.mode === 'entry' ? 'Save directly to the budget.' : 'Submit a proposal for finance review.'
  status.textContent = error.textContent = ''
  node('summary').textContent = `${name} (revision ${revision}). ${row.label}, ${cell.month}. Current amount ${current}. New amount ${value} ${selection.currency}. ${outcome}`
  review.hidden = false
  confirm.focus()
 })
 confirm.addEventListener('click', () => {
  if (!reviewed || fields.disabled) return
  const change = reviewed
  return run(async () => {
   clearInputs()
   const result = await request('/api/easel/command/excel-write', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change),
   })
   status.textContent = result.mode === 'entry'
    ? `Budget input saved at revision ${result.scenario.revision}.`
    : `Proposal submitted for finance review against budget revision ${result.targetRevision}.`
   await loadInputs()
  })
 })
 panel.hidden = false
}
