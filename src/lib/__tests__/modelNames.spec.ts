import { describe, it, expect } from 'vitest'
import { displayNameFor, provenanceLine } from '../modelNames'
import type { ChatServed } from '../libraryChat'

/**
 * P16-13 — turning a `ChatServed` into the words a reader sees.
 */

describe('displayNameFor', () => {
  it('names every model the phase-16 spec lists', () => {
    expect(displayNameFor('claude-sonnet-5', 'anthropic')).toEqual({ model: 'Claude Sonnet 5', provider: 'Anthropic' })
    expect(displayNameFor('claude-haiku-4-5', 'anthropic')).toEqual({ model: 'Claude Haiku 4.5', provider: 'Anthropic' })
    expect(displayNameFor('tinfoil/deepseek-v4-1-flash', 'coop')).toEqual({
      model: 'DeepSeek v4.1 Flash',
      provider: 'Inference Co-op',
    })
    expect(displayNameFor('tinfoil/glm-5.3', 'coop').model).toBe('GLM 5.3')
    expect(displayNameFor('greenpt/glm-5.3', 'coop').model).toBe('GLM 5.3')
    expect(displayNameFor('tinfoil/gpt-oss-120b', 'coop').model).toBe('GPT-OSS 120B')
    expect(displayNameFor('regolo/mistral-small-4-119b', 'coop').model).toBe('Mistral Small 4')
    expect(displayNameFor('regolo/gemma4-31b', 'coop').model).toBe('Gemma 4')
  })

  it('falls back to the bare id for a model it has not named', () => {
    expect(displayNameFor('some-new-model', 'coop').model).toBe('some-new-model')
  })

  it('falls back to the bare id for a provider it has not named', () => {
    expect(displayNameFor('claude-sonnet-5', 'some-new-host').provider).toBe('some-new-host')
  })
})

describe('provenanceLine', () => {
  const served = (overrides: Partial<ChatServed> = {}): ChatServed => ({
    model: 'tinfoil/deepseek-v4-1-flash',
    provider: 'coop',
    servedModel: 'tinfoil/deepseek-v4-1-flash',
    servedProvider: 'coop',
    fellBack: false,
    ...overrides,
  })

  it('says who answered and their provider, on the ordinary path', () => {
    expect(provenanceLine(served())).toBe('Answered by DeepSeek v4.1 Flash via Inference Co-op')
  })

  it('names the provider Anthropic when that is who served it', () => {
    expect(
      provenanceLine(served({ servedModel: 'claude-sonnet-5', servedProvider: 'anthropic' })),
    ).toBe('Answered by Claude Sonnet 5 via Anthropic')
  })

  it('names the fallback and the pause, not the provider, on a fallback turn', () => {
    expect(
      provenanceLine(
        served({ servedModel: 'claude-sonnet-5', servedProvider: 'anthropic', fellBack: true }),
      ),
    ).toBe('Answered by Claude Sonnet 5 after a provider pause')
  })
})
