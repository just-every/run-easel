# Changelog

## 0.2.12 (16 Dec 2026)

- Easel groups navigation by task. Find Cash, Overview, Plan and Scenarios together under Forecast. On phones, the other groups sit below the forecast row. Each role keeps its existing access. Large plans recalculate faster after an edit because Easel resolves each cash period’s end date once per calculation.
- Upgrade directly from v0.2.10. Version 0.2.11 was tagged but never published. Back up v0.2.10 before upgrading. No migrations are required. Check navigation from Cash to Scenarios and back. Compare payment dates and cash totals on the same plan before and after upgrading. To roll back, use v0.2.10 with the same data and settings. Preserve migration history and unexpired Business access denials.

## 0.2.11 (16 Dec 2026)

- Easel groups navigation by task. Find Cash, Overview, Plan and Scenarios together under Forecast. On phones, the other groups sit below the forecast row. Each role keeps its existing access.
- Back up v0.2.10 before upgrading. No migrations are required. Check navigation from Cash to Scenarios and back. To roll back, use v0.2.10 with the same data and settings. Preserve migration history and unexpired Business access denials.

## 0.2.10 (15 Dec 2026)

- When a formula edit creates a cycle, Plan keeps the draft open and shows which drivers depend on each other. Choose Cancel editing to discard the draft. The saved formula and its calculated values stay intact. The US setup check waits for the CSV import to finish before it checks February revenue and for settings to save before it reloads.
- Upgrade directly from v0.2.8. Version 0.2.9 was tagged but never published. Back up v0.2.8 before upgrading. No migrations are required. To roll back, use v0.2.8 with the same data and settings. Preserve migration history and unexpired Business access denials.

## 0.2.9 (14 Dec 2026)

- When a formula edit creates a cycle, Plan keeps the draft open and shows which drivers depend on each other. Choose Cancel editing to discard the draft. The saved formula and its calculated values stay intact.
- Back up v0.2.8 before upgrading. No migrations are required. To roll back, use v0.2.8 with the same data and settings. Preserve migration history and unexpired Business access denials.

## 0.2.8 (13 Dec 2026)

- Upgrade directly from 0.2.5. Versions 0.2.6 and 0.2.7 were tagged but never published.
- Repository setup now supplies the prefilled owner email to Easel without asking for a second copy as a secret. The private mail key is optional. Sending email still requires a configured provider and verified sender.
- Installation checks read the visible Cash health amount and dates even when a refresh replaces the view. The Overview budget check waits for its month cell before comparing Actual and Prior year amounts.
- With rer 0.2.245 the native Open link leads to Easel in preview and demo. Business can check owner status and revoke a single token. Installer grants remain disabled. Concurrent reads return the classified forecast snapshot and the next read reflects the new revision.
- Back up 0.2.5 before upgrading. Run rer install and setup to apply migrations 0036–0038. Preserve settings, migration history and unexpired Business access denials. Restore into an empty installation at the backup’s version and keep Business closed until subsequent denials are restored or expire.

## 0.2.7 (13 Dec 2026)

- Upgrade directly from 0.2.5. Version 0.2.6 was tagged but never published.
- With rer 0.2.245, the owner’s Open link in preview and demo leads to Easel. Business can verify the active owner and revoke one token while other sessions continue. Installer grants remain disabled.
- A concurrent forecast read returns the classified snapshot. The next read reflects the new revision.
- The Overview test waits for the budget cell to reappear after a refresh before checking the Actual and Prior year amounts. Budget calculations are unchanged.
- Back up 0.2.5 before upgrading. Run rer install and setup to apply migrations 0036–0038 for local mail authority, installer grant storage and token revocations. Preserve settings, applied migrations and unexpired Business access denials.
- Restore older backups at their original version in an empty installation. Keep Business access closed until later denials are restored or their tokens expire.

## 0.2.6 (12 Dec 2026)

- Easel uses rer 0.2.245. The native owner Open link in preview and demo leads to Easel. Business can verify the active owner and revoke one token while other sessions continue. Installer grants remain disabled. Concurrent forecast reads return the classified snapshot. The next read reflects the new revision.
- Migrations 0036–0038 add local mail authority, installer grant storage and token revocations.
- Preserve settings, applied migrations and unexpired Business access denials. Restore older backups at their original version in an empty installation. Keep Business access closed until later denials are restored or their tokens expire.

## 0.2.5 (4 Dec 2026)

- Pin rer to 0.2.191 and refresh the Base agent door. Verify that signed agents
  discover Easel's declared tools through MCP.
- `rer smoke` uses Easel’s deployed sender to check owner mail and report a
  verifiable acceptance receipt. It reports explicit mail-off as a skipped check.
- Set up a working budget with the company's name, currency, revenue lines and
  departments. The owner can start planning as soon as they finish sign-in and
  confirm the owner account.
- Follow the Base agent instructions to set up, adapt, verify and take updates.
- Local v1 backup recovery uses `--legacy-v1` with a new `--output` path for the
  v2 backup. The recovery audit records that v1 metadata is unverified.

Migration `0035_owner_mailboxes` adds installation-local mailbox proof when the
original owner confirms an ordinary sign-in email. Existing owners can verify
through `/signin` after upgrading.

## 0.2.4 (2 Dec 2026)

- rer 0.2.177: setup finishes inside an agent sandbox that refuses ps

## 0.2.3 — 2026-12-01

- **Sign-in mail through a Business relay.** Easel no longer ships `Easel <noreply@run-easel.com>` as its `MAIL_FROM` (in `wrangler.jsonc`, `deploy.json` and the deployment specification): the sender comes from the environment, an owned `--env-file` or a Business's `mail.sender` answer. `MAIL_FROM` and `MAIL_RELAY_URL` are switchable deploy settings beside `MAIL_PROVIDER`, and `MAIL_PROVIDER=rer` sends through `MAIL_RELAY_URL`. Before, a first deploy with the relay's settings stopped at "Conflicting MAIL_FROM senders" (exit 4), and the relay was never given its URL. A deploy with Resend still needs a `MAIL_FROM` on your verified domain.

### Upgrading

No migrations are added since 0.2.2. An installation that sent from the shipped `Easel <noreply@run-easel.com>` sets `MAIL_FROM` in its owned `--env-file` before deploying 0.2.3; without it `rer deploy` stops before the upload and names `MAIL_FROM`. A `MAIL_FROM` already set on the Worker as a secret is kept.

## 0.2.2 — 2026-11-30

Release carries the site bundle for the Run Edit Run catalogue.

## 0.2.1 — 2026-11-26

- **Hosted demo deploys from the release.** Easel now pins rer 0.2.140. On 0.2.134 the hosted demo build refused Easel's switchable `MAIL_PROVIDER` setting ("Secret declared as an image variable"), so demo.run-easel.com could not be deployed from 0.2.0.

### Upgrading

No migrations are added since 0.2.0.

## 0.2.0 — 2026-11-26

Easel is financial planning for one company: a twelve-month plan, a locked budget, a downside scenario and a monthly actual-versus-plan review. It runs in your own Cloudflare account.

### What changed since 0.1.0

- **Owner sign-in.** The first owner claims Easel through a signed owner-claim ledger and signs in with their own account.
- **Reforecasts and approvals.** Named immutable reforecasts with version reports, and versioned department approval chains with live reviewer authority.
- **People and access.** Group grants on planning, private scenarios, statements and credentials; separate compensation grants; pseudonymous erasure on request; enterprise identity.
- **Actuals from your systems.** Reviewed QuickBooks, Xero and NetSuite actuals, Gauge utilization, a CRM pipeline, and linked Office reporting.
- **Integrations and agents.** Scoped integration tokens, signed planning webhooks and automation actions, and native planning through the company agent door.
- **Background calculations.** Long recalculations run as durable background operations.

### Upgrading

Migrations `0011_owner_claim` through `0034_business_retired` under `migrations/core` are added since 0.1.0 and listed in RELEASE.json; shipped migrations are unchanged. Back up before upgrading (docs/backup-and-restore.md).
