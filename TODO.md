# TODO — as of 2026-11-27 (branch `main` at `73bffbc`, clean, equal to `origin/main`)

## Current Task
- [ ] **UX density audit — pass 1 landed, pass 2 next** — `specs/ux-audit-density-2026-11-27.md`.
      Pass 1 (items 1–2: disjoint kind buckets, new words, headed rows) is in the
      working tree, uncommitted. Pass 2 = items 3–5: More-filters disclosure with
      Where it lives + Topic visible, Group by to the result line, empty-value chips
      out, row diet with readiness/gap lines behind an expansion.
- [ ] **Confirm the production API is at phase 14.** Railway deploys only by hand
      (`docs/DATA-AND-DEPLOY.md` §6) and this machine's CLI session has expired.
      `railway login`, then from `server/`: `railway status --json` and read
      `latestDeployment` (status, commit). 15 server files — the phase 14 chat
      tools — changed after the last recorded API deploy (2026-10-20). If it is
      behind: `LIBRARY_REMEDIATE=0` on Railway first, then
      `cd server && railway up --service blo-map-api --detach`.

## Completed
- [x] Phases 6–15 merged to `main` (last commit 2026-10-22).
- [x] Frontend is live at phase 15: the production index bundle carries
      `WelcomeOverlay`, `ChatContextView` and `SetView` (checked 2026-11-27).
- [x] Phone login fixed 2026-10-07 by proxying `/api/*` through the site
      (`netlify.toml`) — no DNS change needed.
- [x] Local stack verified 2026-11-27: `npm run demo` boots against the local
      Postgres `blo_library` (accounts `nick`, `dev-admin`); login, `/kb`,
      `/chat-context`, `/analysis` and the welcome overlay render with no
      console errors.

## Next Steps
- [ ] **Review `specs/phase16-spec-inference-coop.md`** (draft, uncommitted, 2026-11-27):
      provider seam + OpenAI-compatible adapter for inference.coop, `web_search`/`fetch_page`
      tools, a tool-sequencing eval, trace UX. Six decisions listed at the end need Nick.
- [ ] Phase 14 follow-ups: see `specs/phase14-chat-drives-the-app.md`.
- [ ] Open items carried from phase 7 (recorded decline for inferred fields;
      the nine P7-10 date readings) — status unknown since 2026-10-08, check
      before assuming.
