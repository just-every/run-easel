# Juniper Legal

Juniper Legal is a fictional 25-lawyer Toronto employment-law firm. Its
management team budgets in Canadian dollars. Disputes and Advisory own their
fees, and Firm Operations owns shared costs. Finance needs to compare fees
by matter type and get the Disputes practice lead's review before approving
the firm budget. The example uses synthetic totals.

## Start a branded plan

Apply the example's brand and start dev from a fresh Easel checkout.

```sh
cp examples/juniper-legal/branding.json src/branding.json
rer dev
```

Follow [local setup](../../RUN-LOCALLY.md) if you need the CLI or the pinned
tools. Open the local owner sign-in link and finish owner setup if prompted.
The first plan page shows **Juniper Legal** and the practice's planning
introduction. The app uses juniper green for the active tab and focus ring.
Keep the example branding file here when submitting changes to the seed.

Use the settings below to create a **Blank plan**.

| Setting | Value |
| --- | --- |
| Company name | Juniper Legal |
| Reporting currency | CAD |
| Fiscal year starts in month | January |
| First plan month | January 2027 |
| Language and region | English (Canada) |
| Date display | YYYY-MM-DD |
| Company time zone | America/Toronto |

Under **Settings**, add the departments **Disputes**, **Advisory** and
**Firm Operations**, marking Firm Operations as a shared costs department.
Add **Professional fees** as a revenue planning line.

## Budget fees by matter type

1. In **Settings → Dimensions and account hierarchy**, add **Matter type**.
   Select it under **Manage dimension** and add **Wrongful dismissal**,
   **Workplace investigation** and **Advisory retainer** as root members.
2. In **Plan → Monthly budget inputs → Add an entered monthly schedule**,
   create the following schedules using the **Professional fees** line and
   the matching **Dimension: Matter type** member.

   | Monthly schedule name | Department | Matter type | Jan 2027 amount |
   | --- | --- | --- | --- |
   | Dismissal fees | Disputes | Wrongful dismissal | 42000 |
   | Investigation fees | Disputes | Workplace investigation | 18500 |
   | Retainer fees | Advisory | Advisory retainer | 24500 |

3. In **Plan → Planning grid**, find the three schedules and their matter
   type labels. In **Dimension planning and reports**, set **Report dimension**
   to **Matter type**. Type `investigation` into **Search report members**,
   and select **Workplace investigation** from **Report member**. January
   should show **CAD 18,500.00** for that member.
4. Download **Download dimension report Excel** with that selection. In the
   **Matter type** tab, the January investigation total is **1850000** in
   CAD cents. The **Cells** sheet has only the investigation fee data.

## Require practice lead review before finance approval

1. In **Settings → People**, add a Disputes budget preparer and practice lead
   as **Contributors** for **Disputes**. To test locally, use
   `sales@dev.localhost` for the preparer and `engineering@dev.localhost` for
   the lead. Open `rer dev --as sales` and `rer dev --as engineering` sign-in
   links in separate browser sessions before configuring the chain. Opening
   each link activates the local sign-in account.
2. As finance, open **Budget cycle → Department approval chains**, expand
   **Configure Disputes approval chain** and name step 1 **Practice lead
   review**. Select the lead under **Step 1 people** and choose
   **Save Disputes chain**.
3. As finance, select **Disputes** under **Departments**, then choose
   **Request submissions**. As the preparer, open **Budget cycle** and select
   **Submit Disputes**. Reload the finance session to see the pending practice
   lead review. Trying to approve and freeze identifies that pending step.
4. As the lead, review the Disputes inputs, then choose **Approve Disputes:
   Practice lead review**. Reload the finance session and choose **Approve
   and freeze revision …** for the reviewed budget.

See [Adapt Easel](../../ADAPTING.md) for how the same settings apply to other
businesses.
