Easel offers two ways to take planning data with you. Keep both files private, since either can contain individual pay and original source documents.

| Format | Where to get it | What it is for |
|---|---|---|
| Open ZIP | Sign in as the owner or as finance with Pay detail. Open **Settings → Plan → Download open export (ZIP)**. | Read the model and table CSVs, open an Excel workbook per scenario, and inspect saved snapshots and retained source files outside Easel. The ZIP includes a SHA-256 file manifest. |
| Installation archive (`.rer`) | Run `rer export` from the installation's checkout. | Restore the planning data in another Easel installation. |

## Back up an installation

Stop the running dev server (or stop preview with `rer preview --stop`), then export to a new filename:

```sh
rer dev --stop
rer export --output exports/installation.rer
```

The archive keeps planning records such as departments, dimension values, membership grants, planned inputs, actuals, approved snapshots, published packs, activity and retained import originals. It includes an integrity receipt. Keep a private copy outside the working checkout, together with the exact source revision and any business source changes.

Authentication accounts and sessions, private setup settings, provider credentials, operational tokens, outbox data and temporary runtime state are excluded. The native archive also excludes webhook subscriptions and deliveries, agent-door state and Business service bindings. Keep the configuration needed to re-establish those services through your private settings process. After restoring, verify the people and grants in **Settings → People**. Have staff sign in again with their original email addresses and reconnect providers or re-create automation subscriptions you still use.

## Restore into a fresh local installation

Check out the backed-up source revision in a separate directory. Install its dependencies and copy the private archive into its `exports/` directory. Import before setting up the destination owner and opening the app:

```sh
rer install
rer import --input exports/installation.rer --yes
rer setup --owner-email you@example.com
rer dev
```

Use the original owner email if the same person should remain the owner. For a branded installation, supply the private setup answers or the corresponding source configuration again. Confirm the owner at first sign-in, then check that the restored plan opens. Verify a representative report, any frozen approval or published pack and a constrained user's access. `rer import` validates the archive and refuses a damaged file or a destination that already holds a plan. The open ZIP is for reading or downstream use; `rer import` takes the `.rer` archive.

## Hosted installations

Run these commands from the checkout that holds the deployment receipt. Set `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` in the command's environment using your existing private credential custody. Never put the token on the command line. The account must match the receipt. The token needs Workers read access and D1 write access: exporting also creates and removes private snapshot tables in D1.

```sh
rer export --target remote --origin https://your-installation.example --output exports/hosted.rer
rer import --target remote --origin https://your-empty-installation.example --input exports/hosted.rer --yes
```

Replace each example origin with the exact HTTPS origin recorded for that installation. The origin must select exactly one `.rer/deploy/<environment>.json` receipt in the checkout. The command checks the recorded account, live Worker version, deployment fingerprint, database identity and live `DB` binding before accessing installation data. Missing receipts, ambiguous origins and unsettled deployments refuse the transfer. Keep deployment receipts privately with the deploying checkout. Hosted commands use the Cloudflare control plane; they do not accept an application session file.

The destination must have no plan. Hosted restore uses the same complete archive verification, Easel validation, migration replay and atomic publication as local restore. It retains the same exclusions for sessions, credentials, outbox data and private configuration, and exports apply the same erasure transformations. Use the release whose migration files match the deployed installation; hosted transfer does not apply migrations. Normal v2 archives can move between local and hosted installations. Legacy v1 recovery and a separate later journal remain local operations.

## Before you upgrade

Keep the export and source revision from before the upgrade. Restore that archive into a fresh checkout of the original revision. To recover into the upgraded release, upgrade that restored checkout in place with `rer install` and `rer setup`, then export again. This preserves a usable rollback point when the new release changes the schema. See the repository's [upgrade procedure](https://github.com/just-every/run-easel/blob/main/UPGRADING.md).

## Start over

```sh
rer reset --yes
```

Reset removes the local data, the owner and the private settings of this checkout. It keeps the source, your exports and deployment receipts. Export first if you want to keep anything.
