# Import scripts

One Python script per source, the thing that actually made each held dataset:
what was downloaded, what was filtered, how suppression and blanks were
treated, what was checked against the publisher's own figures. A dataset's
`lineage.script` names the file here.

These lived in `library-staging/download/` on one laptop until 2026-12-21,
which meant the fullest record of our method was the one part of the project
that could not be checked out. Manifests written before that date say
`library-staging/download/<name>.py`; the file is now `library-imports/<name>.py`
in this repo and nothing else about it changed.

## Running one

```bash
python3 library-imports/fetch-hospitals.py        # Python 3.11
```

Each script resolves two roots and prints what it did:

| Root | Default | Override |
|---|---|---|
| `REPO_ROOT` | the checkout this file is in | `BLO_REPO` |
| `STAGING_ROOT` | `../library-staging` beside the checkout | `BLO_STAGING` |

`STAGING_ROOT` holds two things: a per-source download cache (so a re-run
costs the publisher nothing) and the dataset tree the script writes, which
`npm run library -- status` then `push` sends to the bucket. Neither is in
git; both are rebuildable by running the script again.

Scripts that need a key read it from `server/.env` at run time and never
print it: `CENSUS_API_KEY` (ACS, building permits), `FCC_API_KEY` with
`FCC_USERNAME` (broadband). The rest are open data.

## House rules these follow

A browser-like User-Agent naming a contact, a pause between requests, a
cache on disk, exponential backoff, and blank-is-not-zero: a suppressed or
unmeasured cell is written blank, a counted zero is written `0`. See
`docs/DATA-AND-DEPLOY.md` §5 before writing a new one.

Say what a gap means in the manifest too, where one reason covers the column:
`missing: { zero, absent, note }` on the layer block and on each measure. Use
`absent: "zero"` only for a file that lists the counties with something to
count and looked at all the others, and state the `coverage` it looked at. The
evidence goes in a comment beside it. What each script does today is in
`specs/missing-values-import-scripts-2026-12-28.md`.
