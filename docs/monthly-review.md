Each month, replace the plan with what actually happened, explain the differences, and publish the result.

## Close a month

First [move in that month's actuals](/docs/move-in). Then, on the **Review** tab, finance presses **Close Sep 2026**, named for whichever month is next. Easel keeps the forecast as it stood, then replaces the month's planned amounts with the accepted actuals.

## Explain the variances

Choose the **Review forecast** and **Month**. If a saved link points to an unavailable forecast or month, check the notice for the selection now shown. For retail calendars, check the inclusive dates. A month key such as `2027-09` identifies an accounting period that can extend into October.

**Variances** compares each line and department with two frozen amounts. **Δ budget** is actual minus the approved budget. **Δ kept** is actual minus the forecast kept just before this period closed. For an expense, a positive budget difference is unfavourable. A dash means no comparable amount was captured in this currency and period. The working forecast already includes closed actuals, so its zero difference says nothing about forecast accuracy.

Open a row to see:

- the arithmetic behind the budget and kept forecast, and any observed change to an expense between copies;
- the **Accepted rows** behind the actual: file, line, date, description, reference and amount;
- a possible timing match, labelled as a hypothesis. A match in amount or a change of plan cannot establish why a row was recorded on that date.

**Download variances (Excel)** keeps the detail you can see. On **Review basis**, check the dates and revisions. On **Accepted rows**, add the signed amounts for the line and department, including credits. On **Variances**, compare the subtotal with actual and check any difference for allocations. Money in the workbook is in minor units, so 1050 means 10.50. A shared pack carries source references and confirmed commentary, with less detail than this workbook.

The department, or finance, writes the explanation and presses **Save explanation**, then **Confirm explanation**.

## Move a one-off expense

On **Plan**, choose the working forecast. Under **Expenses**, choose **Edit** on the existing row, change **Start month** to the open period and press **Save expense**. For a retail calendar, check the dates under **Start month** before saving. **Add expense** creates another row.

Check the two periods on **Overview**. A closed period still shows its actuals. The approved budget, previously kept forecasts and published packs stay unchanged. To reverse the move, edit the same row again and restore its original start month.

Each period keeps a different forecast revision. If a one-off moves, it can appear in both pre-close copies. Adding those forecasts together can count the same assumption twice. Use a single frozen version for a multi-month plan total. The pack shows the working revision at publication. A later variance download for the same period can show a newer working revision.

## Publish the review pack

Finance presses **Start the Aug 2026 pack**, named for the month you chose, records decisions and actions with an owner and a due date, and presses **Publish pack**. A published pack keeps its numbers, explanations and decisions. Everyone, viewers included, can download it with **Download pack (HTML)** or **Download pack (CSV)**. It carries no individual pay detail. Finance marks actions done as they happen without changing the pack.

Later corrections can change Review while the published pack keeps its original figures. An older draft may ask for **Refresh pack** even if the amounts still agree. Check the supporting rows and revisions again because the draft now tracks which forecast was kept.

In the CSV, filter **section** to `variance` for one row per line and department. Amounts are in currency units. Subtract `budget` and `prior_forecast` separately from `actual` to reproduce `variance` and `forecast_variance`. The `line` and `version-comparison` sections present the same actuals again. The Sources table counts the entire accepted file, which can cover several months. Older packs may lack the kept revision or exact period dates.

## Department statements

After close, each active department contributor receives a statement for that department through the configured email provider. **Department statements** on Review shows captured actual/budget values, top variances, every supporting accepted row, current open tasks and explanations to confirm. Confirm explanations here or in Variances; download the scoped Excel statement from the same card. Email links require sign-in and current department access. Finance can inspect each department and retry pending email.

Mail status distinguishes provider acceptance, pending/refused mail, uncertain outcomes and local suppression. Acceptance does not establish mailbox delivery. Local development suppresses mail. An accepted or uncertain attempt is never blindly resent.

Finance can give a pack action a department when recording it, or assign an older published action using **Department for action**. That classification is separate metadata: it does not rewrite the published pack. Only explicitly tagged open actions appear in department statements. Unclassified actions stay in the company pack with a finance reminder; Easel never guesses their department from the owner's name.
