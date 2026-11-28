/**
 * Who answered, in words a reader can use (P16-13).
 *
 * `server/src/services/modelConfig.ts` records a `ModelProvenance` on every
 * answer — the model and provider that were asked, and the ones that
 * actually served it (`src/lib/libraryChat.ts`'s `ChatServed`). This file is
 * the client's own small table turning those ids into names, and the one
 * sentence `ChatMessageItem.vue` shows underneath an answer.
 *
 * `server/src/services/modelPrices.ts` is growing its own `displayNameFor`
 * at the same time, for the dashboard's own purposes. The two are read by
 * different processes for different readers and are kept independent on
 * purpose — this file does not import anything from `server/`.
 *
 * Not named `provenance.ts`: that path already belongs to the library's
 * data-provenance rules (derived vs. inferred fields, `mechanismOf`) and is
 * mirrored by `server/src/services/provenance.ts`'s own test. This is an
 * unrelated kind of "who/what produced this" and gets its own name.
 *
 * The ids are the ones named in the phase-16 spec's models table
 * (`specs/phase16-spec-inference-coop.md`). An id not in the table is shown
 * as it is on the wire rather than hidden — an honest "we have not named
 * this one yet" beats a blank line.
 */
import type { ChatServed } from './libraryChat'

const MODEL_DISPLAY_NAMES: Record<string, string> = {
  'claude-sonnet-5': 'Claude Sonnet 5',
  'claude-haiku-4-5': 'Claude Haiku 4.5',
  'tinfoil/deepseek-v4-1-flash': 'DeepSeek v4.1 Flash',
  'tinfoil/glm-5.3': 'GLM 5.3',
  'greenpt/glm-5.3': 'GLM 5.3',
  'tinfoil/gpt-oss-120b': 'GPT-OSS 120B',
  'regolo/mistral-small-4-119b': 'Mistral Small 4',
  'regolo/gemma4-31b': 'Gemma 4',
}

const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  anthropic: 'Anthropic',
  coop: 'Inference Co-op',
}

export interface ProvenanceNames {
  model: string
  provider: string
}

/**
 * The reader-facing names for a served model and its provider.
 *
 * Both ids are looked up at once because the sentence always needs both —
 * there is no case where the model's name is shown without the provider's,
 * or the reverse.
 */
export function displayNameFor(servedModel: string, servedProvider: string): ProvenanceNames {
  return {
    model: MODEL_DISPLAY_NAMES[servedModel] ?? servedModel,
    provider: PROVIDER_DISPLAY_NAMES[servedProvider] ?? servedProvider,
  }
}

/**
 * The one line `ChatMessageItem` shows under an answer (spec §E, P16-13).
 *
 * A fallback turn names the model that actually wrote the answer and says
 * why it isn't the usual one — "a provider pause" is the honest, unalarming
 * word for a paused monthly budget, a rate limit, or a provider that was
 * briefly down (`server/src/services/modelConfig.ts`'s `FALLBACK_CODES`).
 * It does not also say "via <provider>": the reader does not need two
 * provider names in one sentence, and the fallback is always Anthropic in
 * this phase's configuration.
 */
export function provenanceLine(served: ChatServed): string {
  const { model, provider } = displayNameFor(served.servedModel, served.servedProvider)
  return served.fellBack ? `Answered by ${model} after a provider pause` : `Answered by ${model} via ${provider}`
}
