# TODO — as of 2026-11-27 (branch `main` at `73bffbc`, clean, equal to `origin/main`)

## Current Task
- [ ] **Phase 16 in flight (2026-11-27):** wave 1 landed and green (P16-0 smoke run,
      P16-1 seam, P16-7 Brave search, P16-8 fetch_page spliced into MCP_TOOLS; suite
      2,876 passed / 14 skipped). Wave 2 running: P16-2 (loops onto ModelClient) and
      P16-5 (OpenAI-compatible adapter). Both API keys are now in `server/.env`
      (gitignored). Next: P16-4, P16-6, P16-9, P16-10 once P16-2 lands.
- [ ] **UX density audit — passes 1, 2a, 2 deployed; pass 3 committed** —
      `specs/ux-audit-density-2026-11-27.md`. Pass 3: landing leads with Recently edited
      (compact hero after the first visit, checklist below the blocks, section-role
      headings, category words), entry page actions under the title, lineage folded,
      empty tabs hidden. Left from the audit: finding 9's small things (/new controls,
      orange rule, /layers filled Show on map, Account h2 sizes, two h1s) and the
      inline document on an entry's Overview.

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
- [ ] Phase 14 follow-ups: see `specs/phase14-chat-drives-the-app.md`.
- [ ] Open items carried from phase 7 (recorded decline for inferred fields;
      the nine P7-10 date readings) — status unknown since 2026-10-08, check
      before assuming.
