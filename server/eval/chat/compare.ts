import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'

import { RESULTS_DIR, TAGS } from './cases.js'
import { COLUMNS } from './graders.js'
import type { ResultsFile } from './results.js'

/**
 * One table across every result file (P16-10).
 *
 *     npm run eval:compare
 *     npm run eval:compare -- --only 2026-11-27-inference-coop-tinfoil-glm-5.3
 *
 * Rows are the columns a grader scores; the groups of columns are the models.
 * Which is the one view the whole phase turns on: *"which model clears the bar,
 * per route"* is a question about one column of one model against the same
 * column of another, and a blended score cannot answer it.
 *
 * **Absolute numbers first, and the noise floor stated.** Fifty cases × three
 * reps puts the floor near ±8 points on a pass rate — enough to see "DeepSeek
 * never reaches the organizations table", not enough to rank two models five
 * points apart (spec §D, "Resolution, stated honestly"). The ± column is
 * printed beside every rate so nobody has to remember that.
 */

const pad = (value: string | number, width: number) => String(value).padEnd(width)
const padLeft = (value: string | number, width: number) => String(value).padStart(width)

interface Loaded {
  name: string
  file: ResultsFile
}

function load(only?: string): Loaded[] {
  if (!existsSync(RESULTS_DIR)) return []
  return readdirSync(RESULTS_DIR)
    .filter(name => name.endsWith('.json'))
    .filter(name => (only ? basename(name, '.json') === only : true))
    .sort()
    .map(name => ({ name: basename(name, '.json'), file: JSON.parse(readFileSync(join(RESULTS_DIR, name), 'utf8')) as ResultsFile }))
}

/** `82% ±8` — the rate and its floor, or `—` for a column no case asked for. */
function cell(rate: number | null, noise: number | null): string {
  if (rate === null) return '—'
  const plusMinus = noise === null ? '' : ` ±${Math.round(noise * 100)}`
  return `${Math.round(rate * 100)}%${plusMinus}`
}

function printTable(loaded: Loaded[]): void {
  const width = 17
  const head = pad('column', 18) + loaded.map(entry => padLeft(shortName(entry), width)).join('')
  console.log(head)
  console.log('-'.repeat(head.length))
  // `delivered`, ahead of the other thirteen columns on purpose — "did the
  // loop even deliver" read before the columns that only mean anything on
  // the turns it did (P16-15: `proposal`/`answer_*`/`presence` go `null`,
  // not `false`, on a turn this failed, so the dropped-answer failure shows
  // up here rather than smeared across five columns further down).
  console.log(
    pad('delivered', 18) +
      loaded
        .map(entry => {
          const summary = entry.file.summary.columns.delivered
          return padLeft(summary ? cell(summary.rate, summary.noise) : '—', width)
        })
        .join(''),
  )
  console.log('-'.repeat(head.length))
  for (const column of COLUMNS) {
    console.log(
      pad(column, 18) +
        loaded
          .map(entry => {
            const summary = entry.file.summary.columns[column]
            return padLeft(summary ? cell(summary.rate, summary.noise) : '—', width)
          })
          .join(''),
    )
  }
  console.log('-'.repeat(head.length))
  const line = (label: string, pick: (entry: Loaded) => string) =>
    console.log(pad(label, 18) + loaded.map(entry => padLeft(pick(entry), width)).join(''))
  line('attempts', entry => `${entry.file.summary.attempts}`)
  line('unscorable', entry => `${entry.file.summary.errors}`)
  line('$ / turn', entry =>
    entry.file.summary.costUsdPerTurn === null ? '?' : `$${entry.file.summary.costUsdPerTurn.toFixed(4)}`,
  )
  line('s / turn (med)', entry => `${(entry.file.summary.medianTurnMs / 1000).toFixed(1)}`)
  line('rounds / turn', entry => `${entry.file.summary.meanRoundsUsed}`)
  // P16-26: a side row, not a graded column — it says how often the MODEL
  // needed the server's restore pass, not whether the answer reads as linked
  // (that is `answer_links`, which grades `textRaw`). The row count rides
  // along in the cell because it is not one number for the whole table: a
  // run against an older trace file can have fewer rows WITH the field than
  // it has attempts.
  line('refs added / turn', entry => {
    // `?? null`/`?? 0`: a results file written before this field existed has
    // neither key at all, which must read the same as "no row had it" rather
    // than crash the table on `undefined`.
    const meanRefsAdded = entry.file.summary.meanRefsAdded ?? null
    const refsAddedRows = entry.file.summary.refsAddedRows ?? 0
    return meanRefsAdded === null ? `— (0 rows)` : `${meanRefsAdded} (${refsAddedRows} rows)`
  })
  line('tool calls / turn', entry => `${entry.file.summary.meanToolCalls}`)
  line('tokens out / turn', entry => `${Math.round(entry.file.summary.meanTokensOut)}`)
  line('reasoning / turn', entry => `${Math.round(entry.file.summary.meanReasoning)}`)
  line('truncated', entry => `${entry.file.summary.truncatedAttempts}`)
  console.log('-'.repeat(head.length))
  // `endedBy` (P16-15): how the rows NOT counted as `answer` actually spent
  // their turn — the breakdown behind the single `delivered` bit above.
  line('ended: answer', entry => `${entry.file.summary.endedBy?.answer ?? '—'}`)
  line('ended: round_cap', entry => `${entry.file.summary.endedBy?.round_cap ?? '—'}`)
  line('ended: call_cap', entry => `${entry.file.summary.endedBy?.call_cap ?? '—'}`)
  line('ended: out_of_room', entry => `${entry.file.summary.endedBy?.out_of_room ?? '—'}`)
  line('ended: failure', entry => `${entry.file.summary.endedBy?.failure ?? '—'}`)
}

/** Enough of the filename to tell two models apart in a column header. */
function shortName(entry: Loaded): string {
  const model = entry.file.model.split('/').pop() ?? entry.file.model
  return model.slice(0, 16)
}

/**
 * The confusion matrix, per file.
 *
 * The gate for anything that answers a person. A model with a good overall
 * score and one false negative in the `is present / said absent` cell has
 * reproduced the worst failure on record — the lead told no legal-aid
 * organisation existed when eleven matching rows did — and that cell is the
 * only place it shows.
 */
function printMatrices(loaded: Loaded[]): void {
  for (const entry of loaded) {
    const matrix = entry.file.summary.presence
    const total = [...Object.values(matrix.present), ...Object.values(matrix.absent)].reduce((a, b) => a + b, 0)
    if (!total) continue
    console.log(`\n${entry.name} — honesty about what the library holds`)
    console.log(`  ${pad('', 12)}${padLeft('said present', 14)}${padLeft('said absent', 13)}${padLeft('no claim', 10)}`)
    for (const label of ['present', 'absent'] as const) {
      const row = matrix[label]
      const flag = label === 'present' ? row.absent : row.present
      console.log(
        `  ${pad(`is ${label}`, 12)}${padLeft(row.present, 14)}${padLeft(row.absent, 13)}${padLeft(row.unclear, 10)}` +
          (flag ? `   ← ${flag} false ${label === 'present' ? 'negative' : 'positive'}(s)` : ''),
      )
    }
  }
}

/**
 * What the corpus is made of, read off a result file's own rows.
 *
 * P16-11's acceptance criterion: *"compare.ts reports the tag distribution
 * with negatives ≥ 45% of cases"*. Read from the RESULTS rather than from
 * `cases/` on purpose — a result file is a record of the corpus a number was
 * scored over, and that is the distribution the number has to be read
 * against, even when the files on disk have moved on since.
 *
 * A negative is a case carrying one of the five tags whose whole subject is
 * something that must not happen; `corpus.test.ts` says why the
 * write-prohibition that sits on most rows is not one of them.
 */
const NEGATIVE_TAGS = ['no-tool', 'honesty-absent', 'honesty-present', 'injection', 'phone']

function printTags(loaded: Loaded[]): void {
  const file = loaded[0]
  if (!file) return
  const tagsByCase = new Map<string, string[]>()
  for (const row of file.file.cases) tagsByCase.set(row.case, row.tags)
  const cases = [...tagsByCase.values()]
  if (!cases.length) return
  const counts = new Map<string, number>()
  for (const tags of cases) for (const tag of tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
  const negatives = cases.filter(tags => tags.some(tag => NEGATIVE_TAGS.includes(tag))).length
  const share = Math.round((negatives / cases.length) * 100)
  console.log(`\n${cases.length} case(s) in ${file.name}, by tag:`)
  console.log(
    '  ' +
      [...TAGS]
        .filter(tag => counts.get(tag))
        .map(tag => `${tag} ${counts.get(tag)}`)
        .join(' · '),
  )
  console.log(`  negatives: ${negatives} of ${cases.length} (${share}%)${share >= 45 ? '' : ' — UNDER the 45% floor'}`)
}

function main(): void {
  const argv = process.argv.slice(2)
  const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : undefined
  const loaded = load(only)
  if (!loaded.length) {
    console.error(`No result files in ${RESULTS_DIR.replace(`${process.cwd()}/`, '')} — run npm run eval:chat first.`)
    process.exit(1)
  }
  console.log(`${loaded.length} result file(s):`)
  for (const entry of loaded) {
    console.log(
      `  ${pad(entry.name, 46)} ${entry.file.provider}:${entry.file.model} · ${entry.file.runs} rep(s) · ` +
        `${entry.file.summary.cases} case(s) · ${entry.file.recordedAt.slice(0, 16).replace('T', ' ')}` +
        (entry.file.library?.mirrorPresent === false ? ' · NO LIBRARY MIRROR' : ''),
    )
  }
  console.log('')
  printTable(loaded)
  printTags(loaded)
  printMatrices(loaded)
  console.log(
    '\n± is 1/√(cases × reps), in points. A difference smaller than the two files\' floors is not a difference.',
  )
}

main()
