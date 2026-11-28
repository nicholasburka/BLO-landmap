import { promises as dns } from 'node:dns'
import { isForbiddenHostname, isPrivateAddress, literalIp } from './hostGuard.js'

/**
 * One guarded way out of this process (P5-34, P5-47, P5-57, P16-8).
 *
 * The URLs that reach here came from a teammate's paste, a hand-typed
 * manifest, a box on the public map, or a web search — hostile input, all of
 * it. So every hop is checked rather than trusted: http(s) only, every host
 * (the original and every redirect) must resolve to public addresses only,
 * redirects are followed by hand so hop two cannot land on 169.254.169.254,
 * the chain is capped, and each request has a hard timeout.
 *
 * It lives beside the other services rather than in `cli/fetchLink.ts` where
 * it grew, so a service can reach the outside world without importing a CLI.
 */

export const FETCH_TIMEOUT_MS = 60_000
export const MAX_REDIRECTS = 5

/** Why a fetch failed, in a form a caller can turn into plain words for a
 *  reader (P5-47) without matching on message text. */
export type FetchFailureCode =
  | 'bad-scheme'
  | 'not-public'
  | 'unresolved'
  | 'too-many-redirects'
  | 'http-error'
  | 'too-large'
  | 'timeout'
  | 'network'

export class LinkFetchError extends Error {
  code: FetchFailureCode
  constructor(message: string, code: FetchFailureCode) {
    super(message)
    this.name = 'LinkFetchError'
    this.code = code
  }
}

export type LookupFn = (hostname: string, options: { all: true }) => Promise<{ address: string; family: number }[]>

/** What the host guard found: `public` (safe to fetch), `not-public` (a
 *  reserved name, or at least one address is private), or `unresolved` (the
 *  system resolver could not name an address at all). The two refusals are
 *  kept apart because they mean different things to a reader — a private
 *  address is a page we will not open; an unresolved name is a page we could
 *  not reach — and because `fetch` uses the same resolver, so an unresolved
 *  name would fail on the next line anyway (P16-8 follow-up, 2026-11-27).
 *  Reserved names and literal addresses are decided without touching DNS. */
export async function resolvePublicHost(
  hostname: string,
  lookup: LookupFn = dns.lookup,
): Promise<'public' | 'not-public' | 'unresolved'> {
  if (isForbiddenHostname(hostname)) return 'not-public'
  const literal = literalIp(hostname)
  if (literal) return isPrivateAddress(literal) ? 'not-public' : 'public'
  let addresses: { address: string }[]
  try {
    addresses = await lookup(hostname, { all: true })
  } catch {
    return 'unresolved'
  }
  if (addresses.length === 0) return 'unresolved'
  return addresses.every(a => !isPrivateAddress(a.address)) ? 'public' : 'not-public'
}

/** True only when every address the hostname names is public. Callers that
 *  need to tell "private" from "could not resolve" use `resolvePublicHost`. */
export async function isPublicHost(hostname: string, lookup: LookupFn = dns.lookup): Promise<boolean> {
  return (await resolvePublicHost(hostname, lookup)) === 'public'
}

/** GET with redirects followed by hand: each hop must be http(s) on a
 *  public host, and the chain is capped. Returns the final response and
 *  the URL that actually served it (the real filename lives there).
 *
 *  `timeoutMs` is per request. It defaults to the download cap a CLI needs;
 *  a page read passes its own, shorter one (P16-8). */
export async function fetchGuarded(
  start: URL,
  fetchImpl: typeof fetch,
  lookup: LookupFn,
  log: (s: string) => void,
  timeoutMs: number = FETCH_TIMEOUT_MS,
): Promise<{ res: Response; finalUrl: URL }> {
  let url = start
  for (let hop = 0; ; hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new LinkFetchError(`refusing to fetch a non-http(s) url: ${url.protocol}`, 'bad-scheme')
    }
    const host = await resolvePublicHost(url.hostname, lookup)
    if (host === 'unresolved') {
      throw new LinkFetchError(`could not resolve ${url.hostname}`, 'unresolved')
    }
    if (host === 'not-public') {
      throw new LinkFetchError(`refusing to fetch ${url.hostname}: not a public host`, 'not-public')
    }
    log(hop === 0 ? `Fetching ${url} …` : `Following redirect to ${url} …`)
    let res: Response
    try {
      res = await fetchImpl(url.toString(), { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
    } catch (err: any) {
      // Transport failures (DNS, reset, TLS) and the hard timeout are the two
      // endings worth one retry from a queue; every other failure below is a
      // decision, not an accident, and retrying it would only repeat it.
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError'
      throw new LinkFetchError(
        timedOut ? `no answer within ${Math.round(timeoutMs / 1000)}s` : `could not reach ${url.hostname}: ${err?.message || err}`,
        timedOut ? 'timeout' : 'network',
      )
    }
    const location = res.headers.get('location')
    if (res.status < 300 || res.status >= 400 || !location) return { res, finalUrl: url }
    if (hop >= MAX_REDIRECTS) throw new LinkFetchError(`too many redirects (more than ${MAX_REDIRECTS})`, 'too-many-redirects')
    await res.body?.cancel().catch(() => {})
    url = new URL(location, url)
  }
}
