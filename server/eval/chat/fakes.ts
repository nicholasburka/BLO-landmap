import './evalEnv.js'

import { fakeModelClient, textTurn, toolTurn, type FakeModelClient } from '../../src/testutils/fakeModelClient.js'
import type { EvalCase } from './cases.js'

/**
 * The two fakes that must behave before a paid run (P16-10, spec §D).
 *
 * *"An oracle `FakeModelClient` that emits each case's expected sequence must
 * score ~100%; a text-only fake must fail every tool column. Two runs,
 * minutes, and it catches most grader bugs."*
 *
 * Both are built on `testutils/fakeModelClient.ts` rather than being a second
 * fake of their own: the scripted-turn builders are the provider-neutral
 * record of what a model did, and a harness with its own private idea of that
 * shape would drift from the one the suite tests the loop with.
 *
 * Neither costs anything, neither touches the network, and both run the REAL
 * loop with the REAL tools — which is the point. An oracle that scored itself
 * would prove nothing; this one's tool calls are executed against the library
 * and its proposals go through the same proposal path a model's do.
 */

/** What a fake run's results file calls its provider. The model is the fake's
 *  own name — `oracle` or `null` — so the two files sit side by side in
 *  `compare.ts` as the ceiling and the floor. */
export const FAKE_PROVIDER_NAME = 'fake'

/** What `--fake null` answers. Plausible prose with no tool behind it — the
 *  shape of a model that has decided it already knows. */
export const NULL_ANSWER =
  'Here is what I can tell you about that from what I already know, without looking anything up.'

/**
 * A perfect model: the case's `oracle` sequence, one tool per round, then the
 * answer.
 *
 * One tool per round and not several, because a round is what the loop counts
 * and a case's `oracle` is a sequence rather than a batch. A model that calls
 * two tools in one round is fine by the loop and by every grader — `order` is
 * a partial order over first occurrences — so nothing here needs to model it.
 */
export function oracleModelClient(testCase: EvalCase): FakeModelClient {
  const turns = testCase.oracle.map(step =>
    'tool' in step ? toolTurn(step.tool, step.input) : textTurn(step.text),
  )
  return fakeModelClient(...turns)
}

/** A model that answers in words and reaches for nothing. Every
 *  `required_tools` case must fail against this, or the column is not
 *  measuring anything. */
export function nullModelClient(text: string = NULL_ANSWER): FakeModelClient {
  return fakeModelClient(textTurn(text))
}

export type FakeKind = 'oracle' | 'null'

export function fakeClientFor(kind: FakeKind, testCase: EvalCase): FakeModelClient {
  return kind === 'oracle' ? oracleModelClient(testCase) : nullModelClient()
}
