# Push → reindex: make production pick up a push without a hand-made request

Written 2026-12-05 after the FracTracker / QCEW layers landed. Nick: "we should
make it so that reindexing happens after push or is something you can readily
do, seems like a CI upgrade we should make." Approved the same day ("Go ahead").

## What happened

1. `npm run library -- push` uploaded two datasets to the shared bucket and then
   reindexed **the laptop's** catalog (its `DATABASE_URL`). Production never
   heard about it.
2. The app has had **no Reindex button since the phase 6 cutover**; the route
   `POST /api/library/reindex` is API-only (any internal user, CSRF header).
3. Calling it through the Netlify `/api/*` proxy returned **504 after ~28 s**
   while the server finished anyway. The result was only visible by checking
   `/api/layers/internal` a minute later.
4. Writing to production's Postgres from a laptop would be wrong even if it
   were reachable: the production host must also `syncMirror()` (download the
   new files), `clearTabularCache()` and bump the in-process catalog
   generation. Only the running API can do that — so the trigger must go
   through its route.

## Decisions

- **Sync by default, async on request.** The route keeps answering `200
  { indexed, collisions }` for callers that can wait (fourteen test files use
  it as setup; the dev CLI path). `POST /api/library/reindex?async=1` answers
  `202 { run }` at once and does the work in the background;
  `GET /api/library/reindex` reports `{ run }` — the current or last run, or
  `{ run: null }` if the process has never run one. A start while a run is in
  flight **joins** that run (no double work; `started: false` in the body).
  The sync path, when a run is in flight, awaits it and returns its counts.
- **One shared secret for machines.** `LIBRARY_REINDEX_TOKEN` (Railway var,
  32+ bytes base64url). Accepted as `Authorization: Bearer <token>` on exactly
  the two reindex routes, compared in constant time, **disabled when unset**.
  Session + CSRF keep working as before. Token callers are audited as actor
  `reindex-token`, `userId: null`.
- **The CLI calls production's route, not its database.** When
  `LIBRARY_API_URL` and `LIBRARY_REINDEX_TOKEN` are in the environment
  (`server/.env` on a laptop; CI secrets later), `push` ends by posting
  `?async=1` to `${LIBRARY_API_URL}/api/library/reindex` and polling the GET
  every 2 s (10-minute ceiling), then prints the count. `--no-remote-reindex`
  opts out. The URL should be the **Railway host**
  (`https://blo-map-api-production.up.railway.app`), which has no 28-second
  proxy in front of it. A standalone `npm run library -- reindex` does the same
  without a push — "something you can readily do". The existing local-DB
  reindex after push stays (it keeps `npm run demo` honest).
- **The button comes back, admin-only.** Account page gets a "Library index"
  card: the last run (who, when, how many entries, or the error), and a
  `Reindex now` write action that uses the async route and polls. The word
  stays **Reindex** — the runbook and the empty-library copy already use it.
- **No emoji, no glyphs.** Controls follow `src/assets/base.css` (`.blo-act`,
  `.blo-act--write`); copy follows the phase-12 type scale.

## Tickets

### RI-1 — server: run state, async start, token auth, status route
- `server/src/services/reindexRun.ts`: `performReindex()` (syncMirror →
  reindexCatalog → clearTabularCache, shared by both paths), `startReindex(actor)`
  → `{ run, started }`, `currentRun()`, `awaitReindex()` (resolves when the
  in-flight run settles; resolves immediately when none). `ReindexRun = { id,
  state: 'running' | 'done' | 'failed', actor, startedAt, finishedAt, indexed,
  collisions, error }`. Errors are stored as `error`, never thrown out of the
  background task; one `console.error('[library] reindex failed: …')`.
- `server/src/routes/libraryCatalog.ts`: register `POST` and `GET
  /api/library/reindex` **above** `router.use('/api/library', requireInternalUser)`
  with a guard `requireInternalUserOrReindexToken` (new, in
  `server/src/middleware/requireInternalUser.ts`): Bearer path first (token set
  **and** matches → `res.locals.reindexActor = 'reindex-token'`), else fall
  through to `requireInternalUser`. Audit `catalog.reindex` with the session
  user or the token actor; detail gains `async: boolean`.
- Tests: route sync still 200 (existing suites untouched); `?async=1` → 202 and
  `awaitReindex()` then GET shows `done` with counts; a second async start
  during a run → `started: false`, same `run.id`; Bearer with the right token
  → 202 / 200, wrong token → 401, token unset → 401; `authSweep` still passes
  (a token route with no token is still a bare 401); the GET with a session is
  200 `{ run: null }` on a fresh process. No sleeps — await the run.

### RI-2 — CLI: `reindex` command and post-push remote reindex
- `server/src/cli/library.ts`: `remoteReindex({ apiUrl, token, fetchImpl, pollMs,
  timeoutMs, log })` exported for tests: POST `?async=1` with Bearer, accept
  202/200, poll GET until `done`/`failed`, return the run; a non-2xx or a
  timeout becomes an `Error` with the status and body excerpt.
- `push`: after `pushLibrary()` succeeds, if `LIBRARY_API_URL` and
  `LIBRARY_REINDEX_TOKEN` are set and `--no-remote-reindex` is absent, run
  `remoteReindex` and print `remote catalog reindexed (N entries, Xs)`; a
  failure is printed as a warning and makes the exit code non-zero (the push
  itself already happened — say so). Without the env, print one line naming
  the two variables instead of today's "hit Reindex in the app".
- New command `reindex`: remote when the env is set; otherwise local
  `reindexCatalog()` when the DB is reachable; otherwise the same one-line hint.
  Usage text updated.
- Tests (`server/src/cli/library.test.ts`): fake `fetchImpl` sequences —
  202 then running→done; 202 then failed; 401; timeout — with `pollMs: 0`.

### RI-3 — app: Account "Library index" card and copy
- `src/lib/libraryCatalog.ts`: `requestReindex()` → POST `?async=1`, then poll
  `GET /api/library/reindex` (2 s, via an injectable `wait` for tests) until
  settled; returns the run; `invalidateCatalogCache()` on `done`.
  `reindexStatus()` → the GET.
- `src/views/AccountView.vue`: admin-only card after the Account card. Heading
  `Library index` (blo-type-section). One line of help: "Rebuilds the catalog
  from the bucket. Run it after a push from the command line." Last-run line:
  `Last reindexed <date time> by <actor> · <N> entries` / `Failed <date time>:
  <error>` / `Never run since the API last started`. Button `Reindex now`
  (`.blo-act.blo-act--write`), disabled while running, label `Reindexing…`;
  result replaces the last-run line; errors in the existing `.token-error`
  style with `role="alert"`.
- `src/views/KnowledgeBaseView.vue`: the admin empty-state sentence points at
  the Account page ("…push a dataset and reindex from Account.").
- Tests in `src/views/__tests__/AccountView.spec.ts` (card hidden for role
  `internal`; shown for `admin`; click → running → done line; failure → alert)
  and `src/lib/__tests__/libraryCatalog.spec.ts` for the polling helper.

### RI-4 — ops and docs
- Railway: set `LIBRARY_REINDEX_TOKEN`; deploy the API (`railway up` from
  `server/` on a clean tree); verify `GET /api/library/reindex` with the token.
- `docs/DATA-AND-DEPLOY.md` § 6 (deploy order items 2–4 and the "Local push
  reindexes only when…" paragraph), the checklist, § 10's reindex line, and the
  Railway variables table gain the token and the new flow. Note the 504.
- `TODO.md` current task; this spec's "Done" section with measurements.

## Done

### RI-1 — server (2026-12-05)
`server/src/services/reindexRun.ts` (run record, `performReindex`, `startReindex`,
`currentRun`, `awaitReindex`, registered with the detached-work harness),
`requireInternalUserOrReindexToken` in `middleware/requireInternalUser.ts`,
both reindex routes mounted above the router guard in `routes/libraryCatalog.ts`.
Sync path unchanged (`200 { indexed, collisions }`, awaits a run already in
flight); `?async=1` → `202 { run, started }`; `GET` → `{ run }`. Token callers
audited as `reindex-token`, `userId: null`; the async audit row is written at
accept time with the run id as target. Tests: `routes/libraryReindex.test.ts`
(11), `authSweep` gains the GET as a canary. Server suite 3,403 → 3,423.

### RI-2 — CLI (2026-12-05)
`remoteReindex()` + `remoteReindexTarget()` in `cli/library.ts`; `push` ends
with the remote reindex when `LIBRARY_API_URL` + `LIBRARY_REINDEX_TOKEN` are
set (`--no-remote-reindex` opts out; a failure is a warning and a non-zero exit
that says the push itself succeeded); new `reindex` command. 8 CLI tests with a
scripted fetch and `pollMs: 0`. Measured against the local API:
`npm run library -- reindex` → `remote catalog reindexed (110 entries, 20.1s)`;
wrong token, no token and `Basic` all answer a bare 401.

### RI-3 — app (2026-12-05)
`requestReindex()` is start-and-poll (injectable wait), `reindexStatus()` added,
`ReindexRun.id` is the server's UUID string. Account → "Library index" card
(admins): help line, last-run line, `Reindex now` (`.blo-act.blo-act--write`;
the card's scoped button rules now exclude `.blo-act` so the shared look wins).
Empty-library copy on the landing points at Account. Verified in Playwright on
the local stack: click → `Reindexing…` with the button disabled → `Last
reindexed 12/5/2026, 4:28:07 AM by dev-admin · 110 entries`. Client suite
2,615 → 2,628 (+6 recentActivity below).

### RI-4 — ops and docs (2026-12-05)
`LIBRARY_REINDEX_TOKEN` set on the Railway service with `--skip-deploys` (43
chars, base64url). Runbook § 6 rewritten around the three ways to reindex, the
Railway-host-not-proxy rule and the 504; the users-CLI TTY gotcha corrected;
checklist and § 10 updated. TODO carries the task. Deployed 2026-12-05:
frontend by Netlify from `0cd65d3` (chunks `KnowledgeBaseView-BriFU-dS.js`,
`AccountView-BSy9Q_Mg.js` carry the new copy); API by Nick's `railway up`
(deployment `56d820dd`, SUCCESS 04:55 -05:00). Production verification:
`GET /api/library/reindex` with the token → `200 { run: null }` on the fresh
process, wrong token → bare 401; `npm run library -- reindex` with
`LIBRARY_API_URL` = the Railway host → `remote catalog reindexed (110 entries,
30.8s)`; Account card as `nick` then read `Last reindexed 12/5/2026, 5:07:21 AM
by reindex-token · 110 entries`.

### Landing: one "Recently changed" list (Nick, 2026-12-05)
`src/lib/recentActivity.ts` merges catalog rows (newest bucket object) and
audit edits per entry: the newer time wins, the person is named only when
their edit IS the latest change (an upload and its audit row within 60 s count
as one event), own latest changes hoisted (3) and marked, 8 rows. Replaces
"Recently edited" + "Most recent items"; `recentlyEdited()` and
`recentlyUpdated()` deleted with their specs.
