import { afterEach, describe, it, expect } from 'vitest'
import { ref } from 'vue'
import { computeScores, type DataMaps } from '@/composables/usePersonalizedScore'
import { readCountyValue } from '@/lib/missingValues'
import { applyLayerRange, registerInternalLayers, unregisterInternalLayers } from '@/lib/internalLayers'
import type { MissingValues } from '@/config/layerRegistry'
import type { ScoringQuery } from '@/types/mapTypes'

/**
 * A saved index is computed by the server and a live map is scored in the
 * browser. The two are separate packages with a copy each of the one rule
 * about blanks and zeros, so this runs both over the same fixture: if either
 * copy moves alone, a saved index stops agreeing with the map it is drawn on.
 *
 * The server's modules are loaded by a path the type checker does not follow,
 * because they belong to the other package's build.
 */
const SERVER = '../../../server/src/services'
const missingServer = await import(/* @vite-ignore */ `${SERVER}/missingValues.ts`)
const compositeServer = await import(/* @vite-ignore */ `${SERVER}/composite.ts`)

const RULES: (MissingValues | undefined)[] = [
  undefined,
  { absent: 'no_data', zero: 'value' },
  { absent: 'zero' },
  { zero: 'not_reported' },
  { absent: 'zero', zero: 'not_reported' },
  { absent: 'zero', within: ['47'] },
  { absent: 'zero', within: ['47157', '38043'] },
  { absent: 'zero', within: [] },
]

afterEach(() => unregisterInternalLayers())

describe('the client and the server read one rule', () => {
  it('cell by cell', () => {
    for (const rule of RULES) {
      for (const raw of [undefined, null, '', NaN, 0, '0', 7, '30 to 34 minutes']) {
        for (const geoId of ['47157', '38043', '09110', undefined]) {
          for (const drawn of [true, false]) {
            const where = JSON.stringify({ rule, raw, geoId, drawn })
            expect(missingServer.countyValueOf(rule, raw, geoId, drawn), where).toBe(readCountyValue(rule, raw, geoId, drawn))
          }
        }
      }
    }
  })

  it('and so score a formula to the same numbers, county for county', () => {
    // 09110 is a Connecticut planning region: in the files, not on the map.
    const stored = {
      'internal-sites': { '47157': 8, '28033': 2, '01001': 0, '09110': 4 },
      'internal-votes': { '47157': 61, '13121': 80, '01001': 38, '38043': 0, '09110': 50 },
    } as Record<string, Record<string, number>>
    const query: ScoringQuery = [
      { layerId: 'internal-sites', weight: 3, direction: 'lower_better' },
      { layerId: 'internal-votes', weight: 5, direction: 'higher_better' },
    ]
    for (const sites of RULES) {
      for (const votes of RULES) {
        const rules: Record<string, MissingValues | undefined> = { 'internal-sites': sites, 'internal-votes': votes }
        const read = Object.fromEntries(
          Object.entries(stored).map(([id, values]) => [id, missingServer.readCountyValues(values, rules[id])]),
        )

        registerInternalLayers(
          Object.keys(stored).map(id => ({
            id, slug: id, geometry: 'county' as const, name: id, dataType: 'count' as const, unit: '', direction: 'higher_better' as const,
            range: null, description: '', source: '', year: '', file: null, color: null, popupFields: [], bbox: null, updatedAt: null,
            missing: rules[id],
          })),
        )
        // The range the payload carries, which is the server's own.
        for (const id of Object.keys(stored)) applyLayerRange(id, missingServer.rangeOfValues(read[id]))
        const empty = () => ref({} as never)
        const maps: DataMaps = {
          diversityData: empty(), lifeExpectancyData: empty(), countyContaminationCounts: {} as never, economicData: empty(),
          housingData: empty(), equityData: empty(), transportationData: empty(), internalLayerValues: ref(stored),
          knownCounties: { value: missingServer.DRAWN_COUNTIES },
        }

        const saved = compositeServer.computeComposite(
          query.map(q => ({ layer: q.layerId, weight: q.weight, direction: q.direction, values: read[q.layerId] })),
        ).values as Record<string, number>
        const live = [...computeScores(query, maps)].filter(([, county]) => county.score !== null)

        const which = JSON.stringify({ sites, votes })
        expect(live.map(([geoId]) => geoId).sort(), which).toEqual(Object.keys(saved).sort())
        for (const [geoId, county] of live) expect(saved[geoId], `${geoId} ${which}`).toBeCloseTo(county.score!, 3)
      }
    }
  })
})
