#!/usr/bin/env node
/**
 * One picture per screen that is in both folders: before on the left, after
 * on the right.
 *
 *   node scripts/screens/sideBySide.mjs --before <dir> --after <dir> --out <dir>
 */
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import process from 'node:process'
import { parseArgs } from 'node:util'

const { chromium } = createRequire(import.meta.url)('playwright')

const { values: args } = parseArgs({
  options: { before: { type: 'string' }, after: { type: 'string' }, out: { type: 'string' } },
})
if (!args.before || !args.after || !args.out) {
  console.error('usage: sideBySide.mjs --before <dir> --after <dir> --out <dir>')
  process.exit(2)
}

const src = file => `data:image/png;base64,${readFileSync(file).toString('base64')}`
const side = (label, file) => `<figure><figcaption>${label}</figcaption><img src="${src(file)}"></figure>`

mkdirSync(args.out, { recursive: true })
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 2000, height: 80 }, deviceScaleFactor: 1.5 })
const names = readdirSync(args.before).filter(f => f.endsWith('.png') && existsSync(join(args.after, f)))
for (const name of names) {
  await page.setContent(`<style>
    body { margin: 0; padding: 20px; display: flex; gap: 20px; align-items: flex-start; background: #d9d9d9 }
    figure { margin: 0; flex: 1; min-width: 0 }
    figcaption { font: 700 20px system-ui, sans-serif; margin-bottom: 8px; color: #111 }
    img { display: block; width: 100%; border: 1px solid #888; box-sizing: border-box }
  </style>${side('BEFORE', join(args.before, name))}${side('AFTER', join(args.after, name))}`)
  await page.evaluate(() => Promise.all([...document.images].map(img => img.decode())))
  await page.screenshot({ path: join(args.out, name), fullPage: true })
  console.log(join(args.out, name))
}
await browser.close()
if (!names.length) process.exit(1)
