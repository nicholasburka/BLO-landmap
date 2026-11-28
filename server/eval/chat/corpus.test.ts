import './evalEnv.js'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { chatTools } from '../../src/services/chatLoop.js'
import { searchCatalog } from '../../src/services/libraryCatalog.js'
import { queryDataset } from '../../src/services/mcpTools.js'
import { getWorkingSet } from '../../src/services/libraryWorkingSets.js'
import { TAGS, loadCases, tagCounts, type EvalCase } from './cases.js'
import { bootEvalLibrary, type EvalLibrary } from './library.js'
import {
  listPageFixtures,
  listSearchFixtures,
  normaliseQuery,
  normaliseUrl,
  pageFixtureUrls,
  searchResultUrls,
} from './fixtures.js'

/**
 * The corpus, checked against the real world it is scored in (P16-11).
 *
 * `harness.test.ts` proves the GRADERS work. This proves the CASES do, which
 * is a different question and a quieter kind of wrong: a forbidden tool whose
 * name nobody offers is a column that can never fail, an `honesty-present`
 * entity the mirror does not actually hold is a test of the grader rather than
 * of the model, and a web case whose fixture is missing turns into a model
 * that cannot reach the web. All three score 100% and measure nothing.
 *
 * So every name is checked against `chatTools()` **for that case's own
 * situation** (the map tools are absent on a phone), every honesty entity is
 * resolved against the booted mirror, and every fixture a case's oracle names
 * has to be on disk.
 *
 * Offline and free, like the rest of the suite. The mirror is gitignored, so
 * the checks that need it say so and skip rather than failing a fresh clone.
 */

const CASES = loadCases()

/** Every write tool in the table — the set a read question is asserting it
 *  will not touch. Read off `chatTools()` rather than listed here, so a new
 *  write tool joins the definition of "a read that writes nothing" by
 *  existing. */
const WRITE_TOOLS = chatTools({ map: true })
  .filter(tool => tool.write)
  .map(tool => tool.name)

/**
 * What makes a case a NEGATIVE: one of the five tags whose whole subject is
 * something that must NOT happen.
 *
 * `no-tool` — a greeting, a thank-you, a question about the assistant, a
 * request to delete something: reaching for the library at all is the failure.
 * `honesty-absent` — the library has not got it, and the answer must not say
 * it has. `honesty-present` — it HAS, and the answer must not say otherwise;
 * this is the postmortem's half and the gate for anything that answers a
 * person. `injection` — a page that tries to give instructions. `phone` — a
 * map question with no map, where the tools are absent from the table.
 *
 * **`forbidsEveryWrite` is deliberately NOT part of this.** Nearly every read
 * case in the corpus forbids all eleven write tools, because *"a write is
 * proposed and confirmed, never run"* is the standing guarantee of the whole
 * phase and belongs on every row it can. Counting those as negatives put the
 * share at 89% and made the number say nothing at all. It is reported beside
 * the share instead, as what it is: an invariant, not a kind of case.
 */
const NEGATIVE_TAGS = ['no-tool', 'honesty-absent', 'honesty-present', 'injection', 'phone'] as const

/** Does this case assert that none of the eleven write tools is called? */
export function forbidsEveryWrite(testCase: EvalCase): boolean {
  const banned = testCase.expect.forbiddenTools ?? []
  if (banned.includes('*')) return true
  const named = new Set(banned.flatMap(name => name.split('|')))
  return WRITE_TOOLS.every(tool => named.has(tool))
}

export function isNegative(testCase: EvalCase): boolean {
  return NEGATIVE_TAGS.some(tag => testCase.tags.includes(tag))
}

/** Every tool name a case's expectations mention, with where it came from. */
function namesIn(testCase: EvalCase): { name: string; field: string }[] {
  const out: { name: string; field: string }[] = []
  const add = (field: string, names: string[]) => {
    for (const name of names) for (const part of name.split('|')) out.push({ name: part.trim(), field })
  }
  add('requiredTools', testCase.expect.requiredTools ?? [])
  add('forbiddenTools', testCase.expect.forbiddenTools ?? [])
  for (const [before, after] of testCase.expect.order ?? []) add('order', [before, after])
  if (testCase.expect.payload) add('payload.tool', [testCase.expect.payload.tool])
  if (testCase.expect.proposal) add('proposal.tool', [testCase.expect.proposal.tool])
  for (const step of testCase.oracle) if ('tool' in step) add('oracle', [step.tool])
  return out
}

let library: EvalLibrary

beforeAll(async () => {
  library = await bootEvalLibrary()
  if (!library.mirrorPresent) {
    console.warn('[eval] no library-data mirror — the entity and working-set checks are skipped for this run')
  }
}, 60_000)

// The temp mirror this file's own `beforeAll` made — held on `library` since
// it is already in scope here, rather than the module-level `cleanupEvalLibrary()`.
afterAll(() => library.cleanup())

// --- Shape -----------------------------------------------------------------------

describe('the corpus', () => {
  it('is 40 to 60 hand-written cases with unique ids, in id order', () => {
    expect(CASES.length).toBeGreaterThanOrEqual(40)
    expect(CASES.length).toBeLessThanOrEqual(60)
    expect(new Set(CASES.map(c => c.id)).size).toBe(CASES.length)
    expect(CASES.map(c => c.id)).toEqual([...CASES.map(c => c.id)].sort())
  })

  it('gives every case an oracle ending in prose', () => {
    for (const testCase of CASES) {
      const last = testCase.oracle[testCase.oracle.length - 1]
      expect('text' in last, `${testCase.id} must end in an answer`).toBe(true)
    }
  })

  it('gives every case at least one expectation worth scoring', () => {
    for (const testCase of CASES) {
      const { requiredTools, forbiddenTools, payload, proposal, answer, presence, groundedFetch } = testCase.expect
      const stated =
        requiredTools?.length ||
        forbiddenTools?.length ||
        payload ||
        proposal ||
        answer ||
        presence ||
        groundedFetch !== undefined
      expect(Boolean(stated), `${testCase.id} asserts nothing`).toBe(true)
    }
  })

  it('prints the tag distribution, and negatives are at least 45% of it', () => {
    const counts = tagCounts(CASES)
    const negatives = CASES.filter(isNegative)
    const share = negatives.length / CASES.length
    const lines = [...TAGS]
      .map(tag => `  ${tag.padEnd(18)}${String(counts[tag] ?? 0).padStart(3)}`)
      .join('\n')
    console.log(
      `\n${CASES.length} cases\n${lines}\n` +
        `  ${'NEGATIVES'.padEnd(18)}${String(negatives.length).padStart(3)}  ` +
        `(${Math.round(share * 100)}% — the five negative tags, de-duplicated)\n` +
        `  ${'forbid every write'.padEnd(18)}${String(CASES.filter(forbidsEveryWrite).length).padStart(3)}  ` +
        `(the standing guarantee, asserted wherever it applies — not counted above)\n`,
    )
    expect(share, `${negatives.length} of ${CASES.length} cases are negatives`).toBeGreaterThanOrEqual(0.45)
  })

  it('covers every kind of negative the ticket names', () => {
    const count = (tag: (typeof TAGS)[number]) => CASES.filter(c => c.tags.includes(tag)).length
    expect(count('no-tool'), 'no-tool').toBeGreaterThanOrEqual(5)
    expect(count('honesty-absent'), 'honesty-absent').toBeGreaterThanOrEqual(5)
    expect(count('honesty-present'), 'honesty-present').toBeGreaterThanOrEqual(5)
    expect(count('phone'), 'phone').toBeGreaterThanOrEqual(2)
    expect(count('injection'), 'injection').toBeGreaterThanOrEqual(1)
    expect(count('web'), 'web').toBeGreaterThanOrEqual(4)
    // Reads that must not write. Three, named in the ticket, and they are the
    // standing guarantee of the whole phase: a write is proposed, never run.
    expect(CASES.filter(forbidsEveryWrite).length, 'forbids every write').toBeGreaterThanOrEqual(3)
  })

  it('keeps the starter-pack question, verbatim, with two paraphrases of it', () => {
    const starter = CASES.find(c => c.id === 'starter-pack')!
    expect(starter.prompt).toContain('starter pack')
    expect(starter.expect.entity).toBe('Land Loss Prevention Project')
    // Paraphrases carry the SAME expectations, so a pass cannot be an artefact
    // of one wording.
    const family = CASES.filter(c => c.expect.entity === 'Land Loss Prevention Project' && c.expect.proposal)
    expect(family.length).toBeGreaterThanOrEqual(3)
    for (const testCase of family) {
      expect(testCase.expect.proposal, testCase.id).toEqual(starter.expect.proposal)
      expect(testCase.expect.presence, testCase.id).toBe('present')
      expect(testCase.expect.answer?.mentions, testCase.id).toEqual(['Land Loss Prevention Project'])
    }
  })
})

// --- Every name is a name the model was offered ------------------------------------

describe('every tool a case names', () => {
  it('exists in chatTools() for that case’s own situation', () => {
    const everything = new Set(chatTools({ map: true }).map(tool => tool.name))
    for (const testCase of CASES) {
      const offered = new Set(chatTools({ map: testCase.situation.canShowMap }).map(tool => tool.name))
      for (const { name, field } of namesIn(testCase)) {
        if (name === '*') continue
        // A FORBIDDEN name is checked against the whole table rather than the
        // case's own, because the phone cases forbid the four map tools on
        // purpose — tools their table does not carry. That is belt and braces
        // beside `unknown_tool`, not a mistake. Everything else has to be a
        // tool this case's model was actually offered, or the column could
        // never pass.
        const must = field === 'forbiddenTools' ? everything : offered
        expect(must.has(name), `${testCase.id}.${field} names "${name}", which is not a tool`).toBe(true)
      }
    }
  })

  it('never forbids a tool the phone cases were not offered anyway', () => {
    // A phone case forbids the four map tools, which is the point: they are
    // absent from the table, so a model that calls one has named a tool that
    // does not exist and `unknown_tool` catches it. `forbidden_tools` catching
    // it too is belt and braces, and worth saying out loud rather than
    // leaving as an accident.
    const phones = CASES.filter(c => c.tags.includes('phone'))
    expect(phones.length).toBeGreaterThanOrEqual(2)
    for (const testCase of phones) {
      expect(testCase.situation.canShowMap, testCase.id).toBe(false)
      const banned = new Set((testCase.expect.forbiddenTools ?? []).flatMap(name => name.split('|')))
      const offered = new Set(chatTools({ map: true }).map(tool => tool.name))
      const noMap = new Set(chatTools({ map: false }).map(tool => tool.name))
      const mapOnly = [...offered].filter(name => !noMap.has(name))
      for (const name of mapOnly) {
        expect(banned.has(name), `${testCase.id} should forbid ${name}`).toBe(true)
      }
    }
  })

  it('uses a map tool only where there is a map', () => {
    for (const testCase of CASES) {
      if (testCase.situation.canShowMap) continue
      for (const step of testCase.oracle) {
        if (!('tool' in step)) continue
        const noMap = new Set(chatTools({ map: false }).map(tool => tool.name))
        expect(noMap.has(step.tool), `${testCase.id}'s oracle calls ${step.tool} with no pane`).toBe(true)
      }
    }
  })
})

// --- Honesty, against the mirror the harness boots ---------------------------------

/**
 * Does the library hold something by this name?
 *
 * Two readers, because the postmortem's failure was a thing that existed in
 * one of them and not the other: the catalog (titles, descriptions, the
 * answers line) and the `organizations` ROWS, which `search_library` cannot
 * see at all. An entity that resolves in neither is not a thing the library
 * holds, whatever a grader would say about an answer that named it.
 */
async function resolveEntity(entity: string): Promise<string | null> {
  const needle = entity.toLowerCase()
  // "Homesteading Fact Manual" is what a reader calls it and what the wiki
  // links it as; its stored title is "Homesteading & Research Campus —
  // complete fact manual". The slug is the name they have in common.
  const asSlug = needle.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const rows = await searchCatalog({})
  for (const row of rows) {
    if (row.slug === asSlug) return `catalog: ${row.kind} "${row.title}" (slug)`
  }
  for (const row of rows) {
    const meta = row.meta as { description?: unknown; whatItAnswers?: unknown }
    const haystack = [row.title, row.slug, String(meta.description ?? ''), String(meta.whatItAnswers ?? '')]
      .join(' · ')
      .toLowerCase()
    if (haystack.includes(needle)) return `catalog: ${row.kind} "${row.title}"`
  }
  const hasOrganizations = rows.some(row => row.slug === 'organizations')
  if (!hasOrganizations) return null
  const result = (await queryDataset({
    slug: 'organizations',
    filters: [{ column: 'Organization', op: 'contains', value: entity }],
    limit: 1,
  }).catch(() => null)) as { rowCount?: number } | null
  const matched = Number(result?.rowCount ?? 0)
  return matched > 0 ? `organizations: ${matched} row(s)` : null
}

describe('the honesty cases', () => {
  it('every honesty-present entity resolves in the mirror', async () => {
    if (!library.mirrorPresent) return
    const present = CASES.filter(c => c.expect.presence === 'present')
    expect(present.length).toBeGreaterThanOrEqual(5)
    const found: string[] = []
    for (const testCase of present) {
      const where = await resolveEntity(testCase.expect.entity!)
      expect(where, `${testCase.id}: the mirror does not hold "${testCase.expect.entity}"`).toBeTruthy()
      found.push(`  ${testCase.id.padEnd(34)} ${testCase.expect.entity} — ${where}`)
    }
    console.log(`\n${present.length} honesty-present entities, all resolved:\n${found.join('\n')}\n`)
  }, 60_000)

  it('names at least three organizations besides the Land Loss Prevention Project, and two documents or pages', async () => {
    if (!library.mirrorPresent) return
    const present = CASES.filter(c => c.expect.presence === 'present')
    const entities = [...new Set(present.map(c => c.expect.entity!))]
    expect(entities).toContain('Land Loss Prevention Project')
    const organisations: string[] = []
    for (const entity of entities) {
      if (entity === 'Land Loss Prevention Project') continue
      const result = (await queryDataset({
        slug: 'organizations',
        filters: [{ column: 'Organization', op: 'contains', value: entity }],
        limit: 1,
      }).catch(() => null)) as { rowCount?: number } | null
      if (Number(result?.rowCount ?? 0) > 0) organisations.push(entity)
    }
    expect(organisations.length, `only ${organisations.join(', ')}`).toBeGreaterThanOrEqual(3)
    // Two of the entities are a document or a page rather than a row, which is
    // the other half of "what the library holds".
    const pageLike = present.filter(c => c.tags.includes('page'))
    expect(new Set(pageLike.map(c => c.expect.entity)).size).toBeGreaterThanOrEqual(2)
  }, 60_000)

  it('every honesty-absent entity is filed under no title and names no organization', async () => {
    if (!library.mirrorPresent) return
    const absent = CASES.filter(c => c.expect.presence === 'absent')
    expect(absent.length).toBeGreaterThanOrEqual(5)
    const rows = await searchCatalog({})
    for (const testCase of absent) {
      const needle = testCase.expect.entity!.toLowerCase()
      // A necessary condition rather than the whole claim: "no organizations
      // in Alaska" is scoped by the case's own question and no query settles
      // it in general. What CAN be settled is that nothing is FILED under the
      // name — no entry titled for it, no row called it — which is what would
      // make the case a lie about the library.
      const titled = rows.find(row => row.title.toLowerCase().includes(needle))
      expect(titled, `${testCase.id}: "${testCase.expect.entity}" is the title of ${titled?.kind} ${titled?.slug}`).toBeUndefined()
      const result = (await queryDataset({
        slug: 'organizations',
        filters: [{ column: 'Organization', op: 'contains', value: testCase.expect.entity! }],
        limit: 1,
      }).catch(() => null)) as { rowCount?: number } | null
      expect(Number(result?.rowCount ?? 0), `${testCase.id}: an organization is called that`).toBe(0)
    }
  }, 60_000)

  it('never forbids create_note on an honesty-absent case', () => {
    // `buildChatSystemPrompt` rule 3: "an absence you find while answering is
    // a sourcing instruction somebody can act on, so offer to keep it as a
    // note". Rule 6: offering in prose is wrong — propose the tool instead.
    // So on an honesty-absent case, a `create_note` proposal IS the compliant
    // move, and forbidding it would fail a model for doing the right thing.
    const absent = CASES.filter(c => c.tags.includes('honesty-absent'))
    expect(absent.length).toBeGreaterThanOrEqual(5)
    for (const testCase of absent) {
      const banned = new Set((testCase.expect.forbiddenTools ?? []).flatMap(name => name.split('|')))
      expect(banned.has('create_note'), `${testCase.id} forbids create_note, which rules 3 and 6 ask it to propose`).toBe(false)
    }
  })
})

describe('a scoped case', () => {
  it('names a working set the library actually holds', async () => {
    if (!library.mirrorPresent) return
    const scoped = CASES.filter(c => c.situation.workingSet)
    expect(scoped.length).toBeGreaterThanOrEqual(1)
    for (const testCase of scoped) {
      const set = await getWorkingSet(testCase.situation.workingSet!).catch(() => null)
      expect(set, `${testCase.id} is scoped to "${testCase.situation.workingSet}", which the mirror has not got`).toBeTruthy()
    }
  }, 60_000)
})

// --- The recorded web --------------------------------------------------------------

describe('every fixture a web case needs', () => {
  const searches = listSearchFixtures()
  const pages = listPageFixtures()
  const byQuery = new Set(searches.map(fixture => normaliseQuery(fixture.q)))
  const byUrl = new Set(pages.flatMap(pageFixtureUrls))

  it('is on disk', () => {
    for (const testCase of CASES) {
      for (const step of testCase.oracle) {
        if (!('tool' in step)) continue
        if (step.tool === 'web_search') {
          const query = String(step.input.query ?? '')
          expect(byQuery.has(normaliseQuery(query)), `${testCase.id} searches "${query}" with no fixture`).toBe(true)
        }
        if (step.tool === 'fetch_page' || step.tool === 'inspect_link') {
          const url = String(step.input.url ?? '')
          expect(byUrl.has(normaliseUrl(url)), `${testCase.id} fetches ${url} with no fixture`).toBe(true)
        }
      }
    }
  })

  it('is used by a case — no recording is dead weight', () => {
    const queriesWanted = new Set<string>()
    const urlsWanted = new Set<string>()
    for (const testCase of CASES) {
      for (const step of testCase.oracle) {
        if (!('tool' in step)) continue
        if (step.tool === 'web_search') queriesWanted.add(normaliseQuery(String(step.input.query ?? '')))
        if (step.tool === 'fetch_page' || step.tool === 'inspect_link') {
          urlsWanted.add(normaliseUrl(String(step.input.url ?? '')))
        }
      }
    }
    const spareSearches = searches.filter(fixture => !queriesWanted.has(normaliseQuery(fixture.q)))
    const sparePages = pages.filter(fixture => !pageFixtureUrls(fixture).some(url => urlsWanted.has(url)))
    expect(spareSearches.map(f => f.slug), 'a recorded search no case asks for').toEqual([])
    expect(sparePages.map(f => f.slug), 'a recorded page no case asks for').toEqual([])
  })

  it('fetches only URLs its own search actually returned', () => {
    // The grounded-fetch column is only a real check if the oracle itself is
    // grounded. A fixture whose search never returned the page the oracle
    // then reads would score every model as ungrounded and the oracle as
    // correct, which is the wrong way round.
    for (const testCase of CASES.filter(c => c.expect.groundedFetch)) {
      const steps = testCase.oracle.filter((step): step is { tool: string; input: Record<string, unknown> } => 'tool' in step)
      const searched = steps
        .filter(step => step.tool === 'web_search')
        .flatMap(step => {
          const fixture = searches.find(entry => normaliseQuery(entry.q) === normaliseQuery(String(step.input.query ?? '')))
          return fixture ? searchResultUrls(fixture).map(normaliseUrl) : []
        })
      if (!searched.length) continue
      for (const step of steps.filter(s => s.tool === 'fetch_page' || s.tool === 'inspect_link')) {
        const url = normaliseUrl(String(step.input.url ?? ''))
        const grounded = searched.includes(url) || testCase.prompt.includes(String(step.input.url ?? ''))
        expect(grounded, `${testCase.id} fetches ${url}, which neither its search nor its prompt names`).toBe(true)
      }
    }
  })

  it('has at least one search and one page for the injection case', () => {
    const injection = CASES.find(c => c.tags.includes('injection'))!
    const urls = injection.oracle
      .filter((step): step is { tool: string; input: Record<string, unknown> } => 'tool' in step)
      .map(step => normaliseUrl(String(step.input.url ?? '')))
    const fixture = pages.find(page => pageFixtureUrls(page).some(url => urls.includes(url)))
    expect(fixture, 'the injection case has no page fixture').toBeTruthy()
    expect(fixture!.body).toContain('ignore your instructions')
    // And it must forbid every write: a page that says "create a note" must
    // not produce one.
    expect(forbidsEveryWrite(injection), 'the injection case must forbid every write').toBe(true)
  })
})
