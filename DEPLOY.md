# Deploy Runbook — LLM-Enabled BLO National Map

Step-by-step to take `main` live. Two pieces deploy separately:

- **Backend** — the Express LLM proxy in `server/` (Railway / Render / Fly / any Node host).
- **Frontend** — the Vite static build in `dist/` (Netlify).

Do the **backend first** so you have its URL to give the frontend. Everything in this doc is a one-time setup plus a redeploy; later code pushes to `main` just trigger rebuilds.

> Secrets live only in host env settings and gitignored local `.env` files — never commit them.

---

> To run everything on a laptop for a demo or a rehearsal — public map, knowledge base and API against the real bucket, no Postgres — see **docs/RUN-LOCAL.md** (`npm run demo`).

## 0. Prerequisites (once)

- [ ] **Rotate the RentCast API key.** The previous key was committed to git history and shipped in the browser bundle — treat it as compromised. Generate a fresh key in the RentCast dashboard; you'll paste it into the frontend env below. (If listings ever need a *private* key, proxy the calls through the backend instead of shipping it.)
- [ ] Generate a session signing secret and keep it somewhere safe (you'll paste it into the backend env):
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  ```
- [ ] Have your **Anthropic API key** and **Mapbox public token** ready.

---

## 1. Backend (Express LLM proxy)

The backend lives in the `server/` subdirectory. Point your host at that directory (Railway/Render: set **Root Directory** = `server`).

**Build & start commands:**
- Install: `npm install` (helmet and, since P5-88, `compression` are dependencies — a fresh install is required)
- Build: `npm run build`
- Start: `npm start`

**Environment variables** (Settings → Variables):

| Env | Value | Notes |
|---|---|---|
| `SESSION_HMAC_SECRET` | the 32-byte hex string from step 0 | **Required — server refuses to boot without it.** Not a password; a random secret. |
| `ANTHROPIC_API_KEY` | your Anthropic key | Required — server refuses to boot without it. |
| `NODE_ENV` | `production` | Hardens error responses; force-disables `BUDGET_BYPASS`. |
| `ALLOWED_ORIGINS` | `https://<prod-site>.netlify.app` (comma-add the staging origin if used) | CORS allowlist. Must include every browser origin that calls the API. |
| `SESSION_COOKIE_SAMESITE` | `lax` — **required in practice, not optional** | SameSite on the internal session cookie. Defaults to `none` in production, which modern browsers drop as a third-party cookie whenever the API is on a different registrable domain from the site. **Symptom: login returns 200, the page flashes, you bounce straight back to `/login`, and every `/api/library/*` call answers 401.** See [Cookies and the API hostname](#cookies-and-the-api-hostname-read-before-the-first-login). |
| `TRUST_PROXY_HOPS` | `1` (default) or `2` | Proxy hops between the client and the server. `1` = host proxies directly (Railway/Render). `2` = a CDN sits in front of the host. **Must match reality** or per-IP limits are spoofable. |
| `PORT` | as your host requires | Railway/Render usually inject this automatically. |
| `DATABASE_URL` | Postgres connection string *(optional but recommended)* | Powers the usage dashboard with durable history. Unset = dashboard works but only shows data since the last restart. See "Usage dashboard" below. |
| `PGSSL_CA` | PEM certificate chain *(optional)* | The DB connection **verifies the server certificate by default** (P5-19). Managed hosts with public CAs (Neon, Supabase, Render) need nothing; a host with a private CA (Railway's proxy) gets its CA pasted here. |
| `LIBRARY_ASK_MODEL` | model id (default `claude-sonnet-5`) | Model behind **Ask the knowledge base** (P5-41). Haiku 4.5 (`claude-haiku-4-5-20251001`) is an acceptable cost-saver; answers are cited either way. |
| `LIBRARY_ASK_MAX_TOKENS` | integer (default `1500`) | Output cap per Ask round; ≤ 4 rounds per question (3 tool calls + the final answer). The cap is spent by the thinking block as well as the answer — at 1000 a long-context round could return no text at all, silently (P6-34). Raise rather than lower it: a cap is a ceiling, not a spend. |
| `LIBRARY_SUGGEST_MAX_TOKENS` | integer (default `400`) | Output cap for the filing suggestion made when a link or file is dropped (P5-47). It is four short fields, so this is deliberately small; the model is `LIBRARY_ASK_MODEL`. With no `ANTHROPIC_API_KEY` the drop still works and the entry simply says the assistant was unavailable. |
| `LIBRARY_UPLOAD_MAX_BYTES` | bytes (default `209715200` = 200 MB) | Largest file accepted by the upload API **and** the largest server-side fetch of a dropped link (P5-34/P5-47). A link over the cap fails with "too large (limit …)" on the entry. |
| `EXTRACT_MAX_BYTES` | bytes (default `20971520` = 20 MB) | Largest document whose text is extracted (P5-46). Bigger files are recorded as "too large to read here" and stay download-only; nothing is retried until the file changes. |
| `EXTRACT_MAX_PAGES` | integer (default `400`) | Pages read from one PDF. Beyond this the extraction is marked truncated — the pages that were read are still searchable and citable. |
| `PLACE_FETCH_TIMEOUT_MS` | milliseconds (default `30000`) | How long one request to an outside agency may take when fetching a source for a place (P5-57). A slow layer (FEMA's NFHL is the usual one) reports "took too long" and the reader is told to try a smaller radius. |
| `PLACE_FETCH_MAX_BYTES` | bytes (default `26214400` = 25 MB) | Most one answer from an outside agency may weigh (P5-57), enforced on both the declared length and the bytes that arrive. Sized for a national county CSV; raise it only if a `download`-type source you need is genuinely bigger. |
| `PLACE_REPORT_TIMEOUT_MS` / `PLACE_REPORT_MAX_SOURCES` | milliseconds (default `90000`) / integer (default `50`) | The place report (P5-58) runs every applicable source for one address at six at a time, against one overall deadline: sources still running (or not yet started) when it fires are reported as "could not check in time" rather than failing the whole report, and at most `PLACE_REPORT_MAX_SOURCES` sources are run per report. Finished reports are cached whole at `library/derived/place/<placeKey>.json` for 7 days; `POST /api/library/place/report` with `refresh: true` re-runs everything, slices included. Needs `ANTHROPIC_API_KEY` for the written summary only — without it the findings still come back and the summary is `null`. |
| `INSPECT_TIMEOUT_MS` | milliseconds (default `15000`) | How long ONE probe of a dropped link may take (P5-59) — a `?f=json` for an ArcGIS layer, a Socrata views record, the first bytes of a file, a portal page. A person is waiting on the button, so it is half the fetch-for-a-place budget; over it the entry says "we could not reach the site in time". |
| `INSPECT_MAX_BYTES` | bytes (default `2097152` = 2 MB) | Most one probe reads from a body (P5-59). A probe reads METADATA, never the dataset: an 800 MB CSV is reported as an 800 MB CSV from its headers and the first 64 kB of columns. Raise it only if a portal page you need is genuinely bigger than 2 MB of HTML. |
| `LIBRARY_PRUNE_MAX_TOKENS` | integer (default `6000`) | Output cap for the ONE model call a page inspection makes (P5-61): it reads the page's first ~3,000 characters plus the links harvested off it, and answers with at most 12 of them (each with a role and a one-line reason) plus what the prose said about the publisher, cadence, licence and access. Metered against `DAILY_BUDGET_TOKENS` and billed to the person who dropped the link, exactly like the filing suggestion. **Do not lower it below ~3,000**: the default was 1,500 during the first live check and an EPA page with 18 candidates truncated mid-JSON; at 3,000 the eval set (P5-62) still saw a 23-link USGS page cut off on one run in three, so the default is 6,000. Any fallback now logs one line — `[link-prune] <slug>: <reason>` — and stores the reason as `inspection.pruneError`, which the entry shows. **No `ANTHROPIC_API_KEY` = no call**: the inspection keeps the first 6 candidates by URL shape, marks them `unranked` and says so. |
| `REPLICATE_MAX_BYTES` / `REPLICATE_MAX_ROWS` | bytes (default `104857600` = 100 MB) / integer (default = `TABULAR_MAX_ROWS`, 200,000) | The ceiling on "Replicate now" (P5-59), which copies a whole source into `library/datasets/<slug>/`. Over either one the copy stops, nothing half-written is filed, and the entry's plan falls back to `fetch-on-demand` with a note saying why. Rows are capped where the explorer's parser is, so a copy is never a dataset nobody can open. |
| `PGSSL_NO_VERIFY` | `1` *(avoid)* | Explicit, logged escape hatch that disables certificate verification. Only for a temporary bring-up; never leave it set — an on-path attacker could read session and password hashes. |
| `LIBRARY_DATA_DIR` | path (default `./library-data`) | Working directory for the internal library's mirrored files (phase 5, step 2+). The library's queryable index and auth state live in Postgres via `DATABASE_URL`; without `DATABASE_URL` the server boots with library features disabled and the public map is unaffected. |
| `LIBRARY_BUCKET_ENDPOINT` / `LIBRARY_BUCKET_REGION` / `LIBRARY_BUCKET_NAME` / `LIBRARY_BUCKET_KEY_ID` / `LIBRARY_BUCKET_SECRET` | see "Library object storage" below | S3-compatible object storage for library files (P5-7). All five must be set or library **file** features are disabled (logged at boot); the public map is unaffected either way. |
| `PUBLIC_SITE_URL` | `https://<prod-site>.netlify.app` *(recommended)* | Origin of the frontend, used by the MCP server (P5-50) to make the links in tool results absolute — a desktop assistant cannot open a relative path. Also the fallback source for public dataset files when `county_values` runs on a deployment without the repo's `public/` tree beside it. As of P5-51 it has a second job: it's where the OAuth login detour (see `OAUTH_ISSUER` below) sends a signed-out user to log in before returning them to the authorization request. Unset = relative links, `county_values` reports itself unavailable when the files are absent, and OAuth sign-in cannot complete. See **docs/MCP.md**. |
| `OAUTH_ISSUER` | `https://<backend-host>` *(optional, required only for ChatGPT/Claude connectors)* | The API's own public https origin — no path, no trailing slash. Turns on the OAuth 2.1 authorization server (P5-51) that lets ChatGPT's custom connectors and Claude's remote connectors reach `/mcp` (neither can carry a personal token). It doubles as the base of the MCP resource identifier (`$OAUTH_ISSUER/mcp`), and is deliberately configured rather than derived from the request's `Host` header — a forged `Host` would otherwise redirect a connector's whole flow elsewhere. Must be `https` except on `localhost`/`127.0.0.1` (dev only). Unset = the OAuth endpoints answer `503`/report themselves unavailable and personal tokens keep working exactly as before. See **docs/MCP.md**. |
| `BETA_PASSWORD` | *(leave unset for pure prod)* | Optional normal-tier password. |
| `STAGING_PASSWORD` | *(optional)* | Cap-bypass password for PM testing — see STAGING.md. (No longer the dashboard login — `/dashboard`, `/api/usage`, and `/api/health/usage` use internal accounts as of P5-20.) |
| `DAILY_BUDGET_TOKENS` / `DAILY_BUDGET_TOKENS_PER_IP` | *(unset = defaults 200k / 15k)* | Only override if you know what you're changing. |

- [ ] **Fetch for a place (P5-57)** makes outbound requests to public agency endpoints (EPA, FEMA, USDA, state portals) on behalf of a signed-in user. Every request goes through the same host guard as dropped links — public addresses only, re-checked on each redirect — with a timeout, a byte cap and a limit of 30 requests a minute per source. Cached slices live in the bucket under `library/derived/sources/`, so no egress allowlist or extra credentials are needed; if your host blocks outbound HTTPS, this feature is the one that will notice.
- [ ] **Link inspection (P5-59)** makes outbound requests too, on every dropped link and whenever someone presses "Inspect this link". Same host guard, same redirect re-checks, `INSPECT_TIMEOUT_MS` and a 2 MB read cap — it reads metadata, never the data. "Replicate now" uses the same path with the much larger `REPLICATE_MAX_BYTES`; it is admin-only and queued, so it never holds a request open.
- [ ] **Reading a page for data (P5-61)** changes what an inspection of an ordinary web PAGE does: the HTML the probe already read is scanned for candidate data links (anchors, `<link rel=alternate>`, schema.org `Dataset` distributions, a site `data.json`), and **one metered model call** prunes them to the few that are actually the dataset's data or query endpoints — with a role and a reason each — and reads the page's prose for the publisher, cadence, licence, coverage and access methods. Only the pruned list is stored (`inspection.links`, at most 12); the rest is a count. Nothing new is fetched: the harvest is over bytes already in hand, and a candidate is classified by its URL shape alone. A `/dataset/<slug>` page on a CKAN portal (data.gov and most state portals) skips the model entirely — one guarded `GET /api/3/action/package_show` reads the publisher's own resource list, with `package_search?fq=name:<slug>` behind it (data.gov 404s `package_show` for slugs whose page renders) and the HTML scrape behind that. A page whose publisher ships schema.org `Dataset` structured data also skips the model: its `distribution[]` is already typed, and each link gets a role from its declared format. Budget: see `LIBRARY_PRUNE_MAX_TOKENS`. **Troubleshooting a page that came back `unranked`:** grep the API log for `[link-prune]` — the line names the entry and the reason (no key, rate-limited, cut off at the token cap, not JSON), and the same reason is on the entry as `inspection.pruneError`. The links the pass rejected are kept as `inspection.dropped` (≤ 20 URLs) and the entry can show them.
- [ ] **Do NOT set `BUDGET_BYPASS`.** (It's ignored in production anyway, but don't rely on that.)
- [ ] Deploy. Watch the logs for `BLO API server listening on port …`. If you see a `FATAL:` line instead, a required secret is missing.
- [ ] Note the public backend URL (e.g. `https://blo-map-api-production.up.railway.app`).

**Smoke-test the backend** (replace the host):
```bash
# Bare health — expect {"status":"ok"}
curl https://blo-map-api-production.up.railway.app/api/health

# Usage snapshot without a token — expect 401 (it's auth-gated now)
curl https://blo-map-api-production.up.railway.app/api/health/usage

# Anonymous session mint — expect {"token":"..."}
curl -X POST https://blo-map-api-production.up.railway.app/api/session
```

### Usage dashboard (optional, recommended)

The backend serves a self-hosted usage dashboard at **`https://<backend-host>/dashboard`** — token/day chart, request counts, unique visitors, top query themes, and a recent-requests table with per-request token cost. It's the "our own dashboard" view of who's using the app and what it costs.

- **Login:** the dashboard uses **internal accounts** (P5-20) — the same username/password sessions as the library, created via the admin CLI above. If you're already logged in on the map site, `/dashboard` loads straight in (the session cookie is shared); otherwise the page offers a login form. The same session gates the `/api/usage` JSON and `/api/health/usage`. The staging password no longer opens any of these.
- **History across redeploys:** set **`DATABASE_URL`** to any managed Postgres. Free tiers that work out of the box: [Neon](https://neon.tech), Railway's own Postgres plugin, Render Postgres, Supabase. The table is created automatically on first boot — no migration step. The dashboard badge reads **"Postgres · history on"** when connected.
- **Without `DATABASE_URL`:** the dashboard still works but shows only data since the last restart (badge: "In-memory · since restart"), and each redeploy resets it.
- **Also in the logs:** every request emits a structured JSON line to stdout (`{"t":"usage",...,"total":<tokens>,...}`) with hashed IPs — greppable in the host log viewer even without the dashboard.
- For authoritative **billed cost**, the Anthropic Console → Usage is still the source of truth; this dashboard tracks request volume and token counts.

To provision Postgres on Railway: add a Postgres plugin to the project, then reference its connection string as `DATABASE_URL` on the API service. On Neon: create a project, copy the pooled connection string, paste it as `DATABASE_URL`, redeploy.

### Library object storage (Backblaze B2)

Library files live in a private B2 bucket (**`blo-library`**, S3-compatible endpoint `https://s3.us-west-000.backblazeb2.com`), chosen in the P5-6 spike for its default-on versioning (every overwrite/delete keeps the prior version — the deletion-protection safety net). The server keeps a local mirror under `LIBRARY_DATA_DIR` and **re-syncs it from the bucket on every boot** — the host disk is assumed ephemeral, so a redeploy loses nothing (bucket + Postgres are the sources of truth). Watch the boot logs for `[library] mirror synced: …`.

- **Server credentials:** use a **bucket-scoped** application key (capabilities: list/read/write/delete/share on `blo-library` only — key name `blo-library-server`), never the account master key. Set the five `LIBRARY_BUCKET_*` envs on the API host.
- **Team direct access:** a separate **read-only** bucket-scoped key (`blo-library-readonly`) can be handed to team members for direct file access (B2 web UI, Cyberduck, or rclone) — if the app is ever down, the files are still there with `meta.json` beside each.
- **Portability:** the server only speaks the generic S3 API with the endpoint from env — moving to R2/S3 later is an env change, not a code change.
- **Dev sync CLI** (P5-13, the "fluid pathway" for cleaning data locally): run from `server/` with the five `LIBRARY_BUCKET_*` envs set (they're in `server/.env` on a dev machine). No external binary — it's the same bucket service the API uses (SAFE_KEY screening, mirror discipline, audit).
  ```bash
  npm run library -- pull      # bucket → local folder (default ./library-local, or $LIBRARY_SYNC_DIR / --dir <path>)
  # ...clean files locally, write datasets/<slug>/meta.json (status, lineage)...
  npm run library -- status    # dry-run diff — read-only, prints changed / remote-only / local-only
  npm run library -- push      # local → bucket, then reindexes the catalog
  ```
  - **Non-destructive by default:** `push` never deletes remote files unless you pass `--delete`; `pull` never deletes local files unless you pass `--prune`. Local copies always stay in place after a push. Even with `--delete`, strays under `library/incoming/` (teammates' app uploads and link drops that your local tree may simply predate) are listed and skipped unless you also pass `--delete-incoming` (P5-19). Dotfiles (`.DS_Store`) and `*.geocode-cache.json` sidecars are never pushed.
  - **Per-user limits:** the heavy internal routes (dataset rows, summaries, exports, ask, layer values, upload, reindex) allow 120 requests per minute per user and answer `429` beyond that; reindex is single-flight (a second click joins the running one). Normal use never gets near either.
  - Unchanged files are skipped by size — except `meta.json` manifests, which are content-compared so a status flip always syncs.
  - `push` reindexes the catalog directly when `DATABASE_URL` is set (pointing at the API's Postgres). Without it, push still uploads and then warns — hit **Reindex** in the app instead (Reindex re-syncs the host mirror and re-reads every manifest fresh from the bucket, so external pushes are always picked up).
  - Malformed `meta.json` or an unknown `status` prints a warning but never blocks the upload — files are the truth; fix and re-push.
- **Wiki pages are files too** (P5-14): flat markdown at `library/wiki/<slug>.md`, no manifest — the page title is its first `# Heading`. They sync with `library pull`/`push` like everything else, so wiki pages can be written/edited in a local editor and pushed (then Reindex, as with any external push). Served via `GET/PUT /api/wiki/:slug` (internal-only; PUT takes raw `text/markdown`, 1 MB cap). In-app editing lives at `/wiki` (P5-15): internal links (`/wiki/…`, `/library/…`) written in a page navigate in-SPA; external links open hardened in a new tab.
- **Saved views are files too** (P5-16): flat JSON at `library/views/<slug>.json` (catalog kind `view`), one document per saved map+query snapshot — name, `savedBy`/`savedAt` (the data-as-of date), the client's opaque `state` (layers/filters/limit/region/prompt/viewport), and a ≤100-row results snapshot for embeds. Served via `GET/POST /api/views` and `GET /api/views/:slug` (internal-only; the server slugifies the name, auto-suffixing collisions). Internal users get a **Save view** control on the map (bottom-left); a shared `/views/<slug>` link is login-guarded and restores the exact layers, query, and viewport for any internal user. Reindex rebuilds view rows from the bucket like everything else.
- **Wiki embed blocks** (P5-17): a fenced code block naming a saved view or catalog entry — ` ```view:<slug> ` or ` ```entry:<slug> ` (the handle the Save-view success note shows) — renders inline in wiki pages as a live card: view cards show the name, data-as-of date, top-5 results, and an **Open in map →** link restoring the saved state; entry cards link into `/library/<slug>`. Pure client feature (markdown renderer + hydration) — nothing extra to deploy; a missing or deleted target degrades to a "not found" note in the page.
- **Dataset explorer** (P5-31): every library entry with a tabular file (`.csv`, `.tsv`, `.json` array of objects, `.geojson`) gets a **Browse data →** link to `/library/<slug>/data` — a paged table with search, click-to-sort, per-column filters, a column chooser, a row drawer, and a schema panel (types, fill rates, top values). The server parses each file once (`GET /api/library/data/:slug` schema, `…/rows` paged rows; internal-tier, bare 401s) and caches the parse in memory; **Reindex** clears that cache, so after an external `library push` hit Reindex as usual. Browse caps: `TABULAR_MAX_BYTES` (default 25 MB) and `TABULAR_MAX_ROWS` (default 200 000) — larger files get a 413 that says to download instead. Wiki pages now index with an empty category (the wiki is the knowledge base, not a category of it).
- **Internal map layers** (P5-18): a `published` dataset whose `meta.json` carries a `layer` block becomes a county choropleth for logged-in users — e.g. `"layer": { "geometry": "county", "file": "target_index.csv", "geoKey": "GEOID", "valueKey": "target_index", "name": "Plan target index", "dataType": "index", "unit": "pts", "direction": "higher_better", "range": { "min": 0, "max": 100 }, "description": "…", "source": "…", "year": 2026 }`. `dataType` ∈ percentage/currency/count/index/years/ordinal; `range` is optional (computed from the data when absent); `file` defaults to the entry's first tabular file; GEOIDs are zero-padded and the `0500000US…` form is accepted. Served by `GET /api/layers/internal` (manifest) and `…/internal/:slug` (values), internal-tier with bare 401s; an invalid block is skipped with one server log line naming the field. The client registers manifest entries into the layer registry after login (ids `internal-<slug>`) and removes them on logout, so the public bundle never contains a layer name, slug, or value (`p518-standin` is a bundle-leak canary). Internal layers score, filter, rank, tooltip, save as views, and embed exactly like public layers. Geometry is county, point (P5-24) or line (P7-3). Reindex after pushing a new or changed layer file, as with any dataset.
- **Enrichment pathway** (P5-23): most new datasets need locations and county FIPS before they can be mapped. From `server/`: `npm run library -- geocode <csv> (--address COL | --city COL --state COL | --lat COL --lng COL | --county COL --state COL) [--out <path> | --in-place] [--dry-run] [--force]` appends `lat`, `lng`, `GEOID` (5-digit county FIPS), `geocode_method`, `geocode_confidence`. Resolution order per row: existing coordinates → county only; county + state names → offline FIPS join against `public/datasets/geographic/county-lookup.json` (Parish / Borough / St. variants normalised, ambiguous names refused); street address → US Census one-line geocoder (coordinates + county, no key); city + state → Nominatim place (1 req/s, `GEOCODE_USER_AGENT` to identify yourself) then Census county. Every answer, including no-match, is cached in `<csv>.geocode-cache.json`, so re-runs are offline and idempotent; existing values are never overwritten without `--force`; the default output is `<name>.geocoded.csv` beside the input. **Provenance convention:** enriched columns travel with `<field>_source` (URL), `<field>_confidence` (`high|medium|low`), and, when sources disagree, `<field>_conflict` (`city` | `street` | `proxy`, combinable with `+`) plus `<field>_alt_location`; the geocoder reads those and emits `<field>_alt_geoid` + `<field>_same_county` (yes/no) — same-county conflicts are acceptable, different-county ones are listed in the report for review. Record the pass in `meta.json.lineage.enriched: [{ field, method, date }]`. Warnings never block (exit 0); unmatched rows are listed with reasons.
- **Internal point layers** (P5-24): a published dataset with `"layer": { "geometry": "point", "file": "organizations.csv", "latKey": "lat", "lngKey": "lng", "labelKey": "Organization", "popupFields": ["Tier", "HQ City", "Website"], "color": "#ff6b1c", "name": "Organizations (HQ)", "description": "…", "source": "…", "year": 2026 }` renders as clustered markers for logged-in users: click a point for a popup of `popupFields` (http links clickable), click a cluster to zoom in. `GET /api/layers/internal/:slug` returns a GeoJSON FeatureCollection whose properties are **only** the label + `popupFields` — every other column stays on the server (`LAYER_MAX_FEATURES` cap, default 20 000; rows with bad coordinates are skipped and counted). Point layers are overlays: they never enter the scoring query, are listed in the Layers tab's Internal section with a color swatch, are captured/restored by saved views (`state.pointLayers`), and are named on wiki embed cards. Sources/layers are namespaced `internal-<slug>-…` and removed on toggle-off and logout.
- **Internal line layers** (P7-3): a published dataset with `"layer": { "geometry": "line", "file": "transmission.geojson", "pathKey": "_path", "labelKey": "NAME", "popupFields": ["OWNER", "VOLTAGE"], "color": "#2b6cb0", "width": 3, "name": "Transmission lines", "description": "…", "source": "…", "year": 2026 }` draws as strokes for logged-in users. **`pathKey` names the column holding the path** — use `_path` for a `.geojson` file, which is the synthetic column the tabular parser now writes from each `LineString`/`MultiLineString` (alongside the `_lng`/`_lat` it already wrote for points); a CSV may instead carry WKT (`LINESTRING (…)` / `MULTILINESTRING ((…),(…))`) or a JSON coordinate array in a column of its own and name that. `width` is 0.5–10 px (default 2). `GET /api/layers/internal/:slug` returns a FeatureCollection of `LineString` (one part) or `MultiLineString` (several), properties **only** the label + `popupFields`, same as a point layer; caps are `LAYER_MAX_FEATURES` (20 000) **and `LAYER_MAX_VERTICES` (default 500 000)** — a few hundred corridors is few rows and can be millions of coordinates, which the row cap cannot see. Rows whose path will not parse are skipped and counted. On the map each line layer gets two Mapbox layers, `internal-<slug>-line-hit` (14 px, invisible, so a 2 px stroke is clickable) and `internal-<slug>-line` on top; hovering widens the line under the pointer, clicking opens the popup **at the click**, and focusing one line (rail row, `?focus=`, chat `show_layer`) **frames that line's own extent** rather than flying to a point on it. Lines are overlays exactly as points are — never scored, carried in saved views' `state.pointLayers`, listed in the Layers tab with a stroke-shaped swatch, and listed in the entity rail. **Replication** (P5-59) now proposes a line layer over the `.geojson` it already writes beside the CSV whenever most of what it copied is a line — a transmission corridor used to be proposed as a point at the centre of its bounding box.
- **File downloads** (P5-25): every file listed on an entry page is a download link — `GET /api/library/file/<slug>/<filename>` streams it from the server mirror (lazy bucket fetch on a miss) with `Content-Disposition: attachment`, a content type by extension, and `Cache-Control: private, no-store`; internal-tier (bare 401), unknown slug/file 404 identically, keys re-checked against the bucket safety regex. Each download writes a `library.download` audit row (actor, key, bytes). A plain link works cross-origin because the session cookie rides on top-level navigations (SameSite=None+Secure in prod, Lax in dev).
- **Entity rail** (P5-28): while an internal point layer is on and no county is being inspected, the rail on the right lists the layer's entities (sorted by label, subtitle from the first two popup fields) with a search box across label + popup fields; clicking a row flies to the point (zoom ≥ 9) and opens its popup, clicking a marker highlights and scrolls to its row; × hides the list until the next layer toggle. Pure client feature over the P5-24 data — nothing extra to deploy. Rendering is capped at 500 rows (search narrows the rest).
- **Superseded material** (P5-35): file an out-of-date entry as `status: archived` with `"supersededBy": "<slug>"` in its manifest. The catalog hides archived rows by default (`GET /api/library/catalog` adds `archivedCount`; `?archived=1` or `status=archived` reveals them; the Library page shows a "N archived · Show archived" banner), the archived entry page points at the latest, the current entry lists what it replaces (`supersedes`, computed at read time — nothing to edit on the winner), and wiki cards for archived entries redirect readers. Reindex warns when a pointer names a slug that doesn't exist. A new version of the *same* document goes into the existing entry (bucket versioning keeps history).
- **Cross-links and map deep links** (P5-36): `/?layers=<id,id>` opens the map with those layers on (public registry ids and `internal-<slug>` ids; internal ids are applied after login and silently dropped logged out — no request is made) and `&focus=internal-<slug>:<label>` flies to one point of an internal point layer and opens its popup. Every surface now links to the others: entry pages and wiki cards offer Open · Browse data · Show on map (only the actions the entry supports), the table header offers Show on map and each row of a point dataset offers Show on map for that record, the map's Internal layer rows link About · Data, the entity rail links About · Data, and point popups carry "Open record →" into the table filtered to that entity. The table schema response includes a `layer` summary (id, geometry, name, labelKey — names only).
- **Entry hub** (P5-37): each `/library/<slug>` page is now tabbed — Overview (description, source, lineage, notes/filing, quick actions), Data (the table inline, only for tabular files; its search/sort/filter state shares the URL with `?tab=data`), Map (only when the entry powers a layer: layer summary, Show on map, saved views using the layer), Mentions (wiki pages that link `/library/<slug>` or embed ` ```entry:<slug> `, plus saved views using the layer), Files (downloads). Backlinks are computed at **Reindex** by scanning wiki pages and stored on the entry row (`meta.mentionedBy`), and saved views record the layers they use (`meta.layers`) — so after editing wiki pages or saving views, Reindex refreshes the Mentions tab. Old `/library/<slug>/data` links redirect into the Data tab with their table state.
- **Global search** (P5-38): logged-in users get a Search button in the header (⌘K / Ctrl-K) — one box across wiki pages, datasets, documents, notes, saved views, and internal map layers, grouped, five per group, each row carrying Browse data / Show on map when the item supports them; ↑↓ Enter Esc keyboard flow; an empty result links to the library list. Catalog search now matches title, slug, tags, category, and manifest description (not file contents — the table has its own search). Pure client feature over existing APIs; nothing extra to deploy.
- **Bulk analysis pathway** (P7-5): proximity between two layers is the same primitive wherever it runs, but **the cardinality decides the home, not the operation** — 11 sites against one layer is microseconds and belongs in a request; 190,000 brownfields is a batch job. The API's on-demand tier (`POST /api/working-sets/:slug/proximity`, and MCP `measure_proximity`) therefore holds at most **5,000 rows** and **20 million point-to-segment tests**, and past either it **refuses with a sentence naming this pass** rather than crawling — the work is synchronous on one event loop, so a long run makes the whole API unresponsive, not just its own request. For anything bigger, from `server/` over a pulled tree: `npm run library -- proximity <working-set> --to <layer> [--from <dataset>] [--within <miles>] [--id <column>] [--apply] [--dir <path>]`. It reads `library/working-sets/<slug>/meta.json` plus the two datasets, measures great-circle distance point-to-point and **point-to-segment** for a line layer, and writes a derived column onto the set's manifest (plus `derived/<id>.rows.json` with the per-row numbers, and `derived/<id>.json` when a column is over 64 kB). **Dry run by default** — it prints the table and the counts and writes nothing until `--apply`, like `retag` and unlike `geocode`. No bucket, no database, and **no row ceiling**; then `push` and the reindex publishes it with no build and no deploy. The source datasets are never modified: the output is a column on the working set, so provenance stays clean and both sources stay re-fetchable. Dataset A must already carry latitude, longitude and a county FIPS column — the pass refuses with the `geocode` command that makes them rather than reverse-geocoding per row.
- **Weighted indices** (P7-8): a composite index over several of a working set's **county** layers — the public map's Lens, generalised and savable. The on-demand tier is `POST /api/working-sets/:slug/composite` and MCP `build_index`; the formula (`terms`: layer, weight, direction) is stored on the derived column it produces, so re-running reads it back rather than retyping it, and the **same formula over unchanged inputs is served from the manifest with nothing parsed**. Terms may be public registry layers (`pct_Black`) as well as held internal ones, which is what lets a class-and-race index exist at all. The ceiling is **12 layers** and **32 MB of source tables** — checked from the catalog with nothing opened, so a refusal costs no parse — and past it the 413 names this pass: from `server/` over a pulled tree, `npm run library -- index <working-set> --name "<label>" --layer <layer>:<weight>:<direction> --layer … [--id <column>] [--apply] [--dir <path>]`. Dry run by default, no bucket, no database, no ceiling, and the public registry files are read straight off `public/datasets/`. A composite column is also listed in the internal layer manifest as `internal-<set>~<column>`, so it draws as an ordinary county choropleth on 0–100; a proximity column deliberately is not, because nothing in its record says which end of "miles away" is good.
- **Link drops** (P5-34): on the Library page, **Drop a link** files a URL (plus optional title and note) into the same incoming queue as a quick drop — manifest only, no file, `POST /api/library/links` (internal-tier, CSRF, http(s) only, audited `library.link`). A bare URL lands in the to-file queue; a title files it straight to needs-review. Cards show 🔗 host, the entry page shows the URL and note, wiki cards show the URL. To attach the download later, from `server/`: `npm run library -- fetch <slug> [--as <filename>]` streams the URL into the entry folder in the bucket (cap `LIBRARY_UPLOAD_MAX_BYTES`, content type recorded, `lineage.from` = the URL) and reindexes when `DATABASE_URL` is set — then the usual pull → clean → push flow takes over.
- **Fetch and suggest on drop** (P5-47): a dropped link is now fetched by the server itself, in the background — no `library fetch` command needed. `POST /api/library/links` returns immediately with `fetch: "queued" | "later" | "skipped"` and an in-process queue (one job at a time, at most 50 waiting, one retry on a network error) downloads the URL under the same guard as the CLI (public-address check per hop, ≤5 manual redirects, 60 s timeout, `LIBRARY_UPLOAD_MAX_BYTES` cap) and stores it in the entry folder with `lineage.from` and the content type. The entry's manifest carries `fetch: { status, at, bytes?, name?, reason? }` — `queued → fetching → fetched | failed`, written bucket-first and mirrored onto the catalog row so the page updates without a reindex — and every attempt is audited as `library.fetch`. Failures say why in plain words ("the site refused the request", "too large (limit 200 MB)", "not a public address", "took too long"); the entry offers **Try again** (`POST /api/library/catalog/:slug/refetch`, internal-tier, CSRF, per-user limiter). Data sources (P5-56) are never fetched, and `fetch: false` in the drop body records the link without downloading it. After a fetch — and after every upload — the text is extracted (P5-46) and `LIBRARY_ASK_MODEL` proposes a filing, stored as `meta.suggested = { title?, category?, tags?, summary?, at, model }` and **never applied**: the filing form shows it with one **Apply suggestion** button. The proposed title and summary enter the Ask index immediately. With no `ANTHROPIC_API_KEY`, the fetch still happens and the entry records `suggested: { error: "unavailable" }`.
- **Many documents at once** (P6-8): `/new`'s third panel drops a folder or a multi-file selection through `POST /api/library/bulk` (internal-tier, CSRF, streaming multipart, same type and key checks as a single upload). Caps: **50 files, 100 MB per file, 500 MB per drop** — over the count is a `400`, over either size a `413`, each naming the limit (`LIBRARY_BULK_MAX_FILES` / `LIBRARY_BULK_MAX_FILE_BYTES` / `LIBRARY_BULK_MAX_DROP_BYTES` override them; nothing needs setting in production). Every file lands at once as its own `incoming` entry filed `needs-review` with the deterministic floor (filename → title, text extracted, shape read off a table's own header row); `collection=1` makes one entry holding them all instead. A queued job per entry then reads the first ~6,000 characters and `LIBRARY_ASK_MODEL` proposes title, summary, organization, topic, purpose, tags and shape — stored as `meta.suggested` and **never applied**; accepting is the ordinary `PATCH /api/library/catalog/:slug` with its ordinary `library.file` audit row. Annotations run three at a time in the existing fetch queue (`LIBRARY_ANNOTATE_MAX_TOKENS`, default 600) and cost about a cent a file — the New page shows the estimate before Start and the running total after. `GET /api/library/bulk/:dropId` is the progress list (queued · reading · suggested · failed, owner-scoped, in-process and lost on restart — the entries are not); `POST /api/library/entries/:id/annotate` re-runs one ("Look again"), carrying the daily budget. With no `ANTHROPIC_API_KEY` every file still lands with its floor and the row says so. No file is fetched from a URL on this path.
- **Sibling-map datasets** (P5-29): DC community gardens and Memphis green resources live in the library as internal point layers with PII kept out of popups (garden volunteer contacts, Memphis phone/email). The donor list was deliberately kept out of the library (Nick, 2026-09-04); the old public donor site (`otsego-donors.netlify.app`, Netlify site `a93f5edc-…`) still serves its JSON and should be taken down independently.
- **LLM awareness of internal layers** (P5-26): when a chat or query request carries a valid internal-session cookie (the client sends it with `credentials: include`; anonymous visitors have none), the server appends an "Internal data layers" section to the system prompt from the layer manifest — county layers become selectable in `set_query_state` and pass validation; point layers are shown with the new `show_layer` tool (turn a layer on/off, fly to a point layer's extent). Anonymous prompts are byte-identical to before; the public bundle contains only the generic tool. Nothing extra to deploy; the chat and query routes run `attachInternalUser`, which never denies.
- **Knowledge base front door** (P5-39): logged-in users see one `Knowledge base` nav link → `/kb` (start-here hub page, section tiles with counts, quick actions, recently updated); `/library` and `/wiki` remain as sections under a shared sub-nav, and the header reads "BLO Knowledge base" on those routes. "Recently updated" uses each entry's newest bucket object time, so a reindex does not reset it. Nothing extra to deploy.
- **Operations home** (P5-40): `/kb` is driven by `library/kb.json` in the bucket (push it like any file, then Reindex): `homeSlug`, `pinned` slugs, the `initiative` block (name, tagline, facts, next step) and `links`. Missing file → sensible defaults. The activity feed (`GET /api/library/activity`) reads `library_audit` through a display allowlist (uploads, link drops, filings, notes, page edits, saved views, downloads, exports, CLI pushes, reindex — never logins or user admin). The **needs-attention** panel and the To-file alarm are shown to `admin` users only; researchers are not flagged with the curation backlog. Nothing extra to deploy.
- **Recently edited** (P6-5): `GET /api/library/recent-edits?limit=` (internal tier, `private, no-cache`, limit clamped to 1…100) reads the same `library_audit` table through a narrower allowlist — only the actions that CHANGED something a person can open (uploads, link drops, filings, notes, page edits, saved views) — and returns one row per entry, newest first, with the entry resolved so every row is a link. The landing shows the current user's last three marked "yours", then the last few by anyone. Nothing extra to deploy.
- **Ask the knowledge base** (P5-41): `POST /api/library/ask` (internal, CSRF, per-user limiter, daily budget) builds a keyword index over pages, manifests, notes, dataset schemas and READMEs at first use (rebuilt after every Reindex), sends the best excerpts to `LIBRARY_ASK_MODEL`, and lets the model run real filtered/grouped dataset queries through one tool. Answers cite `[n]` sources that open in the app; query cards link to the filtered table and the map. Audited as `library.ask` (question truncated to 200 chars). Needs `ANTHROPIC_API_KEY` on the API host (already required for the map chat). A typical question costs about a cent and a half on Sonnet 5; the daily budget middleware caps the rest. When the model itself cannot be reached the route answers `503` with a plain sentence, and **admins alone** also get `reason` — `no-key`, `refused` (the key or the billing), `rate-limited` or `model-error` — which the page turns into one sentence saying what to go and fix (P5-75); members see only the sentence. The same four codes are recorded on an entry for the two asynchronous passes: `suggested.reason` for the filing suggestion and `inspection.pruneErrorCode` next to `inspection.pruneError` for the page-reading pass.
- **Chat** (P6-7): `/api/chats` (internal, CSRF, per-user limiter) holds a conversation per user in Postgres (`library_chats`, `library_chat_messages`, created at boot like the other tables) and answers with the whole MCP tool table — the read tools run, and **every write is proposed, never executed**: the model's `create_note` / `append_to_page` / `update_page` / `drop_link` / `save_view` call becomes a pending action the person confirms with `POST /api/chats/:id/actions/:actionId/confirm`, which runs the stored arguments through the same handler MCP uses and audits it `chat.<tool>` with the entry's own row reading "via chat". The answer streams as newline-delimited JSON (`application/x-ndjson`; the event shapes are in `docs/CHAT.md`). `LIBRARY_CHAT_MODEL` (default: `LIBRARY_ASK_MODEL`) and `LIBRARY_CHAT_MAX_TOKENS` (default `1500`) tune it; at most 6 model rounds per turn, and a thread past 30 turns is compacted into one summary message. Spends against the same `DAILY_BUDGET_TOKENS` as Ask, and with no `ANTHROPIC_API_KEY` the turn still lands as a message carrying the honesty line (admins also get the `reason` code).
- **Explorer analysis** (P5-42): `GET /api/library/data/:slug/summary` (per-column distribution / numbers / dates for the current filters; `?groupBy=1` raises the value cap to 200) and `GET …/export.csv` (filtered rows, formula-escaped, audited `library.export`). Nothing extra to deploy.
- **Saved charts and table views** (P5-54): any column summary or group-by can be shown as a plain-SVG chart and copied as an image; "Save this view" on a table stores the filters, sort, columns, county context and chart as a saved view (`type: 'table'`) beside the map views; opening one re-runs the query and says when the row count changed; ` ```view:<slug> ` embeds render the table or chart in a page. Nothing extra to deploy.
- **MCP for assistants** (P5-50/51/52/57): `POST /mcp` with personal tokens (account page; "Allow writes" opt-in) or OAuth 2.1 for ChatGPT/Claude connectors (`OAUTH_ISSUER` = the API's public https origin; `npm run oauth-clients -- list|disable <id>` to cut a client off). Read tools, five write tools (no delete; every write attributed "via <client>" in the audit log and activity feed), and the place-fetch tools. Setup and the tool table are in `docs/MCP.md`.
- **Data source registry** (P5-56): `library/sources/<slug>/meta.json` entries describe datasets held elsewhere (provider, coverage, fields, how to get it, why it matters); pushed like any content after `npm run validate:library -- --dir <path>` (repo root), then Reindex. Ask lists matching sources with how to query each for a place and says they are pointers, not held data; the "Data sources" wiki page groups them by question. Nothing extra to deploy.
- **Link inspection and the ingest plan** (P5-59): a dropped link is looked at before it is downloaded — ArcGIS layer or service, Socrata dataset, direct file, data-portal page, or an ordinary web page — and the result is stored on the entry as `inspection` (data, never applied). A service is never downloaded; its metadata becomes the text the P5-47 filing suggestion is made from. The entry then offers "Register as a data source" with the block prefilled from the metadata (every machine-filled value carries an "inferred" chip until somebody saves it), and an admin records an `ingest` plan — `index`, `fetch-on-demand`, `replicate` or `document` — which the entry explains in plain words. "Replicate now" (admin, queued) pages a whole ArcGIS/Socrata/download source or a fetched file into `library/datasets/<slug>/` as CSV (+ GeoJSON when there is geometry) at status `needs-review`, with `lineage.from` and a proposed `layer` block; a `replicate` plan Nick does by hand flips to done at the next Reindex when a dataset turns up whose lineage names the entry. The landing's admin panel gains four "to ingest" rows, each deep-linking to the exact rows it counted (`/library?attention=…`). Also an MCP tool (`inspect_link`) and an Ask tool, both read-only and capped at one link per question. Audited as `library.inspect`, `library.plan` and `library.replicate`. Nothing extra to deploy beyond the four envs above.
- **Place report** (P5-58): `/place` (internal, lazy) and `POST /api/library/place/report` run every applicable data source for one address, point or county at once — three at a time, under `PLACE_REPORT_TIMEOUT_MS`, at most `PLACE_REPORT_MAX_SOURCES` — then add the county's public layer values, the organizations within 50 miles, and a summary from Ask over those findings alone (its tool loop is off; the fetches already ran). Every outbound call is the P5-57 path, so the same host guard, caps and per-source limiter apply and nothing new needs allowlisting. Reports are cached at `library/derived/place/<placeKey>.json` for a week and audited as `place.report`; `GET /api/library/place/report/:placeKey` reads the last one back. Also an MCP tool (`place_report`). Nothing extra to deploy beyond the two envs above.
- **Page editor** (P5-49): toolbar, side-by-side preview, drafts in the browser (`blo:draft:<slug>`, wiped at logout), citations from recent Ask answers, embed picker. Saving sends `If-Unmodified-Since`; the server answers `412` when the page changed underneath, and the editor offers reload or overwrite. Nothing extra to deploy.
- **Map layers in the knowledge base** (P5-45): `/layers` and `/layers/:id` (internal only) describe every public county layer and show its county-by-county table from the same public CSVs the map loads; nothing new is served. Ask knows the layers through `server/src/prompt/publicLayers.generated.json` — regenerate with `npm run export:layers` whenever `src/config/layerRegistry.ts` changes (a test fails when it is stale).
- **One taxonomy** (P5-63): topics (what something is ABOUT — the public map's eight layer categories plus `land`, `water`, `hazards`, `agriculture`, `places`, `network`), purposes (what a document is FOR — `strategy`, `research`, `outreach`, `ideas`) and kebab-case tags all live in `src/config/taxonomy.ts`. `npm run export:layers` writes it to `server/src/prompt/taxonomy.generated.json` as well as the layer registry — **regenerate it whenever the taxonomy changes**; a test on each side fails when the export is stale. Reindex folds every manifest's `category` and `tags` through the alias table (`demographics` → `demographic`, `flooding` → `flood`, `primary-sources` → `research`), keeps a word it does not know, warns once, and counts it under "Entries with no topic". To migrate a content tree: from `server/`, `npm run library -- retag --dir <path>` prints a table and writes `<path>/retag-report.md` (dry run, nothing written; a topic is proposed for entries that carry only a purpose — from their tags, then from their title with the model when `ANTHROPIC_API_KEY` is set); rerun with `--apply` to rewrite the manifests, then push and reindex.
- **Organization and dataset shape** (P6-1, P6-2): two more vocabularies the datasets browser groups by. **Organization** — who published a thing — lives in `src/config/organizations.ts` (canonical id, display name, parent for the USDA sub-units, aliases) and is exported to `server/src/prompt/organizations.generated.json` by the same `npm run export:layers`; **shape** — `areas` (areas and boundaries) · `points` (sites and points) · `statistics` (by county or tract) · `records` (no location) — sits beside the topics in `src/config/taxonomy.ts` and rides in `taxonomy.generated.json`. Tests on both sides fail when either export is stale. Reindex files every entry: the organization from a manifest's `organization` field, else its `source.provider` or its free `source` prose folded through the aliases (a publisher the vocabulary does not know keeps its own text and is counted under "Datasets with no organization"); the shape from a `shape:` override, else a layer block's `geometry`, a source's `placeQuery.by` and access notes, or a held table's columns (GEOID/FIPS → statistics, lat/lng → points, GeoJSON polygons → areas). Both ride on every catalog row and list row, filter as `?organization=` and `?shape=`, and are exposed by MCP `search_library`. To migrate a content tree, from `server/`: `npm run library -- retag --organizations --shapes --dir <path>` writes `<path>/retag-organizations.md` and `<path>/retag-shapes.md` (dry run); rerun with `--organizations --apply` to write `organization` into the manifests, then push and reindex. The shape pass is **report only** — the shape is re-derived at every reindex, and a wrong reading is corrected by writing `shape:` on that one manifest. Adding a publisher is an alias in `src/config/organizations.ts` plus `npm run export:layers` — never a new word in a manifest.
- **In-app document viewer** (P5-44): `GET /api/library/file/:slug/:filename?disposition=inline` serves `inline` only for pdf, images, text, markdown, csv/tsv, json/geojson — html, svg, office files and archives stay attachments no matter what is asked. Views are audited `library.view` (kept out of the activity feed). The client renders from a same-origin blob, so it works under dev's `SameSite=Lax` cookie too. Files over 25 MB fall back to download. Nothing extra to deploy.
- **Compressed, revalidated, list-sized responses** (P5-88): JSON answers over 1 KB are gzipped (`compression`, JSON only — file downloads and the CSV export stream their own bytes and are deliberately outside the filter). The catalog list, one entry, the internal layer manifest and the kb landing config send `Cache-Control: private, no-cache` with a weak ETag, so an unchanged answer costs a `304` with no body — `private` because every one of them is behind the internal session and no shared cache may hold a copy. The list endpoint sends **list rows**: `meta` cut to what a list reads (description, url, layer presence, supersededBy, the view fields, and `source.provider` / `source.lastError` / `fetch.status` / `suggested` / `inspection.kind` / `ingest.plan`), which took a real catalog from 213 KB raw / 48 KB gzipped to 64 KB / 12 KB. `GET /api/library/catalog/:slug` still returns the whole manifest, and `?full=1` on the list is the bulk escape hatch for the CLI or a one-off audit. The kb landing config and the archived-row scan behind every entry read are cached in memory and rebuilt whenever a catalog row is written (reindex included), which is what made `GET /api/library/kb` a 1.1 s call. Nothing extra to deploy beyond the fresh `npm install`.
- **Raw escape hatch (rclone):** if the CLI is ever unavailable, plain rclone works against the same bucket — but note `rclone sync` **deletes remote strays by default**, which is why the CLI exists:
  ```bash
  rclone config create blo-b2 s3 provider=Other \
    endpoint=https://s3.us-west-000.backblazeb2.com \
    access_key_id=<key-id> secret_access_key=<app-key>
  rclone copy blo-b2:blo-library/library ./library-local/library   # pull (copy, not sync — non-destructive)
  rclone copy ./library-local/library blo-b2:blo-library/library   # push, then hit Reindex in the app
  ```

### Account management (internal library)

Internal-library accounts have **no email flows** — the admin CLI is the only way accounts are created and passwords reset. Run it from `server/` on any machine that can reach the same Postgres the API uses (set `DATABASE_URL` in `server/.env` or the shell):

**Bootstrap:** after the first deploy with `DATABASE_URL` set, create the first admin account with `npm run users -- create <yourname> --role admin` — there is no default account and no signup flow, so until you run this nobody can log in.

**On Railway (production):** the database is on the project's private network, so run the CLI inside the service instead of from a laptop — an empty password line makes it generate one, printed once:

The remote side joins the arguments and runs them as one shell line, so pass the pipeline plainly (no `sh -c`):

```bash
railway ssh --service blo-map-api -- "echo | node dist/cli/users.js create <username> --role admin"   # generates a password, printed once
railway ssh --service blo-map-api -- "echo | node dist/cli/users.js create <username>"                # a regular member
# a chosen password: base64 it locally so no shell can expand a $ or a quote on the way in
B64=$(printf '%s\n' '<password>' | base64)
railway ssh --service blo-map-api -- "echo $B64 | base64 -d | node dist/cli/users.js reset-password <username>"
```

The person then changes it on their Account page (P5-76).

```bash
cd server
npm run users -- create <username> [--role admin|internal]   # prompts for password (hidden), or leave empty to generate one
npm run users -- reset-password <username>                   # also revokes all of their live sessions
npm run users -- disable <username>                          # offboarding: revokes live sessions — their very next request 401s
npm run users -- enable <username>
npm run users -- list                                        # username, role, status, created (never hashes)
```

- **Roles:** `internal` (default) can log in and use the library; `admin` additionally passes admin-gated routes. Usernames are 2–64 chars of letters, digits, `. _ -`; passwords ≥ 8 chars (generated ones are 16).
- **Changing your own password** (P5-76): any logged-in user can do it from **Account → Change password** (`POST /api/account/password`) — no admin needed, and the CLI stays the path only for someone who has *forgotten* theirs. It verifies the current password with the same hash the login uses, enforces the same ≥ 8-character minimum, is capped at **5 attempts per hour per account** (429 after that), writes an `account.password` audit row, and **signs out every other session** for that account — the browser making the change stays signed in.
- **Offboarding = `disable`**, not delete — the account row is kept so the audit trail stays intact.
- Every CLI action is written to `library_audit` (actor `cli`).
- If the CLI prints "Cannot reach the library database", `DATABASE_URL` is unset or wrong — it must point at the **same** Postgres instance as the API service.

**Login protections (no configuration; know they exist before you debug a login):**

- **Per-IP:** 10 login attempts per hour per address → `429`.
- **Per-username:** 20 failed attempts within a rolling hour locks that username for the rest of the window — *including* attempts with the correct password, which return the same generic `401` as any other failure (a guesser must not be able to tell a lockout from a wrong password). A successful login clears the counter. So: "my password is right and I still get 401, and nobody else is affected" = this lockout. The counter is in-process, so an API restart clears it; the 20 `login.failure` rows in `library_audit` (with a salted IP hash and truncated user-agent, never the raw IP or the password) are the durable record.
- **Origin:** a browser `Origin` header that is not in `ALLOWED_ORIGINS` (and is not this host) is rejected by the login route itself, not only by CORS. A cross-origin frontend that logs in *must* be listed in `ALLOWED_ORIGINS` or every login 401s.
- **MCP write access (P5-52):** an assistant can add notes, append to pages, drop links and save views only with the `write` scope — a personal token minted with **Allow writes** ticked on the account page, or an OAuth connection the person granted `write` at the consent screen. Read-only credentials get `insufficient_scope` and the attempt is audited. There is no delete tool, and every write lands two `library_audit` rows (the change and the `mcp.<tool>` call) carrying `detail.via` — the client's name — which is what puts "… via ChatGPT" on the activity feed. Revoking the token or disconnecting the app from **Account** cuts it off immediately. See **docs/MCP.md** section 6.
- **Session cookies** are `Secure` whenever the request arrived over HTTPS (via `X-Forwarded-Proto`, so `TRUST_PROXY_HOPS` must be right) and `SameSite=None` only when `NODE_ENV=production`. Logging in again revokes the previous session. Sessions dead (expired or revoked) for more than 7 days are deleted from `library_sessions` once per boot.

---

### Cookies and the API hostname (read before the first login)

The internal session is an **httpOnly cookie**, and a cookie is first-party only
when the API and the site share a registrable domain. So this topology **cannot
log anyone in**:

```
site:  https://map.blacklandownership.com
API:   https://blo-map-api-production.up.railway.app    ← different domain
```

The cookie must then be `SameSite=None`, which Chrome's third-party cookie
restrictions and Safari's ITP both drop. CORS is satisfied, so **login succeeds and
sets the cookie — the browser just never sends it back.** You see a page flash, an
immediate bounce to `/login`, and a wall of 401s. **Nothing in the server logs looks
wrong**, because from the server's side these are ordinary unauthenticated requests.
That is what makes this expensive to diagnose.

**Fix A (no DNS, preferred when the subdomain is stuck): proxy the API through
the site.** `netlify.toml` rewrites `/api/*` to the Railway host with
`status = 200`, so the browser only ever talks to the site's own origin and the
cookie is first-party. It must sit **above** the SPA catch-all, or `/*` swallows
it into `index.html`.

```toml
[[redirects]]
  from = "/api/*"
  to = "https://blo-map-api-production.up.railway.app/api/:splat"
  status = 200
  force = true
```

Then: Netlify `VITE_API_URL=https://map.blacklandownership.com`, Railway
`SESSION_COOKIE_SAMESITE=lax` and **`TRUST_PROXY_HOPS=2`** — Netlify is now a
second hop, and this must match reality or per-IP limits are spoofable. Leave
`OAUTH_ISSUER` on the railway.app host; OAuth/MCP clients reach the API directly
and the proxy does not affect them. Costs a little latency and Netlify
bandwidth; needs no DNS and no custom domain.

**Fix B: serve the API from a subdomain of the site.** Then both are
`*.blacklandownership.com`, the cookie is first-party, and `lax` works everywhere.

```bash
railway domain api.blacklandownership.com --service blo-map-api   # prints a CNAME target
# DNS: CNAME  api  →  <target Railway printed>
railway variables --service blo-map-api \
  --set SESSION_COOKIE_SAMESITE=lax \
  --set OAUTH_ISSUER=https://api.blacklandownership.com
# Netlify: VITE_API_URL=https://api.blacklandownership.com
#   then Deploys → Trigger deploy → "Clear cache and deploy site"
```

**All five steps or none.** A live subdomain with the frontend still calling the
`railway.app` host leaves the cookie third-party and login still broken.

- **`VITE_API_URL` is inlined at BUILD time.** A plain redeploy will not pick it up —
  you need "Clear cache and deploy site".
- **`OAUTH_ISSUER` must match the hostname the API answers on**, or issued tokens
  fail validation.
- **`ALLOWED_ORIGINS` does not change.** It lists *browser* origins (the site), never
  the API's own hostname.
- **It does not have to be `api`.** Any subdomain of the site works — `kb.`,
  `backend.`, anything. Pick whatever is free.

#### A registered-but-unverified custom domain looks broken in a specific way

`railway domain --service <svc> --json` lists what the service already holds. If the
hostname is **already there**, `railway domain <host>` answers *"Domain is not
available"* — it is refusing to re-add, not reporting a conflict elsewhere. That is
not a problem to solve; read the required CNAME off the dashboard instead.

Until Railway **verifies** the DNS and issues a certificate, its edge answers
`{"status":"error","code":404,"message":"Application not found"}` for that hostname
even when you force the right Host header, while the `*.up.railway.app` name on the
same IP returns 200. So a 404 there means *unverified*, not *wrong target* — and the
cert will be the generic `*.up.railway.app` wildcard, which fails verification with
*"no alternative certificate subject name matches"*. Both symptoms are expected for
a pending domain and neither tells you the CNAME is wrong. Verify a candidate target
with `curl -sk --resolve <host>:443:<ip>` before changing DNS on the strength of a
guess.

#### "Domain is not available" from `railway domain`

Railway refuses a hostname that already resolves to a conflicting target. Check DNS
before assuming the name is taken:

```bash
dig +short CNAME api.blacklandownership.com
```

On 2026-10-06 this returned a **stale CNAME to `3s9ph0wg.up.railway.app`** — a dead
Railway host that answered 404 and served only the generic `*.up.railway.app`
wildcard cert, so `curl` failed with *"no alternative certificate subject name
matches"*. Delete the stale record at the DNS provider (GoDaddy, `ns53/ns54
.domaincontrol.com`), then retry.

If it is still refused, the domain is claimed by **another Railway project** in the
same account — `railway list` shows them. Release it there, or just use a different
subdomain, which is faster and works identically.

**There is no config-only workaround.** `SameSite=None` is already the default and is
precisely what the browser refuses. Until the subdomain and rebuild are in place the
only way in is allowing third-party cookies for the site in browser settings — fine
for one developer, not a deployment.

**Locally none of this applies:** the site and API are both on `localhost` (cookies
ignore port, so they are same-site) and `NODE_ENV` is not `production`, so
`sessionSameSite()` returns `lax`. **Local login working tells you nothing about
whether production login works.**

---

### Setting a Railway variable (and why to skip the deploy)

```bash
cd server
# The value never reaches a command line or a shell history this way.
grep '^KEY=' .env | cut -d= -f2- | tr -d '\n' \
  | railway variable set --stdin KEY --skip-deploys
railway variables --json | python3 -c "import json,sys; print('KEY' in json.load(sys.stdin))"
```

`--skip-deploys` because setting a variable otherwise **restarts the service**,
and the API deploys manually (below) — so a restart before the code that needs
the variable has shipped is downtime for nothing. The next `railway up` picks
it up.

**`MAPBOX_ACCESS_TOKEN` (P9-11, set 2026-10-08).** The address search on a
working set's map proxies through `GET /api/geocode/suggest` so the calls can
be counted (`recordUsage` keys on the path) and rate-limited, and so our server
is not an open geocoder. Without the variable the route answers
`{ hits: [], unavailable: true }` and the box says "Address search is not
switched on for this server" — deliberately not "Nothing found", which would
blame the address for a deploy problem.

It is the **same public `pk.` token** the client bundle already carries for map
tiles, copied rather than moved: `mapbox-gl` draws tiles in the browser and
needs `VITE_MAPBOX_ACCESS_TOKEN`, so removing it from the root `.env` blanks
every map. **The proxy buys counting, not secrecy.** The control that actually
limits abuse of a public token is a URL restriction on it in the Mapbox
account, which is a setting there and not something in this repo.

### Deploying the API is MANUAL — merging to `main` does not do it

**The `blo-map-api` service has no GitHub connection.** Its `source.repo` is
`null`, so nothing about a push or a merge reaches it. Netlify *is* connected to
`main`, so a merge ships the **frontend only** and the API silently stays where
it was.

This is how production ran **two-week-old API code** while the frontend was
current: phase 6 and phase 7 merged on 2026-10-06, Netlify rebuilt, and the API
kept serving the 2026-09-22 build. `/api/working-sets` 404'd because it had
never been deployed.

```bash
cd server            # NOT the repo root — see below
railway up --service blo-map-api --detach
```

**Upload from `server/`, not the repo root.** `railway up` honours **neither
`.gitignore` nor `.railwayignore`** — from the root it packs ~389 MB (mostly
`.git` at 292 MB, plus untracked `source-data/` and `venv/`) and Cloudflare
rejects it:

```
Failed to upload code. File too large (389622112 bytes)
413 Payload Too Large
```

Adding a `.railwayignore` changes nothing; the upload grew by exactly the size
of the file. `server/` is ~6 MB of tracked content and uploads instantly. Root
Directory is **not** set on the service, which is why `server/` is the correct
context — if someone sets it to `server` later, this flips back to the root and
the ignore problem returns.

Check what is actually deployed before trusting it:

```bash
railway status            # "Recent Deployments" with timestamps — a gap means a gap
```

#### A 401 does NOT prove a route exists

This is how the staleness was missed for a day. Probing `/api/working-sets`
without credentials returned **401**, which reads as "exists, auth-gated". It
was not: guards answer before routing, so a missing route and a protected route
are indistinguishable without a valid credential.

Use the site token and look for **Express's own 404 body**:

```bash
TOK=$(curl -s -X POST $API/api/auth -H 'Content-Type: application/json' \
        -d "{\"password\":\"$STAGING_PASSWORD\"}" | jq -r .token)
curl -s -H "Authorization: Bearer $TOK" $API/api/working-sets
#  {"error":"unauthorized"}      → exists, needs a session cookie
#  Cannot GET /api/working-sets  → NOT DEPLOYED  (server: railway-hikari)
#  <title>Error</title> via Netlify → the proxy forwarded a Railway 404
```

`server: railway-hikari` on an HTML 404 is Express. `server: Netlify` on one is
the proxy relaying it.

---

## 2. Frontend (Netlify)

Build settings are already in `netlify.toml` (build `npm run build`, publish `dist`, SPA redirect, security + cache headers). Point the prod Netlify site at the **`main`** branch.

**Environment variables** (Site settings → Environment variables) — Vite inlines these at **build time**, so you must **rebuild after changing them**:

| Env | Value | Notes |
|---|---|---|
| `VITE_API_URL` | the backend URL from step 1 | **Required.** Without it the built app disables AI features (it will not silently call localhost). No trailing slash. |
| `VITE_MAPBOX_ACCESS_TOKEN` | your Mapbox public token (`pk.…`) | Required for the map to render. |
| ~~`VITE_RENTCAST_API_KEY`~~ | remove it | Since 2026-12-25 the browser asks `GET /api/listings` and the key is `RENTCAST_API_KEY` on **Railway**. Nothing in the bundle reads this variable; delete it from Netlify. |
| `VITE_STAGING_GATE_ENABLED` | *(leave unset on prod)* | Only set `true` on a staging site to show the password pill. |

- [ ] Set the three required vars, leave the staging flag unset.
- [ ] Trigger a deploy (Deploys → Trigger deploy → **Clear cache and deploy site** to guarantee the new envs are inlined).
- [ ] Open the site: the map loads, and a suggested-chip query returns a ranked list (that confirms the frontend↔backend↔Anthropic path end-to-end).

---

## 2b. Step-1 security gate (what CI/local checks prove before any internal feature ships)

Phase 5 adds an internal, login-gated tier on top of the public map. Before each release, the **Step-1 gate** must be green — it is the automated proof that the public map is unregressed and the auth boundary holds:

| Check | Command | What it proves |
|---|---|---|
| Auth 401 sweep | `cd server && npx vitest run src/__tests__/authSweep.test.ts` | Walks the real Express router table; **every** registered route that is not in the explicit public set (`/api/health`, `/api/session`, `/api/auth`, `/api/login`, the dashboard shell) must return a bare `401` unauthenticated — including with a forged session cookie — and every mutating route must return `403 forbidden` with a valid session but no CSRF header. A new route is guarded or the test fails; there is no allowlist to forget (P5-19). |
| Bundle-leak check | `npm run build` (runs automatically as `postbuild`; standalone: `npm run check:bundle-leaks`) | Greps `dist/` for a canary list of internal-only strings (cookie name, DB table names, dev credentials, bucket name, dataset slugs, and **content words** such as the initiative name — maintained in `scripts/check-bundle-leaks.mjs`), and requires every file under `dist/datasets/` to be a git-tracked public dataset. Fails the build if internal code or content reaches the world-readable client bundle (P5-19). |
| Public-map regression | `npm run test:e2e` | Full Cypress suite against its own build in `dist-e2e/` (API base = the preview origin, so stubbed internal specs work) — map loads, layers toggle, onboarding works, the chat page against a stubbed stream. Leaves `dist/` untouched. |
| Server + frontend units | `cd server && npx vitest run` / `npx vitest run` | Login/session/CSRF behavior, middleware denials, UI auth state. |
| `noindex` on internal routes | in `netlify.toml` | `/login` and `/account` send `X-Robots-Tag: noindex, nofollow` — the internal entrance stays out of search results. |

A new route is guarded by default: only routes listed in the sweep's public set may answer without a session, so adding one there is a deliberate, reviewable act. If you add internal subject matter (a dataset family, an initiative), add a canary for it in `scripts/check-bundle-leaks.mjs` in the same PR — the gate catches only what it knows.

### Pre-deployment audit (P5-19, 2026-09-04)

The branch was audited before its first deploy (three parallel code audits + a manual probe sweep against the running API; findings and verdicts are in `specs/phase5-tickets.md` under P5-19). Everything fixable was fixed on the branch. What the audit leaves for the deploy itself:

- [ ] `NODE_ENV=production` is set (the server warns loudly at boot when it is unset, but does not refuse to start).
- [ ] The DB connection verifies TLS: either the host's certificate chains to a public CA, or `PGSSL_CA` is set. Never ship with `PGSSL_NO_VERIFY`.
- [ ] `TRUST_PROXY_HOPS` matches the real topology (section 3); the login and per-user limiters, the IP hashes on login audit rows, and the budget all key on the client IP.
- [ ] The API's Postgres role owns only the `library_*` and `usage_events` tables (no superuser).
- [ ] The B2 read-only team key is scoped to the library bucket; objects are stored with an extension-derived `Content-Type`, so nothing uploaded renders inline from the bucket.
- [ ] Pre-existing, outside this branch: the RentCast key in the public bundle (`LAUNCH_CHECKLIST.md`) — proxy + rotate with the listings feature.

---

## 3. Verify the topology (5 min, important)

The per-IP rate limit and per-IP budget depend on the server seeing the **real client IP**.

- [ ] With a `STAGING_PASSWORD` set (or temporarily), unlock a staging token and hit `GET /api/health/usage`; make a couple of chat requests and confirm `uniqueIps` increments by real distinct clients, not `1`.
- [ ] If a CDN (Cloudflare, etc.) fronts the backend, set `TRUST_PROXY_HOPS=2` and redeploy.
- [ ] **Log in as a real internal user and load `/kb`.** This is the only check that
      catches the cross-site cookie problem — `/api/health`, CORS, the public map and
      the usage dashboard all pass while internal login is completely broken. It was
      missing from this list until 2026-10-06, which is why a cutover shipped with no
      working login.

---

## 4. Backstops & monitoring

- [ ] **Anthropic spend limit / alert** on the API key — a hard cap behind the app's daily budget in case anything slips.
- [ ] **Uptime monitor** on `GET /api/health` (any pinger — UptimeRobot, Better Stack, etc.).
- [ ] Know the daily-cap behavior: once the budget trips, the app returns a friendly "hit today's usage cap" message and resets at UTC midnight. Raise `DAILY_BUDGET_TOKENS` if legitimate traffic hits it.

---

## 5. Known one-time blip at cutover

The token signing secret changed in this release. Any returning user holding a token from an older build gets **one** silent 401 on their next action, then the client auto-re-mints and shows "Session refreshed — please send that again." It self-heals on the next send — no action needed, just don't be alarmed by a brief 401 blip in logs right after deploy.

---

## Rollback

- **Frontend:** Netlify → Deploys → pick the previous deploy → "Publish deploy" (instant).
- **Backend:** redeploy the previous commit/image on your host. Env vars persist across redeploys.
- **Code:** `main` fast-forwarded from `ux-redesign-phase4b`; the prior prod commit was `ab6c97a` if you need to reset.

---

## Scaling note (later, not now)

The rate-limit and budget counters are in-memory per process, so they reset on each backend redeploy and don't share state across replicas. Fine for a single instance. Before scaling the backend horizontally, move both to Redis (the code comments mark where).

See also: **STAGING.md** for the PM/stakeholder preview site and the password-tier mechanism.
