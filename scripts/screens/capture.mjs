#!/usr/bin/env node
/**
 * Screenshots of the screens Phase A changes, against a mocked API.
 *
 *   node scripts/screens/capture.mjs --base http://localhost:5180 --out screenshots/phase-a/before
 *   …add --only set-counties,compare to take some of them, and --width 390 for
 *   a phone (the default is 1440).
 *
 * The three shortlisted counties are marked in the current set. For a client
 * from before PP-A3, `--shortlist device` puts them in the browser's own
 * shortlist instead, and leaves out the screens that client does not have.
 *
 * Start the client yourself, with any non-empty Mapbox token (the map cannot
 * draw here, but Mapbox throws on an empty one):
 *
 *   VITE_API_URL=http://localhost:5180 VITE_MAPBOX_ACCESS_TOKEN=pk.none npx vite --port 5180 --strictPort
 *
 * Two things are hidden from the pictures (HIDDEN below): the Vue devtools
 * pill, which only a dev server has, and the map's "Loading counties…" overlay,
 * which never clears here because the basemap is blocked.
 *
 * Exits 1 when a screen fails or an API call had no mock.
 */
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'
import { installFakeApi } from './fakeApi.mjs'
import { COMPARE_LAYERS, SET_SLUG, SHORTLIST } from './fixtures.mjs'

// `require`, not `import`: Playwright is installed globally, not in this repo.
const { chromium } = createRequire(import.meta.url)('playwright')

const { values: args } = parseArgs({
  options: { base: { type: 'string' }, out: { type: 'string' }, only: { type: 'string' }, shortlist: { type: 'string', default: 'set' }, width: { type: 'string', default: '1440' } },
})
if (!args.base || !args.out || !['set', 'device'].includes(args.shortlist)) {
  console.error('usage: capture.mjs --base <url> --out <dir> [--only name,name] [--shortlist set|device] [--width px]')
  process.exit(2)
}
const base = args.base.replace(/\/$/, '')
const out = resolve(args.out)
const only = args.only?.split(',')
const width = Number(args.width)
const phone = width < 641

/**
 * Where a screen starts: which set is current, and where the counties are.
 * `kept` is the usual one, and the only one that depends on `--shortlist`.
 */
const STARTS = {
  kept: args.shortlist === 'device' ? { device: SHORTLIST } : { places: SHORTLIST },
  empty: {},
  // A shortlist waiting to be moved into a set with nothing marked: a draft
  // takes it at once, and a published set asks.
  moving: { device: SHORTLIST, status: 'draft' },
  asking: { device: SHORTLIST },
  // Somebody else's draft, seen by its link.
  otherDraft: { places: SHORTLIST, currentSet: null, status: 'draft', owner: 'sam' },
  noSet: { device: SHORTLIST, currentSet: null },
}

function seedOf({ places, currentSet = SET_SLUG, status, owner }) {
  return db => {
    if (status) db.sets[0].status = status
    if (owner) Object.assign(db.sets[0], { owner, ownerId: 2, savedBy: owner })
    db.prefs.currentSet = currentSet
    if (places) {
      db.sets[0].selections = [
        { id: 'places', name: 'Marked places', places: [...places], live: false, savedAt: '2026-12-18T15:20:00.000Z' },
      ]
    }
  }
}

const id = name => `[data-testid="${name}"]`
const HIDDEN = '#__vue-devtools-container__, .loading-overlay { display: none !important }'

/**
 * The set's Counties tab. A client from before PP-A3 is taken through the Map
 * tab first: only the map loaded the public county file, so a direct link
 * showed `—` in every public layer's column.
 */
async function openCounties(page, badge = true) {
  const countyFile = page.waitForResponse(r => r.url().includes('/build/county-data.'))
  const direct = args.shortlist !== 'device'
  await page.goto(`${base}/sets/${SET_SLUG}${direct ? '?tab=counties' : ''}`)
  await (await countyFile).finished()
  if (!direct) await page.locator(id('interface-switch')).getByText('Counties', { exact: true }).click()
  const table = page.locator(id('interface-counties'))
  await table.locator(id('county-row')).first().waitFor()
  await table.getByText('Homes with broadband available').first().waitFor()
  // No column still loading ("…").
  await page.waitForFunction(
    sel => ![...document.querySelectorAll(`${sel} tbody td`)].some(td => td.textContent.trim() === '…'),
    id('interface-counties'),
  )
  if (badge) await threeKept(page)
  // The index, highest first: the order the after-shots will rank by.
  await page.locator(id('county-sort-access-index')).click()
  // Pressing a header that is off to the right scrolls the table sideways, and
  // leaves the county names out of the picture.
  await page.locator(id('county-row')).first().evaluate(row => {
    for (let el = row; el; el = el.parentElement) el.scrollLeft = 0
  })
}

const setTab = (page, name) => page.locator(id('interface-switch')).getByRole('tab', { name })

/** The badge counts the kept counties, wherever they are kept. Until it does,
 *  every Add control on the page is still guessing. */
async function threeKept(page) {
  await page.locator(id('shortlist-badge')).getByText(String(SHORTLIST.length), { exact: true }).waitFor()
}

/**
 * The public map with a county open. On a wide screen reached from a library
 * page, because on a client from before PP-A3 a cold load of `/` says "Not
 * working in a set". The welcome's own door to the leaderboard opens a county
 * without touching the canvas.
 */
async function openRail(page) {
  if (phone) await page.goto(`${base}/`)
  else {
    await page.goto(`${base}/analysis`)
    await page.locator('header nav a', { hasText: 'Map' }).click()
  }
  await page.locator(id('welcome-door-rankings')).click()
  await page.locator(id('county-rail-rank-row')).first().click()
  await page.locator(id('county-rail-place')).waitFor()
  if (phone && args.shortlist !== 'device') await page.locator(id('rail-place-toggle')).scrollIntoViewIfNeeded()
}

/** Press the mark in the nth row of the county table, and take the mouse away. */
async function pressMark(page, nth) {
  await page.locator(id('county-place')).nth(nth).click()
  await page.mouse.move(2, 2)
}

/** name → { start?, isNew?, run(page) → screenshot options }. Names are file names;
 *  `isNew` is a screen that did not exist before Phase A. */
const SCREENS = {
  'set-counties': {
    async run(page) {
      await openCounties(page)
    },
  },
  'set-county-open': {
    async run(page) {
      await openCounties(page)
      await page.locator(`${id('interface-counties')} ${id('county-row')}`).nth(2).click()
      await page.locator(id('set-county-drawer')).waitFor()
      await page.locator(id('set-county-drawer')).scrollIntoViewIfNeeded()
    },
  },
  'set-header-tabs': {
    async run(page) {
      await openCounties(page)
      return { clip: await boxAround(page, [id('kb-nav'), id('workspace-title'), id('interface-switch')]) }
    },
  },
  'nav-shortlist-badge': {
    async run(page) {
      await page.goto(`${base}/analysis`)
      await threeKept(page)
      return { clip: await boxAround(page, [id('kb-nav')]) }
    },
  },
  compare: {
    async run(page) {
      await page.goto(`${base}/compare?counties=${SHORTLIST.join(',')}&layers=${COMPARE_LAYERS.join(',')}`)
      await page.locator(id('compare-row')).nth(SHORTLIST.length - 1).waitFor()
      await page.locator(id('compare-skeleton')).waitFor({ state: 'detached' })
      await threeKept(page)
      return { fullPage: true }
    },
  },
  'layer-county-table': {
    async run(page) {
      await page.goto(`${base}/layers/pct_Black`)
      await page.locator(id('county-row')).first().waitFor()
      await threeKept(page)
      // One county that is on the shortlist among ones that are not.
      await page.locator(`${id('county-table')} ${id('county-search')}`).fill('shelby')
      await page.locator(id('county-table')).scrollIntoViewIfNeeded()
    },
  },
  'map-county-rail': { run: openRail },
  'map-county-modal': {
    async run(page) {
      await openRail(page)
      await page.getByText('View full details').click()
      await page.locator(id('modal-shortlist')).waitFor()
    },
  },

  'set-places': {
    isNew: true,
    async run(page) {
      await page.goto(`${base}/sets/${SET_SLUG}?tab=places`)
      await page.locator(id('place-row')).nth(SHORTLIST.length - 1).waitFor()
      await threeKept(page)
    },
  },
  'set-places-empty': {
    isNew: true,
    start: 'empty',
    async run(page) {
      await page.goto(`${base}/sets/${SET_SLUG}?tab=places`)
      await page.locator(id('places-empty')).waitFor()
    },
  },
  'set-places-only-these': {
    isNew: true,
    async run(page) {
      await openCounties(page)
      await setTab(page, /^Marked places/).click()
      await page.locator(id('places-only')).check()
      await setTab(page, 'Counties').click()
      await page.locator(id('places-filter-note')).waitFor()
    },
  },
  'set-county-unmarked': {
    isNew: true,
    async run(page) {
      await openCounties(page)
      await pressMark(page, 1)
      await setTab(page, 'Marked places 4').waitFor()
      await pressMark(page, 1)
      await page.locator(id('places-removed')).waitFor()
    },
  },
  'set-place-unmarked': {
    isNew: true,
    async run(page) {
      await page.goto(`${base}/sets/${SET_SLUG}?tab=places`)
      await page.locator(id('place-remove')).nth(1).click()
      await page.locator(id('places-removed')).waitFor()
    },
  },
  // Another reader's draft: what is marked, nothing to press, and why.
  'set-counties-read-only': {
    isNew: true,
    start: 'otherDraft',
    async run(page) {
      await openCounties(page, false)
      await page.locator(id('county-sort')).click()
    },
  },
  'set-places-read-only': {
    isNew: true,
    start: 'otherDraft',
    async run(page) {
      await page.goto(`${base}/sets/${SET_SLUG}?tab=places`)
      await page.locator(id('places-access')).waitFor()
    },
  },
  ...(phone
    ? {}
    : {
        'set-map-county': {
          isNew: true,
          async run(page) {
            await page.goto(`${base}/sets/${SET_SLUG}?tab=places`)
            await page.locator(id('place-show-on-map')).first().click()
            await page.locator(id('map-clicked-county')).scrollIntoViewIfNeeded()
          },
        },
      }),
  'compare-bare': {
    isNew: true,
    async run(page) {
      await page.goto(`${base}/compare`)
      await page.locator(id('compare-row')).nth(SHORTLIST.length - 1).waitFor()
      await page.locator(id('sort-internal-hospital-access-county')).waitFor()
      await page.locator(id('compare-skeleton')).waitFor({ state: 'detached' })
      return { fullPage: true }
    },
  },
  'layer-county-unmark': {
    isNew: true,
    async run(page) {
      await SCREENS['layer-county-table'].run(page)
      // Shelby, Tennessee: the one marked. Under the mouse it says what a press does.
      await page.locator(`${id('county-shortlist')}[aria-pressed="true"]`).hover()
    },
  },
  'map-county-marked': {
    isNew: true,
    async run(page) {
      await openRail(page)
      await page.locator(id('rail-place-toggle')).click()
      await page.mouse.move(2, 200)
    },
  },
  'shortlist-asks': {
    isNew: true,
    start: 'asking',
    async run(page) {
      await page.goto(`${base}/analysis`)
      await page.locator(id('places-move')).waitFor()
    },
  },
  'places-moved-notice': {
    isNew: true,
    start: 'moving',
    async run(page) {
      await page.goto(`${base}/sets/${SET_SLUG}?tab=places`)
      await page.locator(id('places-moved')).waitFor()
      await page.locator(id('place-row')).nth(SHORTLIST.length - 1).waitFor()
    },
  },
  'no-current-set-toggle': {
    isNew: true,
    start: 'noSet',
    async run(page) {
      await openRail(page)
      await page.getByText('View full details').click()
      await page.locator(id('modal-shortlist')).getByText('Add to shortlist').waitFor()
    },
  },
}

/** Full-width strip holding all of these elements, with a little air. */
async function boxAround(page, selectors) {
  const boxes = await Promise.all(selectors.map(s => page.locator(s).first().boundingBox()))
  const top = Math.max(0, Math.min(...boxes.map(b => b.y)) - 8)
  const bottom = Math.max(...boxes.map(b => b.y + b.height)) + 8
  return { x: 0, y: top, width: page.viewportSize().width, height: bottom - top }
}

const unknown = only?.filter(name => !SCREENS[name]) ?? []
if (unknown.length) {
  console.error(`no such screen: ${unknown.join(', ')}. There are: ${Object.keys(SCREENS).join(', ')}`)
  process.exit(2)
}

mkdirSync(out, { recursive: true })
const browser = await chromium.launch()
let failed = false

for (const [name, screen] of Object.entries(SCREENS)) {
  if (only ? !only.includes(name) : screen.isNew && args.shortlist === 'device') continue
  const start = STARTS[screen.start ?? 'kept']
  const context = await browser.newContext({
    viewport: { width, height: phone ? 844 : 900 },
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  page.setDefaultTimeout(60_000)
  const unmocked = new Set()
  const errors = new Map()
  const note = text => errors.set(text, (errors.get(text) ?? 0) + 1)
  page.on('console', m => m.type() === 'error' && note(`${m.text()} ${m.location().url ?? ''}`.trim().slice(0, 300)))
  page.on('pageerror', e => note(`uncaught: ${e.message}`))

  // Playwright tries the LAST route first, so the general rule goes on first.
  // Nothing leaves this machine: Mapbox, fonts and analytics are all aborted.
  const { hostname } = new URL(base)
  await page.route(url => url.hostname !== hostname, route => route.abort())
  await installFakeApi(page, unmocked, seedOf(start))
  if (start.device) {
    await page.addInitScript(ids => localStorage.setItem('blo:shortlist', JSON.stringify(ids)), start.device)
  }

  const file = join(out, `${name}.png`)
  try {
    const options = await screen.run(page)
    await page.addStyleTag({ content: HIDDEN })
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(600)
    await page.screenshot({ path: file, animations: 'disabled', ...options })
    console.log(`ok    ${file}`)
  } catch (err) {
    failed = true
    console.log(`FAIL  ${name}: ${err.message.split('\n')[0]}`)
    await page.screenshot({ path: join(out, `${name}.FAILED.png`) }).catch(() => {})
  }
  for (const call of unmocked) console.log(`      unmocked API call: ${call}`)
  for (const [text, times] of errors) console.log(`      console error ×${times}: ${text}`)
  if (unmocked.size) failed = true
  await context.close()
}

await browser.close()
process.exit(failed ? 1 : 0)
