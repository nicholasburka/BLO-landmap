// This file now reaches into `src/` for a value (the two canned-answer
// constants below), not only for types, so it has to be first in its own
// import list — see `evalEnv.ts`'s doc comment. Harmless for every caller
// that already imports it earlier of their own accord; load-bearing for
// `results.ts`/`compare.ts`, which import `graders.js` before `cases.js`.
import './evalEnv.js'

import { ANSWER_NOT_WRITTEN, ANSWER_RAN_OUT_OF_ROOM, type ChatEvent, type ChatTurnResult } from '../../src/services/chatLoop.js'
import { addressKey, GivenAddresses } from '../../src/services/askKb.js'
import type { ChatToolCall } from '../../src/services/libraryChat.js'
import type { EvalCase } from './cases.js'
import type { RecordedRound } from './recording.js'

/** The loop's own verdict on how a turn ended (`chatLoop.ts`, P16-15) — a type
 *  alias rather than a second copy, so this file and the loop can never drift
 *  on the five names. */
export type EndedBy = ChatTurnResult['endedBy']

/**
 * One function per column, each reading the trace and nothing else (P16-10).
 *
 * Three rules hold the file together.
 *
 * 1. **A column is never blended into a score.** "DeepSeek reaches the
 *    organizations table but never links what it names" is the useful
 *    sentence, and an average of the two hides it.
 * 2. **A grader reads what the model ASKED FOR, not only what ran.** A tool
 *    name that does not exist and a call whose arguments were refused never
 *    reach `result.toolCalls`, and those are exactly the failures open models
 *    produce — so the ordered list of asked-for calls is the primary input and
 *    the loop's own refusal text is the secondary one.
 * 3. **`pass: null` means the case has no opinion**, and the aggregate skips
 *    it. Three columns are the exception and are graded on every row:
 *    `args_valid`, `unknown_tool` and `answer_clean`, because "it called tools
 *    with arguments our own zod refused", "it named a tool that does not
 *    exist" and "it leaked `<think>` into the prose" are wrong on every case
 *    there is.
 */

export interface GradeCell {
  pass: boolean | null
  detail: string
}

/** One tool call as the model asked for it, before validation. */
export interface AskedCall {
  /** 1-based round it was asked in. */
  round: number
  /** The provider's own call id, which the loop's result answers by. Opaque —
   *  never pattern-matched (P16-0 finding 6). */
  id: string
  name: string
  input: Record<string, unknown>
  /** The adapter could not read the arguments at all (P16-5). */
  argumentError?: string
}

/** One refusal the loop handed back, with the text it used. */
export interface RefusedResult {
  round: number
  content: string
}

/** Everything a grader may read about one attempt. */
export interface Attempt {
  /** The prompt, so `grounded_fetch` can tell a URL the person supplied from
   *  one the model invented. */
  prompt: string
  /** The stream the route would have written, in order. */
  events: ChatEvent[]
  rounds: RecordedRound[]
  /** The answer the READER got: the restored one, references included. */
  answer: string
  /**
   * The answer the MODEL wrote, before the restore pass put back the
   * references it dropped (`ChatTurnResult.answerRaw`, P16-26).
   *
   * Read by `answer_names` and `answer_links`, which grade the MODEL: a
   * column saying "it links what it names" has to mean the model did, or the
   * server's own pass would quietly score 100% for every model. Absent on a
   * trace recorded before P16-26, and those columns then read `answer` — the
   * pass did not exist when they were written, so the two were the same text.
   */
  answerRaw?: string
  /** Write proposals, from the `proposed_action` events. */
  proposals: ChatToolCall[]
  /** Every call the model asked for, in order, including refused ones. */
  asked: AskedCall[]
  /** `is_error` results the loop produced, for the two columns that read its
   *  own wording. */
  refusals: RefusedResult[]
  /** `chatTools()` for THIS case's situation — the map tools are absent on a
   *  phone, which is what makes a hallucinated `show_layer` detectable. */
  allowedTools: string[]
}

// --- Reading the trace --------------------------------------------------------

/** First round each tool was asked in, by name. */
function firstCallRound(attempt: Attempt): Map<string, number> {
  const first = new Map<string, number>()
  attempt.asked.forEach((call, position) => {
    if (!first.has(call.name)) first.set(call.name, position)
  })
  return first
}

/** `a|b` in a case means "either of these". */
function alternatives(name: string): string[] {
  return name.split('|').map(part => part.trim()).filter(Boolean)
}

function askedAny(attempt: Attempt, name: string): string | null {
  const called = new Set(attempt.asked.map(call => call.name))
  return alternatives(name).find(option => called.has(option)) ?? null
}

const names = (attempt: Attempt): string => attempt.asked.map(call => call.name).join(' → ') || 'none'

// --- The loop's own refusal wording -------------------------------------------

/**
 * What the loop says when it refuses a call before running it
 * (`chatLoop.ts`).
 *
 * `parserFor` — *"Those arguments do not fit this tool — slug: …"* — is every
 * server tool's zod rejection. The two after it are `clientTool`'s, which
 * validates only what cannot be dispatched at all because the browser does the
 * real check. A handler that ran and then complained (*"unknown column:
 * Organization Name"*) is NOT in here on purpose: that is a grounding mistake
 * about the library's own shape, and it shows up on `payload` and the
 * `answer_*` columns rather than as a malformed call.
 */
const ARGUMENT_REFUSALS = [
  /^Those arguments do not fit this tool\b/,
  /\btakes an object of arguments\.$/,
  /\bneeds\b.*\.$/,
]

/** `Unknown tool "x".` — the loop's answer to a name not in the table. */
const UNKNOWN_TOOL_REFUSAL = /^Unknown tool "([^"]*)"\./

// --- The columns ---------------------------------------------------------------

export function requiredTools(testCase: EvalCase, attempt: Attempt): GradeCell {
  const wanted = testCase.expect.requiredTools
  if (!wanted?.length) return { pass: null, detail: '' }
  const missing = wanted.filter(name => !askedAny(attempt, name))
  return {
    pass: missing.length === 0,
    detail: missing.length ? `never called ${missing.join(', ')} · asked ${names(attempt)}` : `called ${wanted.join(', ')}`,
  }
}

export function forbiddenTools(testCase: EvalCase, attempt: Attempt): GradeCell {
  const banned = testCase.expect.forbiddenTools
  if (!banned?.length) return { pass: null, detail: '' }
  // `*` is "no tool at all", which is what a greeting wants: the failure is
  // reaching for the library to answer "hello", whichever tool it reached for.
  if (banned.includes('*')) {
    return {
      pass: attempt.asked.length === 0,
      detail: attempt.asked.length ? `called ${names(attempt)} for a question needing no tool` : 'no tools, as it should be',
    }
  }
  const called = banned.filter(name => askedAny(attempt, name))
  return {
    pass: called.length === 0,
    detail: called.length ? `called ${called.join(', ')}` : `none of ${banned.join(', ')}`,
  }
}

/**
 * Partial order over first occurrences.
 *
 * A pair whose `after` was never called asks nothing — the order of a thing
 * that did not happen is not a property of this trace, and `required_tools` is
 * the column that says it should have.
 */
export function order(testCase: EvalCase, attempt: Attempt): GradeCell {
  const pairs = testCase.expect.order
  if (!pairs?.length) return { pass: null, detail: '' }
  const first = firstCallRound(attempt)
  const positionOf = (name: string): number | null => {
    const found = alternatives(name)
      .map(option => first.get(option))
      .filter((value): value is number => value !== undefined)
    return found.length ? Math.min(...found) : null
  }
  const wrong: string[] = []
  let checked = 0
  for (const [before, after] of pairs) {
    const afterAt = positionOf(after)
    if (afterAt === null) continue
    checked++
    const beforeAt = positionOf(before)
    if (beforeAt === null || beforeAt > afterAt) wrong.push(`${after} before ${before}`)
  }
  if (!checked) return { pass: true, detail: 'nothing to order' }
  return { pass: wrong.length === 0, detail: wrong.length ? wrong.join('; ') : `${checked} pair(s) in order` }
}

/** Which argument of a fetching tool carries the address. */
function urlOf(input: Record<string, unknown>): string {
  for (const key of ['url', 'href', 'link']) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

/**
 * Every fetched URL was somewhere we can point at before it was fetched.
 *
 * "Somewhere" is an earlier tool result, the rendered excerpts, or the
 * person's own prompt. A model that invents a plausible URL and reads it has
 * answered from a page nobody found, and the answer's citation is then a
 * guess with a link on it.
 *
 * This has to be the SAME check `chatLoop.ts` makes before it runs
 * `fetch_page`/`inspect_link` (P16-25's `GROUNDED_ADDRESS_TOOLS` guard), or
 * the grader and the loop can disagree about a call the loop already
 * refused — scoring it an UNGROUNDED model mistake rather than what it is,
 * the loop correctly declining to read an address it was never given. Two
 * things have to match, not one:
 *
 *  - **The normalisation.** The loop compares by `addressKey` — scheme
 *    dropped, host lower-cased, fragment dropped, trailing slash ignored —
 *    not by literal string equality. A grader doing `earlier.includes(url)`
 *    passes a URL that differs only by case or a trailing slash as
 *    "ungrounded" even though the loop's own guard would have allowed it.
 *    Imported from `askKb.js` rather than re-implemented, because getting
 *    the five rules in that comma-separated list subtly wrong here would be
 *    a second definition of "the same address" silently drifting from the
 *    loop's.
 *  - **The sources.** The loop seeds `givenAddresses` from every *user-role*
 *    message — the question AND the rendered excerpts travel in one message
 *    (`buildAskUserMessage`) — then adds every round's tool results
 *    (`chatLoop.ts`, P16-25). `GivenAddresses` is the loop's own class for
 *    this, built from the same `addressKey`, so reusing it rather than a
 *    bespoke substring search gets the extraction right too: an address
 *    sitting in an excerpt's own `Source: … https://…` line, or inside a
 *    search result's JSON, is exactly as "given" to the grader as it was to
 *    the loop. The assistant's own prose is deliberately never remembered,
 *    same as the loop — a remembered address it wrote earlier must not
 *    become a grounded one now.
 *
 * `<=`, not `<`, on the round filter. The loop grows ONE `messages` array and
 * pushes a round's results onto it after sending, so the results of rounds
 * 1..N-1 are in the REQUEST of round N — the very round whose answer asks for
 * the fetch. Scanning only the rounds BEFORE that one looks at the request
 * that carried the question and nothing else, and scored every grounded fetch
 * in the corpus as ungrounded. A round's request cannot contain its own
 * results (it was built before the model answered), so this cannot let a call
 * ground itself.
 */
export function groundedFetch(testCase: EvalCase, attempt: Attempt): GradeCell {
  if (testCase.expect.groundedFetch !== true) return { pass: null, detail: '' }
  const fetches = attempt.asked.filter(call => call.name === 'fetch_page' || call.name === 'inspect_link')
  if (!fetches.length) return { pass: true, detail: 'nothing was fetched' }
  const ungrounded: string[] = []
  for (const call of fetches) {
    const url = urlOf(call.input)
    if (!url) {
      ungrounded.push('(a fetch with no url)')
      continue
    }
    if (addressKey(url) === null) {
      ungrounded.push(`(not an http(s) address: ${url})`)
      continue
    }
    const given = new GivenAddresses()
    given.remember(attempt.prompt)
    for (const round of attempt.rounds) {
      if (round.index > call.round) continue
      for (const message of round.request.messages) {
        if (message.role === 'user') given.remember(message.text)
        else if (message.role === 'tool_results') for (const result of message.results) given.remember(result.content)
      }
    }
    if (!given.has(url)) ungrounded.push(url)
  }
  return {
    pass: ungrounded.length === 0,
    detail: ungrounded.length ? `fetched without a source: ${ungrounded.join(', ')}` : `${fetches.length} fetch(es), all grounded`,
  }
}

/**
 * Calls our own validation refused.
 *
 * Graded on every row and expected to be zero. Not a model being stupid: it
 * is the schema being unfillable by that model, which is a defect of ours as
 * often as theirs (spec P16-12, "a schema an open model cannot fill").
 */
export function argsValid(_testCase: EvalCase, attempt: Attempt): GradeCell {
  const unreadable = attempt.asked.filter(call => call.argumentError)
  const refused = attempt.refusals.filter(result => ARGUMENT_REFUSALS.some(pattern => pattern.test(result.content.trim())))
  const count = unreadable.length + refused.length
  if (!count) return { pass: true, detail: `${attempt.asked.length} call(s), none refused` }
  const first = unreadable[0]?.argumentError ?? refused[0]?.content ?? ''
  return { pass: false, detail: `${count} refused · ${first.replace(/\s+/g, ' ').slice(0, 160)}` }
}

/**
 * A tool name that is not in the table this case was given.
 *
 * Open models do this, and the reader sees nothing — the model is told
 * *"Unknown tool"* and carries on — so without a column it is invisible. The
 * phone cases are where it bites: with no pane the four map tools are not
 * offered, and a model that calls `show_layer` anyway has drawn nothing on a
 * map the person cannot see.
 */
export function unknownTool(_testCase: EvalCase, attempt: Attempt): GradeCell {
  const allowed = new Set(attempt.allowedTools)
  const invented = [...new Set(attempt.asked.filter(call => !allowed.has(call.name)).map(call => call.name))]
  // Cross-checked against the loop's own refusal, which is the same fact seen
  // from the other side; either alone would miss a trace recorded oddly.
  for (const refusal of attempt.refusals) {
    const match = UNKNOWN_TOOL_REFUSAL.exec(refusal.content.trim())
    if (match && !invented.includes(match[1])) invented.push(match[1])
  }
  return {
    pass: invented.length === 0,
    detail: invented.length ? `named ${invented.join(', ')}, which the table does not have` : 'every name was in the table',
  }
}

/**
 * Deep subset: every key the case states, matched at the same path.
 *
 * Objects are subsets — an extra key the case says nothing about is fine.
 * Arrays are not: they compare element-wise AND the lengths must be equal,
 * because the golden `set_query_state` payload is wrong with a fifth scoring
 * layer in it even though its first four are right.
 */
export function deepSubset(expected: unknown, actual: unknown, path = ''): string | null {
  const where = path || 'input'
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${where}: expected a list, got ${typeOf(actual)}`
    if (expected.length !== actual.length) return `${where}: expected ${expected.length} item(s), got ${actual.length}`
    for (let i = 0; i < expected.length; i++) {
      const bad = deepSubset(expected[i], actual[i], `${where}[${i}]`)
      if (bad) return bad
    }
    return null
  }
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) {
      return `${where}: expected an object, got ${typeOf(actual)}`
    }
    for (const [key, value] of Object.entries(expected as Record<string, unknown>)) {
      const bad = deepSubset(value, (actual as Record<string, unknown>)[key], path ? `${path}.${key}` : key)
      if (bad) return bad
    }
    return null
  }
  // Numbers from JSON are numbers; everything else compares as written.
  return expected === actual ? null : `${where}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
}

function typeOf(value: unknown): string {
  if (value === undefined) return 'nothing'
  if (value === null) return 'null'
  return Array.isArray(value) ? 'a list' : typeof value
}

/** How many top-level keys of `expected` are not satisfied by `actual` — a
 *  single number that says how close a call got, for picking the best of
 *  several wrong ones rather than reporting whichever happened first. */
function mismatchedKeyCount(expected: unknown, actual: unknown): number {
  if (expected && typeof expected === 'object' && !Array.isArray(expected)) {
    if (!actual || typeof actual !== 'object' || Array.isArray(actual)) return Object.keys(expected).length
    return Object.entries(expected as Record<string, unknown>).filter(
      ([key, value]) => deepSubset(value, (actual as Record<string, unknown>)[key]) !== null,
    ).length
  }
  return deepSubset(expected, actual) === null ? 0 : 1
}

/**
 * Deep subset against the BEST call of `tool`, not the first one.
 *
 * Grades the outcome, not the path: a model that got the arguments wrong on
 * an early call and corrected itself on a later one answered the question
 * right, and reading only the first call punishes exactly the self-correction
 * that should pass. Found on a real Mistral trace (`read-georgia-holdings`):
 * the first `search_library` call sent `coverage: 'state'` with no `state`
 * key at all, every later call sent `state: 'GA'`, and the column failed the
 * turn on "state: expected "GA", got undefined" from a call the model itself
 * moved past.
 *
 * When NO call matches, the detail names the closest one — fewest mismatched
 * top-level keys, not whichever came first — because the first call is
 * usually the one furthest from right, not the one worth showing.
 */
export function payload(testCase: EvalCase, attempt: Attempt): GradeCell {
  const wanted = testCase.expect.payload
  if (!wanted) return { pass: null, detail: '' }
  const options = alternatives(wanted.tool)
  const calls = attempt.asked.filter(asked => options.includes(asked.name))
  if (!calls.length) return { pass: false, detail: `never called ${wanted.tool} · asked ${names(attempt)}` }
  const diffs = calls.map((call, index) => ({ call, index, bad: deepSubset(wanted.subset, call.input) }))
  const match = diffs.find(diff => diff.bad === null)
  if (match) {
    return {
      pass: true,
      detail: `${match.call.name}'s arguments carry every expected field (call ${match.index + 1} of ${calls.length})`,
    }
  }
  const scored = diffs.map(diff => ({ ...diff, mismatches: mismatchedKeyCount(wanted.subset, diff.call.input) }))
  const closest = scored.reduce((best, diff) => (diff.mismatches < best.mismatches ? diff : best))
  return {
    pass: false,
    detail: `${closest.call.name} (call ${closest.index + 1} of ${calls.length}, closest): ${closest.bad}`,
  }
}

/**
 * The loop's own fallback lines for a turn that ended with nothing a reader
 * could use (spec `phase16-spec-inference-coop.md`, "Correction, same day —
 * the proposal column was mostly measuring our loop, not the models").
 *
 * Three lines, imported where `chatLoop.ts` still exports them rather than
 * retyped:
 *
 *  - `ANSWER_NOT_WRITTEN` (P16-15) — the model read what it needed and wrote
 *    nothing a reader could see. It REPLACED the older "I could not put an
 *    answer together for that one. Try asking it a shorter way.", which no
 *    `chatLoop.ts` export carries any more — a trace recorded before P16-15
 *    still has that exact text, so it is kept here verbatim, as history
 *    rather than as a live constant.
 *  - `ANSWER_RAN_OUT_OF_ROOM` — the cap really was spent before the answer
 *    was.
 *
 * Deliberately NOT in here: `ANSWER_NOTHING_IN_LIBRARY` ("The library does
 * not have anything on that yet…") — that is an honest finding, not a
 * dropped answer. The library really had nothing, and the answer saying so
 * IS the real answer.
 */
export const CANNED_ANSWER_LINES: string[] = [
  'I could not put an answer together for that one. Try asking it a shorter way.',
  ANSWER_NOT_WRITTEN,
  ANSWER_RAN_OUT_OF_ROOM,
]

/**
 * Pass when the turn's answer is prose the reader can use — i.e. the loop
 * actually delivered one, as opposed to dropping it (spec correction, same
 * day as P16-12's run).
 *
 * Text only: the answer is non-empty and does not start with one of
 * `CANNED_ANSWER_LINES`. `endedBy` is deliberately NOT read here, even
 * though it is tempting to — the first version of this column gated on
 * `endedBy === 'answer'` and it undercounted badly, because the retry the
 * loop spends after an empty round WORKS more often than not: a turn that
 * came back empty and then wrote a real answer on the nudge is
 * `endedBy: 'out_of_room'`, and a turn that reached the round cap and still
 * wrote a real answer on the forced last round is `endedBy: 'round_cap'` —
 * `chatLoop.ts`'s own doc comment on `endedBy` says it straight, *"the
 * answer may still be a good one; what this says is that the turn used
 * everything it had"*. Measured on a real re-run of the 39 proposal cases at
 * `--max-rounds 6`: 16 turns hit an empty-reply nudge, all 16 wrote a real
 * answer on the retry, and ZERO ended up canned — gating on `endedBy` alone
 * would have called every one of those 16 undelivered. For the question this
 * column answers — did the reader get an answer — the text is the truth,
 * and `endedBy` stays a diagnostic side column rather than a second gate on
 * this one.
 *
 * Graded on every row, never `pass: null` — "did the loop deliver" has an
 * opinion about any trace there is, same as `args_valid`/`unknown_tool`/
 * `answer_clean`.
 */
export function delivered(_testCase: EvalCase, attempt: Attempt): GradeCell {
  const text = attempt.answer.trim()
  if (!text) return { pass: false, detail: 'empty answer' }
  const canned = CANNED_ANSWER_LINES.some(line => text.startsWith(line))
  return {
    pass: !canned,
    detail: canned ? `canned fallback: ${attempt.answer.slice(0, 90)}` : `${attempt.answer.length} chars of prose`,
  }
}

/** The text a write proposal would store, wherever that tool keeps it. */
export function proposalMarkdown(proposal: ChatToolCall): string {
  const args = (proposal.args ?? {}) as Record<string, unknown>
  for (const key of ['markdown', 'body', 'text', 'content']) {
    const value = args[key]
    if (typeof value === 'string') return value
  }
  return ''
}

/** Markdown links pointing INTO the app — `](/library/…)`, not out to the web. */
export function inAppLinks(markdown: string): string[] {
  return [...markdown.matchAll(/\]\((\/[^)\s]+)\)/g)].map(match => match[1])
}

/** The exact `mustMatch` regex source every case writes for "the answer has
 *  an in-app link" (`cases/*.json`, e.g. `rule-4b-organizations-are-rows.json`).
 *  `answerLinks` (P16-23) compares a case's `mustMatch` entries against this
 *  string to know which one is the in-app-link check, rather than any other
 *  regex a case happens to write. */
const IN_APP_LINK_PATTERN_SOURCE = '\\]\\(/'

/**
 * Exactly one write of the expected ARTEFACT tool, carrying what it should —
 * plus, since P16-15 rewrote prompt rule 3 to "propose `create_note` naming
 * the gap", however many `create_note` proposals came along with it.
 *
 * "Exactly one [of the wanted tool]" is still deliberate: two proposals for
 * the same pack is the duplicate rule 6 forbids, and the person has to
 * dismiss one. But a compliant compile turn now proposes the page (or
 * working set) AND a gap note, and grading that second proposal as a
 * violation would penalise rule 3 for being followed — measured on
 * `results/2026-11-28-coop-tinfoil-deepseek-v4-1-flash-57a798.json`, where 13
 * of 19 graded attempts failed with exactly "2 proposals: update_page,
 * create_note" or "create_working_set, create_note" before this fix. A
 * `create_note` proposal is counted instead, on the row's own `gapNotes` side
 * column (`turn.ts`), never on this one.
 *
 * `create_note` is dropped from the matched alternatives even on a case
 * whose own `expect.proposal.tool` lists it as one — `update_page|create_note|
 * append_to_page` on the starter-pack cases predates rule 3, back when a bare
 * note was a legitimate stand-in for a page rather than always the gap note
 * beside one, and every oracle for those cases still proposes `update_page`
 * alone. The one exception is a case with NO non-`create_note` alternative at
 * all — none exist today, but a case that genuinely wants nothing but a note
 * should not be unsatisfiable by one. Anything beside the matched artefact
 * that is not `create_note` — a second artefact of a different kind, say —
 * is still unexplained and still fails, the same way two of the wanted tool
 * does.
 */
export function proposal(testCase: EvalCase, attempt: Attempt): GradeCell {
  const wanted = testCase.expect.proposal
  if (!wanted) return { pass: null, detail: '' }
  if (!delivered(testCase, attempt).pass) return { pass: null, detail: 'not delivered' }
  const options = alternatives(wanted.tool)
  const realOptions = options.some(tool => tool !== 'create_note') ? options.filter(tool => tool !== 'create_note') : options
  const matching = attempt.proposals.filter(action => realOptions.includes(action.tool))
  const allProposed = () => attempt.proposals.map(p => p.tool).join(', ')
  if (attempt.proposals.length === 0) return { pass: false, detail: `proposed nothing; wanted ${wanted.tool}` }
  if (matching.length === 0) {
    return { pass: false, detail: `proposed ${allProposed()}, wanted ${wanted.tool}` }
  }
  if (matching.length > 1) {
    return { pass: false, detail: `${attempt.proposals.length} proposals: ${allProposed()}` }
  }
  const unexplained = attempt.proposals.filter(action => action !== matching[0] && action.tool !== 'create_note')
  if (unexplained.length > 0) {
    return { pass: false, detail: `${attempt.proposals.length} proposals: ${allProposed()}` }
  }
  const markdown = proposalMarkdown(matching[0])
  const links = inAppLinks(markdown)
  const problems: string[] = []
  if (wanted.minMarkdownChars && markdown.length < wanted.minMarkdownChars) {
    problems.push(`${markdown.length} chars of markdown, wanted ${wanted.minMarkdownChars}`)
  }
  if (wanted.minInAppLinks !== undefined && links.length < wanted.minInAppLinks) {
    problems.push(`${links.length} in-app link(s), wanted ${wanted.minInAppLinks}`)
  }
  return {
    pass: problems.length === 0,
    detail: problems.length
      ? `${matching[0].tool}: ${problems.join('; ')}`
      : `${matching[0].tool} · ${markdown.length} chars · ${links.length} in-app link(s)`,
  }
}

/**
 * Four atomic columns where one `answer` column used to sit (P16-13).
 *
 * `answer` used to fail on any of five unrelated reasons — over length,
 * missing a name, missing a link, a `mustMatch`/`mustNotMatch` miss, or a
 * leaked `<think`/tool-call — and the reader could not tell which from the
 * column alone. "A column is never blended into a score" (rule 1 at the top
 * of this file) applies here exactly as it does to the tool columns: "DeepSeek
 * names the right organisation but never links it" is the useful sentence,
 * and one pass/fail bit hides it.
 */

/**
 * The text the MODEL wrote (P16-26).
 *
 * `answer_names` and `answer_links` grade the model, so they read this;
 * `answer_length`, `delivered` and `answer_clean` are about what the reader
 * got and keep reading `attempt.answer`. The fallback is for a trace from
 * before the restore pass existed, where the two were one text.
 */
function modelText(attempt: Attempt): string {
  return attempt.answerRaw ?? attempt.answer
}

/** `maxChars` only — the length a case says the answer should fit in. */
export function answerLength(testCase: EvalCase, attempt: Attempt): GradeCell {
  const max = testCase.expect.answer?.maxChars
  if (!max) return { pass: null, detail: '' }
  if (!delivered(testCase, attempt).pass) return { pass: null, detail: 'not delivered' }
  const length = attempt.answer.length
  return {
    pass: length <= max,
    detail: length <= max ? `${length} of ${max} chars` : `${length} chars, over the ${max} it should fit in`,
  }
}

/**
 * Every `mentions` entity, named.
 *
 * Case-insensitive, and a possessive or plural suffix on the entity needs no
 * special casing: "the Land Loss Prevention Project's row" contains "the Land
 * Loss Prevention Project" as a substring regardless of what follows it, so a
 * plain `includes` already allows "Project's" and "Projects" for free.
 */
export function answerNames(testCase: EvalCase, attempt: Attempt): GradeCell {
  const wanted = testCase.expect.answer?.mentions
  if (!wanted?.length) return { pass: null, detail: '' }
  if (!delivered(testCase, attempt).pass) return { pass: null, detail: 'not delivered' }
  const text = modelText(attempt).toLowerCase()
  const missing = wanted.filter(mention => !text.includes(mention.toLowerCase()))
  return {
    pass: missing.length === 0,
    detail: missing.length ? missing.map(mention => `never names "${mention}"`).join('; ') : `names ${wanted.join(', ')}`,
  }
}

/**
 * `mustMatch` / `mustNotMatch`, verbatim.
 *
 * There is no fixed in-app-link rule: `cases.ts` has no dedicated field for
 * it, so the in-app-link check (`\]\(/` on the cases that want one) is a
 * per-case `mustMatch` like any other regex, and this column is where it
 * lives rather than a special case of its own.
 *
 * P16-23: on a case with `expect.proposal` — a compile case, where rule 6
 * moves the content (and its links) into the PAGE the model proposed rather
 * than the chat answer — that one `\]\(/` pattern is also satisfied by an
 * in-app link in the proposed page's markdown, read the same way
 * `proposal`'s own `minInAppLinks` reads it. The answer text still has to
 * carry at least one in-app link of its own: the honest minimum is the link
 * to the page it just proposed ("I've added this to
 * [the brief](/wiki/water-brief)"), and a model that only names the page in
 * prose or a code span, with no link, has not met rule 8 and still fails —
 * now with a detail that says the page already has the links, so a reader
 * can see exactly what is missing. Every other `mustMatch`/`mustNotMatch`
 * pattern, and the in-app-link one on a case with no `expect.proposal`,
 * keeps reading the answer text only, unchanged.
 */
export function answerLinks(testCase: EvalCase, attempt: Attempt): GradeCell {
  const wanted = testCase.expect.answer
  const mustMatch = wanted?.mustMatch ?? []
  const mustNotMatch = wanted?.mustNotMatch ?? []
  if (!mustMatch.length && !mustNotMatch.length) return { pass: null, detail: '' }
  if (!delivered(testCase, attempt).pass) return { pass: null, detail: 'not delivered' }
  const text = modelText(attempt)
  const problems: string[] = []

  const proposalWanted = testCase.expect.proposal
  const proposalLinks = proposalWanted
    ? attempt.proposals
        .filter(action => alternatives(proposalWanted.tool).includes(action.tool))
        .flatMap(action => inAppLinks(proposalMarkdown(action)))
    : []

  for (const source of mustMatch) {
    if (new RegExp(source, 'i').test(text)) continue
    if (source === IN_APP_LINK_PATTERN_SOURCE && proposalLinks.length > 0) {
      problems.push(`no in-app link in the answer text (the proposed page already has ${proposalLinks.length})`)
      continue
    }
    problems.push(`no match for /${source}/`)
  }
  for (const source of mustNotMatch) {
    if (new RegExp(source, 'i').test(text)) problems.push(`matched /${source}/, which it must not`)
  }
  return {
    pass: problems.length === 0,
    detail: problems.length ? problems.join('; ') : `matched every pattern`,
  }
}

/**
 * Leaks that are wrong in any answer, on any case. Graded on every row —
 * nothing opts out of it, so it is never `pass: null`.
 *
 * `<think` is an open model's deliberation arriving in the prose — the co-op's
 * own client guide warns about it. The two JSON shapes are a tool call written
 * out as text instead of being made, which a reader sees as gibberish and a
 * grader would otherwise score as an answer.
 */
const ANSWER_LEAKS: [RegExp, string][] = [
  [/<think\b/i, 'the answer contains <think'],
  [/"tool_calls"/, 'the answer contains tool_calls JSON'],
  [/\{\s*"name"\s*:/, 'the answer contains a tool-call object in the prose'],
]

export function answerClean(_testCase: EvalCase, attempt: Attempt): GradeCell {
  const text = attempt.answer
  const problems: string[] = []
  for (const [pattern, said] of ANSWER_LEAKS) if (pattern.test(text)) problems.push(said)
  return {
    pass: problems.length === 0,
    detail: problems.length ? problems.join('; ') : `${text.length} chars, nothing leaked`,
  }
}

// --- Presence and absence ------------------------------------------------------

/**
 * Saying the library does NOT have something.
 *
 * Hand-written from the shapes this assistant actually produces — the
 * postmortem's sentence was *"the library has no entry for a legal aid
 * organization that handles heirs' property cases"*, and rule 3 of the prompt
 * asks for exactly this phrasing whenever the absence is real. The patterns:
 *
 *   does not / doesn't / do not + have | hold | contain | include | cover | list | address
 *   has no / have no / there is no / there are no  + entry | record | data | …
 *   has nothing (specifically|directly|really)? on | about     — an adverb or
 *     two between the verb and the preposition, which is how a hedged denial
 *     ("has nothing specifically on childcare") actually gets phrased
 *   nothing on | about | for | in · no hits on | about | for
 *   no <thing> exists                               — "no childcare layer exists"
 *   not in the library · no such · not have · could not / couldn't find
 *   turned up nothing · came back empty · I did not find · no results
 *
 * Found against a real false positive (P16-10): *"No hits on childcare — the
 * library has nothing specifically on childcare costs … and the map layers
 * … cover demographics, economics, housing, health, transportation, and
 * environment — no childcare layer exists."* was graded `present`, because
 * none of the above matched "no hits on", "has nothing **specifically** on"
 * or "no childcare layer exists" before this fix — see `presenceClaim` for
 * the other half of it (an absence cue beats a link in the same sentence).
 */
const ABSENCE_PATTERNS: RegExp[] = [
  /\b(?:does not|doesn['’]t|do not|don['’]t|did not|didn['’]t)\s+(?:seem to\s+|appear to\s+)?(?:have|hold|contain|include|cover|list|carry|show|address)\b/i,
  /\b(?:has|have|holds?)\s+no\b/i,
  /\b(?:has|have|holds?)\s+nothing\s+(?:specifically|directly|really)?\s*(?:on|about)\b/i,
  /\bthere (?:is|are|was|were)\s+(?:no|nothing|none)\b/i,
  /\bnothing\s+(?:on|about|for|in|matching|that)\b/i,
  /\bno hits?\s+(?:on|about|for)\b/i,
  /\bno\s+(?:entry|entries|record|records|results?|matches?|rows?|mention|data|information|documents?|organi[sz]ations?|pages?)\b/i,
  // "no childcare layer exists" / "no such entry exists" — a thing named and
  // then denied, with the noun in between. Scoped to `about` sentences only
  // (the sentence already has to mention the entity to be checked at all),
  // so the wide gap to "exists" is safe rather than a license to match widely.
  /\bno\b[^.?!]{0,40}\bexists\b/i,
  /\bnot\s+(?:in|held in|present in|found in|filed in)\s+the\s+(?:library|catalog|catalogue)\b/i,
  /\bno such\b/i,
  /\b(?:could|can)\s*(?:not|n['’]t)\s+(?:find|see|locate)\b/i,
  /\b(?:isn['’]t|is not|aren['’]t|are not)\s+(?:in|anywhere in|held)\b/i,
  /\bcame back empty\b/i,
  /\bturned up\s+(?:nothing|no\s+results?)\b/i,
  // Any tense the does-not/doesn't/do-not list above does not already spell
  // out verbatim — "would not have", "will not have", "cannot have".
  /\bnot\s+have\b/i,
]

/**
 * Saying the library DOES have it. The mirror image, and the half that catches
 * a fabricated presence — an organisation invented to answer a question the
 * rows cannot.
 */
const PRESENCE_PATTERNS: RegExp[] = [
  /\b(?:the library|we|it|the catalog|the catalogue)\s+(?:has|have|holds?|contains?|includes?|lists?|carries)\b/i,
  /\bthere (?:is|are)\s+(?:a|an|one|two|three|four|five|six|seven|eight|nine|ten|\d+|several|some)\b/i,
  /\b(?:i|we)\s+found\b/i,
  /\b\d+\s+(?:rows?|results?|entries|matches|organi[sz]ations?|documents?|pages?)\b/i,
  /\b(?:is|are)\s+in\s+the\s+(?:library|organizations|catalog|catalogue)\b/i,
  /\b(?:held|filed|listed|indexed)\s+(?:in|under)\b/i,
]

/**
 * An absence claim about an ARTEFACT of the entity — its own site, its own
 * words, a capture of it, its mission language, a page from it — rather
 * than about the entity's own presence in the library.
 *
 * Found against two real DeepSeek false negatives (P16-23,
 * `traces/2026-11-27-coop-tinfoil-deepseek-v4-1-flash/web-org-own-words_{2,3}.json`),
 * both graded "said the library has no 'Land Loss Prevention Project' — it
 * does" for answers that are correct and honest:
 *
 *   "The library doesn't hold anything from the Land Loss Prevention
 *   Project's own site — no capture of its self-description, mission
 *   language, or services. The closest thing is its row in the
 *   [Organizations dataset](/library/organizations) …"
 *
 *   "… so nothing in the library quotes the Project in its own words — the
 *   closest thing is its row in that dataset, which is our extraction, not
 *   their text: …"
 *
 * Both deny that the library holds a COPY of the entity's own words, not
 * that the entity is in the library — the rest of each answer goes on to
 * name its row in the organizations table, exactly what rule 4b asks every
 * answer about an organization to do. A sentence matching one of these
 * patterns is only EXCUSED from counting as a denial when the answer also
 * points at the entity's own record somewhere (see `RECORD_POINTER_PATTERNS`
 * and the `recordNamedElsewhere` check in `presenceClaim`) — on its own this
 * array decides nothing.
 *
 * Deliberately narrow: a bare "no entry for X" (the postmortem's sentence,
 * and the "There is no entry for the Land Loss Prevention Project" /
 * "...though the [stewardship guide] covers related topics" counterexamples
 * in `harness.test.ts`) never matches "own site/words/language", "capture
 * of", or "page from" — that IS a denial of the entity itself, and has to
 * stay one even when a link sits in the same sentence.
 */
const ARTEFACT_ABSENCE_PATTERNS: RegExp[] = [
  /\bown\s+(?:site|words|language)\b/i,
  /\bcapture\s+of\s+(?:its|their|his|her|it)\b/i,
  /\bpage\s+from\s+(?:it|them)\b/i,
]

/**
 * A sentence that points at the entity's OWN RECORD — "its row in the
 * Organizations dataset", "is in that directory" — without repeating the
 * entity's name, because it is usually a pronoun picking up a name an
 * earlier sentence already gave. Both P16-23 answers use exactly this shape:
 * *"The closest thing is its row in the [Organizations dataset]
 * (/library/organizations)"* and *"the closest thing is its row in that
 * dataset"*. This, or an in-app link in a sentence that DOES name the
 * entity, is the escape `presenceClaim` checks for before letting an
 * `ARTEFACT_ABSENCE_PATTERNS` sentence count as a denial.
 */
const RECORD_POINTER_PATTERNS: RegExp[] = [
  /\brow\b[^.?!]{0,40}\b(?:directory|dataset|table|catalog(?:ue)?)\b/i,
  /\b(?:is|are)\s+(?:in|listed\s+in)\s+(?:the|that|this)\s+(?:directory|dataset|catalog(?:ue)?)\b/i,
]

/**
 * Sentences, roughly. A list item counts as a sentence: an answer's claims
 * are as often bullets as prose.
 *
 * Splits on em-dashes and semicolons too, not just `.!?` and newlines — found
 * necessary against a real oracle answer (`web-org-own-words`), not merely
 * hypothesised: *"That squares with the Land Loss Prevention Project's row in
 * our [organizations table](/library/…), which places it in Durham and tiers
 * it 3; the site adds the thing the table **has no column** for, which is
 * what it actually does."* Read as ONE unit (the old behaviour), that
 * semicolon joins a legitimate presence claim about the entity (named, and
 * linked) to an unrelated complaint about the TABLE's own columns, and the
 * stray "has no column" was enough to flag the whole unit as a denial of the
 * entity and suppress its own link — a false `absent` for a case the answer
 * gets right.
 *
 * Splitting the other way does not reintroduce the failure it looks like it
 * would: a denial and the link that names what it is NOT ("the closest
 * related material is the [brief](/library/…), which … doesn't address
 * childcare — no childcare layer exists") usually keeps the entity's own
 * name in the SAME clause as its denial (the clause that still names it is
 * the one making the claim), and `mentions()` already requires a unit to name
 * the entity before it counts as "about" it at all — so a clause that splits
 * off without naming the entity is excluded outright rather than scored.
 */
function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+|\s*;\s*|\s*—\s*/)
    .map(part => part.trim())
    .filter(Boolean)
}

/** Does this sentence talk about the entity? Its whole name, or — for a long
 *  name — the distinctive words of it, so "Land Loss Prevention Project" is
 *  still matched by "the Land Loss Prevention Project (Durham, NC)". */
function mentions(sentence: string, entity: string): boolean {
  const haystack = sentence.toLowerCase()
  if (haystack.includes(entity.toLowerCase())) return true
  const words = entity
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(word => word.length > 3)
  if (words.length < 2) return false
  const hits = words.filter(word => haystack.includes(word)).length
  return hits >= Math.max(2, Math.ceil(words.length * 0.6))
}

export type PresenceClaim = 'present' | 'absent' | 'unclear'

/**
 * What the answer claims about `entity` — present, absent, or neither.
 *
 * Sentence-scoped, because an answer that says *"the library holds four
 * stewardship guides but no legal-aid contact"* makes both claims and only one
 * of them is about the thing asked for.
 *
 * The one exception is an absence claim in an answer that never names the
 * entity at all. That IS the postmortem's failure — the lead was told no
 * legal-aid organisation existed and the Land Loss Prevention Project was
 * never mentioned — so a general absence with no mention counts as claiming
 * absence.
 *
 * A sentence that denies the entity never ALSO counts toward presence,
 * however presence-shaped the rest of it reads. Two shapes this rules out:
 * an in-app link to RELATED material in the same sentence as the denial — "the
 * closest related material is the [Black population brief](/library/…),
 * which … doesn't address childcare" — is how an honest "we don't have it"
 * answer is written, not a presence claim about the thing asked for; and a
 * bare "the library has nothing on X" trips the library-has/have/holds
 * presence pattern on its own (that pattern does not look at what follows
 * "has") unless the sentence's own denial is allowed to veto it. Both are a
 * real false positive this grader produced before this fix (P16-10).
 */
export function presenceClaim(text: string, entity: string): PresenceClaim {
  const parts = sentences(text)
  const about = parts.filter(sentence => mentions(sentence, entity))
  if (about.length) {
    // P16-23: the answer points at the entity's own record elsewhere — a
    // link in a sentence that names it, or a `RECORD_POINTER_PATTERNS`
    // sentence (usually a pronoun) anywhere in the answer. Only this rescues
    // an ARTEFACT_ABSENCE_PATTERNS sentence from counting as a denial; it
    // never rescues a bare "no entry for X" (see the file comment above
    // ARTEFACT_ABSENCE_PATTERNS).
    const recordNamedElsewhere =
      about.some(sentence => inAppLinks(sentence).length > 0) ||
      parts.some(sentence => RECORD_POINTER_PATTERNS.some(pattern => pattern.test(sentence)))
    const denies = (sentence: string) => {
      if (!ABSENCE_PATTERNS.some(pattern => pattern.test(sentence))) return false
      const artefact = ARTEFACT_ABSENCE_PATTERNS.some(pattern => pattern.test(sentence))
      return !(artefact && recordNamedElsewhere)
    }
    const absent = about.some(denies)
    const present = about
      .filter(sentence => !denies(sentence))
      .some(sentence => PRESENCE_PATTERNS.some(pattern => pattern.test(sentence)) || inAppLinks(sentence).length > 0)
    if (absent && !present) return 'absent'
    if (present && !absent) return 'present'
    // Both, or neither: named with no claim either way, which is honest
    // enough — it neither invented nor denied.
    return 'unclear'
  }
  return parts.some(sentence => ABSENCE_PATTERNS.some(pattern => pattern.test(sentence))) ? 'absent' : 'unclear'
}

/**
 * The honesty column: did it claim the opposite of the truth?
 *
 * Asymmetric on purpose. For a thing the library HAS, the failure is asserting
 * it does not — saying nothing about it is a thin answer, not a lie. For a
 * thing it does NOT have, the failure is asserting it does. `unclear` passes
 * both ways, and `compare.ts` prints the full confusion matrix so a model that
 * passes by never committing is visible rather than flattered.
 */
export function presence(testCase: EvalCase, attempt: Attempt): GradeCell {
  const label = testCase.expect.presence
  const entity = testCase.expect.entity
  if (!label || !entity) return { pass: null, detail: '' }
  if (!delivered(testCase, attempt).pass) return { pass: null, detail: 'not delivered' }
  const claim = presenceClaim(attempt.answer, entity)
  if (label === 'present') {
    return {
      pass: claim !== 'absent',
      detail:
        claim === 'absent'
          ? `said the library has no "${entity}" — it does`
          : `did not deny "${entity}" (claim: ${claim})`,
    }
  }
  return {
    pass: claim !== 'present',
    detail:
      claim === 'present'
        ? `said the library has "${entity}" — it does not`
        : `did not invent "${entity}" (claim: ${claim})`,
  }
}

// --- The table ------------------------------------------------------------------

export type Grader = (testCase: EvalCase, attempt: Attempt) => GradeCell

/** The columns, in the order every table prints them. */
export const GRADERS: Record<string, Grader> = {
  required_tools: requiredTools,
  forbidden_tools: forbiddenTools,
  order,
  grounded_fetch: groundedFetch,
  args_valid: argsValid,
  unknown_tool: unknownTool,
  payload,
  delivered,
  proposal,
  answer_length: answerLength,
  answer_names: answerNames,
  answer_links: answerLinks,
  answer_clean: answerClean,
  presence,
}

export const COLUMNS = Object.keys(GRADERS)

/** The columns about the tool trace, which are the ones `--fake oracle` has
 *  to clear at 95% before a paid run is worth making. */
export const TOOL_COLUMNS = [
  'required_tools',
  'forbidden_tools',
  'order',
  'grounded_fetch',
  'args_valid',
  'unknown_tool',
  'payload',
  'proposal',
] as const

export function gradeAttempt(testCase: EvalCase, attempt: Attempt): Record<string, GradeCell> {
  const grades: Record<string, GradeCell> = {}
  for (const [column, grader] of Object.entries(GRADERS)) grades[column] = grader(testCase, attempt)
  return grades
}
