# Fernleaf Field Services

Fernleaf is a fictional Portland, Oregon landscaping and grounds-maintenance
company with 40 people. Commercial Grounds has 14, Residential Routes has 11,
Irrigation & Enhancements has nine, and six people cover the office and shop.
The planning workspace uses USD, a January fiscal year, and Pacific time
(`America/Los_Angeles`).

## See the adaptation

From a fresh local checkout or worktree, apply the example brand and then
follow [Run it locally](../../RUN-LOCALLY.md).

```sh
cp examples/fernleaf-field-services/branding.json src/branding.json
git apply examples/fernleaf-field-services/theme.patch
rer dev
```

The sign-in and owner setup frames use the Fernleaf name and forest green
(`#245b3b`). The app uses the same name and accent and welcomes the owner
with wording about crew work, equipment costs and seasonal cash. On **Set up
your plan**, select **Blank plan** and enter Fernleaf Field Services and the
workspace settings above. Use 2027-01 as the first plan month for this example.

## Set up the plan

1. In **Settings → Departments**, add Commercial Grounds, Residential Routes,
   and Irrigation & Enhancements. Add Office & Shop as a shared department if
   you also want to plan overhead. In **Planning lines**, create a revenue line
   named Grounds service revenue.
2. Create the **Service category** dimension with **Contract maintenance**,
   **Enhancement projects**, and **Storm response** as members. The crew owns
   the forecast, and the category lets finance compare work across crews.
3. In **Plan → Monthly budget inputs**, add two schedules on the Grounds
   service revenue line for Commercial Grounds. Tag January site maintenance
   as Contract maintenance at $12,500 and January storm cleanup as Storm
   response at $4,700. In **Dimension planning and reports**, select Service
   category and check that both amounts are listed. Type `storm` in **Search
   report members**, select **Storm response**, then download the dimension
   report. The workbook's `Cells` sheet contains the storm amounts in cents.

## Require an operations review

Before finance freezes the budget, Fernleaf wants its operations manager to
review crew staffing and equipment assumptions. Add each crew lead as a
contributor to their department. Give the operations manager department read
access through a group. In **Settings → People**, add the manager as a
contributor with **Group-managed access only**. Have them sign in, then add
them to the group with read access to all three departments. Configure
**Operations review** as the first step
in each of the three crew approval chains under **Budget cycle**. The manager
reviews submitted inputs and approves as a signed-in person. Finance then
freezes the budget. If the submitted plan includes individual pay, the owner
must grant the reviewer pay detail or choose an eligible reviewer.

The example uses Easel's existing dimensions, schedules, groups and approval
chains. It applies the edition's branding and theme files in the example
checkout, so a standard seed launch retains its own configuration.

## Run the local proof

Run the proof from the seed checkout once dependencies and Chromium are
available. It clones the checkout's committed HEAD into an isolated directory,
applies this brand, and exercises first-run setup, category entry, list,
search and an Excel download. It uses separate native sessions for the
Commercial Grounds crew lead, the operations manager and the finance owner
to verify the review gate.

```sh
mkdir -p .cache
TMPDIR="$PWD/.cache" node examples/fernleaf-field-services/prove.mjs
```

Use a working Chromium installation via `EASEL_CHROMIUM_PATH` if Playwright's
browser is unavailable. In containers that leave exited child processes
unreaped, run the proof with `docker-init -s -- node` in place of `node`.
