#!/usr/bin/env python3
"""Stage the AEI Housing Center's State Housing Supply Legislative Tracker
as a STATE layer — INTERNAL-ONLY WITH CLEAR ATTRIBUTION (Nick, 2026-12-08).

Source: https://aeihousingcenter.org/static/policy-tracker/ — a Vite
single-page app. The page states "Updated October 22, 2026" and credits
Ed Pinto, Arthur Gailes and Amanda Dial, "Source: AEI Housing Center". No
licence is stated by the publisher, so this copy is held internal to the
library with attribution; it is not republished or redistributed (see
meta.json's lineage.licence).

## Where the data actually lives

The tracker's bill table is not in the page HTML — it is embedded as a JS
array literal inside the page's JS bundle, referenced from the HTML as
`./assets/index-<hash>.js` (the hash changes on every AEI rebuild, so this
script reads it from the HTML rather than hardcoding it; at the time this
script was written it was `index-DiBnHkZf.js`, 706 KB).

Inside that bundle the array is passed as a STRING to `JSON.parse(...)`
inside a JS template literal:

    Xe=JSON.parse(`[{"state":"Alabama","state_abbr":"AL",...}]`)

so the literal `[{"state":"Alabama"` is a reliable text anchor, but
`json.loads` on the slice fails partway with "Expecting ',' delimiter".
The cause: wherever the ORIGINAL JSON had an escaped literal quote inside
prose (`\"`, valid JSON for an embedded `"` character), AEI's build step
re-escaped the backslash when writing the JS source, turning it into
`\\"` (an escaped backslash, i.e. one literal `\`, immediately followed by
an UNescaped `"`). That is valid JSON on its own terms — it just means
"the string ends here, with a trailing backslash" — which is not what was
meant, and is exactly why `json.raw_decode` stops there rather than
raising immediately: it successfully parses a string, then chokes on the
prose that follows expecting a delimiter. This is the "JS-only escape"
the brief warned about. It appears 222 times across the 328 records
(always this one shape — checked by scanning every backslash in the
sliced array text) and the fix is exactly as narrow as the bug: collapse
`\\"` back to `\"` before handing the text to `json.loads`.

The BUNDLE ALSO contains a second, smaller, differently-shaped array that
also opens `{"state":"..."` (a chart-support dataset keyed by
`bill_display`/`cut_pct`/`tier`) — a bare `{"state":"` search over-matches
(706 hits, not 328). The anchor used here is therefore the longer,
column-specific prefix `{"state":"...","state_abbr":"...","bill_number":`,
which matches exactly the 328 bill-table records and nothing else.

Falls back to a per-record, then per-field, regex extraction for any
record `json.loads` still can't parse after the fix (none needed it on
the 2026-10-22 snapshot, but a future AEI rebuild could introduce a
different escape bug, and a single bad record should not sink the other
327).

## What gets written

One row per STATE with a tracked bill (44 of 50 — Alaska, Arkansas,
Montana, Nevada, North Dakota and Texas have none and are simply absent;
absence means no tracked bill, not zero bills) to
library-staging/wave3/library/datasets/housing-supply-legislation-aei-state/:
housing-supply-legislation-2026.csv (state rollup) and bills.csv (the full
328-row bill table). Nothing is pushed, committed or deployed here.
"""
import csv
import json
import os
import re
import time
import urllib.request

# --- portable roots (2026-12-21) -------------------------------------------
# These scripts used to hardcode one laptop's paths. REPO_ROOT is the checkout
# this file sits in; STAGING_ROOT is the scratch workspace beside it, where
# source downloads are cached and dataset trees are staged before a push.
# Override either with BLO_REPO / BLO_STAGING when the layout differs.
_HERE = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.environ.get("BLO_REPO") or os.path.dirname(_HERE)
STAGING_ROOT = os.environ.get("BLO_STAGING") or os.path.join(
    os.path.dirname(os.path.dirname(REPO_ROOT)), "library-staging"
)
# ---------------------------------------------------------------------------


UA = {"User-Agent": "BLO-National-Map/1.0 (library ingest)"}
TRACKER_URL = "https://aeihousingcenter.org/static/policy-tracker/"
HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, "aei")
DEST = f"{STAGING_ROOT}/wave3/library/datasets/housing-supply-legislation-aei-state"
UPDATED = "2026-10-22"  # "Updated October 22, 2026", stated on the tracker page
FETCHED = "2026-12-08"

# PENDING on the state rollup = every bill not yet enacted or failed.
PENDING_STATUSES = {"Pending", "Passed One Chamber", "Not Yet Introduced"}
EXPECTED_STATUS_COUNTS = {
    "Enacted": 92, "Failed": 190, "Pending": 40, "Passed One Chamber": 4, "Not Yet Introduced": 2,
}


def get(url, tries=4, binary=False):
    for n in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                body = r.read()
                return body if binary else body.decode("utf-8")
        except Exception:
            if n == tries - 1: raise
            time.sleep(2 ** n)


def fetch_html_and_bundle():
    os.makedirs(CACHE, exist_ok=True)
    html_path = os.path.join(CACHE, "policy-tracker.html")
    try:
        html = get(TRACKER_URL)
        open(html_path, "w", encoding="utf-8").write(html)
        print("fetched live tracker HTML")
    except Exception as e:
        if not os.path.exists(html_path):
            raise
        print(f"live HTML fetch failed ({e}); using cached {html_path}")
        html = open(html_path, encoding="utf-8").read()

    m = re.search(r'\./?(assets/index-[A-Za-z0-9_-]+\.js)', html)
    if not m:
        raise RuntimeError("could not find the bundle script tag (assets/index-<hash>.js) in the tracker HTML")
    bundle_name = os.path.basename(m.group(1))
    bundle_path = os.path.join(CACHE, bundle_name)
    bundle_url = TRACKER_URL + m.group(1)
    try:
        bundle_bytes = get(bundle_url, binary=True)
        open(bundle_path, "wb").write(bundle_bytes)
        print(f"fetched live bundle {bundle_name} ({len(bundle_bytes):,} bytes)")
    except Exception as e:
        if not os.path.exists(bundle_path):
            cached = os.path.join(CACHE, "aei-bundle.js")  # the cached-copy filename handed to this script
            if os.path.exists(cached):
                bundle_path = cached
                print(f"live bundle fetch failed ({e}); using cached {cached}")
            else:
                raise
        else:
            print(f"live bundle fetch failed ({e}); using previously cached {bundle_path}")
    return open(bundle_path, encoding="utf-8").read(), bundle_name


RECORD_START = re.compile(r'\{"state":"[^"]*","state_abbr":"[^"]*","bill_number":')
# The one escape bug this bundle carries, applied record-by-record and (as a
# belt-and-suspenders second pass) over the whole array text: an escaped
# backslash immediately followed by an unescaped quote, which should have
# been a single escaped quote (a literal `"` embedded in prose).
_DOUBLE_BACKSLASH_QUOTE = "\\" * 2 + '"'
_SINGLE_BACKSLASH_QUOTE = "\\" + '"'


def defuse(text):
    return text.replace(_DOUBLE_BACKSLASH_QUOTE, _SINGLE_BACKSLASH_QUOTE)


def extract_field_fallback(record_text, field, kind):
    """Pull one field out of a record's raw text by regex, tolerant of the
    one known escaping defect. Used only when json.loads fails on a record
    even after `defuse`."""
    if kind == "str":
        mo = re.search(rf'"{field}":"((?:[^"\\]|\\.)*)"', defuse(record_text))
        if not mo:
            return None
        return (
            mo.group(1)
            .replace('\\"', '"')
            .replace("\\\\", "\\")
            .replace("\\n", " ")
            .replace("\\t", " ")
        )
    if kind == "num_or_null":
        mo = re.search(rf'"{field}":(null|-?\d+(?:\.\d+)?)', record_text)
        if not mo:
            return None
        return None if mo.group(1) == "null" else float(mo.group(1))
    if kind == "bool":
        mo = re.search(rf'"{field}":(true|false)', record_text)
        return mo and mo.group(1) == "true"
    raise ValueError(kind)


def parse_record(record_text):
    fixed = defuse(record_text)
    try:
        return json.loads(fixed)
    except json.JSONDecodeError as e:
        print(f"  record did not parse as JSON even after the escape fix ({e}); falling back to field regexes")
        return {
            "state": extract_field_fallback(record_text, "state", "str"),
            "state_abbr": extract_field_fallback(record_text, "state_abbr", "str"),
            "bill_number": extract_field_fallback(record_text, "bill_number", "str"),
            "twin_bill_number": extract_field_fallback(record_text, "twin_bill_number", "str"),
            "playbook_alignment": extract_field_fallback(record_text, "playbook_alignment", "str"),
            "proj_annual_extra_homes": extract_field_fallback(record_text, "proj_annual_extra_homes", "num_or_null"),
            "bill_summary": extract_field_fallback(record_text, "bill_summary", "str"),
            "bill_link": extract_field_fallback(record_text, "bill_link", "str"),
            "bill_status": extract_field_fallback(record_text, "bill_status", "str"),
            "bill_passed": extract_field_fallback(record_text, "bill_passed", "bool"),
        }


def extract_bill_records(bundle_text):
    starts = [m.start() for m in RECORD_START.finditer(bundle_text)]
    if not starts:
        raise RuntimeError('no bill records found (the "{"state":"...","state_abbr":"...","bill_number":" anchor matched nothing)')
    # The array literal opens one character before the first record.
    array_open = starts[0] - 1
    if bundle_text[array_open] != "[":
        raise RuntimeError(f"expected '[' immediately before the first record, found {bundle_text[array_open]!r}")
    # The array (and the JS template literal it is parsed from) closes right
    # after the last record: "...}]`)" — anchor on that rather than counting
    # braces, since brace-counting through the same corrupted escapes that
    # break json.loads would be just as unreliable.
    close = bundle_text.find("}]`", starts[-1])
    if close == -1:
        raise RuntimeError("could not find the closing \"}]`\" after the last record")
    array_end = close + 1  # index of ']'

    whole = bundle_text[array_open:array_end + 1]
    try:
        records = json.loads(defuse(whole))
        print(f"parsed the whole array in one pass after the escape fix: {len(records)} records")
        return records
    except json.JSONDecodeError as e:
        print(f"whole-array parse failed even after the escape fix ({e}); falling back to per-record slicing")

    records = []
    bounds = starts + [array_end]  # record i spans bounds[i]..bounds[i+1]
    for i in range(len(starts)):
        text = bundle_text[bounds[i]:bounds[i + 1]].rstrip()
        if text.endswith(","):
            text = text[:-1]
        if text.endswith("]"):
            text = text[:-1]
        records.append(parse_record(text))
    return records


def to_num(v):
    if v is None:
        return None
    return v  # already a JSON number


def main():
    bundle_text, bundle_name = fetch_html_and_bundle()
    records = extract_bill_records(bundle_text)
    print(f"total bill records: {len(records)}")
    if len(records) != 328:
        print(f"NOTE: expected 328 records for the 2026-10-22 snapshot this script documents, got {len(records)} — "
              "the tracker may have been updated since; re-check UPDATED and the counts below before relying on this run.")

    states = sorted({r["state"] for r in records})
    print(f"states with a tracked bill: {len(states)}")

    status_counts = {}
    for r in records:
        status_counts[r["bill_status"]] = status_counts.get(r["bill_status"], 0) + 1
    print("bill_status counts:", status_counts)
    for status, expected in EXPECTED_STATUS_COUNTS.items():
        got = status_counts.get(status, 0)
        if got != expected:
            print(f"NOTE: bill_status {status!r} expected {expected}, got {got}")

    # --- bills.csv: the full bill table -----------------------------------
    bill_rows = []
    for r in records:
        summary = (r.get("bill_summary") or "").strip()[:500]
        proj = to_num(r.get("proj_annual_extra_homes"))
        bill_rows.append({
            "state": r["state"],
            "state_abbr": r["state_abbr"],
            "bill_number": r["bill_number"] or "",
            "twin_bill_number": r.get("twin_bill_number") or "",
            "playbook_alignment": r.get("playbook_alignment") or "",
            "bill_status": r.get("bill_status") or "",
            "proj_annual_extra_homes": "" if proj is None else proj,
            "bill_link": r.get("bill_link") or "",
            "bill_summary": summary,
        })
    bill_rows.sort(key=lambda r: (r["state"], r["bill_number"]))

    # --- housing-supply-legislation-2026.csv: one row per state -----------
    by_state = {}
    for r in records:
        by_state.setdefault(r["state"], []).append(r)

    state_rows = []
    for state in states:
        recs = by_state[state]
        abbr = recs[0]["state_abbr"]
        bills_tracked = len(recs)
        enacted_recs = [r for r in recs if r["bill_status"] == "Enacted"]
        pending = sum(1 for r in recs if r["bill_status"] in PENDING_STATUSES)
        failed = sum(1 for r in recs if r["bill_status"] == "Failed")
        enacted_aligned = sum(1 for r in enacted_recs if (r.get("playbook_alignment") or "").startswith("Option"))
        enacted_kiss = sum(1 for r in enacted_recs if r.get("playbook_alignment") == "KISS")
        enacted_proj = [to_num(r.get("proj_annual_extra_homes")) for r in enacted_recs]
        enacted_proj = [v for v in enacted_proj if v is not None]
        all_proj = [v for v in (to_num(r.get("proj_annual_extra_homes")) for r in recs) if v is not None]
        state_rows.append({
            "state": abbr,
            "state_name": state,
            "bills_tracked": bills_tracked,
            "enacted": len(enacted_recs),
            "pending": pending,
            "failed": failed,
            "enacted_aligned": enacted_aligned,
            "enacted_kiss": enacted_kiss,
            "projected_extra_homes_per_year": sum(enacted_proj) if enacted_proj else "",
            "projected_extra_homes_all_bills": sum(all_proj) if all_proj else "",
            "updated": UPDATED,
        })
        assert enacted_aligned + enacted_kiss <= len(enacted_recs), state  # sanity: no double counting

    state_rows.sort(key=lambda r: r["state_name"])
    top5 = sorted(
        [r for r in state_rows if r["projected_extra_homes_per_year"] != ""],
        key=lambda r: -r["projected_extra_homes_per_year"],
    )[:5]
    print("top 5 states by projected_extra_homes_per_year:")
    for r in top5:
        print(f"  {r['state_name']} ({r['state']}): {r['projected_extra_homes_per_year']:,} "
              f"(enacted {r['enacted']}, enacted_aligned {r['enacted_aligned']}, enacted_kiss {r['enacted_kiss']})")

    missing_states = sorted({
        "Alabama", "Alaska", "Arizona", "Arkansas", "California", "Colorado", "Connecticut", "Delaware", "Florida",
        "Georgia", "Hawaii", "Idaho", "Illinois", "Indiana", "Iowa", "Kansas", "Kentucky", "Louisiana", "Maine",
        "Maryland", "Massachusetts", "Michigan", "Minnesota", "Mississippi", "Missouri", "Montana", "Nebraska",
        "Nevada", "New Hampshire", "New Jersey", "New Mexico", "New York", "North Carolina", "North Dakota", "Ohio",
        "Oklahoma", "Oregon", "Pennsylvania", "Rhode Island", "South Carolina", "South Dakota", "Tennessee", "Texas",
        "Utah", "Vermont", "Virginia", "Washington", "West Virginia", "Wisconsin", "Wyoming",
    } - set(states))
    print(f"states with no tracked bill (absent from the file): {missing_states}")

    os.makedirs(DEST, exist_ok=True)
    STATE_CSV = "housing-supply-legislation-2026.csv"
    with open(os.path.join(DEST, STATE_CSV), "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=[
            "state", "state_name", "bills_tracked", "enacted", "pending", "failed", "enacted_aligned",
            "enacted_kiss", "projected_extra_homes_per_year", "projected_extra_homes_all_bills", "updated",
        ])
        w.writeheader()
        w.writerows(state_rows)

    BILLS_CSV = "bills.csv"
    with open(os.path.join(DEST, BILLS_CSV), "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=[
            "state", "state_abbr", "bill_number", "twin_bill_number", "playbook_alignment", "bill_status",
            "proj_annual_extra_homes", "bill_link", "bill_summary",
        ])
        w.writeheader()
        w.writerows(bill_rows)

    meta = {
        "title": "State housing supply legislation (AEI Housing Center tracker, 2026)",
        "source": "AEI Housing Center, State Housing Supply Legislative Tracker, updated 2026-10-22",
        "organization": "aei",
        "category": "housing",
        "status": "published",
        "coverage": {"scope": "national"},
        "dates": {"covers": "2023/2026", "published": UPDATED, "fetched": FETCHED},
        "tags": ["housing", "zoning", "legislation", "supply", "state-policy", "site-selection"],
        "meta": {
            "description": (
                "The AEI Housing Center's bill-by-bill tracker of state housing-supply legislation, scored "
                "against its own \"playbook\" of three reform options (Option #1: by-right duplex/triplex "
                "conversion and similar; Option #2: statewide minimum density/zoning reform; Option #3: "
                "parking and other cost-reduction mandates) plus a \"KISS\" category for simpler, "
                "narrower bills AEI still credits as supply-positive. 328 bills across 44 states, tracked "
                "since 2023: 92 enacted, 190 failed, 46 still pending or partially through a chamber. "
                "AEI Housing Center, State Housing Supply Legislative Tracker (Pinto, Gailes and Dial), "
                "updated October 22, 2026. Held internally with attribution; not for redistribution."
            ),
            "whatItAnswers": (
                "Which states have passed laws that let more homes be built, and how many homes AEI "
                "projects from them."
            ),
        },
        "lineage": {
            "from": TRACKER_URL,
            "script": "library-staging/download/fetch-aei-housing-legislation-state.py",
            "cleaning": (
                f"The bill table is not in the tracker's HTML — it is a 328-element JSON array embedded as a "
                f"string inside a `JSON.parse(...)` template literal in the page's JS bundle ({bundle_name} as "
                "of this fetch; the hash changes on every AEI rebuild, so the script reads it from the HTML "
                "rather than hardcoding it). Standard JSON parsing fails partway: wherever the original data had "
                "an escaped quote inside prose (valid JSON, one backslash), AEI's build re-escaped the backslash "
                "when writing it into the bundle, leaving two backslashes before a bare quote — valid JSON on "
                "its own (a string ending in a literal backslash) but not what was meant, so the parser stops "
                "there rather than erroring outright. Fixed by collapsing that doubled backslash back to one "
                "before parsing (222 occurrences in the 2026-10-22 snapshot), with a per-record then per-field "
                "regex fallback for any record that still fails to parse. 50 states rolled up to 44 rows: one "
                "per state with at least one tracked bill. Per state: bills_tracked counts every tracked bill "
                "(a House/Senate twin pair counts as two rows, matching how AEI tracks them); pending = AEI's "
                "Pending + Passed One Chamber + Not Yet Introduced; enacted_aligned = enacted bills whose "
                "playbook_alignment starts \"Option\" (one record spells a two-option combination \"Options #1 "
                "& 3\" rather than \"Options #1-3\" — treated the same way, since both start \"Option\"); "
                "enacted_kiss = enacted bills with playbook_alignment exactly \"KISS\"; "
                "projected_extra_homes_per_year sums AEI's proj_annual_extra_homes over ENACTED bills only, "
                "left blank (never zero) when every enacted bill in that state has a null projection; "
                "projected_extra_homes_all_bills sums it over every tracked bill, for context, with the same "
                "blank-not-zero rule."
            ),
            "licence": (
                "No licence stated by the publisher. Held internal-only with attribution to the AEI Housing "
                "Center; do not redistribute or publish outside the library (Nick, 2026-12-08)."
            ),
            "knownGaps": (
                "Six states carry no tracked bill and are absent from the file, not zero: Alaska, Arkansas, "
                "Montana, Nevada, North Dakota, Texas. The homes-per-year figures are AEI's own projection model "
                "(method not published in the tracker itself), not a count of homes actually built. The tracker "
                "covers bills AEI judged relevant to its housing-supply playbook, not every housing bill "
                "introduced in each state, so bills_tracked undercounts total housing legislative activity."
            ),
        },
        "layer": {
            "geometry": "state",
            "file": STATE_CSV,
            "stateKey": "state",
            "popupFields": [
                "projected_extra_homes_per_year", "enacted", "enacted_aligned", "enacted_kiss",
                "bills_tracked", "pending", "failed", "projected_extra_homes_all_bills", "updated",
            ],
            "color": "#2f6b4f",
            "name": "Projected homes from enacted supply laws (AEI)",
            "description": (
                "AEI Housing Center's estimate of extra homes per year from state supply laws enacted since "
                "2023, from its State Housing Supply Legislative Tracker (Pinto, Gailes and Dial), updated "
                "October 22, 2026. Held internally with attribution; not for redistribution."
            ),
            "source": "AEI Housing Center, State Housing Supply Legislative Tracker, updated 2026-10-22",
            "year": 2026,
            # NOT included, deliberately: valueKey/dataType/unit/direction/range and a `measures` block.
            # parseLayerBlock only reads those for geometry:"county" — a state layer has no per-state
            # geometry of its own (the client dissolves outlines from county polygons and this server never
            # draws a choropleth from a state value), and parseMeasures explicitly rejects a non-county base
            # block. The numbers this layer is about are instead the first entries in popupFields, which is
            # what a state layer's popup is for. See the script's docstring / the task report for the full
            # reasoning and the alternative this rules out.
        },
        "rows": {
            "titleColumn": "state_name",
            "searchColumns": ["state_name", "state"],
            "keyColumn": "state",
        },
    }
    json.dump(meta, open(os.path.join(DEST, "meta.json"), "w"), indent=2, ensure_ascii=False)
    print("staged:", DEST)


if __name__ == "__main__":
    main()
