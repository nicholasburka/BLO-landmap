import './evalEnv.js'

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { loadCases, type EvalCase } from './cases.js'
import { cleanupEvalLibrary } from './library.js'
import { buildOracleFixture, type OracleFixture } from './oracleFixture.js'
import { estimateTokensPerTurn, parseFlags, resumeRun, type Flags } from './run.js'
import type { ResultsFile } from './results.js'

/**
 * `run.ts --resume`, proved against a FRESH `--fake oracle --runs 1` run of
 * the CURRENT corpus (P16-10, D: "the eval is the gate" — and the Sonnet run
 * that prompted this: `results/2026-11-27-anthropic-claude-sonnet-5.json` has
 * 89 scored and 76 unscorable after the Anthropic account ran out of credit
 * mid-run).
 *
 * This file used to copy the checked-in `results/2026-11-27-fake-oracle.json`
 * instead. That fixture recorded how many cases `cases/` held the day it was
 * made (55), `cases/` keeps growing (56, the day this comment was written),
 * and every test below failed `expected 56 to be 55` forever after — not a
 * bug in `--resume`, which had correctly found and refilled the one case the
 * stale fixture never knew about. `buildOracleFixture` (`oracleFixture.ts`,
 * shared with nothing today because nothing else needs a results file written
 * to disk — `harness.test.ts`'s own oracle run only ever needs the rows in
 * memory) runs the same real loop `harness.test.ts` does and writes what it
 * produces to disk, fresh, every time this file runs — so there is nothing
 * left to go stale.
 *
 * `only` below pins every `resumeRun` call to the EXACT case ids the fixture
 * was built from. That pin predates `ResultsFile.caseIds` (below), which now
 * gives `resumeRun` the SAME confinement structurally — a case file landing
 * in `cases/` between this file's `beforeAll` and one of its `it`s can no
 * longer widen what a resume attempts, because `resumeRun` resolves its plan
 * from the file's own `caseIds`, never a fresh `loadCases()`. The pin stays
 * anyway, as the harmless belt to that buckle.
 *
 * `describe('run.ts --resume: case selection', …)` below is the other half:
 * a SECOND, smaller fixture built as if by `--only starter-pack,greeting`,
 * which is what actually exercises `caseIds`/`selection` confining a resume
 * to fewer cases than the whole corpus `source` covers — the exact shape of
 * the bug this was all written for (a 13-case `--only` run resuming into the
 * full 56-case corpus after a provider outage, at real cost).
 *
 * Everything happens under a temp root laid out the same way `eval/chat/`
 * is — `results/<file>.json` beside `traces/<run>/` — so `dirsRelativeTo`
 * resolves inside it and `--resume` can never write beside the fixture's own
 * traces, let alone the real ones.
 */

let source: OracleFixture
let baseFlags: Flags

beforeAll(async () => {
  source = await buildOracleFixture()
  baseFlags = {
    provider: 'anthropic',
    runs: 3,
    dryRun: false,
    yes: true,
    // Pinned to the fixture's own case ids — see the file comment above.
    only: source.file.cases.map(row => row.case),
  }
}, 60_000)

afterAll(() => {
  rmSync(source.dir, { recursive: true, force: true })
  // `resumeRun` boots the real library (`run.ts`'s `bootEvalLibrary` call)
  // the first time a test below reaches it — same as the oracle run that
  // built `source` — since every `fake: 'oracle'` attempt runs the real tool
  // loop against it. This file never holds that `EvalLibrary` itself, so the
  // module-level helper is the only way to reach its cleanup.
  cleanupEvalLibrary()
})

let tempDir: string
let tempResultsPath: string

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'blo-eval-resume-'))
  mkdirSync(join(tempDir, 'results'), { recursive: true })
  cpSync(source.resultsPath, join(tempDir, 'results', `${source.run}.json`))
  cpSync(source.tracesDir, join(tempDir, 'traces', source.run), { recursive: true })
  tempResultsPath = join(tempDir, 'results', `${source.run}.json`)
})

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('run.ts --resume', () => {
  it('fills in exactly the deleted rows and leaves the file whole, identical to the untouched original', async () => {
    const original: ResultsFile = JSON.parse(readFileSync(source.resultsPath, 'utf8'))

    const file: ResultsFile = JSON.parse(readFileSync(tempResultsPath, 'utf8'))
    const half = Math.floor(file.cases.length / 2)
    const kept = file.cases.slice(0, half)
    const deleted = file.cases.slice(half)
    expect(deleted.length).toBeGreaterThan(0)
    writeFileSync(tempResultsPath, `${JSON.stringify({ ...file, cases: kept }, null, 2)}\n`)

    await resumeRun({ ...baseFlags, fake: 'oracle', resume: tempResultsPath }, [])

    const resumed: ResultsFile = JSON.parse(readFileSync(tempResultsPath, 'utf8'))
    expect(resumed.cases).toHaveLength(original.cases.length)
    const have = new Set(resumed.cases.map(row => `${row.case}#${row.rep}`))
    for (const row of deleted) expect(have.has(`${row.case}#${row.rep}`), `${row.case}#${row.rep} was not refilled`).toBe(true)

    // The rows resume never touched pass through byte-for-byte.
    const keptIds = new Set(kept.map(row => `${row.case}#${row.rep}`))
    const byId = (a: { case: string; rep: number }, b: { case: string; rep: number }) =>
      `${a.case}#${a.rep}`.localeCompare(`${b.case}#${b.rep}`)
    expect([...resumed.cases].filter(row => keptIds.has(`${row.case}#${row.rep}`)).sort(byId)).toEqual([...kept].sort(byId))

    // Whole again, and identical to the untouched original on everything a
    // paid run would be judged by — every pass rate, the noise floor, the
    // honesty matrix, tokens, rounds, cost. Not a literal byte match:
    // `medianTurnMs` is real wall-clock time and two separate plays of the
    // same deterministic script do not take the identical number of
    // milliseconds, which is the one field this strips before comparing.
    const stableSummary = (summary: ResultsFile['summary']) => {
      const { medianTurnMs, ...rest } = summary
      return rest
    }
    expect(stableSummary(resumed.summary)).toEqual(stableSummary(original.summary))
    expect(resumed.resumedAt).toEqual([expect.any(String)])
  })

  it('writes traces into the SAME run directory, not a new one, and touches nothing in the fixture', async () => {
    const file: ResultsFile = JSON.parse(readFileSync(tempResultsPath, 'utf8'))
    const kept = file.cases.slice(0, file.cases.length - 5)
    writeFileSync(tempResultsPath, `${JSON.stringify({ ...file, cases: kept }, null, 2)}\n`)

    const beforeFixture = readdirSync(source.tracesDir).length

    await resumeRun({ ...baseFlags, fake: 'oracle', resume: tempResultsPath }, [])

    expect(existsSync(join(tempDir, 'traces', source.run))).toBe(true)
    // Whatever the current corpus size is — not a count frozen the day this
    // fixture happened to be built, which is exactly the brittleness this
    // file stopped having.
    expect(readdirSync(join(tempDir, 'traces', source.run)).length).toBe(file.cases.length)
    // No sibling run directory and no T<hh-mm> results file were created.
    expect(readdirSync(join(tempDir, 'results'))).toEqual([`${source.run}.json`])
    expect(readdirSync(join(tempDir, 'traces'))).toEqual([source.run])
    // The fixture's own traces directory, that this copy came from, is untouched.
    expect(readdirSync(source.tracesDir).length).toBe(beforeFixture)
  })

  it('does nothing and writes nothing when every row is already scored', async () => {
    const before = readFileSync(tempResultsPath, 'utf8')
    await resumeRun({ ...baseFlags, fake: 'oracle', resume: tempResultsPath }, [])
    expect(readFileSync(tempResultsPath, 'utf8')).toBe(before)
  })

  it('refuses an explicit --fake that disagrees with the file', async () => {
    await expect(resumeRun({ ...baseFlags, fake: 'null', resume: tempResultsPath }, ['--fake', 'null'])).rejects.toThrow(
      /was run as fake:oracle/,
    )
  })

  it('refuses an explicit --provider that disagrees with a non-fake file', async () => {
    const file: ResultsFile = JSON.parse(readFileSync(tempResultsPath, 'utf8'))
    writeFileSync(tempResultsPath, `${JSON.stringify({ ...file, provider: 'coop', model: 'tinfoil/glm-5.3' }, null, 2)}\n`)
    await expect(
      resumeRun({ ...baseFlags, provider: 'anthropic', resume: tempResultsPath }, ['--provider', 'anthropic']),
    ).rejects.toThrow(/was run with --provider coop/)
  })

  // P16-15: the loop budget (`--max-rounds`/`--max-tool-calls`) is recorded
  // on the results file as `options`, same as provider/model/runs, and a
  // resume refuses an explicit flag that disagrees with it.
  it('refuses an explicit --max-rounds that disagrees with the file\'s recorded options', async () => {
    const file: ResultsFile = JSON.parse(readFileSync(tempResultsPath, 'utf8'))
    writeFileSync(
      tempResultsPath,
      `${JSON.stringify({ ...file, options: { maxRounds: 6, maxToolCalls: 12 } }, null, 2)}\n`,
    )
    await expect(
      resumeRun({ ...baseFlags, fake: 'oracle', maxRounds: 4, resume: tempResultsPath }, ['--max-rounds', '4']),
    ).rejects.toThrow(/was run with --max-rounds 6/)
  })

  it('refuses an explicit --max-tool-calls that disagrees with the file\'s recorded options', async () => {
    const file: ResultsFile = JSON.parse(readFileSync(tempResultsPath, 'utf8'))
    writeFileSync(
      tempResultsPath,
      `${JSON.stringify({ ...file, options: { maxRounds: 6, maxToolCalls: 12 } }, null, 2)}\n`,
    )
    await expect(
      resumeRun({ ...baseFlags, fake: 'oracle', maxToolCalls: 8, resume: tempResultsPath }, ['--max-tool-calls', '8']),
    ).rejects.toThrow(/was run with --max-tool-calls 12/)
  })

  it('records its own effective options on a resumed file that had none', async () => {
    const file: ResultsFile = JSON.parse(readFileSync(tempResultsPath, 'utf8'))
    const half = Math.floor(file.cases.length / 2)
    // The fixture itself carries `options` (every fresh run does, P16-15) —
    // stripped here so this exercises the "file predates that field" path
    // the name describes, the same as a results file `run.ts` wrote before
    // P16-15 ever would have.
    const { options, ...withoutOptions } = file
    writeFileSync(tempResultsPath, `${JSON.stringify({ ...withoutOptions, cases: file.cases.slice(0, half) }, null, 2)}\n`)
    await resumeRun({ ...baseFlags, fake: 'oracle', resume: tempResultsPath }, [])
    const resumed: ResultsFile = JSON.parse(readFileSync(tempResultsPath, 'utf8'))
    expect(resumed.options).toEqual({ maxRounds: 6, maxToolCalls: 12 })
  })
})

/**
 * The bug this fixed: a results file recorded no selection at all, so
 * `--resume` rebuilt its plan from `loadCases()` over whatever `--only`/
 * `--tag` THIS command happened to carry — none, the ordinary case — which
 * is every case in `cases/`. A 13-case `--only` run interrupted by a
 * provider outage resumed into all 56, and the bill proved it.
 *
 * `limited` is a SECOND, separate fixture — not `source` above — built as if
 * by `--only starter-pack,greeting`, specifically so these tests can prove
 * `--resume` stays inside that selection rather than widening to the rest of
 * the corpus `source` already covers.
 */
describe('run.ts --resume: case selection', () => {
  const limitedOnly = ['starter-pack', 'greeting']

  let limited: OracleFixture
  let limitedDir: string
  let limitedResultsPath: string

  beforeAll(async () => {
    limited = await buildOracleFixture(loadCases({ only: limitedOnly }), { only: limitedOnly })
  }, 30_000)

  afterAll(() => {
    // The `EvalLibrary` itself is a process-wide singleton (`library.ts`'s
    // `booted`) that the file-level `afterAll` above already owns tearing
    // down, once, after every describe in this file is done with it — a
    // second `cleanupEvalLibrary()` here would be harmless (`cleanup()` is
    // idempotent) but would also do nothing useful, so it is not repeated.
    rmSync(limited.dir, { recursive: true, force: true })
  })

  beforeEach(() => {
    limitedDir = mkdtempSync(join(tmpdir(), 'blo-eval-resume-selection-'))
    mkdirSync(join(limitedDir, 'results'), { recursive: true })
    cpSync(limited.resultsPath, join(limitedDir, 'results', `${limited.run}.json`))
    cpSync(limited.tracesDir, join(limitedDir, 'traces', limited.run), { recursive: true })
    limitedResultsPath = join(limitedDir, 'results', `${limited.run}.json`)
  })

  afterEach(() => {
    rmSync(limitedDir, { recursive: true, force: true })
  })

  const minimalFlags = (overrides: Partial<Flags> = {}): Flags => ({
    provider: 'anthropic',
    runs: 1,
    dryRun: false,
    yes: true,
    fake: 'oracle',
    ...overrides,
  })

  it('records the selection and the resolved case ids a fresh run was started with', () => {
    expect(limited.file.selection).toEqual({ only: limitedOnly })
    expect(limited.file.caseIds).toEqual([...limitedOnly].sort())
  })

  it('resumes only the cases the run was started with, never the rest of the corpus, after every row is deleted', async () => {
    const file: ResultsFile = JSON.parse(readFileSync(limitedResultsPath, 'utf8'))
    writeFileSync(limitedResultsPath, `${JSON.stringify({ ...file, cases: [] }, null, 2)}\n`)

    await resumeRun(minimalFlags({ resume: limitedResultsPath }), [])

    const resumed: ResultsFile = JSON.parse(readFileSync(limitedResultsPath, 'utf8'))
    // Exactly the two — not a subset AND not the other 50-odd cases under
    // cases/, which an unfiltered `loadCases()` would have reached for.
    expect(resumed.cases.map(row => row.case).sort()).toEqual([...limitedOnly].sort())
  })

  it('refuses an explicit --only that disagrees with the file\'s recorded selection', async () => {
    await expect(
      resumeRun(minimalFlags({ only: ['starter-pack'], resume: limitedResultsPath }), ['--only', 'starter-pack']),
    ).rejects.toThrow(/was run with --only starter-pack,greeting, not --only starter-pack/)
  })

  it('refuses an explicit --tag that disagrees with the file\'s recorded selection (no tag at all)', async () => {
    await expect(
      resumeRun(minimalFlags({ tag: ['map'], resume: limitedResultsPath }), ['--tag', 'map']),
    ).rejects.toThrow(/was run with --tag \(none\), not --tag map/)
  })

  it('refuses a legacy results file with no caseIds, naming the file\'s own row case ids as the fix', async () => {
    const file: ResultsFile = JSON.parse(readFileSync(limitedResultsPath, 'utf8'))
    const { caseIds, selection, ...legacy } = file
    writeFileSync(limitedResultsPath, `${JSON.stringify(legacy, null, 2)}\n`)

    await expect(resumeRun(minimalFlags({ resume: limitedResultsPath }), [])).rejects.toThrow(
      /predates case-selection tracking/,
    )
    await expect(resumeRun(minimalFlags({ resume: limitedResultsPath }), [])).rejects.toThrow(
      /--only greeting,starter-pack/,
    )
    // Refusing it must not have touched the file on disk.
    expect(readFileSync(limitedResultsPath, 'utf8')).toBe(`${JSON.stringify(legacy, null, 2)}\n`)
  })

  it('accepts --only naming exactly the legacy file\'s own row case ids as the escape hatch, and still refills what is missing', async () => {
    const file: ResultsFile = JSON.parse(readFileSync(limitedResultsPath, 'utf8'))
    const { caseIds, selection, ...legacy } = file
    // A legacy file that wanted a SECOND rep per case: both ids already have
    // rep 1 (so the escape hatch's "ids present in the file's rows" still
    // names both), and rep 2 is exactly what `--resume` has to refill.
    writeFileSync(limitedResultsPath, `${JSON.stringify({ ...legacy, runs: 2 }, null, 2)}\n`)

    await resumeRun(minimalFlags({ only: limitedOnly, resume: limitedResultsPath }), ['--only', limitedOnly.join(',')])

    const resumed: ResultsFile = JSON.parse(readFileSync(limitedResultsPath, 'utf8'))
    expect(resumed.cases).toHaveLength(4)
    const have = new Set(resumed.cases.map(row => `${row.case}#${row.rep}`))
    for (const id of limitedOnly) {
      expect(have.has(`${id}#1`), `${id}#1 should have survived untouched`).toBe(true)
      expect(have.has(`${id}#2`), `${id}#2 should have been refilled`).toBe(true)
    }
  })

  it('reports a case id the file names that no longer exists under cases/, rather than resuming the rest of the corpus in its place', async () => {
    const file: ResultsFile = JSON.parse(readFileSync(limitedResultsPath, 'utf8'))
    const renamed = { ...file, caseIds: [...file.caseIds!, 'a-case-that-was-deleted'], cases: [] }
    writeFileSync(limitedResultsPath, `${JSON.stringify(renamed, null, 2)}\n`)

    await resumeRun(minimalFlags({ resume: limitedResultsPath }), [])

    const resumed: ResultsFile = JSON.parse(readFileSync(limitedResultsPath, 'utf8'))
    // The two real cases were attempted; the ghost id was reported (see the
    // console output) and never substituted with some other corpus case.
    expect(resumed.cases.map(row => row.case).sort()).toEqual([...limitedOnly].sort())
  })
})

describe('run.ts flags', () => {
  it('--only and --tag take one id, or a comma-separated list', () => {
    expect(parseFlags(['--only', 'starter-pack']).only).toEqual(['starter-pack'])
    expect(parseFlags(['--only', 'starter-pack,greeting, web-library-first']).only).toEqual([
      'starter-pack',
      'greeting',
      'web-library-first',
    ])
    expect(parseFlags(['--tag', 'map,org']).tag).toEqual(['map', 'org'])
  })

  it('--max-rounds and --max-tool-calls parse to positive whole numbers', () => {
    expect(parseFlags(['--max-rounds', '4']).maxRounds).toBe(4)
    expect(parseFlags(['--max-tool-calls', '8']).maxToolCalls).toBe(8)
    expect(parseFlags([]).maxRounds).toBeUndefined()
    expect(() => parseFlags(['--max-rounds', '0'])).toThrow(/positive whole number/)
    expect(() => parseFlags(['--max-rounds', 'nope'])).toThrow(/positive whole number/)
  })

  it('loadCases selects every id, or every case under any of several tags', () => {
    const byId = loadCases({ only: ['starter-pack', 'greeting'] })
    expect(byId.map(c => c.id).sort()).toEqual(['greeting', 'starter-pack'])
    const byTag = loadCases({ tag: ['injection', 'phone'] })
    expect(byTag.length).toBeGreaterThan(0)
    expect(byTag.every(c => c.tags.includes('injection') || c.tags.includes('phone'))).toBe(true)
  })
})

describe('estimateTokensPerTurn', () => {
  // A minimal case — the function only reads `.id`.
  const caseWithId = (id: string): EvalCase => ({ id } as unknown as EvalCase)

  let resultsDir: string

  beforeEach(() => {
    resultsDir = mkdtempSync(join(tmpdir(), 'blo-eval-estimate-'))
  })

  afterEach(() => {
    rmSync(resultsDir, { recursive: true, force: true })
  })

  function writeResultsFixture(name: string, body: Partial<ResultsFile>): void {
    const file: ResultsFile = {
      recordedAt: '2026-11-27T00:00:00.000Z',
      provider: 'coop',
      model: 'tinfoil/deepseek-v4-1-flash',
      runs: 3,
      library: { entries: 100, mirrorPresent: true },
      summary: { meanTokensIn: 999, meanTokensOut: 999 } as ResultsFile['summary'],
      cases: [],
      ...body,
    }
    writeFileSync(join(resultsDir, name), JSON.stringify(file))
  }

  const row = (caseId: string, input: number, output: number) => ({
    case: caseId,
    rep: 1,
    tags: [],
    columns: {},
    side: { tokens: { input, output, cacheRead: 0, reasoning: 0 } },
  }) as unknown as ResultsFile['cases'][number]

  it('is a guess, labelled as one, when no prior run for this provider+model exists', () => {
    const estimate = estimateTokensPerTurn('coop', 'tinfoil/deepseek-v4-1-flash', [caseWithId('x')], resultsDir)
    expect(estimate.inputPerTurn).toBe(30_000)
    expect(estimate.source).toContain('a guess')
  })

  it('measures from the prior file, scoped to the cases this run selected', () => {
    writeResultsFixture('2026-11-27-coop-tinfoil-deepseek-v4-1-flash-aaaaaa.json', {
      cases: [row('hard-case-1', 100_000, 4_000), row('hard-case-2', 150_000, 6_000), row('greeting', 200, 20)],
    })
    const estimate = estimateTokensPerTurn(
      'coop',
      'tinfoil/deepseek-v4-1-flash',
      [caseWithId('hard-case-1'), caseWithId('hard-case-2')],
      resultsDir,
    )
    // Mean of the TWO hard cases only — the greeting must not dilute it.
    expect(estimate.inputPerTurn).toBe(125_000)
    expect(estimate.outputPerTurn).toBe(5_000)
    expect(estimate.source).toContain('scoped to this selection')
  })

  it('falls back to the whole prior file when none of the selected ids are in it', () => {
    writeResultsFixture('2026-11-27-coop-tinfoil-deepseek-v4-1-flash-bbbbbb.json', {
      summary: { meanTokensIn: 42_000, meanTokensOut: 3_000 } as ResultsFile['summary'],
      cases: [row('greeting', 200, 20)],
    })
    const estimate = estimateTokensPerTurn('coop', 'tinfoil/deepseek-v4-1-flash', [caseWithId('nowhere-in-the-file')], resultsDir)
    expect(estimate.inputPerTurn).toBe(42_000)
    expect(estimate.outputPerTurn).toBe(3_000)
    expect(estimate.source).toContain('none of them in this selection')
  })

  it('picks the MOST RECENT prior run by recordedAt, not by filename order', () => {
    writeResultsFixture('2026-11-27-coop-tinfoil-deepseek-v4-1-flash-cccccc.json', {
      recordedAt: '2026-11-28T23:00:00.000Z',
      cases: [row('starter-pack', 500_000, 10_000)],
    })
    writeResultsFixture('2026-11-27-coop-tinfoil-deepseek-v4-1-flash-dddddd.json', {
      recordedAt: '2026-11-27T01:00:00.000Z',
      cases: [row('starter-pack', 10_000, 100)],
    })
    const estimate = estimateTokensPerTurn('coop', 'tinfoil/deepseek-v4-1-flash', [caseWithId('starter-pack')], resultsDir)
    expect(estimate.inputPerTurn).toBe(500_000)
    expect(estimate.source).toContain('cccccc')
  })

  it('ignores a results file for a different provider or model', () => {
    writeResultsFixture('2026-11-27-coop-tinfoil-gpt-oss-120b-eeeeee.json', {
      model: 'tinfoil/gpt-oss-120b',
      cases: [row('starter-pack', 999_999, 999)],
    })
    const estimate = estimateTokensPerTurn('coop', 'tinfoil/deepseek-v4-1-flash', [caseWithId('starter-pack')], resultsDir)
    expect(estimate.source).toContain('a guess')
  })
})
