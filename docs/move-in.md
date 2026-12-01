Easel previews imports without saving anything. Accepted imports keep the original files and can be undone.

## Actuals from your general ledger

On the **Actuals** tab, under **Upload actuals (CSV)**, choose a general-ledger detail export: one row per posted line, with a heading row.

| Column | Needed | Notes |
|---|---|---|
| Date or Period | yes | Dates as DD/MM/YYYY, YYYY-MM-DD or MM/DD/YYYY, or a YYYY-MM period |
| Account code | yes | Mapped to a planning line, the cash balance, or excluded |
| Account name | no | Shown beside the code |
| Department | no | Mapped to an Easel department or "No department" |
| Class or tracking option | no | Choose the export heading under **Class column** or **Tracking option column**. Match the values to members with source dimension rules in Settings. |
| Debit and Credit, or Amount | yes | Separate columns, or one column with debits or credits positive |
| Description, Reference | no | Kept, and cited in variance explanations |

A GBP ledger can use `£1,234.56` or plain `1234.56`, with a decimal point.
Quote values that contain commas in the CSV. Parentheses indicate a negative
amount. The plan currency also applies to amounts without a symbol.

Press **Preview**. Easel shows how many rows it read, how many can be accepted and which are rejected, with their line numbers and why: a malformed date or amount, no account, an exact repeat of an earlier line, or a row already accepted in another import. Select each account and department mapping. These choices save the mapping rules immediately. If the preview lists unresolved source dimensions, use the CSV line and source value to fix the corresponding rule under Settings. Reopen the file after changing tabs, preview again, review any exclusions and press **Accept** for the expected number of rows.

**Reconciliation** then shows every month: imported net = mapped + excluded + cash + unmapped, and whether it balances. **Undo import** removes every row an import added, unless a closed month already uses it; then import a correcting file instead.

A file can hold up to 5,000 rows and 2 MB; split larger exports by month.

## SAP Analytics Cloud

In the SAP planning account model, open **Data Management → Export Model As File → Create New Schedule**. Export **Fact Data Only** to a local comma-separated CSV. Select booked monthly data for leaf P&L accounts, one company and one reporting currency. Include the version, account, month, amount and cost center fields. Use calendar months as `YYYYMM` or `YYYY-MM` within Easel's current plan horizon, and unformatted decimal amounts. Use one fact per version, account, cost center and month. [SAP model export instructions](https://help.sap.com/docs/SAP_ANALYTICS_CLOUD/00f68c2e08b941f081002fd3691d86a7/be55df472f9d4a31b94f5dda47300e81.html)

In Easel, select **SAP Analytics Cloud** under **Actuals → Move in an existing planning model**. Attach the CSVs and a buyer mapping based on `fixtures/sap-planning/manifest.json`. Set `options.currency` to the export currency. The default headings are `Version`, `Date`, `Account`, `SignedData` and `CostCenter`. Use `options.columns` to name different headings, such as `CostCenterID` for `department`, with the keys `version`, `date`, `account`, `amount`, `department`, `entity` and `currency`. If the export includes a company column, set `options.entity` to its member ID and use `options.columns.entity` for a model-specific heading. If the export omits that column, the company filter in SAP determines the file's scope. An unsegmented export uses `company` as its department ID. Map those department IDs under `mapping.levels` and account IDs under `mapping.accounts`.

SAP can store income accounts as negative credits even when their reports show positive revenue. List the SAP account IDs whose source signs need reversing for Easel under `options.reverseSignAccounts`, for example `["400100"]`. Easel keeps source signs by default and rounds each booked amount to the nearest cent, with ties away from zero. [SAP account sign conventions](https://help.sap.com/docs/SAP_ANALYTICS_CLOUD/18850a0e13944f53aa8a8b7c094ea29e/d0b2b83a5cdc4189a0646ab97da742b5.html)

Preview **Mapped export** against **Native**, then **Accept reviewed planning model** to create a working scenario for each SAP version. The preview lists converted amounts, blank amounts, repeated facts and extra columns. The journal retains the exact CSVs, including the original signs and precision, comments, and any other extra columns. Formulas, hierarchies and workforce positions are outside this fact-data import. Conflicting facts, mixed companies and incompatible currencies block acceptance. Use **Undo model import** to remove the import before reusing the same files. Each bundle can contain up to 5,000 rows and 6 MB of CSV files. A complete [SAP Data Export Service fact-data CSV](https://help.sap.com/docs/SAP_ANALYTICS_CLOUD/14cac91febef464dbb1efce20e3f1613/db13b8e75e7443a7a3332d177c9b3bdd.html) also works when its `nextLink` column is empty.

## Your Excel planning workbook

Under **Move in a planning workbook (.xlsx)**, choose a workbook with one sheet laid out as one row per line and department and one column per month, with headings `Line` and `Department`. Months can be headed `Jul-26`, `Jul 2026`, `2026-07` or an Excel date.

- Easel translates arithmetic, SUM, IF, references across sheets and months, and exact VLOOKUP and XLOOKUP formulas into a live model. Unsupported cells are listed with sheet, address and reason and retain their cached values. Supported formula totals and plan-cell caches must reconcile before import; recalculate the source workbook if they differ. In Plan, **Workbook drivers** changes numeric assumptions; the planning grid changes constant plan cells. Formula cells stay calculated from their sources.
- Rows that start with "Total" are skipped, because Easel calculates totals.
- Names that do not match an Easel line or department are matched in the preview.

Press **Import as a new scenario**. Each row becomes a monthly schedule that keeps its file, sheet, row and every month's cell address, such as `Budget!D7`. [Compare it](/docs/scenarios) with your budget, adopt it with **Use as …**, or press **Undo workbook import**. Undo keeps anything someone has edited since.

## Adaptive Planning, Planful, Anaplan, Runway and Pigment

On Actuals, **Move in an existing planning model** accepts original exports plus a buyer mapping JSON. Select the provider, all original files and the mapping, then choose **Preview planning model**. The preview writes nothing. It lists created departments, accounts, dimensions, members, versions and positions, unmapped attributes/formulas/access rules/custom columns, and every version/account/department/month reconciliation. Each source version becomes a separate working scenario. Original access rules never confer Easel permissions.

The mapping JSON contains `files` (original filename and export context), `options` (the exported table layout) and `mapping`. Mapping keys use source IDs: `levels` chooses an existing department ID, `"create"`, or `"exclude"`; `accounts` chooses an existing line ID or `{ "name": "Payroll", "type": "operating-expense", "payroll": true }`; `dimensions` and `members` choose existing IDs or `"create"`. Every referenced account and department must map. `personnelColumns` maps native position fields to the exact exported headings: holder/title, salary or hourly pay and expected hours, start/end, benefits, on-costs, bonus percentage and payment period, merit percentage and ISO date. `memberMap` optionally associates a source employee ID with an existing Easel member email for erasure; names never establish identity. Fixtures include complete mapping recipes, with synthetic source data.

- [Adaptive export shape and recipe](/docs/move-adaptive-format): original metadata XML, CSV inside completed data responses, personnel modeled-sheet rows and Excel sheet evidence.
- [Other provider export shapes and recipes](/docs/move-tabular-formats): Planful segments/MTD/custom personnel dimension, Anaplan lists/modules, Runway model/database blocks and Pigment flat views/lists.

Native positions calculate payroll. Their monthly payroll-account costs must equal the exported account totals to the cent, including the row's entered bonus, benefits and merit. Missing totals or differences block acceptance; Easel creates no balancing schedule. Native compensation uses the documented PEOPLE-004 planning conventions, so a source with different date, tax, rounding or component-account rules must be reconciled or explicitly remapped first. Unsupported modeled sheets remain listed; their account values still arrive through the data export. No connector account or provider API key is needed.

After checking the preview, **Accept reviewed planning model** commits only that fingerprint through the import journal. A changed mapping or target assumptions requires another preview. **Continue model import** resumes unfinished batches. **Undo model import** removes journal-owned records and preserves independent edits or references as visible conflicts. Original files and explicit personnel identity associations follow the existing erasure/export rules.

A viewer may post the same source bundle to `POST /api/easel/import/incumbent/preview` to read permitted aggregate headcount, payroll and account totals. The response omits personnel, salary fields, source diagnostics, mappings, fingerprints and originals. Finance with live Pay detail administers acceptance, continuation, status and undo through the same route with `commit`, `resume`, `status` or `undo`.

## Oracle Cloud EPM Planning

In Oracle Planning, open **Application → Overview → Actions → Export Data**. Choose **Local** and **Comma delimited**, then set **Account** on rows and **Period** on columns. Select leaf accounts and entities, English `Jan`–`Dec` members within Easel's plan, and one cube in the company's reporting currency. Use the default `#MISSING` label. Oracle downloads a ZIP with CSV parts such as `ExportedData_Account.1-1.csv`. [Oracle's Export Data walkthrough](https://docs.oracle.com/en/cloud/saas/planning-budgeting-cloud/planning-tutorial-loading-data/index.html#exporting_data)

In Easel, open **Actuals → Move in an existing planning model**, select **Oracle Cloud EPM Planning**, and attach the ZIP or its extracted CSVs. Save a mapping like the example below as a `.json` file and upload it under **Buyer mapping JSON**. Set the cube and reporting currency and list the dimensions in the CSV's `Point-of-View` order, using the order from the Oracle export settings. Set one `fixed` member for every additional dimension. Map each fiscal year to its first calendar month. For example, `"FY27": "2026-07"` covers July 2026 through June 2027.

```json
{
  "provider": "oracle-planning",
  "options": {
    "cube": "Plan1",
    "currency": "USD",
    "pov": ["HSP_View", "Year", "Scenario", "Version", "Entity", "Product"],
    "fixed": { "HSP_View": "BaseData", "Product": "P_000" },
    "fiscalYears": { "FY23": "2023-01" }
  },
  "mapping": {
    "levels": { "710": { "name": "CEO Office" } },
    "accounts": {
      "7110": { "name": "Office expenses", "type": "operating-expense" },
      "7003": "exclude"
    }
  }
}
```

Add every populated leaf account and entity to the mapping. Use a planning line or department ID to map to an existing record, or an object with a name to create one. Each new line needs type `revenue`, `cost-of-sales` or `operating-expense`. Amounts use Easel's natural sign, with positive revenue and positive expenses and negative credits or reversals. If the file includes parent totals such as `7003`, use `"exclude"` to avoid counting them twice. The preview lists each excluded amount.

Choose **Preview planning model**, review the reconciled values and diagnostics, then **Accept reviewed planning model**. Each Scenario and Version pair becomes a working scenario with monthly schedules and a source location for each value. Easel leaves blank and `#MISSING` cells empty and reports period totals, fixed dimensions, auxiliary files, repeated cells and any value rounded to cents. Conflicting values for the same source cell block acceptance. The export supplies calculated values, so Oracle formulas, access rules and individual workforce records need their own source. Payroll account totals can be brought in as aggregate schedules.

The kit accepts up to 40 CSV parts, 6 MB of expanded CSV and 5,000 monthly values per import. Split larger exports into independently mapped bundles. To reimport the same CSV with a different mapping, first use **Undo model import**. The accepted original ZIP or CSV files remain in the journal.
