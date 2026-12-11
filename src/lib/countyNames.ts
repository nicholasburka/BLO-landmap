/**
 * What to call a county (DP-A9.1).
 *
 * One module, because the walkthrough found four answers to the same
 * question on one screen: the ranking panel printed `60020` raw, the hover
 * tooltip printed the bare Census `NAME` ("Livingston" for a parish), the
 * set page's table printed "Acadia Borough, LA", and `useMapState`'s own
 * `countyLabel` printed a fourth thing again. Those were four tables of
 * geography facts maintained by hand in four files. This is the table.
 *
 * Three facts live here and nowhere else:
 *
 *  1. **The suffix.** The county geometry carries `NAME` ("Acadia") and
 *     `LSAD` (Census's legal/statistical area description, "15"), never the
 *     joined-up name — there is no `NAMELSAD` in the shipped file. So the
 *     suffix is ours to add, and the LSAD code is the only thing that knows
 *     which one: Louisiana is `15` → **Parish**, Alaska boroughs are `04`,
 *     Puerto Rico municipios are `13` → **Municipio**, Virginia's
 *     independent cities are `25` → lowercase **city** ("Lynchburg city",
 *     which is Census's own rendering and distinguishes it from Lynchburg
 *     County, a thing that does not exist). `scripts/build-county-lookup.cjs`
 *     had `15` as Borough and `13` as Parish — the two swapped — which is
 *     exactly how "Acadia Borough, LA" reached a table.
 *
 *  2. **The places with no polygon.** The territories' districts, the two
 *     Alaska census areas created in 2019 and Connecticut's nine planning
 *     regions appear in some of the county datasets but in none of the
 *     geometry, so nothing on the map could ever have named them from a
 *     feature. A bare FIPS is not a place name; the table below is.
 *
 *  3. **The state.** `config/stateFips.ts` already owns that and includes
 *     the territories, so this module reads it rather than keeping a fifth
 *     copy — which is the whole point.
 *
 * Pure: no refs, no fetch, no map. A GEOID and (optionally) what a dataset
 * or a polygon already called the place go in, words come out.
 */
import { stateCodeForFips } from '@/config/stateFips'

/**
 * Census LSAD → the suffix a county's name takes.
 *
 * Only the codes the shipped geometry actually uses, plus `10` (Island,
 * used by Alaska in some vintages) so a geometry refresh cannot silently
 * regress to "County". `''` is a real answer: the District of Columbia and
 * Carson City carry `00` and take no suffix at all.
 */
export const COUNTY_SUFFIX_BY_LSAD: Record<string, string> = {
  '00': '',
  '03': 'City and Borough',
  '04': 'Borough',
  '05': 'Census Area',
  '06': 'County',
  '10': 'Island',
  '12': 'Municipality',
  '13': 'Municipio',
  '15': 'Parish',
  '25': 'city',
}

/** The suffix for an LSAD code. An unknown code reads as "County", which is
 *  what 93% of the file is and the only safe guess. */
export function countySuffixForLsad(lsad: string | number | null | undefined): string {
  if (lsad == null) return 'County'
  const code = String(lsad).padStart(2, '0')
  return code in COUNTY_SUFFIX_BY_LSAD ? COUNTY_SUFFIX_BY_LSAD[code] : 'County'
}

/**
 * "Acadia" + LSAD `15` → "Acadia Parish".
 *
 * Idempotent on a name that already carries its suffix, because the county
 * datasets ship full names ("Livingston Parish") while the geometry ships
 * bare ones — and both reach this function. The check is on the whole word,
 * so "Cityton County" is not mistaken for already carrying "city".
 */
export function withCountySuffix(baseName: string, lsad?: string | number | null): string {
  const name = (baseName ?? '').trim()
  if (!name) return name
  const suffix = countySuffixForLsad(lsad)
  if (!suffix) return name
  const already = new RegExp(`(^|\\s)${suffix}$`, 'i').test(name)
  return already ? name : `${name} ${suffix}`
}

/**
 * The places that are in the data but not in the geometry (DP-A9.1).
 *
 * Keyed by full GEOID. Three groups, and they are here for the same reason:
 * the shipped county file has 3,220 polygons covering the 50 states, DC and
 * Puerto Rico, and these are not among them — so a feature lookup returns
 * nothing and the ranking printed the FIPS.
 *
 *  - **The territories' divisions.** American Samoa's districts, Guam,
 *    the Northern Marianas' islands and the US Virgin Islands' three
 *    islands. The contamination dataset covers them; nothing else does.
 *  - **Alaska, 2019.** Valdez-Cordova was split into Chugach and Copper
 *    River census areas; the geometry predates the split.
 *  - **Connecticut, 2022.** The eight counties were replaced for
 *    statistical purposes by nine planning regions. Both sets are in the
 *    data, which is why Connecticut was being counted twice.
 */
export const PLACES_WITHOUT_GEOMETRY: Record<string, string> = {
  // American Samoa
  '60010': 'Eastern District',
  '60020': "Manu'a District",
  '60030': 'Rose Island',
  '60040': 'Swains Island',
  '60050': 'Western District',
  // Guam
  '66010': 'Guam',
  // Northern Mariana Islands
  '69085': 'Northern Islands',
  '69100': 'Rota',
  '69110': 'Saipan',
  '69120': 'Tinian',
  // US Virgin Islands
  '78010': 'St. Croix',
  '78020': 'St. John',
  '78030': 'St. Thomas',
  // Alaska, after the 2019 Valdez-Cordova split
  '02063': 'Chugach Census Area',
  '02066': 'Copper River Census Area',
  // Connecticut's planning regions, which replaced its counties in 2022
  '09110': 'Capitol Planning Region',
  '09120': 'Greater Bridgeport Planning Region',
  '09130': 'Lower Connecticut River Valley Planning Region',
  '09140': 'Naugatuck Valley Planning Region',
  '09150': 'Northeastern Connecticut Planning Region',
  '09160': 'Northwest Hills Planning Region',
  '09170': 'South Central Connecticut Planning Region',
  '09180': 'Southeastern Connecticut Planning Region',
  '09190': 'Western Connecticut Planning Region',
}

/** A five-digit GEOID, however a dataset spelled it (a number, a short
 *  string from a CSV that dropped the leading zero). */
export function normalizeGeoId(geoId: string | number): string {
  return String(geoId ?? '').trim().padStart(5, '0')
}

/** The two-letter state code for a GEOID's FIPS prefix, '' when the prefix
 *  is not a state (which includes the junk keys a dataset can carry). */
export function stateAbbrForGeoId(geoId: string | number): string {
  return stateCodeForFips(normalizeGeoId(geoId).slice(0, 2)) ?? ''
}

/** What a county polygon says about itself, as this module reads it. */
export interface CountyFeatureName {
  NAME?: unknown
  LSAD?: unknown
}

/**
 * The county's name — the one answer every surface should use.
 *
 * In order: what a dataset called it (those ship full names and are the
 * most specific thing we have), then the polygon's `NAME` plus the suffix
 * its `LSAD` dictates, then the table of places we hold no polygon for,
 * then the GEOID. Reaching the GEOID now means a county that is in no
 * dataset, in no geometry and in no table — a genuinely unknown place, and
 * printing its code is then the honest thing rather than a bug.
 */
export function countyNameFor(
  geoId: string | number,
  fromData?: string | null,
  feature?: CountyFeatureName | null,
): string {
  const named = (fromData ?? '').trim()
  if (named) return named
  const base = typeof feature?.NAME === 'string' ? feature.NAME.trim() : ''
  if (base) return withCountySuffix(base, feature?.LSAD as string | undefined)
  const id = normalizeGeoId(geoId)
  return PLACES_WITHOUT_GEOMETRY[id] ?? id
}

/**
 * "Acadia Parish, LA" — the words a chip, a popup, a ranking row and a rail
 * all use.
 *
 * The state is appended only when the name is a name: a GEOID we could not
 * resolve reads as itself and not as "60020, AS", which would dress a
 * failure up as a place.
 */
export function countyLabelFor(geoId: string | number, name: string): string {
  const id = normalizeGeoId(geoId)
  const state = stateAbbrForGeoId(id)
  if (!name || name === id) return name || id
  return state ? `${name}, ${state}` : name
}
