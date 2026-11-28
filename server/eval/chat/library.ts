import './evalEnv.js'

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { readFile, readdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { newDb } from 'pg-mem'
import type { Pool as PgPool } from 'pg'
import type { S3Client } from '@aws-sdk/client-s3'

import { initLibraryDb } from '../../src/services/libraryDb.js'
import { initLibraryBucket } from '../../src/services/libraryBucket.js'
import { reindexCatalog } from '../../src/services/libraryCatalog.js'
import { chatTools } from '../../src/services/chatLoop.js'
import { assertWebToolsPresent } from './evalEnv.js'
import { installFixtureFetch, type InstalledFixtureFetch } from './fixtures.js'
import { CHAT_EVAL_DIR } from './cases.js'

/**
 * The same library every attempt starts from, with no Postgres and no S3
 * (P16-10).
 *
 * Two requirements pull in the same direction. The harness has to be
 * repeatable — fifty cases × three reps × five models is meaningless if the
 * library moved underneath it — and `harness.test.ts` runs in the ordinary
 * suite, where there is no database, no bucket and no network. So:
 *
 *  - **Postgres is pg-mem**, injected rather than reached for. The flag
 *    `LIBRARY_DEV_PGMEM=1` does the same thing, but only when `DATABASE_URL`
 *    is unset, and a harness that loads `.env` for an API key would then
 *    quietly index a real database. An injected pool cannot be talked out of
 *    being in memory.
 *  - **The bucket is `server/library-data/`**, the local mirror, behind an S3
 *    client that can only list and read. Every write throws, which is a second
 *    belt beside "the harness never calls the confirm path": if a case ever did
 *    reach a write, the bucket would refuse it and the trace would say so.
 *  - **The mirror itself is read through, never written to.** `LIBRARY_DATA_DIR`
 *    points at a throwaway temp directory and the stub serves the real mirror
 *    from behind it, so the cache-on-miss in `getFile` lands in the temp copy.
 *    Measured, not assumed: pointing `LIBRARY_DATA_DIR` at the real mirror had
 *    an eval run rewrite 118 of its files with their own bytes — reindex reads
 *    `fresh: true`, and a fresh read repairs the mirror copy by writing it. The
 *    content was identical and the timestamps were not, and an eval that moves
 *    the library's `updatedAt` ordering is not read-only.
 *
 * The mirror is gitignored, so it may not be there at all — on a fresh clone,
 * in CI. That is not an error: the catalog indexes zero entries, the tools
 * answer "nothing found", and the graders still measure what they measure,
 * because a tool column is about which tool was called and not about what came
 * back. `entries` in the result says which world the run happened in.
 *
 * **And the web, which is the third thing a run must not be able to reach**
 * (P16-11). Booting installs the routing `fetch` from `fixtures.ts`: the
 * recorded searches and pages are served from disk and every other URL is
 * refused by name. It goes on here rather than at each call site for the same
 * reason the bucket does — a guarantee that holds only when somebody remembers
 * it is not a guarantee.
 */

/** The mirror the server itself uses (`LIBRARY_DATA_DIR`, default). */
export const DEFAULT_MIRROR_DIR = join(process.cwd(), 'library-data')

/** Every temp copy this module makes shares this prefix — the same string
 *  `mkdtempSync` is called with below, and what the startup sweep matches
 *  against to find its own kind among `tmpdir()`'s other tenants. */
export const MIRROR_TEMP_PREFIX = 'blo-eval-mirror-'

/** A `blo-eval-mirror-*` directory this old was made by a run that crashed
 *  before its own cleanup ran — `process.exit()` without the exit hook
 *  installed yet, a killed CI job, a SIGKILL. A run still in progress is
 *  never this old on its FIRST read: the directory is made fresh at the top
 *  of `bootEvalLibrary`, before anything inside it is touched. */
const STALE_MIRROR_AGE_MS = 60 * 60 * 1000

/**
 * Remove this host's abandoned copies — every `blo-eval-mirror-*` sibling in
 * `tmpdir()` older than `STALE_MIRROR_AGE_MS` — before making a new one.
 *
 * Exit hooks (below) cover the ordinary crash, but nothing runs an exit hook
 * for a process that never got the chance: a force-quit, a killed job, a
 * `kill -9`. Those leftovers only ever get cleaned up by the NEXT run to
 * boot, which is here.
 */
function sweepStaleMirrors(): void {
  const dir = tmpdir()
  const names = readdirSync(dir).filter(name => name.startsWith(MIRROR_TEMP_PREFIX))
  let removed = 0
  for (const name of names) {
    const full = join(dir, name)
    let ageMs: number
    try {
      ageMs = Date.now() - statSync(full).mtimeMs
    } catch {
      continue // raced with someone else's cleanup — nothing to remove
    }
    if (ageMs <= STALE_MIRROR_AGE_MS) continue
    rmSync(full, { recursive: true, force: true })
    removed++
  }
  if (removed > 0) {
    console.log(`[eval] swept ${removed} stale ${MIRROR_TEMP_PREFIX}* ${removed === 1 ? 'copy' : 'copies'} from ${dir}`)
  }
}

/** Every write the stub refused, for the harness to assert on. */
export interface RefusedWrite {
  command: string
  key: string
}

/**
 * A read-only S3 over a directory tree.
 *
 * The real code builds genuine `@aws-sdk/client-s3` command objects, so this
 * dispatches on the command's constructor name — the same shape an injected
 * real client sees, which is how `testutils/fakeS3.ts` does it. `FakeS3`
 * itself is not reused: it holds its objects in a Map, and seeding 412 MB of
 * mirror into memory to read a dozen files would be the wrong trade.
 */
class ReadOnlyMirrorS3 {
  readonly refusedWrites: RefusedWrite[] = []

  constructor(private readonly dataDir: string) {}

  async send(command: { constructor: { name: string }; input?: Record<string, unknown> }): Promise<unknown> {
    const name = command.constructor.name
    const input = command.input ?? {}
    if (name === 'ListObjectsV2Command') {
      const prefix = typeof input.Prefix === 'string' ? input.Prefix : ''
      return { Contents: await this.list(prefix), IsTruncated: false }
    }
    if (name === 'GetObjectCommand' || name === 'HeadObjectCommand') {
      const key = String(input.Key ?? '')
      const body = await readFile(join(this.dataDir, key)).catch(() => null)
      if (!body) throw Object.assign(new Error(`NoSuchKey: ${key}`), { name: 'NoSuchKey' })
      if (name === 'HeadObjectCommand') return { ContentLength: body.byteLength }
      return { Body: { transformToByteArray: async () => new Uint8Array(body) } }
    }
    this.refusedWrites.push({ command: name, key: String(input.Key ?? '') })
    throw new Error(`the eval library is read-only — ${name} was attempted on ${String(input.Key ?? '(no key)')}`)
  }

  private async list(prefix: string): Promise<{ Key: string; Size: number; LastModified: Date }[]> {
    const out: { Key: string; Size: number; LastModified: Date }[] = []
    const walk = async (dir: string): Promise<void> => {
      const items = await readdir(dir, { withFileTypes: true }).catch(() => [])
      for (const item of items) {
        const full = join(dir, item.name)
        if (item.isDirectory()) {
          await walk(full)
          continue
        }
        if (!item.isFile()) continue
        // Keys are mirror-relative paths with forward slashes, which is what
        // they were before they became paths.
        const key = relative(this.dataDir, full).split(/[\\/]/).join('/')
        if (!key.startsWith(prefix)) continue
        const info = await stat(full)
        out.push({ Key: key, Size: info.size, LastModified: info.mtime })
      }
    }
    await walk(join(this.dataDir, 'library'))
    out.sort((a, b) => a.Key.localeCompare(b.Key))
    return out
  }
}

export interface EvalLibrary {
  /** Catalog entries indexed from the mirror. Zero when there is no mirror. */
  entries: number
  /** Where the files are READ from. Never written to. */
  mirrorDir: string
  /** Where `getFile`'s cache-on-miss copies land. Thrown away with the OS
   *  temp directory. */
  cacheDir: string
  mirrorPresent: boolean
  /** Writes the bucket refused. Expected to be the place-report index
   *  rebuild that reindex arms, and nothing else. */
  refusedWrites: RefusedWrite[]
  /**
   * The recorded web, installed for the rest of the process (P16-11).
   *
   * Every URL with a fixture is served from disk and **every other URL is
   * refused**, so no eval run can reach the web by accident — not through
   * `web_search`, not through `fetch_page`, and not through the nested model
   * call inside `inspect_link`. `served` and `refused` are the receipt.
   */
  web: InstalledFixtureFetch
  /**
   * Remove `cacheDir` — the temp copy this boot made — right now, instead of
   * waiting for the exit hook.
   *
   * Idempotent: `rmSync(..., { force: true })` does not throw when the
   * directory is already gone, so calling this twice (a test's own
   * `afterAll` racing the `process.once('exit', ...)` hook below, or two
   * callers that both think they own cleanup) is a no-op the second time.
   */
  cleanup: () => void
}

let booted: EvalLibrary | null = null

/**
 * Clean up this process's boot, if one happened.
 *
 * For a caller that triggered a boot indirectly — `run.ts --resume` calls
 * `bootEvalLibrary` itself, but a test that only calls `resumeRun` never
 * sees the `EvalLibrary` it returns — and for a caller that wants cleanup to
 * be safe even when no boot happened at all, such as `run.ts`'s `finally`
 * around a `--dry-run` that returns before `bootEvalLibrary` is ever called.
 */
export function cleanupEvalLibrary(): void {
  booted?.cleanup()
}

/**
 * Boot the library once per process. Idempotent: the runner calls it at
 * start-up and the test calls it in `beforeAll`, and a second call is the
 * first call's answer.
 */
export interface BootOptions {
  /** Where the mirror is READ from. Never written to. */
  mirrorDir?: string
  /**
   * Hosts the routing `fetch` lets through to the real network.
   *
   * Empty for every offline run — both tests, both fakes — which is what
   * makes "an eval run cannot touch the web" true rather than intended. A
   * PAID run passes the model provider's host and nothing else: the gateway
   * is the one outbound call an eval is meant to make, and it is not a thing
   * that can be recorded.
   */
  passThroughHosts?: string[]
}

export async function bootEvalLibrary(options: BootOptions = {}): Promise<EvalLibrary> {
  if (booted) return booted
  sweepStaleMirrors()
  const mirrorDir = options.mirrorDir ?? DEFAULT_MIRROR_DIR
  // Required at import time by the session layer the MCP tool handlers reach
  // through. Nothing here signs anything; it is a boot precondition.
  process.env.SESSION_HMAC_SECRET ??= 'eval-harness-secret-0123456789abcdef0123'
  const cacheDir = mkdtempSync(join(tmpdir(), MIRROR_TEMP_PREFIX))
  process.env.LIBRARY_DATA_DIR = cacheDir
  // Registered before anything below can throw, and idempotent, so a boot
  // that fails partway — or a crash, or a plain `process.exit()` deeper in
  // `run.ts` — still leaves no copy behind. `process.once`, not `process.on`:
  // this fires at most once regardless of how many times `cleanup()` was
  // already called by hand.
  let cleaned = false
  const cleanup = (): void => {
    if (cleaned) return
    cleaned = true
    rmSync(cacheDir, { recursive: true, force: true })
  }
  process.once('exit', cleanup)

  const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg()
  await initLibraryDb(new Pool() as unknown as PgPool)

  const mirrorPresent = existsSync(join(mirrorDir, 'library'))
  const bucket = new ReadOnlyMirrorS3(mirrorDir)
  await initLibraryBucket({ client: bucket as unknown as S3Client, bucket: 'eval-mirror', dataDir: cacheDir })

  let entries = 0
  if (mirrorPresent) {
    const result = await reindexCatalog()
    entries = result.indexed
  }
  // The table is built the moment `chatLoop` is imported, so whether
  // `web_search` is in it was decided before this function ran. Said out loud
  // here rather than discovered as ten `unknown_tool` failures.
  assertWebToolsPresent(chatTools({ map: true }).map(tool => tool.name))

  const web = installFixtureFetch({
    ...(options.passThroughHosts?.length ? { passThroughHosts: options.passThroughHosts } : {}),
    onRefusal: target => console.warn(`[eval] refused an un-recorded request: ${target}`),
  })

  booted = { entries, mirrorDir, cacheDir, mirrorPresent, refusedWrites: bucket.refusedWrites, web, cleanup }
  return booted
}

// --- The write guard -------------------------------------------------------------

/**
 * Refuse to start if anything here can run a write.
 *
 * The guarantee the whole phase rests on is that a write is proposed and
 * confirmed, never run (`specs/phase14-chat-drives-the-app.md`). In this
 * harness it holds because the confirm path is never called — which is a fact
 * about the source, so the source is what is checked: a CALL to it, or an
 * import of it, anywhere under `eval/chat/`.
 *
 * The needle is assembled from pieces rather than written out, so this
 * function cannot find itself and no file needs exempting. Prose about the
 * rule — and there is a lot of it here, deliberately — does not match either:
 * a mention is not a call.
 */
export function assertNoWritePath(dir: string = CHAT_EVAL_DIR): void {
  const name = `${'confirm'}${'Action'}`
  const call = new RegExp(`\\b${name}\\s*\\(`)
  // Line-scoped: this codebase writes no semicolons, so an import clause runs
  // to the end of its line and not to the next `;`.
  const imported = new RegExp(`^\\s*import[^\\n]*\\b${name}\\b`, 'm')
  const offenders: string[] = []
  const walk = (at: string): void => {
    for (const item of readdirSync(at, { withFileTypes: true })) {
      if (item.isDirectory()) {
        if (item.name === 'traces' || item.name === 'replay' || item.name === 'results') continue
        walk(join(at, item.name))
        continue
      }
      if (!item.name.endsWith('.ts')) continue
      const source = readFileSync(join(at, item.name), 'utf8')
      if (call.test(source) || imported.test(source)) offenders.push(item.name)
    }
  }
  walk(dir)
  if (offenders.length) {
    throw new Error(
      `the harness must never be able to run a write, and ${offenders.join(', ')} reaches for ${name} — ` +
        'a chat write is a proposal a person confirms, and an eval that confirms one has side effects',
    )
  }
}

