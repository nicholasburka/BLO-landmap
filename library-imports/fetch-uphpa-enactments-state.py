#!/usr/bin/env python3
"""Stage "heirs' property act by state" — which states have enacted the Uniform
Partition of Heirs Property Act — as a SHADED STATE layer (Nick, 2026-12-08).

Source: the Uniform Law Commission's act page,
https://www.uniformlaws.org/committees/community-home?CommunityKey=50724584-e808-4255-bc5d-8ea4e588371d
read 2026-12-08.

## Why this table is EMBEDDED and not parsed

The brief asked for the ULC's enactment list to be parsed from the act page if
it could be. It cannot. The page's HTML (cached by this script under
`library-staging/download/uphpa/ulc-uphpa-community-home.html`, 103 KB) carries
no state, no year and no citation — not even the act's own description. What it
carries is two third-party embeds:

    <iframe title="Enactment Map"
            src="https://app.powerbi.com/view?r=eyJrIjoiNGU4Nzk4MmIt..."></iframe>
    <iframe src="https://www.quorum.us/spreadsheet/external/uQaehaJZeYbwLXPjxqoK/"></iframe>

The first is a Power BI report — the enactment map itself, whose rows live
behind a `querydata` API that needs a resource key and the report's internal
model names. The second is Quorum's legislative bill tracker, and it is a
React app: its HTML (also cached, `quorum-spreadsheet.html`, 11 KB) is a
`<div id="public-spreadsheet">` and a bundle, with no bill, state or year in
it, and it tracks the CURRENT session's introduced bills rather than the
historical enactment list anyway.

So this script does what the brief said to do in that case: the enactment
table is **hand-transcribed into `ENACTMENTS` below**, each row carrying its
own `source_url`, and `lineage.cleaning` in the written manifest says so in
those words. Nothing here is scraped from the ULC page; the ULC page is the
reason the list has the shape it has, and the per-state facts were verified
against the sources named on each row.

## What was read, and when (all 2026-12-08)

  * ULC act page (above) — establishes the act, its 2010 approval, and that
    the enactment list is a Power BI embed. Cached.
  * Wikipedia, "Heir property" — carries a transcribed ULC enactment table
    (state, status, year, bill number, bill title), cited to the ULC page,
    current to 2024. Cached as `wikipedia-heir-property.html`. This is the
    backbone of the pre-2024 rows.
  * USDA farmers.gov, Heirs' Property Relending Program — the federal
    cross-check. HPRP gives first preference to intermediary lenders in states
    that have adopted UPHPA, and the programme's FAQ names them; the
    programme's main page only links the reader back to the ULC. Both cached,
    as `farmersgov-hprp-faq.html` (the list) and
    `farmersgov-hprp-relending.html`. The list is a SUBSET and unevenly
    maintained (see `CROSSCHECK_USDA` below) — recorded because a federal
    programme's own list of adopting states is worth having, not because it is
    complete.
  * Wikipedia, "Partition (law)" — a second, later transcription of the ULC
    status ("as of July 2025, 26 states and the Virgin Islands"), used only to
    check the running total against the enumerated table. Cached.
  * Per-state verification: each row's `source_url` is the official
    legislature or official state-code page that the year, the bill number and
    the citation were read from (a commercial code mirror where the official
    site could not be read — those rows say so in `notes`).

americanbar.org's "Uniform Laws Update" articles (the ABA RPTE series that
tracks ULC enactments year by year) refuse automated fetches with HTTP 403,
with and without a browser user-agent. They were not read.

## What gets written

To library-staging/wave5/library/datasets/heirs-property-act-state/:
`uphpa-enactments-2026.csv` (one row per state, 50 + DC + the US Virgin
Islands, which the ULC list includes) and `meta.json`. Deterministic: the same
inputs give byte-identical outputs, and the only network call is the optional
re-fetch of the cached ULC page, which nothing downstream reads.

Nothing is pushed, committed or deployed here.
"""
import csv
import json
import os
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
ULC_URL = (
    "https://www.uniformlaws.org/committees/community-home"
    "?CommunityKey=50724584-e808-4255-bc5d-8ea4e588371d"
)
WIKIPEDIA_URL = "https://en.wikipedia.org/wiki/Heir_property"
USDA_HPRP_URL = "https://www.farmers.gov/working-with-us/heirs-property-eligibility/relending"
HERE = os.path.dirname(os.path.abspath(__file__))
CACHE = os.path.join(HERE, "uphpa")
DEST = f"{STAGING_ROOT}/wave5/library/datasets/heirs-property-act-state"
CSV_NAME = "uphpa-enactments-2026.csv"
READ_ON = "2026-12-08"   # every source above was read on this date
FETCHED = "2026-12-08"
AS_OF_YEAR = 2026        # years_in_force is measured from here

# The act itself, for the manifest's prose.
ACT_APPROVED = 2010

# --- The enactment table, hand-transcribed (see the docstring) --------------
#
# One entry per ENACTING jurisdiction. Every other state is written out as a
# true zero by `main()`. Fields:
#   year      the year the governor (or Congress, for DC) made it law
#   effective the date the act took effect, YYYY-MM-DD, or "" when no official
#             source states one — blank, never a guess
#   bill      the bill number as the legislature wrote it
#   citation  the codified citation
#   version   "uniform"  — the ULC act, substantially as drafted
#             "modified" — materially changed scope (see notes)
#             "partial"  — only some of the act's provisions
#   notes     what a careful reader needs
#   url       the official page the year, bill and citation were read from
ENACTMENTS = {
    "NV": dict(
        year=2011, effective="2011-10-01", bill="AB 244",
        citation="Nev. Rev. Stat. §§ 39.600 to 39.705", version="uniform",
        notes="The first state to enact it. Folded into Nevada's existing partition chapter (NRS "
              "39) rather than given a chapter of its own, and the uniform act's service-by-posting "
              "section has no clear Nevada counterpart.",
        url="https://www.leg.state.nv.us/nrs/nrs-039.html",
    ),
    "GA": dict(
        year=2012, effective="2013-01-01", bill="HB 744 (Act 585)",
        citation="Ga. Code Ann. §§ 44-6-180 to 44-6-189.1", version="uniform",
        notes="Enacted as a subpart inside Georgia's existing partition framework, with a "
              "conforming amendment to the evidence code (§ 24-7-706). Secondary commentary often "
              "says Georgia broadened the act beyond heirs property; a read of the enacted "
              "§ 44-6-181 does not bear that out — it still reaches only property a court has "
              "determined to be heirs property.",
        url="https://www.legis.ga.gov/legislation/en-US/Display/20112012/HB/744",
    ),
    "MT": dict(
        year=2013, effective="2013-10-01", bill="SB 207 (ch. 263, Laws of 2013)",
        citation="Mont. Code Ann. §§ 70-29-401 to 70-29-420", version="uniform",
        notes="Codified as part 4 of Montana's existing partition chapter. Several section numbers "
              "inside the range read \"Reserved\", which is a Montana codification convention and "
              "not missing substance.",
        url="https://mca.legmt.gov/bills/mca/title_0700/chapter_0290/part_0040/sections_index.html",
    ),
    "AL": dict(
        year=2014, effective="", bill="SB 162 (Act 2014-299)",
        citation="Ala. Code §§ 35-6A-1 to 35-6A-14", version="uniform",
        notes="Official short title \"Alabama Uniform Partition of Heirs Property Act\", and unlike "
              "its neighbours Alabama gave it a freestanding chapter (title 35, chapter 6A). The "
              "weakest-sourced of the mainland rows: the Legislature's own site (alaleg.gov, "
              "migrated from alison.legislature.state.al.us) returned soft 404s on every historical "
              "bill and code path tried, and Justia refuses automated fetches, so the section range "
              "was read from a commercial mirror. Two independent secondary summaries give an "
              "effective date of 1 January 2015; with no primary source for it the effective_date "
              "cell is left blank and years_in_force counts from 2014 instead, which overstates it "
              "by a year if those summaries are right.",
        url="https://law.onecle.com/alabama/title-35/chapter-6a/index.html",
    ),
    "AR": dict(
        year=2015, effective="2016-01-01", bill="HB 1245 (Act 107 of 2015)",
        citation="Ark. Code Ann. §§ 18-60-1001 to 18-60-1014", version="uniform",
        notes="A new subchapter 10 inside the existing partition chapter; Arkansas's general "
              "partition law stays in subchapter 4. Bill number, act number and signing were "
              "confirmed on the Legislature's own site, but the official act PDF would not render, "
              "so the section range was corroborated from a commercial mirror.",
        url="https://www.arkleg.state.ar.us/Bills/Detail?id=HB1245&ddBienniumSession=2015%2F2015R",
    ),
    "CT": dict(
        year=2015, effective="2015-10-01", bill="SB 900 (Public Act 15-234)",
        citation="Conn. Gen. Stat. §§ 52-503f to 52-503r", version="uniform",
        notes="Thirteen wholly new sections placed inside Connecticut's existing chapter 919 rather "
              "than in a new chapter, which is why sources disagree about whether Connecticut "
              "\"amended\" its partition law or \"adopted\" the act. It uses Connecticut's existing "
              "\"committee\" terminology for appraisers, and the same bill also deals with the "
              "unrelated subject of estates given in fee tail. cga.ct.gov returned TLS errors on "
              "every attempt, so the text was read from search-cached official pages and a "
              "commercial mirror.",
        url="https://www.cga.ct.gov/2015/act/pa/2015PA-00234-R00SB-00900-PA.htm",
    ),
    "HI": dict(
        year=2016, effective="2017-01-01",
        bill="SB 2408 (Act 260, Session Laws of Hawaii 2016)",
        citation="Haw. Rev. Stat. §§ 668A-1 to 668A-14", version="uniform",
        notes="The most confidently verified row in the file: the full session-law text was read "
              "directly and is near-verbatim ULC. A new freestanding chapter 668A that supplements "
              "the existing partition chapter 668 and supersedes its inconsistent parts, with one "
              "conforming amendment to § 668-1.",
        url="https://data.capitol.hawaii.gov/sessions/sessionlaws/Years/SLH2016/SLH2016_Act260.pdf",
    ),
    "SC": dict(
        year=2016, effective="2017-01-01", bill="HB 3325 (Act 153 of 2016)",
        citation="S.C. Code Ann. §§ 15-61-310 to 15-61-420", version="uniform",
        notes="The official short title is the \"Clementa C. Pinckney Uniform Partition of Heirs' "
              "Property Act\", for the state senator murdered in the 2015 Charleston church "
              "shooting — worth knowing, because a search on the generic title misses South "
              "Carolina. Added as article 3 of the existing partition chapter, with the general "
              "partition law left in article 1.",
        url="https://www.scstatehouse.gov/sess121_2015-2016/bills/3325.htm",
    ),
    "NM": dict(
        year=2017, effective="2018-01-01", bill="HB 181 (ch. 41, Laws of 2017)",
        citation="N.M. Stat. Ann. §§ 42-5A-1 to 42-5A-13", version="uniform",
        notes="New Mexico's title omits the apostrophe (\"Heirs\", not \"Heirs'\"). The same bill "
              "amended several Probate Code sections, and those conforming amendments took effect "
              "on 1 July 2017 — a date widely misreported as the act's own. The act itself took "
              "effect on 1 January 2018. The official compiler (nmonesource.com) refuses automated "
              "fetches, so the section range was corroborated from a commercial mirror.",
        url="https://www.nmlegis.gov/Sessions/17%20Regular/bills/house/HB0181.HTML",
    ),
    "TX": dict(
        year=2017, effective="2017-09-01", bill="SB 499",
        citation="Tex. Prop. Code ch. 23A (§§ 23A.001 to 23A.013)", version="uniform",
        notes="Texas keeps the apostrophe: \"Uniform Partition of Heirs' Property Act\". It "
              "supplements rather than replaces the general partition chapter (Property Code "
              "ch. 23) and the rules of civil procedure.",
        url="https://statutes.capitol.texas.gov/Docs/PR/htm/PR.23A.htm",
    ),
    "IA": dict(
        year=2018, effective="2018-07-01", bill="SF 2175 (ch. 1108, 2018 Iowa Acts)",
        citation="Iowa Code ch. 651, subch. III (§§ 651.27 to 651.32)", version="modified",
        notes="The one row where \"modified\" means weaker rather than broader. Iowa enacted no "
              "freestanding act: it folded a condensed six-section version into its general "
              "partition chapter, no heading anywhere uses the act's name, and — the material "
              "change — the heirs-property procedures are triggered only where a cotenant requests "
              "partition IN KIND, whereas the uniform act (and Texas, and New Mexico) applies them "
              "once a court finds the land is heirs property, whichever remedy was asked for. Could "
              "as fairly be called \"partial\". The signing details rest on a secondary source "
              "(Iowa State's Center for Agricultural Law and Taxation) rather than a primary fetch.",
        url="https://www.legis.iowa.gov/docs/code/2019/651.html",
    ),
    "IL": dict(
        year=2019, effective="2019-08-23", bill="HB 3677 (Public Act 101-0520)",
        citation="755 Ill. Comp. Stat. 75/1 to 75/12", version="uniform",
        notes="A freestanding new act placed in chapter 755 (\"Estates\") rather than inside the "
              "Code of Civil Procedure's general Partition Act, which it cross-references for the "
              "underlying action. ilga.gov returned TLS errors on its bill-status and ILCS pages, "
              "so the effective date and the upper section bound rest on search-cached official "
              "text and a commercial mirror; the public-act PDF linked here does resolve.",
        url="https://www.ilga.gov/documents/legislation/publicacts/101/PDF/101-0520.pdf",
    ),
    "MO": dict(
        year=2019, effective="2019-08-28", bill="SB 83",
        citation="Mo. Rev. Stat. §§ 528.700 to 528.750", version="uniform",
        notes="Missouri's official short title is the \"Save the Family Farm Act\" and the words "
              "\"Uniform Partition of Heirs Property Act\" appear nowhere in it, so a search on the "
              "act's name misses Missouri entirely. Enacted inside a wider court-procedure bill, "
              "and read directly from the state revisor — § 528.705 states the effective date "
              "verbatim.",
        url="https://revisor.mo.gov/main/OneSection.aspx?section=528.700&bid=47785",
    ),
    "NY": dict(
        year=2019, effective="2019-12-06", bill="S4865A (ch. 596, Laws of 2019)",
        citation="N.Y. Real Prop. Acts. Law § 993", version="uniform",
        notes="Signed and effective the same day, 6 December 2019. Widely listed as a 2020 "
              "enactment, the ULC-derived tables included; the official Senate law page "
              "(nysenate.gov/legislation/laws/RPA/993, which refuses automated fetches) and the "
              "bill history both give Chapter 596 of 2019. The enacted bill was the \"A\" print, "
              "S4865A, not the plain S4865 that circulates.",
        url="https://nyassembly.gov/leg/?default_fld=&leg_video=&bn=S04865&term=2019&Summary=Y&Actions=Y&Text=Y",
    ),
    "FL": dict(
        year=2020, effective="2020-07-01", bill="CS/CS/SB 580",
        citation="Fla. Stat. §§ 64.201 to 64.214 (ch. 64, part II)", version="uniform",
        notes="The uniform act as drafted, enacted as its own Part II of the partition chapter "
              "and leaving Florida's general partition law (Part I) in place.",
        url="https://www.flsenate.gov/Session/Bill/2020/580",
    ),
    "MS": dict(
        year=2020, effective="2020-07-01", bill="SB 2553",
        citation="Miss. Code Ann. §§ 91-31-1 to 91-31-25", version="uniform",
        notes="Codified as \"Heir Property\", singular, in the trusts-and-estates title, with the "
              "general partition statute (§ 11-21-5) amended to defer to it. The effective date is "
              "from the Legislature's own bill-status record; the signature day itself could not be "
              "pinned and secondary sources disagree. Mississippi publishes no free official code, "
              "so the section range was read from a commercial mirror "
              "(codes.findlaw.com/ms/title-91-trusts-and-estates/ms-code-sect-91-31-1/); a citation "
              "of § 11-21-301 circulates in secondary summaries and is wrong.",
        url="https://billstatus.ls.state.ms.us/documents/2020/html/SB/2500-2599/SB2553SG.htm",
    ),
    "VA": dict(
        year=2020, effective="2020-07-01", bill="HB 1605 (companion SB 553)",
        citation="Va. Code §§ 8.01-81, 8.01-81.1, 8.01-83 to 8.01-83.3", version="modified",
        notes="Virginia wrote the act's appraisal, buyout and sale procedures straight into its "
              "general tenants-in-common partition statute instead of creating a separate "
              "heirs-property article, and repealed § 8.01-82. Checked against the code text: "
              "§§ 8.01-81.1, -83 and -83.1 open on \"every partition action\" with no "
              "heirs-property gate anywhere, so these protections reach ALL partition actions in "
              "Virginia, not only heirs property.",
        url="https://law.lis.virginia.gov/vacode/8.01-81.1/",
    ),
    "CA": dict(
        year=2021, effective="2022-01-01",
        bill="AB 633 (scope later broadened by AB 2245, ch. 82, Statutes of 2022)",
        citation="Cal. Civ. Proc. Code §§ 874.311 to 874.323", version="modified",
        notes="Two bills, and the distinction matters. AB 633 (2021, effective 2022-01-01) enacted "
              "the uniform act as drafted — heirs property only. AB 2245 (2022, effective "
              "2023-01-01) then renamed the chapter the \"Partition of Real Property Act\" and "
              "rewrote § 874.311 to drop the heirs-property limitation, so California law now "
              "applies the act's procedures to any tenancy in common with no binding agreement of "
              "record. version describes the law as it stands; AB 633 alone was uniform. "
              "leginfo.legislature.ca.gov refuses automated fetches, so the text was read from "
              "search-cached official text and a commercial mirror.",
        url="https://leginfo.legislature.ca.gov/faces/billTextClient.xhtml?bill_id=202120220AB633",
    ),
    "MD": dict(
        year=2022, effective="2022-10-01", bill="SB 92 (ch. 402) and HB 777 (ch. 401)",
        citation="Md. Code Ann., Real Prop. §§ 14-701 to 14-713", version="modified",
        notes="Broad from the start, unlike California: § 14-701 defines no \"heirs property\" at "
              "all, and § 14-702(a) reads \"Real property shall be partitioned under this subtitle "
              "unless all of the cotenants agree otherwise in a record\" — every partition action "
              "in Maryland. Both cross-filed companions were separately chaptered rather than one "
              "dying as a duplicate. The official bill caption is the generic \"Real Property - "
              "Partition of Property\"; the short title \"Maryland Uniform Partition of Heirs "
              "Property Act\" is widely cited but could not be confirmed against the chapter text.",
        url="https://mgaleg.maryland.gov/mgawebsite/Legislation/Details/SB0092?ys=2022RS",
    ),
    "UT": dict(
        year=2022, effective="2022-05-04", bill="HB 120 (ch. 304, Laws of Utah 2022)",
        citation="Utah Code §§ 78B-6-1270 to 78B-6-1281 (part 12a)", version="uniform",
        notes="Keeps the ULC's original title, sits beside Utah's general partition part, and its "
              "heirs-property definition tracks the uniform act.",
        url="https://le.utah.gov/~2022/bills/hbillenr/HB0120.htm",
    ),
    "DC": dict(
        year=2023, effective="2023-02-23",
        bill="B24-0156, D.C. Act 24-638, D.C. Law 24-239",
        citation="D.C. Code §§ 16-2931 to 16-2941", version="modified",
        notes="Two dates, both real: the Mayor signed the act in November 2022, and it became D.C. "
              "Law 24-239 and took effect on 2023-02-23 after the congressional review period every "
              "District act must survive. Listed under 2023, the year it became law. Introduced as "
              "the \"Uniform Partition of Heirs Property Act\" and enacted as the \"Partition of "
              "Real Property Act of 2022\"; §§ 16-2931 and 16-2932 define no \"heirs property\" and "
              "reach every partition filed on or after the effective date where the cotenants have "
              "no binding agreement of record.",
        url="https://code.dccouncil.gov/us/dc/council/laws/24-239",
    ),
    "WA": dict(
        year=2023, effective="2023-07-23", bill="SSB 5005 (ch. 6, Laws of 2023)",
        citation="Wash. Rev. Code ch. 7.54 (§§ 7.54.010 to 7.54.900)", version="uniform",
        notes="Short title \"Uniform Partition of Heirs Property Act\" at RCW 7.54.900; RCW "
              "7.54.120 keys it to qualifying heirs property and cross-references the general "
              "partition chapter 7.52. The live RCW pages returned a TLS error, so the text was "
              "read from the official session-law PDF.",
        url="https://lawfilesext.leg.wa.gov/biennium/2023-24/Pdf/Bills/Session%20Laws/Senate/5005-S.SL.pdf",
    ),
    "AZ": dict(
        year=2024, effective="2024-09-14", bill="HB 2521 (2024 Ariz. Sess. Laws ch. 122)",
        citation="Ariz. Rev. Stat. §§ 12-3401 to 12-3412", version="uniform",
        notes="Signed 2024-04-09, effective 91 days after the session adjourned. The uniform act as "
              "drafted: the standard heirs-property definition (no agreement of record, title from a "
              "relative, a fifth of the interests in relatives' hands) with no broadening or "
              "narrowing. The ULC-derived table Wikipedia carries still lists Arizona as only "
              "introduced; the session-law text is the authority.",
        url="https://www.azleg.gov/legtext/56leg/2R/laws/0122.htm",
    ),
    "MI": dict(
        year=2025, effective="2025-04-02", bill="HB 4924 (2024 PA 215)",
        citation="Mich. Comp. Laws §§ 600.3401 to 600.3413", version="uniform",
        notes="Michigan numbers public acts by the two-year legislative term, so the official "
              "caption is \"Public Act 215 of 2024\" although the Governor approved and filed it on "
              "2025-01-17 — which is why sources split between 2024 and 2025. Listed under 2025, "
              "the calendar year it was signed. Added as a new chapter 34 of the Revised Judicature "
              "Act, with a conforming amendment to MCL 600.3304.",
        url="https://legislature.mi.gov/documents/2023-2024/publicact/htm/2024-PA-0215.htm",
    ),
    "NJ": dict(
        year=2025, effective="2025-08-07", bill="S1400 (P.L. 2025, c.88)",
        citation="N.J. Stat. Ann. §§ 2A:56-45 to 2A:56-56", version="uniform",
        notes="Signed 2025-07-08, effective 30 days later, and applies to partition actions filed "
              "on or after that date.",
        url="https://pub.njleg.gov/Bills/2024/PL25/88_.HTM",
    ),
    "RI": dict(
        year=2026, effective="2027-01-01", bill="S2394 (P.L. 2026, ch. 207)",
        citation="R.I. Gen. Laws §§ 34-15.1-1 to 34-15.1-13", version="uniform",
        notes="Signed 2026-06-19 but not in effect until 2027-01-01, so it has been in force for no "
              "years yet and reads 0 years like a state with no act at all — `enacted` and "
              "`year_enacted` are what separate the two cases. USDA's relending FAQ already counts "
              "Rhode Island as a UPHPA state.",
        url="https://webserver.rilegislature.gov/BillText26/SenateText26/S2394.pdf",
    ),
    "VI": dict(
        year=2019, effective="", bill="Bill No. 32-0327",
        citation="28 V.I.C. §§ 511 to 523", version="uniform",
        notes="The weakest row in this file. Signed 2019-01-19 inside an omnibus probate bill that "
              "also gave the territory the Uniform Real Property Transfer on Death, Uniform "
              "Disclaimer of Property Interests and Uniform Custodial Trust Acts, adding a new "
              "subchapter II to Title 28, chapter 21 beside the existing general partition sections. "
              "No official Virgin Islands code portal could be reached, so the section range comes "
              "from the National Agricultural Law Center's heirs-property compilation "
              "(nationalaglawcenter.org/state-compilations/heirs-property/) rather than the code "
              "itself, and neither an effective date nor an act number could be established. "
              "Included because the ULC's own list names the territory; the map dissolves state "
              "outlines from county polygons and has none for it, so this row is readable in the "
              "table and invisible on the map.",
        url="https://www.vi.gov/gov-bryan-signs-medical-cannabis-bill-other-legislation-into-law/",
    ),
}

# A state with NO act, whose bill history was verified anyway. The note goes in
# the row's `notes` and the row stays enacted=0 with every act column blank —
# "a bill is moving" is not "the state has an heirs' property act". Only states
# whose status was read off a legislature's own page are here; a blank note is
# NOT evidence that a state has never considered the act.
PENDING = {
    "MN": dict(
        notes="The near miss, and the reason this column exists. 2025 Minn. Laws ch. 2 repealed "
              "Minnesota's partition statute and replaced it with a new chapter 558A covering ALL "
              "partition actions, and § 558A.11 imports the uniform act's non-economic factors — "
              "duration of ownership and possession, ancestral and sentimental attachment, lawful "
              "use of the property. It is still not the act: there is no cotenant buyout right at "
              "all, § 558A.09 leaves sale and division co-equal rather than preferring division, "
              "§ 558A.10 leaves the method of sale to the referee rather than requiring an "
              "appraised open-market sale, and neither \"heirs property\" nor the Uniform Law "
              "Commission appears anywhere in the chapter. Counted as not having the act, which is "
              "how the ULC's own list counts it.",
        url="https://www.revisor.mn.gov/statutes/2025/cite/558A/full",
    ),
    "NC": dict(
        notes="H976 and S317 (2025-26 session) would add the act as part 4 of article 2 of chapter "
              "46A, but both have sat in their chambers' Rules committees since spring 2025 with no "
              "floor vote and no session-law number. Several secondary summaries report North "
              "Carolina as having the act, reading the bill's own proposed 1 January 2026 effective "
              "date as a fact; the official bill pages do not bear that out.",
        url="https://www.ncleg.gov/BillLookup/2025/H976",
    ),
    "KY": dict(
        notes="SB 70 (2025) died in Senate Judiciary without a committee vote. SB 23 (2026) shows a "
              "single action on the Legislative Research Commission's own history page — introduced "
              "and referred to committee, 6 January 2026. One secondary tracker reports SB 23 "
              "reaching the Governor in April 2026; the LRC page records nothing of the kind.",
        url="https://apps.legislature.ky.gov/record/26rs/sb23.html",
    ),
    "MA": dict(
        notes="S.1239 and H.1964 (2025-26) are both still in committee — S.1239 reported to Senate "
              "Ways and Means in February 2026, H.1964 sent to a study order in March 2026, which "
              "in Massachusetts practice ends a bill for the session.",
        url="https://malegislature.gov/Bills/194/S1239",
    ),
    "KS": dict(
        notes="HB 2693 died in committee on 30 April 2024, as did SB 205 and HB 2356 before it in "
              "2021.",
        url="https://kslegislature.gov/li_2024/b2023_24/measures/hb2693",
    ),
    "OR": dict(
        notes="Not yet introduced: the Legislative Counsel prepared a draft of the act (LC 73) in "
              "September 2026 for the 2027 regular session.",
        url="https://law-olc.uoregon.edu/sites/default/files/pictures/2026.09.16%20LC%2073%20Partition%20of%20Heirs%20Property%20Act.pdf",
    ),
}

# USDA's Heirs' Property Relending Program FAQ names the jurisdictions whose
# adoption of UPHPA earns an intermediary lender first preference. Read
# 2026-12-08 from
# https://www.farmers.gov/working-with-us/heirs-property-eligibility/relending/faq
# — verbatim: "States with UPHPA currently include Alabama, Arkansas,
# California, Connecticut, Florida, Georgia, Hawaii, Iowa, Illinois,
# Mississippi, Missouri, Montana, Nevada, New Mexico, New York, Rhode Island,
# Texas, South Carolina, and the Virgin Islands."
#
# A cross-check, never an input: the list is incomplete (it omits DC, Maryland,
# Virginia, Utah, Washington, Arizona, Michigan and New Jersey, all of which
# have the act) and it is unevenly maintained — it already carries Rhode
# Island, which enacted in 2026, while still missing Washington from 2023. What
# it is good for is the direction that matters: every jurisdiction the federal
# programme treats as having the act must appear in this table as enacted.
CROSSCHECK_USDA = [
    "AL", "AR", "CA", "CT", "FL", "GA", "HI", "IA", "IL", "MS",
    "MO", "MT", "NV", "NM", "NY", "RI", "TX", "SC", "VI",
]

STATE_NAMES = {
    "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California",
    "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware", "DC": "District of Columbia",
    "FL": "Florida", "GA": "Georgia", "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois",
    "IN": "Indiana", "IA": "Iowa", "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana",
    "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts", "MI": "Michigan",
    "MN": "Minnesota", "MS": "Mississippi", "MO": "Missouri", "MT": "Montana",
    "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire", "NJ": "New Jersey",
    "NM": "New Mexico", "NY": "New York", "NC": "North Carolina", "ND": "North Dakota",
    "OH": "Ohio", "OK": "Oklahoma", "OR": "Oregon", "PA": "Pennsylvania",
    "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota", "TN": "Tennessee",
    "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia", "WA": "Washington",
    "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming",
    "VI": "US Virgin Islands",
}
# 50 states + DC always; a territory only because the ULC list names it.
ROW_ORDER = sorted(STATE_NAMES)


def get(url, tries=3):
    for n in range(tries):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return r.read().decode("utf-8", errors="replace")
        except Exception:
            if n == tries - 1:
                raise
            time.sleep(2 ** n)


def refresh_ulc_cache():
    """Re-fetch the ULC act page into the cache, once, and prove the claim this
    script rests on: that the page carries the enactment list only as embeds.

    Nothing downstream reads the result — the table is embedded — so a failed
    fetch is a printed note, not an error. This exists so a future run can see
    whether ULC has replaced the Power BI iframe with readable HTML, which is
    the day this script should go back to parsing.
    """
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, "ulc-uphpa-community-home.html")
    try:
        html = get(ULC_URL)
        open(path, "w", encoding="utf-8").write(html)
        print(f"fetched the ULC act page ({len(html):,} chars) -> {path}")
    except Exception as e:
        if not os.path.exists(path):
            print(f"could not fetch the ULC act page ({e}) and no cached copy exists")
            return
        print(f"live ULC fetch failed ({e}); reading the cached copy {path}")
        html = open(path, encoding="utf-8").read()

    powerbi = "app.powerbi.com/view" in html
    quorum = "quorum.us/spreadsheet" in html
    # The one check that matters: does any enacting state's NAME appear in the
    # HTML at all? If several do, the page has become parseable and this
    # script's embedded table should be replaced by a parser.
    named = sorted(
        {STATE_NAMES[code] for code in ENACTMENTS if STATE_NAMES[code] in html}
    )
    print(f"  Power BI enactment-map iframe present: {powerbi}")
    print(f"  Quorum bill-tracker iframe present:    {quorum}")
    if len(named) > 2:
        print(f"  NOTE: {len(named)} enacting states are now NAMED in the page HTML "
              f"({', '.join(named[:5])}...) — the list may have become parseable; "
              "re-check before trusting the embedded table.")
    else:
        print(f"  enacting states named in the HTML: {len(named)} "
              "— the list is not in the HTML, as documented")


def year_of_effect(row):
    """The year the act began to bind, which is what years_in_force counts
    from: the effective date's year when an official source states one, and
    otherwise the year it was enacted. Never a guess at a date."""
    if row["effective"]:
        return int(row["effective"][:4])
    return row["year"]


def validate(rows):
    """Every check that would otherwise be a silent wrong map."""
    codes = [r["state"] for r in rows]
    assert len(codes) == len(set(codes)), "a state is written twice"
    assert len(codes) == len(STATE_NAMES), f"expected {len(STATE_NAMES)} rows, got {len(codes)}"
    # A truncated file would silently drop the states this layer most has to be
    # right about, and a shaded map of the rest would look perfectly fine.
    for code in ("AL", "GA", "LA", "MS", "NC", "SC", "TX", "VA"):
        assert code in codes, f"{code} has no row"

    for r in rows:
        if r["enacted"] == 1:
            assert r["year_enacted"], f"{r['state']}: enacted with no year"
            assert r["citation"], f"{r['state']}: enacted with no citation"
            assert r["version"] in ("uniform", "modified", "partial"), f"{r['state']}: {r['version']!r}"
            assert r["source_url"], f"{r['state']}: enacted with no source_url"
            assert r["years_in_force"] >= 0, f"{r['state']}: negative years_in_force"
            if r["effective_date"]:
                assert len(r["effective_date"]) == 10 and r["effective_date"][4] == "-", \
                    f"{r['state']}: effective_date {r['effective_date']!r} is not YYYY-MM-DD"
                assert r["effective_date"][:4] >= str(r["year_enacted"]), \
                    f"{r['state']}: effective date precedes enactment"
        else:
            # Blank is not zero (DATA-AND-DEPLOY §5): a state without the act
            # has NO year of enactment, and that cell stays empty. Its
            # years_in_force, by contrast, is a true zero — the act has been in
            # force there for no years at all.
            assert r["year_enacted"] == "", f"{r['state']}: not enacted but carries a year"
            assert r["effective_date"] == "", f"{r['state']}: not enacted but carries an effective date"
            assert r["citation"] == "", f"{r['state']}: not enacted but carries a citation"
            assert r["version"] == "", f"{r['state']}: not enacted but carries a version"
            assert r["years_in_force"] == 0, f"{r['state']}: not enacted but years_in_force is not 0"
            # A note is allowed on a state without the act — a dead bill, a
            # near-miss statute — and is the whole point of PENDING.
            assert isinstance(r["notes"], str), f"{r['state']}: notes must be text"

    assert not (set(PENDING) & set(ENACTMENTS)), \
        f"a state is both enacted and pending: {sorted(set(PENDING) & set(ENACTMENTS))}"
    for code in list(PENDING) + list(ENACTMENTS):
        assert code in STATE_NAMES, f"{code} is not a jurisdiction this file writes"

    enacted = [r for r in rows if r["enacted"] == 1]
    print(f"enacted jurisdictions: {len(enacted)} of {len(rows)} rows")
    by_version = {}
    for r in enacted:
        by_version[r["version"]] = by_version.get(r["version"], 0) + 1
    print("  by version:", by_version)
    print("  earliest:", min(r["year_enacted"] for r in enacted),
          " latest:", max(r["year_enacted"] for r in enacted))
    missing_effective = sorted(r["state"] for r in enacted if not r["effective_date"])
    if missing_effective:
        print(f"  no official effective date stated for {len(missing_effective)}: "
              f"{', '.join(missing_effective)}")

    # The USDA cross-check: everything USDA names must be in our enacted set.
    # The reverse is not required — USDA's list is older and shorter.
    stray = sorted(set(CROSSCHECK_USDA) - {r["state"] for r in enacted})
    assert not stray, f"USDA names {stray} as adopting, and this table does not"
    print(f"  USDA HPRP cross-check: {len(CROSSCHECK_USDA)} of {len(enacted)} "
          "enacting jurisdictions appear on the federal page; none conflict")
    print(f"  not enacted: {len(rows) - len(enacted)} rows, of which "
          f"{len(PENDING)} carry a verified bill status")


def build_rows():
    rows = []
    for code in ROW_ORDER:
        e = ENACTMENTS.get(code)
        if e is None:
            p = PENDING.get(code, {})
            rows.append({
                "state": code,
                "state_name": STATE_NAMES[code],
                "enacted": 0,
                "year_enacted": "",
                "effective_date": "",
                "years_in_force": 0,
                "citation": "",
                "version": "",
                "notes": p.get("notes", ""),
                "source_url": p.get("url", ""),
            })
            continue
        rows.append({
            "state": code,
            "state_name": STATE_NAMES[code],
            "enacted": 1,
            "year_enacted": e["year"],
            "effective_date": e["effective"],
            "years_in_force": max(0, AS_OF_YEAR - year_of_effect(e)),
            "citation": e["citation"],
            "version": e["version"],
            "notes": e["notes"],
            "source_url": e["url"],
        })
    return rows


FIELDS = ["state", "state_name", "enacted", "year_enacted", "effective_date",
          "years_in_force", "citation", "version", "notes", "source_url"]


def write_csv(rows):
    os.makedirs(DEST, exist_ok=True)
    path = os.path.join(DEST, CSV_NAME)
    with open(path, "w", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)
    print("wrote", path)


def write_meta(rows):
    enacted = [r for r in rows if r["enacted"] == 1]
    # "States" means the 50, so DC and the territory are counted separately —
    # the first draft of this sentence called DC a state and said 26.
    states_only = [r for r in enacted if r["state"] not in ("DC", "VI")]
    # Four jurisdictions widened the act to every partition action. Iowa also
    # departed from the uniform text, in the opposite direction — it narrowed
    # the trigger — so the two cannot be totalled as one sentence.
    broadened = sorted(r["state"] for r in enacted if r["version"] == "modified" and r["state"] != "IA")
    narrowed = sorted(r["state"] for r in enacted if r["version"] == "modified" and r["state"] == "IA")
    latest = max(r["year_enacted"] for r in enacted)
    earliest = min(r["year_enacted"] for r in enacted)
    not_enacted = [r for r in rows if r["enacted"] == 0]
    assert all(r["state"] not in ("DC", "VI") for r in not_enacted), \
        "the sentence below assumes every non-enacting row is one of the 50 states"
    with_status = [r for r in not_enacted if r["notes"]]

    meta = {
        "title": "Heirs' property act by state (UPHPA enactments, 2026)",
        "source": (
            f"Uniform Law Commission, Partition of Heirs Property Act — enactment status, "
            f"read {READ_ON}"
        ),
        "organization": "uniform-law-commission",
        "category": "land",
        "status": "published",
        "coverage": {"scope": "national"},
        "dates": {
            "covers": f"{earliest}/{AS_OF_YEAR}",
            "published": str(latest),
            "fetched": FETCHED,
        },
        "tags": ["land", "ownership", "heirs-property", "legislation", "state-policy", "site-selection"],
        "meta": {
            "description": (
                f"Which states have enacted the Uniform Partition of Heirs Property Act "
                f"(UPHPA), approved by the Uniform Law Commission in {ACT_APPROVED}, when they "
                f"enacted it, and under what citation. The act is the main legal protection "
                f"against the forced partition sale that has stripped Black families of "
                f"inherited land: a cotenant who wants out must first offer the others a buyout, "
                f"the court must prefer dividing the land over selling it, and any sale must be "
                f"an appraised open-market sale rather than a courthouse auction. "
                f"{len(states_only)} states, the District of Columbia and the US Virgin Islands "
                f"have it — {len(enacted)} jurisdictions in all, from {earliest} to {latest}; "
                f"{len(not_enacted)} of the 50 states still do not. "
                f"{len(broadened)} of them ({', '.join(broadened)}) enacted a modified, "
                f"non-uniform version that is stronger than the uniform act, applying the same "
                f"procedures to ALL partition actions and not only to land the act defines as "
                f"heirs property; {', '.join(narrowed)} departed the other way, triggering the "
                f"protections only where a cotenant asks for the land to be divided rather than "
                f"sold. Shaded by years the act has been in force; "
                f"{len(with_status)} of the states without it carry a verified bill status in "
                f"their notes."
            ),
            "whatItAnswers": (
                "Whether a state has an heirs' property act, what year it got one, how long it "
                "has been in force, and the statute to cite."
            ),
        },
        "lineage": {
            "from": ULC_URL,
            "source": "uniform-law-commission-uphpa",
            "script": "library-staging/download/fetch-uphpa-enactments-state.py",
            "cleaning": (
                "HAND-TRANSCRIBED, not parsed. The ULC act page carries no enactment list in "
                "its HTML — no state, no year, no citation, not even the act's own description. "
                "The list is a Power BI report embedded in an iframe "
                "(app.powerbi.com/view?r=...), whose rows sit behind a querydata API, and the "
                "page's second embed is Quorum's bill tracker, a React app whose HTML is an "
                "empty div and a bundle (and which tracks the current session's introduced "
                "bills, not the historical enactment list). Both pages were fetched and cached "
                f"under library-staging/download/uphpa/ on {READ_ON} so the claim can be "
                "re-checked, and the script re-fetches the act page on every run and prints "
                "whether any enacting state has become NAMED in the HTML — the signal that it "
                "should go back to parsing. The table is therefore embedded in the script, one "
                "entry per enacting jurisdiction, each carrying the official legislature or "
                "state-code URL the year, bill number and citation were read from. The backbone "
                "of the pre-2024 rows is the ULC enactment table as transcribed on Wikipedia's "
                "\"Heir property\" article (state, status, year, bill number, bill title, cited "
                "to the ULC page, current to 2024), with every row's year, bill and citation "
                "then checked against the state's own legislature or code; the 2024-2026 rows "
                "were established from the enacting legislature's own bill pages. USDA's Heirs' "
                "Property Relending Program page, which names the states whose adoption of "
                "UPHPA earns a lender first preference, is carried in the script as "
                "CROSSCHECK_USDA and asserted to be a subset of this table; it is older and "
                "shorter than the ULC list and is not an input. Every other state is written "
                "A state without the act can still carry a note: where a bill's fate was read off "
                "a legislature's own page it is recorded, so the popup can say \"no act, and the "
                "2025 bill died in Rules\" rather than nothing — but `enacted` stays 0 and every "
                "act column stays blank, because a bill moving is not a law. An empty note is not "
                "evidence that a state has never considered the act. Every other state is written "
                "out explicitly as a true zero rather than left absent: years_in_force is 0 "
                "because the act has been in force there for no years, while year_enacted, "
                "effective_date, citation and version are BLANK, never 0 or \"none\", because "
                "there is no such fact to state. years_in_force counts from the effective "
                f"date's year where an official source states one and from the year of "
                f"enactment otherwise, to {AS_OF_YEAR}."
            ),
            "licence": (
                "The ULC publishes its enactment status openly and this file holds only that "
                "status — which jurisdictions enacted the act, when, and the citation — with "
                "attribution to the Uniform Law Commission. The text of the act itself is the "
                "ULC's and is NOT held here. The per-state bill numbers, effective dates and "
                "statutory citations are facts of public law, taken from the states' own "
                "legislatures and codes."
            ),
            "knownGaps": (
                "A snapshot, not a feed: state legislatures sit every year and this table is "
                f"true as read on {READ_ON}. Enactment is not protection — the act only binds "
                "a partition action filed after its effective date, it only reaches land that "
                "meets its definition of heirs property (except in the modified jurisdictions "
                "that extended it to all partition actions), and in every state it has to be "
                "invoked by an owner who knows it exists and can get to a lawyer, which is a "
                "very different thing from the land being safe. years_in_force says how long "
                "the law has existed, never how well it works, and nothing here counts a "
                "partition action, a buyout or an acre saved. A jurisdiction whose act took "
                f"effect in {AS_OF_YEAR} reads 0 years in force, the same number as a state "
                "with no act at all — the `enacted` and `year_enacted` columns are what "
                "separate those two cases, and both are in the popup. The US Virgin Islands is "
                "included because the ULC list names it, but the map draws state outlines "
                "dissolved from county polygons and has no geometry for it, so its row is "
                "readable in the table and invisible on the map. Where no official source "
                "states an effective date the cell is blank and years_in_force counts from the "
                "year of enactment instead, which can overstate it by a year."
            ),
        },
        "layer": {
            "geometry": "state",
            "file": CSV_NAME,
            "stateKey": "state",
            "valueKey": "years_in_force",
            "dataType": "count",
            "unit": "years",
            "direction": "higher_better",
            "range": None,
            "popupFields": [
                "enacted", "year_enacted", "effective_date", "citation", "version", "notes",
            ],
            "color": "#5f4b8b",
            "name": "Years an heirs' property act has been in force",
            "description": (
                f"How long each state's Uniform Partition of Heirs Property Act has been in "
                f"force, to {AS_OF_YEAR}. A state with no act is a true zero; the popup carries "
                f"whether the act was enacted at all, the year, the effective date, the "
                f"citation and whether the state's version is the uniform act or a modified "
                f"one. Uniform Law Commission enactment status, read {READ_ON}."
            ),
            "source": (
                f"Uniform Law Commission, Partition of Heirs Property Act — enactment status, "
                f"read {READ_ON}"
            ),
            "year": AS_OF_YEAR,
        },
        "measures": [
            {
                "valueKey": "year_enacted",
                "name": "Year the heirs' property act was enacted",
                "dataType": "years",
                "unit": "",
                "direction": "lower_better",
                "description": (
                    "The year the state made the act law — earlier is more protection, so the "
                    "ramp runs the other way from the primary measure. BLANK, never zero, for "
                    "a state that has not enacted it, so those states are unshaded rather than "
                    "drawn at the bottom of the scale."
                ),
            },
            {
                "valueKey": "enacted",
                "name": "Has an heirs' property act",
                "dataType": "count",
                "unit": "",
                "direction": "higher_better",
                "description": "1 where the state has enacted the act, 0 where it has not.",
            },
        ],
        "rows": {
            "titleColumn": "state_name",
            "searchColumns": ["state_name", "state", "citation", "version", "notes"],
            "keyColumn": "state",
        },
    }
    path = os.path.join(DEST, "meta.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(meta, fh, indent=2, ensure_ascii=False)
        fh.write("\n")
    print("wrote", path)


def main():
    refresh_ulc_cache()
    rows = build_rows()
    validate(rows)
    write_csv(rows)
    write_meta(rows)
    enacted = sorted(
        (r for r in rows if r["enacted"] == 1),
        key=lambda r: (r["year_enacted"], r["state"]),
    )
    print("\nenacted, in order:")
    for r in enacted:
        print(f"  {r['year_enacted']}  {r['state']}  {r['state_name']:<22} "
              f"{r['years_in_force']:>2}y  {r['version']:<8} {r['citation']}")
    print("\nstaged:", DEST)


if __name__ == "__main__":
    main()
