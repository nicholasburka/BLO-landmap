import { promises as fs } from 'node:fs'
import { join, relative } from 'node:path'
import { normalizeDataDate } from '../services/dataDates.js'

/**
 * `npm run library -- dates --dir <tree> [--apply]` (DW-7).
 *
 * The model (`dataDates.ts`) already folds `dates.covers` from `layer.year`
 * at REINDEX time — but only in the Postgres row, never on disk. 12 of 14
 * layer-bearing manifests have no `dates` block at all (spec
 * `dataset-workbench-2026-12-08.md`, "Dates (7)"). This is the one-time CLI
 * pass that writes what the manifest can already prove, so the date is on
 * disk for anyone who reads the file directly, not only for the server that
 * rebuilds the catalog.
 *
 * Same shape as `retag.ts`: pure local file work (no bucket, no database),
 * a dry-run report by default, and `--apply` as the only thing that writes.
 *
 *  - **Dry run (the default)** prints a table, one row per shaped manifest
 *    (`dataset` and `source` — the same two kinds `shape.ts`/`coverage.ts`
 *    derive over), and a summary line. Nothing on disk changes.
 *  - **`--apply`** writes ONLY three things, and only into an ABSENT field —
 *    a stated value always wins, exactly as `dataDates.ts`'s own `stated()`
 *    reads it:
 *      1. `dates.covers` from `layer.year`, when there is a layer block;
 *      2. `dates.fetched` from the newest `source.replication.slices[].fetchedAt`;
 *      3. `dates.published`, ONLY when the lineage/description text names a
 *         single, unambiguous publish/release/as-of/archived date — never a
 *         guess (see "Why published is the hard one" below).
 *    A recognised federal slug (`FEDERAL_DATES`) overrides 1–3 with a
 *    hand-checked date wherever the generic rule cannot derive one (a
 *    release date is never IN the bytes — `dataDates.ts`'s own comment).
 *
 * ## Why `published` is the hard one
 *
 * `covers` and `fetched` are facts the manifest can prove to itself
 * (a layer's declared year, our own fetch record). `published` is not —
 * it is always an inference from PROSE, and prose is where a parser
 * over-reaches. The real case that forced the rule below:
 * `cejst-county-burden`'s own `layer.description` reads "Archived November
 * 2022 data" (this file's header, §5 of DATA-AND-DEPLOY.md: "read what a
 * date MEANS"). "November 2022" there is the data's VINTAGE — it answers
 * "what period does this cover", which is exactly what `covers` is for —
 * not a publication, release or archival ACTION with that timestamp. A
 * looser rule that wrote `published` from any keyword-near-a-date match
 * would have been wrong on the very example that named the keyword.
 *
 * The rule: a keyword (`published` / `publication` / `release(d)` /
 * `as of` / `archived`) followed by a date is unambiguous ONLY when nothing
 * but punctuation or the end of that text field follows the date. A
 * trailing word — almost always "data" — means the date is modifying THAT
 * noun (the vintage), not dating the keyword's action. "Archived: November
 * 2022." would write `published: 2026-11` (sic, month precision); "Archived
 * November 2022 data" does not, and goes to the "needs a human" queue with
 * the clue attached instead of being silently dropped.
 *
 * Decision, since it has to be written down somewhere: `YYYY-MM` counts as
 * an unambiguous full date for `published`, exactly like `YYYY-MM-DD` —
 * a single named month is specific enough to be worth writing (CEJST's own
 * hand-checked `published` is a full day, 2022-11-22, but nothing requires
 * day precision; a month is not a guess).
 */

const MANIFEST = 'meta.json'
const SHAPED_FOLDERS = ['datasets', 'sources'] as const
type ShapedFolder = (typeof SHAPED_FOLDERS)[number]
export type ShapedKind = 'dataset' | 'source'
const KIND_BY_FOLDER: Record<ShapedFolder, ShapedKind> = { datasets: 'dataset', sources: 'source' }

// --- the federal reference table (DW-7 bullet 4) ---------------------------

export interface FederalDates {
  covers?: string
  published?: string
  fetched?: string
}

/**
 * Hand-checked dates for the federal layers whose own bytes cannot prove
 * them. Applied by `--apply` ONLY when the manifest's `dates.<field>` is
 * absent — a stated value, even a wrong-looking one, is never overwritten
 * (same rule as everywhere else in this tool and in `retag.ts`).
 */
export const FEDERAL_DATES: Record<string, FederalDates> = {
  'cejst-county-burden': {
    covers: '2022', // CEJST's own vintage: "Justice40 Tracts November 2022 Version 1.0"
    published: '2022-11-22', // CEJST 1.0's public release date (Esri archive item usa_november_2022)
  },
  'qcew-manufacturing-county': {
    covers: '2024', // BLS QCEW 2024 annual averages — the manifest's own `source` line
    // no `published`: BLS QCEW is a standing quarterly/annual release, not a
    // single dated edition — there is nothing to hand-check here.
  },
  'data-centers-fractracker': {
    covers: '2026', // FracTracker's own tracker year (`layer.year`, the manifest's `source` line)
    published: '2026-11-16', // the FracTracker ArcGIS item's own "last edited" date
    fetched: '2026-12-05', // when this copy was pulled (the manifest's `source` line)
  },
}

/**
 * Checked and left alone (DW-7 bullet 4): for each of these, the manifest's
 * own `lineage`/`source` text was read and it names NO vintage beyond what
 * `layer.year` already carries — `transmission-345kv` and `coal-mines` each
 * have a `lineage.observed_dates` note, and both say only that `layer.year`
 * is already the newest date observed (2005-2024 → 2024; 2023-2023 → 2023).
 * The other five have no date-bearing text at all beyond the generic HIFLD
 * boilerplate. None gets a `FEDERAL_DATES` row: they fall to the generic
 * rule (`covers` from `layer.year`) and `published` goes to "needs a human".
 */
export const FEDERAL_CHECKED_NO_VINTAGE = [
  'transmission-345kv',
  'pipelines-crude',
  'pipelines-hgl',
  'pipelines-natgas-interstate',
  'pipelines-petroleum',
  'power-plants',
  'coal-mines',
] as const

// --- small helpers -----------------------------------------------------------

function block(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function hasValue(v: unknown): boolean {
  return v !== undefined && v !== null && v !== ''
}

interface ProseField {
  field: string
  text: string
}

/** Every string leaf under a value, tagged with a dotted path, so a date
 *  found inside `lineage.enriched[0].date` is still reported next to where
 *  it came from. */
function stringsIn(value: unknown, path: string, out: ProseField[]): void {
  if (typeof value === 'string') {
    if (value.trim()) out.push({ field: path, text: value })
    return
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => stringsIn(v, `${path}[${i}]`, out))
    return
  }
  if (value && typeof value === 'object') {
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) stringsIn(v, path ? `${path}.${key}` : key, out)
  }
}

// --- evidence: the small, explicit regex set (DW-7 bullet 1) ---------------

const MONTH_NAMES = 'January|February|March|April|May|June|July|August|September|October|November|December'

const ISO_DATE_RE = /\b\d{4}-\d{2}(?:-\d{2})?\b/g
const MONTH_YEAR_RE = new RegExp(`\\b(?:${MONTH_NAMES})\\s+\\d{4}\\b`, 'gi')
const BARE_YEAR_RE = /\b(?:19|20)\d{2}\b/g

interface Span {
  start: number
  end: number
  text: string
}

function findSpans(text: string, re: RegExp): Span[] {
  const spans: Span[] = []
  for (const m of text.matchAll(re)) spans.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, text: m[0] })
  return spans
}

function overlaps(a: Span, taken: Span[]): boolean {
  return taken.some(t => a.start < t.end && a.end > t.start)
}

/** ISO, then month+year, then a bare year — in that priority, so a bare
 *  year inside an ISO or month-year match is never ALSO reported standalone. */
function datesIn(text: string): Span[] {
  const taken: Span[] = []
  for (const re of [ISO_DATE_RE, MONTH_YEAR_RE, BARE_YEAR_RE]) {
    for (const span of findSpans(text, re)) {
      if (!overlaps(span, taken)) taken.push(span)
    }
  }
  return taken.sort((a, b) => a.start - b.start)
}

export interface DatesEvidence {
  field: string
  text: string
}

function collectEvidence(meta: Record<string, unknown>, prose: ProseField[]): DatesEvidence[] {
  const out: DatesEvidence[] = []
  for (const { field, text } of prose) {
    for (const span of datesIn(text)) out.push({ field, text: span.text })
  }
  const slices = block(block(meta.source).replication).slices
  if (Array.isArray(slices)) {
    slices.forEach((slice, i) => {
      const at = block(slice).fetchedAt
      if (hasValue(at)) out.push({ field: `source.replication.slices[${i}].fetchedAt`, text: String(at) })
    })
  }
  return out
}

/** The newest `source.replication.slices[].fetchedAt`, normalised. Same
 *  comparison `dataDates.ts`'s own (unexported) `fetchedFromRecords` uses:
 *  the canonical strings sort correctly as plain strings. */
function newestFetched(meta: Record<string, unknown>): string {
  const slices = block(block(meta.source).replication).slices
  if (!Array.isArray(slices)) return ''
  let newest = ''
  for (const slice of slices) {
    const at = normalizeDataDate(block(slice).fetchedAt)
    if (at > newest) newest = at
  }
  return newest
}

// --- published: keyword + date, only when nothing trails it -----------------

const PUBLISH_KEYWORD = '(?:published|publication(?:\\s+date)?|release(?:d)?(?:\\s+date)?|as\\s+of|archived)'
const DATE_TOKEN =
  '(?:\\d{4}-\\d{2}(?:-\\d{2})?' +
  `|(?:${MONTH_NAMES})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}` +
  `|(?:${MONTH_NAMES})\\.?\\s+\\d{4}` +
  `|\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTH_NAMES})\\.?,?\\s+\\d{4})`

/** Writable: the date is the end of the field — nothing but punctuation or
 *  end-of-text follows it. See the module header: a trailing word (almost
 *  always "data") means the date is naming a VINTAGE, not an action. */
const PUBLISH_STRICT_RE = new RegExp(`\\b${PUBLISH_KEYWORD}\\b[:\\s]*(?:on\\s+)?(${DATE_TOKEN})(?=\\s*(?:[.,;)]|$))`, 'gi')
/** A looser match, for the "I found a clue but it isn't unambiguous" case —
 *  used only to explain a "needs a human" row, never to write anything. */
const PUBLISH_LOOSE_RE = new RegExp(`\\b${PUBLISH_KEYWORD}\\b[:\\s]*(?:on\\s+)?(${DATE_TOKEN})`, 'gi')

interface PublishMatch {
  value: string
  matchedText: string
  field: string
}

function scanPublished(prose: ProseField[]): { strict: PublishMatch[]; loose: PublishMatch[] } {
  const strict: PublishMatch[] = []
  const loose: PublishMatch[] = []
  for (const { field, text } of prose) {
    for (const m of text.matchAll(PUBLISH_STRICT_RE)) {
      const value = normalizeDataDate(m[1])
      if (value) strict.push({ value, matchedText: m[0], field })
    }
    for (const m of text.matchAll(PUBLISH_LOOSE_RE)) {
      const value = normalizeDataDate(m[1])
      if (value) loose.push({ value, matchedText: m[0], field })
    }
  }
  return { strict, loose }
}

// --- one manifest -------------------------------------------------------------

export interface DatesRow {
  slug: string
  kind: ShapedKind
  path: string
  statedCovers: string
  statedPublished: string
  statedFetched: string
  layerYear: string
  evidence: DatesEvidence[]
  writeCovers: string
  writeCoversFrom: string
  writePublished: string
  writePublishedFrom: string
  writeFetched: string
  writeFetchedFrom: string
  /** Reasons a human should look, even after `--apply` has run. */
  needsHuman: string[]
  status: 'ok' | 'will write' | 'needs a human'
  /** Filled in by `applyRow` once a write actually lands. */
  wroteCovers?: string
  wrotePublished?: string
  wroteFetched?: string
}

export function planRow(path: string, kind: ShapedKind, slug: string, meta: Record<string, unknown>): DatesRow {
  const dates = block(meta.dates)
  const statedCovers = normalizeDataDate(dates.covers)
  const statedPublished = normalizeDataDate(dates.published)
  const statedFetched = normalizeDataDate(dates.fetched)
  const layerYear = normalizeDataDate(block(meta.layer).year)

  const prose: ProseField[] = []
  stringsIn(meta.lineage, 'lineage', prose)
  const description = block(meta.meta).description
  if (typeof description === 'string' && description.trim()) prose.push({ field: 'meta.description', text: description })

  const evidence = collectEvidence(meta, prose)
  const federal: FederalDates | undefined = FEDERAL_DATES[slug]
  const needsHuman: string[] = []

  let writeCovers = ''
  let writeCoversFrom = ''
  if (!hasValue(dates.covers)) {
    if (federal?.covers) {
      writeCovers = federal.covers
      writeCoversFrom = `federal reference table (${slug})`
    } else if (layerYear) {
      writeCovers = layerYear
      writeCoversFrom = "the layer block's `year`"
    } else {
      needsHuman.push(
        'no covers signal at all — no stated `dates.covers`, no `layer.year`, and not a recognised federal slug',
      )
    }
  }

  let writeFetched = ''
  let writeFetchedFrom = ''
  if (!hasValue(dates.fetched)) {
    if (federal?.fetched) {
      writeFetched = federal.fetched
      writeFetchedFrom = `federal reference table (${slug})`
    } else {
      const newest = newestFetched(meta)
      if (newest) {
        writeFetched = newest
        writeFetchedFrom = 'the newest `source.replication` slice'
      }
    }
  }

  // Unlike `covers`/`fetched`, an unresolved `published` ALWAYS needs a
  // human — never only when a clue happens to be ambiguous. DW-7's own
  // worked example (transmission-345kv, the four pipeline layers,
  // power-plants, coal-mines) stays in this queue precisely because nothing
  // in their text names a vintage at all, not because something confusing
  // was found. "Needs a look" is the common case here on purpose (spec:
  // `published` filled 7 of 45 even with a model doing the reading) — this
  // pass is not expected to clear that queue, only to shrink it a little.
  let writePublished = ''
  let writePublishedFrom = ''
  if (!hasValue(dates.published)) {
    if (federal?.published) {
      writePublished = federal.published
      writePublishedFrom = `federal reference table (${slug})`
    } else {
      const { strict, loose } = scanPublished(prose)
      const distinct = [...new Set(strict.map(m => m.value))]
      if (distinct.length === 1) {
        const hit = strict.find(m => m.value === distinct[0])
        if (hit) {
          writePublished = hit.value
          writePublishedFrom = `${hit.field}: "${hit.matchedText}"`
        }
      }
      if (!writePublished) {
        if (distinct.length > 1) {
          needsHuman.push(
            `published is ambiguous — ${distinct.length} different dates near a publish/release/as-of/archived word: ` +
              strict.map(m => `${m.field}: "${m.matchedText}"`).join('; '),
          )
        } else if (loose.length) {
          needsHuman.push(
            'published has a clue that is not unambiguous — ' +
              `${loose.map(m => `${m.field}: "${m.matchedText}"`).join('; ')} ` +
              'is not immediately followed by punctuation or the end of the field, so it may be naming the data’s vintage rather than dating a publish/release/archive action',
          )
        } else if (federal) {
          // A recognised federal slug (e.g. qcew-manufacturing-county) whose
          // table entry deliberately carries no `published` — checked and
          // declined, not missed. See FEDERAL_DATES's own comment on it.
          needsHuman.push(
            `published is not in the federal reference table for ${slug} — checked and left out deliberately`,
          )
        } else {
          needsHuman.push(
            'published is unknown — nothing in `lineage`/`description` names a publish/release/as-of/archived date, and this is not a recognised federal slug',
          )
        }
      }
    }
  }

  const willWrite = !!(writeCovers || writeFetched || writePublished)
  const status: DatesRow['status'] = needsHuman.length ? 'needs a human' : willWrite ? 'will write' : 'ok'

  return {
    slug,
    kind,
    path,
    statedCovers,
    statedPublished,
    statedFetched,
    layerYear,
    evidence,
    writeCovers,
    writeCoversFrom,
    writePublished,
    writePublishedFrom,
    writeFetched,
    writeFetchedFrom,
    needsHuman,
    status,
  }
}

// --- walking the tree, and the run -------------------------------------------

interface ManifestEntry {
  path: string
  kind: ShapedKind
  slug: string
}

/** Every `<datasets|sources>/<slug>/meta.json` under `<dir>/library/` — the
 *  two SHAPED kinds `shape.ts`/`coverage.ts` also derive over. */
export async function findShapedManifests(localDir: string): Promise<ManifestEntry[]> {
  const root = join(localDir, 'library')
  const out: ManifestEntry[] = []
  for (const folder of SHAPED_FOLDERS) {
    const base = join(root, folder)
    let slugs: string[]
    try {
      slugs = await fs.readdir(base)
    } catch {
      continue // a tree need not hold every kind
    }
    for (const slug of slugs.sort()) {
      if (slug.startsWith('.')) continue
      const path = join(base, slug, MANIFEST)
      try {
        await fs.stat(path)
        out.push({ path, kind: KIND_BY_FOLDER[folder], slug })
      } catch {
        /* a folder with no manifest is somebody's work in progress */
      }
    }
  }
  return out
}

export interface DatesRunResult {
  rows: DatesRow[]
  /** Manifests actually rewritten (relative to `localDir`), `--apply` only. */
  applied: string[]
}

export async function runDates(localDir: string, options: { apply?: boolean } = {}): Promise<DatesRunResult> {
  const entries = await findShapedManifests(localDir)
  const rows: DatesRow[] = []
  for (const { path, kind, slug } of entries) {
    let meta: unknown
    try {
      meta = JSON.parse(await fs.readFile(path, 'utf8'))
    } catch {
      console.warn(`[library] ${path}: not valid JSON — skipped`)
      continue
    }
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) continue
    rows.push(planRow(path, kind, slug, meta as Record<string, unknown>))
  }

  const applied: string[] = []
  if (options.apply) {
    for (const row of rows) {
      if (!row.writeCovers && !row.writeFetched && !row.writePublished) continue
      if (await applyRow(row)) applied.push(relative(localDir, row.path))
    }
  }
  return { rows, applied }
}

/**
 * Rewrite one manifest's `dates` block, minimally — re-serialised from the
 * object it was parsed from (same discipline as `retag.ts`'s `applyOne`), so
 * every other field comes back exactly as it went in. Re-reads the file
 * fresh rather than trusting the copy `planRow` read, for the same reason
 * `retag.ts` does: plan and apply are two different moments.
 */
async function applyRow(row: DatesRow): Promise<boolean> {
  let meta: Record<string, unknown>
  try {
    meta = JSON.parse(await fs.readFile(row.path, 'utf8')) as Record<string, unknown>
  } catch {
    return false
  }
  const before = JSON.stringify(meta)
  const dates = block(meta.dates)
  const next: Record<string, unknown> = { ...dates }
  if (row.writeCovers && !hasValue(dates.covers)) next.covers = row.writeCovers
  if (row.writePublished && !hasValue(dates.published)) next.published = row.writePublished
  if (row.writeFetched && !hasValue(dates.fetched)) next.fetched = row.writeFetched
  meta.dates = next
  if (JSON.stringify(meta) === before) return false
  await fs.writeFile(row.path, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  row.wroteCovers = next.covers as string | undefined
  row.wrotePublished = next.published as string | undefined
  row.wroteFetched = next.fetched as string | undefined
  return true
}

// --- the report, for the terminal --------------------------------------------

/** Truncates with an ellipsis rather than a bare cut, so a long value never
 *  bleeds into the next column without a visible sign that it was clipped. */
function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text
}

/** Fixed width PLUS a two-space gutter, so two columns that each exactly
 *  fill their width still never touch. */
function cell(v: string, w: number): string {
  return truncate(v || '—', w).padEnd(w + 2)
}

const COLUMN_WIDTHS = { slug: 36, covers: 14, published: 16, fetched: 14, layerYear: 12, evidence: 58, writes: 36 }

export function printDatesTable(rows: DatesRow[]): void {
  console.log(
    cell('slug', COLUMN_WIDTHS.slug) +
      cell('covers', COLUMN_WIDTHS.covers) +
      cell('published', COLUMN_WIDTHS.published) +
      cell('fetched', COLUMN_WIDTHS.fetched) +
      cell('layer.year', COLUMN_WIDTHS.layerYear) +
      cell('evidence', COLUMN_WIDTHS.evidence) +
      cell('proposed writes', COLUMN_WIDTHS.writes) +
      'status',
  )
  console.log(
    '-'.repeat(Object.values(COLUMN_WIDTHS).reduce((a, b) => a + b + 2, 0) + 'needs a human'.length),
  )
  for (const row of rows) {
    const evidence = row.evidence.length
      ? truncate(
          `${row.evidence[0].field}: "${row.evidence[0].text}"${row.evidence.length > 1 ? ` (+${row.evidence.length - 1} more)` : ''}`,
          COLUMN_WIDTHS.evidence,
        )
      : ''
    const writes = truncate(
      [
        row.writeCovers && `covers=${row.writeCovers}`,
        row.writePublished && `published=${row.writePublished}`,
        row.writeFetched && `fetched=${row.writeFetched}`,
      ]
        .filter(Boolean)
        .join('; ') || '',
      COLUMN_WIDTHS.writes,
    )
    console.log(
      cell(row.slug, COLUMN_WIDTHS.slug) +
        cell(row.statedCovers, COLUMN_WIDTHS.covers) +
        cell(row.statedPublished, COLUMN_WIDTHS.published) +
        cell(row.statedFetched, COLUMN_WIDTHS.fetched) +
        cell(row.layerYear, COLUMN_WIDTHS.layerYear) +
        cell(evidence, COLUMN_WIDTHS.evidence) +
        cell(writes, COLUMN_WIDTHS.writes) +
        row.status,
    )
  }
}

/** The rows a human should look at, with the clue that could not be
 *  resolved automatically — printed below the table, same footer shape
 *  `retag.ts`'s coverage report uses for its unplaced rows. */
export function printNeedsHuman(rows: DatesRow[]): void {
  const flagged = rows.filter(r => r.needsHuman.length)
  if (!flagged.length) return
  console.log('\nNeeds a human:\n')
  for (const row of flagged) {
    console.log(`- ${row.slug} (${row.kind})`)
    for (const reason of row.needsHuman) console.log(`    ${reason}`)
  }
}

export function summarizeDates(rows: DatesRow[]): string {
  const ok = rows.filter(r => r.status === 'ok').length
  const willWrite = rows.filter(r => r.status === 'will write').length
  const needsHuman = rows.filter(r => r.status === 'needs a human').length
  return `${rows.length} shaped manifest(s) · ${ok} ok · ${willWrite} will write · ${needsHuman} need a human.`
}
