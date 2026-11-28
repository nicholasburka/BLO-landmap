# TODO — as of 2026-11-27 (branch `main` at `73bffbc`, clean, equal to `origin/main`)

## Current Task
- [ ] **🔴 Anthropic API credit balance exhausted (2026-11-27 ~15:45 UTC).** The key in
      `server/.env` (and, if it is the same key, Railway production) gets HTTP 400 "Your
      credit balance is too low". Production's assistant is down until topped up at
      Plans & Billing. Then finish the Sonnet eval baseline (≈ $10):
      `cd server && npm run eval:chat -- --resume eval/chat/results/2026-11-27-anthropic-claude-sonnet-5.json`
- [ ] **Phase 16 — implementation complete, decision written, rollout pending.** All
      tickets P16-0 … P16-13 (+4b) landed; P16-12 findings and per-route decisions are in
      `specs/phase16-spec-inference-coop.md` § "P16-12 findings". Decision: single-shots →
      `coop:tinfoil/deepseek-v4-1-flash` with Claude fallback; library chat and Ask stay on
      Claude with DeepSeek as `MODEL_FALLBACK`; public map stays Haiku; Mistral and GPT-OSS
      out; GLM unrun (needs a co-op credit pack — today's co-op spend ≈ $11 of $15).
      **Correction (same day):** DeepSeek's 38% proposal rate was mostly our loop dropping
      its answers (empty final round after tools withdrawn → canned "could not put an answer
      together"; 35 of 165 turns). Two loop fixes + re-run of the 7 proposal cases on
      DeepSeek before the chat-route decision is final — see spec § "Correction, same day".
      **P16-15 landed and re-run (2026-11-28 UTC):** canned answers 11→0 of 39; gap notes
      7→13–15 of 18; proposals 38%→57% (6 rounds) / 43% (10 rounds) — more rounds did not
      help because DeepSeek hits the 12-call cap and the retry round has no write tools.
      **P16-16 built offline (2026-11-28):** the forced/retry round keeps the eleven write
      tools; a read after reading is over is refused; one extra prose round after a
      proposal-only round; `maxToolCalls` per turn. **P16-16 validated (2026-11-28):** DeepSeek
      proposed the artefact on 20 of 21 turns (was 8) at 10 rounds / 24 calls — but at
      $0.17/turn, above Sonnet's $0.13 on these cases. Grader fixed — `proposal` regraded 26% → 89% (a gap
      note beside the page is rule 3, not a fault); P16-16b fixes the "did not write an answer"
      line when a turn ends on proposals only. **GLM 5.3 ran (2026-11-28, $6.29): out for chat** —
      it spends the whole 4,000-token output cap reasoning on compile turns (zero words,
      twice), proposes 6/14 vs DeepSeek's 20/21, $0.24/turn, 45 s/turn. Co-op spend of
      Nick's $10: $9.84 — no more co-op runs without credit. Follow-up: a per-route
      `reasoning_effort` adapter option before writing GLM off entirely. **Co-op spend today ≈ $18 at list vs the $15 allowance** (no pause hit;
      cached tokens likely metered lower — check dashboard.inference.coop before any more
      co-op runs). Each 13-case DeepSeek pass costs ≈ $3.50–4, not the $0.87 estimated.
      **P16-6b landed (2026-11-28):** per-route `*_FALLBACK` variables; boot gate checks
      fallback keys too. The P16-14 recipe in the spec is now the exact variable set.
      Next: P16-14 (Railway variables, see the ticket's recipe) once prod is confirmed at
      phase 14 and Anthropic credit is restored. Nothing committed yet — commit phase 16 as
      the `server/`, `specs/`, `docs/`, `TODO.md` and `src/{lib,components/chat,composables}`
      changes only; `src/views/*` and the density-audit files belong to the other session.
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
