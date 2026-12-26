import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { mount } from '@vue/test-utils'

/** Who is reading. Null is a visitor to the public map. */
const internalUser = ref<{ username: string; role: string } | null>(null)
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser, internalAuthSettled: ref(true), internalAuthReady: Promise.resolve() }),
  registerLogoutHook: () => {},
}))
import CountyRail from '../CountyRail.vue'
import LeaveForPlaceReport from '../LeaveForPlaceReport.vue'
import { readStyles, mediaBlock, ruleFor } from '@/testing/sfcStyles'
import { stubViewportWidth, restoreViewport } from '@/testing/viewport'

/**
 * The national leaderboard's front door (P15-2).
 *
 * The rank explorer lists all 3,144 counties by BLO Livability Index and has
 * always worked with no query at all — `Map.vue`'s `rankExplorerCounties`
 * keeps a BLO fallback for exactly that. What it lacked was a way in: you had
 * to inspect a county first and then notice that the grey "rank 412th of
 * 3,144" line under its score is a button. These tests pin both doors open —
 * the new one, and the old one unchanged, since "unchanged" is the half of
 * this ticket that nothing else would catch.
 */

/** Three rows, enough to tell "highlighted" from "not". */
const RANK_ROWS = [
  { geoId: '13121', rank: 1, name: 'Fulton County', stateAbbr: 'GA', scoreFmt: '4.21' },
  { geoId: '37119', rank: 2, name: 'Mecklenburg County', stateAbbr: 'NC', scoreFmt: '4.08' },
  { geoId: '48201', rank: 3, name: 'Harris County', stateAbbr: 'TX', scoreFmt: '3.94' },
]

/** The rail with no county behind it — what a bare `/` has to offer. */
const EMPTY_COUNTY = {
  visible: true,
  mode: 'inspect' as const,
  countyName: '',
  stateName: '',
  score: null,
  stats: [],
  currentGeoId: null,
  rankCounties: RANK_ROWS,
}

/**
 * Open the leaderboard the way `Map.vue` does.
 *
 * The rail is mounted once for the life of the app and gated internally on
 * `visible`, so the `view` ref's initialiser runs long before anyone presses
 * anything: the watch on `initialView` is the only path that ever reaches the
 * rank view in production. Mounting straight into `initialView: 'rank'` would
 * test a code path the app never takes.
 */
async function openLeaderboard(extra: Record<string, unknown> = {}) {
  const rail = mount(CountyRail, {
    props: { ...EMPTY_COUNTY, visible: false, initialView: null, ...extra },
  })
  await rail.setProps({ visible: true, initialView: 'rank' })
  return rail
}

describe('CountyRail — the rank explorer opens on its own (P15-2)', () => {
  /**
   * jsdom lays nothing out and so ships no `scrollIntoView`, which the rank
   * view calls to centre the current county's row — an unhandled rejection
   * out of a `nextTick`, not a failure, which is the worse kind. A gap in the
   * environment rather than in the code; `DocumentViewer.spec.ts:177` fills
   * the same one the same way.
   */
  beforeEach(() => {
    Element.prototype.scrollIntoView = () => {}
  })

  it('opens on the leaderboard with no county inspected and no row highlighted', async () => {
    const rail = await openLeaderboard()

    const list = rail.get('[data-testid="county-rail-rank-list"]')
    expect(rail.findAll('[data-testid="county-rail-rank-row"]')).toHaveLength(3)
    expect(list.text()).toContain('Fulton County')
    expect(rail.get('.rail-rank-sub').text()).toContain('3 counties')

    // No county behind the list: nothing is "current", so nothing highlights
    // and the list is left sitting at the top.
    expect(rail.findAll('.rail-rank-row--current')).toHaveLength(0)
    expect(rail.find('[aria-current]').exists()).toBe(false)

    // And no Back arrow, because there is no detail view to go back to —
    // pressing it would strand the visitor on a blank county card.
    expect(rail.find('[data-testid="county-rail-back"]').exists()).toBe(false)
    expect(rail.get('.rail-eyebrow').text()).toBe('Rankings')
  })

  it('calls itself rankings, not an inspection, while it is the leaderboard', async () => {
    const rail = await openLeaderboard()
    expect(rail.get('[data-testid="county-rail"]').attributes('aria-label')).toBe('County rankings')
    expect(rail.get('.rail-exit').attributes('aria-label')).toBe('Close rankings')
    expect(rail.get('.rail-collapse').attributes('aria-label')).toBe('Collapse rankings')
  })

  it('still reaches the leaderboard when it is the mounted-in view', () => {
    // The belt to openLeaderboard()'s braces: a rail constructed with
    // `initialView: 'rank'` already set lands there too, so the ref
    // initialiser and the watch cannot disagree.
    const rail = mount(CountyRail, { props: { ...EMPTY_COUNTY, initialView: 'rank' } })
    expect(rail.find('[data-testid="county-rail-rank-list"]').exists()).toBe(true)
  })

  it('inspects the county whose row is clicked, and shows it', async () => {
    const rail = await openLeaderboard()
    await rail.findAll('.rail-rank-row-btn')[1].trigger('click')

    expect(rail.emitted('select-county')).toEqual([['37119']])
    // The rail returns to detail on its own so the pick is visible at once;
    // the parent supplies the county it was handed.
    expect(rail.find('[data-testid="county-rail-rank-list"]').exists()).toBe(false)
    await rail.setProps({ currentGeoId: '37119', countyName: 'Mecklenburg County', stateName: 'North Carolina' })
    expect(rail.get('.rail-county-name').text()).toBe('Mecklenburg County')
  })

  it('leaves the inspect → rank line path alone, highlight and Back included', async () => {
    const rail = mount(CountyRail, {
      props: {
        visible: true,
        mode: 'inspect' as const,
        countyName: 'Harris County',
        stateName: 'Texas',
        score: 3.94,
        stats: [],
        currentGeoId: '48201',
        scoreRank: { rank: 3, total: 3144 },
        rankCounties: RANK_ROWS,
        initialView: 'detail' as const,
      },
    })

    const rankLine = rail.get('[data-testid="county-rail-score-rank"]')
    expect(rankLine.text()).toContain('rank 3rd of 3,144')
    await rankLine.trigger('click')

    const current = rail.findAll('.rail-rank-row--current')
    expect(current).toHaveLength(1)
    expect(current[0].text()).toContain('Harris County')
    expect(current[0].get('button').attributes('aria-current')).toBe('true')

    // Back still returns to the county it came from.
    await rail.get('[data-testid="county-rail-back"]').trigger('click')
    expect(rail.get('.rail-county-name').text()).toBe('Harris County')
  })

  /**
   * P15-3: the leaderboard has to take the keyboard with it.
   *
   * The welcome overlay's other two doors land focus in the prompt box and on
   * the first layer checkbox. This one opened the rail and left focus on the
   * `<body>` the dismissed overlay dropped it to, so the visitor who asked
   * for the rankings had to Tab the length of the document to reach the thing
   * they had just opened.
   */
  describe('taking the keyboard with it (P15-3)', () => {
    it('lands focus on the rail itself, not on the first control inside it', async () => {
      const rail = mount(CountyRail, {
        attachTo: document.body,
        props: { ...EMPTY_COUNTY, visible: false, initialView: null },
      })

      // The host's own sequence: open the rail and ask for focus in the same
      // tick, without waiting for a render. The rail is `v-if`'d on `visible`,
      // so there is no element to focus yet — the seam owns that wait.
      void rail.setProps({ visible: true, initialView: 'rank' })
      await rail.vm.focus()

      const aside = rail.get('[data-testid="county-rail"]').element
      expect(document.activeElement).toBe(aside)
      // Focusable on purpose and not a tab stop: it is a destination for a
      // host handing focus over, not a new stop in everyone else's Tab order.
      expect(aside.getAttribute('tabindex')).toBe('-1')

      // Emphatically not the first control. That is the collapse chevron,
      // which announces "Collapse rankings" and names nothing about what just
      // opened; the first meaningful one is a rank row, which starts a reader
      // inside a list whose heading they have not heard yet.
      expect(document.activeElement).not.toBe(rail.get('.rail-collapse').element)
      rail.unmount()
    })

    it('does nothing when there is no rail on screen to focus', async () => {
      const rail = mount(CountyRail, {
        attachTo: document.body,
        props: { ...EMPTY_COUNTY, visible: false, initialView: null },
      })
      await rail.vm.focus()
      expect(document.activeElement).toBe(document.body)
      rail.unmount()
    })
  })

  describe('on a phone', () => {
    afterEach(restoreViewport)

    it('renders one rankings surface, not two', async () => {
      stubViewportWidth(390)
      // The worst case: a query is live, so Phase 4h's mobile `rankings`
      // view has rows of its own and would be the rail's default. The
      // leaderboard was asked for explicitly, so it wins — and because the
      // rail has a single `view`, the loser renders nothing rather than
      // stacking a second list under the first.
      const rail = await openLeaderboard({
        rankingsCounties: RANK_ROWS,
        queryDescriptor: 'Black Homeownership',
      })

      expect(rail.findAll('.rail-rank-list')).toHaveLength(1)
      expect(rail.find('[data-testid="county-rail-rank-list"]').exists()).toBe(true)
      expect(rail.find('[data-testid="county-rail-rankings-list"]').exists()).toBe(false)
      expect(rail.find('.rail-rankings-head').exists()).toBe(false)

      // The other candidate for a second surface is RankingPanel, which is
      // off at this width (Phase 4h). jsdom computes no layout, so the rule
      // itself is the assertion — see sfcStyles.
      const mobile = mediaBlock(readStyles('src/components/RankingPanel.vue'), 768)
      expect(ruleFor(mobile, '.ranking-panel')).toContain('display: none')
    })
  })
})

/**
 * DP-A9.4 — a stat's source is a link.
 *
 * It was an `aria-hidden` span with the provenance hidden in a `title=`
 * attribute, reachable by hover and by nothing else: not by a keyboard, not
 * on a phone, not by a screen reader. And the provenance of a number like
 * "100% Black homeownership" in a county of four hundred people is the whole
 * of whether it means anything.
 */
describe('CountyRail — where a number came from (DP-A9.4)', () => {
  const STATS = [
    {
      layerId: 'pct_Black',
      name: 'Percent Black',
      value: '44.5%',
      delta: 'neutral' as const,
      tooltip: 'Share of residents who are Black.\nSource: US Census Bureau (2023)',
      sourceHref: '/layers/pct_Black',
      sourceLabel: 'US Census Bureau',
    },
    {
      layerId: 'internal-hospitals~per_10k',
      name: 'Hospitals per 10,000 residents',
      value: '3.2 per 10,000 residents',
      tooltip: 'Source: HIFLD (2026)',
      sourceHref: '/library/hospitals',
      sourceLabel: 'HIFLD',
    },
  ]

  function mountWithStats() {
    return mount(CountyRail, {
      props: {
        visible: true,
        mode: 'inspect' as const,
        countyName: 'Fulton County',
        stateName: 'Georgia',
        score: 3.9,
        scoreScale: 5 as const,
        stats: STATS,
        currentGeoId: '13121',
      },
      global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } },
    })
  }

  it('offers the ⓘ as a real button a keyboard can reach', async () => {
    const w = mountWithStats()
    const info = w.findAll('.rail-stat-info')
    expect(info).toHaveLength(2)
    // Not a decorative span any more: it is the control that opens the note.
    expect(info[0].element.tagName).toBe('BUTTON')
    expect(info[0].attributes('aria-hidden')).toBeUndefined()
    expect(info[0].attributes('aria-label')).toBe('About Percent Black')
    expect(info[0].attributes('aria-expanded')).toBe('false')

    await info[0].trigger('click')
    expect(w.get('.rail-stat-tooltip').text()).toContain('US Census Bureau (2023)')
    expect(w.findAll('.rail-stat-info')[0].attributes('aria-expanded')).toBe('true')
    w.unmount()
  })

  it('gives a visitor the source in words and no link to a team page', async () => {
    internalUser.value = null
    const w = mountWithStats()
    await w.findAll('.rail-stat-info')[0].trigger('click')
    expect(w.get('.rail-stat-tooltip').text()).toContain('US Census Bureau (2023)')
    expect(w.find('[data-testid="rail-stat-source"]').exists()).toBe(false)
    expect(w.html()).not.toContain('/layers/pct_Black')
    w.unmount()
  })

  it('links a public measure to its own page and a held dataset to its entry', async () => {
    internalUser.value = { username: 'maria', role: 'internal' }
    const w = mountWithStats()
    const info = w.findAll('.rail-stat-info')

    await info[0].trigger('click')
    let link = w.get('[data-testid="rail-stat-source"]')
    expect(link.attributes('href')).toBe('/layers/pct_Black')
    expect(link.text()).toContain('US Census Bureau')

    await info[1].trigger('click')
    link = w.get('[data-testid="rail-stat-source"]')
    expect(link.attributes('href')).toBe('/library/hospitals')
    expect(link.text()).toContain('HIFLD')
    w.unmount()
  })

  it('shows no link for a measure that has no page', async () => {
    const w = mount(CountyRail, {
      props: {
        visible: true,
        mode: 'inspect' as const,
        countyName: 'Fulton County',
        stateName: 'Georgia',
        score: null,
        stats: [{ layerId: 'x', name: 'Something', value: '1', tooltip: 'No source given.' }],
        currentGeoId: '13121',
      },
      global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } },
    })
    await w.get('.rail-stat-info').trigger('click')
    expect(w.get('.rail-stat-tooltip').text()).toBe('No source given.')
    expect(w.find('[data-testid="rail-stat-source"]').exists()).toBe(false)
    w.unmount()
  })

  it('gives the ⓘ a focus ring, since reaching it by keyboard is the point', () => {
    const styles = readStyles('src/components/CountyRail.vue')
    expect(ruleFor(styles, '.rail-stat-info:focus-visible')).toContain('outline')
  })
})

/**
 * DP-D3 (DW-6) — the same rail, inside a pane.
 *
 * The set page grew `SetCountyDrawer` because this component could not be
 * mounted unedited: `position: fixed` with viewport offsets hangs a panel in
 * the middle of the screen whatever an in-flow table is scrolled to. The
 * `placement` prop is what retires that reason, so these tests pin the
 * override — and pin that the fixed default is unchanged, which is the half
 * nothing else would catch.
 */
describe('CountyRail — mounted inside a pane (DP-D3)', () => {
  const INLINE = {
    visible: true,
    mode: 'inspect' as const,
    countyName: 'Acadia Parish, LA',
    stateName: '',
    score: 61.2,
    scoreScale: 100 as const,
    stats: [{ layerId: 'internal-broadband', name: 'Broadband access', value: '71.0%' }],
    currentGeoId: '22001',
  }

  const stubs = { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } }

  it('takes the inline class only when the host asks for it', () => {
    const fixed = mount(CountyRail, { props: INLINE, global: { stubs } })
    expect(fixed.get('[data-testid="county-rail"]').classes()).not.toContain('county-rail--inline')
    fixed.unmount()

    const inline = mount(CountyRail, {
      props: { ...INLINE, placement: 'inline' as const },
      global: { stubs },
    })
    expect(inline.get('[data-testid="county-rail"]').classes()).toContain('county-rail--inline')
    inline.unmount()
  })

  it('drops every fixed offset for an inline mount, at both widths', () => {
    const css = readStyles('src/components/CountyRail.vue')

    // The default is still the public map's overlay.
    const fixed = ruleFor(css, '.county-rail')
    expect(fixed).toContain('position: fixed')
    expect(fixed).toContain('z-index: 25')

    // Inline is positioned by the box its host puts it in, and nothing else:
    // no viewport offsets, no stacking context, no overlay entrance.
    const inline = ruleFor(css, '.county-rail--inline')
    expect(inline).toContain('position: static')
    expect(inline).toContain('z-index: auto')
    expect(inline).toContain('animation: none')
    for (const side of ['top', 'right', 'bottom', 'left']) {
      expect(inline).toContain(`${side}: auto`)
    }

    // A phone's rail is a sheet pinned to the bottom of the screen; the
    // override has to be repeated inside the breakpoint or those offsets win.
    const phone = mediaBlock(css, 768)
    expect(ruleFor(phone, '.county-rail--inline')).toContain('width: 100%')
  })

  it('offers the place report only when the host hands it one, and keeps the href whole', () => {
    const none = mount(CountyRail, { props: INLINE, global: { stubs } })
    expect(none.find('[data-testid="county-rail-place"]').exists()).toBe(false)
    none.unmount()

    // The public map puts its own URL in `from=`, which is what lets the
    // report reopen on this score rather than the default index (DP-D4).
    const href = '/place?geoid=22001&from=%2F%3Flayers%3Dinternal-broadband&fromTitle=Acadia+Parish%2C+LA'
    const w = mount(CountyRail, { props: { ...INLINE, placeHref: href }, global: { stubs } })
    const link = w.get('[data-testid="county-rail-place"]')
    expect(link.text()).toContain('Place report')
    expect(link.attributes('href')).toBe(href)
    w.unmount()
  })

  it('hands the confirm the county and the state, however the host spells them (RF-3)', () => {
    const named = (over: Record<string, unknown>) =>
      mount(CountyRail, { props: { ...INLINE, placeHref: '/place?geoid=22001', ...over }, global: { stubs } })
        .getComponent(LeaveForPlaceReport)
        .props('county')
    // A pane's county name already ends in the state…
    expect(named({})).toBe('Acadia Parish, LA')
    // …and the public map passes the state separately, in full.
    expect(named({ countyName: 'Acadia Parish', stateName: 'Louisiana' })).toBe('Acadia Parish, LA')
  })

  it('puts the county’s own actions under its name, above the numbers', () => {
    const w = mount(CountyRail, { props: { ...INLINE, placeHref: '/place?geoid=22001' }, global: { stubs } })
    const order = [...w.element.querySelectorAll('.rail-county, .rail-exits, .rail-score, .rail-stats')].map(el => el.classList[0])
    expect(order.slice(0, 2)).toEqual(['rail-county', 'rail-exits'])
    expect(order.length).toBeGreaterThan(2)
    w.unmount()
  })

  it('asks before the place report unless the host says nothing would be lost', () => {
    const losing = (over: Record<string, unknown>) =>
      mount(CountyRail, { props: { ...INLINE, placeHref: '/place?geoid=22001', ...over }, global: { stubs } })
        .getComponent(LeaveForPlaceReport)
        .props('nothingToLose')
    expect(losing({})).toBe(false)
    expect(losing({ nothingToLose: true })).toBe(true)
  })

  it('keeps walk mode out of an inspect rail, however it is placed', () => {
    const w = mount(CountyRail, {
      props: { ...INLINE, placement: 'inline' as const },
      global: { stubs },
    })
    // The prev/next footer is walk mode's and only walk mode's.
    expect(w.text()).not.toContain('Next')
    expect(w.find('.rail-nav').exists()).toBe(false)
    w.unmount()
  })
})

describe('CountyRail — a land search that could not run', () => {
  const LAND = { loading: false, attempted: true, resultCount: 0, results: [], selectedId: null }
  const mountLand = (landSearch: Record<string, unknown>) =>
    mount(CountyRail, {
      props: { visible: true, mode: 'inspect' as const, countyName: 'Fulton County', stateName: 'Georgia', score: 3.9, scoreScale: 5 as const, stats: [], currentGeoId: '13121', landSearch } as never,
      global: { stubs: { RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' } } },
    })

  it('says the listings are unavailable, not that there are none', () => {
    const w = mountLand({ ...LAND, failed: true })
    expect(w.get('[data-testid="rail-land-failed"]').text()).toContain('not available right now')
    expect(w.text()).not.toContain('No listings nearby')
    w.unmount()
  })

  it('still says "No listings nearby" when the search ran and found nothing', () => {
    const w = mountLand(LAND)
    expect(w.find('[data-testid="rail-land-failed"]').exists()).toBe(false)
    expect(w.text()).toContain('No listings nearby')
    w.unmount()
  })
})
