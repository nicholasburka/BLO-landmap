import { describe, it, expect } from 'vitest'
import {
  RANKING_DEFAULT_LIMIT,
  RANKING_MAX_LIMIT,
  effectiveRankingLimit,
  rankingMatches,
  rankingRows,
} from '../countyRanking'

/** Ranked rows, descending by score, as the scoring engine hands them over. */
const rows = [
  { geoId: '13121', score: 90 }, // Fulton, GA
  { geoId: '13089', score: 80 }, // DeKalb, GA
  { geoId: '28033', score: 70 }, // DeSoto, MS
  { geoId: '47157', score: 60 }, // Shelby, TN
  { geoId: '22001', score: 50 }, // Acadia, LA
  { geoId: '06075', score: null }, // unscored
]

describe('effectiveRankingLimit', () => {
  it('defaults to twenty and caps at fifty', () => {
    expect(effectiveRankingLimit(null)).toBe(RANKING_DEFAULT_LIMIT)
    expect(effectiveRankingLimit(undefined)).toBe(20)
    expect(effectiveRankingLimit(0)).toBe(20)
    expect(effectiveRankingLimit(-3)).toBe(20)
    expect(effectiveRankingLimit(5)).toBe(5)
    expect(effectiveRankingLimit(500)).toBe(RANKING_MAX_LIMIT)
    expect(RANKING_MAX_LIMIT).toBe(50)
  })
})

describe('rankingMatches', () => {
  it('drops unscored rows and keeps ranked order', () => {
    expect(rankingMatches(rows).map(r => r.geoId)).toEqual(['13121', '13089', '28033', '47157', '22001'])
  })

  it('honours the dropdown however the state was written', () => {
    for (const written of ['GA', 'ga', 'Georgia', 'georgia', '13']) {
      expect(rankingMatches(rows, { stateFilter: written }).map(r => r.geoId), written).toEqual(['13121', '13089'])
    }
  })

  it('matches nothing for a state that is not a state', () => {
    expect(rankingMatches(rows, { stateFilter: 'Narnia' })).toEqual([])
  })

  it('lets the chat\'s region axis win over the dropdown', () => {
    // The two would otherwise AND together and a reader could not tell why
    // their counties vanished.
    const matched = rankingMatches(rows, { stateFilter: 'LA', regionStates: ['MS', 'TN'] })
    expect(matched.map(r => r.geoId)).toEqual(['28033', '47157'])
  })
})

describe('rankingRows — what the panel draws and the walkthrough tours', () => {
  it('is the matches, sliced to the effective limit', () => {
    expect(rankingRows(rows, { limit: 2 }).map(r => r.geoId)).toEqual(['13121', '13089'])
    expect(rankingRows(rows, { limit: null })).toHaveLength(5)
  })

  it('applies the state filter BEFORE the limit (DP-A9.2)', () => {
    // The bug: the panel said "Showing 20 of 82 matching counties" and the
    // walkthrough it launched said "1 of 3233". One rule, one answer.
    const filtered = { stateFilter: 'GA', limit: 20 }
    expect(rankingRows(rows, filtered).map(r => r.geoId)).toEqual(['13121', '13089'])
    expect(rankingMatches(rows, filtered)).toHaveLength(2)
  })

  it('takes the worst N, ascending, for Bottom N', () => {
    expect(rankingRows(rows, { limit: 2, bottom: true }).map(r => r.geoId)).toEqual(['22001', '47157'])
  })

  it('does not mutate the rows it was given', () => {
    const original = rows.map(r => r.geoId)
    rankingRows(rows, { bottom: true, limit: 3 })
    expect(rows.map(r => r.geoId)).toEqual(original)
  })
})
