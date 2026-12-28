# Adding data, and shipping it

Written 2026-10-06 after a cutover that went badly in four separate ways. Every
rule below is here because something broke, and the cost is named so the rule
is arguable rather than cargo-culted.

Companion docs: `DEPLOY.md` (infrastructure), `GIT-HISTORY.md` (rewrites).

---

## 0. The one fact that changes everything

**There is ONE bucket.** `blo-library` is shared by local dev and production.
There is no staging bucket.

So `npm run library -- push` from a laptop **is a production data change.** It
is not a local test. Treat every push the way you would treat a deploy.

What saves you: B2 has default-on versioning, so every overwrite keeps the
prior version. Nothing is unrecoverable. But "recoverable" is not "harmless" —
see §2.

The local stack, by contrast, has **no database** unless you give it one.
Without `DATABASE_URL`, the server logs *"library features disabled, public map
unaffected"* and you get the public map only — no catalog, no layers, no
working sets, no login. A local Postgres also needs SSL off; the pool asks for
SSL and a stock local server refuses, which surfaces as
*"The server does not support SSL connections"*.

---

## 1. Before any push: run `status` and READ it

```bash
cd server
npm run library -- status --dir <tree>
```

`status` is read-only and prints exactly what `push` would do, in four
sections: **Changed (size differs)**, **Local only**, **Remote only**,
**Remote strays**.

**`push --dir X` pushes the ENTIRE tree under `X/library` — not just the part
you were thinking about.** This is the mistake that cost the most today:
`--dir` was pointed at `library-staging/push`, believed to hold nine new
datasets. It was a stale **218-file full library tree** from weeks earlier. The
push uploaded 68 files: the 18 intended, plus **50 that overwrote that
morning's metadata work** — stripping `whatItAnswers`, `dates` and
`provenance` from 48 manifests and reverting two wiki pages.

`status` listed all 50 under "Changed". They were on screen and went unread.

**Rule: if "Changed" contains anything you did not deliberately edit, stop.**
A push that adds files shows them under "Local only". "Changed" means you are
overwriting something that already exists, and that is where the damage lives.

---

## 2. Pushing new data: build a tree that contains only what you are adding

Do not push a mirror, and do not push a tree that accumulated history. Stage a
clean tree holding exactly the entries you mean to publish:

```
<staging>/library/datasets/<slug>/meta.json
<staging>/library/datasets/<slug>/<file>.csv|.geojson
```

The local mirror (`server/library-data/library`) is **not** a staging tree. It
also contains ~241 locally-generated files — `derived/` text extracts, place
reports, `place-index.json` — that have no business in the bucket.

### Recovering from a bad push

The mirror holds the pre-push state (it syncs from the bucket at boot, so it
predates your mistake). So:

1. `status --dir server/library-data` to list what differs.
2. Extract just the "Changed" paths and copy those files from the mirror into a
   **minimal restore tree** — only those paths, nothing else.
3. `push --dir <restore-tree>`.

This restores the clobbered bytes without publishing the mirror's derived
junk. Today that was 50 files, and it worked.

**Push is resumable.** The first restore attempt died mid-stream
(*"non-retryable streaming request"*) after 22 of 50 files. Re-running
uploaded the remaining 28 and skipped the 22 — unchanged files are skipped by
size, manifests by content. A failed push is never a reason to start over.

---

## 3. Turn remediation OFF before anything that restarts the server

```bash
# local: server/.env          prod: railway variables --set
LIBRARY_REMEDIATE=0
```

The dev server runs under `tsx watch`. **Every server-file save restarts it,
every restart reindexes, and reindex runs model remediation against the real
bucket.** An agent working on server code for three hours therefore wrote 49
entries and spent **~$2** that nobody chose to spend.

Worse, it is easy to leave armed: the flag gets parked during work and removed
at the end, so the *next* restart resumes spending.

Turn it off at the start of any session that touches server code. Turn it on
deliberately, watching it.

**It also produces wrong values that need review**, which is by design
(apply-then-verify) but still needs a human:
- `msha-mines` read `covers: 1970` from *"every mine recorded since 1970"* — a
  start year taken as the whole covered period.
- `regrid-parcels` read `published: 2026-10` from *"Updated: continuous, with
  ownership refreshed daily"* — a **cadence**, which explicitly says there is
  no single publication date.

**A date does not drain the way a prose field does.** `whatItAnswers` filled 40
of 45 gaps; `covers` filled 8 of 45 and `published` 7 of 45, because the
material simply does not say. A declined field stays a candidate, so **every
reindex pays to ask the same ~37 entries again**. The fix is a recorded
decline; until then, watch the spend on repeat reindexes.

---

## 4. What the layer pipeline will actually accept

Check these **before** downloading 186 MB of anything.

| Constraint | Value | Where |
|---|---|---|
| Geometries | `county`, `point`, `line`, `state` — **no polygon** | `LAYER_GEOMETRIES` |
| Max features | 20,000 | `LAYER_MAX_FEATURES` (`envInt`) |
| Max vertices | 500,000 | `LAYER_MAX_VERTICES` (`envInt`) |
| Layers per dataset | **one** (`meta.layer`, singular) | `parseLayerBlock` |
| Tabular formats | `csv`, `tsv`, `json`, `geojson` | `TABULAR_EXTENSIONS` |

**Polygons cannot be ingested.** Solar PV (6,611 polygons) and Superfund site
boundaries (2,114) are both blocked. Centroid-reducing them is the wrong fix
for both: a Superfund site's *boundary is the finding*, and a solar array's
area is its capacity.

**One dataset declares one layer, with one `valueKey`.** A 28-column county
table yields exactly one map layer; the other 27 columns are readable through
`/api/library/data/:slug/rows` but cannot be layers, nor terms in a weighted
index. This is the sharpest limitation on building composite analyses from rich
sources.

**Measure vertices exactly. Never extrapolate from an average.** Transmission
lines average 30.1 vertices/feature, which badly understates high-voltage
lines. Estimating "220 kV+ will fit" gave ~325,000; the real count was
**721,877** — 1.4× over the cap. The caps refuse on the real number.

```
345 kV+      3,477 features    331,344 vertices   fits
220 kV+     10,782 features    721,877 vertices   does NOT fit
national    94,619 features  2,852,404 vertices   analysis input only
```

**The caps bound what the API SHIPS, not what a batch pass can compute.** Both
are `envInt`, so a local CLI run can exceed them deliberately. Hold the full
national file for analysis and ingest a subset for display.

### Layer-block fields that are easy to miss

`LayerBlockCommon` requires **`name`, `description`, `source`, `year`** on every
block. Omit any and `parseLayerBlock` rejects the layer — and the symptom is an
**empty map with no error**, which is near-impossible to debug from the UI. The
dashboard's central dataset shipped this way and would not have drawn.

`missing: { zero, absent, note }` is optional, on a county block and on each
measure. It says what a stored 0 and an absent county mean when the plain
reading (0 is a value, absent is no data) is wrong or needs a reason. A measure
does not inherit it. `absent: "zero"` reaches only the states or counties the
manifest's own `coverage` names, so state one. See
`specs/missing-values-2026-12-27.md`.

GeoJSON gets synthesised columns: **`_lat` / `_lng`** for points, **`_path`**
for lines. Use those as `latKey`/`lngKey`/`pathKey`.

Validate before pushing — required keys per geometry, and that `layer.file`
exists on disk.

---

## 5. Cleaning federal data: three traps

**Sentinels.** Federal sources write absence as a value: numeric `-999999`
(also `-99999`, `-9999`) and text `NOT AVAILABLE` / `UNKNOWN` / `N/A`. Blank
them **at staging**, so the file on disk is what the map draws.

> Transmission `VOLTAGE` carried `-999999` on **14,248 of 94,619 features
> (15%)**. Left alone, a seventh of the national grid reads as a real negative
> voltage in any filter or voltage-weighted analysis.

**Dates come in three spellings**, and a parser keyed on one silently drops the
others:
- **epoch milliseconds** (ArcGIS default) — transmission `SOURCEDATE`,
  Superfund `LAST_CHANGE_DATE`
- **bare integer year** — `p_year` 1985..2025 on solar and wind
- text

Also treat epoch 0, `1899-12-30` and `1970-01-01` as absent, not as real dates.

And read what a date *means*: Superfund's `ORIGINAL_CREATION_DATE` is when the
**GIS record** was created, not when the site was contaminated. A date can be
precise and answer a different question than the reader assumes.

**Reporting bias — the trap that silently produces a false map.** A dataset
aggregated from state programs is not a national census:

```
RE-Powering brownfields:  WI 33,779   MN 24,885   FL 21,328   NJ 15,655
                          ...   TN 421
```

Four states are 50% of the layer. **Wisconsin is not 80× more contaminated
than Tennessee — it reports more.** A choropleth of raw counts would conclude
the upper Midwest is the most poisoned part of the country and that Memphis is
nearly clean. Normalise (per capita, per sq mi, within-state) or restrict to
one program. Nothing in the file warns you.

**Blank is not zero.** CEJST's `HRS_ET` redlining flag is blank where no HOLC
map ever covered the tract — only ~200 cities were mapped, so **only 213 of
3,234 counties (7%)** have any scored tract. Counting blank as zero would
declare 93% of US counties free of redlining. Blank leaves the denominator, and
the denominator ships as its own column.

**Aggregate population-weighted.** Rolling tracts to counties by plain mean
gives a 40-person rural tract the same weight as a 6,000-person urban one.
Weight by tract population, and state the lost resolution in the manifest.

### Federal sources disappear

Two sources cited in the planning workbook no longer resolve at all:
`static-data-screeningtool.geoplatform.gov` (CEJST/Justice40) and
`maps.nccs.nasa.gov`. The HIFLD transmission layer is titled "(Archive)".

This is the argument for the bucket-first library rather than a nuisance. Hold
our own copy; never point a dashboard at a live federal endpoint.

When a source is gone, **look for an archive of the original before accepting a
substitute.** Esri preserved CEJST itself (`usa_november_2022`), which is
strictly better than swapping in EJScreen — same definitions, same thresholds,
no silent change in what the layer means. Record the substitution in
`meta.substitution` so a reader meets it, not just a committer.

`eersc.usgs.gov` serves an **expired TLS certificate**. Do not `curl -k`
provenance you intend to cite; find a mirror with a valid chain.

ArcGIS hosts 403 urllib's default user agent — send a real `User-Agent`.

---

## 6. Deploy order

**Set flags → restore/push data → merge → reindex.**

**Since 2026-12-25 a merge to `main` deploys the API as well as the frontend.**
The `blo-map-api` Railway service is connected to this repository (branch
`main`, Root Directory `/server`), so Railway builds every push to `main`.
Before that the service had no GitHub connection and only moved on a manual
`railway up` — on 2026-10-07 production was found running API code from
2026-09-22, two phases behind the frontend, for exactly that reason.

Three things to know about the automatic deploy:

- **Only a change under `server/` redeploys the API** (watch pattern
  `/server/**`). A docs or frontend merge rebuilds Netlify alone.
- **A deploy does not take the API down.** The service has a healthcheck on
  `/api/health` (timeout 600 s): the old container keeps serving while the new
  one builds and syncs the bucket mirror (about three minutes), and stops only
  once the new one answers. Measured 2026-12-25: new container listening at
  07:48:19 UTC, old one stopped at 07:48:25. A build or boot that never
  answers fails the deployment and leaves the old one running.
- **The API has not been deploying by itself.** Since the service was
  connected to GitHub on 2026-12-25, three merges that changed `server/` (a
  rebase-merge on 2026-12-26 and two squash merges after it) produced no
  deployment and no skipped one; each was deployed by hand with "Deploy
  latest commit". The watch pattern is as Railway documents it, so the likely
  cause is that autodeploy is not enabled on the service, or the Railway
  GitHub App has a pending permission request for this repository — check
  Service → Settings → Source, and GitHub → Settings → Applications → Railway.
  Until that is fixed, **after every merge that touches `server/`, deploy the
  latest commit from the Railway dashboard and confirm a new deployment.**
- **A library login for testing exists:** `claude-test`, role `internal`,
  created 2026-12-26 for automated checks of the live site. Its password is
  not in this repository. Disable it with `npm run users -- disable claude-test`.
- **A bad merge that does boot goes straight to the API.** Roll back from the
  Railway dashboard (Deployments → the previous one → Redeploy).

The manual upload still works, for a hotfix that is not on `main`:

```bash
cd server && railway up --service blo-map-api --detach   # from server/, not the root
railway status                                            # confirm a new deployment appeared
```

**`railway up` DOES honour `.gitignore`** (CLI 4.30.1 — there is a
`--no-gitignore` flag to turn it off; this doc said the opposite until
2026-10-20, and it was never true of this CLI). That is load-bearing, not a
detail: `server/library-data` is the bucket mirror and is **412 MB**. Ignored,
the upload is a few MB; unignored it is ~423 MB and Cloudflare 413s it. From
the repo ROOT it packs ~389 MB regardless, because `public/datasets` is
tracked. So: run it from `server/`, and before you run it confirm the four
paths that must not ship are ignored —

```bash
git check-ignore -v server/library-data server/node_modules server/dist server/.env
```

**Did it actually deploy? You cannot tell from the API.** Two things that
look like controls are not:

- `/api/health` returns `{"status":"ok"}` on old and new code alike.
- **A route that only the new code has returns 401, and so does a route that
  exists nowhere.** A gate in front of `/api/*` answers before routing, so
  401-vs-404 cannot tell you whether a new route shipped. Measured
  2026-10-20: `/api/chat-context` (new), `/api/working-sets` (old) and
  `/api/definitely-not-a-route-xyz` (never existed) all returned 401.

Read the deployment itself instead — the build URL the upload printed, or:

```bash
railway status --json   # latestDeployment.status, and its commit/message
```

### Did the FRONTEND deploy? Two false signals there too

- **The bundle hash will not match your local build.** `VITE_API_URL` is
  inlined at build time and Netlify's value differs from yours, so
  `index-<hash>.js` legitimately differs. A mismatch proves nothing.
- **Most views are lazy chunks**, so a string from a new page is NOT in
  `index-*.js` — grepping the live index bundle for it reports a confident
  false negative. (Measured 2026-10-20: polled "What chat is given" for seven
  minutes and never saw it; it lives in `ChatContextView-<hash>.js`.)

What does work: the **route table** is in the index bundle, so the lazy
import path is there as a string. Grep for the view's NAME.

```bash
js=$(curl -s https://map.blacklandownership.com/ | grep -o 'assets/index-[A-Za-z0-9_-]*\.js' | head -1)
curl -s "https://map.blacklandownership.com/$js" | grep -c ChatContextView   # 2 = new code is live
```

1. **`LIBRARY_REMEDIATE=0` on Railway** before the API redeploys (§3).
2. **Push data and verify `status` is clean.** A deploy re-syncs prod's mirror
   from the bucket but does **not** reindex, so prod's catalog keeps its
   existing rows. **The first reindex after a bad push is what publishes the
   damage** — so the bucket must be right before anyone touches Reindex.
3. **Merge to `main`.** Netlify rebuilds the frontend; Railway rebuilds the API
   (Root Directory = `server`).
4. **Reindex production.** Data needs no build and no deploy — it is bucket
   content. Only code changes need a deploy. See "Reindex after a push" below:
   with the two variables set, `push` does this step for you.

Local `push` always reindexes **the catalog its `DATABASE_URL` points at** —
from a laptop that is your local Postgres, never production. Production is
reindexed through its API route, and only through it (the running host must
also re-sync its file mirror and drop its caches, which a direct database write
would skip).

### Reindex after a push (RI-1..4, 2026-12-05)

There is no Reindex button in the main navigation (it went in the phase 6
cutover); the route is `POST /api/library/reindex`. Three ways to call it:

1. **From `push`, automatically.** Put these in `server/.env` (laptop) or the
   CI secrets:
   ```bash
   LIBRARY_API_URL=https://blo-map-api-production.up.railway.app   # the Railway host, NOT the Netlify proxy
   LIBRARY_REINDEX_TOKEN=<the value set on the Railway service>
   ```
   `push` then ends with `remote catalog reindexed (N entries, Xs)`. Opt out of
   one push with `--no-remote-reindex`.
2. **By hand, no push:** `cd server && npm run library -- reindex` (same two
   variables; without them it reindexes the local catalog instead).
3. **In the app:** Account → Library index → **Reindex now** (admins). It shows
   the last run — who, when, how many entries — and polls until done.

Machines authenticate with `Authorization: Bearer $LIBRARY_REINDEX_TOKEN`;
people with their session. The token is accepted on the two reindex routes
only, and is switched off entirely when the variable is unset on the server.
Rotate it with `railway variables --set LIBRARY_REINDEX_TOKEN=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')`.

Why the Railway host: a synchronous reindex takes ~30 s and the Netlify `/api/*`
proxy gives up at ~28 s with a **504 while the server finishes anyway**
(2026-12-05). The CLI and the Account button use `?async=1`, which answers
`202 { run }` at once; `GET /api/library/reindex` reports the run
(`running` → `done` with `indexed`, or `failed` with `error`). A start while a
run is in flight joins it rather than doubling the work.

The same limit cuts long **chat** streams: a 40 s turn finishes on the server
and is saved to the thread, but the browser's stream ends before the final
event and the page said "The answer stopped before it finished" (2026-12-08).
The client now recovers — "Still answering…" and a poll of the saved thread —
but the real fix is to stop proxying: `api.blacklandownership.com` (CNAME at
GoDaddy → the Railway target shown under the service's Custom Domains; added
2026-12-08) is the same site as `map.`, so the SameSite=Lax session cookie
rides along with no cookie-domain setting. Then set Netlify `VITE_API_URL` to
`https://api.blacklandownership.com` with "Clear cache and deploy site", and
`TRUST_PROXY_HOPS=1` on Railway (one hop without Netlify). `OAUTH_ISSUER`
stays on the railway.app host — MCP clients were registered against it.
**Done 2026-12-08:** certificate issued ~12 min after the records landed, the
site now calls `api.blacklandownership.com` directly, a synchronous reindex
returns `200 {indexed}` in 15 s with no proxy in the way. The `netlify.toml`
`/api/*` rule stays as a fallback for anything still holding the old bundle.

### Filling in missing dates before you push (DW-7)

`npm run library -- dates --dir <tree> [--apply]` reads every shaped manifest
(`datasets` and `sources`) and reports, per entry: the stated `dates.covers` /
`published` / `fetched`, `layer.year`, any date-shaped text found in
`lineage`/`description`/`source.replication.slices[].fetchedAt`, and what
`--apply` would write. It never overwrites a stated value.

```bash
cd server
npm run library -- dates --dir <tree>            # report only — read it first
npm run library -- dates --dir <tree> --apply     # writes, then prints what it wrote
npm run library -- status --dir <tree>            # "Changed" must be EXACTLY the manifests just written
npm run library -- push --dir <tree>              # reindexes production when the two §RI-1..4 variables are set
```

`--apply` writes only three things, and only into an ABSENT field:

- `dates.covers` from `layer.year`, when there is a layer block;
- `dates.fetched` from the newest `source.replication.slices[].fetchedAt`;
- `dates.published`, ONLY from a single unambiguous publish/release/as-of/
  archived date in the text — never a guess. A recognised federal slug
  (the `FEDERAL_DATES` table in `server/src/cli/dates.ts`) fills in a
  hand-checked date instead wherever the generic rule cannot derive one.

`published` is the field this pass barely moves — as of 2026-12-08 it filled
on exactly 1 of 58 shaped manifests (the one with a federal `published`
entry). That is expected, not a bug: a release date is never IN the bytes
(§0's rule, restated for this field specifically), so most rows stay in the
report's "Needs a human" list for `published` even after `--apply` has run.
`covers` and `fetched` do much better, because both are facts the manifest
can already prove to itself.

Run `status` right after `--apply` and read it the §1 way: "Changed" must be
exactly the manifests the table said it wrote, nothing else.

### Railway

`railway run` executes **locally** with prod env injected, so
`postgres.railway.internal` does not resolve and any DB command fails. To run
against prod's database, run **inside** the container:

```bash
railway ssh --service blo-map-api
npm run users -- list
npm run users -- reset-password <username>
```

`reset-password` and `create` prompt for a hidden password; an empty answer
generates 16 chars of base64url and prints it once. The prompt needs a
terminal: `railway ssh -- node dist/cli/users.js reset-password nick` (command
attached) prints only "Postgres store ready" and exits without resetting
anything (2026-12-05). Open the shell first, then run the command inside it.

Two separate auth surfaces, easily confused:
- **site gate** — `POST /api/auth`, env `BETA_PASSWORD` / `STAGING_PASSWORD`
- **library login** — `POST /api/login`, a `library_users` row in Postgres

The beta gate alone does not reach datasets, layers or working sets.

### Railway variables: which model answers which route (P16-6, P16-6b)

One variable per route, and a model id that carries its provider —
`anthropic:claude-sonnet-5`, `coop:tinfoil/deepseek-v4-1-flash`. A bare id
means `anthropic:`, so every value already set on the service keeps working.
Use **canonical** ids: the co-op lists its aliases (`deepseek-flash-tee`,
`glm-tee`) as separate model ids and nothing resolves them, so an alias makes
the served-model check report a mismatch on every call.

| Variable | Default | What it moves |
|---|---|---|
| `LIBRARY_CHAT_MODEL` | `anthropic:claude-sonnet-5` | `/chat`, the library's conversation |
| `LIBRARY_ASK_MODEL` | `anthropic:claude-sonnet-5` | `/ask` |
| `ASSISTANT_MODEL` | `anthropic:claude-sonnet-5` | the single-shot passes: annotation, filing suggestion, link prune, compaction |
| `PUBLIC_CHAT_MODEL` | `anthropic:claude-haiku-4-5` | the public map (`POST /api/chat`) |
| `LIBRARY_CHAT_MAX_TOKENS` | `4000` | that route's output ceiling per call |
| `LIBRARY_ASK_MAX_TOKENS` | `1500` | " |
| `ASSISTANT_MAX_TOKENS` | `1500` | " (only for a pass that names no cap of its own) |
| `PUBLIC_CHAT_MAX_TOKENS` | `2048` | " (both of the public map's calls) |
| `MODEL_FALLBACK` | unset | the shared default: who catches a route that names no fallback of its own |
| `LIBRARY_CHAT_FALLBACK` | unset | `/chat`'s own fallback — overrides `MODEL_FALLBACK` when set |
| `LIBRARY_ASK_FALLBACK` | unset | `/ask`'s own fallback — overrides `MODEL_FALLBACK` when set |
| `ASSISTANT_FALLBACK` | unset | the single-shot passes' own fallback — overrides `MODEL_FALLBACK` when set |
| `PUBLIC_CHAT_FALLBACK` | unset | the public map's own fallback — overrides `MODEL_FALLBACK` when set |
| `INFERENCE_COOP_API_KEY` | unset | required when any route or any fallback names `coop:` |
| `LIBRARY_CHAT_MAX_ROUNDS` | `6` | `/chat`'s model rounds per turn (P16-15; `docs/CHAT.md` §1) |
| `LIBRARY_CHAT_MAX_TOOL_CALLS` | `12` | `/chat`'s tool calls per turn (P16-16) |
| `BRAVE_SEARCH_API_KEY` | unset | enables `web_search` in chat and Ask; absent, the tool is not offered |
| `INFERENCE_COOP_BASE_URL` | `https://gateway.inference.coop/v1` | the gateway |

Three things worth knowing before moving a route:

- **Raise the cap with the model.** On an open model `max_tokens` is spent by
  the thinking as well as the answer — P16-0 watched two co-op models spend a
  whole 300-token cap on reasoning and return empty text — so a co-op route
  wants a *higher* ceiling than the same route on Claude, not the same one.
- **The fallback is checked per route, then shared.** `resolveRoute` reads
  that route's own fallback variable (`LIBRARY_CHAT_FALLBACK`, …) first; if
  that is unset, it reads `MODEL_FALLBACK`; if that is also unset, the route
  has no fallback. A paused budget, a rate limit, an unavailable provider or a
  timeout re-sends the same request once to whichever one that resolves to,
  on any round of a turn, and the stored answer records that it fell back
  (`meta.served.fellBack`). Nothing else is retried: a refused key is a
  failure a second provider reproduces, slower. With no fallback a paused
  budget reaches the reader as *"The assistant's monthly allowance with its
  provider is used up."* A fallback naming the same provider and model as the
  route's own primary is ignored — asking the same model again is a retry,
  not a fallback.
- **Why per-route (P16-6b):** `MODEL_FALLBACK` is one variable shared by every
  route. That is fine only as long as no route's own PRIMARY is the model you
  want the others to fall back to. Put the assistant route on the co-op with
  `MODEL_FALLBACK=anthropic:claude-sonnet-5` and the library chat and Ask
  routes — already on Claude — are left with no co-op safety net, because
  they share that one variable with the assistant route. The per-route
  variables break the tie: set one only where a route needs a fallback other
  than the shared default.
- **The boot gate names the route and the slot.** The server refuses to start
  when a configured route's provider — primary OR fallback — has no key,
  naming which route, whether it's the route's own model or its fallback, and
  which variable to set. `ANTHROPIC_API_KEY` is no longer unconditional: a
  deployment with every route on the co-op boots with `INFERENCE_COOP_API_KEY`
  alone. A configured fallback with no key for its provider is caught at boot
  rather than during the outage it exists for.

**The recommended production recipe (P16-14, decided 2026-11-27):**

```
ASSISTANT_MODEL=coop:tinfoil/deepseek-v4-1-flash
ASSISTANT_FALLBACK=anthropic:claude-sonnet-5
LIBRARY_CHAT_MODEL=anthropic:claude-sonnet-5
LIBRARY_CHAT_FALLBACK=coop:tinfoil/deepseek-v4-1-flash
LIBRARY_ASK_MODEL=anthropic:claude-sonnet-5
LIBRARY_ASK_FALLBACK=coop:tinfoil/deepseek-v4-1-flash
PUBLIC_CHAT_MODEL=anthropic:claude-haiku-4-5
PUBLIC_CHAT_FALLBACK=coop:tinfoil/deepseek-v4-1-flash
```

**What production runs today (deployed 2026-11-28, `a7e109e`):** every route's
primary is still Claude — `ASSISTANT_MODEL=anthropic:claude-sonnet-5` with
`ASSISTANT_FALLBACK=coop:tinfoil/deepseek-v4-1-flash`, the other three routes
as in the recipe — plus `LIBRARY_CHAT_MAX_ROUNDS=10`, `LIBRARY_CHAT_MAX_TOOL_CALLS=24`,
`INFERENCE_COOP_API_KEY` and `BRAVE_SEARCH_API_KEY`. Moving the single-shots to
the co-op is the one remaining step of the recipe; it waits on the Sonnet re-run
over the new loop (spec § "After the nine fixes"). Variables were set with
`railway variables --skip-deploys` and shipped by one `railway up`.

The single-shot assistant passes move to the co-op (cheap, high volume, each
call independent) with Claude behind them; the library chat and Ask stay on
Claude (quality-sensitive, conversational) but gain the co-op as *their*
fallback — the gap P16-6b closes, and exactly the case an Anthropic credit
outage would otherwise hit with no net. `MODEL_FALLBACK` is deliberately left
unset in this recipe: every route already names its own.

**Rollback is unsetting the route's variable.** Delete
`LIBRARY_CHAT_MODEL` (or set it back to `anthropic:claude-sonnet-5`) and the
route is on Claude at the next restart — no redeploy, no code change. The same
goes for a fallback: delete `LIBRARY_CHAT_FALLBACK` and that route falls back
to `MODEL_FALLBACK` (or to nothing) instead. Nothing else moves: the variables
are per route by design, so a bad co-op run on the library chat never touched
Ask or the public map.

---

## 7. Push protection: squash before you rewrite

GitHub scans the **whole ref**, so a secret committed and later redacted still
blocks the push.

**If HEAD is already clean, squash instead of rewriting.** The blocked branch
carried a third party's Mapbox token in a saved copy of their page (introduced
2026-09-06, redacted 2026-09-22) — so the blob existed only in intermediate
commits. One commit containing HEAD's tree has nothing to find:

```bash
git checkout -b prod-cutover origin/main
git merge --squash <branch>
# verify the staged tree is identical before committing:
#   git write-tree  ==  git rev-parse <branch>^{tree}
git commit
```

No `filter-repo`, no force-push, no rewriting published history. The full
commit-by-commit history stays on the original branch locally.

Confirm which locations GitHub flagged. It lists **all** of them; if HEAD were
carrying the secret it would say so.

**Never use GitHub's "allow this secret" link.** It permanently whitelists
publishing a credential — here, somebody else's. See `GIT-HISTORY.md` for the
rewrite path when a squash will not do.

---

## 8. Repo gotchas

**`grep` silently skips `server/src/services/libraryTabular.ts`.** It contains
4 deliberate NUL bytes as cache-key separators (`` `column\0${column}\0…` ``),
which is sound practice — NUL cannot appear in a column name, so the key is
unambiguous. But `file` reports the source as binary data and grep returns
nothing at all. Search it with `grep -a`.

Anyone grepping for `_lat`, `_path` or `FeatureCollection` gets zero hits and
concludes GeoJSON is unsupported. It is supported.

---

## Checklist

Adding a dataset:

- [ ] `LIBRARY_REMEDIATE=0` set if touching server code
- [ ] Geometry is county/point/line/state
- [ ] Features ≤ 20,000 and vertices ≤ 500,000, **counted not estimated**
- [ ] Layer block has `name`, `description`, `source`, `year`
- [ ] GeoJSON uses `_lat`/`_lng` or `_path`
- [ ] Sentinels blanked; subsets applied in the staged file itself
- [ ] Dates parsed for all three spellings; semantics checked
- [ ] Aggregations population-weighted; blank ≠ zero; denominators shipped
- [ ] Reporting bias assessed and documented
- [ ] Staging tree holds **only** the new entries
- [ ] `status` run and **"Changed" section read line by line**
- [ ] `push`, then verify `status` is clean
- [ ] Reindex production — automatic from `push` when `LIBRARY_API_URL` and
      `LIBRARY_REINDEX_TOKEN` are set; else `npm run library -- reindex`, or
      Account → Reindex now. Then check `/api/layers/internal` lists the layer

---

## 9. Working sets and saved views — two objects, not one

A **working set** is the compound data object: datasets + layers + derived
columns. A **saved view** is what *presents* it — framing and presentation.
Nick's framing: *"working set can be the noun that a saved view presents."*

**Creating a set is not enough to see anything.** `/views/<set-slug>` returns
*"There is no saved view called …"*, because a set is not a view. A view has to
point at the set through its optional `workingSet` field; `ViewRedirect` renders
`WorkingSetWorkspace` only when `view.workingSet` is present.

They also **share one slug namespace**, so a view named after its set gets `-2`.

### Three steps

```bash
# 1. the set — datasets are catalog slugs, layers are `internal-<slug>`
POST /api/working-sets
{ "name": "...", "purpose": "...",
  "datasets": ["redevelopment-sites","cejst-county-burden"],
  "layers": ["internal-redevelopment-sites","internal-transmission-345kv"] }
#    → { "slug": "redevelopment-dashboard" }

# 2. the view that presents it
POST /api/views
{ "name": "...", "type": "map", "workingSet": "redevelopment-dashboard",
  "results": [],
  "state": { "layers": [], "filters": [], "limit": null, "regionStates": [],
             "prompt": "", "viewport": { "center": [-90.05, 35.12], "zoom": 4.2 },
             "pointLayers": [{ "id": "internal-power-plants", "name": "Power plants" }] } }
#    → { "slug": "redevelopment-dashboard-2" }

# 3. open the VIEW's slug, never the set's
/views/redevelopment-dashboard-2
```

### The lifecycle: a set is private until you publish it (DP-B1)

`POST /api/working-sets` makes a **draft**. A draft lives at
`library/drafts/<your user id>/<slug>/` — the same directory layout a
published set has, so publishing is a file move and not a rewrite — and it
has **no catalog row at all**. That absence is the privacy: there is no row
for a search to match, a facet to count or a list to show, and the reindex
walks past `library/drafts/` the way it has walked past `library/derived/`
since P5-46. The library CLI ignores it on both sides, so `pull` never
downloads one and `push --delete` never deletes one as a stray.

```bash
POST   /api/working-sets                    # → a draft, with a share link
POST   /api/working-sets/<slug>/publish     # body: purpose, whatItAnswers (both required)
POST   /api/working-sets/<slug>/unpublish   # owner or admin → back to a draft
POST   /api/working-sets/<slug>/archive     # status flips in place; the link keeps working
POST   /api/working-sets/<slug>/restore
DELETE /api/working-sets/<slug>             # a DRAFT only, owner only
POST   /api/working-sets/<slug>/undelete    # within a day
GET    /api/working-sets[?status=…]         # published + your own drafts
```

- **Publishing requires both lines.** A save asks for neither; publishing says
  "the team should use this", and a reader cannot judge that without knowing
  what the set is for and what it answers. If another published set already
  holds exactly the same datasets and layers, publish answers **409** naming
  it — `force: true` is the second answer.
- **A published set is never deleted.** `DELETE` on one is a 409 saying to
  archive it. Archiving flips `status` in place: the row stays, every link to
  it keeps working, `GET …/<slug>` still opens it, and the catalog's archived
  filter — the same one that has hidden superseded datasets since P5-35 —
  takes it out of the lists.
- **Deleting a draft is undoable for a day.** The document moves to
  `library/drafts/<user>/.trash/<slug>/`; `POST …/undelete` moves it back.
  Nothing else expires: a draft is kept as long as the person who saved it
  keeps it (Nick, 2026-12-11).

### Migrating what already exists (DP-B7)

**Everything that existed before the lifecycle is PUBLISHED.** The five
working sets and the two saved views in the library were made by routes that
had no notion of a draft, so they carry `status: 'published'` and sit in the
catalog exactly as they always did. Nothing was moved, nothing was
re-permissioned, and **nothing is deleted** — there is no migration script to
run and no backfill to schedule.

What each owner does, once, from **Your work** (the first section of
`/analysis`, and of `/sets`):

- **Publish** — nothing to do. It is already published; the two lines
  (`purpose`, `whatItAnswers`) were never required of it, and the set page's
  **Unpublish** → **Publish to the library** is the way to write them if the
  owner wants the set to say what it answers.
- **Archive** — for a set that is finished with. It leaves every list, every
  link to it keeps working, and **Restore** brings it back. This is the only
  answer to "we are done with this": a published set is never deleted (the
  `DELETE` route answers 409 saying so).

Only drafts can be deleted, so none of the five can be lost by anybody
pressing anything. A draft made from here on is kept until its own owner
archives or deletes it — no expiry and no combing (Nick, 2026-12-11).

**The share link.** A draft carries a random 32-hex `shareKey`, minted when
it is created and returned to its owner (`shareKey`, `shareHref`) by the
create route, the detail route and `unpublish`. Anybody who has it can read
that draft — `?share=<key>` on the URL, or an `X-Share-Key` header — and
nothing else: it is a capability for one document, compared in constant time,
with no grant table behind it. It is **dropped on publish** (a published set
needs no secret) and a **new one is minted on unpublish**, so a link handed
out before publication does not come back to life. Without it, somebody
else's draft reads as a 404 rather than a 403 — whether a colleague has a
draft by that name is their business.

`state` is required and must be an object; `results` must be an array. `type` is
one of `map | table | compare`.

**Create the VIEW first.** Slug is unique across the whole catalog, not per
kind, so a set and its view cannot share a name — the second one created gets
`-2`. Set-first therefore hands the ugly slug to the **view**, which is the URL
people open and share, while the set's slug is only ever read inside manifests.
Exactly backwards. (P8-1.)

**The right path, and the easier one:** frame the map, save a view, then
`POST /api/working-sets/from-view/<view-slug>` promotes it. The UI is built
around this, and the framing already exists when you promote.

Verify the round trip — the set should list the view back:

```bash
GET /api/working-sets/<set-slug>     # → views: [{ slug, name, type }]
```

### `status = 'published'` gates every layer

```sql
SELECT ... FROM library_catalog WHERE status = 'published'
```

A `needs-review` dataset **never becomes a layer**, and reading layer values
404s on the same check. This is the review gate working: unreviewed data must
not draw.

So newly ingested data is invisible on the map until someone publishes it. For
**local testing only**, flip it in the local database:

```sql
UPDATE library_catalog SET status='published' WHERE slug IN (...);
```

That touches nothing shared — but a reindex re-reads manifests from the bucket
and reverts it. **Publishing for real means editing `status` in the manifests
and pushing, which is a production change (§0).**

### Routes take the bare slug, not the layer id

The manifest id is `internal-transmission-345kv`; the route is
`/api/layers/internal/transmission-345kv`. Passing the id gives a flat **404**
that looks exactly like the status gate above. Check the URL before chasing
permissions.

Observed payloads, for a sense of scale:

```
transmission-345kv            13.1 MB   0.97s
pipelines-natgas-interstate    6.8 MB   0.37s
power-plants                   4.7 MB   0.66s
coal-mines                   154 KB     0.02s
cejst-county-burden           41 KB     0.07s
redevelopment-sites          3.8 KB     0.005s
```

### Give the dev server headroom

Creating a set over six layers framed ~23 MB of GeoJSON at once and the server
child was **killed silently — no stack trace, no OOM line in the log.**

`tsx watch` does not restart a killed child; it waits for a file change. So the
process list shows something alive that is not serving, and the browser says
"couldn't reach the server". Check for the child, not the watcher:

```bash
pgrep -P <watcher-pid>        # empty = the server is gone
```

Start the dev API with headroom when working with large layers:

```bash
NODE_OPTIONS=--max-old-space-size=4096 npm run dev
```

---

## 10. Local development from scratch

**Local login works where production login does not** — both halves are on
`localhost` (cookies ignore port, so same-site) and `NODE_ENV` is unset, so the
cookie is `SameSite=Lax`. **A working local login proves nothing about
production** (§Cookies and the API hostname in `DEPLOY.md`).

Out of the box there is **no database**, so the server logs *"library features
disabled, public map unaffected"* and you get the public map only — no catalog,
no layers, no working sets, no login. Setting it up:

```bash
createdb blo_library

# server/.env — sslmode=disable is REQUIRED: the pool asks for TLS and a stock
# local Postgres refuses, which surfaces as
#   "init failed (The server does not support SSL connections)"
DATABASE_URL=postgresql://<you>@localhost:5432/blo_library?sslmode=disable
LIBRARY_REMEDIATE=0          # see §3 — do not let a restart spend money

cd server && NODE_OPTIONS=--max-old-space-size=4096 npm run dev
# boot applies the schema itself (CREATE TABLE IF NOT EXISTS) — 12 tables
```

`.env` is read at boot and `tsx watch` only watches `src/`, so **an `.env`
change needs a manual restart.**

Then an account and a catalog:

```bash
cd server
npm run users -- create <name> --role admin     # prompts twice for a password
# a weak password is fine HERE and only here — localhost, no exposure

# the catalog starts empty; reindex reads the mirror's manifests
# `npm run demo` indexes at boot; otherwise Account → Reindex now,
# `npm run library -- reindex`, or POST /api/library/reindex
```

The frontend is a separate process — `npm run dev` from the **repo root** (Vite,
port 5173). `npm run demo` runs both. Killing the API does not kill Vite and
vice versa, so check both ports when something looks dead.

### Do not kill someone else's dev server

On 2026-10-06 I `pkill`ed a running `tsx watch` to make it pick up a new
`DATABASE_URL`, and pointed the restarted server at an empty database. That
broke a stack mid-demo. An `.env` change does need a restart — but it is the
owner's process and the owner's call. Ask.
