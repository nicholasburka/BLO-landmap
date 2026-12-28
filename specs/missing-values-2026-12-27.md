# What a blank and a zero mean, per layer

Status: **public layers built 2026-12-27; held datasets built 2026-12-28**
(the datasets already in the bucket carry no rule until their scripts are
re-run and pushed). Nick,
2026-12-27: "it sounds like we might need metadata about what 0 means per
dataset."

## The problem

A file can mean two things differently from what it says:

- **A county that is not in the file.** Usually "we have no number". But the
  contamination counts list only counties with at least one site, so a county
  they leave out has **no listed site** — a real 0, and for a "lower is
  better" layer the best mark.
- **A stored 0.** Usually a real 0. But some sources write 0 where they
  published no figure: ten rows of the weekly-wage file carry $0.

Until now the reading lived in two hard-coded lists in `src/lib/noData.ts`,
which only the map's "No data" state read. The scoring
(`usePersonalizedScore.ts`) read the files literally, so the two disagreed:
a county with no listed site was drawn as having a value and scored as a gap.

## The rule

Each layer says how to read itself, once, on its own definition
(`LayerDefinition.missing` in `src/config/layerRegistry.ts`):

```ts
missing?: {
  zero?: 'value' | 'not_reported'   // default 'value'
  absent?: 'no_data' | 'zero'       // default 'no_data'
  note?: string                     // one sentence for a reader
}
```

Absent means the plain reading. `countyValueOf(layerId, raw, inCoverage)` in
`src/lib/noData.ts` is the one place the rule is applied, and the map's "No
data" hatch, the legend count, a county's numbers, the scoring and its
filters all go through it. The note is shown with the layer's description.
`npm run export:layers` carries the rule to the server, along with the list
of counties the map draws (`drawnCounties.generated.json` — the deployed
server is built from `server/` alone and has no outlines). The assistant's
`county_values` tool returns 0 for a drawn county the site counts leave out,
with the reason beside it, and null for a $0 wage. It returns a number and
not a null with an explanation: on 2026-12-27 the live assistant, given the
null and the sentence, called a county with no listed site "a data gap".

**Declare a rule only on evidence, and write the evidence beside it.**

| Layer | Rule | Evidence |
|---|---|---|
| `contamination` | absent → 0 | `scripts/precompute_contamination_counts.cjs` makes a row the first time a site falls in a county; 2,482 rows, smallest total 1, every state present |
| `avg_weekly_wage` | 0 → not reported | 10 counties are $0 in the built file: Kalawao, HI and Connecticut's nine planning regions. The source has no row for them; `scripts/build-datasets.mjs` writes the 0 for a county that is only in the income file |
| `median_income_by_race` | 0 → not reported | $0 is never a median income; the file is blank there today |
| `median_home_value` | 0 → not reported | $0 is never a home value; blank today |
| `poverty_by_race`, `homeownership_by_race` | none | 0% is something a county can report; the earlier hard-coded list treated it as missing, on no evidence |

### "Absent means 0" stops at the file's own counties

The scoring runs over every code any file mentions, and they are not one
vintage: most files carry Connecticut's nine 2022 planning regions; the
outlines and the site counts carry its eight old counties. A planning region
is absent from the site counts because nobody asked about it, which is no
data. So the scoring applies `absent: 'zero'` only to a county the map draws
(`DataMaps.knownCounties`), and to none when it is not told which those are.

The scoring also visits every county the map draws, not only the codes the
files mention: 24 Puerto Rico municipios have no listed site and appear in no
other file, so a combined score never reached them and they were hatched
beside neighbours that have sites.

## What changed for a reader

- 746 of the 3,220 areas the map draws have no row in the site counts. In a
  custom score that includes contamination they were a gap (nothing for that
  layer, and "1 layer unavailable"); they now score as 0 sites.
- A filter such as "fewer than 5 sites" now keeps them.
- Kalawao County, HI no longer scores as the lowest wage in the country.

The published BLO Livability Index is a precomputed file and is not touched.

## Held datasets

A held dataset's layers come from the library manifest, not the registry. The
same rule is written there, and everything downstream reads it the same way.

### The manifest

```jsonc
{
  "coverage": { "states": ["TN", "MS"] },     // or "TN, MS", or { "counties": [...] }
  "layer": {
    "geometry": "county", "geoKey": "GEOID", "valueKey": "sites",
    "missing": { "zero": "value", "absent": "zero", "note": "One sentence." }
  },
  "measures": [
    { "valueKey": "wage", "missing": { "zero": "not_reported" } },
    { "valueKey": "population" }              // reads plainly
  ]
}
```

Every part is optional. `zero` is `value` or `not_reported`, `absent` is
`no_data` or `zero`, `note` is one sentence, cleaned and cut at 300 characters.
A block that does not parse is dropped with a warning in the server log and the
layer reads plainly. Only a county layer takes one: nothing would apply it to a
state's number or a point, so there it is ignored, with a warning.

### Tickets

- **MV-1 Manifest field. Built.** `parseLayerBlock` and `parseMeasures`
  validate it, `InternalLayerManifestEntry.missing` carries it, and the client
  registers it as `LayerDefinition.missing`. A measure takes nothing from its
  dataset: it says its own or reads plainly.
- **MV-2 Roll-ups. Checked; no declaration needed.** A roll-up already writes
  an explicit 0 for every covered county with no feature, for the count, the
  rate and the sums. The counties it leaves out are the ones it cannot speak
  for: outside the coverage, no known population (rate), or features that all
  left the column blank (sum). So `absent: 'zero'` would be false for two of
  the three kinds and would do nothing for the count. With no coverage stated
  or worked out, only counties with a feature appear, and the description says
  the rest are unknown.
- **MV-3 Import scripts. Built.** The audit of all 43 is in
  `missing-values-import-scripts-2026-12-28.md`. Six scripts write a block.
- **MV-4 The assistant. Built.** `county_values` answers a held layer as it
  answers a public one, through one function (`explainCountyValue`): the
  number 0 with the reason beside it, or null with one. `get_layer` says the
  rule and its note in words; `list_layers` says it only when the reading is
  not the plain one, because that list has a length to keep. A layer that
  declares `absent: 'no_data'` with a note gets that note beside its nulls.
- **MV-5 Coverage. Built.** "Absent means 0" reaches the counties the map draws,
  and no further than the coverage the manifest states. The server resolves the
  stated states or counties onto the rule as `within`, a list of GEOID
  prefixes, so a reader of the rule needs nothing else.

### Decisions

- **Stated coverage only.** The reindex works a coverage out from the rows when
  the manifest gives none, and writes it over the same field. That is a guess
  from which counties have rows, so the row now marks it `derived` and the rule
  ignores it. A dataset with `absent: 'zero'` and no stated coverage reaches
  every drawn county and earns a warning. A stated coverage that names no place
  ("local") reaches none.
- **No new coverage field.** `coverage` could already hold states and counties.
  What it lost was a list of 45 states or more, which is read as national; the
  row keeps the list as `ground`. A national program that skips Puerto Rico is
  `{ "scope": "national", "states": [the 51] }`.
- **The scale follows the reading.** A held layer's observed range is taken
  after the rule: a 0 that is no figure is not the bottom of the scale, and a
  county that counts as 0 is.
- **Not landed is not none.** The rule is not applied to a held layer whose
  numbers have not arrived or did not load, or the whole country would be 0.

### The server's index

The server read public and held files literally when it computed a set's saved
index, so a saved index and the live map disagreed: a county with no listed site
scored best on the map and was a gap in the saved column. Both now read through
one rule (`server/src/services/missingValues.ts` and `src/lib/missingValues.ts`,
held together by `src/lib/__tests__/missingValuesParity.spec.ts`).

The rule is part of an index's recorded inputs. A saved index with a term whose
layer declares a reading that can move a number (contamination, weekly wage,
Black median income and median home value today) now reads as out of date and
says that the way the layer reads a blank or a 0 has changed. For the last two
the numbers will come out the same, because their files hold no $0.
