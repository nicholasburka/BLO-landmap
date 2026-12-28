import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./libraryCatalog.js', async importOriginal => ({
  ...(await importOriginal<typeof import('./libraryCatalog.js')>()),
  getCatalogEntry: vi.fn(),
}))
vi.mock('./internalLayers.js', async importOriginal => ({
  ...(await importOriginal<typeof import('./internalLayers.js')>()),
  listInternalLayers: vi.fn(),
}))

import { getCatalogEntry } from './libraryCatalog.js'
import { listInternalLayers } from './internalLayers.js'
import { toolSummary } from './chatLoop.js'
import { lineNames, namedCalls, namedLine } from './toolLineNames.js'

const entries = vi.mocked(getCatalogEntry)
const layers = vi.mocked(listInternalLayers)

/** A chat's lines name things the way a reader knows them. */
describe('the names in a chat’s tool lines', () => {
  beforeEach(() => {
    entries.mockReset().mockImplementation(async slug =>
      slug === 'regulated-sites-county' ? ({ title: 'EPA-regulated sites by county' } as never) : null,
    )
    layers.mockReset().mockResolvedValue([{ id: 'internal-regulated-sites-county', name: 'EPA-regulated sites' }] as never)
  })

  const line = (tool: string, args: Record<string, unknown>, result?: unknown) =>
    namedLine(lineNames(), tool, args, toolSummary(tool, args, result))

  it('says a dataset’s title and hands back its id', async () => {
    expect(await line('query_dataset', { slug: 'regulated-sites-county' }, { rowCount: 1 })).toEqual({
      summary: 'Queried the “EPA-regulated sites by county” table · 1 row',
      ref: 'regulated-sites-county',
    })
  })

  it('says a layer’s name, held or public', async () => {
    expect((await line('county_values', { layerId: 'internal-regulated-sites-county', geoids: ['1', '2'] })).summary).toBe(
      'Read “EPA-regulated sites” for 2 counties',
    )
    const shown = await line('county_values', { layerId: 'contamination', geoids: ['1'] })
    expect(shown.summary).toMatch(/^Read “.+” for 1 county$/)
    expect(shown.summary).not.toContain('“contamination”')
    expect(shown.ref).toBe('contamination')
  })

  it('leaves a line alone when there is no name for it, or the lookup fails', async () => {
    const summary = 'Queried the “gone” table'
    expect(await line('query_dataset', { slug: 'gone' })).toEqual({ summary })
    entries.mockRejectedValue(new Error('down'))
    expect(await line('query_dataset', { slug: 'gone' })).toEqual({ summary })
  })

  it('does not touch what a person searched for', async () => {
    const args = { query: 'regulated-sites-county' }
    expect(await line('search_library', args)).toEqual({ summary: toolSummary('search_library', args) })
  })

  it('renames lines stored before they carried names, reading the layer list once', async () => {
    const calls = [
      { tool: 'county_values', summary: 'Read “internal-regulated-sites-county” for 2 counties' },
      { tool: 'read_document', summary: 'Read “notes.pdf” from “regulated-sites-county”' },
      { tool: 'get_layer', summary: 'Looked up the map layer “internal-regulated-sites-county”' },
      { tool: 'get_entry', summary: 'Opened “A title with spaces”' },
    ]
    expect((await namedCalls(calls)).map(call => call.summary)).toEqual([
      'Read “EPA-regulated sites” for 2 counties',
      'Read “notes.pdf” from “EPA-regulated sites by county”',
      'Looked up the map layer “EPA-regulated sites”',
      'Opened “A title with spaces”',
    ])
    expect(layers).toHaveBeenCalledTimes(1)
  })
})
