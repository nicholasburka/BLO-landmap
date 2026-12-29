/**
 * A file from the site's `public/` tree, for the few things the server reads
 * from there (county shapes, county names, populations).
 *
 * Disk first: in a checkout the tree sits beside the server package, costs no
 * network and is always current with the repo. Then the deployed site, which
 * serves the very same files: the production container is built from
 * `server/` alone and has no `public/` beside it. Same order as the public
 * layer loaders in `mcpTools.ts` and `publicLayerValues.ts`.
 *
 * No imports from the rest of the server, so any module may use it.
 */
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const FETCH_TIMEOUT_MS = 20_000

/** `relative` is a path under `public/`, e.g. `datasets/geographic/counties.geojson`. */
export async function readPublicFile(relative: string): Promise<string> {
  const clean = relative.replace(/^\/+/, '')
  let diskError: unknown
  try {
    return await readFile(fileURLToPath(new URL(`../../../public/${clean}`, import.meta.url)), 'utf8')
  } catch (err) {
    diskError = err
  }
  const site = (process.env.PUBLIC_SITE_URL || '').replace(/\/+$/, '')
  if (!site) {
    throw new Error(
      `${clean} is not beside the server and PUBLIC_SITE_URL is not set: ${(diskError as Error)?.message || diskError}`,
    )
  }
  const res = await fetch(`${site}/${clean}`, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`${clean} could not be fetched from the site (${res.status})`)
  return await res.text()
}
