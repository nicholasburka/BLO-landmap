import { describe, it, expect, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import LensHeader from '../LensHeader.vue'
import { readStyles, ruleFor } from '@/testing/sfcStyles'
import type { ScoringFilter } from '@/types/mapTypes'

/**
 * P15-4 — the way back to the welcome.
 *
 * Dismissal is permanent per browser and `WelcomeCard` left no route back at
 * all, so the overlay that replaced it would have been a screen you can only
 * ever lose: *"click the thing that explains it"* has no referent for anyone
 * recommending the map to a colleague. The Lens header is where that route
 * lives, and these tests pin the three things about it that would otherwise
 * drift — that it is there in both of the header's states, that it is a Show
 * rather than another pill, and that tapping it does not also work the phone
 * drawer it sits inside.
 */

/** The header's own prop shape. LensHeader declares it inline and exports
 *  nothing, and leaving the two fixtures below to inference types the empty
 *  arrays as `never[]` — so the querying case cannot be handed to the same
 *  `mount` call as the resting one. */
interface HeaderProps {
  scoringChips: { id: string; name: string; arrow: string; directionClass: string }[]
  activeFilters: ScoringFilter[]
  limit: number | null
  defaultLayerName: string
}

/** No query yet: the state a first-time visitor's Lens is actually in. */
const AT_REST: HeaderProps = {
  scoringChips: [],
  activeFilters: [],
  limit: null,
  defaultLayerName: 'BLO Livability Index',
}

/** A query running, which swaps the whole header for its two-row layout. */
const QUERYING: HeaderProps = {
  ...AT_REST,
  scoringChips: [
    { id: 'pct_Black', name: 'Black Population Rate', arrow: '↑', directionClass: 'dir-higher' },
  ],
  limit: 10,
}

describe('LensHeader — the way back to the welcome (P15-4)', () => {
  it('offers it whether or not a query is running', () => {
    for (const props of [AT_REST, QUERYING]) {
      const w = mount(LensHeader, { props })
      expect(w.get('[data-testid="lens-what-is-this"]').text()).toBe('What is this?')
      w.unmount()
    }
  })

  it('asks the host to re-open, and decides nothing itself', async () => {
    const w = mount(LensHeader, { props: AT_REST })
    await w.get('[data-testid="lens-what-is-this"]').trigger('click')
    expect(w.emitted('what-is-this')).toHaveLength(1)
    // Emphatically not `clear`: re-opening the welcome must not reset the
    // map, and the two controls sit inches apart.
    expect(w.emitted('clear')).toBeUndefined()
    w.unmount()
  })

  /**
   * "A Show, and a small one" (P15-4). `Clear ×` next to it is a bordered
   * pill because resetting the map and the conversation is a consequence;
   * re-reading an onboarding screen is not, and P9-13's rule is that the
   * heavier vocabulary means something.
   */
  it('wears the quiet text vocabulary, not the pill beside it', () => {
    const w = mount(LensHeader, { props: QUERYING })
    const classes = w.get('[data-testid="lens-what-is-this"]').classes()
    expect(classes).toContain('blo-type-action')
    expect(classes).not.toContain('lens-hd-clear')
    expect(classes).not.toContain('blo-act')
    w.unmount()
  })

  /**
   * On a phone the entire header strip is the drawer's expand target
   * (`Lens.vue`'s `onHeaderClick`), so a control inside it that lets its
   * click through does two things at once — re-opens the welcome AND slides
   * the panel open underneath it. `Clear ×` has carried `@click.stop` for
   * the same reason since it shipped.
   */
  it('does not also work the drawer it sits inside', async () => {
    const bubbled = vi.fn()
    const w = mount(LensHeader, { props: AT_REST, attachTo: document.body })
    w.element.parentElement!.addEventListener('click', bubbled)

    await w.get('[data-testid="lens-what-is-this"]').trigger('click')
    expect(bubbled).not.toHaveBeenCalled()

    // The control case, so this test fails for the right reason: an
    // ordinary click anywhere else in the header does reach the strip.
    await w.get('.lens-hd-default').trigger('click')
    expect(bubbled).toHaveBeenCalledTimes(1)

    w.element.parentElement!.removeEventListener('click', bubbled)
    w.unmount()
  })

  /** jsdom parses no stylesheets, so the reset itself is the assertion. */
  it('resets only the chrome a <button> brings, never the type', () => {
    const rule = ruleFor(readStyles('src/components/LensHeader.vue'), '.lens-hd-what')
    // A UA button's font family, border, padding and background have to go.
    expect(rule).toMatch(/font-family:\s*inherit/)
    expect(rule).toMatch(/border:\s*none/)
    // Size, weight and colour must NOT be restated: scoped styles outrank
    // `.blo-type-action`, so a font-size here would quietly opt this control
    // out of the vocabulary its class says it wears.
    expect(rule).not.toMatch(/font-size:/)
    expect(rule).not.toMatch(/font-weight:/)
    expect(rule).not.toMatch(/(^|[^-])color:/)
  })
})

/**
 * MW-4 — the headline names what the reader asked for.
 *
 * What Nick saw: `/?layers=internal-<a point layer>` opened the public map on
 * that layer's points and the panel said "SHOWING BLO LIVABILITY INDEX". Both
 * halves of that were true — the index really is still drawn underneath — and
 * the subject of the view was the one thing the headline could not see,
 * because it decides from SCORED COUNTY LAYERS and a drawn layer is in no
 * scoring query at all. So the drawn layers are passed in and named.
 */
describe('LensHeader — naming the layers that are drawn (MW-4)', () => {
  it('names them first, with the choropleth under them', () => {
    const w = mount(LensHeader, {
      props: { ...AT_REST, pointLayerNames: ['Data centers'] },
    })
    // Not "BLO Livability Index" alone, which was the defect, and not "Data
    // centers" alone either — the index IS on under the points, and a panel
    // that denied it would be wrong in the other direction.
    expect(w.get('.lens-hd-default').text()).toBe('Data centers · BLO Livability Index')
    w.unmount()
  })

  it('names several, in the order they were given', () => {
    const w = mount(LensHeader, {
      props: { ...AT_REST, pointLayerNames: ['Data centers', 'Transmission lines'] },
    })
    expect(w.get('.lens-hd-default').text()).toBe(
      'Data centers · Transmission lines · BLO Livability Index',
    )
    w.unmount()
  })

  it('says them next to a running query too, which the descriptor cannot', () => {
    const w = mount(LensHeader, {
      props: { ...QUERYING, pointLayerNames: ['Data centers'] },
    })
    expect(w.get('.lens-hd-descriptor').text()).toBe('Black Population')
    expect(w.get('[data-testid="lens-drawn"]').text()).toBe('Data centers')
    w.unmount()
  })

  it('renders exactly the header it always did when nothing is drawn', () => {
    const bare = mount(LensHeader, { props: AT_REST })
    const given = mount(LensHeader, { props: { ...AT_REST, pointLayerNames: [] } })
    expect(given.html()).toBe(bare.html())
    expect(bare.get('.lens-hd-default').text()).toBe('BLO Livability Index')
    // No empty line where the drawn layers would be.
    expect(bare.find('[data-testid="lens-drawn"]').exists()).toBe(false)
    bare.unmount()
    given.unmount()
  })
})

/**
 * DW-5 — the same header over a pane.
 *
 * `PaneLens` mounts this component rather than keeping a second headline of
 * its own, which is how the pane came to say something different from the
 * Lens about the same map. Two of these controls have no referent inside a
 * library page, so each takes a flag that defaults to the public map's
 * answer: nothing about `/` changes, and the pane turns them off.
 */
describe('LensHeader — a host that cannot honour a control turns it off (DW-5)', () => {
  it('keeps both controls by default, which is the public map', () => {
    const w = mount(LensHeader, { props: QUERYING })
    expect(w.find('[data-testid="lens-what-is-this"]').exists()).toBe(true)
    expect(w.find('.lens-hd-clear').exists()).toBe(true)
    w.unmount()
  })

  /** `Clear ×` resets the map AND the conversation AND the listings — one
   *  page's answer has nothing of that kind to reset, and a control that
   *  promised it would be lying. */
  it('drops Clear × without dropping the query it describes', () => {
    const w = mount(LensHeader, { props: { ...QUERYING, canClear: false } })
    expect(w.find('.lens-hd-clear').exists()).toBe(false)
    expect(w.text()).not.toContain('Clear')
    // The header still says what is running: only the control is gone.
    expect(w.get('.lens-hd-descriptor').text()).toBe('Black Population')
    w.unmount()
  })

  /** The welcome overlay belongs to `/`, so there is nothing for a pane to
   *  re-open. Both states, because the control sits outside them. */
  it('drops What is this? in either state', () => {
    for (const props of [AT_REST, QUERYING]) {
      const w = mount(LensHeader, { props: { ...props, canWhatIsThis: false } })
      expect(w.find('[data-testid="lens-what-is-this"]').exists()).toBe(false)
      expect(w.text()).not.toContain('What is this?')
      w.unmount()
    }
  })
})

/**
 * DP-A9.6 — the headline's "+N" renders.
 *
 * On screen it read "Fixed broadband at 100/20 Mbps (FC…" over a three-layer
 * score. The descriptor was one truncating line holding both the measure's
 * name and the count of the others, so the half that said "there are two
 * more layers in this" was the half the ellipsis ate — every time, because
 * the name is always longer than the count.
 */
describe('LensHeader — the headline keeps its "+N" (DP-A9.6)', () => {
  const chip = (name: string, id = name) => ({ id, name, arrow: '↑', directionClass: 'dir-higher' })

  const withChips = (names: string[]) =>
    mount(LensHeader, {
      props: { ...AT_REST, scoringChips: names.map(n => chip(n)), limit: 10 },
    })

  it('renders the count as its own element, which cannot be truncated away', () => {
    const w = withChips([
      'Fixed broadband at 100/20 Mbps (FCC)',
      'Hospitals per 10,000 residents',
      'Median Home Value',
    ])
    expect(w.get('[data-testid="lens-descriptor-more"]').text()).toBe('+2')
    expect(w.get('.lens-hd-descriptor-name').text()).toBe('Fixed broadband at 100/20 Mbps')
    w.unmount()
  })

  it('shortens the name with the publisher parenthetical the catalog added', () => {
    const w = withChips(['Fixed broadband at 100/20 Mbps (FCC)'])
    expect(w.get('.lens-hd-descriptor-name').text()).toBe('Fixed broadband at 100/20 Mbps')
    // One layer: there is no "+N" to render.
    expect(w.find('[data-testid="lens-descriptor-more"]').exists()).toBe(false)
    w.unmount()
  })

  it('still strips the trailing redundant word', () => {
    expect(withChips(['Black Homeownership Rate']).get('.lens-hd-descriptor-name').text())
      .toBe('Black Homeownership')
  })

  it('never shortens a name away to nothing', () => {
    // A layer whose whole name is a parenthetical keeps it, rather than
    // rendering an empty headline.
    expect(withChips(['(FCC)']).get('.lens-hd-descriptor-name').text()).toBe('(FCC)')
  })

  it('lets the name shrink and holds the count at its full size', () => {
    const styles = readStyles('src/components/LensHeader.vue')
    expect(ruleFor(styles, '.lens-hd-descriptor-name')).toContain('text-overflow: ellipsis')
    expect(ruleFor(styles, '.lens-hd-descriptor-more')).toContain('flex: 0 0 auto')
  })

  it('keeps the full list in the title, for anyone who wants all three', () => {
    const w = withChips(['A Rate', 'B', 'C'])
    expect(w.get('.lens-hd-descriptor').attributes('title')).toBe('A Rate · B · C')
    w.unmount()
  })
})

/**
 * DP-A6 — "Copy link to this map", and DP-A7's one line about what a link
 * could not restore.
 */
describe('LensHeader — copy link and the link notice', () => {
  it('copies the address bar, which is what the map writes to', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const w = mount(LensHeader, { props: { ...AT_REST, canCopyLink: true } })
    const button = w.get('[data-testid="lens-copy-link"]')
    expect(button.text()).toBe('Copy link to this map')

    await button.trigger('click')
    expect(writeText).toHaveBeenCalledWith(window.location.href)
    // The label changes after the clipboard promise settles.
    await flushPromises()
    expect(w.get('[data-testid="lens-copy-link"]').text()).toBe('Link copied')
    w.unmount()
    vi.unstubAllGlobals()
  })

  it('copies the URL the host handed it, when it hands one', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const w = mount(LensHeader, {
      props: { ...AT_REST, canCopyLink: true, shareUrl: 'https://blo.test/?layers=pct_Black' },
    })
    await w.get('[data-testid="lens-copy-link"]').trigger('click')
    expect(writeText).toHaveBeenCalledWith('https://blo.test/?layers=pct_Black')
    w.unmount()
    vi.unstubAllGlobals()
  })

  it('says what happened when the browser refuses the clipboard', async () => {
    // `writeText` rejects when the document is not focused, which is routine.
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('not focused')) } })
    const w = mount(LensHeader, { props: { ...AT_REST, canCopyLink: true } })
    await w.get('[data-testid="lens-copy-link"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="lens-copy-link"]').text()).toContain("Couldn't copy")
    w.unmount()
    vi.unstubAllGlobals()
  })

  it('is off unless the host asks — a pane has no address bar of its own', () => {
    const w = mount(LensHeader, { props: AT_REST })
    expect(w.find('[data-testid="lens-copy-link"]').exists()).toBe(false)
    w.unmount()
  })

  it('renders the link notice in both header states, and nothing when there is none', () => {
    for (const props of [AT_REST, QUERYING]) {
      const w = mount(LensHeader, {
        props: { ...props, notice: '2 layers in this link are not available to you.' },
      })
      const notice = w.get('[data-testid="lens-notice"]')
      expect(notice.text()).toBe('2 layers in this link are not available to you.')
      // A status region, so a screen reader is told without being interrupted.
      expect(notice.attributes('role')).toBe('status')
      w.unmount()
    }
    const quiet = mount(LensHeader, { props: AT_REST })
    expect(quiet.find('[data-testid="lens-notice"]').exists()).toBe(false)
    quiet.unmount()
  })
})
