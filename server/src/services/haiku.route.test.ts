import { describe, it, expect, afterEach } from 'vitest'

import { fakeModelClient, textTurn, toolTurn, FAKE_MODEL, FAKE_PROVIDER } from '../testutils/fakeModelClient.js'
import type { PublicChatMessage } from './publicChatBlocks.js'

/**
 * P16-6 — the public map asks the `public_chat` route: `PUBLIC_CHAT_MODEL`
 * moves it and `PUBLIC_CHAT_MAX_TOKENS` caps it.
 */
const { chatHaiku } = await import('./haiku.js')
const { resetModelConfig } = await import('./modelConfig.js')

afterEach(() => {
  delete process.env.PUBLIC_CHAT_MODEL
  delete process.env.PUBLIC_CHAT_MAX_TOKENS
  resetModelConfig()
})

const HISTORY: PublicChatMessage[] = [{ role: 'user', content: 'top 5 affordable counties in Tennessee' }]

describe('the public map’s route', () => {
  it('defaults to Haiku and its cap', async () => {
    const { client, calls } = fakeModelClient(textTurn('Here are five.'))
    await chatHaiku(HISTORY, undefined, [], client)
    expect(calls[0]).toMatchObject({ model: 'claude-haiku-4-5', maxTokens: 2_048 })
  })

  it('moves with PUBLIC_CHAT_MODEL and is capped by PUBLIC_CHAT_MAX_TOKENS', async () => {
    process.env.PUBLIC_CHAT_MODEL = 'coop:tinfoil/glm-5.3'
    process.env.PUBLIC_CHAT_MAX_TOKENS = '6000'
    process.env.INFERENCE_COOP_API_KEY = 'coop-key-not-real'
    const { client, calls } = fakeModelClient(textTurn('Here are five.'))
    await chatHaiku(HISTORY, undefined, [], client)
    // The prefix is configuration; the wire gets the canonical id.
    expect(calls[0]).toMatchObject({ model: 'tinfoil/glm-5.3', maxTokens: 6_000 })
    delete process.env.INFERENCE_COOP_API_KEY
  })

  // P16-4b: `served`/`usage` say who actually answered, so a fallback round
  // is billed and logged under the model that served it.
  it('reports served provenance and the usage breakdown', async () => {
    const chatUsage = { input: 211, output: 32, cacheRead: 7, reasoning: 3 }
    const { client } = fakeModelClient(textTurn('Here are five.', chatUsage))
    const chatResult = await chatHaiku(HISTORY, undefined, [], client)
    expect(chatResult.served).toEqual({
      model: 'claude-haiku-4-5',
      provider: 'anthropic',
      servedModel: FAKE_MODEL,
      servedProvider: FAKE_PROVIDER,
      fellBack: false,
    })
    expect(chatResult.usage).toEqual(chatUsage)
  })
})

describe('a logged-in reader on the public map (RF-4)', () => {
  const HELD = [
    {
      id: 'internal-broadband-county',
      name: 'Broadband availability',
      geometry: 'county',
      dataType: 'percentage',
      direction: 'higher_better',
      unit: '%',
    },
  ] as never[]

  it('is offered list_layers and get_layer, and a lookup is answered here before the browser hears anything', async () => {
    const { client, calls } = fakeModelClient(
      toolTurn('get_layer', { id: 'internal-no-such-layer' }),
      textTurn('Broadband is the one to use.'),
    )
    const result = await chatHaiku(HISTORY, undefined, HELD, client, { internalUser: true })
    expect(calls).toHaveLength(2)
    const offered = (calls[0].tools ?? []).map(t => t.name)
    expect(offered).toEqual(expect.arrayContaining(['list_layers', 'get_layer', 'set_query_state']))
    expect(calls[0].system).toContain('list_layers(topic=')
    // The second call carries the lookup and its answer.
    const roles = calls[1].messages.map(m => m.role)
    expect(roles.slice(-2)).toEqual(['assistant', 'tool_results'])
    expect(result.message.content).toEqual([{ type: 'text', text: 'Broadband is the one to use.' }])
    // Both passes are billed.
    expect(result.usedTokens).toBe(result.inputTokens + result.outputTokens)
    expect(result.inputTokens).toBeGreaterThan(0)
  })

  it('withdraws the lookups on the last pass, so the browser is never handed one', async () => {
    const { client, calls } = fakeModelClient(
      toolTurn('get_layer', { id: 'internal-a' }),
      toolTurn('get_layer', { id: 'internal-b' }),
      toolTurn('get_layer', { id: 'internal-c' }),
      textTurn('Done.'),
    )
    await chatHaiku(HISTORY, undefined, HELD, client, { internalUser: true })
    expect(calls).toHaveLength(4)
    expect((calls[3].tools ?? []).map(t => t.name)).not.toContain('get_layer')
  })

  it('offers a logged-out reader neither tool', async () => {
    const { client, calls } = fakeModelClient(textTurn('Here are five.'))
    await chatHaiku(HISTORY, undefined, [], client)
    const offered = (calls[0].tools ?? []).map(t => t.name)
    expect(offered).not.toContain('list_layers')
    expect(offered).not.toContain('get_layer')
    expect(calls[0].system).not.toContain('Internal data layers')
  })
})
