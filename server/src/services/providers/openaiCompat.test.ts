import { describe, it, expect, afterEach } from 'vitest'
import OpenAI, {
  APIConnectionError,
  APIConnectionTimeoutError,
  AuthenticationError,
  InternalServerError,
  PermissionDeniedError,
  RateLimitError,
} from 'openai'
import type { ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions'

import { createOpenAICompatModelClient } from './openaiCompat.js'
import { failureOf } from '../assistantCall.js'
import type { ModelRequest } from '../modelClient.js'

/**
 * P16-5: every divergence between an OpenAI-compatible gateway and our own
 * types, pinned here.
 *
 * The shapes are not invented. They are what P16-0 measured against
 * https://gateway.inference.coop/v1 on 2026-11-27 (spec "## P16-0 findings"):
 * arguments as a JSON string, opaque ids in two different styles, prose and a
 * tool call in one message from DeepSeek, `content: null` from the other
 * three, `reasoning_content` on three of four, and a `usage` whose `_details`
 * objects are present, partial or missing depending on the model.
 *
 * The fake is a plain object with one method, the way `anthropic.test.ts`
 * fakes its SDK: nothing here constructs a real client and nothing here
 * reaches the network. The live proof is `openaiCompat.live.test.ts`.
 */

type CreateParams = ChatCompletionCreateParamsNonStreaming

const PROVIDER = 'inference-coop'
const MODEL = 'tinfoil/deepseek-v4-1-flash'

function fakeClient(reply: unknown): { client: OpenAI; calls: CreateParams[] } {
  const calls: CreateParams[] = []
  const client = {
    chat: {
      completions: {
        create: async (params: CreateParams) => {
          calls.push(params)
          if (reply instanceof Error) throw reply
          return reply
        },
      },
    },
  } as unknown as OpenAI
  return { client, calls }
}

/** One message, one text answer, the usage every model sends. */
const ANSWER = {
  id: 'chatcmpl-1',
  object: 'chat.completion',
  created: 1764200000,
  model: MODEL,
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content: 'two sentences', refusal: null },
      finish_reason: 'stop',
      logprobs: null,
    },
  ],
  usage: { prompt_tokens: 120, completion_tokens: 34, total_tokens: 154 },
}

/** An answer whose message is `fields`, everything else as ANSWER. */
function answerWith(message: Record<string, unknown>, finishReason: unknown = 'stop', rest: Record<string, unknown> = {}) {
  return {
    ...ANSWER,
    choices: [{ index: 0, message: { role: 'assistant', refusal: null, ...message }, finish_reason: finishReason, logprobs: null }],
    ...rest,
  }
}

async function send(request: Partial<ModelRequest> = {}, reply: unknown = ANSWER) {
  const { client, calls } = fakeClient(reply)
  const response = await createOpenAICompatModelClient({
    baseURL: 'https://gateway.example.test/v1',
    apiKey: 'not-a-real-key',
    provider: PROVIDER,
    client,
  }).complete({
    model: MODEL,
    maxTokens: 600,
    messages: [{ role: 'user', text: 'hello' }],
    ...request,
  })
  return { response, params: calls[0], calls }
}

describe('the request', () => {
  it('carries the model, the cap and the system prompt as a message of its own', async () => {
    const { params } = await send({ system: 'be brief' })
    expect(params.model).toBe(MODEL)
    expect(params.max_tokens).toBe(600)
    // The one divergence that cannot be anywhere else: Anthropic takes a
    // `system` parameter, this takes a leading message.
    expect(params.messages).toEqual([
      { role: 'system', content: 'be brief' },
      { role: 'user', content: 'hello' },
    ])
  })

  it('leaves out what was not asked for, rather than sending empty fields', async () => {
    const { params } = await send()
    expect(params.messages).toEqual([{ role: 'user', content: 'hello' }])
    expect('tools' in params).toBe(false)
    // Streaming is the loop's to ask for, and the loop cannot read it yet.
    expect('stream' in params).toBe(false)
  })

  it('renders a tool table as OpenAI names it', async () => {
    const { params } = await send({
      tools: [
        {
          name: 'search_kb',
          description: 'Search the library.',
          inputSchema: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
        },
      ],
    })
    expect(params.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'search_kb',
          description: 'Search the library.',
          parameters: { type: 'object', properties: { q: { type: 'string' } }, required: ['q'] },
        },
      },
    ])
  })

  it('sends an assistant turn as its text plus tool calls whose arguments are a JSON string', async () => {
    const { params } = await send({
      messages: [
        { role: 'user', text: 'what is there?' },
        {
          role: 'assistant',
          text: 'Let me look.',
          reasoning: 'a long deliberation',
          toolCalls: [{ id: 'chatcmpl-tool-abc', name: 'list_topics', input: { limit: 5 } }],
        },
      ],
    })
    // The deliberation is NOT replayed: no gateway accepts `reasoning_content`
    // back on the way in, and a model that reads its own thinking as prose
    // starts answering it.
    expect(params.messages[1]).toEqual({
      role: 'assistant',
      content: 'Let me look.',
      tool_calls: [
        { id: 'chatcmpl-tool-abc', type: 'function', function: { name: 'list_topics', arguments: '{"limit":5}' } },
      ],
    })
  })

  it('sends an assistant turn with no tool calls as plain content, and a textless one as null', async () => {
    const { params } = await send({
      messages: [
        { role: 'user', text: 'hi' },
        { role: 'assistant', text: 'Two sentences.' },
        { role: 'user', text: 'and now?' },
        { role: 'assistant', toolCalls: [{ id: 'iA0KnF49d', name: 'one', input: {} }] },
      ],
    })
    expect(params.messages[1]).toEqual({ role: 'assistant', content: 'Two sentences.' })
    expect(params.messages[3]).toEqual({
      role: 'assistant',
      content: null,
      tool_calls: [{ id: 'iA0KnF49d', type: 'function', function: { name: 'one', arguments: '{}' } }],
    })
  })

  it('answers every tool result with its own role:"tool" message, in order, right after the assistant turn', async () => {
    const { params } = await send({
      messages: [
        { role: 'user', text: 'both please' },
        {
          role: 'assistant',
          toolCalls: [
            { id: 'a', name: 'one', input: {} },
            { id: 'b', name: 'two', input: {} },
          ],
        },
        {
          role: 'tool_results',
          results: [
            { toolCallId: 'a', content: 'first' },
            // No error flag exists on the wire here, and none is invented:
            // the loop already writes error text a model can read.
            { toolCallId: 'b', content: 'that tool refused the arguments', isError: true },
          ],
        },
      ],
    })
    expect(params.messages).toHaveLength(4)
    expect(params.messages.slice(2)).toEqual([
      { role: 'tool', tool_call_id: 'a', content: 'first' },
      { role: 'tool', tool_call_id: 'b', content: 'that tool refused the arguments' },
    ])
  })
})

describe('the response', () => {
  it('reads the text and names who answered', async () => {
    const { response } = await send()
    expect(response.text).toBe('two sentences')
    expect(response.toolCalls).toEqual([])
    expect(response.reasoning).toBeUndefined()
    expect(response.stopReason).toBe('end')
    expect(response.model).toBe(MODEL)
    expect(response.provider).toBe(PROVIDER)
  })

  it('records the served model, whatever it says, and falls back to the one we asked for', async () => {
    // A gateway can reroute. The adapter does not argue with it; the caller
    // compares (P16-6).
    const rerouted = await send({}, { ...ANSWER, model: 'tinfoil/glm-5.3' })
    expect(rerouted.response.model).toBe('tinfoil/glm-5.3')
    const silent = await send({}, { ...ANSWER, model: undefined })
    expect(silent.response.model).toBe(MODEL)
  })

  it('parses tool-call arguments and keeps a malformed one with an argumentError', async () => {
    const { response } = await send(
      {},
      answerWith(
        {
          content: null,
          tool_calls: [
            {
              id: 'chatcmpl-tool-1',
              type: 'function',
              function: { name: 'search_kb', arguments: '{"q":"heirs property","limit":5}' },
            },
            { id: 'iA0KnF49d', type: 'function', function: { name: 'zoom_to_county', arguments: '{"geoid": "470' } },
          ],
        },
        'tool_calls',
      ),
    )
    expect(response.stopReason).toBe('tool_use')
    expect(response.toolCalls).toHaveLength(2)
    expect(response.toolCalls[0]).toEqual({
      id: 'chatcmpl-tool-1',
      name: 'search_kb',
      input: { q: 'heirs property', limit: 5 },
    })
    // Kept, not dropped: `{}` fails the caller's zod check, the model is told,
    // and it writes the arguments again. Both id styles P16-0 saw survive.
    expect(response.toolCalls[1]).toMatchObject({ id: 'iA0KnF49d', name: 'zoom_to_county', input: {} })
    expect(response.toolCalls[1].argumentError).toMatch(/not readable JSON/i)
    expect(response.toolCalls[1].argumentError).toContain('{"geoid": "470')
  })

  it('refuses arguments that are valid JSON but not an object', async () => {
    const { response } = await send(
      {},
      answerWith(
        { content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'one', arguments: '["heirs property"]' } }] },
        'tool_calls',
      ),
    )
    expect(response.toolCalls[0].input).toEqual({})
    expect(response.toolCalls[0].argumentError).toMatch(/not an object/i)
  })

  it('reads a no-argument call sent as an empty string as no arguments, not an error', async () => {
    const { response } = await send(
      {},
      answerWith({ content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'list_topics', arguments: '' } }] }, 'tool_calls'),
    )
    expect(response.toolCalls).toEqual([{ id: 't1', name: 'list_topics', input: {} }])
  })

  it('keeps prose AND the tool call that came with it (the DeepSeek shape)', async () => {
    const { response } = await send(
      {},
      answerWith(
        {
          content: "I'll look that up for you.\n\n",
          reasoning_content: 'The user wants a population. There is a tool for that.',
          tool_calls: [
            {
              id: 'chatcmpl-tool-9',
              type: 'function',
              function: { name: 'get_county_population', arguments: '{"state":"TN","county":"Shelby"}' },
            },
          ],
        },
        'tool_calls',
      ),
    )
    expect(response.text).toBe("I'll look that up for you.")
    expect(response.toolCalls).toHaveLength(1)
    expect(response.reasoning).toBe('The user wants a population. There is a tool for that.')
    expect(response.stopReason).toBe('tool_use')
  })

  it('reads content:null with tool calls as empty text (GLM, GPT-OSS, Mistral)', async () => {
    const { response } = await send(
      {},
      answerWith({ content: null, tool_calls: [{ id: 't1', type: 'function', function: { name: 'one', arguments: '{}' } }] }, 'tool_calls'),
    )
    expect(response.text).toBe('')
    expect(response.toolCalls).toHaveLength(1)
  })

  it('takes reasoning from reasoning_content and leaves the answer alone', async () => {
    const { response } = await send({}, answerWith({ content: 'No, 1087 is prime.', reasoning_content: 'Try 2, 3, 5, 7… none divide it.' }))
    expect(response.text).toBe('No, 1087 is prime.')
    expect(response.reasoning).toBe('Try 2, 3, 5, 7… none divide it.')
  })

  it('strips a leading <think> span out of the text and keeps it as reasoning', async () => {
    const { response } = await send({}, answerWith({ content: '<think>plan…</think>Here is the answer.' }))
    expect(response.text).toBe('Here is the answer.')
    expect(response.reasoning).toBe('plan…')
  })

  it('strips an UNTERMINATED <think> too, leaving no text rather than leaking the thinking', async () => {
    // The co-op's own client guide documents this leakage mode; P16-0 saw it
    // on no model. Defensive, and cheap.
    const { response } = await send({}, answerWith({ content: '<think>I should start by searching the library, and then' }, 'length'))
    expect(response.text).toBe('')
    expect(response.reasoning).toBe('I should start by searching the library, and then')
    expect(response.stopReason).toBe('max_tokens')
  })

  it('keeps both channels when a model sends reasoning_content AND a think span', async () => {
    const { response } = await send({}, answerWith({ content: '<think>second thoughts</think>Done.', reasoning_content: 'first thoughts' }))
    expect(response.text).toBe('Done.')
    expect(response.reasoning).toBe('first thoughts\nsecond thoughts')
  })

  it('leaves a <think> that is not at the start of the answer where it is', async () => {
    // Prose about thinking is prose. Only a LEADING span is a leak.
    const { response } = await send({}, answerWith({ content: 'The tag <think> is how some models leak reasoning.' }))
    expect(response.text).toBe('The tag <think> is how some models leak reasoning.')
    expect(response.reasoning).toBeUndefined()
  })

  it('maps every finish_reason, and anything new to "other"', async () => {
    const of = async (finish: unknown) => (await send({}, answerWith({ content: 'x' }, finish))).response.stopReason
    expect(await of('tool_calls')).toBe('tool_use')
    expect(await of('stop')).toBe('end')
    expect(await of('length')).toBe('max_tokens')
    expect(await of('content_filter')).toBe('refusal')
    expect(await of('function_call')).toBe('other')
    expect(await of(null)).toBe('other')
    const absent = await send({}, { ...ANSWER, choices: [{ index: 0, message: { role: 'assistant', content: 'x', refusal: null }, logprobs: null }] })
    expect(absent.response.stopReason).toBe('other')
  })

  it('counts the tokens a model reports, cache reads and reasoning included', async () => {
    const { response } = await send({}, {
      ...ANSWER,
      usage: {
        prompt_tokens: 900,
        completion_tokens: 420,
        total_tokens: 1320,
        prompt_tokens_details: { cached_tokens: 800 },
        // Tinfoil sends a non-standard `created_cache_tokens` beside it; we
        // do not record what we cannot price.
        created_cache_tokens: 64,
        completion_tokens_details: { reasoning_tokens: 380 },
      },
    })
    expect(response.usage).toEqual({ input: 900, output: 420, cacheRead: 800, reasoning: 380 })
  })

  it('reads a usage with no _details objects at all (GPT-OSS)', async () => {
    const { response } = await send({}, { ...ANSWER, usage: { prompt_tokens: 61, completion_tokens: 12, total_tokens: 73 } })
    expect(response.usage).toEqual({ input: 61, output: 12 })
  })

  it('does not record a zero as a count (Mistral reports reasoning_tokens: 0)', async () => {
    const { response } = await send({}, {
      ...ANSWER,
      usage: {
        prompt_tokens: 61,
        completion_tokens: 12,
        total_tokens: 73,
        completion_tokens_details: { reasoning_tokens: 0 },
        prompt_tokens_details: { cached_tokens: 0 },
      },
    })
    expect(response.usage).toEqual({ input: 61, output: 12 })
  })

  it('reads an answer with no usage, no choices and no model without throwing', async () => {
    const { response } = await send({}, { id: 'chatcmpl-x', object: 'chat.completion', created: 1, choices: [] })
    expect(response).toMatchObject({
      text: '',
      toolCalls: [],
      stopReason: 'other',
      usage: { input: 0, output: 0 },
      model: MODEL,
      provider: PROVIDER,
    })
  })
})

describe('a failed call', () => {
  // `failureOf` tells "no key" from "key refused" by whether a key is set, and
  // the key it looks at is still Anthropic's until P16-6 configures routes.
  const KEY = process.env.ANTHROPIC_API_KEY
  afterEach(() => {
    if (KEY === undefined) delete process.env.ANTHROPIC_API_KEY
    else process.env.ANTHROPIC_API_KEY = KEY
  })

  function headers(): Headers {
    return new Headers({ 'content-type': 'application/json' })
  }

  /** The 401 body P16-0 recorded, verbatim. */
  const COOP_401 = { message: 'Authentication Error, Invalid API key provided.', type: 'token_not_found_in_db', param: 'key', code: '401' }

  it('throws what the SDK threw, so one classifier reads every provider', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key-not-real'
    const thrown = new AuthenticationError(401, COOP_401, undefined, headers())
    await expect(send({}, thrown)).rejects.toBe(thrown)
  })

  it('gives failureOf an error it can name, for every class the SDK throws', async () => {
    process.env.ANTHROPIC_API_KEY = 'test-key-not-real'
    const cases: Array<[Error, string]> = [
      [new AuthenticationError(401, COOP_401, undefined, headers()), 'refused'],
      [new PermissionDeniedError(403, { message: 'Forbidden' }, undefined, headers()), 'refused'],
      [new RateLimitError(429, { message: 'Rate limit reached' }, undefined, headers()), 'rate-limited'],
      // Inferred, not observed — see the code comment in `failureReason`.
      [new AuthenticationError(401, { message: 'Monthly budget exceeded for this key' }, undefined, headers()), 'provider-budget'],
      [new InternalServerError(503, { message: 'Service Unavailable' }, undefined, headers()), 'provider-unavailable'],
      [new APIConnectionError({ message: 'Connection error.' }), 'provider-unavailable'],
      [new APIConnectionTimeoutError({ message: 'Request timed out.' }), 'timeout'],
    ]
    for (const [error, code] of cases) {
      await expect(send({}, error)).rejects.toBe(error)
      expect(failureOf(error).code, `${error.constructor.name} → ${code}`).toBe(code)
    }
  })

  it('says "no key" rather than "refused" when nothing is configured', async () => {
    delete process.env.ANTHROPIC_API_KEY
    const thrown = new AuthenticationError(401, { message: 'Authentication Error, No api key passed in.', type: 'auth_error' }, undefined, headers())
    await expect(send({}, thrown)).rejects.toBe(thrown)
    expect(failureOf(thrown).code).toBe('no-key')
  })
})
