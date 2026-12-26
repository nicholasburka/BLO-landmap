/**
 * The four routes the places store talks to (`@/lib/selections`), in memory.
 *
 * For specs of the controls drawn over that store: mock `internalFetch` with
 * `serve`, and the store, the current set and the shortlist stay real.
 */
export function placesServer() {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
  const server = {
    /** The profile's saved current set. */
    current: null as string | null,
    /** Memphis, the one set there is. */
    status: 'draft' as 'draft' | 'published',
    layers: [] as string[],
    /** Set slug → its places. */
    held: {} as Record<string, string[]>,
    /** Every request, as "METHOD /path". */
    calls: [] as string[],
    /** The next write to a selection answers 500. */
    failNext: false,
    async serve(path: string, init: RequestInit = {}): Promise<Response> {
      const method = init.method ?? 'GET'
      server.calls.push(`${method} ${path}`)
      if (path === '/api/profile/prefs') return json(200, { prefs: { currentSet: server.current } })
      if (path === '/api/working-sets') {
        const row = { slug: 'memphis', name: 'Memphis', status: server.status, datasets: [], layers: server.layers, sites: null }
        return json(200, { sets: [row] })
      }
      const [, slug = '', isSelection] = /^\/api\/working-sets\/([^/]+)(\/selections\/places)?$/.exec(path) ?? []
      if (!slug) return json(404, { error: 'not found' })
      const selection = () => ({ id: 'places', name: 'Marked places', places: server.held[slug] ?? [], live: false, savedAt: '' })
      if (!isSelection) return json(200, { slug, name: slug, selections: [selection()] })
      if (server.failNext) {
        server.failNext = false
        return json(500, {})
      }
      const { add = [], remove = [], order = [] } = JSON.parse(String(init.body)) as Record<string, string[] | undefined>
      const kept = [...selection().places.filter(p => !remove.includes(p)), ...add]
      server.held[slug] = [...new Set([...order.filter(p => kept.includes(p)), ...kept])]
      return json(200, { slug, selection: selection() })
    },
  }
  return server
}
