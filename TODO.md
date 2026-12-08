# TODO — as of 2026-11-28 (branch `main` at `a7e109e`, phase 16 committed and deployed)

## Current Task
- [x] **Dataset workbench passes 1–3 (DW-1..9) built 2026-12-08** (`specs/dataset-workbench-2026-12-08.md`
      Done): grouped pane list + measure counts; one selection via `?row=` with Previous/Next, the
      record navigator in the pane and `_key` on features; address search in every pane; one
      `LayerRow` for the public map and the pane, PaneLens on LensHeader/LensLegend; dates on
      rows, "Data from" facet, newest-data-first; `dates` CLI applied and pushed (31 manifests).
      Chat: a cut stream recovers from the saved thread. Gates: client 2,999 / server 3,485.
      Deploy: push → Netlify; API needs `railway up` (manifest `parent`/`origin`, `measureCount`,
      `_key`). Open: `api.blacklandownership.com` certificate (CNAME + TXT verified at GoDaddy,
      Railway verification lagging) → then Netlify `VITE_API_URL` + `TRUST_PROXY_HOPS=1`.
- [x] **Map workspace (MW-1..6, 2026-12-05, Nick: "start on it and take care of all of this").**
      `specs/map-workspace-2026-12-05.md`. Public map `/` = the front page; inside the library the
      map pane expands/minimizes in place under the header + KbNav strip; every library "Show on map"
      opens the pane focused on the record; point-only views start without the index with the layer
      list in the pane; Back strip on the public map for phones/old links; Save as working set from
      the pane; one current-view context for Ask and chat. Pass A = MW-1/2/4, B = MW-3/5, C = MW-6.
      Built and verified live 2026-12-05 (client 2,844 / server 3,463); deploy: push → Netlify,
      API needs `railway up` (blocked for the assistant's shell; Nick runs it).
- [ ] **Push → reindex (RI-1..4, 2026-12-05, Nick: "reindexing happens after push or is
      something you can readily do").** `specs/push-reindex-2026-12-05.md`. Server: async
      `?async=1` start + `GET /api/library/reindex` status + `LIBRARY_REINDEX_TOKEN` Bearer on
      the two reindex routes. CLI: `push` ends by reindexing production when `LIBRARY_API_URL`
      + token are set; standalone `npm run library -- reindex`. App: Account → Library index →
      Reindex now (admin). Ops: set the token on Railway, deploy the API, update the runbook.
      Background: the FracTracker data-center and QCEW manufacturing layers were pushed and
      production was reindexed by hand (504 through the Netlify proxy at ~28 s; the server
      finished anyway).
- [ ] **Library homepage: unify "Recently edited" and "Most recent items" (Nick, 2026-12-05).**
      One list; after the reindex work.
- [ ] **🔴 Anthropic API credit balance exhausted (2026-11-27 ~15:45 UTC).** The key in
      `server/.env` (and, if it is the same key, Railway production) gets HTTP 400 "Your
      credit balance is too low". Production's assistant is down until topped up at
      Plans & Billing. Then finish the Sonnet eval baseline (≈ $10):
      `cd server && npm run eval:chat -- --resume eval/chat/results/2026-11-27-anthropic-claude-sonnet-5.json`
- [x] **Phase 16 deployed (2026-11-28).** Commit `a7e109e` on `main` carries the whole
      phase: the provider seam, per-route models and fallbacks, the loop budget and the
      nine follow-ups, `web_search`/`fetch_page`, row search, the reference form, the eval
      harness with its results, and the P16-27 prompt fixes (gap definition, artefact
      carries the detail, two-call zoom, `create_note.tags` as a string, nine-states
      example) plus the harness's `grounded_fetch` normalisation. Railway deployment
      `e35214dc` SUCCESS; Netlify rebuilt (`index-Cmg6DBVt.js`). Production variables:
      every route's primary stays Claude (Nick: "keep claude for now"), every fallback is
      `coop:tinfoil/deepseek-v4-1-flash`, chat budget 10 rounds / 24 calls, co-op and Brave
      keys set — recorded in `docs/DATA-AND-DEPLOY.md` § "What production runs today".
      Health after boot: `/api/health` 200 at 19:19:32 UTC after a 3-minute boot
      (mirror synced 470 files, then listen); boot gate quiet (no `FATAL`).
- [ ] **Phase 16 — what is still open.** (1) Anthropic credit (see above) — until topped
      up every route serves from the DeepSeek fallback, which the `served` line in the chat
      shows. (2) Sonnet re-run on the 13 hard cases over the new loop (≈ $6) when credit is
      back, then the chat-route and single-shot decisions (spec § "After the nine fixes").
      (3) Not done from the gap list: provider-outage back-off in `eval/chat/run.ts`
      (P16-26). (4) Found by the gaps agent: the library chat never feeds the browser's
      client-tool result back to the model (every client tool gets the fixed
      `clientToolResult` string), so "zoom to #1" after a ranking cannot name #1 — a
      chat-route + client change, to ticket. (5) Backlog placeholders: ESLint config,
      public-map chat e2e, `ChatContextView.vue` routes rendering, `reasoning_effort`
      adapter option (GLM), Ask corpus, `eval/chat/prices.ts` → import `modelPrices`.
- [ ] **Disk: the Mac is at 99% (437 of 466 GB) independent of our leak.** The eval harness's
      abandoned mirror copies (165 × 412 MB) are deleted and P16-17 (landed) cleans up on exit and sweeps stale copies hourly;
      `~/Library/Caches` is 7.2 GB and `~/.claude` 1.5 GB — Nick's call. Paid eval runs
      need a few hundred MB for traces; keep ≥ 5 GB free before launching one.
- [ ] **Phase 16 follow-ups Nick approved (2026-11-28), ticketed P16-18 … P16-23 in the spec:**
      self-describing datasets, row limit 20 → 50, paging for whole pages/documents, a worked
      compile example, a "five calls left — finish" line (no counter before that), two grader
      fixes. Then approved and ticketed P16-24 … P16-26: row-level search (instead of a
      router), fetch only addresses the turn was given, and one reference form for things
      (tool results show it, the model writes it, the server restores it, the reader sees
      the same styled reference everywhere; the eval grades the model's raw text).
      **Build started 2026-11-28 (Nick: implement all, one DeepSeek case each, hard cases
      at the end).** Landed: P16-18/19/20 (dataset self-description, limit 50, paging —
      live: DeepSeek right on the first call, 2 calls not 8), P16-21/22/25 (worked example,
      finish-soon counter, grounded fetches — live: clean), P16-23 (graders). P16-26 references landed except the
      tool-table `ref` field (waits for 24); the resume.test fixture is now built live.
      P16-24 row search landed (live: linked row 69 from the
      excerpts, $0.046). All nine tickets + follow-ups landed (P16-26 wiring, `done.text`,
      refsAdded in compare, rule 4b rewritten for row search). **Final run done (2026-11-28; a resume bug ran the whole 56-case
      corpus — ≈ $12 at list, roughly half metered; check dashboard.inference.coop):** on the
      13 hard cases DeepSeek now delivers 100%, proposes 21/21, links 15/15, at $0.117/turn
      (was $0.169; Sonnet $0.134). Full corpus: delivered 79%→100%, proposals 8→21 of 21,
      names 88%→95%, links 80%→93%, $0.051→$0.071/turn. Left: eager gap notes on map cases
      (rule 3 calibration), absent-answer length, `create_note.tags` as string, nine-states
      payload, zoom-after-ranking. **Next paid run: Sonnet on the same 13 cases (≈ $6) when
      Anthropic credit returns — the chat decision may flip to DeepSeek primary.**
      Checkpoint: server 3,377 / root 2,609 / tsc + vue-tsc clean. `--resume` now honours the run's recorded case selection (legacy files refuse). Then the full checkpoint and the seven
      proposal cases on DeepSeek (≈ $3.50 at list). Co-op credit: the dashboard showed
      ≈ $8 left on 2026-11-28 — the co-op meters well below list (cached tokens), so my
      list-price tallies overstate spend by roughly 2×; the dashboard is the authority.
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
