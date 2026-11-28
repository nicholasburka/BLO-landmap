import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'

import { COLUMNS } from './graders.js'
import type { EndedBy, GradeCell, PresenceClaim } from './graders.js'
import { ERRORS_FILE, REPLAY_DIR, RESULTS_DIR, TRACES_DIR, type EvalCase } from './cases.js'
import type { AttemptFailure, AttemptRecord, SideColumns } from './turn.js'

/**
 * What a run writes down, and how (P16-10).
 *
 * Four files, each answering a different question.
 *
 *  - `results/<date>-<provider>-<model>.json` — the numbers. `compare.ts`
 *    reads these and nothing else.
 *  - `traces/<run>/<case>_<rep>.json` — every message, every call, every
 *    result, the reasoning if there was any, and each grader's verdict with
 *    its reason. A surprising score has to be explainable without re-running
 *    it, because re-running it costs money and may not reproduce.
 *  - `replay/<run>/<case>_<rep>.ndjson` — the `ChatEvent` stream exactly as
 *    the route would have flushed it, one JSON object per line. *"What does a
 *    GLM turn look like in `ChatView`?"* is then a fixture you open rather
 *    than a token you spend (spec §D).
 *  - `errors.jsonl` — attempts that produced nothing scorable. **Never a zero
 *    on a column**: a timeout scored as a failure would read as a model that
 *    cannot link what it names.
 *
 * `<run>` is the results file's own stem, and it is there for the same reason
 * `eval/inspect` suffixes a second run of the same day: P16-12 runs five
 * models over one corpus and then reads ten failing traces per model. A flat
 * `traces/<case>_<rep>.json` would hold the last model's answer to every
 * question and silently lose the other four.
 */

export interface ColumnSummary {
  /** Rows where this column had an opinion. */
  graded: number
  passed: number
  /** `null` when no case in the run sets this expectation. */
  rate: number | null
  /** ±points, `1/sqrt(n·R)` as the spec states it. Honest about resolution:
   *  five cases × one rep is ±45 points and cannot rank anything. */
  noise: number | null
}

export interface PresenceMatrix {
  /** `[label][claim]` — `present`/`absent` against what the answer said. */
  present: Record<PresenceClaim, number>
  absent: Record<PresenceClaim, number>
}

/** How many rows ended each way (`ChatTurnResult.endedBy`, P16-15). What the
 *  `delivered` column's rate is the single-bit summary of — this is the
 *  breakdown behind it: not just "did it deliver" but "what did it spend its
 *  turn on instead, when it did not". */
export type EndedByCounts = Record<EndedBy, number>

export interface RunSummary {
  cases: number
  attempts: number
  errors: number
  columns: Record<string, ColumnSummary>
  presence: PresenceMatrix
  endedBy: EndedByCounts
  /** Totals and averages over the scored attempts. */
  costUsdTotal: number | null
  costUsdPerTurn: number | null
  medianTurnMs: number
  meanRoundsUsed: number
  meanToolCalls: number
  meanOutsideCalls: number
  meanTokensIn: number
  meanTokensOut: number
  meanCacheRead: number
  meanReasoning: number
  /**
   * `SideColumns.refsAdded` (P16-26), averaged over rows that HAVE the field
   * rather than every row: a trace recorded before P16-26 carries no
   * `refsAdded` at all, and counting that absence as a 0 would read as "this
   * model needed no help", which is a fact about the trace's age, not about
   * the model. `null` when no row in this run has the field — the column is
   * then unreadable rather than a false zero. `refsAddedRows` is the
   * denominator, so a reader can tell "0 over every row" (the oracle: every
   * answer already links what it names) from "0 over two of thirty" (every
   * other row predates the pass).
   */
  meanRefsAdded: number | null
  refsAddedRows: number
  truncatedAttempts: number
  retryAttempts: number
}

/** One graded attempt, as the results file keeps it. */
export interface ResultRow {
  case: string
  rep: number
  tags: string[]
  columns: Record<string, GradeCell>
  presence?: { label: 'present' | 'absent'; entity: string; claim: PresenceClaim }
  side: SideColumns
}

export interface ResultsFile {
  recordedAt: string
  provider: string
  model: string
  runs: number
  /**
   * The `--only`/`--tag` this run was started with, exactly as given — `{}`
   * for an unfiltered run over the whole corpus. `run.ts --resume` refuses an
   * explicit `--only`/`--tag` that disagrees with this, the same way it
   * refuses a different `--provider`/`--model`.
   *
   * Absent on a results file written before this field existed — which is
   * the gap that let a 13-case `--only` run resume against the whole 56-case
   * corpus after a provider outage and cost real money: `resumeRun` had
   * nothing recorded to tell the 13 cases the run was FOR from the other 43
   * it was not.
   */
  selection?: { only?: string[]; tag?: string[] }
  /**
   * `loadCases(selection)`'s own ids, resolved once at the START of this run.
   * This, not `selection` re-applied to a later `cases/`, is what
   * `run.ts --resume` actually resumes — so a case added, renamed, or removed
   * under `cases/` after this run started can never widen or shift what a
   * resume attempts. Absent on a results file written before this field
   * existed (see `selection` above).
   */
  caseIds?: string[]
  /** Which library the run saw: entry count and whether the mirror was there
   *  at all, so a run against an empty catalog cannot be mistaken for a run
   *  against the real one. */
  library: { entries: number; mirrorPresent: boolean }
  summary: RunSummary
  cases: ResultRow[]
  /** `regrade.ts` rewrote this file's `grades`/`presence` against a newer
   *  `graders.ts` without re-running anything. `summaryBefore` is whatever
   *  `summary` looked like immediately before THIS rewrite, so the effect of
   *  one regrade is a diff rather than a number to be taken on faith. */
  regradedAt?: string
  summaryBefore?: RunSummary
  /** Set by `regrade.ts` on every regrade: `'cases'` means every row still in
   *  `cases/*.json` was graded against the LIVE `expect`/`tags` there
   *  (`--current-cases`); `'frozen'` means every row was graded against
   *  whatever its own trace recorded at run time. A reader of this file
   *  should not have to open a trace to know which one a number is. */
  expectSource?: 'frozen' | 'cases'
  /** `run.ts --resume` filled in attempts that errored (budget pause, a
   *  gateway outage) without re-paying for the ones already scored. One
   *  entry per resume, oldest first. */
  resumedAt?: string[]
  /**
   * The loop budget every attempt in this run (or resume) was asked to run
   * under — `--max-rounds`/`--max-tool-calls`, or the route's own default
   * when neither flag was given. Recorded so a later regrade knows the cap a
   * trace actually ran under, rather than assuming today's default held when
   * the run happened. Absent on a results file written before P16-15 added
   * the flags.
   */
  options?: { maxRounds: number; maxToolCalls: number }
}

/** What `rowOf` needs — a narrower cut of `AttemptRecord` than the live
 *  loop's full record, so `regrade.ts` can build a row from a trace on disk
 *  (which has no `attempt`/`rounds`/`result`/`replay` to re-create) through
 *  the exact same function `run.ts` uses rather than a copy of it. */
export type RowSource = Pick<AttemptRecord, 'caseId' | 'rep' | 'tags' | 'grades' | 'presence' | 'side'>

export function rowOf(record: RowSource): ResultRow {
  return {
    case: record.caseId,
    rep: record.rep,
    tags: record.tags,
    columns: record.grades,
    ...(record.presence ? { presence: record.presence } : {}),
    side: record.side,
  }
}

/**
 * A results file from whatever the user typed: a full or relative path, a
 * bare name under `results/`, with or without `.json`. Shared by
 * `regrade.ts` and `run.ts --resume`, which both take "a results file" the
 * same loose way the README documents it for either command.
 */
export function resolveResultsFile(arg: string): string {
  const candidates = [
    arg,
    join(RESULTS_DIR, arg),
    ...(arg.endsWith('.json') ? [] : [`${arg}.json`, join(RESULTS_DIR, `${arg}.json`)]),
  ]
  const found = candidates.find(candidate => existsSync(candidate))
  if (!found) throw new Error(`no results file found for "${arg}" (tried ${candidates.join(', ')})`)
  return found
}

const median = (values: number[]): number => {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2)
}

/** Exported for `run.ts`'s `--dry-run` estimate, which needs the same mean
 *  over a SUBSET of a prior file's rows (the cases this run selected) rather
 *  than the whole-file means `summarise` already computes. */
export const mean = (values: number[]): number =>
  values.length ? Math.round((values.reduce((total, value) => total + value, 0) / values.length) * 100) / 100 : 0

export function summarise(rows: ResultRow[], caseCount: number, runs: number, errors: number): RunSummary {
  const columns: Record<string, ColumnSummary> = {}
  for (const column of COLUMNS) {
    const graded = rows.filter(row => row.columns[column]?.pass !== null && row.columns[column] !== undefined)
    const passed = graded.filter(row => row.columns[column].pass === true).length
    // n is CASES with an opinion, not attempts: three reps of one case are
    // three samples of the same question and do not widen the corpus.
    const casesGraded = new Set(graded.map(row => row.case)).size
    columns[column] = {
      graded: graded.length,
      passed,
      rate: graded.length ? passed / graded.length : null,
      noise: casesGraded ? 1 / Math.sqrt(casesGraded * runs) : null,
    }
  }

  const empty = (): Record<PresenceClaim, number> => ({ present: 0, absent: 0, unclear: 0 })
  const presence: PresenceMatrix = { present: empty(), absent: empty() }
  for (const row of rows) {
    if (!row.presence) continue
    presence[row.presence.label][row.presence.claim]++
  }

  // `endedBy` is on every row with a `side` (the real loop's own verdict, or
  // `regrade.ts`'s derivation for a trace that predates the field) — unlike
  // the columns above, there is no "no opinion" here, so every row counts.
  const endedBy: EndedByCounts = { answer: 0, round_cap: 0, call_cap: 0, out_of_room: 0, failure: 0 }
  for (const row of rows) endedBy[row.side.endedBy]++

  const costs = rows.map(row => row.side.costUsd)
  const priced = costs.every(cost => cost !== null) ? (costs as number[]) : null
  const total = priced ? priced.reduce((sum, cost) => sum + cost, 0) : null

  // P16-26: a trace that predates the restore pass carries no `refsAdded` at
  // all — `undefined`, not 0 — and must not pull the mean toward "no help
  // needed". Only rows that HAVE the field (the oracle's included, at 0) go
  // into it.
  const refsAddedRows = rows.filter(row => row.side.refsAdded !== undefined)

  return {
    cases: caseCount,
    attempts: rows.length,
    errors,
    columns,
    presence,
    endedBy,
    costUsdTotal: total,
    costUsdPerTurn: total !== null && rows.length ? total / rows.length : null,
    medianTurnMs: median(rows.map(row => row.side.turnMs)),
    meanRoundsUsed: mean(rows.map(row => row.side.roundsUsed)),
    meanToolCalls: mean(rows.map(row => row.side.toolCalls)),
    meanOutsideCalls: mean(rows.map(row => row.side.outsideCalls)),
    meanTokensIn: mean(rows.map(row => row.side.tokens.input)),
    meanTokensOut: mean(rows.map(row => row.side.tokens.output)),
    meanCacheRead: mean(rows.map(row => row.side.tokens.cacheRead)),
    meanReasoning: mean(rows.map(row => row.side.tokens.reasoning)),
    meanRefsAdded: refsAddedRows.length ? mean(refsAddedRows.map(row => row.side.refsAdded as number)) : null,
    refsAddedRows: refsAddedRows.length,
    truncatedAttempts: rows.filter(row => row.side.truncated).length,
    retryAttempts: rows.filter(row => row.side.retries > 0).length,
  }
}

/** A model id as a filename: `tinfoil/glm-5.3` → `tinfoil-glm-5.3`. */
export function fileSafe(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
}

/**
 * `results/<date>-<provider>-<model>-<6 hex>.json`. The 6 hex characters are
 * a run id, decided once, here, rather than checked against disk.
 *
 * Used to be `<date>-<provider>-<model>.json`, with a `T<hh-mm>` suffix added
 * only when `existsSync` found that name already taken. That check is racy
 * for the thing it has to guard against: two runs of the SAME provider+model
 * started close together both call this BEFORE either has written anything —
 * the results file is written once, at the END, long after `traces/<run>/`
 * has been filling up one attempt at a time — so both see "not taken" and
 * both compute the IDENTICAL name, then spend the whole run writing their
 * per-attempt traces into the SAME `traces/<run>/` directory, each
 * overwriting the other's (case, rep) files as they go. Found the hard way:
 * a 6-round and a 10-round DeepSeek re-run, started minutes apart, left one
 * trace directory a mix of both and the other missing all but two files. A
 * random id is unique regardless of timing — two calls in the exact same
 * instant still get different names — which an existence check against a
 * file that will not be written for another twenty minutes is not.
 */
export function resultsPath(provider: string, model: string, now = new Date()): string {
  const stem = `${now.toISOString().slice(0, 10)}-${fileSafe(provider)}-${fileSafe(model)}`
  const runId = randomBytes(3).toString('hex')
  return join(RESULTS_DIR, `${stem}-${runId}.json`)
}

/**
 * Everything a grader read, plus everything it decided.
 *
 * `tracesDir` defaults to the real `traces/` so every ordinary call site is
 * unchanged; `run.ts --resume` and the tests that exercise it pass a
 * directory under a temp root instead, so a test run cannot write beside the
 * real traces however many attempts it makes.
 */
export function writeTrace(
  record: AttemptRecord,
  testCase: EvalCase,
  run: string,
  tracesDir: string = TRACES_DIR,
  options?: { maxRounds: number; maxToolCalls: number },
): string {
  const dir = join(tracesDir, run)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${record.caseId}_${record.rep}.json`)
  writeFileSync(
    path,
    `${JSON.stringify(
      {
        case: testCase,
        rep: record.rep,
        recordedAt: new Date().toISOString(),
        rounds: record.rounds,
        events: record.attempt.events,
        answer: record.attempt.answer,
        asked: record.attempt.asked,
        refusals: record.attempt.refusals,
        proposals: record.attempt.proposals,
        citations: record.result.citations,
        allowedTools: record.attempt.allowedTools,
        grades: record.grades,
        side: record.side,
        ...(record.presence ? { presence: record.presence } : {}),
        ...(options ? { options } : {}),
      },
      null,
      2,
    )}\n`,
  )
  return path
}

/** The route's own stream, one event per line. Same `replayDir` override as
 *  `writeTrace`, for the same reason. */
export function writeReplay(record: AttemptRecord, run: string, replayDir: string = REPLAY_DIR): string {
  const dir = join(replayDir, run)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${record.caseId}_${record.rep}.ndjson`)
  writeFileSync(path, `${record.replay.map(event => JSON.stringify(event)).join('\n')}\n`)
  return path
}

/** Same `errorsFile` override as `writeTrace`/`writeReplay` — defaults to
 *  the real `errors.jsonl`. */
export function writeError(
  caseId: string,
  rep: number,
  provider: string,
  model: string,
  failure: AttemptFailure,
  errorsFile: string = ERRORS_FILE,
): void {
  mkdirSync(dirname(errorsFile), { recursive: true })
  appendFileSync(
    errorsFile,
    `${JSON.stringify({
      recordedAt: new Date().toISOString(),
      case: caseId,
      rep,
      provider,
      model,
      class: failure.class,
      ...(failure.code ? { code: failure.code } : {}),
      message: failure.message,
      rounds: failure.rounds.length,
      servedModels: [...new Set(failure.rounds.filter(r => r.response).map(r => r.response!.model))],
    })}\n`,
  )
}

export function writeResults(file: ResultsFile, path: string): void {
  mkdirSync(RESULTS_DIR, { recursive: true })
  writeFileSync(path, `${JSON.stringify(file, null, 2)}\n`)
}
