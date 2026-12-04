# Run it locally

Start with one line, as on [Run Easel](https://run-easel.com/run) and the [getting-started guide](https://run-easel.com/docs/getting-started):

```sh
curl -fsSL https://runeditrun.com/install.sh | sh -s -- dev just-every/run-easel
```

macOS, Linux or Windows with WSL2. git is required; rer brings Node and pnpm.

Already have Node 22 or later? Use this alternative:

```sh
npx -y @runeditrun/rer dev just-every/run-easel
```

Project commands select Node 22.20.0 and pnpm 10.12.4 themselves. Restart from
the checkout with `cd ./run-easel && rer dev`. To use your own owner mailbox
before the first start, use the installed command:

```sh
rer install just-every/run-easel
cd ./run-easel
rer setup --owner-email you@example.com
rer dev
```

Commands that run project work select the exact Node version declared by the
project. They use an exact matching installed runtime or a checksum-verified
copy cached at `~/.rer/node/node-vVERSION-PLATFORM-ARCH/`; when needed on
supported platforms, the runner retrieves the official Node release and checks
its SHA-256 against `SHASUMS256.txt`. It does not change global Node installations.
Set `RER_NODE_AUTO=0` to disable automatic selection. If selection is disabled
or acquisition fails, the command reports a repair invocation in this form:
`npm exec --yes --package=node@VERSION -- node SCRIPT VERB --cwd PROJECT`.
Help, check, describe, doctor and stop do not select or acquire Node.

### When automatic tool downloads fail

If npm works in your environment, install the exact pnpm pin into a private tool
directory and run RER with the exact Node pin from npm. Run these commands from
your existing checkout:

```sh
npx -y @runeditrun/rer cli install
easel_pnpm="$HOME/.rer/pnpm/manual-10.12.4"
npm install --prefix "$easel_pnpm" --no-save pnpm@10.12.4
export PATH="$easel_pnpm/node_modules/.bin:$HOME/.local/bin:$PATH"
npm exec --yes --package=node@22.20.0 -- rer dev
```

Keep this PATH for subsequent commands. Use the same `npm exec` prefix for
`rer setup`, `rer verify` or project tests when your shell's Node version
does not match the pin.

### In a Linux container with no child reaping

If setup builds the app, claims the owner, and then reports
`Your application is running locally failed (Error)`, check whether the
container runs a non-init process as PID 1 and leaves exited `workerd` or
`esbuild` children in zombie state. RER waits for the entire setup process
group to exit before saving setup completion. Run it under Tini in subreaper
mode, using `--foreground` so Tini stays with the server:

```sh
tini -s -- rer dev --foreground
# In Codex Cloud, use the supplied Tini binary named docker-init.
# For a chosen owner, also wrap the explicit first setup:
# docker-init -s -- rer setup --owner-email finance@example.com --non-interactive
npm exec --yes --package=node@22.20.0 -- docker-init -s -- rer dev --foreground
```

Retry in the same checkout to retain its saved owner and data. Stop with
`rer dev --stop` from another shell, or Ctrl-C in the foreground shell.

### Open the local app

After `RER_READY`, a seed with dev identity prints `RER_SIGNED_IN EMAIL` and
`RER_OPEN URL`: open that URL on this computer and the app opens signed in as
the owner, at `/setup` until first-run is finished. Finish first-run setup
there. Until first-run completion is stored durably, app routes send the signed-in owner to
`/setup`; signed-out visitors sign in and return there. Once complete,
`/setup` opens the app or settings. Local dev and demo silently suppress mail.
The human summary can repeat the same private URL. When reporting a smoke
test, share the uncredentialed `RER_READY` address or the `/health` status.

The saved local port is used, otherwise 8787. Explicit ports are decimal
integers from 1 through 65535 and must be free; a busy requested port fails
instead of silently moving. Only `127.0.0.1`, `localhost` and `::1` are allowed.
Dev applies the selected host and port to both the listener and runtime bindings;
readiness is bounded and failure stops the owned processes.

Missing non-interactive setup answers exit 3 and name the manifest fields.
Read `rer-setup.json` and pass a private, mode-0600 JSON object keyed by those
names using `rer setup --answers PATH --non-interactive`,
for example `{"OWNER_EMAIL":"owner@example.com"}`. Secret values stay in
private inputs and never go in command arguments. A setup rerun with the saved
owner and origin preserves existing owner/data and exact private settings.
Conflicting saved identity or origin reports an actionable recovery path.
Review reset's exact removal inventory before confirmation; export domain data
first if it should be restored, and import only into an empty destination.

Queue waits report immediately with a reason and numeric one-based position,
then refresh about every 15 seconds while waiting. Wait for the running command
to report admission or completion.

For the real owner mailbox, `setup` can prompt instead of receiving
`--owner-email` on the command line. Setup builds the app, applies local
migrations, prepares the first owner and
stops its temporary app before it exits. Existing owner data and private
settings are preserved on a repeated setup.

Dev starts the real local app with assets and HMR and prints `RER_READY URL`
after the application health check. With dev identity it then prints
`RER_SIGNED_IN EMAIL` and `RER_OPEN URL`. The `RER_OPEN` URL carries this
checkout's dev key in its fragment: opening it signs the browser in through a
real dev session, and the key is removed from the address bar and kept only as a
host-only cookie. Treat that line as a credential and open it only on this
computer. `rer dev --as PERSONA` prints a new link for `sales`, `engineering`,
`board`, `finance` or `signed-out`. Open that link in a separate browser session
to try the selected identity. Personas are real local operators at
`<as>@dev.localhost`: `finance` plans as finance; add sales and engineering as
department contributors and board as a viewer under **Settings → People**.
Contributors also need the owner's **Grant pay detail** permission to see and
edit positions. There is no in-app persona switcher.

Dev detaches by default; use `rer dev --foreground` to keep it attached.
Preview stays in the foreground while serving. Use `rer dev --stop` or
`rer preview --stop` to stop them; `--idle-timeout SECONDS`
sets inactivity cleanup. Compatible repeated starts reuse the registered
server, print readiness and exit. Preview serves fixed production output; dev
serves live source edits.
Both retain the same owner and `.wrangler/state`. Use `rer describe` for the current idle-timeout and server limits.

Use the following operations as needed. Reset is destructive local cleanup;
export any data you need to keep before resetting. Export saves under
`exports/` (or any `.rer` name), which the dev server never serves; it refuses
other paths in the checkout. Import requires an empty destination and `--yes`
confirms the restore.

```sh
rer verify
rer reset --yes
rer export --output exports/installation.rer
rer import --input exports/installation.rer
rer deploy --dry-run
rer describe
```

Stop dev or preview with `--stop` or Ctrl-C before build or verification, and
before reset and data transfer. Reset removes only the
declared local inventory: local database/storage state, owner and sessions,
outbox, CLI and installer bookkeeping, and generated private settings. It
keeps source, dependencies, exports and deployment receipts. It refuses active
operations and ambiguous or linked state.

Local export creates a private archive with an integrity receipt and explicit
exclusions. Import validates the archive and restores into an empty destination.
After import, run setup to establish the owner and local configuration. Auth,
outbox, private settings and transient runtime state are excluded. Remote
transfer is unsupported by the maintained references and fails visibly.

A pre-upgrade export restores only with the release that made it. Keep a private
export and that release before upgrading. To recover, restore into an empty
installation of that release, upgrade that installation in place with `rer install`
and `rer setup`, then export again with the upgraded release. Do not import a
pre-upgrade export directly into a newer release.

Real deployment uses the owner-account procedure and its private credentials.
`rer deploy --dry-run` validates and builds locally without a
provider request. The default environment is `production`; select another with
`--environment NAME`. Local validation does not establish provider acceptance,
hosted health or mail delivery.

Run `rer smoke --company-name NAME` from the deploying checkout to check
deployment identity, signed-out entry and owner mail. The mail check uses the
deployed sender and bound owner address. To qualify the managed relay, the
installation’s original owner opens `/signin`, requests an email link to the
configured owner mailbox, opens that link and presses **Confirm**. Easel
records the verified mailbox with the new session. A signed owner claim opens
the account. Eligibility for the relay comes from the separate email-link
confirmation. Explicit `MAIL_PROVIDER=none` reports the mail check as skipped. See [Mount owner-mail proof in an existing Worker](https://github.com/runeditrun/base/blob/rer-v0.2.191/export/EDITION-AUTHORING.md#mount-owner-mail-proof-in-an-existing-worker).

`rer describe` reads the current checkout's actual verbs,
flags, aliases, pins, effects and local state without installing or running
project commands. New verbs accept `--help`, `--cwd PATH`, `--non-interactive`
and `--json`. Setup also accepts `--owner-name`, `--port`, `--host` and a
private JSON `--answers FILE`. Dev and preview accept `--port`, `--host`,
`--idle-timeout`, and `--stop`. Deploy accepts `--environment` and `--dry-run`;
export/import accept their target, file and restore options. `check` accepts
`--profile first-party`. Heavy commands accept `--no-queue` only when the
original caller has `CI=true`. Release retains its own compatibility flags.

Use the installed command directly from this checkout: `rer install`,
`rer setup`, `rer dev`, and `rer deploy --dry-run`. Pass flags directly to the
verb; `rer describe` lists the available commands and their effects.

Local durable state is `.wrangler/state`; CLI bookkeeping is `.rer/local`,
installer state is `.seed/installer`, and the default private settings file is
`.dev.vars` with mode 0600. Setup writes this checkout's dev key to
`.rer/local/dev-key.env` (mode 0600); a repeat setup keeps it and reset removes
it, which also ends every browser's earlier dev cookie. Dev sign-in and personas
answer only a request holding that key's cookie, so
a tunnel or local proxy to the app cannot reach them; anything else returns 404.
Any local user or process that can read the checkout can read the key and sign
in as the owner. `rer deploy` refuses the key, and `rer build` refuses output
that contains the dev layer.

The first-party command profile is optional for independently authored
projects. They may keep their own runtime, tools, installer, commands and
provider choices. RER executes only their declared operations and does not
impose Base pins, aliases, outbox or state layout.
