# TODO — as of 2026-11-27 (branch `main` at `73bffbc`, clean, equal to `origin/main`)

## Current Task
- [ ] **Phase 16 in flight (2026-11-27):** P16-0 smoke script, P16-1 ModelClient seam,
      P16-7 Brave web_search, P16-8 fetch_page — four subagents, server/ only. Blocked
      inputs: `INFERENCE_COOP_API_KEY` and `BRAVE_SEARCH_API_KEY` are not in `server/.env`
      yet (P16-0 cannot run; P16-7's fixture is from Brave's documented schema).
- [ ] **UX density audit — pass 1 deployed (38d3426), pass 2a committed, pass 2 next** —
      `specs/ux-audit-density-2026-11-27.md`. Pass 2a: one-line set rows, "Place report",
      the strip rendered once by the shell, chat no longer overflows with the pane open.
      Pass 2 = items 3–5: More-filters disclosure with Where it lives + Topic visible,
      Group by to the result line, empty-value chips out, row diet with readiness/gap
      lines behind an expansion (Nick: inspectable, never on page load).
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
- [ ] **Phase 16 — `specs/phase16-spec-inference-coop.md`** (v0.2, decisions taken and
      15 tickets written 2026-11-27, uncommitted). Start with P16-0 (gateway smoke test,
      half a day, needs `INFERENCE_COOP_API_KEY`) and P16-1 (the `ModelClient` seam) in
      parallel; P16-7/P16-8 (Brave search, fetch_page) can run beside them. P16-14 is
      gated on the prod-at-phase-14 check above.
- [ ] Phase 14 follow-ups: see `specs/phase14-chat-drives-the-app.md`.
- [ ] Open items carried from phase 7 (recorded decline for inferred fields;
      the nine P7-10 date readings) — status unknown since 2026-10-08, check
      before assuming.
