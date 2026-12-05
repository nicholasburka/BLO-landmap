import { randomUUID } from 'node:crypto'
import { syncMirror } from './libraryBucket.js'
import { reindexCatalog, type ReindexResult } from './libraryCatalog.js'
import { clearTabularCache } from './libraryTabular.js'
import { reportsDetachedWork } from './detachedWork.js'

/**
 * One reindex at a time, with a handle on it (RI-1).
 *
 * The route used to await the whole walk, which is right for the fourteen
 * suites that reindex as setup and for a dev on localhost — and wrong through
 * the Netlify proxy, which hangs up at 28 seconds while the server carries on
 * finishing. So the work moved behind a run record: `?async=1` starts it and
 * answers at once, `GET` reports where it got to, and the synchronous path
 * still waits for the same run and still answers with its counts.
 *
 * A run is in-process state, not a table. It is the answer to "did the thing
 * I just asked for finish", which only the process that is doing it can give;
 * after a restart there is no last run, and the catalog itself is the record
 * of what got indexed.
 */

export type ReindexState = 'running' | 'done' | 'failed'

export interface ReindexRun {
  id: string
  state: ReindexState
  /** Who asked: a username, `reindex-token` for a machine, `cli` locally. */
  actor: string
  startedAt: string
  finishedAt: string | null
  indexed: number | null
  collisions: number | null
  error: string | null
}

function messageOf(err: unknown): string {
  if (err instanceof Error && err.message) return err.message
  return String(err)
}

/**
 * The three things a reindex is on a running host, in the order they have to
 * happen. Shared by the sync and async paths so neither can drift from the
 * other.
 */
export async function performReindex(): Promise<ReindexResult> {
  // Reindex doubles as the "resync from bucket" action after an external
  // push (dev CLI / rclone): refresh the host mirror first so size-changed
  // files are re-downloaded and deleted files are pruned (P5-13).
  await syncMirror()
  const result = await reindexCatalog()
  // Files may have changed behind the running server's back — parsed tables
  // are re-read on the next request (P5-31 dataset explorer).
  clearTabularCache()
  return result
}

let current: ReindexRun | null = null
let inFlight: Promise<void> | null = null

/** Callers get a copy: the live record is mutated as the run settles, and a
 *  body serialised from it a tick later would not be the body we answered. */
function snapshot(run: ReindexRun): ReindexRun {
  return { ...run }
}

/** The run in flight, or the last one this process finished. */
export function currentRun(): ReindexRun | null {
  return current ? snapshot(current) : null
}

/**
 * Start a reindex, or join the one already running.
 *
 * `started: false` says the caller joined: `reindexCatalog()` already
 * collapses overlapping walks, so a second starter would wait exactly as long
 * for exactly the same result while reporting a run id nobody can poll.
 */
export function startReindex(actor: string): { run: ReindexRun; started: boolean } {
  if (inFlight && current) return { run: snapshot(current), started: false }

  const run: ReindexRun = {
    id: randomUUID(),
    state: 'running',
    actor,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    indexed: null,
    collisions: null,
    error: null,
  }
  current = run
  inFlight = performReindex()
    .then(result => {
      run.state = 'done'
      run.indexed = result.indexed
      run.collisions = result.collisions
    })
    .catch((err: unknown) => {
      // An error becomes part of the run rather than an unhandled rejection:
      // nobody is waiting on the async path, and the GET is where the person
      // who pressed the button finds out.
      run.state = 'failed'
      run.error = messageOf(err)
      console.error('[library] reindex failed:', run.error)
    })
    .finally(() => {
      run.finishedAt = new Date().toISOString()
      inFlight = null
    })
  return { run: snapshot(run), started: true }
}

/** Resolve once the in-flight run has settled; resolve at once when none is. */
export async function awaitReindex(): Promise<ReindexRun | null> {
  while (inFlight) await inFlight
  return currentRun()
}

// P7-11: the async run is detached from the request that started it, so the
// harness joins it after each test alongside every other settler — otherwise
// a reindex armed by one test walks the next test's bucket.
reportsDetachedWork(awaitReindex)

/** Forget the last run. For tests, which share one process; it joins an
 *  in-flight run first, because a forgotten run that is still writing is
 *  exactly the detached writer P7-11 was about. */
export async function resetReindexRun(): Promise<void> {
  await awaitReindex()
  current = null
}
