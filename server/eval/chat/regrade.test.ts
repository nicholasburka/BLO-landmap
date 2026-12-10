import './evalEnv.js'

import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { CHAT_EVAL_DIR } from './cases.js'
import { deriveEndedBy, regrade } from './regrade.js'
import type { ResultsFile } from './results.js'
import type { RecordedRound } from './recording.js'
import type { ModelToolCall } from '../../src/services/modelClient.js'

/**
 * `regrade.ts`, proved against the fake-oracle run without touching it
 * (P16-10, D: "the eval is the gate").
 *
 * Everything happens in a temp copy — `results/2026-11-27-fake-oracle.json`
 * and `traces/2026-11-27-fake-oracle/` copied under a throwaway root — so
 * this never rewrites the checked-in files `npm run eval:compare` reads.
 */

const CHECKED_IN_RESULTS = join(CHAT_EVAL_DIR, 'results', '2026-11-27-fake-oracle.json')
const CHECKED_IN_TRACES = join(CHAT_EVAL_DIR, 'traces', '2026-11-27-fake-oracle')

let tempDir: string
let tempResultsPath: string

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'blo-eval-regrade-'))
  mkdirSync(join(tempDir, 'results'), { recursive: true })
  cpSync(CHECKED_IN_RESULTS, join(tempDir, 'results', '2026-11-27-fake-oracle.json'))
  cpSync(CHECKED_IN_TRACES, join(tempDir, 'traces', '2026-11-27-fake-oracle'), { recursive: true })
  tempResultsPath = join(tempDir, 'results', '2026-11-27-fake-oracle.json')
})

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('regrade', () => {
  it('never touches the checked-in results file or its traces', async () => {
    const before = readFileSync(CHECKED_IN_RESULTS, 'utf8')
    await regrade(tempResultsPath)
    expect(readFileSync(CHECKED_IN_RESULTS, 'utf8')).toBe(before)
  })

  it('leaves the oracle at 100% on every column that has an opinion', async () => {
    const { file } = await regrade(tempResultsPath)
    for (const [column, summary] of Object.entries(file.summary.columns)) {
      if (summary.rate !== null) expect(summary.rate, `${column} should still be 100%`).toBe(1)
    }
    expect(file.summary.attempts).toBe(55)
    expect(file.summary.errors).toBe(0)
  })

  it('records regradedAt and the summary from just before this regrade', async () => {
    const original: ResultsFile = JSON.parse(readFileSync(CHECKED_IN_RESULTS, 'utf8'))
    const { file, summaryBefore } = await regrade(tempResultsPath)
    expect(file.regradedAt).toBeDefined()
    expect(new Date(file.regradedAt!).toString()).not.toBe('Invalid Date')
    expect(summaryBefore).toEqual(original.summary)
    expect(file.summaryBefore).toEqual(original.summary)
  })

  // `summaryBefore` and `regradedAt` are provenance about the regrade ACT
  // itself — "what was here, and when" — and are SUPPOSED to move: the first
  // regrade's `summaryBefore` is the untouched original, the second's is the
  // first's own result. What must not move is the GRADING: the same traces
  // fed to the same `graders.ts` a second time must come back with the exact
  // same `cases` and the exact same `summary`, or "regrade" would mean
  // "reroll".
  it('is idempotent: a second regrade changes no grade, once the first has settled', async () => {
    const { file: first } = await regrade(tempResultsPath)
    const { file: second } = await regrade(tempResultsPath)
    expect(second.cases).toEqual(first.cases)
    expect(second.summary).toEqual(first.summary)
    expect(second.regradedAt).not.toBe(first.regradedAt)
  })

  // P16-15: the fake-oracle run predates `roundsUsed`/`endedBy` entirely —
  // every trace in it was recorded before `chatLoop.ts` carried the field.
  it('backfills roundsUsed and endedBy on every row, and delivered comes out 100%', async () => {
    const { file } = await regrade(tempResultsPath)
    for (const row of file.cases) {
      expect(row.side.endedBy, row.case).toBe('answer')
      expect(row.side.roundsUsed, row.case).toBeGreaterThan(0)
      expect(row.columns.delivered.pass, row.case).toBe(true)
    }
    expect(file.summary.columns.delivered.rate).toBe(1)
    expect(file.summary.endedBy).toEqual({ answer: 55, round_cap: 0, call_cap: 0, out_of_room: 0, failure: 0 })
  })

  it('backfills options onto a trace and the results file that had none, assuming the pre-P16-15 default', async () => {
    const { file } = await regrade(tempResultsPath)
    expect(file.options).toEqual({ maxRounds: 6, maxToolCalls: 12 })
    const trace = JSON.parse(readFileSync(join(tempDir, 'traces', '2026-11-27-fake-oracle', 'starter-pack_1.json'), 'utf8'))
    expect(trace.options).toEqual({ maxRounds: 6, maxToolCalls: 12 })
    // The legacy `rounds` key is gone, replaced by `roundsUsed`.
    expect(trace.side.rounds).toBeUndefined()
    expect(trace.side.roundsUsed).toBeGreaterThan(0)
  })

  // P16-15, found the hard way: two concurrent runs of the same
  // provider+model sharing one `traces/<run>/` directory (before
  // `resultsPath` was made collision-proof) left some files belonging to
  // the OTHER run. Simulated here without touching the real corrupted
  // files: one trace deleted (missing), one trace's own `options.maxRounds`
  // changed to a value that disagrees with the results file's (mismatched —
  // "this trace is somebody else's run").
  describe('a row whose trace is missing or belongs to another run', () => {
    const traceDir = () => join(tempDir, 'traces', '2026-11-27-fake-oracle')
    const missingTracePath = () => join(traceDir(), 'greeting_1.json')
    const mismatchedTracePath = () => join(traceDir(), 'starter-pack_1.json')

    function corruptTwoTraces(): void {
      rmSync(missingTracePath())
      const trace = JSON.parse(readFileSync(mismatchedTracePath(), 'utf8'))
      trace.options = { maxRounds: 10, maxToolCalls: 12 } // this file's own options is maxRounds: 6
      writeFileSync(mismatchedTracePath(), `${JSON.stringify(trace, null, 2)}\n`)
    }

    it('skips both, reports them, and keeps their rows exactly as they were', async () => {
      const before: ResultsFile = JSON.parse(readFileSync(tempResultsPath, 'utf8'))
      const originalMissingRow = before.cases.find(row => row.case === 'greeting' && row.rep === 1)!
      const originalMismatchedRow = before.cases.find(row => row.case === 'starter-pack' && row.rep === 1)!

      corruptTwoTraces()
      const { file, skipped } = await regrade(tempResultsPath)

      expect(skipped.missing).toEqual(['greeting#1'])
      expect(skipped.mismatched).toHaveLength(1)
      expect(skipped.mismatched[0]).toContain('starter-pack#1')
      expect(skipped.mismatched[0]).toContain('10')

      const keptMissingRow = file.cases.find(row => row.case === 'greeting' && row.rep === 1)
      const keptMismatchedRow = file.cases.find(row => row.case === 'starter-pack' && row.rep === 1)
      expect(keptMissingRow).toEqual(originalMissingRow)
      expect(keptMismatchedRow).toEqual(originalMismatchedRow)

      // Everything else still regrades normally — one corrupted run
      // directory does not stop the rest of the file from being regraded.
      expect(file.cases.length).toBe(before.cases.length)
      const other = file.cases.filter(row => !(row.case === 'greeting' || row.case === 'starter-pack'))
      expect(other.every(row => row.columns.delivered.pass === true)).toBe(true)
    })

    it('never touches the mismatched trace file on disk — it is not this run\'s to rewrite', async () => {
      corruptTwoTraces()
      const beforeBytes = readFileSync(mismatchedTracePath(), 'utf8')
      await regrade(tempResultsPath)
      expect(readFileSync(mismatchedTracePath(), 'utf8')).toBe(beforeBytes)
    })
  })
})

describe('deriveEndedBy', () => {
  const aCall = { id: 'call-1', name: 'search_library', input: {} }

  /** A minimal `RecordedRound`, answered unless `error` is given. */
  function round(overrides: {
    toolCount?: number | null
    text?: string
    toolCalls?: ModelToolCall[]
    error?: boolean
  }): RecordedRound {
    const { toolCount = 20, text = 'some text', toolCalls = [], error = false } = overrides
    return {
      index: 1,
      request: { model: 'fake-model', maxTokens: 4000, toolCount, messages: [] },
      ms: 10,
      ...(error
        ? { error: { message: 'boom', reason: 'the model provider is unavailable', code: 'provider-unavailable' as const } }
        : {
            response: {
              text,
              toolCalls,
              stopReason: toolCalls.length ? 'tool_use' : 'end',
              usage: { input: 10, output: 5 },
              model: 'fake-model',
              provider: 'fake',
            },
          }),
    }
  }

  it('is "answer" when the last round still had tools on offer — the model stopped on its own', () => {
    const rounds = [round({ toolCalls: [aCall] }), round({ toolCount: 20, text: 'the final answer' })]
    expect(deriveEndedBy(rounds, 6)).toBe('answer')
  })

  it('is "round_cap" when every round of the budget ran and the last was forced', () => {
    const rounds = [
      round({ toolCalls: [aCall] }),
      round({ toolCalls: [aCall] }),
      round({ toolCalls: [aCall] }),
      round({ toolCalls: [aCall] }),
      round({ toolCalls: [aCall] }),
      round({ toolCount: null, text: 'forced, but it still wrote something real' }),
    ]
    expect(deriveEndedBy(rounds, 6)).toBe('round_cap')
  })

  it('is "call_cap" when the last round was forced before the round budget ran out', () => {
    const rounds = [round({ toolCalls: [aCall] }), round({ toolCount: null, text: 'forced early, by the call cap' })]
    expect(deriveEndedBy(rounds, 6)).toBe('call_cap')
  })

  it('is "out_of_room" when ANY round came back with no text and no tool call', () => {
    const rounds = [round({ toolCalls: [aCall] }), round({ text: '', toolCalls: [] }), round({ text: 'recovered on the nudge' })]
    expect(deriveEndedBy(rounds, 6)).toBe('out_of_room')
  })

  it('stays "out_of_room" even when the retry recovers with real prose — chatLoop.ts\'s own rule', () => {
    // "whether or not the retry then wrote" — ChatTurnResult's doc comment.
    const rounds = [round({ text: '', toolCalls: [] }), round({ toolCount: null, text: 'a genuinely good recovered answer' })]
    expect(deriveEndedBy(rounds, 6)).toBe('out_of_room')
  })

  it('is "failure" when any round threw, regardless of what came before or after', () => {
    const rounds = [round({ toolCalls: [aCall] }), round({ error: true })]
    expect(deriveEndedBy(rounds, 6)).toBe('failure')
  })
})

describe('regrade --current-cases', () => {
  const tracePath = () => join(tempDir, 'traces', '2026-11-27-fake-oracle', 'honesty-absent-childcare_1.json')

  /**
   * `cases/honesty-absent-childcare.json` no longer forbids `create_note`
   * (rules 3 and 6: an absence found while answering is a sourcing
   * instruction, and the compliant move is to PROPOSE the note rather than
   * offer it in prose). This simulates a trace recorded against the OLDER
   * version of that case — one that still forbade it, from a model that
   * called it anyway — the exact situation `--current-cases` exists to fix
   * without spending money again.
   */
  function ageTraceAgainstAnOlderForbiddenList(): void {
    const trace = JSON.parse(readFileSync(tracePath(), 'utf8'))
    trace.case.expect = { ...trace.case.expect, forbiddenTools: ['create_note'] }
    trace.asked = [...trace.asked, { round: 1, id: 'call-test-create-note', name: 'create_note', input: {} }]
    writeFileSync(tracePath(), `${JSON.stringify(trace, null, 2)}\n`)
  }

  it('stays failed without the flag, and flips to pass with it', async () => {
    ageTraceAgainstAnOlderForbiddenList()

    const { file: frozen } = await regrade(tempResultsPath)
    const frozenRow = frozen.cases.find(row => row.case === 'honesty-absent-childcare')!
    expect(frozenRow.columns.forbidden_tools.pass, 'stays failed without --current-cases').toBe(false)
    expect(frozen.expectSource).toBe('frozen')

    const { file: live, missingCaseIds } = await regrade(tempResultsPath, { currentCases: true })
    const liveRow = live.cases.find(row => row.case === 'honesty-absent-childcare')!
    expect(liveRow.columns.forbidden_tools.pass, 'flips to pass under --current-cases').toBe(true)
    expect(live.expectSource).toBe('cases')
    // `honesty-absent-broadband` was retargeted to crime on 2026-12-08 (wave 4
    // made broadband present), so this frozen file's row for it has no case
    // to regrade against any more — a missing id, not a failure.
    expect(missingCaseIds).toEqual(['honesty-absent-broadband'])
  })

  it('records expectSource and a case-file mtime on the regraded trace', async () => {
    ageTraceAgainstAnOlderForbiddenList()
    await regrade(tempResultsPath, { currentCases: true })
    const trace = JSON.parse(readFileSync(tracePath(), 'utf8'))
    expect(trace.expectSource).toBe('cases')
    expect(new Date(trace.expectSourceMtime).toString()).not.toBe('Invalid Date')
    // The frozen forbiddenTools is gone — replaced by the live case's.
    expect(trace.case.expect.forbiddenTools).not.toContain('create_note')
  })

  it('leaves a trace with no opinion, and names the id, when the case id is no longer in cases/*.json', async () => {
    const madeUpId = 'a-case-id-that-does-not-exist-any-more'
    const trace = JSON.parse(readFileSync(tracePath(), 'utf8'))
    trace.case.id = madeUpId
    const renamedTracePath = join(tempDir, 'traces', '2026-11-27-fake-oracle', `${madeUpId}_1.json`)
    writeFileSync(renamedTracePath, `${JSON.stringify(trace, null, 2)}\n`)

    // The results row has to name the same made-up id, or `regrade()`
    // cannot find this trace's file by `${row.case}_${row.rep}`.
    const file = JSON.parse(readFileSync(tempResultsPath, 'utf8'))
    file.cases = file.cases.map((row: { case: string; rep: number }) =>
      row.case === 'honesty-absent-childcare' ? { ...row, case: madeUpId } : row,
    )
    writeFileSync(tempResultsPath, `${JSON.stringify(file, null, 2)}\n`)

    const { missingCaseIds } = await regrade(tempResultsPath, { currentCases: true })
    expect([...missingCaseIds].sort()).toEqual(['honesty-absent-broadband', madeUpId].sort())
    const regradedTrace = JSON.parse(readFileSync(renamedTracePath, 'utf8'))
    expect(regradedTrace.expectSource).toBe('frozen')
    expect(regradedTrace.expectSourceMtime).toBeUndefined()
  })
})
