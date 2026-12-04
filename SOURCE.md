# Source origins

Easel is maintained at [just-every/run-easel](https://github.com/just-every/run-easel).
The public release is a clean source snapshot; its earlier authoring history is not included.

This runnable checkout is authoritative. Easel adopts Base runtime and modules
at tag `rer-v0.2.86` (`f96363bf919ea3e7ed1837daba6894810a50e4a6`).
`base-copies.json` records their source paths, revision, SHA-256 digests and modes.
`src/modules/operator-auth`, `src/modules/mail`, `src/modules/import-kit`, the
operator-auth dependency closure (`dependencies`, `owner-claim`) are copied from
that revision without Base test sources. Unchanged runtime files under `src/base`
and other unchanged Base files are recorded individually. Exact-copy entries claim byte equality with their Base source and use its Git file mode.
The Verify and demo workflows record intentional adaptations for Easel’s partitions and runner-temp caches.

Two files under `src/base` are seed-owned adaptations of `foundation/runtime`
at commit `10e569948863b7050e6645b7219b56007953b232`, outside the exact-copy inventory: `font-head.ts` preserves
Easel's reviewed IBM Plex Sans preload, and `hydration/README.md` documents the
published package using bare `rer` verbs. They are not byte-equal Base copies.
Dependency linking is not enabled. Signed owner claims use the existing module when trusted claim bindings are provisioned.

The CLI and onboarding implementation come from the published `@runeditrun/rer`
package, pinned exactly to `0.2.193` in `package.json` and `pnpm-lock.yaml`. The Base
`--to-package` converter removed the vendored CLI and onboarding implementation
and rewrote their callers to package exports. `rer check` verifies the command
contract and operator-auth copy. `scripts/installer` contains only Easel adapters,
branding and executable restore validation; its product validator is retained
across the package boundary.
The export adapter uses the published `policyModule` interface to retain its executable policy. The import adapter invokes the published portability file helpers in a native
worker owned by the CLI's cancellation signal. The worker imports
`validateEaselStaged` as executable code and supplies Base's replay of the applied
migration ledger for older archives. Backup-only v1 recovery uses the package's
portability exports, retaining Base's explicit
acknowledgement, empty-target checks, audit, migration refusal and v2 re-export.

Applied migrations `0001` through `0007` retain their original bytes. New numbered
migrations add refreshed module schema without rewriting installed data.

Easel owns `src/easel`, `src/ui`, `src/routes`, `src/site`, `src/identity.ts`,
`docs/`, migration `0007_easel.sql`, the fixtures, tests, theme and fonts. The
installed `/` uses an acknowledged adaptation of Base's Lobby that displays
the installation name in its wordmark and retains the seed credit. It uses the shared lobby flow and the existing `oa_first_run` owner
confirmation record. `rer build --site` builds the run site (run-easel.com) from
`src/site/pages.tsx`: Easel's own landing, Base's shared Run page from
`src/base/run-site.ts`, and the docs rendered from `docs/site.json` and
`docs/*.md`. Base and Easel are MIT; see `LICENSE`.

The vendored modules (`demo`, `operator-auth`, `mail`, `dependencies`, `owner-claim`, `import-kit`, and `d1-transport`) adopt together from Base tag `rer-v0.2.86` (`f96363bf919ea3e7ed1837daba6894810a50e4a6`). The demo module is copied without path adaptations; its label helper uses operator-auth’s CSP helper. `base-copies.json` records the refreshed auth and mail modules. `edition.json`, `sources.lock.json` and retained comparison snapshots track the demo adoption. Other adopted runtime sources retain their recorded origins.

Mail regex hardening adapts `src/modules/mail/src/core/validation.mjs` and
`src/modules/mail/src/inbound/headers.mjs` locally. They retain the mailbox and
header contracts while avoiding overlapping regex scans, and carry Base
`rer-v0.2.30`'s own changes to them (message keys and relay list headers). These two files are
outside the byte-equal Base inventory; `edition.json` records their public Easel
baseline and mappings. The remaining mail files retain their recorded Base pin.

Easel originally adopted the agent door with rer 0.2.91. Its release tag is
identical to Base `2135c394939f4a737adabdc8003b0e667b31ac5a`. Agent door, Business
settings, operator-auth and the settings theme/icon dependency are recorded at
that immutable source in `base-copies.json`; other copies retain their previous
origins. The source was acquired as an authenticated archive. Runtime sources
exclude upstream tests and fixtures. New migrations add Business settings,
Business person bindings, door state and last-sign-in tracking. Earlier applied
migrations remain unchanged. The door now tracks Base tag `rer-v0.2.193`
(`8cef83dd4762c378e2e302baf5978967bfd53b93`). `base-copies.json` records
that refresh. `docs/mcp.md` describes the current surface. Easel mounts the
package’s owner-mail proof before its native auth dispatcher, using Easel’s
operator-auth database, effective bindings and ordinary mail sender.
Easel uses the additive mailbox schema shipped in v0.2.5. Its native confirmation
hook records proof only for an ordinary owner email link that created a live session.

Easel adapts the agent-door event tool to share catalogue metadata with the
generated guide, pass current consent to visibility checks, and apply the
native erasure projection to replayed attribution. Replay and subscriptions
reuse a fenced native visibility view. Resource subscriptions carry the
retained event ID in MCP metadata. Replay reports unknown cursors.
`base-copies.json` records these local adaptations.

Managed delivery packaging adopts the dependency-free producer from Base
`2135c394939f4a737adabdc8003b0e667b31ac5a`, generated by its export command.
The generated setup-manifest import is relocated to its exported schema closure;
`base-copies.json` records the byte-equal producer files. `rer-packaging.json`
is the seed-owned policy source. Its managed workflow pins runeditrun/delivery
`ff70d729948753ffdcceeca94aad063af2dcd979`; packaging does not deploy or admit
the project. MAIL_FROM and MAIL_PROVIDER are public variables; only the mail
API credential is secret. Agent planning tools reach no provider.
