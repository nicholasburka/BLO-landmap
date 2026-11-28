import { describe, it, expect } from 'vitest'
import { modelResponseToPublicMessage, publicHistoryToModelMessages, type PublicChatMessage } from './publicChatBlocks.js'
import type { ModelResponse } from './modelClient.js'

/**
 * P16-3 — the two pure functions behind `haiku.ts`'s `chatHaiku`:
 * the posted history going IN to a `ModelClient.complete` call, and what the
 * model answered coming back OUT as the wire shape `useChat.ts` already
 * speaks. Nothing here touches a model; `haiku.ts` is where that is wired.
 */

function response(fields: Partial<ModelResponse>): ModelResponse {
  return {
    text: '',
    toolCalls: [],
    stopReason: 'end',
    usage: { input: 10, output: 5 },
    model: 'fake-model',
    provider: 'fake',
    ...fields,
  }
}

describe('modelResponseToPublicMessage', () => {
  it('turns a plain answer into one text block and end_turn', () => {
    const out = modelResponseToPublicMessage(response({ text: 'Here is your answer.', stopReason: 'end' }))
    expect(out.message.content).toEqual([{ type: 'text', text: 'Here is your answer.' }])
    expect(out.message.stop_reason).toBe('end_turn')
    expect(out.stopReason).toBe('end_turn')
  })

  it('carries a tool_use block with id/name/input, byte-identical in shape to the SDK block', () => {
    const out = modelResponseToPublicMessage(
      response({
        toolCalls: [{ id: 't1', name: 'set_query_state', input: { layers: [] } }],
        stopReason: 'tool_use',
      }),
    )
    expect(out.message.content).toEqual([
      { type: 'tool_use', id: 't1', name: 'set_query_state', input: { layers: [] } },
    ])
    expect(out.message.stop_reason).toBe('tool_use')
  })

  it('carries text AND two tool calls from the same round, text first', () => {
    const out = modelResponseToPublicMessage(
      response({
        text: "I'll look that up for you.",
        toolCalls: [
          { id: 't1', name: 'zoom_to_county', input: { county_name: 'Shelby', state: 'TN' } },
          { id: 't2', name: 'set_query_state', input: { layers: [] } },
        ],
        stopReason: 'tool_use',
      }),
    )
    expect(out.message.content).toEqual([
      { type: 'text', text: "I'll look that up for you." },
      { type: 'tool_use', id: 't1', name: 'zoom_to_county', input: { county_name: 'Shelby', state: 'TN' } },
      { type: 'tool_use', id: 't2', name: 'set_query_state', input: { layers: [] } },
    ])
  })

  it('passes every other stop reason through unchanged', () => {
    expect(modelResponseToPublicMessage(response({ stopReason: 'max_tokens' })).stopReason).toBe('max_tokens')
    expect(modelResponseToPublicMessage(response({ stopReason: 'refusal' })).stopReason).toBe('refusal')
    expect(modelResponseToPublicMessage(response({ stopReason: 'other' })).stopReason).toBe('other')
  })
})

describe('publicHistoryToModelMessages', () => {
  it('reads a plain user turn as user text', () => {
    const history: PublicChatMessage[] = [{ role: 'user', content: 'top 5 affordable counties in Tennessee' }]
    expect(publicHistoryToModelMessages(history)).toEqual([
      { role: 'user', text: 'top 5 affordable counties in Tennessee' },
    ])
  })

  it('reads an assistant turn with text and two tool_use blocks as one assistant message', () => {
    const history: PublicChatMessage[] = [
      {
        role: 'assistant',
        content: [
          { type: 'text', text: "I'll look that up for you." },
          { type: 'tool_use', id: 't1', name: 'zoom_to_county', input: { county_name: 'Shelby', state: 'TN' } },
          { type: 'tool_use', id: 't2', name: 'set_query_state', input: { layers: [] } },
        ],
      },
    ]
    expect(publicHistoryToModelMessages(history)).toEqual([
      {
        role: 'assistant',
        text: "I'll look that up for you.",
        toolCalls: [
          { id: 't1', name: 'zoom_to_county', input: { county_name: 'Shelby', state: 'TN' } },
          { id: 't2', name: 'set_query_state', input: { layers: [] } },
        ],
      },
    ])
  })

  it('reads an assistant turn with only tool_use blocks (no text) without an empty text field', () => {
    const history: PublicChatMessage[] = [
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'toggle_ranking_panel', input: { expanded: true } }] },
    ]
    const [message] = publicHistoryToModelMessages(history)
    expect(message).toEqual({
      role: 'assistant',
      toolCalls: [{ id: 't1', name: 'toggle_ranking_panel', input: { expanded: true } }],
    })
    expect(message).not.toHaveProperty('text')
  })

  it('reads a round of tool_result blocks as one tool_results message, carrying is_error', () => {
    const history: PublicChatMessage[] = [
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 't1', content: 'Zoomed to Shelby County, TN (GEOID 47157).' },
          { type: 'tool_result', tool_use_id: 't2', content: 'Unknown layer "made_up_layer".', is_error: true },
        ],
      },
    ]
    expect(publicHistoryToModelMessages(history)).toEqual([
      {
        role: 'tool_results',
        results: [
          { toolCallId: 't1', content: 'Zoomed to Shelby County, TN (GEOID 47157).' },
          { toolCallId: 't2', content: 'Unknown layer "made_up_layer".', isError: true },
        ],
      },
    ])
  })

  it('reads a full exchange in order: user text, assistant tool_use, user tool_result', () => {
    const history: PublicChatMessage[] = [
      { role: 'user', content: 'rank counties by homeownership' },
      {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 't1', name: 'set_query_state', input: { layers: [{ layerId: 'pct_homeowner', weight: 10 }] } }],
      },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Applied query state.' }],
      },
    ]
    expect(publicHistoryToModelMessages(history)).toEqual([
      { role: 'user', text: 'rank counties by homeownership' },
      {
        role: 'assistant',
        toolCalls: [{ id: 't1', name: 'set_query_state', input: { layers: [{ layerId: 'pct_homeowner', weight: 10 }] } }],
      },
      { role: 'tool_results', results: [{ toolCallId: 't1', content: 'Applied query state.' }] },
    ])
  })
})
