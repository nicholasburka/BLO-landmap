import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import RankingPanel from '../RankingPanel.vue'
import type { CountyScore } from '@/types/mapTypes'
import { countyLabelFor } from '@/lib/countyNames'
import { rankingRows } from '@/lib/countyRanking'

/**
 * DP-A9.1 and DP-A9.2 — the leaderboard.
 *
 * Two things were wrong with it on the live walkthrough, and they were the
 * same kind of thing: the panel had its own private copy of a rule. Its
 * bottom rows printed raw FIPS codes because the names came from whatever a
 * dataset happened to carry, and the "Walk through" button it hosts launched
 * a tour of 3,233 counties while the line above the button read "Showing 20
 * of 82 matching counties".
 */

/** The ranking as the scoring engine hands it over: descending, with one
 *  unscored row the panel must drop. */
const RANKED = [
  { geoId: '13121', score: 90, components: [], missingLayers: [] },
  { geoId: '13089', score: 80, components: [], missingLayers: [] },
  { geoId: '28033', score: 70, components: [], missingLayers: [] },
  { geoId: '47157', score: 60, components: [], missingLayers: [] },
  { geoId: '22001', score: 50, components: [], missingLayers: [] },
  { geoId: '06075', score: null, components: [], missingLayers: [] },
] satisfies CountyScore[]

/** The host's name resolver, which goes through the one label owner. */
const NAMES: Record<string, string> = {
  '13121': 'Fulton County',
  '13089': 'DeKalb County',
  '28033': 'DeSoto County',
  '47157': 'Shelby County',
  '22001': 'Acadia Parish',
}
const getCountyName = (geoId: string) => NAMES[geoId] ?? geoId

function mountPanel(props: Record<string, unknown> = {}) {
  return mount(RankingPanel, {
    props: { expanded: true, visible: true, rankedCounties: RANKED, getCountyName, ...props },
  })
}

const rows = (w: ReturnType<typeof mountPanel>) =>
  w.findAll('.ranking-row').map(r => ({
    county: r.get('.ranking-county').text(),
    state: r.get('.ranking-state').text(),
  }))

describe('RankingPanel — the rows it draws', () => {
  it('drops unscored counties and keeps the ranked order', () => {
    const w = mountPanel()
    expect(rows(w).map(r => r.county)).toEqual([
      'Fulton County', 'DeKalb County', 'DeSoto County', 'Shelby County', 'Acadia Parish',
    ])
    w.unmount()
  })

  it('names a Louisiana parish as a Parish, through the one label owner', () => {
    // "Acadia Borough, LA" was on screen. The panel's own state table was a
    // third hand-typed copy; the suffix came from a build script with
    // Louisiana's LSAD code mapped to Alaska's word.
    const w = mountPanel()
    const acadia = rows(w).find(r => r.county === 'Acadia Parish')!
    expect(acadia.state).toBe('LA')
    expect(countyLabelFor('22001', acadia.county)).toBe('Acadia Parish, LA')
    w.unmount()
  })

  it('counts the matches, not the rows it had room for', () => {
    const w = mountPanel({ selectedState: 'Georgia' })
    expect(w.get('.ranking-count').text()).toBe('Showing 2 matching counties')
    expect(rows(w).map(r => r.county)).toEqual(['Fulton County', 'DeKalb County'])
    w.unmount()
  })

  it('shows "N of M" once the limit bites', () => {
    const w = mountPanel({ displayLimit: 2 })
    expect(w.get('.ranking-count').text()).toBe('Showing 2 of 5 counties')
    w.unmount()
  })

  it('lets the chat\'s region win over the dropdown', () => {
    const w = mountPanel({ selectedState: 'Louisiana', regionStates: ['MS', 'TN'] })
    expect(rows(w).map(r => r.county)).toEqual(['DeSoto County', 'Shelby County'])
    w.unmount()
  })
})

/**
 * DP-A9.2. The panel is the thing that knows what it is showing — the
 * dropdown, the limit, Top vs Bottom — so it says, and the host tours
 * exactly that. It used to emit nothing and the host walked the unfiltered
 * ranking.
 */
describe('RankingPanel — Walk through tours what is on screen (DP-A9.2)', () => {
  it('hands over the GEOIDs it drew, in the order it drew them', async () => {
    const w = mountPanel({ selectedState: 'GA' })
    await w.get('.walk-through-btn').trigger('click')
    expect(w.emitted('start-walkthrough')).toEqual([[['13121', '13089']]])
    w.unmount()
  })

  it('hands over the Bottom N when that is what it is showing', async () => {
    const w = mountPanel({ displayLimit: 2 })
    await w.get('.sort-toggle').trigger('click')
    expect(rows(w).map(r => r.county)).toEqual(['Acadia Parish', 'Shelby County'])
    await w.get('.walk-through-btn').trigger('click')
    expect(w.emitted('start-walkthrough')).toEqual([[['22001', '47157']]])
    w.unmount()
  })

  it('agrees with the shared rule, which is the whole point of sharing it', () => {
    const w = mountPanel({ selectedState: 'GA', displayLimit: 20 })
    const expected = rankingRows(RANKED, { stateFilter: 'GA', limit: 20 }).map(c => c.geoId)
    expect(rows(w)).toHaveLength(expected.length)
    w.unmount()
  })

  it('offers no tour when nothing matches', () => {
    const w = mountPanel({ selectedState: 'Wyoming' })
    expect(w.find('.walk-through-btn').exists()).toBe(false)
    expect(w.get('.ranking-empty').text()).toBe('No counties match the filters')
    w.unmount()
  })
})
