import { describe, it, expect } from 'vitest'

import type { ModelClient, ToolDefinition } from '../modelClient.js'

/**
 * The adapter against the real co-op gateway, and it is off unless you ask:
 *
 *     COOP_LIVE=1 npx vitest run src/services/providers/openaiCompat.live.test.ts
 *
 * `openaiCompat.test.ts` pins every mapping against shapes P16-0 recorded.
 * This proves the shapes are still what the gateway sends — four models, one
 * forced tool call each, a few cents a run. It replaces `scripts/coop-smoke.mts`,
 * which was the throwaway that found them in the first place.
 *
 * A failure here is as likely to mean "a model changed" as "we broke it",
 * which is exactly why it does not run in the ordinary suite. If it does
 * fail, the per-model line it logs is the evidence to paste into the spec's
 * findings section.
 */

const live = process.env.COOP_LIVE === '1'

// `.env` is read only for a live run: the adapter takes its key as an
// argument and reads no environment of its own, and an ordinary suite run
// should not quietly acquire the server's.
if (live) await import('dotenv/config')
const { createOpenAICompatModelClient } = await import('./openaiCompat.js')

const BASE_URL = process.env.INFERENCE_COOP_BASE_URL ?? 'https://gateway.inference.coop/v1'
const PROVIDER = 'inference-coop'

/** The four chat models P16-0 probed; all four returned structured calls. */
const MODELS = [
  'tinfoil/deepseek-v4-1-flash',
  'tinfoil/glm-5.3',
  'tinfoil/gpt-oss-120b',
  'regolo/mistral-small-4-119b',
] as const

/**
 * 600 at the least, and 800 here.
 *
 * P16-0's probe ran at 300 and watched GLM and GPT-OSS spend the entire cap
 * on reasoning before writing anything — reasoning is billed inside
 * `completion_tokens`, so a cap sized for Claude starves a model that thinks
 * out loud.
 */
const MAX_TOKENS = 800

const POPULATION_TOOL: ToolDefinition = {
  name: 'get_county_population',
  description: 'Look up the population of a United States county.',
  inputSchema: {
    type: 'object',
    properties: {
      state: { type: 'string', description: 'Two-letter state abbreviation, e.g. "TN".' },
      county: { type: 'string', description: 'County name without the word "County", e.g. "Shelby".' },
    },
    required: ['state', 'county'],
    additionalProperties: false,
  },
}

const TOOL_FORCING_PROMPT =
  'What is the population of Shelby County, TN? You must call the get_county_population ' +
  'tool to find out — do not guess or answer from memory.'

function coopClient(): ModelClient {
  const apiKey = (process.env.INFERENCE_COOP_API_KEY ?? '').trim()
  expect(apiKey, 'INFERENCE_COOP_API_KEY must be set in server/.env for a live run').not.toBe('')
  return createOpenAICompatModelClient({ baseURL: BASE_URL, apiKey, provider: PROVIDER })
}

describe.skipIf(!live)(`the adapter against ${BASE_URL}`, () => {
  for (const model of MODELS) {
    it(
      `${model} asks for the tool, in arguments we can read`,
      async () => {
        const response = await coopClient().complete({
          model,
          maxTokens: MAX_TOKENS,
          messages: [{ role: 'user', text: TOOL_FORCING_PROMPT }],
          tools: [POPULATION_TOOL],
        })

        console.log(
          `[live] ${model} → served ${response.model}, stop ${response.stopReason}, ` +
            `tokens ${response.usage.input}/${response.usage.output}` +
            `${response.usage.reasoning ? ` (${response.usage.reasoning} reasoning)` : ''}` +
            `${response.usage.cacheRead ? `, ${response.usage.cacheRead} cached` : ''}, ` +
            `reasoning ${response.reasoning ? `${response.reasoning.length} chars` : 'none'}, ` +
            `text ${JSON.stringify(response.text.slice(0, 80))}`,
        )

        expect(response.stopReason).toBe('tool_use')
        expect(response.toolCalls).toHaveLength(1)
        const call = response.toolCalls[0]
        expect(call.name).toBe('get_county_population')
        expect(call.argumentError).toBeUndefined()
        expect(Object.keys(call.input).sort()).toEqual(['county', 'state'])
        expect(String(call.input.state)).toMatch(/tn|tennessee/i)
        expect(String(call.input.county)).toMatch(/shelby/i)
        // Whatever prose came with the call, the deliberation is not in it.
        expect(response.text).not.toMatch(/<\/?think>/i)
        // P16-0 found the served model equal to the requested id on all four,
        // which is what lets P16-6 assert equality rather than alias rules.
        expect(response.model).toBe(model)
        expect(response.usage.input).toBeGreaterThan(0)
        expect(response.provider).toBe(PROVIDER)
      },
      90_000,
    )
  }
})
