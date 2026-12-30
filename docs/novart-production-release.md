# NovartLab / DeepFlare production release

The release target is `brandai-novartlab-local-prod`. The standard project-owned
entry is `cds-release.sh`, with CDS `project-script` and scriptFile `cds-release.sh`.
CDS checks same-commit CI, creates an immutable worktree, verifies the script body
hash, then executes check and deploy. The project script owns Compose project
`brandai-prod`, the production Compose, migrations and public-resource checks.
No independently edited `/opt/.../*.sh` release script is used. The 2026-10-20
generated-compose migration was the preceding step, superseded by this contract.

Both CI pipelines verify the executable entry in the selected Git commit before
installing dependencies. The script's `check` also rejects a modified release
entry and prints its full commit and SHA-256. A CDS “missing cds-release.sh” error
must be compared with that exact commit and script path: `c72157be22b8` already
contains the executable root entry. Do not replace production with an older
server-owned script to bypass a checkout or platform lookup error.

## Stable production state

- Private settings remain in `/opt/brandai-platform-prod/.env`; do not commit them.
- PostgreSQL uses existing external volume `brandai-prod_pgdata`.
- Redis uses existing external volume `brandai-prod_redisdata`.
- Missing volumes fail the release rather than creating an empty replacement.
- Public ingress remains on loopback port 13000; Web diagnostics use 13002.
- The existing TLS gateway and certificates are retained. Canonical origin is
  `https://deepflare.cn`; `https://deepflare.com.cn` and `https://www.novartlab.com`
  redirect to it. AI/worker/database/Redis have no public host port.
- The production queue is explicitly `brandai-prod`, separate from previews.
- Production guards retain the previous main-only publishing restriction.

## Publishing from CDS

1. Push the intended code normally, allow CI and immutable Web/AI images to finish.
   PR CI and image CI both run `bash cds-release.sh check` and
   `node --test scripts/test-project-release.mjs`. Do not skip either gate.
2. Wait until the main preview runs that exact commit.
3. Before publishing, verify both database sessions and the existing model receipt
   as described below. Stop if the result is absent, unexpected or unavailable.
   Then open CDS, select main, select NovartLab production, run preflight and publish.
4. A successful release means Compose waited for Postgres/Redis, completed the
   one-shot schema migration **before** starting Worker, then waited for AI, Worker and
   Web readiness, then a one-shot check verified the served Studio manifest.
   Images are pinned to `CDS_COMMIT_SHA`; Worker reports the same commit and queue.
5. Use CDS release history to roll back to a successful **dynamic** release. CDS
   replays its commit/strategy; the same external volumes/settings are reused.

The one-shot check runs again for every `CDS_RELEASE_ID`, including same-commit
releases. Artifact checks follow the image manifest; retiring a legacy worker or
adding a resource does not require a production-host script edit. The entry HTML
is authenticated, so its bytes are checked in-image and public assets over HTTP.
Nginx refreshes Docker DNS when Web is recreated during a release or rollback.

## First migration and recovery boundary

Before switching the target, retain its old configuration, old image references,
production Compose/edge config, a PostgreSQL dump, and Redis persisted data. Verify
the candidate configuration and artifact checks first. Existing production data
must be used; do not seed, clone a preview database, or call paid providers.

The first dynamic release is the rollback baseline: older releases lack this
versioned production Compose and use the old strategy. Keep the old migration
backup for administrator recovery; normal releases/rollbacks after migration use
CDS. Rollback does not reverse database schema migrations: later destructive
schema changes need their own compatible data-migration plan.

Checks: `node --test scripts/test-novart-production.mjs`, full repository gates,
real CDS preflight/release/history, container image revisions, persistent volume
identity, all three HTTPS origins and served-resource digests. Unit fixtures only
test deployment guards; they are not provider or business-data acceptance.


## Studio cache checks

Use an isolated workspace and two test accounts. Keep the HTTP cache enabled
and avoid browser request interception for the access checks.

- Check authorized originals and previews, then remove membership and sign in
  with a different account in the same browser. A validation request must check
  the workspace before a 304. Private data must never be served from a shared
  cache. Only a current, strongly tagged storage object may validate a raw image.
- Repeat with a profile warmed on the prior version. On first authenticated
  Studio entry or the workbench session request and on a same-origin logout,
  [Clear-Site-Data](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Clear-Site-Data)
  requests HTTP cache clearing only. Check that saved drafts and session
  behavior are preserved. Browsers that have not contacted the updated site
  can retain old responses until expiry. Already downloaded files are unaffected.
- Compare the served bytes and cache headers for a current pin, an absent pin,
  and a stale pin through the public gateway. Only the exact manifest pin may
  be immutable. A missing pin gets a 200 with `no-store`. A conflicting
  version, including a conflicting duplicate parameter, gets a 409 JSON
  response with `no-store` and no script or style bytes. The origin sets
  [CDN policies](https://developers.cloudflare.com/cache/concepts/cdn-cache-control/)
  as well as browser policies. A previously cached file under its own pin
  must still match the requested digest.
- Check actual gateway behavior on reload and in both directions of a
  same-origin version change, including a request from a tab opened before
  the change. If a proxy overrides these instructions, hold the release.
  Keep the prior deployment available for comparison. Check authenticated
  navigation separately from anonymous static file requests.
- The exported shell and the injected bootstrap use
  [Subresource Integrity](https://developer.mozilla.org/en-US/docs/Web/Security/Defenses/Subresource_Integrity)
  for scripts and styles. In an isolated browser with caching enabled, serve
  mismatched bytes under a valid pin and verify they never take effect. Use
  **重新打开** to obtain fresh URLs, then check the workspace, location and
  draft. There is no automatic reload of an open editor. Older documents
  without integrity metadata do not acquire this protection until reloaded.

## Studio pre-release checks

From an authorized production read-only channel, use the reviewed
[check script](../apps/web/scripts/check-studio-release.cjs) with the same role
and connection settings as each running service. It can be piped to
`pnpm -F web exec node -` inside Web and Worker before upgrading either image.
No external database port, new account, file copy or credentials in logs are needed.
Record only the scope, time zone, timestamp type and boolean checks.
Do not run the release to obtain preflight evidence.

When only the CDS project channel is available, an authorized operator can
use the [dedicated current-role check](../deploy/novart/production/check-running.sh)
on a temporary, noncanonical inspection target in the same project. Use the
same verified host reference, repository and public health URL. Select
`project-script` with that file, pin the reviewed main commit, and use the
target ID `brandai-role-check-<first 12 lowercase hex characters of the commit>`.
Verify the preflight script digest and CI run. CDS labels the second step
`deploy`. On this target it only checks existing container identities, image
digests and mounted volumes, then feeds the exact reviewed database check to
Web and Worker. It rejects the actual publishing target. Compare the running
revision and digests with the last successful production record. Archive the
inspection target after the check and confirm the production target is
unchanged. Never use the inspection record as a release or rollback version.

The production entry closes inherited stdin in its deploy step. CDS supplies
its outer shell over a pipe. An interactive Compose client could otherwise
consume the commands that record the current release after the project exits.
Verify both the current pointer and the successful release ID after publishing.
Use an explicitly verified release from history for recovery.

The read-only transaction samples a six-minute lease and an expired lease using
the candidate UTC comparison. A nonzero offset warrants checking the old build
and its rollback behavior. The corrected code supports non-UTC sessions. A
wrong column type, invalid result, missing matching success or query error
blocks acceptance. Do not synthesize a receipt or run a paid upgrade to pass.
The script uses a new session per role, not a dump of the running pool.

After Compose starts, the release entry repeats these read-only checks in both
services before served-resource verification. A failed check here stops the
release report, but services may already have switched. Do the pre-release
check separately and follow the normal recovery process if necessary.
Earlier commits can still invoke the original upgrade on rollback.

## One-time GPT Image 2.6 configuration upgrade

The separate `apps/web/scripts/upgrade-image26.ts` operation requires explicit
authorization for its charge and configuration write. Routine releases do not
invoke it. It requires production queue, release identity and existing decryptable
OpenAI configuration. It checks that
the configured upstream advertises `gpt-image-2.6-sunburst`, then makes one actual
1024-square low-quality generation request before changing the stored model.
The returned PNG and JSON receipt (requested/returned model, upstream request ID,
SHA-256 and release commit) are retained in configured object storage under
`__model_verification/`. A real successful call is recorded as
`UsageLog.kind=IMAGE_MODEL_UPGRADE`; no credentials are printed or changed.
The database switch uses an optimistic lock against the original settings row.
An unavailable model, failed generation/storage or concurrent settings edit
stops the upgrade. Subsequent runs detect the completed audit and preserve
later explicit administrator model choices without repeating a paid request.
Code rollback remains compatible with `gpt-image-2`; changing the configured
model back is an explicit administrator operation, not an automatic release
side effect. Production proof distinguishes the submitted model ID from a
returned model ID, which some upstreams omit.
