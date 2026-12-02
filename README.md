# Easel

Easel is MIT financial planning for one company: a twelve-month plan, a locked budget, a downside scenario and a monthly actual-versus-plan review.
Source: [just-every/run-easel](https://github.com/just-every/run-easel). The site is at https://run-easel.com.

## Run it locally

Start with one line, as on [Run Easel](https://run-easel.com/run) and the [getting-started guide](https://run-easel.com/docs/getting-started):

```sh
curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-easel
```

macOS, Linux or Windows with WSL2. git is required; rer brings Node and pnpm.

Already have Node 22 or later? Use this alternative:

```sh
npx -y @runeditrun/rer dev just-every/run-easel
```

If you already cloned the repository, run `rer dev` from the checkout root. It installs dependencies and prepares a local owner on the first launch. If `rer` is missing, run `npx -y @runeditrun/rer cli install` and then `$HOME/.local/bin/rer dev`. See [local launch troubleshooting](RUN-LOCALLY.md#when-automatic-tool-downloads-fail) if the pinned tools cannot be downloaded.

To choose the owner mailbox yourself before the first start, use the installed command:

```sh
rer install just-every/run-easel
cd ./run-easel
rer setup --owner-email you@example.com
rer dev
```

Open the private `RER_OPEN` URL on this computer to sign in as the owner (finance). On a fresh installation, confirm the owner on `/setup`, then choose a blank plan or starter model on `/app`. Keep `RER_OPEN` out of shared logs and reports. `dev --as sales`, `--as engineering`, `--as board` or `--as finance` start as a dev persona instead. Local dev and demo use one-click sign-in and silently suppress mail. Stop with `rer dev --stop`, or Ctrl-C if running in the foreground. No email leaves the computer and no provider account is needed.

```sh
rer verify                       # build, typecheck, flow tests, emitted Worker checks
rer export --output exports/installation.rer
rer import --input exports/installation.rer --yes   # into an empty installation
rer reset --yes                  # removes local data and settings
rer deploy --dry-run             # builds and validates; deploys nothing
rer describe                     # every command, flag and effect
```

A pre-upgrade export restores only with the release that made it. Keep a private export and that release before upgrading. To recover, restore into an empty installation of that release, upgrade that installation in place with `rer install` and `rer setup`, then export again with the upgraded release. Do not import a pre-upgrade export directly into a newer release.

Pins: Node 22.20.0, pnpm 10.12.4. `RUN-LOCALLY.md` and `SEED-COMMAND-CONTRACT.md` describe every flag; `OPERATIONS.md` the effects.

### Start with company information

Run `rer setup --answers answers.json` with `OWNER_EMAIL` and a `company` object,
then `rer dev`. Include the company name, time zone, locale, currency, and any
known offers as objects with a `name`. Easel also takes `company.departments`
as objects with a `name` and `company.planStart` as the first fiscal month in
`YYYY-MM`. Use a checkout-relative path for the answers file.

Setup creates a working budget with the company’s revenue lines, departments,
operating expenses and payroll lines. Without offers or departments, the first
lines and departments are Revenue and Operations. Without a first fiscal month,
the budget begins in January of the current year in the company’s time zone.
Supply the fiscal month when known. While the initial budget is untouched,
finance can correct the start month in Settings or change the accounting
calendar through the [workspace command](API.md). Easel uses US, UK and
Australian English date conventions, with US English as the default for other regions. Repeated names receive numeric suffixes so each
supplied offer and department has its own record.

The public lobby identifies the private workspace and offers staff sign-in.
The owner opens the working budget after signing in. Finance can add
department access under Settings → People and supply opening cash, planning
assumptions and reconciled actuals through the normal planning and import
flows. Offer prices and company directory entries do not become forecasts or
access grants. The first budget and its setup activity are created together on
an empty installation. Running setup again preserves the existing plan. Restore a backup into a fresh
installation before running setup with company answers.

## Adapt Easel to your business

Use the [adaptation guide](ADAPTING.md) to set the installation brand, add categories to your plan, and route department submissions through your reviewers. The [Fernleaf Field Services example](examples/fernleaf-field-services/README.md) applies all three to a Portland landscaping company. The [Brightpath Physio runbook](examples/brightpath-physio/RUNBOOK.md) takes a four-clinic group from a sterling ledger export through reconciliation, clinic review and a filtered Excel download.

## What Easel is

Easel is owned financial planning for one company: an agreed next twelve months of revenue, expenses, hiring and cash, a locked budget, a downside scenario and a traceable monthly actual-versus-plan review. Posted accounting stays in your accounting system; Easel keeps the assumptions, alternatives, approvals and the decision record. It is MIT source you run yourself.

What a person can do in phase 1:

- **Set up** the company, reporting currency (USD by default), fiscal year, departments (including a shared one), planning lines and people as finance, contributor (per department) or viewer.
- **Move in actuals** from a general-ledger CSV: preview months, signs, repeats and malformed rows, map accounts and departments, accept through a journal, reconcile every month, undo an import.
- **Move in an Excel planning workbook** (.xlsx) as its own scenario. Supported formulas become live calculations; unsupported formulas retain their cached values and are listed in the preview. Every cell keeps its source address and formula. Compare the scenario, adopt it into the budget or undo it.
- **Plan** revenue (volume × rate, or customers with churn and ramped sales hires), positions with your own on-cost assumption, recurring and one-off expenses, shared-cost allocation and opening cash with collection and payment timing. Every number shows its arithmetic.
- **Run the budget cycle**: request department submissions, let contributors revise, comment and submit only their own department, return or approve; approval freezes exactly what was approved and by whom.
- **Branch and compare** scenarios, and work through **proposals** bound to a plan's exact revision that finance promotes or declines.
- **Close months** with actuals while keeping the prior forecast, see variances with the rows behind them, confirm explanations, and **publish a review pack** with decisions and actions, downloadable as HTML or CSV.
- **Export and restore** the complete installation.

The owner guides live in `docs/` and are published with the run site at run-easel.com/docs (`rer build --site` writes the site to `dist/site`). `CONTRACT.md` lists the guarantees (EASEL-001 to EASEL-017), `ACCEPTANCE.md` the proof, `IMPORTING.md` the move-in kits, `API.md` the HTTP surface agents use, and `AGENTS.md` how to change Easel.

Easel does not post journals, calculate payroll, tax or statutory statements, consolidate entities or convert currencies. Workbook formula translation supports arithmetic, SUM, IF, cell references and exact lookups; see `IMPORTING.md` for its limits. Forecast tax and on-cost assumptions are your inputs, labelled as such.

## Licence

MIT; see `LICENSE`. IBM Plex Sans is under the SIL Open Font License 1.1 (`public/fonts/ibm-plex-sans/LICENSE.txt`).
