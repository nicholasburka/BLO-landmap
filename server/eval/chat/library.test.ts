import './evalEnv.js'

import { existsSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { MIRROR_TEMP_PREFIX, bootEvalLibrary, type EvalLibrary } from './library.js'

/**
 * The temp copy `bootEvalLibrary` makes, and the two ways it stops leaking
 * disk: `cleanup()` on demand, and a startup sweep for whatever an earlier,
 * crashed run left behind.
 *
 * One boot, in one `beforeAll` — `bootEvalLibrary` is a once-per-process
 * singleton (`harness.test.ts`, `corpus.test.ts` rely on exactly this), so a
 * second call in this same file would not re-run the sweep or make a second
 * temp directory; it would just hand back the first call's answer. The
 * fixture directories below are made and backdated BEFORE that one boot, so
 * the sweep it runs on the way in has something real to find.
 */

let library: EvalLibrary
let staleDir: string
let freshDir: string
let sweepLog: string[]

beforeAll(async () => {
  staleDir = mkdtempSync(join(tmpdir(), MIRROR_TEMP_PREFIX))
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000)
  utimesSync(staleDir, twoHoursAgo, twoHoursAgo)

  freshDir = mkdtempSync(join(tmpdir(), MIRROR_TEMP_PREFIX))
  // Left at "now" — a fresh sibling, not a crashed run's leftover, and (per
  // the same rule) what a run still in progress looks like too.

  const log = vi.spyOn(console, 'log')
  library = await bootEvalLibrary()
  sweepLog = log.mock.calls.map(args => String(args[0])).filter(line => line.includes('swept'))
  log.mockRestore()
}, 60_000)

afterAll(() => {
  library.cleanup()
  // Ours to remove regardless of what the sweep decided — belt, not a test
  // of the sweep itself.
  for (const dir of [staleDir, freshDir]) rmSync(dir, { recursive: true, force: true })
})

describe('the startup sweep', () => {
  it('removes a stale blo-eval-mirror-* sibling older than an hour', () => {
    expect(existsSync(staleDir)).toBe(false)
  })

  it('leaves a fresh sibling alone', () => {
    expect(existsSync(freshDir)).toBe(true)
  })

  it("leaves this boot's own copy alone", () => {
    expect(existsSync(library.cacheDir)).toBe(true)
  })

  it('logs how many it removed', () => {
    expect(sweepLog.length).toBe(1)
    expect(sweepLog[0]).toMatch(/^\[eval\] swept \d+ stale blo-eval-mirror-\* cop(y|ies) from /)
  })
})

describe('cleanup()', () => {
  it('removes the temp mirror, and calling it twice is a no-op', () => {
    expect(existsSync(library.cacheDir)).toBe(true)
    library.cleanup()
    expect(existsSync(library.cacheDir)).toBe(false)
    expect(() => library.cleanup()).not.toThrow()
    expect(existsSync(library.cacheDir)).toBe(false)
  })
})
