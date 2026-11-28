import { estimateRequestTokens, reserveUsage, settleReservation } from '../middleware/budget.js'
import type { ModelClient, ModelResponse, ModelStopReason, ModelUsage } from './modelClient.js'
import { hasKeyForRoute, parseModelId, resetModelConfig, resolveRoute } from './modelConfig.js'

/**
 * One metered call to the model, for the passes that are not a conversation
 * (P5-61).
 *
 * P5-47's filing suggestion and P5-61's link prune do the same five things —
 * build a client lazily, reserve a budget, ask once, settle what it actually
 * cost, and turn a failure into "we could not ask" rather than an exception.
 * They were about to be the same forty lines twice, so they are these forty
 * lines once. Everything specific (the prompt, the schema, what counts as a
 * usable answer) stays with the pass that owns it.
 *
 * A failure is ALWAYS a value, never a throw: both callers are on a path where
 * the work stands without the model (the drop still happened, the link was
 * still classified), and an exception there would cost the person their real
 * result to report a missing optional one. It is a value rather than a bare
 * `null` because "why is this unranked?" is a question the entry has to be
 * able to answer — a silent fallback is a bug report nobody can act on.
 */

/**
 * The model the single-shot passes ask, behind the provider seam (P16-1).
 *
 * THE entry point for every pass that does not carry a client of its own, so
 * the choice is made here and in no call site. Since P16-6 that choice is the
 * `assistant` route's — `ASSISTANT_MODEL`, with `MODEL_FALLBACK` already
 * wrapped around it, so a budget pause on one provider becomes an answer from
 * the other without a pass knowing there are two.
 */
export function getModelClient(): ModelClient {
  return resolveRoute('assistant').client
}

/** For tests, which share one process. */
export function resetModelClient(): void {
  resetModelConfig()
}

/**
 * Is a key configured at all?
 *
 * Asked BEFORE building a prompt by the passes that have a real fallback
 * (P5-61's unranked candidate list): with no key the call is a guaranteed
 * failure, and paying to serialise 80 candidates into a message nobody will
 * send is just latency.
 *
 * It asks about the ASSISTANT ROUTE's provider rather than Anthropic's key
 * (P16-6): a server with every route on the co-op has no `ANTHROPIC_API_KEY`
 * and is correctly configured, and the old reading skipped every single-shot
 * pass on it.
 */
export function hasApiKey(): boolean {
  return hasKeyForRoute('assistant')
}

/** The answer as a single-shot JSON pass wants it. The adapter has already
 *  joined the text blocks and left the deliberation out; what is left is the
 *  whitespace a model puts around a code fence. */
export function textOf(response: ModelResponse): string {
  return response.text.trim()
}

/** Strip a ```json fence and any prose either side of the object. */
export function jsonObjectIn(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export interface AssistantCallInput {
  /** What to name in the warning when it fails ("link prune for <url>"). */
  label: string
  system: string
  user: string
  /** This pass's own ceiling. Absent means the `assistant` route's
   *  (`ASSISTANT_MAX_TOKENS`) — every pass today names its own, because each
   *  knows how long its answer is allowed to be. */
  maxTokens?: number
  /** Tests pass a fake; nothing else passes anything. */
  client?: ModelClient
  /** The acting user's IP, so the spend is attributed to them (P5-41). */
  clientIp?: string
  /** A model id, overriding `ASSISTANT_MODEL`. Provider-prefixed or bare. */
  model?: string
}

export interface AssistantAnswer {
  text: string
  /** Which model was ASKED, recorded alongside whatever it produced. */
  model: string
  /**
   * Why the model stopped. `max_tokens` is the one that matters: the answer
   * is a TRUNCATED document, so a JSON parse failure downstream is a cap
   * problem and not a model that ignored the schema.
   */
  stopReason: ModelStopReason
  /** What it cost. Settled against the budget here; carried out so P16-4 can
   *  record the cache reads the dashboard does not show yet. */
  usage: ModelUsage
}

/**
 * Why a model call could not be answered, in codes (P5-75, P16-5).
 *
 * The sentences below are for a log and an entry; this is for a wire. Only an
 * admin is shown it, and only because each case needs a different action: set
 * a key, fix the billing, wait for the next budget cycle, wait a minute, or
 * wait for the provider. Everyone else gets "the model is unavailable", which
 * is all they can act on.
 *
 * P16-5 added the last three. They are not cosmetic: a second provider means
 * a turn can FALL BACK (P16-6), and a caller can only decide that if a paused
 * budget, an unreachable provider and a timeout are told apart from "the
 * model refused this request", which no retry anywhere will fix.
 */
export type AssistantFailureCode =
  | 'no-key'
  | 'refused'
  | 'rate-limited'
  | 'model-error'
  | 'provider-budget'
  | 'provider-unavailable'
  | 'timeout'

/** The reasons that map to a code of their own; everything else is a
 *  `model-error`. Named because `failureCode` matches on them exactly. */
export const NO_KEY_REASON = 'no ANTHROPIC_API_KEY is configured'
export const REFUSED_REASON = 'the API key was refused'
export const RATE_LIMITED_REASON = 'the model was rate-limited'
export const PROVIDER_BUDGET_REASON = 'the provider’s budget for this cycle is spent'
export const OVERLOADED_REASON = 'the model was overloaded'
export const PROVIDER_UNAVAILABLE_REASON = 'the model provider is unavailable'
export const UNREACHABLE_REASON = 'could not reach the model'
export const TIMEOUT_REASON = 'the model call timed out'

export interface AssistantError {
  /** Short enough to store on an entry and show to a person. */
  error: string
  /** The same failure as a code, for a caller that has to branch on it. */
  code: AssistantFailureCode
}

export function isAssistantError(value: AssistantAnswer | AssistantError): value is AssistantError {
  return typeof (value as AssistantError).error === 'string'
}

/**
 * An SDK error in a few words a reader can act on.
 *
 * The raw message is a stack-adjacent sentence with a request id in it; what
 * the entry needs is "the model was rate-limited", so it can say so and a
 * person can press the button again in a minute.
 *
 * "No key" and "key refused" used to share one sentence. They are opposite
 * problems — one is an unconfigured server, the other is an account out of
 * credit — so they are told apart here, by the only thing that can tell them
 * apart: whether a key is set at all.
 */
export function failureReason(err: any): string {
  const status = Number(err?.status ?? err?.statusCode)
  const message = String(err?.message ?? err ?? '').slice(0, 200)
  // A paused budget, FIRST, because the gateway may well say it with a 401:
  // "the key is out of budget until the next cycle" is not "the key is wrong",
  // and only one of those is worth falling back for (P16-6).
  //
  // Inferred, not measured. P16-0 could not provoke a budget pause — the
  // co-op's terms say requests "pause until the next cycle" and nothing about
  // the wire (see specs/phase16-spec-inference-coop.md, "### The budget-pause
  // shape"). A 4xx naming a budget or an allowance is the shape to expect;
  // the first exhausted month replaces this guess. The word "credit" is
  // deliberately NOT here: Anthropic's own out-of-credit 400 says "credit
  // balance" and means "add money", which is the branch below.
  if (/budget|allowance/i.test(message)) return PROVIDER_BUDGET_REASON
  if (status === 401 || status === 403 || /authentication|api[- ]key|x-api-key|credential/i.test(message)) {
    return hasApiKey() ? REFUSED_REASON : NO_KEY_REASON
  }
  // Out of credit comes back as a 400 invalid_request_error, not an auth
  // status — but it is the account, not the request, that is the problem,
  // and the admin sentence ("check billing or the key") is the right one.
  if (/credit balance|billing|purchase credits|insufficient (credit|funds)|payment required/i.test(message) || status === 402) {
    return REFUSED_REASON
  }
  if (status === 429 || /rate.?limit|too many requests/i.test(message)) return RATE_LIMITED_REASON
  if (status === 529 || /overloaded/i.test(message)) return OVERLOADED_REASON
  // Any other 5xx: we reached the provider and it failed, which is neither a
  // bad request of ours nor a network we cannot cross. Before the 400 branch,
  // so a 503 whose body happens to say "exceeds" is still read by its status.
  if (status >= 500) return PROVIDER_UNAVAILABLE_REASON
  if (status === 400 || /invalid_request|too long|exceeds|max.?tokens/i.test(message)) {
    return `the request was refused: ${message}`
  }
  if (/timeout|timed out|ETIMEDOUT|abort/i.test(message)) return TIMEOUT_REASON
  // "Connection error." is how the OpenAI SDK words a dead socket; the rest
  // is how node words it underneath.
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed|network|connection error/i.test(message)) return UNREACHABLE_REASON
  return message || 'the model call failed'
}

/**
 * A `failureReason` sentence as a code. THE one place the two vocabularies
 * meet — Ask, the filing suggestion and the link prune all classify here, so
 * a new reason is added in one file and every surface says the same thing.
 */
export function failureCode(reason: string): AssistantFailureCode {
  if (reason === NO_KEY_REASON) return 'no-key'
  if (reason === REFUSED_REASON) return 'refused'
  if (reason === RATE_LIMITED_REASON) return 'rate-limited'
  if (reason === PROVIDER_BUDGET_REASON) return 'provider-budget'
  // Overloaded and unreachable used to be `model-error` alongside a refused
  // request. They are the opposite kind of failure — nothing about the
  // request is wrong, and asking a second provider the same thing works —
  // which is the distinction P16-6's fallback turns on.
  if (reason === OVERLOADED_REASON || reason === UNREACHABLE_REASON || reason === PROVIDER_UNAVAILABLE_REASON) {
    return 'provider-unavailable'
  }
  if (reason === TIMEOUT_REASON) return 'timeout'
  return 'model-error'
}

/** A thrown SDK error as both halves at once: the sentence we log and store,
 *  and the code an admin's browser branches on. */
export function failureOf(err: unknown): { reason: string; code: AssistantFailureCode } {
  const reason = failureReason(err)
  return { reason, code: failureCode(reason) }
}

/**
 * Ask once, metered. An `{ error }` when there was no answer we can use — no
 * key, a rate limit, a model error, or an empty body — with a reason short
 * enough for the caller to store and show.
 */
export async function callAssistant(input: AssistantCallInput): Promise<AssistantAnswer | AssistantError> {
  const route = resolveRoute('assistant')
  // The prefix is configuration, not a model name: `coop:tinfoil/glm-5.3`
  // reaches the wire as `tinfoil/glm-5.3`, and the route's own id already has.
  const model = input.model ? parseModelId(input.model).model : route.model
  const maxTokens = input.maxTokens ?? route.maxTokens
  const clientIp = input.clientIp || 'unknown'
  const reserved = estimateRequestTokens(input.user, maxTokens)
  reserveUsage(clientIp, reserved)
  try {
    const client = input.client ?? route.client
    const response = await client.complete({
      model,
      maxTokens,
      system: input.system,
      messages: [{ role: 'user', text: input.user }],
    })
    settleReservation(clientIp, reserved, response.usage.input + response.usage.output)
    const text = textOf(response)
    if (!text) {
      // Logged, because this case left no trace at all and cost an hour to
      // find: a reasoning model can spend the whole output budget on its
      // thinking block and emit no text block, which arrives here as an
      // ordinary `model-error` indistinguishable from a transport failure.
      // `stopReason` is the tell — `max_tokens` means raise the caller's cap.
      console.warn(
        `[library] the model answered with no text for ${input.label} — stopReason ${response.stopReason}, ` +
          `max_tokens ${maxTokens}`,
      )
      return { error: 'the model answered with nothing', code: 'model-error' }
    }
    return { text, model, stopReason: response.stopReason, usage: response.usage }
  } catch (err: any) {
    // No API key, a model error, a rate limit: the caller's real work stands,
    // the model's contribution simply is not there.
    settleReservation(clientIp, reserved, 0)
    const { reason, code } = failureOf(err)
    console.warn('[library] model unavailable for', input.label, '—', reason)
    return { error: reason, code }
  }
}
