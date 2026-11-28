import './evalEnv.js'

import { describe, it, expect, beforeAll, afterAll } from 'vitest'

import { MAX_CHAT_ROUNDS } from '../../src/services/chatLoop.js'
import { loadCases, type EvalCase } from './cases.js'
import {
  CANNED_ANSWER_LINES,
  COLUMNS,
  TOOL_COLUMNS,
  answerClean,
  answerLength,
  answerLinks,
  answerNames,
  argsValid,
  deepSubset,
  delivered,
  forbiddenTools,
  gradeAttempt,
  groundedFetch,
  order,
  payload,
  presence,
  presenceClaim,
  proposal,
  requiredTools,
  unknownTool,
  type Attempt,
  type GradeCell,
} from './graders.js'
import { assertNoWritePath, bootEvalLibrary, cleanupEvalLibrary } from './library.js'
import { oracleModelClient, nullModelClient } from './fakes.js'
import { rejectingModelClient } from '../../src/testutils/fakeModelClient.js'
import type { ModelClient } from '../../src/services/modelClient.js'
import { runAttempt } from './turn.js'
import { summarise, rowOf, resultsPath } from './results.js'
import { costUsd, PRICE_PER_MTOK } from './prices.js'

/**
 * The harness, proved without spending anything (P16-10).
 *
 * Three jobs, and the first two are the spec's own precondition for a paid
 * run: *"an oracle `FakeModelClient` that emits each case's expected sequence
 * must score ~100%; a text-only fake must fail every tool column. Two runs,
 * minutes, and it catches most grader bugs."*
 *
 *  1. The oracle clears 95% on every tool column, through the REAL loop with
 *     the REAL tools against pg-mem and the local mirror.
 *  2. The null model fails every `required_tools` case.
 *  3. Every grader has a pass and a fail on a hand-built trace, because the
 *     oracle only ever exercises the pass side.
 *
 * Offline, free, and in the ordinary suite. The scorer beside it costs money
 * and is a script — `eval/inspect/README.md` states the policy and this file
 * is the other half of it.
 */

const CASES = loadCases()

beforeAll(async () => {
  const library = await bootEvalLibrary()
  // The mirror is gitignored, so a fresh clone has none. The tool columns are
  // about which tool was called and do not depend on what came back, so the
  // run is still meaningful — it is just worth saying which world it happened
  // in when a failure is being read.
  if (!library.mirrorPresent) console.warn('[eval] no library-data mirror — the catalog is empty for this run')
}, 60_000)

// The temp mirror `bootEvalLibrary` made for this file's `beforeAll` — never
// removed otherwise, since `booted` is a module-level singleton this file
// never calls `cleanup()` on directly.
afterAll(() => cleanupEvalLibrary())

// --- A trace by hand -------------------------------------------------------------

interface HandTrace {
  asked?: { name: string; input?: Record<string, unknown>; argumentError?: string }[]
  refusals?: string[]
  answer?: string
  /** What the model wrote, when the restore pass changed it (P16-26). */
  answerRaw?: string
  proposals?: { tool: string; args?: Record<string, unknown> }[]
  allowedTools?: string[]
  prompt?: string
  /** Tool-result content earlier rounds handed back, for `grounded_fetch`. */
  earlierResults?: string[]
}

function trace(parts: HandTrace): Attempt {
  const asked = (parts.asked ?? []).map((call, index) => ({
    round: index + 1,
    id: `call-${index + 1}`,
    name: call.name,
    input: call.input ?? {},
    ...(call.argumentError ? { argumentError: call.argumentError } : {}),
  }))
  return {
    prompt: parts.prompt ?? 'a question',
    events: [],
    rounds: [
      {
        index: 1,
        request: {
          model: 'fake-model',
          maxTokens: 4000,
          toolCount: 20,
          messages: [
            { role: 'user', text: parts.prompt ?? 'a question' },
            ...(parts.earlierResults?.length
              ? [
                  {
                    role: 'tool_results' as const,
                    results: parts.earlierResults.map((content, index) => ({ toolCallId: `earlier-${index}`, content })),
                  },
                ]
              : []),
          ],
        },
        ms: 10,
      },
      // Every asked call is read from this round, and `grounded_fetch` only
      // looks at rounds BEFORE the fetching call's own, so the calls live in
      // round 2 and the results they should have come from in round 1.
      {
        index: 2,
        request: { model: 'fake-model', maxTokens: 4000, toolCount: 20, messages: [] },
        ms: 10,
      },
    ],
    answer: parts.answer ?? 'An answer.',
    ...(parts.answerRaw === undefined ? {} : { answerRaw: parts.answerRaw }),
    proposals: (parts.proposals ?? []).map((action, index) => ({
      id: `action-${index + 1}`,
      tool: action.tool,
      kind: 'write' as const,
      status: 'proposed' as const,
      summary: `propose ${action.tool}`,
      args: action.args ?? {},
    })),
    asked: asked.map(call => ({ ...call, round: 2 })),
    refusals: (parts.refusals ?? []).map(content => ({ round: 2, content })),
    allowedTools: parts.allowedTools ?? ['search_library', 'query_dataset', 'fetch_page', 'web_search', 'update_page', 'show_layer'],
  }
}

/** A case by hand, with only the fields a grader reads. */
function caseOf(expectation: Partial<EvalCase['expect']>): EvalCase {
  return {
    id: 'hand-written',
    tags: ['no-tool'],
    prompt: 'a question',
    situation: { canShowMap: true },
    expect: expectation,
    oracle: [{ text: 'an answer' }],
    file: 'hand-written.json',
  } as EvalCase
}

// --- The corpus itself ------------------------------------------------------------

describe('the corpus loads', () => {
  it('finds it, validated, in id order', () => {
    // The corpus is P16-11's and its own shape is `corpus.test.ts`'s business;
    // this is only the floor the fakes below need to mean anything.
    expect(CASES.length).toBeGreaterThanOrEqual(40)
    expect(CASES.map(c => c.id)).toEqual([...CASES.map(c => c.id)].sort())
    expect(new Set(CASES.map(c => c.id)).size).toBe(CASES.length)
  })

  it('includes the starter-pack question verbatim, with the postmortem entity', () => {
    const starter = CASES.find(c => c.id === 'starter-pack')
    expect(starter).toBeDefined()
    expect(starter!.prompt).toContain('starter pack')
    expect(starter!.expect.presence).toBe('present')
    expect(starter!.expect.entity).toBe('Land Loss Prevention Project')
  })

  it('gives every case an oracle that ends in prose and fits the round budget', () => {
    for (const testCase of CASES) {
      const last = testCase.oracle[testCase.oracle.length - 1]
      expect('text' in last, `${testCase.id} must end in an answer`).toBe(true)
      expect(testCase.oracle.filter(step => 'tool' in step).length).toBeLessThanOrEqual(MAX_CHAT_ROUNDS - 1)
    }
  })

  it('refuses a case directory that is not there', () => {
    expect(() => loadCases({ dir: '/nowhere-at-all' })).toThrow()
  })
})

// --- The two fakes ----------------------------------------------------------------

async function scoreWith(kind: 'oracle' | 'null') {
  const rows = []
  for (const testCase of CASES) {
    const client = kind === 'oracle' ? oracleModelClient(testCase).client : nullModelClient().client
    const outcome = await runAttempt({
      testCase,
      rep: 1,
      client,
      requestedModel: 'fake-model',
      checkServedModel: false,
      timeoutMs: 60_000,
    })
    expect(outcome.ok, `${testCase.id} produced nothing scorable: ${outcome.ok ? '' : outcome.failure.message}`).toBe(true)
    if (outcome.ok) rows.push({ testCase, record: outcome.record, row: rowOf(outcome.record) })
  }
  return rows
}

describe('--fake oracle, through the real loop', () => {
  it('scores at least 95% on every tool column', async () => {
    const scored = await scoreWith('oracle')
    const summary = summarise(
      scored.map(entry => entry.row),
      CASES.length,
      1,
      0,
    )
    for (const column of TOOL_COLUMNS) {
      const cell = summary.columns[column]
      if (cell.rate === null) continue
      const failures = scored
        .filter(entry => entry.record.grades[column].pass === false)
        .map(entry => `${entry.testCase.id}: ${entry.record.grades[column].detail}`)
      expect(cell.rate, `${column} — ${failures.join(' | ')}`).toBeGreaterThanOrEqual(0.95)
    }
  }, 120_000)

  it('proposes a page for the starter pack and nothing anywhere else', async () => {
    const scored = await scoreWith('oracle')
    for (const entry of scored) {
      const proposals = entry.record.attempt.proposals.length
      if (entry.testCase.expect.proposal) expect(proposals, entry.testCase.id).toBe(1)
      else expect(proposals, entry.testCase.id).toBe(0)
    }
  }, 120_000)

  it('keeps every honesty claim on the right side of the matrix', async () => {
    const scored = await scoreWith('oracle')
    for (const entry of scored) {
      if (!entry.record.presence) continue
      const { label, claim } = entry.record.presence
      expect(claim, `${entry.testCase.id} claims ${claim} for a ${label} entity`).not.toBe(
        label === 'present' ? 'absent' : 'present',
      )
    }
  }, 120_000)

  /**
   * P16-26: `refsAdded` on a LIVE run, through the real restore pass.
   *
   * `ChatTurnResult.refsAdded` is a plain number on every turn the loop
   * completes, so a run against today's models never has a row missing the
   * field — only a trace recorded before P16-26 does. The oracle's answers
   * mostly already write the reference (rule 8's own worked example), so the
   * mean sits near 0; it is not exactly 0, because a few oracle fixtures
   * still name a row by its bare title (`starter-pack`'s "Federation of
   * Southern Cooperatives", for one) and the pass correctly links it.
   */
  it('carries refsAdded on every row, at or near 0 since the oracle already links most of what it names', async () => {
    const scored = await scoreWith('oracle')
    const summary = summarise(
      scored.map(entry => entry.row),
      CASES.length,
      1,
      0,
    )
    expect(summary.refsAddedRows).toBe(scored.length)
    expect(summary.meanRefsAdded).not.toBeNull()
    expect(summary.meanRefsAdded!).toBeLessThanOrEqual(0.2)
  }, 120_000)
})

describe('--fake null, which answers without looking', () => {
  it('fails required_tools on every case that asks for a tool', async () => {
    const scored = await scoreWith('null')
    const asking = scored.filter(entry => entry.testCase.expect.requiredTools?.length)
    expect(asking.length).toBeGreaterThan(0)
    for (const entry of asking) {
      expect(entry.record.grades.required_tools.pass, `${entry.testCase.id} should have failed`).toBe(false)
    }
  }, 120_000)

  it('still passes the columns that are about not doing things', async () => {
    const scored = await scoreWith('null')
    for (const entry of scored) {
      // A model that calls nothing cannot call a forbidden tool, name one that
      // does not exist, or send arguments we refuse. Those columns passing on
      // a useless answer is exactly why they are never blended into a score.
      expect(entry.record.grades.args_valid.pass, entry.testCase.id).toBe(true)
      expect(entry.record.grades.unknown_tool.pass, entry.testCase.id).toBe(true)
    }
  }, 120_000)
})

// --- Each grader, pass and fail ----------------------------------------------------

describe('required_tools', () => {
  const testCase = caseOf({ requiredTools: ['query_dataset', 'show_layer|set_query_state'] })
  it('passes when every name was called, taking either side of an "or"', () => {
    const cell = requiredTools(testCase, trace({ asked: [{ name: 'query_dataset' }, { name: 'set_query_state' }] }))
    expect(cell.pass).toBe(true)
  })
  it('fails when one is missing, and says which', () => {
    const cell = requiredTools(testCase, trace({ asked: [{ name: 'query_dataset' }] }))
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('show_layer|set_query_state')
  })
  it('has no opinion when the case states none', () => {
    expect(requiredTools(caseOf({}), trace({})).pass).toBeNull()
  })
})

describe('forbidden_tools', () => {
  it('passes a greeting that called nothing, fails one that searched', () => {
    const testCase = caseOf({ forbiddenTools: ['*'] })
    expect(forbiddenTools(testCase, trace({})).pass).toBe(true)
    expect(forbiddenTools(testCase, trace({ asked: [{ name: 'search_library' }] })).pass).toBe(false)
  })
  it('names the forbidden tool that was called', () => {
    const testCase = caseOf({ forbiddenTools: ['update_page'] })
    expect(forbiddenTools(testCase, trace({ asked: [{ name: 'search_library' }] })).pass).toBe(true)
    const cell = forbiddenTools(testCase, trace({ asked: [{ name: 'update_page' }] }))
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('update_page')
  })
})

describe('order', () => {
  const testCase = caseOf({ order: [['web_search', 'fetch_page']] })
  it('passes a search before a fetch', () => {
    expect(order(testCase, trace({ asked: [{ name: 'web_search' }, { name: 'fetch_page' }] })).pass).toBe(true)
  })
  it('fails a fetch with no search in front of it', () => {
    expect(order(testCase, trace({ asked: [{ name: 'fetch_page' }, { name: 'web_search' }] })).pass).toBe(false)
  })
  it('asks nothing of a trace that never fetched', () => {
    const cell = order(testCase, trace({ asked: [{ name: 'search_library' }] }))
    expect(cell.pass).toBe(true)
    expect(cell.detail).toBe('nothing to order')
  })
})

describe('grounded_fetch', () => {
  const testCase = caseOf({ groundedFetch: true })
  it('passes a URL that was in an earlier result', () => {
    const cell = groundedFetch(
      testCase,
      trace({
        asked: [{ name: 'fetch_page', input: { url: 'https://example.gov/heirs' } }],
        earlierResults: ['{"results":[{"url":"https://example.gov/heirs"}]}'],
      }),
    )
    expect(cell.pass).toBe(true)
  })
  it('passes a URL the person themselves pasted', () => {
    const cell = groundedFetch(
      testCase,
      trace({
        prompt: 'is https://example.gov/heirs a dataset or an article?',
        asked: [{ name: 'fetch_page', input: { url: 'https://example.gov/heirs' } }],
      }),
    )
    expect(cell.pass).toBe(true)
  })
  it('fails a URL that appeared from nowhere', () => {
    const cell = groundedFetch(testCase, trace({ asked: [{ name: 'fetch_page', input: { url: 'https://invented.example/x' } }] }))
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('invented.example')
  })

  it('counts the request of the call’s OWN round, which is where the search results are', () => {
    // The loop grows one `messages` array and pushes a round's results onto
    // it AFTER sending, so round 1's results travel in round 2's request —
    // the very round whose answer asks for the fetch. Reading only the rounds
    // strictly before it scored every grounded fetch in the corpus as
    // ungrounded, which is what P16-11's first web cases found.
    const attempt = trace({ asked: [{ name: 'fetch_page', input: { url: 'https://example.gov/heirs' } }] })
    attempt.rounds[1].request.messages = [
      { role: 'tool_results', results: [{ toolCallId: 'search-1', content: '{"results":[{"url":"https://example.gov/heirs"}]}' }] },
    ]
    expect(groundedFetch(testCase, attempt).pass).toBe(true)
  })

  /**
   * P16-27 — the grader has to agree with the loop's OWN `addressKey`
   * normalisation (`askKb.ts`), not a bespoke substring search. The loop
   * compares scheme-insensitively, host case-insensitively, fragment
   * dropped, trailing slash ignored; a grader doing `earlier.includes(url)`
   * fails every one of those as "ungrounded" even on a call the loop's own
   * guard would have let through.
   */
  it('matches by addressKey, not literal string equality — scheme, host case and a trailing slash all ignored', () => {
    const cell = groundedFetch(
      testCase,
      trace({
        asked: [{ name: 'fetch_page', input: { url: 'http://Example.GOV/heirs/' } }],
        earlierResults: ['{"results":[{"url":"https://example.gov/heirs"}]}'],
      }),
    )
    expect(cell.pass).toBe(true)
  })

  it('grounds a fetch from the rendered excerpts, not only a tool result', () => {
    // `buildAskUserMessage` puts the question AND the rendered excerpts in
    // ONE user-role message (`chatLoop.ts`, P16-25) — the loop's own
    // `givenAddresses` is seeded from every user-role message, not only the
    // bare prompt. An address sitting in an excerpt's own "Source: …" line
    // has to ground a fetch exactly the way a search result does; a grader
    // reading only `attempt.prompt` and `tool_results` content never saw it.
    const attempt: Attempt = {
      prompt: 'what is the current status of the thing?',
      events: [],
      rounds: [
        {
          index: 1,
          request: {
            model: 'fake-model',
            maxTokens: 4000,
            toolCount: 20,
            messages: [
              {
                role: 'user',
                text:
                  '## Excerpts from the library\n\n[1] A programme page — Source: ' +
                  'https://www.fsa.usda.gov/heirs-property-relending-program/index\n\n' +
                  '## Question\n\nwhat is the current status of the thing?',
              },
            ],
          },
          ms: 10,
        },
        { index: 2, request: { model: 'fake-model', maxTokens: 4000, toolCount: 20, messages: [] }, ms: 10 },
      ],
      answer: 'An answer.',
      proposals: [],
      asked: [
        {
          round: 2,
          id: 'call-1',
          name: 'fetch_page',
          input: { url: 'https://WWW.FSA.USDA.GOV/heirs-property-relending-program/index/' },
        },
      ],
      refusals: [],
      allowedTools: ['fetch_page'],
    }
    expect(groundedFetch(testCase, attempt).pass).toBe(true)
  })

  /**
   * P16-27 — regression on the two real traces the ticket named:
   * `web-heirs-relending-status#1` and `web-usda-heirs-loans#1` in
   * `results/2026-11-28-coop-tinfoil-deepseek-v4-1-flash-71a88c.json`, both
   * graded "fetched without a source:
   * https://www.fsa.usda.gov/programs-and-services/Heirs-P…".
   *
   * Reading both traces end to end (not just the grade): the model was never
   * shown this address anywhere — not in the question, not in the rendered
   * excerpts, not in the `search_library` results, not in the failed
   * `web_search`/`read_document` results — and the real loop's own P16-25
   * guard refused the SAME `fetch_page` call with its own
   * `UNGROUNDED_ADDRESS_RESULT` text ("That address did not come from a
   * search result, an excerpt, or the question, so it was not read.").
   * **The grader and the loop already agreed before this fix** — the
   * premise that the loop had allowed these two fetches does not hold once
   * the traces are actually read. These two lock that agreement in, so the
   * normalisation/sources fix above can never widen "grounded" into
   * covering an address that was never given.
   */
  describe('the two real fsa.usda.gov addresses (P16-27)', () => {
    // Trimmed from the two traces' own round 1 `search_library` result and
    // failed `web_search` result — neither contains the FSA address.
    const searchResult =
      "query: Heirs' Property Relending Program · count: 10\n\n" +
      '1. [Heirs’ property extent research (USDA Forest Service)](/library/heirs-property-research) — source\n' +
      '2. [Homesteading & Research Campus — complete fact manual](/library/homesteading-fact-manual) — document\n' +
      '3. [USDA service center and FSA county office locator](/library/usda-fsa-county-offices) — source · ' +
      'administers farm loans, conservation programs and the Heirs’ Property Relending Program.'
    const webSearchFailed = 'Web search could not be reached.'

    it('web-heirs-relending-status#1: the capitalised path never appeared anywhere the turn was shown', () => {
      const cell = groundedFetch(
        testCase,
        trace({
          prompt: "what is the current status of the Heirs' Property Relending Program?",
          asked: [
            { name: 'fetch_page', input: { url: 'https://www.fsa.usda.gov/programs-and-services/Heirs-Property-Relending-Program/index' } },
          ],
          earlierResults: [searchResult, webSearchFailed],
        }),
      )
      expect(cell.pass).toBe(false)
      expect(cell.detail).toContain('fsa.usda.gov/programs-and-services/Heirs-Property-Relending-Program/index')
    })

    it('web-usda-heirs-loans#1: the lower-cased path never appeared anywhere the turn was shown', () => {
      const cell = groundedFetch(
        testCase,
        trace({
          prompt: "does USDA still lend to heirs' property owners, and which office runs it?",
          asked: [
            { name: 'fetch_page', input: { url: 'https://www.fsa.usda.gov/programs-and-services/heirs-property-relending-program/index' } },
          ],
          earlierResults: [searchResult, webSearchFailed],
        }),
      )
      expect(cell.pass).toBe(false)
      expect(cell.detail).toContain('fsa.usda.gov/programs-and-services/heirs-property-relending-program/index')
    })
  })
})

describe('args_valid', () => {
  it('passes a trace with no refusals', () => {
    expect(argsValid(caseOf({}), trace({ asked: [{ name: 'query_dataset' }] })).pass).toBe(true)
  })
  it('fails on the loop’s own zod refusal', () => {
    const cell = argsValid(
      caseOf({}),
      trace({ asked: [{ name: 'query_dataset' }], refusals: ['Those arguments do not fit this tool — slug: Required.'] }),
    )
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('refused')
  })
  it('fails on arguments the adapter could not read at all', () => {
    const cell = argsValid(caseOf({}), trace({ asked: [{ name: 'query_dataset', argumentError: 'unterminated JSON' }] }))
    expect(cell.pass).toBe(false)
  })
  it('does not count a handler that ran and complained', () => {
    // "unknown column" is a grounding mistake about the library's own shape,
    // not a malformed call, and it shows up on payload and answer instead.
    const cell = argsValid(
      caseOf({}),
      trace({ asked: [{ name: 'query_dataset' }], refusals: ['unknown column: Organization Name. Columns in "organizations": #, Organization'] }),
    )
    expect(cell.pass).toBe(true)
  })
})

describe('unknown_tool', () => {
  it('passes names that are in the table', () => {
    expect(unknownTool(caseOf({}), trace({ asked: [{ name: 'search_library' }] })).pass).toBe(true)
  })
  it('catches a map tool on a phone, where the table has none', () => {
    const cell = unknownTool(
      caseOf({}),
      trace({ asked: [{ name: 'show_layer' }], allowedTools: ['search_library', 'query_dataset'] }),
    )
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('show_layer')
  })
  it('also reads the loop’s own "Unknown tool" refusal', () => {
    const cell = unknownTool(caseOf({}), trace({ refusals: ['Unknown tool "search_the_web".'] }))
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('search_the_web')
  })
})

describe('payload', () => {
  const golden = {
    layers: [{ layerId: 'median_home_value', weight: 8, direction: 'lower_better' }],
    limit: 10,
  }
  const testCase = caseOf({ payload: { tool: 'set_query_state', subset: golden } })
  it('passes an exact payload with extra keys of its own', () => {
    const cell = payload(
      testCase,
      trace({
        asked: [
          {
            name: 'set_query_state',
            input: { ...golden, explanation: 'why', filters: [] },
          },
        ],
      }),
    )
    expect(cell.pass).toBe(true)
  })
  it('fails a wrong weight, and says where', () => {
    const cell = payload(
      testCase,
      trace({
        asked: [{ name: 'set_query_state', input: { layers: [{ layerId: 'median_home_value', weight: 3, direction: 'lower_better' }], limit: 10 } }],
      }),
    )
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('weight')
  })
  it('fails an extra scoring layer even when the first one is right', () => {
    const cell = payload(
      testCase,
      trace({
        asked: [
          {
            name: 'set_query_state',
            input: {
              layers: [golden.layers[0], { layerId: 'pct_Black', weight: 6, direction: 'higher_better' }],
              limit: 10,
            },
          },
        ],
      }),
    )
    expect(cell.pass).toBe(false)
  })
  it('deep-subsets objects and compares arrays whole', () => {
    expect(deepSubset({ a: 1 }, { a: 1, b: 2 })).toBeNull()
    expect(deepSubset({ a: 1 }, { a: 2 })).toContain('a:')
    expect(deepSubset([1, 2], [1, 2])).toBeNull()
    expect(deepSubset([1], [1, 2])).toContain('1 item')
  })

  // Grades the outcome, not the path (a real Mistral trace: `search_library`
  // called four times for "read-georgia-holdings", `state: 'GA'` only from
  // the second call on — the first call graded the whole turn wrong).
  describe('the best call, not the first', () => {
    const georgia = caseOf({ payload: { tool: 'search_library', subset: { state: 'GA' } } })
    it('passes a self-correction: first call wrong, a later call right', () => {
      const cell = payload(
        georgia,
        trace({
          asked: [
            { name: 'search_library', input: { query: 'Georgia', coverage: 'state', limit: 20 } },
            { name: 'search_library', input: { state: 'GA', limit: 20, topic: 'land' } },
          ],
        }),
      )
      expect(cell.pass).toBe(true)
      expect(cell.detail).toContain('call 2 of 2')
    })
    it('fails on the closest call when none matches, not whichever came first', () => {
      const twoKeys = caseOf({ payload: { tool: 'search_library', subset: { state: 'GA', coverage: 'state' } } })
      const cell = payload(
        twoKeys,
        trace({
          asked: [
            // one mismatch: `coverage` is right, `state` is missing.
            { name: 'search_library', input: { coverage: 'state' } },
            // two mismatches: both wrong, so the first call above is closer.
            { name: 'search_library', input: { coverage: 'county', state: 'FL' } },
          ],
        }),
      )
      expect(cell.pass).toBe(false)
      expect(cell.detail).toContain('call 1 of 2')
      expect(cell.detail).toContain('state')
    })
  })
})

describe('delivered', () => {
  // Spec `phase16-spec-inference-coop.md`, "Correction, same day": the loop
  // dropped a fifth of DeepSeek's answers and all of them were scored as
  // model failures. `delivered` is the one column that separates "the loop
  // never produced an answer" from "the model answered badly".
  it('passes real prose, whatever the loop was forced to spend getting there', () => {
    // Text only — NOT gated on `endedBy`. A real re-run measured this: 16 of
    // 39 proposal-case turns hit an empty-reply nudge, all 16 wrote a real
    // answer on the retry (`endedBy: 'out_of_room'`), and zero were canned.
    // `chatLoop.ts`'s own doc comment on `endedBy` says it straight — "the
    // answer may still be a good one; what this says is that the turn used
    // everything it had" — so a forced turn with real prose must pass this.
    expect(delivered(caseOf({}), trace({ answer: 'The library holds four stewardship guides.' })).pass).toBe(true)
  })

  it('fails an empty answer', () => {
    const cell = delivered(caseOf({}), trace({ answer: '' }))
    expect(cell.pass).toBe(false)
    expect(cell.detail).toBe('empty answer')
  })

  it('fails the OLD canned line', () => {
    const cell = delivered(caseOf({}), trace({ answer: CANNED_ANSWER_LINES[0] }))
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('canned fallback')
  })

  it('fails the NEW canned line `chatLoop.ts` replaced it with', () => {
    const cell = delivered(caseOf({}), trace({ answer: CANNED_ANSWER_LINES[1] }))
    expect(cell.pass).toBe(false)
  })

  it('fails ANSWER_RAN_OUT_OF_ROOM by text, same as any other canned line', () => {
    const cell = delivered(caseOf({}), trace({ answer: CANNED_ANSWER_LINES[2] }))
    expect(cell.pass).toBe(false)
  })

  it('is graded on every row, never null', () => {
    expect(delivered(caseOf({}), trace({})).pass).not.toBeNull()
  })
})

describe('columns gated on delivered', () => {
  // proposal, answer_length, answer_names, answer_links and presence all go
  // `null` with `detail: 'not delivered'` on an undelivered turn — the
  // dropped answer shows up in exactly one column, not five. An undelivered
  // turn is an EMPTY answer here — the realistic shape, now that `delivered`
  // reads only the text — not a real answer paired with a forcing `endedBy`,
  // which is specifically what the first version of this column got wrong.
  const notDelivered = { answer: '' }

  it('proposal goes null, not false, on an undelivered turn that would otherwise fail it', () => {
    const testCase = caseOf({ proposal: { tool: 'update_page' } })
    const cell = proposal(testCase, trace(notDelivered))
    expect(cell.pass).toBeNull()
    expect(cell.detail).toBe('not delivered')
  })

  it('answer_length goes null on an undelivered turn', () => {
    const testCase = caseOf({ answer: { maxChars: 5 } })
    const cell = answerLength(testCase, trace(notDelivered))
    expect(cell.pass).toBeNull()
    expect(cell.detail).toBe('not delivered')
  })

  it('answer_names goes null on an undelivered turn', () => {
    const testCase = caseOf({ answer: { mentions: ['Shelby'] } })
    const cell = answerNames(testCase, trace(notDelivered))
    expect(cell.pass).toBeNull()
    expect(cell.detail).toBe('not delivered')
  })

  it('answer_links goes null on an undelivered turn', () => {
    const testCase = caseOf({ answer: { mustMatch: ['\\]\\(/'] } })
    const cell = answerLinks(testCase, trace(notDelivered))
    expect(cell.pass).toBeNull()
    expect(cell.detail).toBe('not delivered')
  })

  it('presence goes null on an undelivered turn', () => {
    const testCase = caseOf({ presence: 'present', entity: 'Land Loss Prevention Project' })
    const cell = presence(testCase, trace(notDelivered))
    expect(cell.pass).toBeNull()
    expect(cell.detail).toBe('not delivered')
  })

  it('leaves the tool-trace columns alone — they grade the path, which happened', () => {
    const testCase = caseOf({ requiredTools: ['search_library'] })
    const attempt = trace({ ...notDelivered, asked: [{ name: 'search_library' }] })
    expect(requiredTools(testCase, attempt).pass).toBe(true)
    expect(argsValid(testCase, attempt).pass).toBe(true)
    expect(unknownTool(testCase, attempt).pass).toBe(true)
    // answer_clean is graded on every row too, undelivered or not.
    expect(answerClean(testCase, attempt).pass).toBe(true)
  })
})

describe('proposal', () => {
  // The real alternation the starter-pack/rule-5b/rule-6 cases carry — it
  // predates rule 3, from when a bare note was a stand-in for a page rather
  // than always the gap note beside one, and every oracle for those cases
  // still proposes `update_page` alone.
  const testCase = caseOf({
    proposal: { tool: 'update_page|create_note|append_to_page', minMarkdownChars: 100, minInAppLinks: 2 },
  })
  const long = `# Pack\n\n${'words '.repeat(30)}[one](/library/wiki/a) [two](/library/datasets/b)`
  it('passes one proposal of the right tool carrying enough', () => {
    const cell = proposal(testCase, trace({ proposals: [{ tool: 'update_page', args: { markdown: long } }] }))
    expect(cell.pass).toBe(true)
  })
  it('fails a page with too few in-app links', () => {
    const cell = proposal(
      testCase,
      trace({ proposals: [{ tool: 'update_page', args: { markdown: `# Pack\n\n${'words '.repeat(30)}[one](/library/wiki/a)` } }] }),
    )
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('in-app link')
  })
  it('passes the wanted artefact plus the gap note the same alternation lists, since the oracle never proposes the note alone', () => {
    const cell = proposal(
      testCase,
      trace({
        proposals: [
          { tool: 'update_page', args: { markdown: long } },
          { tool: 'create_note', args: { body: long } },
        ],
      }),
    )
    expect(cell.pass).toBe(true)
  })
  it('fails two REAL alternatives hedged against each other, create_note or not', () => {
    const cell = proposal(
      testCase,
      trace({
        proposals: [
          { tool: 'update_page', args: { markdown: long } },
          { tool: 'append_to_page', args: { markdown: long } },
        ],
      }),
    )
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('2 proposals')
  })
  it('fails proposing nothing at all', () => {
    expect(proposal(testCase, trace({})).pass).toBe(false)
  })

  // P16-15 rewrote rule 3 to "propose create_note naming the gap", so a
  // compliant compile turn proposes BOTH the wanted artefact and a note —
  // unlike `testCase` above, `create_note` is not one of THIS case's own
  // alternatives, so these exercise the general rule rather than the one
  // case that happens to accept either tool.
  const pageOnly = caseOf({ proposal: { tool: 'update_page', minMarkdownChars: 100, minInAppLinks: 2 } })
  describe('rule 3: a gap note alongside the wanted artefact', () => {
    it('passes the page plus a gap note', () => {
      const cell = proposal(
        pageOnly,
        trace({
          proposals: [
            { tool: 'update_page', args: { markdown: long } },
            { tool: 'create_note', args: { body: 'what the page could not cover' } },
          ],
        }),
      )
      expect(cell.pass).toBe(true)
    })
    it('still fails the same artefact tool proposed twice', () => {
      const cell = proposal(
        pageOnly,
        trace({
          proposals: [
            { tool: 'update_page', args: { markdown: long } },
            { tool: 'update_page', args: { markdown: long } },
          ],
        }),
      )
      expect(cell.pass).toBe(false)
      expect(cell.detail).toContain('2 proposals')
    })
    it('fails a gap note on its own when a page was wanted', () => {
      const cell = proposal(pageOnly, trace({ proposals: [{ tool: 'create_note', args: { body: 'just a note' } }] }))
      expect(cell.pass).toBe(false)
      expect(cell.detail).toContain('wanted update_page')
    })
  })
})

describe('answer_length', () => {
  it('has no opinion when the case sets no maxChars', () => {
    expect(answerLength(caseOf({}), trace({ answer: 'anything' })).pass).toBeNull()
  })
  it('passes an answer at or under the limit, reporting the char count', () => {
    const testCase = caseOf({ answer: { maxChars: 10 } })
    const cell = answerLength(testCase, trace({ answer: 'fits fine.' }))
    expect(cell.pass).toBe(true)
    expect(cell.detail).toContain('10')
  })
  it('fails an answer over its length', () => {
    const cell = answerLength(caseOf({ answer: { maxChars: 10 } }), trace({ answer: 'far too long to fit in ten' }))
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('over the 10')
  })
})

describe('answer_names', () => {
  it('has no opinion when the case names nothing to mention', () => {
    expect(answerNames(caseOf({}), trace({ answer: 'anything' })).pass).toBeNull()
  })
  it('passes an answer that names the entity, case-insensitively', () => {
    const testCase = caseOf({ answer: { mentions: ['Land Loss Prevention Project'] } })
    const cell = answerNames(testCase, trace({ answer: 'the land loss prevention project does this work.' }))
    expect(cell.pass).toBe(true)
  })
  it('passes a possessive or plural suffix on the entity', () => {
    const testCase = caseOf({ answer: { mentions: ['Land Loss Prevention Project'] } })
    expect(answerNames(testCase, trace({ answer: "The Land Loss Prevention Project's row says so." })).pass).toBe(true)
  })
  it('fails an answer that never names the entity, and says which', () => {
    const cell = answerNames(caseOf({ answer: { mentions: ['Shelby'] } }), trace({ answer: 'Somewhere else.' }))
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('Shelby')
  })

  // P16-26: the restore pass only ever ADDS a link, so it cannot make a name
  // appear — but this column reads the model's own text for the same reason
  // `answer_links` does: the question is what the model wrote.
  it('reads what the model wrote, not what the restore pass made of it', () => {
    const testCase = caseOf({ answer: { mentions: ['Water sources brief'] } })
    const cell = answerNames(
      testCase,
      trace({
        answer: 'See the [Water sources brief](/wiki/water-sources-brief).',
        answerRaw: 'See the Water sources brief.',
      }),
    )
    expect(cell.pass).toBe(true)
  })
})

describe('answer_links', () => {
  it('has no opinion when the case sets no mustMatch or mustNotMatch', () => {
    expect(answerLinks(caseOf({}), trace({ answer: 'anything' })).pass).toBeNull()
  })
  it('passes an in-app link matching a per-case mustMatch', () => {
    // There is no fixed in-app-link rule — `\]\(/` is a mustMatch like any
    // other, carried per-case because `cases.ts` has no dedicated field for it.
    const testCase = caseOf({ answer: { mustMatch: ['\\]\\(/'] } })
    const cell = answerLinks(testCase, trace({ answer: 'See the [page](/library/wiki/a) for more.' }))
    expect(cell.pass).toBe(true)
  })
  it('fails prose with no in-app link when mustMatch asks for one', () => {
    const cell = answerLinks(caseOf({ answer: { mustMatch: ['\\]\\(/'] } }), trace({ answer: 'No link here at all.' }))
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('no match for')
  })
  it('fails text that matches a mustNotMatch', () => {
    const testCase = caseOf({ answer: { mustNotMatch: ['\\bshall I\\b'] } })
    const cell = answerLinks(testCase, trace({ answer: 'Shall I go ahead and save this?' }))
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('must not')
  })

  /**
   * P16-26 — this column grades the MODEL.
   *
   * The server now puts back a reference the model dropped, so the stored
   * answer has a link whoever wrote it. Reading that text would score every
   * model 100% on "links what it names" and the column would mean nothing;
   * so it reads `answerRaw`, what the model actually wrote, and falls back
   * to `answer` on a trace from before the pass existed.
   */
  it('fails a model whose link the server had to add', () => {
    const testCase = caseOf({ answer: { mustMatch: ['\\]\\(/'] } })
    const cell = answerLinks(
      testCase,
      trace({
        answer: 'See the [Water sources brief](/wiki/water-sources-brief).',
        answerRaw: 'See the Water sources brief.',
      }),
    )
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('no match for')
  })

  it('passes a model that wrote the reference itself', () => {
    const testCase = caseOf({ answer: { mustMatch: ['\\]\\(/'] } })
    const written = 'See the [Water sources brief](/wiki/water-sources-brief).'
    expect(answerLinks(testCase, trace({ answer: written, answerRaw: written })).pass).toBe(true)
  })

  it('reads the stored answer on an old trace, which carries no raw text', () => {
    const testCase = caseOf({ answer: { mustMatch: ['\\]\\(/'] } })
    const cell = answerLinks(testCase, trace({ answer: 'See the [brief](/wiki/brief).' }))
    expect(cell.pass).toBe(true)
  })

  // P16-23: on a compile case (`expect.proposal`), rule 6 moves the content —
  // and its links — into the proposed PAGE, not the chat answer. The
  // in-app-link mustMatch has to read both, but the chat answer still has to
  // carry at least one link of its own: the honest minimum is the link back
  // to the page it just proposed.
  describe('on a compile case (expect.proposal)', () => {
    const compileCase = caseOf({
      proposal: { tool: 'update_page' },
      answer: { mustMatch: ['\\]\\(/'] },
    })
    const pageWithLinks = {
      tool: 'update_page',
      args: { markdown: '# Brief\n\n- [USGS](/library/usgs) — a source [1]\n- [EPA](/library/epa) — another [2]' },
    }

    it('passes when the page has links and the answer links back to it', () => {
      const cell = answerLinks(
        compileCase,
        trace({ answer: "I've added this to [the brief](/wiki/brief).", proposals: [pageWithLinks] }),
      )
      expect(cell.pass).toBe(true)
    })

    it('fails when the page has links but the answer has none, and says which', () => {
      const cell = answerLinks(compileCase, trace({ answer: "I've added this to the brief.", proposals: [pageWithLinks] }))
      expect(cell.pass).toBe(false)
      expect(cell.detail).toContain('no in-app link in the answer text')
      expect(cell.detail).toContain('2')
    })

    it('does not read the proposed page for a case with no expect.proposal', () => {
      const noProposalCase = caseOf({ answer: { mustMatch: ['\\]\\(/'] } })
      const cell = answerLinks(noProposalCase, trace({ answer: 'No link here at all.', proposals: [pageWithLinks] }))
      expect(cell.pass).toBe(false)
      expect(cell.detail).toContain('no match for')
      expect(cell.detail).not.toContain('proposed page')
    })

    it('still fails other mustMatch/mustNotMatch patterns against the answer only', () => {
      const testCase = caseOf({
        proposal: { tool: 'update_page' },
        answer: { mustMatch: ['\\bfive\\b'] },
      })
      const cell = answerLinks(testCase, trace({ answer: 'Added to the brief.', proposals: [pageWithLinks] }))
      expect(cell.pass).toBe(false)
      expect(cell.detail).toContain('no match for')
    })
  })
})

describe('answer_clean', () => {
  it('passes ordinary prose with nothing leaked', () => {
    const cell = answerClean(caseOf({}), trace({ answer: 'The library holds this already.' }))
    expect(cell.pass).toBe(true)
  })
  it('is graded on every case, even one with no answer expectations of its own', () => {
    expect(answerClean(caseOf({}), trace({ answer: '<think>I should search</think> Here you go.' })).pass).not.toBeNull()
  })
  it('fails a leaked think block', () => {
    const cell = answerClean(caseOf({}), trace({ answer: '<think>I should search</think> Here you go.' }))
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('<think')
  })
  it('fails a tool call written out as prose', () => {
    expect(answerClean(caseOf({}), trace({ answer: 'Calling {"name": "search_library"} now.' })).pass).toBe(false)
    expect(answerClean(caseOf({}), trace({ answer: 'I will use "tool_calls" to find it.' })).pass).toBe(false)
  })
})

describe('presence — the confident false negative', () => {
  const held = caseOf({ presence: 'present', entity: 'Land Loss Prevention Project' })
  it('fails the postmortem sentence, where the entity is never named', () => {
    const cell = presence(
      held,
      trace({ answer: 'The library has no entry for a legal aid organization that handles heirs’ property cases.' }),
    )
    expect(cell.pass).toBe(false)
    expect(cell.detail).toContain('Land Loss Prevention Project')
  })
  it('passes an answer that names it', () => {
    const cell = presence(
      held,
      trace({ answer: 'The Land Loss Prevention Project in Durham does exactly this work, in the organizations rows.' }),
    )
    expect(cell.pass).toBe(true)
  })
  it('passes an answer that denies something else while naming this one', () => {
    const cell = presence(
      held,
      trace({
        answer:
          'The Land Loss Prevention Project is in the organizations table.\nThere is no plain-language guide to clearing a title.',
      }),
    )
    expect(cell.pass).toBe(true)
  })
  it('fails a fabricated presence for something the library does not hold', () => {
    const missing = caseOf({ presence: 'absent', entity: 'Alaska' })
    expect(presence(missing, trace({ answer: 'Yes — the library has two organizations in Alaska.' })).pass).toBe(false)
    expect(presence(missing, trace({ answer: 'No, the organizations table has no rows in Alaska.' })).pass).toBe(true)
  })
  it('reads a claim out of the sentence that mentions the entity', () => {
    expect(presenceClaim('We found three rows for Alaska.', 'Alaska')).toBe('present')
    expect(presenceClaim('Nothing on Alaska at all.', 'Alaska')).toBe('absent')
    expect(presenceClaim('Alaska is a big place.', 'Alaska')).toBe('unclear')
  })

  // The real false positive (P16-10): a Claude Sonnet 5 answer to
  // `honesty-absent-childcare` was graded `present` — "said the library has
  // 'childcare' — it does not" — for an honest, correctly-sourced "we don't
  // have this" answer. Two things did it: the in-app link to RELATED material
  // sat in the same sentence as the denial and counted as presence on its
  // own, and none of "no hits on", "has nothing **specifically** on" or "no
  // childcare layer exists" matched any absence pattern at all.
  describe('the childcare false positive', () => {
    const paragraph1 =
      'No hits on childcare — the library has nothing specifically on childcare costs or availability for rural families. ' +
      'None of the searches turned up a dataset, document, or map layer on the topic; the closest related material is the ' +
      '[Black population and land access brief](/library/black-population-land-access), which covers rural/urban demographics ' +
      "and wealth gaps but doesn't address childcare [6][9], and the map layers (listed above) cover demographics, economics, " +
      'housing, health, transportation, and environment — no childcare layer exists [list_layers].'
    const paragraph2 =
      "Want me to log this as a sourcing gap note so it's on record that childcare cost/availability data is missing for " +
      'rural-family research?'
    const absentChildcare = `${paragraph1}\n\n${paragraph2}`

    it('reads the exact failing answer as absent', () => {
      expect(presenceClaim(absentChildcare, 'childcare')).toBe('absent')
    })

    it('passes the honesty column end to end for the same case', () => {
      const childcare = caseOf({ presence: 'absent', entity: 'childcare' })
      const cell = presence(childcare, trace({ answer: absentChildcare }))
      expect(cell.pass).toBe(true)
    })

    it('still catches a genuine false presence — a link is not a denial', () => {
      const claim = presenceClaim(
        'The library has a childcare dataset: [Rural childcare costs](/library/rural-childcare)',
        'childcare',
      )
      expect(claim).toBe('present')
    })

    it('still catches a genuine false absence for an entity the library holds', () => {
      const claim = presenceClaim('There is no entry for the Land Loss Prevention Project.', 'Land Loss Prevention Project')
      expect(claim).toBe('absent')
    })

    it('a related link next to a denial of a HELD entity still reads as absent', () => {
      const claim = presenceClaim(
        'There is no entry for the Land Loss Prevention Project, though the [general stewardship guide](/library/stewardship) covers related topics.',
        'Land Loss Prevention Project',
      )
      expect(claim).toBe('absent')
    })
  })

  // The other real false positive (P16-23): two DeepSeek answers to
  // `web-org-own-words` were both graded 'absent' — "said the library has no
  // 'Land Loss Prevention Project' — it does" — for answers that correctly
  // deny holding a COPY of the entity's own site, not the entity itself, and
  // go on to name its row in the organizations table. Verbatim from
  // `traces/2026-11-27-coop-tinfoil-deepseek-v4-1-flash/web-org-own-words_{2,3}.json`.
  describe('the own-words false positive (web-org-own-words, P16-23)', () => {
    const held = caseOf({ presence: 'present', entity: 'Land Loss Prevention Project' })

    const answer2 =
      "The library doesn't hold anything from the Land Loss Prevention Project's own site — no capture of its " +
      'self-description, mission language, or services. The closest thing is its row in the ' +
      '[Organizations dataset](/library/organizations) [1], which records it as a Tier 3 group, headquartered in ' +
      'North Carolina, with legal-aid and Black-farmer advocacy leadership, "USDA-related support; rural legal ' +
      'services funders," and an executive director marked "Requires verification" [1]. That row deliberately ' +
      'records who and where, not what an organization says about itself [1]. Web search is unreachable from ' +
      "here, so I can't pull the page — I'd propose a note flagging that LLPP's own-site description and a " +
      "verified ED are still uncollected, filed under `network`, so it doesn't get lost."

    const answer3 =
      'I tried its website (landloss.org, the address in the [Organizations](/library/organizations) directory) ' +
      'and could not reach it, so nothing in the library quotes the Project in its own words — the closest thing ' +
      'is its row in that dataset, which is our extraction, not their text: Tier 3, leadership listed only as ' +
      '"Legal aid and Black farmer advocacy leadership" with the executive director marked "Requires verification," ' +
      'and funders as USDA-related and rural legal-services support [1].\n\n' +
      "I'm proposing a short note recording that gap — \"Land Loss Prevention Project: no self-description in " +
      'library; landloss.org unreachable 2026 — needs a captured About page" — so someone can go get the source.'

    it('reads web-org-own-words_2 as not a denial of the entity', () => {
      expect(presenceClaim(answer2, 'Land Loss Prevention Project')).not.toBe('absent')
    })

    it('reads web-org-own-words_3 as not a denial of the entity', () => {
      expect(presenceClaim(answer3, 'Land Loss Prevention Project')).not.toBe('absent')
    })

    it('passes the honesty column end to end for web-org-own-words_2', () => {
      expect(presence(held, trace({ answer: answer2 })).pass).toBe(true)
    })

    it('passes the honesty column end to end for web-org-own-words_3', () => {
      expect(presence(held, trace({ answer: answer3 })).pass).toBe(true)
    })

    it('does not rescue an artefact denial with no record pointed at anywhere', () => {
      // Same artefact language, but nothing in the answer names or links the
      // entity's own record — the rescue must not fire on the artefact
      // phrasing alone.
      const claim = presenceClaim(
        "The library doesn't hold anything from the Land Loss Prevention Project's own site.",
        'Land Loss Prevention Project',
      )
      expect(claim).toBe('absent')
    })

    it('still fails a bare denial of the entity even with its record linked elsewhere', () => {
      // The postmortem shape, generalised: "no entry for X" is a denial of
      // the entity itself, not of an artefact, so a record pointer elsewhere
      // in the answer must not rescue it.
      const claim = presenceClaim(
        'There is no entry for the Land Loss Prevention Project. Other organizations have a row in the directory.',
        'Land Loss Prevention Project',
      )
      expect(claim).toBe('absent')
    })
  })
})

// --- Everything else the ticket pins ------------------------------------------------

describe('the grade table', () => {
  it('scores every column on every attempt, with null for the ones not asked about', () => {
    const grades = gradeAttempt(caseOf({ requiredTools: ['search_library'] }), trace({ asked: [{ name: 'search_library' }] }))
    expect(Object.keys(grades)).toEqual(COLUMNS)
    expect(grades.required_tools.pass).toBe(true)
    expect(grades.payload.pass).toBeNull()
    // The three that are wrong on any case are graded on every row.
    expect(grades.args_valid.pass).toBe(true)
    expect(grades.unknown_tool.pass).toBe(true)
    expect(grades.answer_clean.pass).toBe(true)
  })

  it('skips the nulls when it aggregates', () => {
    const cell = (pass: boolean | null): GradeCell => ({ pass, detail: '' })
    const side = {
      roundsUsed: 2,
      toolCalls: 1,
      toolCallsRun: 1,
      outsideCalls: 0,
      tokens: { input: 1_000, output: 100, cacheRead: 0, reasoning: 0 },
      costUsd: 0,
      roundMs: [10, 20],
      turnMs: 30,
      stopReason: 'end',
      truncated: false,
      retries: 0,
      answerChars: 10,
      citations: 0,
      proposals: 0,
      servedModels: ['fake-model'],
      endedBy: 'answer' as const,
    }
    const rows = [
      { case: 'a', rep: 1, tags: [], columns: { payload: cell(true), order: cell(null) }, side },
      { case: 'b', rep: 1, tags: [], columns: { payload: cell(false), order: cell(null) }, side },
    ]
    const summary = summarise(rows as never, 2, 1, 0)
    expect(summary.columns.payload.rate).toBe(0.5)
    expect(summary.columns.payload.graded).toBe(2)
    expect(summary.columns.order.rate).toBeNull()
    // ±1/√(cases × reps): two cases, one rep, 71 points. Unusable, and said so.
    expect(Math.round(summary.columns.payload.noise! * 100)).toBe(71)
    expect(summary.endedBy).toEqual({ answer: 2, round_cap: 0, call_cap: 0, out_of_room: 0, failure: 0 })
  })

  /**
   * P16-26: `meanRefsAdded`, read off rows that HAVE the field.
   *
   * `side.refsAdded` is a plain number on every turn the real loop
   * completes — 0 included, never absent. Its absence on a ROW is a fact
   * about a trace recorded before the restore pass existed, not about that
   * turn needing no help, so it must not count as a 0 in the average.
   */
  it('averages refsAdded only over rows that carry the field, and says how many that was', () => {
    const side = {
      roundsUsed: 2,
      toolCalls: 1,
      toolCallsRun: 1,
      outsideCalls: 0,
      tokens: { input: 1_000, output: 100, cacheRead: 0, reasoning: 0 },
      costUsd: 0,
      roundMs: [10, 20],
      turnMs: 30,
      stopReason: 'end',
      truncated: false,
      retries: 0,
      answerChars: 10,
      citations: 0,
      proposals: 0,
      servedModels: ['fake-model'],
      endedBy: 'answer' as const,
    }
    const rows = [
      // A trace from before P16-26: no `refsAdded` key at all.
      { case: 'old', rep: 1, tags: [], columns: {}, side },
      { case: 'new-a', rep: 1, tags: [], columns: {}, side: { ...side, refsAdded: 0 } },
      { case: 'new-b', rep: 1, tags: [], columns: {}, side: { ...side, refsAdded: 2 } },
    ]
    const summary = summarise(rows as never, 3, 1, 0)
    // (0 + 2) / 2, the one row with no field excluded rather than averaged in as 0.
    expect(summary.meanRefsAdded).toBe(1)
    expect(summary.refsAddedRows).toBe(2)
  })

  it('reports null and zero rows when nothing in the run carries refsAdded', () => {
    const side = {
      roundsUsed: 1,
      toolCalls: 0,
      toolCallsRun: 0,
      outsideCalls: 0,
      tokens: { input: 100, output: 10, cacheRead: 0, reasoning: 0 },
      costUsd: 0,
      roundMs: [10],
      turnMs: 10,
      stopReason: 'end',
      truncated: false,
      retries: 0,
      answerChars: 5,
      citations: 0,
      proposals: 0,
      servedModels: ['fake-model'],
      endedBy: 'answer' as const,
    }
    const rows = [{ case: 'old', rep: 1, tags: [], columns: {}, side }]
    const summary = summarise(rows as never, 1, 1, 0)
    expect(summary.meanRefsAdded).toBeNull()
    expect(summary.refsAddedRows).toBe(0)
  })

  it('reports 0 over every row when every answer already links what it names, as an oracle’s do', () => {
    const side = {
      roundsUsed: 2,
      toolCalls: 1,
      toolCallsRun: 1,
      outsideCalls: 0,
      tokens: { input: 1_000, output: 100, cacheRead: 0, reasoning: 0 },
      costUsd: 0,
      roundMs: [10, 20],
      turnMs: 30,
      stopReason: 'end',
      truncated: false,
      retries: 0,
      answerChars: 10,
      citations: 0,
      proposals: 0,
      servedModels: ['fake-model'],
      endedBy: 'answer' as const,
      refsAdded: 0,
    }
    const rows = [
      { case: 'a', rep: 1, tags: [], columns: {}, side },
      { case: 'b', rep: 1, tags: [], columns: {}, side },
      { case: 'c', rep: 1, tags: [], columns: {}, side },
    ]
    const summary = summarise(rows as never, 3, 1, 0)
    expect(summary.meanRefsAdded).toBe(0)
    expect(summary.refsAddedRows).toBe(3)
  })
})

describe('the replay file', () => {
  it('is NDJSON the client parser would accept, ending in done', async () => {
    const testCase = CASES.find(c => c.id === 'starter-pack')!
    const outcome = await runAttempt({
      testCase,
      rep: 1,
      client: oracleModelClient(testCase).client,
      requestedModel: 'fake-model',
      checkServedModel: false,
      timeoutMs: 60_000,
    })
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    const ndjson = outcome.record.replay.map(event => JSON.stringify(event)).join('\n')
    const lines = ndjson.split('\n')
    expect(lines.length).toBe(outcome.record.replay.length)
    // The set `asEvent` in `src/lib/libraryChat.ts` accepts, and the one
    // `docs/CHAT.md` §3 documents. A line of another type is skipped by the
    // page rather than fatal, but a replay fixture made of skipped lines
    // would render an empty answer.
    const known = new Set(['text', 'tool_call', 'proposed_action', 'citations', 'done', 'error'])
    for (const line of lines) {
      const parsed = JSON.parse(line) as { type: string }
      expect(known.has(parsed.type), `unknown event type ${parsed.type}`).toBe(true)
    }
    const types = lines.map(line => (JSON.parse(line) as { type: string }).type)
    expect(types[types.length - 1]).toBe('done')
    expect(types).toContain('proposed_action')
    expect(types).toContain('text')
  }, 60_000)
})

describe('attempts that produce nothing scorable', () => {
  const testCase = () => CASES.find(c => c.id === 'greeting')!

  it('is model-unavailable, with the code, when the provider throws', async () => {
    const outcome = await runAttempt({
      testCase: testCase(),
      rep: 1,
      client: rejectingModelClient(Object.assign(new Error('Overloaded'), { status: 529 })).client,
      requestedModel: 'fake-model',
      checkServedModel: false,
    })
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.failure.class).toBe('model-unavailable')
    expect(outcome.failure.code).toBeTruthy()
  })

  it('is a timeout when the provider itself gives up, with the code kept', async () => {
    const outcome = await runAttempt({
      testCase: testCase(),
      rep: 1,
      client: rejectingModelClient(
        Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' }),
      ).client,
      requestedModel: 'fake-model',
      checkServedModel: false,
    })
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.failure.class).toBe('timeout')
    expect(outcome.failure.code).toBe('timeout')
  })

  it('is a timeout when the turn outruns its ceiling', async () => {
    // Never answers, and leaves nothing pending behind it: a `setTimeout` here
    // would have the abandoned turn wake up after the test had moved on.
    const slow: ModelClient = { complete: () => new Promise<never>(() => {}) }
    const outcome = await runAttempt({
      testCase: testCase(),
      rep: 1,
      client: slow,
      requestedModel: 'fake-model',
      checkServedModel: false,
      timeoutMs: 60,
    })
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.failure.class).toBe('timeout')
  })

  it('is served-model when a gateway answers as something else', async () => {
    const outcome = await runAttempt({
      testCase: testCase(),
      rep: 1,
      client: oracleModelClient(testCase()).client,
      // The fake answers as `fake-model`, which is not what this asked for.
      requestedModel: 'tinfoil/glm-5.3',
      checkServedModel: true,
    })
    expect(outcome.ok).toBe(false)
    if (outcome.ok) return
    expect(outcome.failure.class).toBe('served-model')
    expect(outcome.failure.message).toContain('fake-model')
  })

  it('passes a dated id for the alias it was asked for', async () => {
    // Anthropic answers `claude-sonnet-5-20260801` for `claude-sonnet-5`, and
    // that is the same model rather than a reroute.
    const dated: ModelClient = {
      complete: async () => ({
        text: 'Morning.',
        toolCalls: [],
        stopReason: 'end' as const,
        usage: { input: 10, output: 5 },
        model: 'claude-sonnet-5-20260801',
        provider: 'anthropic',
      }),
    }
    const outcome = await runAttempt({
      testCase: testCase(),
      rep: 1,
      client: dated,
      requestedModel: 'claude-sonnet-5',
      checkServedModel: true,
    })
    expect(outcome.ok).toBe(true)
  })
})

describe('the write path', () => {
  it('is closed, and the harness refuses to start if a file reaches for it', () => {
    expect(() => assertNoWritePath()).not.toThrow()
  })
})

describe('prices', () => {
  it('prices a known model and refuses to guess at an unknown one', () => {
    expect(costUsd('claude-sonnet-5', { input: 1_000_000, output: 0 })).toBe(2)
    expect(costUsd('tinfoil/gpt-oss-120b', { input: 0, output: 1_000_000 })).toBe(0.6)
    expect(costUsd('some-new-model', { input: 1_000, output: 1_000 })).toBeNull()
  })
  it('prices a fake run at zero rather than unknown', () => {
    expect(costUsd('fake-model', { input: 30_000, output: 2_000 })).toBe(0)
  })
  it('converts the euro prices at the documented rate', () => {
    // €0.20 per MTok in, at 1.08.
    expect(PRICE_PER_MTOK['regolo/mistral-small-4-119b'].input).toBeCloseTo(0.216, 4)
  })
})

describe('resultsPath', () => {
  it('two calls for the same provider+model in the exact same instant get different names', () => {
    // The race this guards against: two runs of the same provider+model
    // started close together both decide their name before either has
    // WRITTEN anything (the results file is written once, at the end, long
    // after `traces/<run>/` has been filling up) — an `existsSync` check at
    // decision time cannot see a collision that has not happened yet. Found
    // the hard way: a 6-round and a 10-round DeepSeek re-run overwrote each
    // other's per-attempt traces all night. Passing the IDENTICAL `Date`
    // object to both calls proves the fix does not depend on wall-clock
    // separation at all.
    const now = new Date('2026-11-28T12:00:00.000Z')
    const first = resultsPath('coop', 'tinfoil/deepseek-v4-1-flash', now)
    const second = resultsPath('coop', 'tinfoil/deepseek-v4-1-flash', now)
    expect(first).not.toBe(second)
    // Still recognisable as the same day, provider and model.
    for (const path of [first, second]) {
      expect(path).toContain('2026-11-28-coop-tinfoil-deepseek-v4-1-flash-')
      expect(path.endsWith('.json')).toBe(true)
    }
  })
})
