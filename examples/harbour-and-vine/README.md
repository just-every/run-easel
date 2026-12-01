# Harbour & Vine

Harbour & Vine is a fictional Melbourne business with a Fitzroy wine bar, a Carlton bottle shop and 18 staff. The exercise uses a July fiscal year, AUD, English (Australia), Melbourne time, and a small set of synthetic budget inputs. The Fitzroy manager, Maya Tran, plans that venue's sales and submits them to the owner. Maya has no individual pay access.

| Change | Easel extension point |
|---|---|
| Harbour & Vine name and wine-coloured accent, with venue-specific wording in the lobby | The installer accepts the public name and accent. The example patch sets the wording in the edition identity, makes the lobby renderer use that wording and display the business name, and sets the stylesheet accent. The lobby ignored the identity purpose, so it needed a renderer edit. |
| Sales Channel with On-premise and Takeaway bottles | **Settings → Dimensions and account hierarchy**. A site is a department for permissions, while Sales Channel is a separate reporting axis. Use the member on a new monthly input, find the label in the Planning grid, then filter **Plan → Dimension planning and reports** by Sales Channel and its member. The filtered Excel download uses the same selection. The report keeps its member labels and excludes amounts outside that selection. |
| Same-month collection of till sales | **Plan → Opening cash → Revenue collected after (months)**. Set it to zero, since till and card takings settle within the accounting month. The example keeps the one-month supplier payment lag. |

The open ZIP in **Settings → Plan** includes the model and the Sales Channel tags. Use a `.rer` backup to move the working plan, including the cash rule, membership and submission history, to another installation. The public brand source and setup inputs travel with the checkout and its private configuration separately from that backup.

## Try it in a disposable checkout

Install dependencies, apply the example's small source patch and set up the synthetic owner. Use a new checkout with no plan.

```sh
rer install
git apply --check examples/harbour-and-vine/lobby.patch
git apply examples/harbour-and-vine/lobby.patch
node node_modules/@runeditrun/rer/edition-authoring/cli.mjs adapt-base src/base/lobby.ts
rer setup --answers examples/harbour-and-vine/setup.json --non-interactive
rer dev
```

Use a private sign-in link only in a browser on the same computer. The test below uses Chromium and native local sessions to exercise the example without printing those links. Install Chromium through Playwright if needed (`pnpm exec playwright install chromium`), or point `EASEL_CHROMIUM_PATH` at your local Chromium binary.

```sh
node examples/harbour-and-vine/rehearse.mjs seed
```

The script confirms the owner, creates the sample plan through the app's ordinary commands, then signs in as `sales@dev.localhost` in a separate browser context. The contributor can adjust and submit Fitzroy's input after finance requests it. It also checks that the contributor cannot change Carlton's input, see individual pay or download the complete ZIP. For a manual trial, the owner can open **Budget cycle** and return Fitzroy's submitted budget to allow another edit.

## Rehearse an upgrade

Follow [Upgrade an adapted Easel checkout](../../UPGRADING.md). Commit the local changes to `src/branding.json`, `src/identity.ts`, `src/base/lobby.ts` and `public/rer-theme.css` on the business branch as directed there. Include the `base-copies.json` acknowledgement produced by `adapt-base`, which records the lobby change against its original Base revision. These are the public parts of the adaptation. Keep the exact source commit with the backup and apply the example patch just once.

Use a different local checkout at that revision and copy the `.rer` archive into its private `exports/` directory. Import first. Set up the synthetic owner and open the restored plan, then run:

```sh
node examples/harbour-and-vine/rehearse.mjs check . 8787
```

Use the destination's actual port. The script checks the two site inputs, filtered Excel, the open ZIP's file hashes, the submitted edit, the persisted cash rule and the restored manager's access. Stop the restored server before merging the new release. Run install and setup in that same restored checkout, restart, and run the check again. Use `check-tabs` with the restricted-tab fix in this branch to also verify that a finance-only bookmark opens the manager's Cash screen.

In the v0.2.2 to v0.2.3 rehearsal, the business source merged cleanly and `sources.lock.json` conflicted after recording the Base adaptation. Regenerating the lock resolved it. Those releases have the same migrations. The fresh restore and upgraded re-export retained all 68 archived rows.
