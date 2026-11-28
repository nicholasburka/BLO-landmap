import { describe, it, expect } from 'vitest'
import { fetchGuarded, isPublicHost, LinkFetchError, MAX_REDIRECTS } from './guardedFetch.js'

/**
 * The guard the whole server reaches the outside world through (P16-8 moved it
 * here from `cli/fetchLink.ts`; the `isPublicHost` cases came with it).
 *
 * Every case here is an SSRF question asked directly of the guard rather than
 * through a caller: a redirect that walks toward this network must be refused
 * BEFORE the second request leaves, and the suite pins that by asserting on
 * the URLs the fake fetcher was actually asked for.
 */

/** Fake resolver: hostnames map to fixed addresses; unknown names are public. */
const ADDRESSES: Record<string, string[]> = {
  'evil.example': ['127.0.0.1'],
  'metadata.example': ['169.254.169.254'],
  'intranet.example': ['10.1.2.3'],
  'mixed.example': ['93.184.216.34', '192.168.0.9'],
  'v6loop.example': ['::1'],
  'nx.example': [],
}
const lookup = async (host: string) => (ADDRESSES[host] ?? ['93.184.216.34']).map(address => ({ address, family: address.includes(':') ? 6 : 4 }))

/** A fetch that records every URL it was asked for and answers by URL. */
function routingFetch(routes: Record<string, () => Response>): typeof fetch & { urls: string[]; inits: RequestInit[] } {
  const urls: string[] = []
  const inits: RequestInit[] = []
  const f = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    urls.push(url)
    inits.push(init ?? {})
    const handler = routes[url]
    if (!handler) throw new Error(`unexpected fetch of ${url}`)
    return handler()
  }
  return Object.assign(f as unknown as typeof fetch, { urls, inits })
}

const redirect = (to: string) => () => new Response(null, { status: 302, headers: { location: to } })
const ok = (body = 'id\n1\n') => () => new Response(body, { status: 200, headers: { 'content-type': 'text/csv' } })
const noop = () => {}

describe('isPublicHost', () => {
  it('rejects reserved names and literal private addresses without resolving', async () => {
    const calls: string[] = []
    const spy = async (host: string) => (calls.push(host), lookup(host))
    for (const host of ['localhost', 'api.localhost', 'db.internal', '127.0.0.1', '[::1]', '169.254.169.254', '10.0.0.1']) {
      expect(await isPublicHost(host, spy), host).toBe(false)
    }
    expect(calls).toEqual([])
  })

  it('requires every resolved address to be public', async () => {
    expect(await isPublicHost('example.org', lookup)).toBe(true)
    expect(await isPublicHost('93.184.216.34', lookup)).toBe(true)
    for (const host of ['evil.example', 'metadata.example', 'intranet.example', 'mixed.example', 'v6loop.example', 'nx.example']) {
      expect(await isPublicHost(host, lookup), host).toBe(false)
    }
    expect(await isPublicHost('boom.example', async () => { throw new Error('ENOTFOUND') })).toBe(false)
  })
})

describe('fetchGuarded', () => {
  it('fetches without automatic redirects, with a timeout, and returns the url that served the bytes', async () => {
    const f = routingFetch({ 'https://example.org/a.csv': ok() })
    const { res, finalUrl } = await fetchGuarded(new URL('https://example.org/a.csv'), f, lookup, noop)
    expect(res.status).toBe(200)
    expect(finalUrl.toString()).toBe('https://example.org/a.csv')
    expect(f.inits[0].redirect).toBe('manual')
    expect(f.inits[0].signal).toBeInstanceOf(AbortSignal)
  })

  it('follows redirects by hand, re-checking every hop', async () => {
    const f = routingFetch({
      'https://example.org/start': redirect('/hop1'),
      'https://example.org/hop1': redirect('https://cdn.example.net/final/parcels.csv'),
      'https://cdn.example.net/final/parcels.csv': ok(),
    })
    const { finalUrl } = await fetchGuarded(new URL('https://example.org/start'), f, lookup, noop)
    expect(f.urls).toEqual(['https://example.org/start', 'https://example.org/hop1', 'https://cdn.example.net/final/parcels.csv'])
    expect(finalUrl.toString()).toBe('https://cdn.example.net/final/parcels.csv')
  })

  it('refuses a reserved name, a private literal and a host that resolves anywhere private, before any request', async () => {
    for (const url of ['http://localhost/x', 'http://127.0.0.1/x', 'http://169.254.169.254/latest/meta-data/', 'https://intranet.example/x', 'https://mixed.example/x']) {
      const f = routingFetch({})
      await expect(fetchGuarded(new URL(url), f, lookup, noop), url).rejects.toThrow(/not a public host/)
      expect(f.urls, url).toEqual([])
    }
  })

  it('refuses a redirect to a private address without making the second request', async () => {
    const f = routingFetch({ 'https://example.org/start': redirect('http://169.254.169.254/latest/meta-data/') })
    await expect(fetchGuarded(new URL('https://example.org/start'), f, lookup, noop)).rejects.toMatchObject({ code: 'not-public' })
    expect(f.urls).toEqual(['https://example.org/start'])
  })

  it('tells a name the resolver cannot find apart from a private one', async () => {
    const unresolvable = async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }) }
    const f = routingFetch({})
    await expect(fetchGuarded(new URL('https://gone.example/x'), f, unresolvable, noop)).rejects.toMatchObject({ code: 'unresolved' })
    expect(f.urls).toEqual([])
    // The boolean view still fails closed — nothing downstream changes.
    expect(await isPublicHost('gone.example', unresolvable)).toBe(false)
  })

  it('refuses a non-http(s) scheme, at the start and on a hop', async () => {
    const empty = routingFetch({})
    await expect(fetchGuarded(new URL('ftp://example.org/x'), empty, lookup, noop)).rejects.toMatchObject({ code: 'bad-scheme' })
    expect(empty.urls).toEqual([])
    const f = routingFetch({ 'https://example.org/start': redirect('file:///etc/passwd') })
    await expect(fetchGuarded(new URL('https://example.org/start'), f, lookup, noop)).rejects.toThrow(/non-http/)
  })

  it('caps the redirect chain', async () => {
    const routes: Record<string, () => Response> = {}
    for (let i = 0; i <= MAX_REDIRECTS + 1; i++) routes[`https://example.org/${i}`] = redirect(`/${i + 1}`)
    const f = routingFetch(routes)
    await expect(fetchGuarded(new URL('https://example.org/0'), f, lookup, noop)).rejects.toMatchObject({ code: 'too-many-redirects' })
    expect(f.urls.length).toBe(MAX_REDIRECTS + 1)
  })

  it('tells a timeout apart from a transport failure, and names neither the status line nor the body', async () => {
    const hangs = (async (_u: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })))
      })) as unknown as typeof fetch
    const timedOut = await fetchGuarded(new URL('https://example.org/slow'), hangs, lookup, noop, 20).catch(err => err)
    expect(timedOut).toBeInstanceOf(LinkFetchError)
    expect(timedOut.code).toBe('timeout')

    const refused = (async () => {
      throw Object.assign(new Error('ECONNREFUSED'), { name: 'TypeError' })
    }) as unknown as typeof fetch
    await expect(fetchGuarded(new URL('https://example.org/x'), refused, lookup, noop)).rejects.toMatchObject({ code: 'network' })
  })

  it('hands back an error response rather than throwing — the caller decides what a 404 means', async () => {
    const f = routingFetch({ 'https://example.org/gone': () => new Response('nope', { status: 404 }) })
    const { res } = await fetchGuarded(new URL('https://example.org/gone'), f, lookup, noop)
    expect(res.status).toBe(404)
  })
})
