import 'dotenv/config'
import './evalEnv.js'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { anthropicModelClient } from '../../src/services/providers/anthropic.js'
import { createOpenAICompatModelClient } from '../../src/services/providers/openaiCompat.js'
import {
  COOP_BASE_URL,
  COOP_PROVIDER,
  DEFAULT_CHAT_MAX_ROUNDS,
  DEFAULT_CHAT_MAX_TOOL_CALLS,
  resolveRoute,
} from '../../src/services/modelConfig.js'
import type { ModelClient } from '../../src/services/modelClient.js'
import { RESULTS_DIR, loadCases, tagCounts, type EvalCase } from './cases.js'
import { fakeClientFor, FAKE_PROVIDER_NAME, type FakeKind } from './fakes.js'
import { COLUMNS, TOOL_COLUMNS } from './graders.js'
import { assertNoWritePath, bootEvalLibrary, cleanupEvalLibrary } from './library.js'
import { costUsd, hasPrice } from './prices.js'
import {
  mean,
  resolveResultsFile,
  resultsPath,
  rowOf,
  summarise,
  writeError,
  writeReplay,
  writeResults,
  writeTrace,
  type ResultRow,
  type ResultsFile,
} from './results.js'
import { runAttempt, CASE_TIMEOUT_MS } from './turn.js'

/**
 * The chat eval (P16-10). What replaced one question and four booleans.
 *
 *     npm run eval:chat -- --fake oracle --runs 1        # free, offline
 *     npm run eval:chat -- --fake null --runs 1          # free, offline
 *     npm run eval:chat -- --dry-run --provider coop --model tinfoil/glm-5.3
 *     npm run eval:chat -- --provider anthropic --model claude-sonnet-5 --runs 3
 *     npm run eval:chat -- --only starter-pack --tag map --runs 1
 *
 * Every case runs through the **real** `runChatTurn` with the **real**
 * `chatTools()`: a re-implementation would measure a different app. The model
 * is the only thing swapped, at the one seam the app already has.
 *
 * **It costs money, so it is a script and never a test.** The offline half —
 * the graders, and the two fakes they are proved against — is
 * `harness.test.ts` next door, which runs in the ordinary suite for free. Same
 * split as `eval/inspect`.
 *
 * **Nothing is written.** A write tool in chat becomes a proposal and runs only
 * when `confirmAction` is called; this harness never calls it, the bucket
 * underneath it refuses writes, and `assertNoWritePath` refuses to start if a
 * future edit reaches for that function.
 */

// --- Cost -----------------------------------------------------------------------

/**
 * The token guess a cost estimate falls back to when no prior run exists for
 * this provider+model at all.
 *
 * A GUESS, not a measurement — label it one wherever it is printed. It was
 * the only number this estimate had before `estimateTokensPerTurn` below, and
 * it was 4× low against the 13 hard cases' real multi-round histories (127k
 * input a turn, measured, against this 30k): a long conversation's input
 * grows with every round, and a flat guess cannot see that. 30,000 in and
 * 2,000 out is still the middle of what a SHORT research turn runs, which is
 * all this is for now — the first real run for a provider+model, before
 * there is anything to measure FROM.
 */
export const ESTIMATED_INPUT_TOKENS_PER_TURN = 30_000
export const ESTIMATED_OUTPUT_TOKENS_PER_TURN = 2_000

/** Above this, the run wants `--yes`. A corpus of fifty cases × three reps on
 *  a flagship model is real money, and the co-op's whole monthly credit is
 *  $15. */
export const COST_CEILING_USD = 10

/** What a `--dry-run` estimate is built on, and where the numbers came from —
 *  the printed line names `source` so nobody mistakes a measurement for a
 *  guess or the reverse. */
export interface TokenEstimate {
  inputPerTurn: number
  outputPerTurn: number
  source: string
}

/**
 * The real fix for the 4× miss above: measure it from the most recent
 * results file for the SAME provider+model, instead of guessing.
 *
 * Scoped to the cases THIS run selected (`--only`/`--tag`) when the prior
 * file has rows for any of them — a 13-case `--only` run should be estimated
 * from what THOSE 13 cases cost last time, not diluted by greetings and
 * one-round lookups the rest of the corpus is full of, which is exactly how
 * the flat 30k guess went 4× low on the hard cases. Falls back to the whole
 * prior file's own mean when none of the selected ids appear in it (a
 * provider+model has history, just not for this selection), and to the fixed
 * guess, labelled as one, only when no prior run for this provider+model
 * exists on disk at all.
 *
 * "Most recent" is the file's own `recordedAt` — when the attempts actually
 * ran, which is what the token counts reflect — not a `regradedAt` that may
 * be newer without the usage numbers having changed at all.
 */
export function estimateTokensPerTurn(
  provider: string,
  model: string,
  cases: EvalCase[],
  resultsDir: string = RESULTS_DIR,
): TokenEstimate {
  const guess: TokenEstimate = {
    inputPerTurn: ESTIMATED_INPUT_TOKENS_PER_TURN,
    outputPerTurn: ESTIMATED_OUTPUT_TOKENS_PER_TURN,
    source: `a guess (no prior run on file for ${provider}:${model})`,
  }
  if (!existsSync(resultsDir)) return guess
  const priorRuns = readdirSync(resultsDir)
    .filter(name => name.endsWith('.json'))
    .flatMap(name => {
      try {
        return [{ name, file: JSON.parse(readFileSync(join(resultsDir, name), 'utf8')) as ResultsFile }]
      } catch {
        return []
      }
    })
    .filter(entry => entry.file.provider === provider && entry.file.model === model)
    .sort((a, b) => b.file.recordedAt.localeCompare(a.file.recordedAt))
  const latest = priorRuns[0]
  if (!latest) return guess

  const selectedIds = new Set(cases.map(testCase => testCase.id))
  const scoped = latest.file.cases.filter(row => selectedIds.has(row.case))
  if (scoped.length) {
    return {
      inputPerTurn: mean(scoped.map(row => row.side.tokens.input)),
      outputPerTurn: mean(scoped.map(row => row.side.tokens.output)),
      source: `measured from ${latest.name} (${scoped.length} of ${latest.file.cases.length} row(s), scoped to this selection)`,
    }
  }
  return {
    inputPerTurn: latest.file.summary.meanTokensIn,
    outputPerTurn: latest.file.summary.meanTokensOut,
    source: `measured from ${latest.name} (${latest.file.cases.length} row(s), none of them in this selection)`,
  }
}

// --- Flags ----------------------------------------------------------------------

export interface Flags {
  provider: 'anthropic' | 'coop'
  model?: string
  /** One case id, or several — `--only a,b,c` (P16-15: a paid run that wants
   *  exactly thirteen named cases across several tags). */
  only?: string[]
  /** One tag, or several — `--tag a,b`. A case carrying any of them runs. */
  tag?: string[]
  runs: number
  dryRun: boolean
  yes: boolean
  fake?: FakeKind
  /** A results file to finish rather than start over — see `resumeRun`. */
  resume?: string
  /** `ChatTurnOptions.maxRounds` (P16-15), overriding the route's
   *  `LIBRARY_CHAT_MAX_ROUNDS` for every attempt in this run. */
  maxRounds?: number
  /** `LIBRARY_CHAT_MAX_TOOL_CALLS` (P16-15) for the run's process — there is
   *  no per-turn option for this one, only the route's env var, so this flag
   *  sets it before the first attempt rather than passing it to the loop. */
  maxToolCalls?: number
}

/** A comma-separated flag value, trimmed and with empties dropped — `"a, b"`
 *  and `"a,b,"` both become `["a", "b"]`. */
function splitList(raw: string): string[] {
  return raw
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
}

export function parseFlags(argv: string[]): Flags {
  const value = (name: string): string | undefined => {
    const at = argv.indexOf(`--${name}`)
    return at >= 0 ? argv[at + 1] : undefined
  }
  const provider = value('provider') ?? 'anthropic'
  if (provider !== 'anthropic' && provider !== 'coop') {
    throw new Error(`--provider takes "anthropic" or "coop", not "${provider}"`)
  }
  const fake = value('fake')
  if (fake !== undefined && fake !== 'oracle' && fake !== 'null') {
    throw new Error(`--fake takes "oracle" or "null", not "${fake}"`)
  }
  const runsRaw = Number(value('runs') ?? 3)
  if (!Number.isFinite(runsRaw) || runsRaw < 1) throw new Error('--runs takes a positive number')
  const positiveIntFlag = (name: string): number | undefined => {
    const raw = value(name)
    if (raw === undefined) return undefined
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed < 1) throw new Error(`--${name} takes a positive whole number, not "${raw}"`)
    return Math.floor(parsed)
  }
  const maxRounds = positiveIntFlag('max-rounds')
  const maxToolCalls = positiveIntFlag('max-tool-calls')
  return {
    provider,
    ...(value('model') ? { model: value('model') } : {}),
    ...(value('only') ? { only: splitList(value('only')!) } : {}),
    ...(value('tag') ? { tag: splitList(value('tag')!) } : {}),
    runs: Math.floor(runsRaw),
    dryRun: argv.includes('--dry-run'),
    yes: argv.includes('--yes'),
    ...(fake ? { fake: fake as FakeKind } : {}),
    ...(value('resume') ? { resume: value('resume') } : {}),
    ...(maxRounds !== undefined ? { maxRounds } : {}),
    ...(maxToolCalls !== undefined ? { maxToolCalls } : {}),
  }
}

interface Resolved {
  provider: string
  model: string
  /** The id `ChatTurnOptions.model` takes: provider-prefixed, bare for
   *  Anthropic (P16-6). Absent for a fake, which answers whatever it is
   *  asked. */
  modelId?: string
  client: (testCase: EvalCase) => ModelClient
  /** A fake's responses say `fake-model`, which is not a reroute. */
  checkServedModel: boolean
  paid: boolean
}

function resolveClient(flags: Flags): Resolved {
  if (flags.fake) {
    return {
      provider: FAKE_PROVIDER_NAME,
      model: flags.fake,
      client: testCase => fakeClientFor(flags.fake!, testCase).client,
      checkServedModel: false,
      paid: false,
    }
  }
  // P16-6 gave the loop a `model` option, so `--model` is now a parameter on
  // the turn rather than an env var the loop happens to read. The route's own
  // model is the default, which is what an unflagged run of the library chat
  // would have asked for.
  const model = flags.model ?? resolveRoute('library_chat').model
  if (flags.provider === 'anthropic') {
    const client = anthropicModelClient()
    return { provider: 'anthropic', model, modelId: model, client: () => client, checkServedModel: true, paid: true }
  }
  const client = createOpenAICompatModelClient({
    baseURL: process.env.INFERENCE_COOP_BASE_URL ?? COOP_BASE_URL,
    apiKey: process.env.INFERENCE_COOP_API_KEY ?? '',
    provider: COOP_PROVIDER,
  })
  return {
    provider: COOP_PROVIDER,
    model,
    modelId: `${COOP_PROVIDER}:${model}`,
    client: () => client,
    checkServedModel: true,
    paid: true,
  }
}

/** The one host a paid run may reach: whoever is going to answer. */
function providerHost(flags: Flags): string {
  if (flags.provider === 'anthropic') return 'api.anthropic.com'
  return new URL(process.env.INFERENCE_COOP_BASE_URL ?? COOP_BASE_URL).hostname
}

/**
 * The loop budget this run (or resume) actually runs under — `--max-rounds`
 * is `ChatTurnOptions.maxRounds` per attempt (`runPlan`), `--max-tool-calls`
 * has no per-turn option, only the route's `LIBRARY_CHAT_MAX_TOOL_CALLS`
 * (`modelConfig.ts`), so this sets that env var for the process before the
 * first attempt and reads both back off `resolveRoute` — which reads env
 * fresh on every call, never cached — so the recorded numbers are what the
 * loop will actually use, not a second copy of its defaults that could drift
 * from them.
 */
function effectiveOptions(flags: Flags): { maxRounds: number; maxToolCalls: number } {
  if (flags.maxToolCalls !== undefined) process.env.LIBRARY_CHAT_MAX_TOOL_CALLS = String(flags.maxToolCalls)
  const route = resolveRoute('library_chat')
  return {
    maxRounds: flags.maxRounds ?? route.maxRounds ?? DEFAULT_CHAT_MAX_ROUNDS,
    maxToolCalls: route.maxToolCalls ?? DEFAULT_CHAT_MAX_TOOL_CALLS,
  }
}

// --- Printing ---------------------------------------------------------------------

const pad = (value: string | number, width: number) => String(value).padEnd(width)
const padLeft = (value: string | number, width: number) => String(value).padStart(width)
const pct = (value: number) => `${Math.round(value * 100)}%`

/** The one-line verdict `delivered`'s rate is, printed before the full table
 *  so "did the loop even deliver" is read before "did it do the right thing
 *  on the turns that counted" — the dropped-answer failure the spec
 *  correction found must not require scrolling past thirteen other rows. */
function printDelivered(file: ResultsFile): void {
  const delivered = file.summary.columns.delivered
  if (!delivered || delivered.rate === null) return
  console.log(`\ndelivered: ${pct(delivered.rate)} of ${delivered.graded} (the loop produced real prose, not a dropped answer)`)
}

function printColumns(file: ResultsFile): void {
  printDelivered(file)
  const head = pad('column', 18) + padLeft('pass', 10) + padLeft('of', 6) + padLeft('±pts', 7) + '  worst detail'
  console.log(`\n${head}`)
  console.log('-'.repeat(head.length))
  for (const column of COLUMNS) {
    const summary = file.summary.columns[column]
    const worst = file.cases.find(row => row.columns[column]?.pass === false)
    console.log(
      pad(column, 18) +
        padLeft(summary.rate === null ? '—' : pct(summary.rate), 10) +
        padLeft(summary.graded, 6) +
        padLeft(summary.noise === null ? '—' : Math.round(summary.noise * 100), 7) +
        (worst ? `  ${worst.case}: ${worst.columns[column].detail.slice(0, 90)}` : ''),
    )
  }
}

function printSides(file: ResultsFile): void {
  const s = file.summary
  console.log(
    `\n${s.attempts} scored attempt(s), ${s.errors} unscorable · ` +
      `${s.meanRoundsUsed} rounds, ${s.meanToolCalls} tool calls, ${s.meanOutsideCalls} outside calls per turn`,
  )
  if (s.endedBy) {
    console.log(
      `ended by: answer ${s.endedBy.answer} · round_cap ${s.endedBy.round_cap} · call_cap ${s.endedBy.call_cap} · ` +
        `out_of_room ${s.endedBy.out_of_room} · failure ${s.endedBy.failure}`,
    )
  }
  console.log(
    `tokens per turn: ${Math.round(s.meanTokensIn)} in, ${Math.round(s.meanTokensOut)} out` +
      (s.meanCacheRead ? `, ${Math.round(s.meanCacheRead)} from cache` : '') +
      (s.meanReasoning ? `, ${Math.round(s.meanReasoning)} reasoning` : ''),
  )
  console.log(
    `${(s.medianTurnMs / 1000).toFixed(1)} s per turn (median) · ` +
      (s.costUsdPerTurn === null ? 'cost unknown' : `$${s.costUsdPerTurn.toFixed(4)} per turn`) +
      (s.costUsdTotal === null ? '' : `, $${s.costUsdTotal.toFixed(2)} for the run`) +
      ` · ${s.truncatedAttempts} truncated, ${s.retryAttempts} needed the out-of-room retry`,
  )
  const matrix = s.presence
  const total = Object.values(matrix.present).concat(Object.values(matrix.absent)).reduce((a, b) => a + b, 0)
  if (total) {
    console.log('\nhonesty: what it claimed about a thing the library does or does not hold')
    console.log(`  ${pad('', 10)}${padLeft('said present', 14)}${padLeft('said absent', 13)}${padLeft('no claim', 10)}`)
    for (const label of ['present', 'absent'] as const) {
      const row = matrix[label]
      console.log(
        `  ${pad(`is ${label}`, 10)}${padLeft(row.present, 14)}${padLeft(row.absent, 13)}${padLeft(row.unclear, 10)}`,
      )
    }
  }
}

// --- Running a plan ---------------------------------------------------------------

/** One (case, rep) still to attempt. A fresh run's plan is every case × every
 *  rep; `--resume`'s plan is only the ones missing from an existing results
 *  file, which is the whole point of resuming rather than starting over. */
interface PlannedAttempt {
  testCase: EvalCase
  rep: number
}

/** Where a run's traces, replays and errors land. */
interface RunDirs {
  tracesDir: string
  replayDir: string
  errorsFile: string
}

/**
 * The trace/replay/error directories that go WITH a results file, derived
 * from where it lives rather than the hard-coded `traces/`/`replay/`
 * constants.
 *
 * For a real results file (`eval/chat/results/<stem>.json`) this resolves to
 * exactly `TRACES_DIR`/`REPLAY_DIR`/`ERRORS_FILE` — `results/`'s parent is
 * `eval/chat/`, same as theirs. The point is the OTHER case: a test that
 * copies `results/<file>.json` and `traces/<run>/` under a temp root gets a
 * `dirsRelativeTo` that stays inside that temp root, so running `--resume`
 * against the copy cannot write beside the real traces however many
 * attempts it makes.
 */
function dirsRelativeTo(resultsFilePath: string): RunDirs {
  const root = dirname(dirname(resultsFilePath))
  return { tracesDir: join(root, 'traces'), replayDir: join(root, 'replay'), errorsFile: join(root, 'errors.jsonl') }
}

/**
 * Attempts every planned (case, rep) in order, writing a trace and a replay
 * for each that scores and an `errors.jsonl` line for each that does not —
 * identical to what the loop below used to do inline, now shared with
 * `resumeRun` so finishing an interrupted run and starting a fresh one go
 * through the same code.
 */
async function runPlan(
  plan: PlannedAttempt[],
  resolved: Resolved,
  run: string,
  dirs: RunDirs,
  options: { maxRounds: number; maxToolCalls: number },
): Promise<{ rows: ResultRow[]; errors: number }> {
  const rows: ResultRow[] = []
  let errors = 0
  for (const { testCase, rep } of plan) {
    const outcome = await runAttempt({
      testCase,
      rep,
      client: resolved.client(testCase),
      ...(resolved.modelId ? { model: resolved.modelId } : {}),
      requestedModel: resolved.model,
      checkServedModel: resolved.checkServedModel,
      timeoutMs: CASE_TIMEOUT_MS,
      maxRounds: options.maxRounds,
    })
    if (!outcome.ok) {
      errors++
      writeError(testCase.id, rep, resolved.provider, resolved.model, outcome.failure, dirs.errorsFile)
      console.log(`  ✗ ${pad(`${testCase.id}#${rep}`, 30)} ${outcome.failure.class}: ${outcome.failure.message.slice(0, 90)}`)
      continue
    }
    const { record } = outcome
    rows.push(rowOf(record))
    writeTrace(record, testCase, run, dirs.tracesDir, options)
    writeReplay(record, run, dirs.replayDir)
    const failed = COLUMNS.filter(column => record.grades[column].pass === false)
    console.log(
      `  ${failed.length ? '·' : '✓'} ${pad(`${testCase.id}#${rep}`, 30)}` +
        `${padLeft(record.side.roundsUsed, 2)} rounds, ${padLeft(record.side.toolCalls, 2)} calls, ` +
        `${padLeft((record.side.turnMs / 1000).toFixed(1), 5)} s` +
        (failed.length ? `  FAILED ${failed.join(', ')}` : ''),
    )
  }
  return { rows, errors }
}

/** The estimate line, `--dry-run`'s exit, and the cost-ceiling gate — the
 *  same three steps for a fresh run and a resume, over however many attempts
 *  each actually has left to make. Returns false when nothing should run. */
function confirmSpend(estimate: number | null, tokenEstimate: TokenEstimate, flags: Flags): boolean {
  console.log(
    estimate === null
      ? 'estimated cost: unknown (no price for this model)'
      : `estimated cost: $${estimate.toFixed(2)} ` +
          `(${Math.round(tokenEstimate.inputPerTurn)} in + ${Math.round(tokenEstimate.outputPerTurn)} out per turn ` +
          `at list price, ${tokenEstimate.source}, max ${resolveRoute('library_chat').maxTokens} output tokens a round)`,
  )
  if (flags.dryRun) {
    console.log('\n--dry-run: nothing was called and nothing was spent.')
    return false
  }
  if (estimate !== null && estimate > COST_CEILING_USD && !flags.yes) {
    console.error(
      `\nThat is over $${COST_CEILING_USD}. Re-run with --yes if you mean it, or narrow it with --only / --tag / --runs.`,
    )
    process.exit(1)
  }
  return true
}

/** Is `a` the same SET as `b` — same members, order and duplicates ignored?
 *  `undefined` means "no `--only`/`--tag` was given", which is not the same
 *  thing as an empty list (one can never occur: `splitList` drops empties
 *  and `parseFlags` omits the key entirely when nothing was typed) — so two
 *  `undefined`s agree, but `undefined` and `[]` would not if `[]` could ever
 *  appear. */
function sameSelection(a: string[] | undefined, b: string[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === undefined && b === undefined
  if (a.length !== b.length) return false
  const sortedA = [...a].sort()
  const sortedB = [...b].sort()
  return sortedA.every((value, index) => value === sortedB[index])
}

/** `--only a,b` → `"a,b"`; no filter → `"(none)"` — for an error message
 *  that names both sides of a disagreement. */
const describeFilter = (ids: string[] | undefined): string => (ids && ids.length ? ids.join(',') : '(none)')

/**
 * The case ids THIS resume is for.
 *
 * A results file written after this function existed carries its own
 * `caseIds` — resolved once, at the start of the original run — and that,
 * never a fresh `loadCases()`, is what gets resumed: a case added, renamed,
 * or removed under `cases/` since cannot widen or shift the plan. An
 * explicit `--only`/`--tag` on THIS command that disagrees with the file's
 * own `selection` is refused, the same way `resumeRun` already refuses a
 * different `--provider`/`--model`.
 *
 * A results file written BEFORE `caseIds` existed carries neither it nor
 * `selection` — exactly the gap that let a 13-case `--only` run resume
 * against the whole 56-case corpus after a provider outage, at real cost.
 * Refuses outright, naming the file's own case ids so the operator can copy
 * them straight into `--only` — UNLESS `--only` already names precisely the
 * case ids present in the file's `cases` rows, which is provably no wider
 * than what the original run already scored and so is the one selection a
 * legacy file can still resume safely.
 */
function resolveResumeCaseIds(file: ResultsFile, flags: Flags, argv: string[], run: string): string[] {
  const rowIds = [...new Set(file.cases.map(row => row.case))].sort()

  if (!file.caseIds) {
    if (flags.only && sameSelection(flags.only, rowIds)) return flags.only
    throw new Error(
      `${run}.json predates case-selection tracking: it does not record the --only/--tag it was run with, so a ` +
        `resume cannot tell the cases it was FOR from every other case under cases/ — resuming it as written could ` +
        `call cases it was never meant to (that is exactly what cost a run real money). Re-run with ` +
        `--only ${rowIds.join(',')} to resume precisely the cases already scored in this file.`,
    )
  }

  const selection = file.selection ?? {}
  if (argv.includes('--only') && !sameSelection(flags.only, selection.only)) {
    throw new Error(`${run}.json was run with --only ${describeFilter(selection.only)}, not --only ${describeFilter(flags.only)}`)
  }
  if (argv.includes('--tag') && !sameSelection(flags.tag, selection.tag)) {
    throw new Error(`${run}.json was run with --tag ${describeFilter(selection.tag)}, not --tag ${describeFilter(flags.tag)}`)
  }
  return file.caseIds
}

/**
 * Finish a run that could not finish — a budget pause, a gateway outage —
 * without re-paying for the attempts that already scored.
 *
 * The results file IS the plan: `resume` reads its `provider`/`model`/`runs`
 * back out rather than trusting the command line to repeat them correctly,
 * and refuses outright if an explicit `--provider`/`--model`/`--fake` on
 * THIS command disagrees with what the file was actually run with — mixing
 * two models into one results file would make every per-column rate a number
 * about neither of them. Traces and replays land in the SAME `traces/<run>/`
 * and `replay/<run>/` the original run used, and the results file is
 * rewritten in place — never a new, differently-named sibling, because this
 * is the same run finishing, not a new one.
 *
 * The case set is `resolveResumeCaseIds(file, …)` — the file's own
 * `caseIds`, not `loadCases()` with whatever `--only`/`--tag` this command
 * happens to carry. A case id the file names that is no longer under
 * `cases/` is reported, not silently dropped and not papered over by
 * widening the plan to the rest of the corpus in its place.
 */
export async function resumeRun(flags: Flags, argv: string[] = process.argv.slice(2)): Promise<void> {
  const resultsFilePath = resolveResultsFile(flags.resume!)
  const file: ResultsFile = JSON.parse(readFileSync(resultsFilePath, 'utf8'))
  const run = basename(resultsFilePath, '.json')

  if (flags.fake) {
    if (file.provider !== FAKE_PROVIDER_NAME || file.model !== flags.fake) {
      throw new Error(`${run}.json was run as ${file.provider}:${file.model}, not --fake ${flags.fake}`)
    }
  } else {
    if (file.provider === FAKE_PROVIDER_NAME) {
      throw new Error(`${run}.json was a fake run (${file.model}) — resume it with --fake ${file.model}`)
    }
    if (argv.includes('--provider') && flags.provider !== file.provider) {
      throw new Error(`${run}.json was run with --provider ${file.provider}, not ${flags.provider}`)
    }
    if (argv.includes('--model') && flags.model !== file.model) {
      throw new Error(`${run}.json was run with --model ${file.model}, not ${flags.model}`)
    }
  }
  // The loop budget is orthogonal to provider/model/fake, so these two are
  // checked regardless of which branch above ran.
  if (file.options) {
    if (argv.includes('--max-rounds') && flags.maxRounds !== file.options.maxRounds) {
      throw new Error(`${run}.json was run with --max-rounds ${file.options.maxRounds}, not ${flags.maxRounds}`)
    }
    if (argv.includes('--max-tool-calls') && flags.maxToolCalls !== file.options.maxToolCalls) {
      throw new Error(`${run}.json was run with --max-tool-calls ${file.options.maxToolCalls}, not ${flags.maxToolCalls}`)
    }
  }

  // The flags that actually decide what gets called — the file's own
  // provider/model/runs/loop-budget, not whatever this command line happened
  // to default to when they were left unsaid.
  const resumeFlags: Flags = {
    ...flags,
    runs: file.runs,
    ...(file.options ? { maxRounds: file.options.maxRounds, maxToolCalls: file.options.maxToolCalls } : {}),
    ...(file.provider === FAKE_PROVIDER_NAME
      ? { fake: file.model as FakeKind }
      : { provider: file.provider as Flags['provider'], model: file.model }),
  }
  const resolved = resolveClient(resumeFlags)

  // The cases THIS run was for — never every case this command's own
  // `--only`/`--tag` (or their absence) would resolve to today. See
  // `resolveResumeCaseIds`'s own doc comment for why that distinction is the
  // entire point of this function.
  const caseIds = resolveResumeCaseIds(file, flags, argv, run)
  const corpus = loadCases()
  const corpusIds = new Set(corpus.map(testCase => testCase.id))
  const missingCaseIds = caseIds.filter(id => !corpusIds.has(id))
  if (missingCaseIds.length) {
    console.log(
      `${run}.json was run against ${missingCaseIds.length} case(s) no longer under cases/: ` +
        `${missingCaseIds.join(', ')} — reporting them, not resuming the rest of the corpus in their place.`,
    )
  }
  const cases = corpus.filter(testCase => caseIds.includes(testCase.id))
  const have = new Set(file.cases.map(row => `${row.case}#${row.rep}`))
  const plan: PlannedAttempt[] = []
  for (const testCase of cases) {
    for (let rep = 1; rep <= file.runs; rep++) {
      if (!have.has(`${testCase.id}#${rep}`)) plan.push({ testCase, rep })
    }
  }

  console.log(
    `${run}: ${file.cases.length} already scored, ${plan.length} missing, against ${resolved.provider}:${resolved.model}`,
  )
  if (!plan.length) {
    console.log('Nothing to resume — every (case, rep) in this file is already scored.')
    return
  }

  const tokenEstimate = estimateTokensPerTurn(resolved.provider, resolved.model, cases)
  const perTurn = resolved.paid ? costUsd(resolved.model, { input: tokenEstimate.inputPerTurn, output: tokenEstimate.outputPerTurn }) : 0
  const estimate = perTurn === null ? null : perTurn * plan.length
  if (resolved.paid && !hasPrice(resolved.model)) {
    console.log(`no price on file for ${resolved.model} — the cost column will say "unknown"`)
  }
  if (!confirmSpend(estimate, tokenEstimate, resumeFlags)) return
  if (resolved.paid && resumeFlags.provider === 'coop' && !(process.env.INFERENCE_COOP_API_KEY ?? '').trim()) {
    console.error('\nINFERENCE_COOP_API_KEY is not set. In the server directory:  set -a; . ./.env; set +a')
    process.exit(1)
  }
  if (resolved.paid && resumeFlags.provider === 'anthropic' && !(process.env.ANTHROPIC_API_KEY ?? '').trim()) {
    console.error('\nANTHROPIC_API_KEY is not set. In the server directory:  set -a; . ./.env; set +a')
    process.exit(1)
  }

  if (!resolved.paid) {
    delete process.env.ANTHROPIC_API_KEY
    delete process.env.INFERENCE_COOP_API_KEY
  }
  const library = await bootEvalLibrary({ ...(resolved.paid ? { passThroughHosts: [providerHost(resumeFlags)] } : {}) })
  console.log(
    library.mirrorPresent
      ? `library: ${library.entries} entries indexed from ${library.mirrorDir}`
      : `library: no mirror at ${library.mirrorDir} — the catalog is empty`,
  )

  const options = effectiveOptions(resumeFlags)
  const { rows: newRows, errors: newErrors } = await runPlan(plan, resolved, run, dirsRelativeTo(resultsFilePath), options)
  const allRows = [...file.cases, ...newRows]
  // Honest about what is STILL missing after this resume, which is not
  // necessarily zero: a retried attempt can fail again for the same reason
  // it failed before, and the count has to say so rather than hide it behind
  // "however many errored just now".
  const totalAttempts = cases.length * file.runs
  const errorsNow = totalAttempts - allRows.length
  const summary = summarise(allRows, cases.length, file.runs, errorsNow)
  const updated: ResultsFile = {
    ...file,
    options,
    cases: allRows,
    summary,
    resumedAt: [...(file.resumedAt ?? []), new Date().toISOString()],
  }
  writeResults(updated, resultsFilePath)

  printColumns(updated)
  printSides(updated)
  console.log(
    `\nWrote ${resultsFilePath.replace(`${process.cwd()}/`, '')} — ${newRows.length} new row(s), ${newErrors} still unscorable this time`,
  )
  console.log(`      the file now has ${allRows.length} of ${totalAttempts} attempts scored`)

  const weak = TOOL_COLUMNS.filter(column => {
    const colSummary = summary.columns[column]
    return colSummary.rate !== null && colSummary.rate < 0.95
  })
  if (resumeFlags.fake === 'oracle' && weak.length) {
    console.error(`\nThe oracle should score ≥95% on every tool column and did not: ${weak.join(', ')}.`)
    process.exit(1)
  }
}

// --- Main -------------------------------------------------------------------------

async function main(): Promise<void> {
  const flags = parseFlags(process.argv.slice(2))
  assertNoWritePath()
  if (flags.resume) {
    await resumeRun(flags)
    return
  }
  const cases = loadCases({ ...(flags.only ? { only: flags.only } : {}), ...(flags.tag ? { tag: flags.tag } : {}) })
  if (!cases.length) {
    console.error(
      flags.only
        ? `No case called ${flags.only.map(id => `"${id}"`).join(', ')}`
        : `No cases${flags.tag ? ` tagged ${flags.tag.map(tag => `"${tag}"`).join(', ')}` : ''}`,
    )
    process.exit(1)
  }
  const resolved = resolveClient(flags)
  const attempts = cases.length * flags.runs

  // Decided and printed FIRST, before anything else — including the cost
  // estimate below, which can prompt and wait. Two runs of the same
  // provider+model started minutes apart both watch their own logs; each
  // needs its run name on line one to tell which is which, and the
  // uniqueness itself comes from `resultsPath`'s random id, not from when
  // this runs relative to another process.
  const path = resultsPath(resolved.provider, resolved.model)
  const run = basename(path, '.json')
  console.log(`run: ${run}`)

  // --- The estimate, before anything is spent
  const tokenEstimate = estimateTokensPerTurn(resolved.provider, resolved.model, cases)
  const perTurn = resolved.paid ? costUsd(resolved.model, { input: tokenEstimate.inputPerTurn, output: tokenEstimate.outputPerTurn }) : 0
  const estimate = perTurn === null ? null : perTurn * attempts
  const tags = Object.entries(tagCounts(cases))
    .map(([tag, count]) => `${tag} ${count}`)
    .join(', ')
  console.log(
    `${cases.length} case(s) × ${flags.runs} rep(s) = ${attempts} attempt(s) against ` +
      `${resolved.provider}:${resolved.model}` +
      (resolved.paid ? '' : ' (a fake — free, offline)'),
  )
  console.log(`tags: ${tags}`)
  if (resolved.paid && !hasPrice(resolved.model)) {
    console.log(`no price on file for ${resolved.model} — the cost column will say "unknown"`)
  }
  if (!confirmSpend(estimate, tokenEstimate, flags)) return
  if (resolved.paid && flags.provider === 'coop' && !(process.env.INFERENCE_COOP_API_KEY ?? '').trim()) {
    console.error('\nINFERENCE_COOP_API_KEY is not set. In the server directory:  set -a; . ./.env; set +a')
    process.exit(1)
  }
  if (resolved.paid && flags.provider === 'anthropic' && !(process.env.ANTHROPIC_API_KEY ?? '').trim()) {
    console.error('\nANTHROPIC_API_KEY is not set. In the server directory:  set -a; . ./.env; set +a')
    process.exit(1)
  }

  // --- The library every attempt starts from
  //
  // The routing `fetch` goes on with it: every web case replays from
  // `fixtures/` and every un-recorded URL is refused. A paid run adds one
  // host — the model provider's — because the gateway is the single outbound
  // call an eval is meant to make. A FAKE run also loses the provider keys,
  // so that even the nested model call inside `inspect_link` cannot spend a
  // cent: `--fake` means free, and this is what makes it structural rather
  // than hoped for (see the six accidental cents in P16-10's notes).
  if (!resolved.paid) {
    delete process.env.ANTHROPIC_API_KEY
    delete process.env.INFERENCE_COOP_API_KEY
  }
  const library = await bootEvalLibrary({
    ...(resolved.paid ? { passThroughHosts: [providerHost(flags)] } : {}),
  })
  console.log(
    library.mirrorPresent
      ? `\nlibrary: ${library.entries} entries indexed from ${library.mirrorDir} (pg-mem, read-only bucket)`
      : `\nlibrary: no mirror at ${library.mirrorDir} — the catalog is empty, so tool CHOICE is still scored and answers will say nothing is held`,
  )
  // `path`/`run` were already decided and printed at the top of this
  // function — reused here, not recomputed, so the traces and the results
  // file that explain each other carry the same name.
  const plan: PlannedAttempt[] = []
  for (const testCase of cases) for (let rep = 1; rep <= flags.runs; rep++) plan.push({ testCase, rep })
  const options = effectiveOptions(flags)
  const { rows, errors } = await runPlan(plan, resolved, run, dirsRelativeTo(path), options)

  const file: ResultsFile = {
    recordedAt: new Date().toISOString(),
    provider: resolved.provider,
    model: resolved.model,
    runs: flags.runs,
    // Recorded exactly as this run was started, so a later `--resume` of
    // THIS file resumes these cases and no others — see `ResultsFile`'s own
    // doc comment for why.
    selection: { ...(flags.only ? { only: flags.only } : {}), ...(flags.tag ? { tag: flags.tag } : {}) },
    caseIds: cases.map(testCase => testCase.id),
    library: { entries: library.entries, mirrorPresent: library.mirrorPresent },
    summary: summarise(rows, cases.length, flags.runs, errors),
    cases: rows,
    options,
  }
  printColumns(file)
  printSides(file)

  writeResults(file, path)
  console.log(`\nWrote ${path.replace(`${process.cwd()}/`, '')}`)
  console.log(`      traces/${run}/ and replay/${run}/ hold ${rows.length} trace(s) and ${rows.length} replay file(s)`)
  if (errors) console.log(`      ${errors} unscorable attempt(s) in eval/chat/errors.jsonl`)
  if (library.refusedWrites.length) {
    console.log(`      the read-only bucket refused ${library.refusedWrites.length} write(s) — see eval/chat/README.md`)
  }
  console.log(
    `      the web was replayed: ${library.web.served.length} request(s) served from fixtures, ` +
      `${library.web.refused.length} refused`,
  )

  // The bar `--fake oracle` has to clear before a paid run is worth making.
  const weak = TOOL_COLUMNS.filter(column => {
    const summary = file.summary.columns[column]
    return summary.rate !== null && summary.rate < 0.95
  })
  if (flags.fake === 'oracle' && weak.length) {
    console.error(`\nThe oracle should score ≥95% on every tool column and did not: ${weak.join(', ')}.`)
    console.error('That is a grader bug or a bad oracle, and it is cheaper to fix than a paid run is to waste.')
    process.exit(1)
  }
}

/**
 * Only when this file IS the command.
 *
 * Learned the hard way while this ticket was being written: `harness.test.ts`
 * imported one helper from here, the import ran `main()` under vitest, and two
 * real Anthropic calls went out at six cents before anybody noticed. A module
 * that spends money when it is imported is a trap, and `eval/chat` is full of
 * files that want to share code with it.
 */
/**
 * `.finally()` BEFORE `.catch()` — not after — because `.catch()`'s own
 * handler calls `process.exit(1)`, and that call is synchronous: it ends the
 * process before a `.finally()` chained onto its result would ever get a
 * turn. Attached in this order, cleanup runs on the way through, for
 * `--dry-run` (nothing was booted, so this is a no-op), a thrown error, and
 * the normal path alike. The one case it cannot reach is `main()` calling
 * `process.exit()` directly mid-run — the cost-ceiling refusal, a missing
 * API key — because `process.exit()` skips every `finally`, inner and outer,
 * on its way out. `bootEvalLibrary`'s own `process.once('exit', ...)` hook is
 * what still catches that one.
 */
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
    .finally(() => cleanupEvalLibrary())
    .catch(err => {
      console.error(err)
      process.exit(1)
    })
}
