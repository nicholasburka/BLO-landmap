/**
 * What a logged-out visitor is offered.
 *
 *   node scripts/screens/loggedOut.mjs --base http://localhost:5181
 *
 * Walks the public map (welcome, bare map, layers, county rail, county
 * details, phone) and About with no session, lists every control on each,
 * and exits 1 if any link leads to a page behind the login. Start the client
 * the way capture.mjs's header says.
 */
import { createRequire } from 'node:module'
import { installFakeApi } from './fakeApi.mjs'
const { chromium } = createRequire(import.meta.url)('playwright')
const base = process.argv[process.argv.indexOf('--base') + 1] || 'http://localhost:5181'
let failures = 0
const id = n => `[data-testid="${n}"]`
const INTERNAL = /^\/(kb|library|datasets|sets|analysis|compare|place|chat|ask|docs|wiki|search|new|account|layers|views|chat-context)(\/|\?|$)/
const click = async (p, sel) => { await p.locator(sel).first().click({ timeout: 8000 }); await p.waitForTimeout(900) }
const states = {
  welcome: async p => {},
  plain: async p => { await click(p, id('welcome-skip')) },
  layers: async p => { await click(p, id('welcome-door-measures')) },
  rail: async p => { await click(p, id('welcome-door-rankings')); await click(p, id('county-rail-rank-row')) },
  modal: async p => { await click(p, id('welcome-door-rankings')); await click(p, id('county-rail-rank-row')); await p.getByText('View full details').first().click(); await p.waitForTimeout(900) },
  about: null, phone: async p => { await click(p, id('welcome-skip')) },
}
const browser = await chromium.launch()
for (const [name, run] of Object.entries(states)) {
  const ctx = await browser.newContext({ viewport: name === 'phone' ? { width: 414, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  const page = await ctx.newPage(); const un = new Set()
  await page.route(u => u.hostname !== 'localhost', r => r.abort())
  await installFakeApi(page, un)
  await page.route('**/api/me', r => r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"no"}' }))
  await page.goto(base + (name === 'about' ? '/about' : '/')); await page.waitForTimeout(2500)
  let ok = 'ok'; try { if (run) await run(page) } catch (e) { ok = 'FAIL ' + e.message.split('\n')[0] }
  await page.addStyleTag({ content: '#__vue-devtools-container__, .loading-overlay{display:none!important}' }).catch(() => {})
  const els = await page.evaluate(() => [...document.querySelectorAll('a,button,[role=button]')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.height && getComputedStyle(e).visibility !== 'hidden' && !e.closest('#__vue-devtools-container__') }).map(e => ({ t: (e.innerText || e.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 60), h: e.getAttribute('href') || '' })))
  const flagged = els.filter(e => INTERNAL.test(e.h))
  failures += flagged.length + (ok === 'ok' ? 0 : 1)
  console.log(`== ${name}: ${ok}  api:${[...un].join(' ; ') || '-'}`)
  console.log('  INTERNAL LINKS:', flagged.length ? flagged.map(e => `"${e.t}"→${e.h.slice(0, 60)}`).join(' | ') : 'none')
  console.log('  controls:', [...new Set(els.map(e => e.t).filter(Boolean))].join(' | '))
  await ctx.close()
}
// a logged-out direct visit to an internal page
{ const ctx = await browser.newContext(); const page = await ctx.newPage(); await page.route(u => u.hostname !== 'localhost', r => r.abort()); await installFakeApi(page, new Set())
  await page.route('**/api/me', r => r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"no"}' }))
  for (const path of ['/sets', '/place?geoid=47157', '/compare']) { await page.goto(base + path); await page.waitForTimeout(1500); console.log('direct', path, '→', new URL(page.url()).pathname + new URL(page.url()).search.slice(0, 40)) } await ctx.close() }
await browser.close()
if (failures) { console.error(`${failures} problem(s): a logged-out visitor is offered a team-only page, or a state could not be reached.`); process.exit(1) }
