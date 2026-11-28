import { describe, it, expect } from 'vitest'
import type Anthropic from '@anthropic-ai/sdk'

import { createAnthropicModelClient } from './anthropic.js'
import type { ModelRequest } from '../modelClient.js'

/**
 * P16-1: the first adapter, which must change nothing.
 *
 * Everything the app used to know about Anthropic's wire shape lives here
 * now — the block kinds, the `stop_reason` vocabulary, the usage field names,
 * and the rule that every tool result travels in ONE user message. So this is
 * where those are pinned, against a fake SDK object rather than a network.
 */

type CreateParams = Anthropic.Messages.MessageCreateParamsNonStreaming

function fakeSdk(reply: unknown): { sdk: Anthropic; calls: CreateParams[] } {
  const calls: CreateParams[] = []
  const sdk = {
    messages: {
      create: async (params: CreateParams) => {
        calls.push(params)
        return reply
      },
    },
  } as unknown as Anthropic
  return { sdk, calls }
}

const ANSWER = {
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-sonnet-5-served',
  content: [{ type: 'text', text: 'two sentences' }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 120, output_tokens: 34 },
}

async function send(request: Partial<ModelRequest> = {}, reply: unknown = ANSWER) {
  const { sdk, calls } = fakeSdk(reply)
  const response = await createAnthropicModelClient(sdk).complete({
    model: 'claude-sonnet-5',
    maxTokens: 500,
    messages: [{ role: 'user', text: 'hello' }],
    ...request,
  })
  return { response, params: calls[0], calls }
}

describe('the request', () => {
  it('carries the model, the cap and the system prompt', async () => {
    const { params } = await send({ system: 'be brief' })
    expect(params.model).toBe('claude-sonnet-5')
    expect(params.max_tokens).toBe(500)
    expect(params.system).toBe('be brief')
    expect(params.messages).toEqual([{ role: 'user', content: 'hello' }])
  })

  it('leaves out what was not asked for, rather than sending empty fields', async () => {
    const { params } = await send()
    expect('system' in params).toBe(false)
    expect('tools' in params).toBe(false)
  })

  it('renders a tool table as Anthropic names it', async () => {
    const { params } = await send({
      tools: [{ name: 'search_kb', description: 'Search the library.', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }],
    })
    expect(params.tools).toEqual([
      { name: 'search_kb', description: 'Search the library.', input_schema: { type: 'object', properties: { q: { type: 'string' } } } },
    ])
  })

  it('sends an assistant turn as its text and its tool calls', async () => {
    const { params } = await send({
      messages: [
        { role: 'user', text: 'what is there?' },
        { role: 'assistant', text: 'Let me look.', toolCalls: [{ id: 'tu1', name: 'list_topics', input: { limit: 5 } }] },
      ],
    })
    expect(params.messages[1]).toEqual({
      role: 'assistant',
      content: [
        { type: 'text', text: 'Let me look.' },
        { type: 'tool_use', id: 'tu1', name: 'list_topics', input: { limit: 5 } },
      ],
    })
  })

  it('answers EVERY tool result in one user message (chatLoop.ts:741-745, now here)', async () => {
    const { params } = await send({
      messages: [
        { role: 'user', text: 'both please' },
        { role: 'assistant', toolCalls: [{ id: 'a', name: 'one', input: {} }, { id: 'b', name: 'two', input: {} }] },
        {
          role: 'tool_results',
          results: [
            { toolCallId: 'a', content: 'first' },
            { toolCallId: 'b', content: 'refused', isError: true },
          ],
        },
      ],
    })
    expect(params.messages).toHaveLength(3)
    expect(params.messages[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'a', content: 'first' },
        { type: 'tool_result', tool_use_id: 'b', content: 'refused', is_error: true },
      ],
    })
  })
})

describe('the response', () => {
  it('joins the text blocks and names who answered', async () => {
    const { response } = await send({}, { ...ANSWER, content: [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }] })
    expect(response.text).toBe('one\ntwo')
    expect(response.toolCalls).toEqual([])
    expect(response.model).toBe('claude-sonnet-5-served')
    expect(response.provider).toBe('anthropic')
  })

  it('reads tool calls and the deliberation that came with them', async () => {
    const { response } = await send({}, {
      ...ANSWER,
      content: [
        { type: 'thinking', thinking: 'a long deliberation', signature: 'sig' },
        { type: 'text', text: 'Looking.' },
        { type: 'tool_use', id: 'tu9', name: 'search_kb', input: { q: 'heirs property' } },
      ],
      stop_reason: 'tool_use',
    })
    expect(response.text).toBe('Looking.')
    expect(response.toolCalls).toEqual([{ id: 'tu9', name: 'search_kb', input: { q: 'heirs property' } }])
    expect(response.reasoning).toBe('a long deliberation')
    expect(response.stopReason).toBe('tool_use')
  })

  it('maps every stop reason, and anything new to "other"', async () => {
    const of = async (stop: unknown) => (await send({}, { ...ANSWER, stop_reason: stop })).response.stopReason
    expect(await of('end_turn')).toBe('end')
    expect(await of('tool_use')).toBe('tool_use')
    expect(await of('max_tokens')).toBe('max_tokens')
    expect(await of('refusal')).toBe('refusal')
    expect(await of('stop_sequence')).toBe('other')
    expect(await of('pause_turn')).toBe('other')
    expect(await of(null)).toBe('other')
  })

  it('counts the tokens, cache reads included', async () => {
    const { response } = await send({}, {
      ...ANSWER,
      usage: { input_tokens: 900, output_tokens: 120, cache_read_input_tokens: 800 },
    })
    expect(response.usage).toEqual({ input: 900, output: 120, cacheRead: 800 })
  })

  it('reads an answer with no usage and no stop reason without throwing', async () => {
    const { response } = await send({}, { content: [{ type: 'text', text: 'hi' }] })
    expect(response.usage).toEqual({ input: 0, output: 0 })
    expect(response.stopReason).toBe('other')
    expect(response.model).toBe('claude-sonnet-5')
  })

  it('is empty text, not a crash, when the whole cap went on thinking (P13-5)', async () => {
    const { response } = await send({}, {
      ...ANSWER,
      content: [{ type: 'thinking', thinking: '', signature: 'x' }],
      stop_reason: 'max_tokens',
      usage: { input_tokens: 30000, output_tokens: 1500 },
    })
    expect(response.text).toBe('')
    expect(response.toolCalls).toEqual([])
    expect(response.stopReason).toBe('max_tokens')
    expect(response.usage).toEqual({ input: 30000, output: 1500 })
  })
})
