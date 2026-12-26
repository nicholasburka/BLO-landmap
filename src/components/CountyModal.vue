<template>
  <div
    v-if="show"
    id="detailed-popup"
    :class="{
      'desktop-view': isDesktopView,
      'detailed-popup--with-rail': coRail,
    }"
    @click.stop
    role="dialog"
    aria-modal="true"
    :aria-labelledby="'modal-title-' + countyId"
  >
    <button
      @click="$emit('close')"
      class="detailed-popup-close"
      aria-label="Close county details"
      type="button"
    >
      &times;
    </button>
    <div v-if="walkthroughActive" class="walkthrough-bar">
      <button
        class="walkthrough-btn"
        @click="$emit('walkthrough-prev')"
        :disabled="walkthroughIndex <= 0"
        aria-label="Previous county"
      >←</button>
      <span class="walkthrough-counter">
        {{ walkthroughIndex + 1 }} of {{ walkthroughTotal }}
      </span>
      <button
        class="walkthrough-btn"
        @click="$emit('walkthrough-next')"
        :disabled="walkthroughIndex >= walkthroughTotal - 1"
        aria-label="Next county"
      >→</button>
      <button
        class="walkthrough-exit"
        @click="$emit('walkthrough-exit')"
        aria-label="Exit walkthrough"
        title="Exit walkthrough (Esc)"
      >Exit tour</button>
    </div>
    <div class="detailed-popup-content">
      <h2 :id="'modal-title-' + countyId">{{ countyName }}, {{ stateName }}</h2>

      <!-- P5-55: the map is where a candidate county gets noticed, so this is
           where a shortlist starts. Internal users only — for everyone else
           this row does not exist and the public modal is unchanged. -->
      <div v-if="canShortlist" class="shortlist-row">
        <PlaceToggle :geo-id="countyId" :name="placeCounty" testid="modal-shortlist" />
        <!-- P5-58: the same county, checked against every data source. -->
        <LeaveForPlaceReport v-slot="{ ask }" :to="placeReportLink" :county="placeCounty" :nothing-to-lose="nothingToLose">
          <RouterLink
            class="shortlist-link"
            :to="placeReportLink"
            data-testid="modal-place-report"
            @click.capture="ask"
          >
            Place report →
          </RouterLink>
        </LeaveForPlaceReport>
        <RouterLink v-if="placesCount > 0" class="shortlist-link" to="/compare" data-testid="modal-compare-link">
          {{ compareLine }}
        </RouterLink>
      </div>

      <!-- DP-A9.3: WHAT THE READER TURNED ON, first and in their own terms.
           This panel used to open with a fixed 26-measure public set and the
           precomputed 5-point index — so a reader who had switched on
           broadband and hospitals, weighted them, and clicked "View full
           details" was shown neither, and was given a different score for
           the same county than the rail they pressed the button in. The
           rows and the score below come from the rail's own sources
           (`walkthroughStats`, `walkthroughScore`), so the two cannot
           disagree. The public set keeps its place underneath, which is
           what makes this panel worth opening at all. -->
      <div v-if="activeStats.length > 0" class="active-section" data-testid="modal-active">
        <div class="score-header">
          <h3 class="section-title inline">{{ activeScoreLabel }}</h3>
          <span v-if="score != null" class="score-value" data-testid="modal-active-score">
            {{ score.toFixed(scoreScale === 5 ? 2 : 1) }} of {{ scoreScale }}
          </span>
        </div>
        <p v-if="scoreRank" class="active-rank" data-testid="modal-active-rank">
          rank {{ scoreRank.rank.toLocaleString() }} of {{ scoreRank.total.toLocaleString() }}
        </p>
        <table class="county-stats-table compact">
          <tr v-for="stat in activeStats" :key="stat.layerId" data-testid="modal-active-row">
            <td class="label">{{ stat.name }}:</td>
            <td class="value">
              {{ stat.value }}
              <!-- The dataset's page is the team's. A visitor is told who
                   published the number, without a link to a login page. -->
              <RouterLink
                v-if="stat.sourceHref && internalUser"
                class="active-source"
                :to="stat.sourceHref"
              >{{ stat.sourceLabel || 'About this data' }} →</RouterLink>
              <span v-else-if="stat.sourceLabel" class="active-source active-source--plain" data-testid="modal-source-plain">{{ stat.sourceLabel }}</span>
            </td>
          </tr>
        </table>
      </div>

      <!-- BLO Livability Index Section -->
      <div v-if="hasBLOV2Data" class="blo-v2-section">
        <div class="score-header">
          <!-- The number beside it is the index whether or not the reader has
               layers of their own on, so it is named as the index either way. -->
          <h3 class="section-title inline">BLO Livability Index:</h3>
          <span class="score-value">{{ formatBLOScoreV2 }}</span>
          <span v-html="getBLOScoreDiff"></span>
        </div>

        <p v-if="activeStats.length > 0" class="every-measure" data-testid="modal-every-measure">
          Every public measure for this county
        </p>

        <h4 class="subsection-title">Demographics</h4>
        <table class="county-stats-table compact">
          <tr>
            <td class="label">Total Population:</td>
            <td class="value">{{ formatPopulation }}<span v-html="getPopulationDiff"></span></td>
          </tr>
          <tr>
            <td class="label">Percent Black:</td>
            <td class="value">{{ formatPercentBlack }}<span v-html="getPctBlackDiff"></span></td>
          </tr>
          <tr>
            <td class="label">Diversity Index:</td>
            <td class="value">{{ formatDiversityIndex }}<span v-html="getDiversityIndexDiff"></span></td>
          </tr>
        </table>

        <h4 class="subsection-title">Racial Equity</h4>
        <table class="county-stats-table compact">
          <tr>
            <td class="label">Poverty Rate (Black):</td>
            <td class="value">{{ formatPovertyRateBlack }}<span v-html="getPovertyRateBlackDiff"></span></td>
          </tr>
          <tr>
            <td class="label">Black Progress Index:</td>
            <td class="value">{{ formatBlackProgressIndex }}<span v-html="getBlackProgressIndexDiff"></span></td>
          </tr>
        </table>

        <h4 class="subsection-title">Economic Indicators</h4>
        <table class="county-stats-table compact">
          <tr>
            <td class="label">Avg Weekly Wage:</td>
            <td class="value">{{ formatAvgWeeklyWage }}<span v-html="getAvgWeeklyWageDiff"></span></td>
          </tr>
          <tr>
            <td class="label">Median Income (Black):</td>
            <td class="value">{{ formatMedianIncomeBlack }}<span v-html="getMedianIncomeBlackDiff"></span></td>
          </tr>
        </table>

        <h4 class="subsection-title">Housing & Affordability</h4>
        <table class="county-stats-table compact">
          <tr>
            <td class="label">Median Home Value:</td>
            <td class="value">{{ formatMedianHomeValue }}<span v-html="getMedianHomeValueDiff"></span></td>
          </tr>
          <tr>
            <td class="label">Median Property Tax:</td>
            <td class="value">{{ formatMedianPropertyTax }}<span v-html="getMedianPropertyTaxDiff"></span></td>
          </tr>
          <tr>
            <td class="label">Black Homeownership Rate:</td>
            <td class="value">{{ formatHomeownershipBlack }}<span v-html="getHomeownershipBlackDiff"></span></td>
          </tr>
        </table>

        <h4 class="subsection-title">Environment</h4>
        <table class="county-stats-table compact">
          <tr>
            <td class="label">EPA Toxicity Sites:</td>
            <td class="value">{{ formatContamination }}<span v-html="getContaminationDiff"></span></td>
          </tr>
        </table>

        <h4 class="subsection-title">Health</h4>
        <table class="county-stats-table compact">
          <tr>
            <td class="label">Life Expectancy:</td>
            <td class="value">{{ formatLifeExpectancy }}<span v-html="getLifeExpectancyDiff"></span></td>
          </tr>
        </table>

        <h4 class="subsection-title">Transportation</h4>
        <table class="county-stats-table compact">
          <tr>
            <td class="label">Most Common Commute:</td>
            <td class="value">{{ formatCommuteTime }}</td>
          </tr>
          <tr>
            <td class="label">% Drove Alone (Black):</td>
            <td class="value">{{ formatDroveAlone }}</td>
          </tr>
          <tr>
            <td class="label">% Public Transit (Black):</td>
            <td class="value">{{ formatPublicTransit }}</td>
          </tr>
        </table>
      </div>

      <p v-else-if="activeStats.length === 0">No data available for this county</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount } from 'vue'
import { RouterLink } from 'vue-router'
import LeaveForPlaceReport from '@/components/LeaveForPlaceReport.vue'
import { getStateNameFromFips, stateCodeForFips } from '@/config/stateFips'
import PlaceToggle from '@/components/PlaceToggle.vue'
import { MAX_COMPARE_COUNTIES } from '@/lib/compare'
import { isPlaced, placesCount, placesSet } from '@/lib/selections'
import { useAuth } from '@/composables/useAuth'
import type {
  CountyDiversityData,
  ContaminationData,
  CombinedScoreData,
  BLOScoreV2Data,
  EconomicData,
  HousingData,
  EquityData,
  TransportationData,
} from '@/types/mapTypes'

// National averages
const nationalAverages = ref<any>(null)

interface Props {
  show: boolean
  countyId: string
  countyName: string
  diversityData?: CountyDiversityData
  contaminationData?: ContaminationData | number
  lifeExpectancy?: number
  /** The legacy precomputed 5-point composite. Still accepted because hosts
   *  pass it, but nothing here renders it any more (DP-A9.3): the score this
   *  panel shows is the one the rail shows. */
  combinedScore?: CombinedScoreData
  combinedScoreV2?: BLOScoreV2Data
  economicData?: EconomicData
  housingData?: HousingData
  equityData?: EquityData
  transportationData?: TransportationData
  /** Phase 4a: walkthrough state — if active, show Next/Previous controls */
  walkthroughActive?: boolean
  walkthroughIndex?: number
  walkthroughTotal?: number
  /** Phase 4e: when true, the rail (walk or inspect) is visible alongside
   *  the modal — reposition center-left so the modal doesn't sit on top
   *  of it. */
  coRail?: boolean
  /**
   * DP-A9.3: the layers the reader actually has on, exactly as the rail
   * shows them — same rows, same formatting, same source links.
   *
   * Empty (the default) renders the panel this component has always been,
   * so a host that has nothing to say about the active query is unchanged.
   */
  activeStats?: {
    layerId: string
    name: string
    value: string
    delta?: 'good' | 'bad' | 'neutral'
    tooltip?: string
    sourceHref?: string
    sourceLabel?: string
  }[]
  /** DP-A9.3: the score the RAIL is showing, on the rail's own scale —
   *  never a second one computed here. */
  score?: number | null
  scoreScale?: 5 | 100
  scoreLabel?: string
  scoreRank?: { rank: number; total: number } | null
  /** Leaving for the place report loses nothing here — see
   *  `LeaveForPlaceReport`. Absent, it asks. */
  nothingToLose?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  walkthroughActive: false,
  walkthroughIndex: 0,
  walkthroughTotal: 0,
  coRail: false,
  activeStats: () => [],
  score: null,
  scoreScale: 100,
  scoreLabel: '',
  scoreRank: null,
})

/** DP-A9.3: the rail's own wording for the score, so the two panels name the
 *  same number the same way. */
const activeScoreLabel = computed(() => {
  if (props.scoreLabel) return `${props.scoreLabel}:`
  return props.scoreScale === 5 ? 'BLO Livability Index:' : 'Your score:'
})

const emit = defineEmits<{
  close: []
  'walkthrough-next': []
  'walkthrough-prev': []
  'walkthrough-exit': []
}>()

// Keyboard shortcuts:
//   Escape — closes the modal whenever it's open. Walkthrough mode also
//            uses Escape to exit the tour, but Phase 4e routed walkthrough
//            nav back to the rail, so for the modal Escape is just close.
//   Arrow keys — kept for the legacy walkthrough modal flow.
onMounted(() => {
  const handler = (e: KeyboardEvent) => {
    if (!props.show) return
    if (e.key === 'Escape') {
      e.preventDefault()
      if (props.walkthroughActive) emit('walkthrough-exit')
      else emit('close')
    } else if (props.walkthroughActive) {
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        emit('walkthrough-next')
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        emit('walkthrough-prev')
      }
    }
  }
  window.addEventListener('keydown', handler)
  onBeforeUnmount(() => window.removeEventListener('keydown', handler))
})

// Load national averages on mount
onMounted(async () => {
  try {
    const response = await fetch('/datasets/precomputed/national_averages.json')
    nationalAverages.value = await response.json()
  } catch (error) {
    console.error('Failed to load national averages:', error)
  }
})

// P5-55, PP-A2: collecting counties. Nothing here renders for a logged-out
// visitor, so the public map stays exactly as it was.
const { internalUser } = useAuth()
const canShortlist = computed(() => !!internalUser.value)
/** What the comparison will open on, which is not this county unless it is
 *  marked — so the line says when it is not. A set holds more places than a
 *  comparison draws, and it says that too. */
const compareLine = computed(() => {
  const n = placesCount.value
  const what = placesSet.value
    ? n === 1 ? 'marked place' : 'marked places'
    : n === 1 ? 'shortlisted county' : 'shortlisted counties'
  const some = n > MAX_COMPARE_COUNTIES ? `${MAX_COMPARE_COUNTIES} of ${n.toLocaleString()}` : `${n}`
  return `Compare ${some} ${what}${isPlaced(props.countyId) ? '' : ', not including this one'} →`
})

/**
 * P5-58: this county, run against every data source that covers it. Written
 * out rather than imported from `@/lib/placeReport` on purpose — that module
 * pulls the knowledge base's API clients in, and this component is part of
 * the PUBLIC map's bundle. It only ever renders behind `canShortlist`, so a
 * logged-out visitor never sees it.
 */
const placeReportLink = computed(() => `/place?geoid=${encodeURIComponent(props.countyId)}`)

/** RF-3: "Shelby County, TN", for the question asked before leaving. */
const placeCounty = computed(() =>
  [props.countyName, stateCodeForFips(props.countyId.substring(0, 2))].filter(Boolean).join(', '),
)

const isDesktopView = computed(() => window.innerWidth > 768)

const stateName = computed(() => {
  const stateFIPS = props.countyId.substring(0, 2)
  return getStateNameFromFips(stateFIPS)
})

const formatPopulation = computed(() => {
  if (props.diversityData?.totalPopulation != null) {
    return props.diversityData.totalPopulation.toLocaleString()
  }
  return '?'
})

const formatPercentBlack = computed(() => {
  if (props.diversityData?.pct_Black != null) {
    return `${props.diversityData.pct_Black.toFixed(2)}%`
  }
  return '?'
})

const formatLifeExpectancy = computed(() => {
  if (props.lifeExpectancy != null) {
    return `${props.lifeExpectancy.toFixed(1)} years`
  }
  return '?'
})

const formatDiversityIndex = computed(() => {
  if (props.diversityData?.diversityIndex != null) {
    return `${props.diversityData.diversityIndex.toFixed(4)} of 1`
  }
  return '?'
})

const formatContamination = computed(() => {
  const total = typeof props.contaminationData === 'number'
    ? props.contaminationData
    : props.contaminationData?.total

  return total != null ? total : '?'
})

// BLO v2.0 computed properties
const formatBLOScoreV2 = computed(() => {
  if (props.combinedScoreV2?.blo_score_v2 != null) {
    return `${props.combinedScoreV2.blo_score_v2.toFixed(2)} of 5.0`
  }
  return null
})

const hasBLOV2Data = computed(() => !!props.combinedScoreV2)

const formatAvgWeeklyWage = computed(() => {
  if (props.economicData?.avg_weekly_wage != null) {
    return `$${props.economicData.avg_weekly_wage.toLocaleString()}`
  }
  return '?'
})

const formatMedianIncomeBlack = computed(() => {
  if (props.economicData?.median_income_black != null) {
    return `$${props.economicData.median_income_black.toLocaleString()}`
  }
  return '?'
})

const formatMedianHomeValue = computed(() => {
  if (props.housingData?.median_home_value != null) {
    return `$${props.housingData.median_home_value.toLocaleString()}`
  }
  return '?'
})

const formatMedianPropertyTax = computed(() => {
  if (props.housingData?.median_property_tax != null) {
    return `$${props.housingData.median_property_tax.toLocaleString()}`
  }
  return '?'
})

const formatHomeownershipBlack = computed(() => {
  if (props.housingData?.homeownership_rate_black != null) {
    return `${props.housingData.homeownership_rate_black.toFixed(1)}%`
  }
  return '?'
})

const formatPovertyRateBlack = computed(() => {
  if (props.equityData?.poverty_rate_black != null) {
    return `${props.equityData.poverty_rate_black.toFixed(1)}%`
  }
  return '?'
})

const formatBlackProgressIndex = computed(() => {
  if (props.equityData?.black_progress_index != null) {
    return props.equityData.black_progress_index.toFixed(2)
  }
  return '?'
})

// Transportation computed properties
const formatCommuteTime = computed(() => {
  if (props.transportationData?.most_frequent_commute_time) {
    return props.transportationData.most_frequent_commute_time
  }
  return 'N/A'
})

const formatDroveAlone = computed(() => {
  if (props.transportationData?.pct_drove_alone != null) {
    return `${props.transportationData.pct_drove_alone.toFixed(1)}%`
  }
  return 'N/A'
})

const formatPublicTransit = computed(() => {
  if (props.transportationData?.pct_public_transit != null) {
    return `${props.transportationData.pct_public_transit.toFixed(1)}%`
  }
  return 'N/A'
})

// Helper to calculate difference from national average
// isInverted: true for metrics where LOWER is better (poverty, contamination, etc.)
const getDiffFromAverage = (value: number | null | undefined, avgKey: string, isInverted: boolean = false) => {
  if (!nationalAverages.value || value == null) return ''

  const avg = nationalAverages.value[avgKey]
  if (avg == null) return ''

  const diff = value - avg
  const isPositive = isInverted ? diff < 0 : diff > 0
  const color = isPositive ? '#00aa00' : '#dd0000'

  // Calculate intensity based on percentage difference from average
  const pctDiff = Math.abs(diff / avg)
  const opacity = Math.min(0.4 + (pctDiff * 1.5), 1.0) // 0.4 to 1.0 opacity

  const sign = diff > 0 ? '+' : ''
  const formattedDiff = Math.abs(diff) > 100
    ? `${sign}${diff.toLocaleString(undefined, { maximumFractionDigits: 0 })}`
    : `${sign}${diff.toFixed(2)}`

  return `<span style="color: ${color}; opacity: ${opacity}; margin-left: 8px; font-weight: 600; font-size: 13px;">${formattedDiff} from avg</span>`
}

// Specific diff formatters for each metric type
const getBLOScoreDiff = computed(() => {
  if (props.combinedScoreV2?.blo_score_v2 != null) {
    return getDiffFromAverage(props.combinedScoreV2.blo_score_v2, 'blo_score_v2', false)
  }
  return ''
})

const getPopulationDiff = computed(() => {
  if (props.diversityData?.totalPopulation != null) {
    return getDiffFromAverage(props.diversityData.totalPopulation, 'total_population', false)
  }
  return ''
})

const getPctBlackDiff = computed(() => {
  if (props.diversityData?.pct_Black != null) {
    return getDiffFromAverage(props.diversityData.pct_Black, 'pct_black', false)
  }
  return ''
})

const getDiversityIndexDiff = computed(() => {
  if (props.diversityData?.diversityIndex != null) {
    return getDiffFromAverage(props.diversityData.diversityIndex, 'diversity_index', false)
  }
  return ''
})

const getLifeExpectancyDiff = computed(() => {
  if (props.lifeExpectancy != null) {
    return getDiffFromAverage(props.lifeExpectancy, 'life_expectancy', false)
  }
  return ''
})

const getContaminationDiff = computed(() => {
  const total = typeof props.contaminationData === 'number'
    ? props.contaminationData
    : props.contaminationData?.total

  if (total != null) {
    return getDiffFromAverage(total, 'contamination', true) // Lower is better
  }
  return ''
})

const getAvgWeeklyWageDiff = computed(() => {
  if (props.economicData?.avg_weekly_wage != null) {
    return getDiffFromAverage(props.economicData.avg_weekly_wage, 'avg_weekly_wage', false)
  }
  return ''
})

const getMedianIncomeBlackDiff = computed(() => {
  if (props.economicData?.median_income_black != null) {
    return getDiffFromAverage(props.economicData.median_income_black, 'median_income_black', false)
  }
  return ''
})

const getMedianHomeValueDiff = computed(() => {
  if (props.housingData?.median_home_value != null) {
    return getDiffFromAverage(props.housingData.median_home_value, 'median_home_value', true) // Lower is better for affordability
  }
  return ''
})

const getMedianPropertyTaxDiff = computed(() => {
  if (props.housingData?.median_property_tax != null) {
    return getDiffFromAverage(props.housingData.median_property_tax, 'median_property_tax', true) // Lower is better
  }
  return ''
})

const getHomeownershipBlackDiff = computed(() => {
  if (props.housingData?.homeownership_rate_black != null) {
    return getDiffFromAverage(props.housingData.homeownership_rate_black, 'homeownership_rate_black', false)
  }
  return ''
})

const getPovertyRateBlackDiff = computed(() => {
  if (props.equityData?.poverty_rate_black != null) {
    return getDiffFromAverage(props.equityData.poverty_rate_black, 'poverty_rate_black', true) // Lower is better
  }
  return ''
})

const getBlackProgressIndexDiff = computed(() => {
  if (props.equityData?.black_progress_index != null) {
    return getDiffFromAverage(props.equityData.black_progress_index, 'black_progress_index', false)
  }
  return ''
})
</script>

<style scoped>
/* DP-A9.3: the reader's own layers, above the public set. */
.active-section {
  margin-bottom: 14px;
  padding-bottom: 12px;
  border-bottom: 2px solid var(--blo-cream-divider, #e0d9ca);
}
.active-rank {
  margin: 2px 0 8px;
  font-size: 12px;
  color: var(--blo-stone, #6b6560);
  font-feature-settings: "tnum";
}
.active-source {
  margin-left: 8px;
  font-size: 11px;
  font-weight: 600;
  color: var(--blo-green-deep, #1f7a2e);
  text-decoration: none;
  white-space: nowrap;
}
.active-source--plain {
  text-decoration: none;
  cursor: default;
  color: var(--blo-ink-muted, #5c5c5c);
}

.active-source:hover,
.active-source:focus-visible {
  text-decoration: underline;
}

/* P5-55 shortlist row. */
.shortlist-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: -4px 0 10px;
}

.shortlist-link {
  font-size: 12px;
  font-weight: 600;
  color: var(--blo-green-deep, #1f7a2e);
  text-decoration: none;
}

.shortlist-link:hover {
  text-decoration: underline;
}

#detailed-popup {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  background: white;
  padding: 20px;
  border-radius: 8px;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.3);
  z-index: 1000;
  max-width: 500px;
  width: 90%;
  max-height: 80vh;
  overflow-y: auto;
}

#detailed-popup.desktop-view {
  max-width: 600px;
}

/* Phase 4e: when the rail (walk or inspect) is visible at right, shift the
   modal so it sits in the available left half — the rail and its spotlight
   stay visible behind the modal's siblings, not occluded by it. */
@media (min-width: 769px) {
  #detailed-popup.detailed-popup--with-rail {
    left: 0;
    right: calc(320px + 32px);
    transform: translateY(-50%);
    margin-left: auto;
    margin-right: auto;
  }
}

.detailed-popup-close {
  position: absolute;
  top: 10px;
  right: 10px;
  background: none;
  border: none;
  font-size: 30px;
  cursor: pointer;
  color: #666;
  line-height: 1;
  padding: 0;
  width: 44px;
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.detailed-popup-close:hover {
  color: #000;
}

.detailed-popup-close:focus {
  outline: 2px solid #4a90e2;
  outline-offset: 2px;
  border-radius: 4px;
}

.walkthrough-bar {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 10px 60px 10px 20px;
  background: #f0f7f2;
  border-bottom: 1px solid #d4e6da;
  font-size: 13px;
  color: #2d6a4f;
  font-weight: 500;
}

.walkthrough-btn {
  background: white;
  border: 1px solid #c0d9c8;
  border-radius: 4px;
  padding: 4px 12px;
  cursor: pointer;
  font-size: 14px;
  color: #2d6a4f;
  transition: all 0.15s;
}
.walkthrough-btn:hover:not(:disabled) {
  background: #e0efe5;
  border-color: #2d6a4f;
}
.walkthrough-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.walkthrough-counter {
  font-variant-numeric: tabular-nums;
  min-width: 60px;
  text-align: center;
}

.walkthrough-exit {
  background: transparent;
  border: none;
  color: #888;
  font-size: 11px;
  cursor: pointer;
  padding: 2px 6px;
  margin-left: 4px;
}
.walkthrough-exit:hover {
  color: #c0392b;
  text-decoration: underline;
}

@media (max-width: 768px) {
  #detailed-popup {
    width: 90% !important;
    max-width: none !important;
    max-height: 85vh !important;
  }

  .detailed-popup-content h2 {
    font-size: 20px;
    padding-right: 40px;
  }
}

.detailed-popup-content {
  margin-top: 10px;
}

.detailed-popup-content h2 {
  margin-top: 0;
  color: var(--blo-ink);
  font-family: var(--blo-font-display);
  font-weight: 500;
  font-size: 28px;
  letter-spacing: -0.01em;
  margin-bottom: 20px;
}

.county-stats-table {
  width: 100%;
  border-collapse: collapse;
  margin: 10px 0;
}

.county-stats-table tr {
  border-bottom: 1px solid #e0e0e0;
}

.county-stats-table td {
  padding: 8px 10px;
  line-height: 1.4;
}

.county-stats-table td.label {
  font-weight: 600;
  color: #555;
  width: 50%;
  text-align: left;
}

.county-stats-table td.value {
  color: #333;
  text-align: right;
  width: 50%;
}

.county-stats-table.compact tr {
  border-bottom: 1px solid #f0f0f0;
}

.county-stats-table.compact td {
  padding: 6px 10px;
  font-size: 14px;
}

.blo-v2-section,
.legacy-section {
  margin-top: 10px;
}

.score-header {
  display: flex;
  align-items: baseline;
  gap: 10px;
  margin-bottom: 20px;
  padding: 12px;
  background: linear-gradient(135deg, #f0f4f0 0%, #e8ded0 100%);
  border-radius: 6px;
  border-left: 4px solid #6b8e23;
}

.section-title {
  color: #2c3e50;
  font-size: 18px;
  margin: 15px 0 10px 0;
  border-bottom: 2px solid #3498db;
  padding-bottom: 5px;
}

.section-title.inline {
  margin: 0;
  border-bottom: none;
  padding-bottom: 0;
  font-size: 18px;
  font-weight: 600;
}

.score-value {
  font-size: 22px;
  font-weight: bold;
  color: #2d5016;
}

.every-measure {
  margin: 0;
  font-size: 13px;
  color: var(--blo-stone, #6b6560);
}
.subsection-title {
  color: #34495e;
  font-size: 14px;
  font-weight: 600;
  margin: 12px 0 6px 0;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}
</style>
