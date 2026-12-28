# What a 0 and an absent county mean, per import script

The audit behind MV-3 in `missing-values-2026-12-27.md`: all 43 files in
`library-imports/`, read and not run. Evidence is a line number or the script's
own docstring.

**Result.** No script writes a 0 where it has no figure, so none needs
`zero: 'not_reported'`: every sentinel, suppression code and null is
blanked before the file is written. No script needs `absent: 'zero'` today
either: the ones that count things over the whole country write the 0s out.
Six gained a `missing` block that states the plain reading and gives the reader
the reason for a gap.

**Nothing in the bucket changes until a script is re-run and pushed.** The six
datasets are the ones marked **yes**.

## County datasets

| Script | Dataset | A 0 means | An absent county (or blank cell) means | Evidence | `missing` added |
|---|---|---|---|---|---|
| `fetch-aqs-aqi-county.py` | `air-quality-county` | measured 0 days | no air monitor | docstring, "Blank is not zero": "A county absent from the annual file has NO monitor" | **yes**, layer and all 12 measures |
| `fetch-hrsa-hpsa-county.py` | `health-shortage-areas-county` | a score of 0 | no designation on record; "UNSCREENED", not in the clear | docstring l.47–51 | **yes**, layer and 3 measures |
| `fetch-building-permits-county.py` | `building-permits-county` | a reported 0 | issued none, or no permit office the survey tracks: the file cannot say which | docstring l.31–38 | **yes**, layer and 4 measures; not `units_change_pct`, blank for another reason (2023 was 0) |
| `fetch-census-of-agriculture-black-producers.py` | `ag-census-black-producers-county` | none, or under half a unit (`(Z)`); an unlisted cell in a reporting county is written 0 | withheld (`(D)`), or the census has no row for the county | docstring l.22–35 | **yes**, layer and 3 measures |
| `fetch-hud-opportunity-zones-county.py` | `opportunity-zones-county` | never stored | no designated tract; the script says draw it blank | docstring l.31–39; `knownGaps`: "Absence means zero designated tracts, not a measured zero" | **yes**, as `absent: 'no_data'`. See "For the owner" |
| `fetch-fema-disaster-declarations-county.py` | `disaster-declarations-county` | declared, but not for a major disaster | never named in a declaration since 2000; the script says draw it blank | docstring, "Absence" | **yes**, as `absent: 'no_data'`. See "For the owner" |
| `build-ag-census-land-county.py`, `fetch-census-of-agriculture-land-county.py` | `ag-census-land-county` (both write it) | `(Z)`, or an unlisted additive count | withheld (`(D)`), a component withheld, or an average NASS did not publish | docstrings l.56–65 and l.35–46 | no: a blank has several reasons, by column |
| `fetch-qcew-manufacturing.py` | `qcew-manufacturing-county` | a published 0 | suppressed by BLS (its 0 is blanked), or no row; Connecticut is on new codes | docstring l.11–25 | no: a missing row is not explained |
| `fetch-labor-market-county.py` | `labor-market-county` | a published 0 | no QCEW or 2023 match; Connecticut | docstring l.60–73 | no: as above |
| `fetch-fema-nri-county.py` | `fema-nri-county` | a score of 0 | FEMA has no data, or the hazard does not apply; the file cannot say which | docstring l.21–33 | no: two reasons, already in `knownGaps` |
| `fetch-nfip-claims-county.py` | `flood-history-county` | no claims: written for every drawn county | claims: never absent. Risk scores: hazard does not apply, or Connecticut and Valdez-Cordova | docstring, "Blank vs zero" | no: 0s are explicit |
| `fetch-hmda-county.py` | `mortgage-lending-county` | no covered lending: written | under 20 applications, or Connecticut | docstring, "ZERO vs BLANK" | no: 0s are explicit, and blanks differ by column |
| `fetch-energy-pressure-county.py` | `energy-pressure-county` | none, in a covered state: written | Alaska, Hawaii, Puerto Rico are outside the queue data; oldest year is blank with no active request | docstring l.52–61 | no: 0s are explicit |
| `fetch-nwi-wetlands-county.py` | `wetlands-county` | none mapped, in a mapped state: written | the whole state returned nothing, or the query failed | docstring, "BLANK IS NOT ZERO" | no: 0s are explicit |
| `fetch-padus-county-stats.py` | `protected-land-county` | no protected land: written | Connecticut and Valdez-Cordova, on newer boundaries | l.267–279 | no: 0s are explicit. **But see "Looks wrong"** |
| `fetch-nrcs-nccpi-county.py` | `soil-productivity-nccpi-county` | a score of 0 | no scored soil (NRCS null) | l.222, l.372 | no |
| `fetch-fcc-bdc-county.py` | `broadband-county` | 0% served | no row in the FCC summary | docstring l.60–68: no sentinels | no |

## Scripts that write a county table and no manifest

Their manifests were written by hand, so there is nothing here to add a block to.

| Script | Dataset | A 0 means | Blank means | Evidence |
|---|---|---|---|---|
| `fetch-epa-regulated-sites-county.py` | `regulated-sites-county` | none, written for every drawn county | tanks in Puerto Rico, which the source does not cover; the per-resident rate in Connecticut | docstring, "Zero vs. blank" |
| `fetch-sdwis-county.py` | `drinking-water-county` | none, in a county with a system: written | no active community water system on record | docstring, "Blank is not zero" |
| `fetch-ccd-schools-county.py` | `public-schools-county` | no schools: written | Connecticut; a share of under 100 students | docstring l.56–77 |
| `fetch-acs-housing-tenure-county.py` | `acs-housing-tenure-county` | a real 0 | an ACS sentinel (`<= -222222222`), or under 50 Black households | docstring l.26–43 |
| `rollup-cejst.py` | the CEJST county table | a real 0% | no scored tract; for redlining, never mapped | docstring, point 2 |

## State, point and line datasets

A rule is about counties, so none applies. The county roll-ups of the point and
line layers write their own 0s (see the spec, MV-2).

| Script | Dataset | Gaps |
|---|---|---|
| `fetch-uphpa-enactments-state.py` | `heirs-property-act-state` | a state with no act is a written 0; its dates are blank |
| `fetch-aei-housing-legislation-state.py` | `housing-supply-legislation-aei-state` | six states with no tracked bill are absent, "not zero" |
| `fetch-hifld-hospitals.py` | `hospitals` | `BEDS` −999 blanked |
| `fetch-epa-superfund-npl.py`, `fetch-epa-lmop-projects.py`, `fetch-fractracker-datacenters.py`, `fetch-nps-units.py` | `superfund-npl-sites`, `landfill-gas-projects-lmop`, `data-centers-fractracker`, `national-park-units` | text and −999 sentinels blanked where the source has them |
| `stage-layers.py` | `transmission-345kv`, `pipelines-*`, `power-plants`, `coal-mines` | −999999 and "NOT AVAILABLE" blanked |

## Helpers that write no dataset

`build-transmission.py` (turns −999999 voltages to null), `fetch-transmission.py`,
`subset-transmission.py`, `fetch-arcgis.py`, `fetch-cejst.py`,
`profile-layers.py`, and the six `fetch-fcc-bdc-step*.py`.

## For the owner

- **Opportunity zones.** The layer lists every designated tract in the country,
  so a county it leaves out has none: the same fact as the contamination
  counts, which now read as 0. The script decided the other way on purpose
  ("absence must stay absence"), so the block keeps that. Changing `no_data`
  to `zero` in the script is the whole of the change.
- **Disaster declarations.** The same shape and a weaker case: a county that
  was only ever covered by a statewide declaration is absent too.

## Looks wrong

`fetch-padus-county-stats.py` keeps only the 50 states and DC, on the stated
ground that the county outlines hold nothing else. They now hold Puerto Rico's
78 municipios, and the script writes a row for every outline, so those 78 would
be written as 0% protected when the source rows for them were set aside. The
fix is to blank them as the script blanks Connecticut. Not changed here: it is
the script's data and not its manifest. Whether the file in the bucket has the
78 rows was not checked.
