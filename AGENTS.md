# Working on Easel

## Launch for review

When asked to launch, run or review Easel, run only `rer dev` from this checkout's root. It installs and sets up a fresh checkout automatically and prints progress. Give the shell tool at least 10 minutes; if the tool times out, run the same `rer dev` again to resume.

For a review, use the automatic local owner. `RER_READY` is the address you can report. Keep the `RER_OPEN` sign-in link in the local terminal and open it only on that computer. First sign-in goes to **Finish setup**, then to first-plan creation.

Stop with `rer dev --stop`. If `rer` is missing, install it with `npx -y @runeditrun/rer cli install`. Use `~/.local/bin/rer` if your current shell still cannot find it. If the automatic Node or pnpm download fails, use the [pinned tool recovery](RUN-LOCALLY.md#recover-pinned-tools) and retry.

## Real owner installation

```sh
rer install
rer setup --owner-email you@example.com
rer dev            # prints RER_OPEN: opens signed in as the owner
rer dev --as sales # or engineering, board, finance
```

Use the setup prompt or the documented `--owner-email` flag for the real owner mailbox. `rer dev` prints `RER_OPEN`, which opens Easel signed in as the owner. Local dev and demo use one-click sign-in and silently suppress mail. Stop with `rer dev --stop` (or Ctrl-C when attached), and stop preview with `rer preview --stop`, before `rer build` or `rer verify`. Personas are real local operators at `<as>@dev.localhost`: `finance` is a Base admin and plans as finance; `sales`, `engineering` and `board` need an Easel membership, which finance adds under Settings → People (sales and engineering as contributors for their departments, board as a viewer). `fixtures/` holds synthetic files to try the move-in kits.

## Where things are

Start with [Adapt Easel](ADAPTING.md) when a company asks for its own app wording, reporting categories or budget review steps. It covers the supported configuration and a runnable example before you need to read the implementation.

- `src/easel/` is the product. `engine.ts` is the deterministic calculation (cells, traces, profit, cash); `ramp.ts` the hiring ramp rule; `model.ts` input validation and edit scope; `setup.ts`, `plan.ts`, `cycle.ts`, `review.ts` the commands; `actuals.ts`, `workbook.ts`, `xlsx.ts`, `csv.ts` and `kit.ts` the move-in kits on Base import-kit; `views.ts` the role-filtered read models; `store.ts` the fenced D1 load/save; `api.ts` the Hono routes.
- `src/ui/` is the React app at `/app`; `src/routes/` the TanStack Start routes.
- `migrations/core/0007_easel.sql` is Easel's schema. Snapshots and activity are append-only in the database. Never rewrite an applied migration; add a new numbered one.
- `src/modules/` holds Base source adopted at the pin in `SOURCE.md` (operator-auth, mail, import-kit). `@runeditrun/rer` supplies the published CLI and installer; `scripts/installer` holds Easel's adapters and restore validation.

## Rules that keep the product honest

- Every private route resolves the native session (`store.actor`) and checks the person's role inside the command or view; route guards alone are not enough. Pay detail is filtered in `views.ts` on the server.
- Saves go through `store.save`: one D1 batch fenced by the model revision and the actor's live session. A conflict returns 409; never retry blindly.
- Money is integer cents, counts hundredths, rates basis points; use `units.ts`. No float arithmetic, no model-supplied numbers.
- Approved budgets, kept forecasts and published packs are read from their snapshots, never recomputed. Changing `ramp.ts` or `engine.ts` changes working scenarios only.
- Imports always preview without writing, commit only the reviewed fingerprint, and undo through the journal.

## Agents doing planning work

Agents act as a signed-in person through `API.md`, with that person's authority. For "Delay the two sales hires until July": create a proposal from the forecast (`proposal-create`), change the positions in it, read `GET /api/easel/compare` for the changed cells, submit it, and leave promotion of that exact revision to finance. For "Explain the cloud-spend variance": read `GET /api/easel/variance/:month` (accepted rows and budget sources per line, hypotheses marked), write the explanation with citations, and leave confirmation to the department and publication to finance.

## Tests

`pnpm test:easel` runs the domain flows through the HTTP API on real workerd and D1. For changes to dimensions or budget approvals, run the relevant files with `node --test --test-concurrency=1 tests/dimensions.test.mjs tests/approval-chains.test.mjs`. `node tests/dimensions-browser.mjs` checks tagged inputs, reports and Excel at 1440 and 390 from committed HEAD. `node tests/browser.mjs` covers the full journey from a fresh clone, including a setup rerun, build, preview, deploy dry run, export and restore. Run the tests of what you touch plus `pnpm typecheck`. Keep tests to flows a person would notice breaking.

On a container with one job slot, finish fresh-checkout browser tests before starting `rer verify` so their setup can run.

## Contract projections and source integrity

Lander-Regenerate: node scripts/contract-docs.mjs write

Lander-Regenerate is `node scripts/contract-docs.mjs write`, followed by `node scripts/contract-docs.mjs check`; with no argument it regenerates every clause's ACCEPTANCE.md row (adding a row for a clause that has none), the summary counts and the generated claims index, so a newly finished clause needs nothing else; `--clauses ID,ID` limits both commands to those rows; prose outside the rows is preserved.

Resolve the contract source first after a merge, keeping newer main judgments, then regenerate its views. Stage all intended files before `node node_modules/@runeditrun/rer/edition-authoring/cli.mjs lock`; run `node node_modules/@runeditrun/rer/edition-authoring/cli.mjs check` afterward. Generate the source lock last, and commit it with the source and generated views.

## Agent door verification

`SEED_VERIFY_SHARD=agent-door pnpm exec rer verify` builds production, checks types,
runs the native MCP and audit flows, and then runs the CLI's hosted conformance
against the actual migrations. The ordinary `rer verify` runs every declared
verification shard before the same hosted checks. CI retains every existing
shard and browser journey and also runs the focused hosted conformance.
