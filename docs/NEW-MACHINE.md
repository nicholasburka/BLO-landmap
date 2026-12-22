# Setting up another machine

What a second computer needs to work on this project, and what it does not.
For running the stack day to day see `RUN-LOCAL.md`; for the rules about
pushing data see `DATA-AND-DEPLOY.md`.

## 1. The short answer about `library-staging/`

**Do not copy it.** It is 4.7 GB and holds nothing you cannot rebuild:

| What | Size | Why it does not travel |
|---|---|---|
| `download/<source>/` caches | 4.6 GB | Source files from NASS, OpenFEMA, ECHO, NCES, HMDA and the rest. Re-downloaded by running the script again. |
| `wave1…wave6/`, `push/` staged trees | ~70 MB | Copies of manifests and CSVs that were already pushed. The bucket is the original; `npm run library -- pull` brings them back. |
| the 43 import scripts | 756 KB | **These did matter** — they are now `library-imports/` in this repo. |

So: clone the repo, and the only thing you lose by leaving the folder behind
is download time on the next import.

## 2. Toolchain

- Node 22 (this machine runs 22.12), npm. `npm ci` at the repo root and again in `server/`.
- Python 3.11 for `library-imports/` (standard library only; no requirements file).
- Postgres for the library half — see `DATA-AND-DEPLOY.md` §10, which covers
  `createdb blo_library`, the `sslmode=disable` gotcha, creating an admin
  user and the first reindex.
- The Railway CLI (`npm i -g @railway/cli`) to deploy.

## 3. Credentials

None are in git. Copy `server/.env` across by hand (1Password, or read it on
the old machine) — or rebuild it from `server/.env.example`, which lists every
optional key with its default. What a working `.env` holds today:

| Variable | What breaks without it |
|---|---|
| `ANTHROPIC_API_KEY` | chat, Ask, the assistant |
| `SESSION_HMAC_SECRET`, `BETA_PASSWORD` | login |
| `ALLOWED_ORIGINS`, `PORT` | the client cannot reach the API |
| `DATABASE_URL` | the whole library half: catalog, layers, sets, login |
| `LIBRARY_BUCKET_*` (endpoint, region, name, key id, secret) | the library's files — **one bucket, shared with production** |
| `MAPBOX_ACCESS_TOKEN` | the map |
| `CENSUS_API_KEY`, `FCC_API_KEY`, `FCC_USERNAME` | two import scripts |
| `BRAVE_SEARCH_API_KEY`, `INFERENCE_COOP_API_KEY` | web search; the non-Anthropic model route |
| `LIBRARY_REMEDIATE=0` | a restart would spend money re-remediating (§3) |
| `STAGING_PASSWORD`, `BUDGET_BYPASS` | the staging tier and the local budget bypass |

The **reindex token** is not in `.env` — it lives on Railway. Recover it with:

```bash
cd server && railway variables --json | python3 -c 'import sys,json; print(json.load(sys.stdin)["LIBRARY_REINDEX_TOKEN"])'
```

Keep it out of the repo. It is what lets a local `push` reindex production:

```bash
cd server
LIBRARY_API_URL=https://api.blacklandownership.com \
LIBRARY_REINDEX_TOKEN=<token> \
npm run library -- push --dir /path/to/staged/tree
```

## 4. Deploying

The frontend deploys itself: Netlify builds from `main`, so a push is a
deploy. **The API does not.** It only moves when somebody runs, from `server/`:

```bash
railway login          # once per machine, opens a browser
railway link           # once per checkout: pick the BLO map API service
railway up             # from server/, deploys the API
```

`railway up` is the command that has been owed at the end of most data and
server work in this project. Nothing on the server side — new routes, chat
tools, prompt changes, layer-manifest parsing — is live until it runs. The
client half of the same commit is already live, which is why a page can call
a route that 404s for a few hours.

As of 2026-12-21 the API is behind `main`. Waiting on the next `railway up`:
the working-set lifecycle and profile routes, the hold-as-dataset route, the
chat's add/remove/publish/list tools, topics on layers, and the daily budget
changes.

## 5. First hour on a new machine

```bash
git clone <remote> && cd BLO-latest
npm ci && (cd server && npm ci)
# put server/.env in place (§3)
createdb blo_library                       # DATA-AND-DEPLOY §10
cd server && npm run users -- create <you> --role admin
cd .. && npm run demo                      # API + Vite together
# in the app: Account → Reindex now, or: cd server && npm run library -- reindex
```

Then read, in this order: `DATA-AND-DEPLOY.md` §0 (one bucket, shared with
production — a push is a production data change), `RUN-LOCAL.md`, and
`specs/review-fixes-2026-12-19.md` for what is queued.

## 6. Things that will bite

- **One bucket.** Local and production read and write the same storage. Run
  `npm run library -- status` and read the "Changed" list line by line before
  any push.
- **`railway up` is manual and easy to forget.** See §4.
- **The layer manifest takes ~18 s on a cold call**, so a freshly started
  stack shows an empty-looking Layers list for a moment. Wait before judging
  anything layer-dependent, in a browser or in a test.
- **`.env` is read at boot** and `tsx watch` only watches `src/`, so an
  `.env` change needs a restart.
- **No ESLint config exists**, so `npm run lint` can never pass and it
  carries `--fix`. The gates are `npm run type-check`, `npx vitest run`
  (root and `server/`), `npm run build-only`, `npm run check:bundle-leaks`.
