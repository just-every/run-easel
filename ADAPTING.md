# Adapt Easel for your business

Start from a fresh checkout and run the [local setup](RUN-LOCALLY.md).
Open the private owner sign-in link on the same computer. Finish owner setup,
then choose **Blank plan** to enter your own reporting currency, calendar,
language and time zone. The company name here labels the plan. App branding
comes from the checkout.

## Brand the app

Set these values in `src/branding.json` in your own checkout:

| Field | Where it appears |
| --- | --- |
| `name` | Sign-in, the app wordmark and app browser title. |
| `primaryColor` | The app accent, active navigation tab and focus ring. Use a six-digit hex colour such as `#1d5947`. |
| `planIntro` | Optional wording shown when finance creates its first plan. |

For a fresh install, edit the file before the first `rer dev`. In an
existing installation, stop dev and restart after editing. If you rerun
`rer setup`, pass the new name and colour as `APP_NAME` and `PRIMARY_COLOR`
in a [private answers file](RUN-LOCALLY.md#sign-in-and-finish-setup). The
installer reuses previously saved answers when those fields are omitted.
Setup saves the supplied name and colour to the branding file and preserves
the introduction. Existing plan data stays with the checkout. The catalogue
site and the installed Lobby identify Easel as the underlying seed.
Keep the branding file with your adapted source. The installation archive
carries planning records, including company settings, dimensions and approval
history. Restore it from the same adapted release to retain the app branding.

## Add a reporting category

Use a **dimension** for a category that crosses departments or planning
lines. Finance defines the dimension and its members under **Settings →
Dimensions and account hierarchy**. On **Plan**, tag a monthly schedule as you
create it, or choose **Dimensions for new inputs** before adding a driver,
position or expense. Use the planning grid to list tagged rows.

In **Plan → Dimension planning and reports**, choose the dimension, type
part of a name in **Search report members**, then select the matching
**Report member**. Editing the search keeps the current selection until you
choose a different member or **All members**. The selection scopes the amounts on screen and in
**Download dimension report Excel**. The workbook names the dimension and
members and includes the underlying filtered cells. For a round trip, use
the [installation archive](docs/backup-and-restore.md). The dimension report
workbook is for analysis. It contains filtered totals and cells in minor
units and omits editable schedules, dimension definitions and approval history.

For a signed-in agent, `dimension` and `dimension-member` create the
definitions. Include `dimensions: { [dimensionId]: memberId }` when creating
a supported input. Read its IDs from `GET /api/easel/state`. Pass `dimension`
and optionally `member` to both `GET /api/easel/dimension-report/<scenario>`
and its `/document.xlsx` endpoint. See [API access](API.md).

## Change a budget review workflow

Configure the department's chain in **Budget cycle → Department approval
chains** before asking for its first submission. The reviewer needs an
active sign-in account and access to all sources in the submission. If the
department submitted positions, the reviewer also needs the owner's **Pay
detail** grant. Each review step gates finance's final approval of the exact
budget revision. Use the [budget cycle guide](docs/budget-cycle.md#require-a-department-review)
for the review sequence.

The [Juniper Legal example](examples/juniper-legal/README.md) uses all three
configuration points in one local installation. Keep business fixtures and
setup instructions under `examples/<business-slug>/` when contributing an
example to the seed.
