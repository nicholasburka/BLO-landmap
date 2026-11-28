/**
 * Environment the harness needs BEFORE the app's modules load (P16-11).
 *
 * This file has no imports on purpose, and it is the **first** import of
 * every file under `eval/chat/` that reaches into `src/`. The reason is one
 * line in `mcpTools.ts`:
 *
 *     ...(isBraveSearchConfigured() ? [ { name: 'web_search', … } ] : [])
 *
 * `MCP_TOOLS` is a module-level array, so whether `web_search` is in the tool
 * table at all is decided once, when `mcpTools.ts` is evaluated. A harness
 * that set the key in a `beforeAll` would boot a table with no web tools in
 * it and then score ten web cases as `unknown_tool` — the grader would be
 * right and the measurement would be meaningless. ES module bodies run in
 * import order, so being first in the list is what makes this early enough.
 *
 * The key is a placeholder, never a credential: every outbound call in an
 * eval run is served from `fixtures/` by the routing `fetch` in
 * `fixtures.ts`, which refuses any URL it has no recording for. `capture.ts`
 * loads `.env` before this file and the real key wins there — `??=` fills a
 * gap, it never overwrites.
 *
 * `assertWebToolsPresent()` is the backstop: if a future edit puts an import
 * of `src/` above this one in some file, the table loses `web_search` and
 * that function says so in a sentence, rather than a run reporting a model
 * that cannot search.
 */

/** What the eval's `BRAVE_SEARCH_API_KEY` is when `.env` has none. Not a key:
 *  the routing fetch never sends it anywhere. */
export const FIXTURE_SEARCH_KEY = 'eval-fixture-key-no-request-leaves-this-process'

process.env.BRAVE_SEARCH_API_KEY ||= FIXTURE_SEARCH_KEY
// Required at import time by the session layer the MCP tool handlers reach
// through. Nothing in an eval run signs anything; it is a boot precondition,
// and `library.ts` sets the same default for the same reason.
process.env.SESSION_HMAC_SECRET ||= 'eval-harness-secret-0123456789abcdef0123'

/** Tools whose presence in `chatTools()` depends on an env var rather than on
 *  the case's situation, and which the corpus needs. */
export const ENV_GATED_TOOLS = ['web_search'] as const

/**
 * Refuse to run with a tool table the corpus cannot be scored against.
 *
 * Called by `bootEvalLibrary`, so every entry point — the runner, both
 * offline tests — gets the check without having to remember it.
 */
export function assertWebToolsPresent(toolNames: string[]): void {
  const missing = ENV_GATED_TOOLS.filter(name => !toolNames.includes(name))
  if (!missing.length) return
  throw new Error(
    `the tool table has no ${missing.join(', ')}, so the web cases cannot be scored — ` +
      "eval/chat/evalEnv.js must be the FIRST import of every eval/chat file that imports from src/, " +
      'because mcpTools.ts decides at module load whether web_search exists',
  )
}
