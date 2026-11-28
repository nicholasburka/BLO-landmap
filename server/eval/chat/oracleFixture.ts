import './evalEnv.js'

import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DEFAULT_CHAT_MAX_ROUNDS, DEFAULT_CHAT_MAX_TOOL_CALLS, resolveRoute } from '../../src/services/modelConfig.js'
import { loadCases, type EvalCase } from './cases.js'
import { FAKE_PROVIDER_NAME, oracleModelClient } from './fakes.js'
import { bootEvalLibrary } from './library.js'
import { rowOf, summarise, writeReplay, writeResults, writeTrace, type ResultRow, type ResultsFile } from './results.js'
import { runAttempt } from './turn.js'

/**
 * `--fake oracle --runs 1` played for real, offline, into a fresh temp
 * directory laid out the same way `eval/chat/` itself is: `results/<run>.json`
 * beside `traces/<run>/` and `replay/<run>/`.
 *
 * This is for a TEST that needs a `ResultsFile` `run.ts --resume` can be
 * pointed at without either spending money or going stale the moment a case
 * is added to `cases/` (`resume.test.ts`'s whole reason for existing — a
 * checked-in fixture records how many cases `cases/` held on the day it was
 * made, and `cases/` keeps growing). Built fresh at test time, a `--resume`
 * always faces the corpus it is actually testing against.
 *
 * `harness.test.ts`'s own `scoreWith('oracle')` runs the identical real loop
 * over the identical cases for its grading assertions; this is the other
 * half — writing what that run produces to disk the way `run.ts`'s `main()`
 * does, rather than keeping it in memory, so a results file and a
 * `traces/<run>/` both exist for `--resume` to work against.
 *
 * $0 and no network: `oracleModelClient` answers from each case's own script
 * and the library boots against pg-mem and the read-only mirror, same as
 * every other offline run in this directory.
 *
 * `selection` is recorded onto the fixture's `ResultsFile` exactly the way
 * `run.ts`'s `main()` would record its own `--only`/`--tag` — so a test that
 * wants a fixture built as if by `--only x,y` passes `cases: loadCases({
 * only: ['x', 'y'] })` alongside `selection: { only: ['x', 'y'] }`, and
 * `resumeRun` has something real to check an explicit `--only` against.
 */
export async function buildOracleFixture(
  cases: EvalCase[] = loadCases(),
  selection: { only?: string[]; tag?: string[] } = {},
): Promise<OracleFixture> {
  const dir = mkdtempSync(join(tmpdir(), 'blo-eval-oracle-fixture-'))
  const run = 'fake-oracle'
  const tracesDir = join(dir, 'traces')
  const replayDir = join(dir, 'replay')
  const resultsDir = join(dir, 'results')
  // `writeResults` below only guarantees the REAL `results/` dir exists, not
  // wherever `path` actually points — see its own doc comment — so this one
  // has to be made by hand.
  mkdirSync(resultsDir, { recursive: true })

  const library = await bootEvalLibrary()
  const route = resolveRoute('library_chat')
  const options = {
    maxRounds: route.maxRounds ?? DEFAULT_CHAT_MAX_ROUNDS,
    maxToolCalls: route.maxToolCalls ?? DEFAULT_CHAT_MAX_TOOL_CALLS,
  }

  const rows: ResultRow[] = []
  for (const testCase of cases) {
    const outcome = await runAttempt({
      testCase,
      rep: 1,
      client: oracleModelClient(testCase).client,
      requestedModel: 'fake-model',
      checkServedModel: false,
    })
    if (!outcome.ok) {
      throw new Error(`the oracle produced nothing scorable for "${testCase.id}": ${outcome.failure.message}`)
    }
    rows.push(rowOf(outcome.record))
    writeTrace(outcome.record, testCase, run, tracesDir, options)
    writeReplay(outcome.record, run, replayDir)
  }

  const file: ResultsFile = {
    recordedAt: new Date().toISOString(),
    provider: FAKE_PROVIDER_NAME,
    model: 'oracle',
    runs: 1,
    selection,
    caseIds: cases.map(testCase => testCase.id),
    library: { entries: library.entries, mirrorPresent: library.mirrorPresent },
    summary: summarise(rows, cases.length, 1, 0),
    cases: rows,
    options,
  }
  const resultsFilePath = join(resultsDir, `${run}.json`)
  writeResults(file, resultsFilePath)

  return { dir, run, resultsPath: resultsFilePath, tracesDir: join(tracesDir, run), file }
}

export interface OracleFixture {
  /** The temp root this fixture lives under — the caller owns removing it. */
  dir: string
  /** The results file's own stem, same meaning `run.ts` gives it. */
  run: string
  resultsPath: string
  tracesDir: string
  /** The exact object written to `resultsPath`, so a caller that wants "the
   *  untouched original" does not have to re-read and re-parse it. */
  file: ResultsFile
}
