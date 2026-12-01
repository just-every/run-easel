# Adapt Easel to your business

Start in a dedicated checkout or worktree with its own local database. Follow
[Run it locally](RUN-LOCALLY.md) through the owner confirmation at `/setup`.
The app then opens **Set up your plan**. Choose a blank plan or one of the
editable starting models. **Settings → Plan** holds the planning workspace's
name, fiscal year and time zone. The workspace name is separate from the
installation wordmark, and the time zone sets local calendar and notification
times.

## Brand the installation

- In [src/branding.json](src/branding.json), set `name` and `primaryColor`
  (a six-digit hex colour). Add the optional `planIntro` for a plain-text
  welcome on **Set up your plan**. The name appears on sign-in, owner setup, the installed lobby's
  browser title and lobby wordmark, and the app title and wordmark. The primary colour sets the
  active app tab for a custom brand.
- In [public/rer-theme.css](public/rer-theme.css), set `--rer-focus` and the
  `--rer-accent` / `--rer-accent-text` pair for the lobby, sign-in and owner setup.
  Keep the declaration in the installer's literal `--rer-*` theme format.
  Choose readable colours with at least 4.5:1 contrast for accent text and 3:1
  for focus against the page. The shared lobby credits the Easel seed and the
  public run site and integration names use the Easel product name.
- The [setup manifest](rer-setup.json) also accepts `APP_NAME` and
  `PRIMARY_COLOR` in a private `rer setup --answers` file. Setup writes those two
  values back to `src/branding.json` and preserves the welcome text. Review that
  file after setup if you passed different answers. Restart dev after changing
  the brand. Open the private owner link in a fresh browser to check `/setup`
  and `/app`, then visit `/signin` in the same browser. The owner link admits
  that browser to local sign-in.

Stage the intended branding and theme changes and regenerate the
[source lock](AGENTS.md#contract-projections-and-source-integrity) before
running the seed checks on your adaptation.

## Classify and export plan inputs

Use a department for **who owns the budget** and a dimension for **what kind
of work a line covers**. A dimension can span departments and has its own
list of members.

1. Under **Settings → Dimensions and account hierarchy**, add a dimension.
   With it selected under **Manage dimension**, save each member with
   **Existing member to change** set to **New member**. A parent is optional.
2. In a working scenario under **Plan**, select a member when adding an
   entered monthly schedule. For revenue drivers, positions and expenses,
   first pick **Dimensions for new inputs → Use these input dimensions**, then
   save the input. Existing records can be assigned in **Dimension planning and
   reports → Save input dimensions**. Untagged amounts appear as **Unassigned**.
3. In **Dimension planning and reports**, choose **Report dimension** to list
  its rollups. Type part of a label in **Search report members** to narrow the
  selector, then choose the matching **Report member**. **Download dimension
  report Excel** uses the same scenario, dimension and member. The member sheet
  has the rollups and the `Cells` sheet contains the source amounts in minor
  currency units.

To keep an incumbent ledger category alongside new plan inputs, map the CSV
source column under Actuals and its member values under Settings. The
[CSV mapping guide](IMPORTING.md#actuals-general-ledger-detail-csv) explains
the two selections. The [Brightpath runbook](examples/brightpath-physio/RUNBOOK.md)
has a sample export with independent reconciliation and workbook totals.

Agents working through the authenticated HTTP API can use the
[dimensions commands and report endpoints](API.md#custom-dimensions-and-account-hierarchies).

## Add a department review step

1. Set up crew leads as department contributors in **Settings → People**.
   The reviewer needs live read access to the department and any dimension
   and pay detail in its submitted inputs. **Settings → Groups** can grant
   department read access to an active planning member. Have the reviewer
   sign in once before adding them to a group. The native sign-in activates their local operator. A group-managed reviewer can do this before they can open a department. An approval chain grants
   review authority for its named step.
2. In **Budget cycle → Department approval chains**, open **Configure
   [department] approval chain**. Name the step, select a person or group, and
   save. Repeat for each department that needs the workflow.
3. Request submissions as finance. Have the lead submit and check that
   the budget stays in review until the designated reviewer approves. Finance
   then approves and freezes the budget. The chain version is captured on
   submission. For work already in flight, use the explicit restart control
   to move it to a new version.

Use the [approval chain API](API.md#department-approval-chains-cycle-007) for the exact
command fields and review states. The [Fernleaf example](examples/fernleaf-field-services/README.md)
includes a three-crew setup and a local proof.
