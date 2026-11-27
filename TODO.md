# TODO — as of 2026-11-27 (branch `main` at `73bffbc`, clean, equal to `origin/main`)

## Current Task
- [ ] **Phase 16 in flight (2026-11-27):** landed and green — P16-0, -1, -2, -3, -5, -7,
      -8, -9, -10 (suite 3,002 passed / 18 skipped; vue-tsc clean; public-map Cypress
      13/13). Running: P16-6 (provider per route, Claude fallback, provenance, plus
      three seams the eval harness asked for). Then P16-4 / P16-11 / P16-13 in
      parallel, then P16-12 (the paid comparison, ≤ $45), then P16-14.
      Both API keys are in `server/.env` (gitignored). Nothing committed yet.
- [ ] **UX density audit — passes 1–3 deployed; pass 4 (finding 9) committed** —
      `specs/ux-audit-density-2026-11-27.md`. Every finding is actioned except two
      left by decision: the three test-save derived columns on the Livability set
      (real library data — Nick's call) and the public map's CountyRail.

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
- [ ] **[CHORE] ESLint has no config** — `npm run lint` has never had anything to run
      against. Placeholder in `specs/refinements-backlog.md` (2026-11-27). Land between
      phases, not mid-16.
- [ ] **[CHORE] Public map chat box has no e2e spec** — placeholder in
      `specs/refinements-backlog.md` (2026-11-27). Size S, no dependencies.
- [ ] Phase 14 follow-ups: see `specs/phase14-chat-drives-the-app.md`.
- [ ] Open items carried from phase 7 (recorded decline for inferred fields;
      the nine P7-10 date readings) — status unknown since 2026-10-08, check
      before assuming.
