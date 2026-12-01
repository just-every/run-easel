# Brightpath Physio · finance handover

Brightpath's 30 practitioners work across Headingley (9), Horsforth (8),
Chapel Allerton (7) and Roundhay (6). Each clinic owns its budget. Finance
tracks self-pay and privately insured fees across all four. This local example
uses fictional, month-end fee postings from the clinic group's ledger
spreadsheet. It contains no patient or practitioner records.

## First installation

From this branch in a **fresh, dedicated checkout**, apply the brand before
setup. These commands are one-time installation steps.

```sh
cp examples/brightpath-physio/branding.json src/branding.json
git apply examples/brightpath-physio/theme.patch
rer install
rer setup --owner-email finance@brightpath.example --non-interactive
rer dev
```

On a Cloud container, prefix setup with `docker-init -s --` and run
`docker-init -s -- rer dev --foreground`. Keep that shell open and wait for RER_READY before opening the app or running the proof. See the
[local guide](../../RUN-LOCALLY.md) for the CLI path and exact Node/pnpm
pins. Use the private owner link on this computer. For a new demonstration,
run the following from the branded checkout in a second shell, with the
pinned Node on PATH and Playwright Chromium installed. For system Chromium
set `EASEL_CHROMIUM_PATH` to its executable.

```sh
node examples/brightpath-physio/prove.mjs seed
```

This confirms the local owner, creates the plan, imports November, enters a
December budget assumption and runs a Headingley review. It requires an empty
plan. On later starts run `rer dev` and use `check` in place of `seed` to verify
the saved figures. Append the port to either command if using a port other
than 8787.

## Finance desk

- **Plan settings.** Blank plan, GBP, April 2026 to March 2027, English (UK),
  DD/MM/YYYY and Europe/London. Settings holds the four clinic departments,
  the Treatment fees revenue line and the Funding route dimension.
- **Month end.** In Actuals → Upload actuals (CSV), select the ledger detail,
  separate debits and credits, UK dates, Department as the department column
  and Funding Route as the tracking option column. Account 4000 maps to
  Treatment fees. The exact `tracking-option` rules map SELF to Self-pay and
  PMI to Private insurance. Review the rows, values and signs before accepting.
  [November source](november-fees.csv)
- **Control totals.** Eight credits across four clinics give £101,800 revenue,
  a debit-positive net of −£101,800 and zero unmapped. This export contains
  only fee postings. In Plan → Dimension planning and reports, choose Funding
  route and tick Accepted actuals. November should show £61,080 Self-pay and
  £40,720 Private insurance. Search for `insur`, select Private insurance
  and download Excel. The November Cells rows sum to 4,072,000 pence.
- **Next month's plan.** In Plan → Monthly budget inputs, add an entered
  schedule, pick the clinic and Treatment fees, and choose Funding route
  before saving. With Accepted actuals clear, the Headingley December insured
  sessions budget is £13,200. Use the same filter and download to check it.
- **Sign-off.** The clinic leads are department contributors. The clinical
  director has group-managed read access across the four clinics and reviews
  capacity before finance freezes the budget. For the pilot, `rer dev --as sales`
  opens the Headingley lead and `rer dev --as engineering` opens the director.
  Use separate local browser sessions. Headingley's review is complete and the
  budget is still working. Finance requests the remaining three submissions
  from Budget cycle. For real staff, use their own active planning memberships.
- **Close down and back up.** Stop the server with `rer dev --stop`, then run
  `rer export --output exports/brightpath.rer`. Keep the private archive with
  this revision and the branding files. Restore into an empty installation of
  the same release with `rer import --input exports/brightpath.rer --yes`,
  then run setup to establish local identity and start dev.
