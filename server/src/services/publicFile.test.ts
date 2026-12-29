import { afterEach, describe, expect, it, vi } from 'vitest'
import { readPublicFile } from './publicFile.js'

describe('readPublicFile', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('reads the tree beside the server without touching the network', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const text = await readPublicFile('datasets/geographic/county-lookup.json')
    expect(JSON.parse(text).length).toBeGreaterThan(3000)
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('falls back to the deployed site when the file is not on disk', async () => {
    vi.stubEnv('PUBLIC_SITE_URL', 'https://site.example/')
    const fetchSpy = vi.fn(async () => new Response('from the site'))
    vi.stubGlobal('fetch', fetchSpy)
    expect(await readPublicFile('/datasets/not-on-disk.json')).toBe('from the site')
    expect(fetchSpy.mock.calls[0][0]).toBe('https://site.example/datasets/not-on-disk.json')
  })

  it('says why when there is neither a file nor a site', async () => {
    vi.stubEnv('PUBLIC_SITE_URL', '')
    await expect(readPublicFile('datasets/not-on-disk.json')).rejects.toThrow(/PUBLIC_SITE_URL is not set/)
  })

  it('reports a failed fetch rather than returning an error page', async () => {
    vi.stubEnv('PUBLIC_SITE_URL', 'https://site.example')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 404 })))
    await expect(readPublicFile('datasets/not-on-disk.json')).rejects.toThrow(/404/)
  })
})
