import { describe, it, expect } from 'vitest'

import { MAP_TOOL_DEFINITIONS } from './mapToolDefinitions.js'

/**
 * The four map tools' own words (P14-2, calibrated in P16-27).
 *
 * Two of the five gaps the 2026-11-28 DeepSeek run left standing were
 * failures of these descriptions rather than of the loop:
 *
 *  - `payload` 67%: `set-nine-states-one-call` asks for the top 3 in each of
 *    nine states and the model calls `set_query_state` with
 *    `regionStates: ["AL"]`. Both traces show the same shape — one state,
 *    then no second call at all: it spends the rest of the turn hunting for a
 *    per-state ranking that does not exist and answers with a gap. The rule
 *    "never call this multiple times to expand a region" was already there;
 *    what was missing was a worked multi-state argument and the fact that one
 *    ranking covers every state passed.
 *  - `required_tools` 93%: `map-top5-homeownership-zoom` ("show me the top 5
 *    for homeownership, then zoom to #1") calls `set_query_state` and stops,
 *    three of three. Nothing said that moving the map to one county is a
 *    second call.
 */
describe('the map tools say how to use them (P16-27)', () => {
  const describedAs = (name: string) => MAP_TOOL_DEFINITIONS.find(t => t.name === name)!.description

  it('shows set_query_state a multi-state argument, and says a second call replaces the first', () => {
    const description = describedAs('set_query_state')
    expect(description).toContain('regionStates: ["GA","AL","MS"]')
    expect(description).toMatch(/every state in one call; a second call replaces the first/)
    // One ranking across the states passed — not one ranking per state, which
    // is what the model went looking for after its single-state call.
    expect(description).toMatch(/One ranking across every state you pass, not one per state/)
  })

  it('says set_query_state ranks but never moves the map', () => {
    const description = describedAs('set_query_state')
    expect(description).toMatch(/It never moves the map/)
    expect(description).toMatch(/zoom to #1.*is a second call, zoom_to_county/)
  })

  it('says zoom_to_county is the call that follows a ranking', () => {
    const description = describedAs('zoom_to_county')
    expect(description).toMatch(/after set_query_state has ranked/)
    expect(description).toMatch(/separate call/)
  })

  it('keeps the four tools and their required arguments', () => {
    expect(MAP_TOOL_DEFINITIONS.map(t => t.name)).toEqual([
      'show_layer',
      'zoom_to_county',
      'show_county_details',
      'set_query_state',
    ])
    const schema = MAP_TOOL_DEFINITIONS.find(t => t.name === 'set_query_state')!.inputSchema as {
      required?: string[]
      properties?: Record<string, unknown>
    }
    expect(schema.required).toEqual(['layers', 'explanation'])
    expect(Object.keys(schema.properties ?? {})).toContain('regionStates')
  })
})
