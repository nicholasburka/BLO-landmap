# What a blank and a zero mean, per layer

Status: **public layers built 2026-12-27; held datasets not yet.** Nick,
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
| `avg_weekly_wage` | 0 → not reported | 10 rows are $0: Kalawao, HI and Connecticut's nine planning regions |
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

## Not built: held datasets

A held dataset's layers come from the library manifest, not the registry, and
read plainly today (0 is a value, absent is no data). The same two questions
arise there — most sharply for county roll-ups of point layers, where a
county with no points may be absent rather than 0, and for "lower is better"
layers generally.

- **MV-1 Manifest field.** `missing: { zero, absent, note }` on a layer block
  and on a measure, validated at reindex, defaulting to the plain reading;
  carried on `InternalLayerManifestEntry` and the client's registered layer.
  *(M)*
- **MV-2 Roll-ups say what they are.** `pointRollup` declares `absent: 'zero'`
  on a count when the point layer's coverage is national, and writes the
  evidence (coverage, date) into the note. Check first whether roll-ups
  already write explicit zeros. *(S)*
- **MV-3 The import scripts declare it.** Each `library-imports/*` script
  that suppresses, tops-codes or writes a sentinel says so in the manifest it
  writes; a script that cannot say is flagged in the finder. *(M)*
- **MV-4 The assistant reads it.** `get_layer` and `county_values` report a
  held layer's rule the way they now report a public one's. *(S)*
- **MV-5 Coverage.** "Absent means 0" needs the set of counties the file's
  maker looked at. For public layers that is the map's outlines; a held
  dataset should carry its own vintage (it already carries dates) so the rule
  can stop at the right counties. Depends on the Connecticut work (RU-7).
  *(M)*
