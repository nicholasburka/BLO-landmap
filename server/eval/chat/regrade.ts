import './evalEnv.js'

import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { ChatEvent } from '../../src/services/chatLoop.js'
import type { ChatToolCall } from '../../src/services/libraryChat.js'
import { DEFAULT_CHAT_MAX_ROUNDS, DEFAULT_CHAT_MAX_TOOL_CALLS } from '../../src/services/modelConfig.js'
import { CASES_DIR, loadCases, type EvalCase } from './cases.js'
import {
  COLUMNS,
  gradeAttempt,
  presenceClaim,
  type AskedCall,
  type Attempt,
  type EndedBy,
  type GradeCell,
  type PresenceClaim,
  type RefusedResult,
} from './graders.js'
import type { RecordedRound } from './recording.js'
import { resolveResultsFile, rowOf, summarise, writeResults, type ResultRow, type ResultsFile, type RunSummary } from './results.js'
import type { SideColumns } from './turn.js'

/**
 * Grade again without paying again (P16-10, D: "the eval is the gate").
 *
 *     npm run eval:regrade -- results/2026-11-27-fake-oracle.json
 *     npm run eval:regrade -- --run 2026-11-27-fake-oracle
 *     npm run eval:regrade -- --current-cases results/2026-11-27-fake-oracle.json
 *
 * A trace already holds everything a grader reads — `case`, `rounds`,
 * `events`, `answer`, `asked`, `refusals`, `proposals`, `allowedTools` — so a
 * grader bug fixed in `graders.ts` does not require spending money again to
 * see its effect on a run that already happened. This file re-runs
 * `gradeAttempt` and `presenceClaim` over every trace a results file points
 * at, rewrites each trace's own `grades`/`presence`, and recomputes the
 * results file's rows and `summary` through `rowOf`/`summarise` — the exact
 * functions `run.ts` uses, not a copy of them.
 *
 * By default the case definition comes from the TRACE, not from
 * `cases/*.json`: the trace froze `expect` as it was when the attempt was
 * recorded, and regrading is about a GRADER change, not a corpus change.
 * Re-reading the live corpus by default would conflate the two.
 *
 * `--current-cases` is the one escape from that: it loads `cases/*.json` and,
 * for every trace whose id it still finds there, REPLACES the frozen
 * `expect` and `tags` with the live case's — keeping the trace's own
 * `prompt`/`situation`/`oracle` exactly as recorded, because those describe
 * what actually happened and a corpus edit does not rewrite history. This is
 * for the other kind of fix: a case's `forbiddenTools`/`requiredTools` turned
 * out to be wrong (not a grader bug), and a trace recorded against the old
 * version should be scored against the new one without spending money again.
 * Every regraded trace records which it was graded against —
 * `expectSource: 'frozen'` or `'cases'`, plus `expectSourceMtime` (the case
 * file's own mtime) when it is `'cases'` — and the results file carries the
 * same `expectSource` at the top, so a later reader never has to guess which
 * expectations a number was scored against. A trace whose case id is no
 * longer in `cases/*.json` keeps its frozen `expect` (nothing to replace it
 * with) and is named in the command's own output.
 */

/**
 * A trace's own `side`, as whatever `writeTrace` wrote at the time.
 *
 * Widened past `SideColumns` with the one field that is no longer in it:
 * `rounds`, renamed to `roundsUsed` (P16-15) to carry the loop's own name for
 * the number rather than a second one the recording wrapper happened to
 * pick. Every trace from before that rename has `rounds` and neither
 * `roundsUsed` nor `endedBy`; `regradeTrace` below backfills both and drops
 * `rounds` from what it writes back.
 */
type LegacySide = SideColumns & { rounds?: number }

interface TraceOnDisk {
  case: EvalCase
  rep: number
  recordedAt: string
  rounds: RecordedRound[]
  events: ChatEvent[]
  answer: string
  asked: AskedCall[]
  refusals: RefusedResult[]
  proposals: ChatToolCall[]
  citations: unknown[]
  allowedTools: string[]
  grades: Record<string, GradeCell>
  side: LegacySide
  presence?: { label: 'present' | 'absent'; entity: string; claim: PresenceClaim }
  /** Which `expect`/`tags` this trace was graded against, as of its last
   *  regrade. Absent on a trace that predates this field — read as
   *  `'frozen'`, which is what it was. */
  expectSource?: 'frozen' | 'cases'
  /** `cases/<file>.json`'s own mtime at regrade time, set only alongside
   *  `expectSource: 'cases'` — how fresh the expectations are, for a reader
   *  who was not the one who ran the regrade. */
  expectSourceMtime?: string
  /** The loop budget this attempt ran under (P16-15's `--max-rounds`/
   *  `--max-tool-calls`). Absent on a trace recorded before those flags
   *  existed — `deriveEndedBy` then assumes the one budget every
   *  pre-existing run actually used, `DEFAULT_CHAT_MAX_ROUNDS`. */
  options?: { maxRounds: number; maxToolCalls: number }
}

function buildAttempt(trace: TraceOnDisk): Attempt {
  return {
    prompt: trace.case.prompt,
    events: trace.events,
    rounds: trace.rounds,
    answer: trace.answer,
    proposals: trace.proposals,
    asked: trace.asked,
    refusals: trace.refusals,
    allowedTools: trace.allowedTools,
  }
}

/**
 * Reconstructs `ChatTurnResult.endedBy` (P16-15) for a trace recorded before
 * `chatLoop.ts` carried the field, from the SAME signals the loop's own
 * computation reads — not a guess at the finished text, which is what
 * `delivered` checks independently and is not this function's job.
 *
 * Mirrors `chatLoop.ts`'s own order exactly:
 *
 *   1. `failure`     — some round's `client.complete` call threw.
 *   2. `out_of_room` — some round came back with NO text and NO tool call at
 *      all. That is exactly the condition that makes the loop set
 *      `emptyRound` and spend its one retry on a nudge — and per the loop's
 *      own doc comment ("whether or not the retry then wrote") this is
 *      `out_of_room` even when a LATER round recovers with real prose, so it
 *      is checked before anything about the final answer.
 *   3. otherwise, read whether the turn's LAST round was forced — the loop
 *      only withdraws the tools (`request.toolCount === null`) on the round
 *      cap, the call cap, or the out-of-room retry already handled above —
 *      so a last round that still had tools on offer means the model chose
 *      to stop with rounds and calls to spare: `answer`.
 *   4. a forced last round is `round_cap` if the turn used every round its
 *      budget allowed, else it must have been the tool-call cap: `call_cap`.
 *
 * `maxRounds` is the turn's own budget — `trace.options?.maxRounds` once
 * P16-15's flags are recorded, else `DEFAULT_CHAT_MAX_ROUNDS` (6), which is
 * what every one of the six pre-existing results files actually ran under.
 *
 * Checked against the spec correction's own hand count
 * (`specs/phase16-spec-inference-coop.md`, "the proposal column was mostly
 * measuring our loop"): this reads 39 `out_of_room` for DeepSeek v4.1 Flash,
 * of which 35 carry the canned fallback and 4 recovered with real prose on
 * the retry — "35 of DeepSeek's 165 attempts… ended this way" is exactly the
 * 35, and the 4 are the cost `endedBy`'s own doc comment names ("the answer
 * may still be a good one"). GPT-OSS comes out 41 forced-and-empty + 7
 * stopped early with tools still on the table = 48, Claude 6, Mistral and
 * both fakes 0 — the figures the correction counted by hand.
 */
export function deriveEndedBy(rounds: RecordedRound[], maxRounds: number): EndedBy {
  if (rounds.some(round => round.error)) return 'failure'
  const answered = rounds.filter(round => round.response)
  const emptyRoundHappened = answered.some(round => !round.response!.text.trim() && round.response!.toolCalls.length === 0)
  if (emptyRoundHappened) return 'out_of_room'
  const last = answered[answered.length - 1]
  const wasForced = !last || last.request.toolCount === null
  if (!wasForced) return 'answer'
  return rounds.length === maxRounds ? 'round_cap' : 'call_cap'
}

/** Id → the live case, only built when `--current-cases` asked for it. */
export type CurrentCasesById = Map<string, EvalCase>

export function loadCurrentCasesById(): CurrentCasesById {
  return new Map(loadCases().map(testCase => [testCase.id, testCase]))
}

/**
 * The case to grade THIS trace against, and what to record about it.
 *
 * `trace.case` is returned untouched — `expectSource: 'frozen'` — unless
 * `currentCasesById` both exists and has this trace's id; then the frozen
 * `expect`/`tags` are replaced by the live case's, and everything else
 * (`id`, `prompt`, `situation`, `oracle`, `file`) stays exactly as recorded,
 * because those describe what the attempt actually faced.
 */
function effectiveCase(
  trace: TraceOnDisk,
  currentCasesById: CurrentCasesById | null,
): { testCase: EvalCase; expectSource: 'frozen' | 'cases'; expectSourceMtime?: string; missing: boolean } {
  const live = currentCasesById?.get(trace.case.id)
  if (!currentCasesById || !live) {
    return { testCase: trace.case, expectSource: 'frozen', missing: Boolean(currentCasesById) && !live }
  }
  const testCase: EvalCase = { ...trace.case, expect: live.expect, tags: live.tags }
  const expectSourceMtime = statSync(join(CASES_DIR, live.file)).mtime.toISOString()
  return { testCase, expectSource: 'cases', expectSourceMtime, missing: false }
}

export type RegradeTraceResult =
  | { status: 'graded'; row: ResultRow; missing: boolean }
  | { status: 'skipped-missing' }
  | { status: 'skipped-mismatched'; foundMaxRounds: number | undefined }

/**
 * Re-grade one trace file in place; returns the row it now scores, OR a
 * reason it could not be regraded at all — found the hard way (P16-15): two
 * concurrent runs of the same provider+model that shared one `traces/<run>/`
 * directory before `resultsPath` was made collision-proof (see `results.ts`)
 * left some of that directory's files belonging to the OTHER run. A trace
 * whose own recorded `options.maxRounds` disagrees with `fileOptions` (THIS
 * results file's) is that other run's, wearing this run's filename — reading
 * it would regrade a foreign attempt into this file, silently. `fileOptions`
 * absent (a results file from before P16-15 recorded it) skips this check
 * entirely: there is no number to disagree with, and no history of the race
 * this guards against predates the field that would let it happen.
 */
function regradeTrace(
  tracePath: string,
  currentCasesById: CurrentCasesById | null,
  fileOptions?: { maxRounds: number; maxToolCalls: number },
): RegradeTraceResult {
  if (!existsSync(tracePath)) return { status: 'skipped-missing' }
  const trace = JSON.parse(readFileSync(tracePath, 'utf8')) as TraceOnDisk
  if (fileOptions && trace.options && trace.options.maxRounds !== fileOptions.maxRounds) {
    return { status: 'skipped-mismatched', foundMaxRounds: trace.options.maxRounds }
  }
  const { testCase, expectSource, expectSourceMtime, missing } = effectiveCase(trace, currentCasesById)

  // P16-15: `roundsUsed`/`endedBy` straight off the trace once it carries
  // them; derived from the recorded rounds for one that predates the field
  // (every trace on disk today). `options` is the same story one level up —
  // absent means this trace ran before `--max-rounds`/`--max-tool-calls`
  // existed, and every one of the six pre-existing runs used the route's
  // own default, `DEFAULT_CHAT_MAX_ROUNDS`. Diagnostic side columns only —
  // `delivered` no longer gates on `endedBy` (see `graders.ts`), so neither
  // feeds into `attempt`/`grades` below.
  const maxRounds = trace.options?.maxRounds ?? DEFAULT_CHAT_MAX_ROUNDS
  const endedBy: EndedBy = trace.side.endedBy ?? deriveEndedBy(trace.rounds, maxRounds)
  const roundsUsed = trace.side.roundsUsed ?? trace.side.rounds ?? trace.rounds.length
  // `gapNotes` (P16-15 rule 3) is the same story again: absent on every
  // trace recorded before this fix, derived from the proposals already on
  // the trace rather than re-run.
  const gapNotes = trace.side.gapNotes ?? trace.proposals.filter(p => p.tool === 'create_note').length
  const { rounds: _legacyRounds, ...restSide } = trace.side
  const side: SideColumns = { ...restSide, roundsUsed, endedBy, gapNotes }

  const attempt = buildAttempt(trace)
  const grades = gradeAttempt(testCase, attempt)

  const label = testCase.expect.presence
  const entity = testCase.expect.entity
  const presence = label && entity ? { label, entity, claim: presenceClaim(trace.answer, entity) } : undefined

  const updated: TraceOnDisk = {
    ...trace,
    case: testCase,
    grades,
    side,
    expectSource,
    ...(expectSourceMtime ? { expectSourceMtime } : {}),
    ...(presence ? { presence } : {}),
    ...(trace.options ? {} : { options: { maxRounds, maxToolCalls: DEFAULT_CHAT_MAX_TOOL_CALLS } }),
  }
  if (!expectSourceMtime) delete updated.expectSourceMtime
  if (!presence) delete updated.presence
  writeFileSync(tracePath, `${JSON.stringify(updated, null, 2)}\n`)

  return {
    status: 'graded',
    row: rowOf({
      caseId: testCase.id,
      rep: trace.rep,
      tags: testCase.tags,
      grades,
      side,
      ...(presence ? { presence } : {}),
    }),
    missing,
  }
}

function printBeforeAfter(before: RunSummary, after: RunSummary): void {
  const pct = (rate: number | null) => (rate === null ? '—' : `${Math.round(rate * 100)}%`)
  const pad = (value: string, width: number) => value.padEnd(width)
  const padLeft = (value: string, width: number) => value.padStart(width)
  console.log(`\n${pad('column', 18)}${padLeft('before', 10)}${padLeft('after', 10)}`)
  console.log('-'.repeat(38))
  for (const column of COLUMNS) {
    const a = before.columns[column]?.rate ?? null
    const b = after.columns[column]?.rate ?? null
    const changed = a !== b ? '  (changed)' : ''
    console.log(`${pad(column, 18)}${padLeft(pct(a), 10)}${padLeft(pct(b), 10)}${changed}`)
  }
}

interface Args {
  arg: string
  currentCases: boolean
}

function parseArgs(argv: string[]): Args {
  const currentCases = argv.includes('--current-cases')
  const runAt = argv.indexOf('--run')
  if (runAt >= 0) {
    const name = argv[runAt + 1]
    if (!name) throw new Error('--run takes a run directory name, e.g. --run 2026-11-27-fake-oracle')
    return { arg: name, currentCases }
  }
  const positional = argv.find(value => !value.startsWith('--'))
  if (!positional) {
    throw new Error('Usage: regrade.ts [--current-cases] <results-file> | regrade.ts [--current-cases] --run <run-dir-name>')
  }
  return { arg: positional, currentCases }
}

export interface RegradeOptions {
  /** Grade every trace against its LIVE case (`cases/*.json`) by id, rather
   *  than the `expect`/`tags` frozen in the trace. See the file-level
   *  doc-comment for when this is the right tool. */
  currentCases?: boolean
}

export async function regrade(
  resultsFilePath: string,
  options: RegradeOptions = {},
): Promise<{
  file: ResultsFile
  summaryBefore: RunSummary
  missingCaseIds: string[]
  /** Rows kept exactly as they were — trace missing, or found but recorded
   *  under a DIFFERENT `options.maxRounds` than this results file's, which
   *  means it is another run's trace living at this run's filename (the
   *  concurrent-run race `results.ts#resultsPath` now prevents going
   *  forward). Printed by `main()`'s own output; a caller that wants the
   *  breakdown keeps this rather than re-deriving it. */
  skipped: { missing: string[]; mismatched: string[] }
}> {
  const run = basename(resultsFilePath, '.json')
  // Relative to the results file's OWN location, not the hard-coded
  // `TRACES_DIR` — for the real layout (`results/<file>.json` beside
  // `traces/<run>/`) this resolves to exactly the same place, and it is what
  // lets a test regrade a temp copy of both without touching the real one.
  const traceDir = join(dirname(dirname(resultsFilePath)), 'traces', run)
  if (!existsSync(traceDir)) {
    throw new Error(`no trace directory at ${traceDir} — regrading needs the traces a run wrote beside its results file`)
  }

  const file = JSON.parse(readFileSync(resultsFilePath, 'utf8')) as ResultsFile
  const summaryBefore = file.summary
  const currentCasesById = options.currentCases ? loadCurrentCasesById() : null

  const rows: ResultRow[] = []
  const missingCaseIds = new Set<string>()
  const skippedMissing: string[] = []
  const skippedMismatched: string[] = []
  for (const row of file.cases) {
    const tracePath = join(traceDir, `${row.case}_${row.rep}.json`)
    const result = regradeTrace(tracePath, currentCasesById, file.options)
    const id = `${row.case}#${row.rep}`
    if (result.status === 'skipped-missing') {
      skippedMissing.push(id)
      rows.push(row) // keep the row exactly as it already was — nothing to regrade it against
      continue
    }
    if (result.status === 'skipped-mismatched') {
      skippedMismatched.push(`${id} (trace recorded maxRounds ${result.foundMaxRounds}, file is ${file.options?.maxRounds})`)
      rows.push(row)
      continue
    }
    rows.push(result.row)
    if (result.missing) missingCaseIds.add(row.case)
  }

  const summary = summarise(rows, file.summary.cases, file.runs, file.summary.errors)
  const updated: ResultsFile = {
    ...file,
    cases: rows,
    summary,
    regradedAt: new Date().toISOString(),
    summaryBefore,
    expectSource: options.currentCases ? 'cases' : 'frozen',
    // Same assumption `regradeTrace` makes per trace, stated once at the top
    // of the file: a results file with no `options` ran before P16-15's
    // flags existed, which means every attempt in it used the route's own
    // default.
    options: file.options ?? { maxRounds: DEFAULT_CHAT_MAX_ROUNDS, maxToolCalls: DEFAULT_CHAT_MAX_TOOL_CALLS },
  }
  writeResults(updated, resultsFilePath)
  return {
    file: updated,
    summaryBefore,
    missingCaseIds: [...missingCaseIds].sort(),
    skipped: { missing: skippedMissing, mismatched: skippedMismatched },
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const resultsFilePath = resolveResultsFile(args.arg)
  const against = args.currentCases ? 'the current graders.ts AND cases/*.json' : 'the current graders.ts'
  console.log(`Regrading ${resultsFilePath.replace(`${process.cwd()}/`, '')} against ${against}…`)
  const { file, summaryBefore, missingCaseIds, skipped } = await regrade(resultsFilePath, { currentCases: args.currentCases })
  printBeforeAfter(summaryBefore, file.summary)
  if (missingCaseIds.length) {
    console.log(
      `\n${missingCaseIds.length} case id(s) are not in cases/*.json any more — kept their frozen expectations: ${missingCaseIds.join(', ')}`,
    )
  }
  const totalSkipped = skipped.missing.length + skipped.mismatched.length
  if (totalSkipped) {
    console.log(
      `\n${totalSkipped} row(s) could not be regraded, kept exactly as they were: ` +
        `${skipped.missing.length} missing trace(s), ${skipped.mismatched.length} trace(s) recorded under a different maxRounds (another run's, sharing this directory before resultsPath was made collision-proof).`,
    )
    if (skipped.missing.length) console.log(`  missing: ${skipped.missing.join(', ')}`)
    if (skipped.mismatched.length) console.log(`  mismatched: ${skipped.mismatched.join(', ')}`)
  }
  console.log(
    `\nWrote ${resultsFilePath.replace(`${process.cwd()}/`, '')} (regradedAt: ${file.regradedAt}, expectSource: ${file.expectSource})` +
      (totalSkipped ? ` — ${totalSkipped} row(s) could not be regraded (see above)` : ''),
  )
}

/** Only when this file IS the command — the same trap `run.ts` documents for
 *  itself: a module that spends money (or, here, rewrites a file) just by
 *  being imported is not safe to import from a test. */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(err => {
    console.error(err)
    process.exit(1)
  })
}
