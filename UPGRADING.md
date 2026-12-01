# Upgrade an adapted Easel checkout

Keep the business changes in their own commits on a branch descended from a known Easel release. Keep setup answers, provider credentials, deployment receipts and the database in private storage. A dimension, a person's planning role and a scenario's cash-timing settings are installation data. Their history travels in the backup even if the business also keeps a recipe for creating them in a new plan.

## Make the rollback copy first

In the working installation, stop the server and export **before** changing the source. Local export applies the checkout's migrations before collecting data, so exporting after the merge can change the database and produce a backup for the new schema.

```sh
git status --short
git rev-parse HEAD
rer dev --stop
rer export --output exports/before-upgrade.rer
```

If you served with preview, stop it with `rer preview --stop`. Keep the exact adapted commit reachable and retain a private copy of the archive outside that checkout. Commit any intended source changes before recording the revision. Keep a separate private record of how to re-create installer settings, sign-ins and integrations. See [what a backup includes](docs/backup-and-restore.md).

## Rehearse away from the running installation

Use a second local checkout at the recorded adapted revision. It should have its own `.wrangler/state`, `.rer/local` and private configuration. In that checkout, install dependencies, import the backup before creating a plan, then run setup. Sign in and check the baseline before merging. Use a free port and preserve the same owner email through the rehearsal.

Fetch from the official Easel Git remote (called `upstream` below). A fork typically has the business repository as `origin`; add `upstream` once if needed.

```sh
git remote add upstream https://github.com/just-every/run-easel.git
git fetch upstream --tags
git log --oneline HEAD..v0.2.3
git diff --name-status HEAD v0.2.3 -- migrations/
git merge --no-commit --no-ff v0.2.3
```

Replace `v0.2.3` with the release you reviewed. Read its changelog and compare its migration files with the installed version. Business files on separate paths and settings saved through Easel usually carry forward without a Git conflict. A conflict on a shared source file needs both sides reviewed. When an intended business edit changes an adopted Base file, record it with `node node_modules/@runeditrun/rer/edition-authoring/cli.mjs adapt-base PATH` and commit the resulting `base-copies.json` with the edit. For example, v0.2.3 removed the fixed mail sender from tracked configuration. If the business had edited that same default, keep the new release's provider wiring and supply the business sender through the deployment's private settings.

Never rewrite a migration already applied to a real installation. If both sides add migrations, review their order and test pending migrations against the restored copy.

Resolve `CONTRACT.md` first. If `ACCEPTANCE.md` conflicts, start with the parent that has the non-generated acceptance prose you want to keep, then run `node scripts/contract-docs.mjs write` and `node scripts/contract-docs.mjs check` to rebuild the generated views from the resolved contract. Stage the results. Reconcile the dependency manifests and lock with the declared pnpm version, then run `rer install` so the merge uses its declared edition tool.

If `sources.lock.json` is unmerged, use `git restore --ours --worktree sources.lock.json` as a temporary starting point. Stage it and all other resolved inputs. Regenerate and check the lock using the commands in [AGENTS.md](AGENTS.md), then stage the resulting lock. Run `git diff --cached --check` and review the staged changes before creating the merge commit.

## Verify the upgrade and recovery

Stop the restored copy's server before the merge and dependency install. With the merged code and dependencies, run `rer setup` in the **same rehearsal checkout** to apply pending migrations while retaining its restored database. Open it and compare a working report and any frozen approval or published pack with the baseline. Sign in as a restricted teammate and repeat a permitted action and a refused one. Take a second archive at the upgraded revision using a new filename. When the releases share a schema, compare the archive receipts' `contentHash` to confirm portable content is identical. When a migration changes the portable schema, verify the expected changes and the retained business records using the migration and the restored baseline.

Once the rehearsal passes, repeat the source upgrade and setup on the working installation. For rollback after migrations, restore the old archive into a fresh checkout of the recorded old revision. Checking out old source over a database already migrated by the newer release does not roll it back.

[Harbour & Vine](examples/harbour-and-vine/README.md) shows a small adaptation and the checks to repeat on both sides of a release.
