# UX audit: words, emphasis and discoverability

2026-12-26. Read against `main` at `180aed6`, the version **before** marked
places. The new marked-places screens were not audited; the words they lean on
(set, current set, shortlist) were.

Nick's questions: do buttons show which job matters most? Is each verb clear
about what it does? Do the nouns make sense and carry a mental model?

**Short answer: mostly no on emphasis, half on verbs, half on nouns.** The
pages are calm and the sentences are usually good. The trouble is in the
labels: a few core things have three or four names each, a few words mean
three or four things each, and the loudest button on a page is often not the
one a reader came for.

How to read the evidence: **[seen]** means I looked at it in a screenshot of
the running app with stand-in data. **[code]** means I read it in the source.
File names are under `src/`.

---

## 1. Summary

Ranked by how much they get in a reader's way.

1. **The loudest button on a published set is "Unpublish".** It is the only
   filled button in the set's header, it acts on one press with no question,
   and it takes the set away from the whole team, while the things people come
   to a set for sit below it as small links. [seen]
2. **The filled-button rule answers "does this save something?" when readers
   ask "what should I do here?"** So the Datasets page shows a filled "Add to
   Infrastructure access" on every card not already in the set, "Fork"
   outshouts "Open", and the rule is broken often enough (Ask, Search and Run
   are filled; Save view is not) that fill tells a reader neither thing. [seen]
3. **The set, the central object, is never explained where people meet it and
   goes by several names**: "set", "working set", "working-set", "draft",
   "Scratch". The site says "Working in Infrastructure access · Done" without
   saying what being in a set changes, and none of the 25 help recipes
   mentions sets. [seen, code]
4. **"Index" means three unrelated things, and the score people build has four
   names.** "Index" is a score, a search catalog and "a link we have not
   copied"; the score a team builds is "a combined ranking" on one page, "a
   derived column" on another, and "an index" on two more. [seen]
5. **Several verbs hide what they do.** "Hold as dataset" publishes a table to
   the team, "Save view" saves for the whole team, "Run" is the button that
   approves a change the chat proposes, and "Place report" warns that it opens
   "the data comparison tool", which it does not. [seen, code]
6. **"Drop" and "File" each mean two things, on the same screens.** "Drop this
   link" adds a link but reads as "discard this link"; on New, "File" is both
   the tab for uploading a file and the button that files it. [seen, code]
7. **Storage and engineering words reach researchers**: held, indexed,
   pointer, slice, derived column, ingest plan, endpoint, bucket,
   needs-cataloging, and a table column headed "Verbs". [seen]
8. **The help text describes buttons that no longer exist**, including "Start"
   on the Compare card, "Held, Indexed, Map layers", and an "Ask page" that is
   now Chat. [code]

---

## 2. Nouns

### The four patterns

**One thing, several names**

| The thing | Names in the interface | Keep |
|---|---|---|
| The team's collection | Library, Knowledge Base, "knowledge base", catalog, "our archive" | **Library** for all of it; **Our archive** only for the tables we have a copy of |
| A set | set, working set, "working-set" (badge) | **Set** |
| A score built from layers | index, combined ranking, derived column, "Match score", Overall index | **Index** |
| Data someone else hosts | External source, source, data source, "indexed, not held", pointer | **External source** |
| Who published it | Publisher (Datasets), Organization (Search, filing form) | **Publisher** |
| Something kept from a tool | saved view, "Saved framing", comparison, analysis | **Saved view** |
| The public site | U.S. Livability Index, BLO Livability Index, "Black Livability Data Map", National Map | One site name; **BLO Livability Index** only for the score |

**One name, several things**

| Word | What it means in different places |
|---|---|
| **Index** | A score per county ("BLO Livability Index"); the search catalog ("Library index", Account); not copied here ("Index only", "Indexed — not copied here") |
| **Source** | An external dataset; the citation under a chat answer; the publisher's name beside a number |
| **Published** | A set the team can see; the status chip on a dataset; the date a publisher released data |
| **Place** | An address or county in a place report; what "Find a place" looks up on a map; and now a marked county |
| **Context** | A map tab showing national averages; "county context", which adds columns to a table |
| **Holds / held** | What is in a set (column "Holds"); that we have a copy (the word "held") |
| **File** | A document; the verb for describing and shelving something |
| **Note** | A library item; a comment typed on a comparison; the comment on a link |
| **Draft** | A private set; unsaved text in the page editor |

**Engineering words that leaked:** derived column, held, indexed, pointer,
slice, endpoint, manifest, ingest plan, bucket, schema, needs-cataloging,
incoming, wiki, GEOID, "cached copy".

**Nouns with no mental model** (nothing on screen shows what it is or is for):
**Scratch**, **Saved framing**, **Active query**, **Context**, **the anchor
table** ("Measuring proximity needs an anchor table"), and **the number on the
Analysis tab**, which counts shortlisted counties but says so only to a screen
reader. (The badge is getting a hover title in the current working tree.)

### Inventory

| Noun | Where | A newcomer would think | What it is | Verdict |
|---|---|---|---|---|
| **Set / working set** | Nav says "Sets"; most sentences say "working set"; the badge says `working-set` | A group of something, perhaps counties | A saved bundle of datasets, the layers they draw, and any indexes built on them | **Merge to "set"**, plus one line of explanation. "Working" adds nothing: published sets are not in progress |
| **Current set** ("Working in …") | Bar on Datasets, dataset pages and the map | A status line | Where every Add button sends things | **Keep, explain.** The words are good; the consequence is missing |
| **Scratch** | The map's bar when no set is chosen (`CurrentSetBar.vue`) | Delete? A scratchpad? | The map you have on now, remembered for you | **Rename** to "This map, not saved to a set". [code: I could not trigger it] |
| **Draft** | Sets | Unfinished | A set only you can see | **Clear.** The line "a draft only you can see" is very good; repeat it on the draft's own page |
| **Shortlist** | County table, county details, Compare | Counties I am considering | A list of up to 12 in this browser | **Clear word.** Now that marked places are arriving, use it only when no set is chosen, and say it lives in this browser |
| **Library / Knowledge Base** | Header title says "BLO Knowledge Base", the link to it says "Library", the page heading says "Library" | Two different sections | The same place | **Merge to "Library"** |
| **Dataset** | Everywhere | A table | Three things on the Datasets page: our tables, external sources, public map layers | **Clear word, loose use.** Keep; the "Where it lives" row does the sorting well |
| **External source / source** | Datasets, search, place report | Where a number came from | A dataset someone else hosts, which we look up when asked | **Keep "External source"** everywhere the short form appears as a badge |
| **Held / indexed** | Set's Datasets tab ("held", "indexed, not held"), library home, help | Held back? On hold? | We have a copy / we have only a link | **Rename**: "in our archive" / "external source" |
| **Our archive** | Datasets filter and badge | Old, retired things | Tables we have a copy of | **Acceptable, with friction**: "Archive" is also the button that retires a set. Keep it for now |
| **Layer** | Map, sets, Compare | A sheet on a map | One thing the map can draw | **Keep, one line needed.** The welcome says "Choose your measures", then opens a tab called "Layers" |
| **Measure** | Welcome, dataset rows ("+12 measures") | A number we track | One numeric column of a dataset | **Keep only inside a dataset.** Do not use it as another word for layer |
| **Index** | See above | A score, or the back of a book | A score per county from several weighted layers | **Keep for scores only** |
| **Combined ranking** | Analysis page | A ranked list | An index | **Merge into "index"** |
| **Derived column** | Set header, map tab, warnings | Nothing | A number computed for the set: an index or a distance | **Rename**: "Index" when it is one, otherwise "calculated column". The Sets list already says "1 index" where the set page says "1 derived column" for the same thing [seen] |
| **Match score** | Map, once layers are weighted | A sports result; a match to what? | Your weighted score out of 100 | **Rename** to "Your score" |
| **BLO Livability Index** | Map, rail, About | A score | A 0 to 5 score | **Clear** |
| **Topic / Type / Purpose / Category / Kind** | Filters, search, filing form | Five ways to say subject | Subject; shape of the data; why we wrote it; a stored value feeding topic and purpose; what sort of item | **Topic, Kind: clear. Type: needs a hint** ("Statistics", "Places and sites"). **Category** appears only in forms: relabel it "Topic or purpose" |
| **Saved view / view** | Map, tables, Compare, Analysis, embeds | A bookmark | A saved map, table or comparison | **Keep "Saved view"**, always with its kind: "Saved map", "Saved table", "Saved comparison" |
| **Saved framing** | Analysis, inside an opened set | Nothing | A saved view of that set | **Merge into "saved view"** |
| **Entry / library entry** | Set header ("Its library entry"), filing form, help | A row in a log | An item's page in the library | **Drop from the interface.** For a set it is a second, thinner page about the same set |
| **Docs / document / page / note** | Docs, search | Docs = all writing; the rest guessable | Pages we write, files we upload, short notes | **Clear.** The Docs intro line does the job |
| **"wiki", "incoming", `working-set`, `needs-cataloging`** | Badge on an item's page; the embed picker | Nothing | Stored codes for page, unfiled item, set, "to file" | **Rename.** `kindLabel` in `lib/kb.ts` already translates these; these two places do not use it [seen] |
| **To file** | Docs, search | A task | Added but not described yet | **Clear enough** |
| **Analysis / analyses** | Nav, "Recent analyses" | Finished analysis | A page holding sets, tools and past results | **Needs a line.** With Sets now its own tab, this page's own subject is the tools and what they made |
| **Place report** | Rail, sets, Analysis | A report on a place | Every source that covers an address or county, checked at once | **Clear and strong.** Keep |
| **Comparison / Compare** | Analysis, county details | Side by side | Exactly that | **Clear** |
| **Slice** | Place report ("Open the full slice"), help | A cut of something | The rows a source returned for this place | **Rename**: "all rows" |
| **Schema** | Data tab button | Nothing | What each column contains | **Rename**: "About the columns" |
| **Active query** | Map panel heading, phone rankings | A database term | What you have asked the map to show | **Rename**: "Showing", which the panel already uses in its resting state |
| **Context** (map tab) | Map panel | Background reading | National averages for the layers that are on | **Rename**: "Averages" |
| **Inspect** | Heading of the county panel | A command | The county you clicked | **Rename**: "County" |
| **Verbs** | Column heading in "Your work" (`YourWork.vue`) | A grammar table | The buttons for each set | **Rename**: "Actions" |
| **Library index, bucket, MCP client, token** | Account | Nothing | Admin and developer tools | **Fine for admins**; tokens are shown to everyone and need one plain line |

---

## 3. Verbs

"Undo?" means whether it can be reversed, and whether the screen says so.

| Verb | Where | Reader predicts | What happens | Undo? | Verdict |
|---|---|---|---|---|---|
| **Add to [set name]** | Datasets, dataset pages | It goes in that set | It does, and its layer joins the set's map | Yes, Remove; not said | **Clear.** The best label in the product |
| **Add / Add to set** | Map layer rows, county rail | On a map row, "Add" could mean add to the map | Adds the *layer* to the current set | Yes; not said | **"Add" is unclear** beside a checkbox that turns the layer on. In the rail, a reader looking at a county may think the *county* is added. Use "Add layer to set" |
| **Add to a set ▾** | Dataset page with no set chosen | A list of sets | Opens the picker elsewhere on the page | — | Fine |
| **Start a set from this page** | Set bar | Makes a set | Makes a private draft at once and puts you in it | Yes, Delete draft | Good; add "(private draft)" |
| **Save as draft** | Set bar, map panes | Keeps my work | Creates a new set | Yes | **Vague**: a draft of what? "Save as a private set" |
| **New working set** | Analysis | A form | Opens a map; nothing is saved until "Save as draft" | — | Fine as "New set". It exists only on Analysis, not on the Sets page |
| **Make a working set** | Analysis, from a saved view | A set appears | Makes a private draft | Yes; not said | Merge wording with "New set" |
| **Publish to the library** | Draft sets | The team sees it | Yes, after two required lines | Yes, Unpublish | **Clear.** Best consequence label we have |
| **Unpublish** | Published sets | Hides it | Back to a private draft: teammates lose access, old links stop working | Yes, but the new share link differs; **neither is said before you press** | **Hides a consequence.** Archive, which is milder, asks first; this does not |
| **Archive** (set) | Published sets | Puts it away | Leaves lists; links keep working | Yes; **says so** | **Clear.** A model confirm sentence |
| **Archive** (chat) | Conversation list | Same as above | The conversation cannot be reopened anywhere in the interface | **No way back, not said** | **Same word, different deal.** Say "Delete" or offer a way back |
| **Fork** | Your work | Nothing, unless they write code | Copies a set into a private draft of your own | Yes | **Rename**: "Make my own copy" |
| **Share** | Set header | Sends or invites | Copies a link | — | **Rename**: "Copy link" |
| **Work in this set** | Set header | Opens or edits it | Makes it the current set: every later Add goes there | Yes, Done | **Unclear without a line.** Say "Add things to this set" or explain it. (A hover note is being added in the working tree; phones do not show hovers) |
| **Done / Change** | Set bar | Finished, saved | Leaves the set / picks another | Yes | **"Done" misleads**: nothing was in progress. "Leave set" |
| **Hold as dataset** | Set's Counties tab | Pause? Reserve? | Saves the table as a new dataset the whole team sees | Not said | **Rename**: "Save as a dataset for the team" |
| **Save as an index** | Weights editor, map | Saves my score | Adds an index to the set | Remove; not said | Good |
| **Save view** | Map, tables, Compare | A personal bookmark | Saves it in the library for the team | Not said | **Hides a consequence.** "Save for the team" or add a line |
| **Save as note / Add to page… / Make the page / Keep this…** | Chat, place report | Obvious | Writes a team note or page | Not said | Clear. Same jobs, same words in both places: good |
| **Keep** (metadata) | "Needs a look" rows | Save? | Confirms a machine's guess is right | — | **Rename**: "Looks right" |
| **Keep it** | Confirm questions | Do nothing | Cancels | — | Clear and humane |
| **Run** | Place report | Starts it | Asks every source; replaces a shared copy | — | "Run report" |
| **Run** | Chat proposals | Runs a program | **Approves the change and writes it** | Depends; not said | **Rename to the act itself**: "Save the note", or at least "Yes, do it" |
| **Dismiss** | Chat proposals | Throws it away | Hides the buttons; says "It stays here if you change your mind" but leaves nothing to press | No | "Not now", and see bugs |
| **Run again** | Set index, place report | Repeats | Recomputes and replaces the stored number for everyone | No; not said | "Update the numbers" |
| **Draw on the map / Show on map / Draw it / Show it here** | Sets, everywhere, map, chat | See it on the map | Four labels for one intention. "Show on map" opens a map beside you, or on a narrow window leaves the page | Yes | **Merge to "Show on map"** |
| **Weigh it differently** | Set page | Change the recipe | Opens weight sliders | Yes | Friendly; "Change the weights" is plainer |
| **Look at a layer** | Set page, column menu | Shows a layer | Statistics: spread, highest, lowest, compare with another | — | **Vague**: "Layer statistics" |
| **Measure proximity** | Analysis | Distances | Writes a distance column onto the set | — | "Measure distances" |
| **Drop link / Drop this link / Quick drop** | New, link panel | **Discard it** | **Adds it** to the library | — | **Rename**: "Add link", "Add this one", "Upload now, describe later" |
| **File / Re-file** | New, unfiled items | A noun | Saves the title and topic, taking it out of the queue | Yes, Re-file | **Rename**: "Save to library", "Save changes" |
| **Register source** | New | Sign up | Lists an external source | — | "Add source" |
| **Inspect / Look again / Pull in / Copy it in now** | Unfiled links | Mixed | Reads the link; downloads files; copies a dataset into our archive | Not said | "Check this link"; "Download selected"; "Copy into our archive" |
| **Fetch for a place** | External sources | Gets data for a place | Yes, and keeps it | — | Good |
| **Ask** | Map | Gets an answer | Answers in place and redraws the map | Yes | Clear |
| **Ask** | Dataset, layer, Compare | An answer here | **Leaves the page** for Chat (unless a map is open beside it) | Back | Say "Ask in Chat →" |
| **Search / Clear / Download CSV / Rename / Remove** | Throughout | As labelled | As labelled; Remove asks first | Datasets offer Undo; indexes say "for good" | **Clear** |
| **Clear ×** | Map panel | Clears the filter | Also wipes the conversation and listings | No; only a hover says so | "Start over" |
| **Place report →** | County rail and details | Opens a report | Opens a warning, then leaves and **runs at once** | Back | Label good; the warning text is wrong (section 5) |
| **Find land for sale** | County rail | Listings | Looks up listings from an outside service near the county | — | Clear |
| **Reindex now** | Account, admins | ? | Rebuilds search after an upload from the command line | — | Fine for admins: "Refresh the library list" is plainer |

**Different verbs, one act.** Creating a set: "New working set", "Make a
working set", "Start a set from this page", "Start a set from this map", "Save
as draft". Adding something to the library: Drop, File, Register, Pull in, Copy
in, Upload, Hold.

---

## 4. Emphasis and jobs to be done

### The rule the repo defines, and why it confuses

`assets/base.css` defines three kinds of control:

- **Go**: a link. It takes you somewhere.
- **Show**: a bordered button. It changes only your screen.
- **Write**: a filled green button. It changes something stored.
  "FILL MEANS CONSEQUENCE, and nothing else may use it."

It fixed a real problem: in October, plain navigation was the loudest thing in
the product. But **to nearly everyone, the filled button means "this is the
main thing to do here"**. Under our rule it means "careful, this saves". Those
meet only when the main job is a save. Elsewhere the rule itself produces the
problem: "Unpublish" is loudest *because* it is consequential.

It also has no notion of repetition. One filled Add is an invitation; one per
card is wallpaper.

**Where the product breaks its own rule** [seen unless marked]

- *Filled but saves nothing for the team:* Search; New page (opens the
  editor); New chat; "New working set" (opens a map); the map's Ask; "Ask" on
  dataset and layer pages; "Find land for sale".
- *Saves but is not filled:* "Save view" on the map, tables and Compare; "Save
  as note" in chat and place reports; reordering a set's datasets with ↑ ↓;
  "Keep" and "Clear" on metadata [code]; "Copy it in now" and the ingest-plan
  buttons, which act on one press [code]; "Revoke", "Disconnect" and "Change
  password".
- *A different look for the same thing:* the page editor's Save is black; New
  uses a brighter green and larger text than anywhere else; chat uses rounded
  pills.
- **Remove, Archive and Delete are quiet first, then filled at the confirm
  step.** This is right. Keep it.

### Screen by screen

| Screen | The job most came to do | Loudest control | Match? |
|---|---|---|---|
| **Map, logged out** | Ask, or look up a county | The Ask box; three equal buttons in the welcome | **Yes.** The welcome is the best screen for verbs |
| **Map, logged in** | The same, plus keep what I found | Filled "Add" on layer rows | **Partly.** Add outweighs the checkbox that turns the layer on |
| **County rail, logged in** | Read this county; go deeper | Up to four filled "Add to set" and a filled "Find land for sale" | **No.** Place report and View full details are small outlined pills between them. Logged out, the same panel is clean |
| **County details** | Read the numbers | Score banner | **Yes.** Shortlist, report and compare sit in one quiet row |
| **Library home** | Pick up where I left off | Recently changed | **Yes** |
| **Datasets** | Find a dataset | A filled "Add to …" per card; two black "All" chips | **No.** The search box is quieter than either. With no set chosen, the page is right |
| **Dataset, Overview** | Learn what it is; open the table | "Add to a set ▾" and, beside it, "Start a set from this page": two filled buttons for one job | **No.** "Browse data →" is a text link in a row under them. "Read" appears twice |
| **Dataset, Data tab** | Filter and read rows | "Ask" | **Partly.** Six equal buttons follow, from Summaries to Save view |
| **Sets list** | Open a set | "Publish to the library", "Unpublish", "Fork" | **No.** "Open" is the quietest button in the row |
| **Set page, header** | Look at the map or the counties | "Unpublish" | **No.** The worst mismatch in the product; on a phone it is larger still |
| **Set, Counties** | Rank and read counties | "Hold as dataset" (and "Unpublish" above) | **No.** A rare publishing step is louder than Download |
| **Set, Datasets** | See or change what is in it | Nothing; "Add a dataset…" is a full-width thin bar | **Partly.** Here an unfilled control really is the main job |
| **Draft set** | Keep building | "Publish to the library" | **Partly.** Right only at the end |
| **Analysis** | Start a tool or reopen a result | "Unpublish", "Fork", "Make a working set", "New working set" | **No.** The tools begin a full screen down, and set management repeats the Sets page |
| **Compare** | Read the table | "Ask" at the bottom | **Partly.** The table starts about 1,270 px down, below a long layer list |
| **Place report** | Run it; then read it | "Run" | **Yes.** Afterwards, five near-equal buttons, with "Show on map" in a different style from the other four |
| **Chat** | Ask | "New chat"; Send stays grey until you type | **Yes.** "Run" on a proposal is rightly loud, wrongly named |
| **Search** | Search | "Search" | **Yes** |
| **Docs** | Find something to read | "New page", above the search box | **No.** Writing outranks finding |
| **Page, reading / editing** | Read / save | "Edit" quiet / "Save" black | **Yes**, off-palette |
| **New** | Add a link or file | The submit button | **Yes**, though the "File" tab and "File" button look and read alike |
| **Unfiled link** | Describe it and file it | "Add to Infrastructure access" at the top; "File" at the bottom | **No.** It invites adding something nobody has identified |
| **External source** | Look something up in it | "Add to …" and "Ask" | **Partly.** "Fetch for a place", the unique thing here, is the smallest |
| **Account** | Log out, change password | "Reindex now" (admins) | **Mostly** |

---

## 5. Recommendations

Ranked. **Copy** marks changes to words only. XS is a line or two, S is one
component or a handful of files, M touches many screens.

### Do first

| # | Change | Size |
|---|---|---|
| 1 | **Set header: "Unpublish" from filled to bordered, last in the row, and ask first**, as Archive does: *"Take “[name]” back to a private draft? Your team will lose access and links you have shared will stop working. You can publish it again."* (`SetLifecycleControls.vue`) | XS |
| 2 | **Amend the rule in `base.css`:** *Filled is the main job on this screen, at most one per screen or open form. Repeated row buttons are never filled. Taking something away is filled only at its confirm step. What a button saves, and for whom, is said in its words.* | S, then per screen |
| 3 | **"working set" → "set" everywhere** a reader sees it, including "New set", the filter row, the badge and error messages. About 30 strings | S, copy |
| 4 | **Explain the set in one line, in the three places people meet it** (wording below), and add a help recipe, "Collect data in a set" | XS, copy |
| 5 | **Repeated Adds from filled to bordered:** dataset cards, map layer rows, county rail. Keep fill on the one "Add 5 to [set]" bar | XS |
| 6 | **"Hold as dataset" → "Save as a dataset for the team"**, bordered; "Holding…" → "Saving…"; "Held as" → "Saved as" | XS |
| 7 | **"derived column" and "combined ranking" → "index"** (or "calculated column" for distances). Set header, set map tab, Counties tab, Analysis, warnings | S, copy |

### Then

| # | Change | Size |
|---|---|---|
| 8 | **Drop → Add**: "Drop link" → "Add link"; "Drop this link" → "Add this one"; "Quick drop" → "Upload now, describe later"; "Dropping…" → "Adding…". Also in help and in what chat proposes | S, copy |
| 9 | **File (button) → "Save to library"**; "Re-file" → "Save changes"; heading "File this entry" → "Describe this item"; "Register source" → "Add source" | XS, copy |
| 10 | **Your work table:** heading "Verbs" → "Actions"; no filled buttons in the row, "Open" first; "Fork" → "Make my own copy" | XS |
| 11 | **"Knowledge Base" → "Library"** in the header (`App.vue`) and on Search | XS, copy |
| 12 | **held → "in our archive"; "indexed, not held" → "external source"; "Indexed — not copied here" → "We link to this; we do not have a copy"; "Open the full slice" → "See all rows"** | S, copy |
| 13 | **Chat proposal: "Run" → the act** ("Save the note", "Add to the page"), falling back to "Yes, do it"; "Dismiss" → "Not now" | S |
| 14 | **Fix the place report warning** (wording below), and show it only where there is something to lose | XS, copy |
| 15 | **Translate stored codes** on item pages and in the embed picker with the existing `kindLabel`: page, to file, set | XS |
| 16 | **Refresh the help recipes**: list at the end of this section | S, copy |
| 17 | **Map panel:** "Active query" → "Showing"; tab "Context" → "Averages"; "Inspect" → "County"; "Match score" → "Your score"; "Clear ×" → "Start over" | XS, copy |
| 18 | **Dataset page:** make "Browse data" the one filled control and drop the second "Read"; do not show "Start a set" and "Add to a set" both filled | S |
| 19 | **Docs:** search box above "New page"; New page bordered | XS |
| 20 | **Set bar:** "Done" → "Leave set"; "Share" → "Copy link"; "Scratch" → "This map, not saved to a set"; "Save as draft" → "Save as a private set" | XS, copy |
| 21 | **One map verb:** "Draw on the map", "Draw it", "Show it here" → "Show on map" | S, copy |
| 22 | **"Organization" → "Publisher"** on Search and the filing form | XS, copy |
| 23 | **"New set" on the Sets page**, whose empty state currently sends people to Analysis; and "← Analysis" on a set page → "← Sets", since the Sets tab is the one lit | XS |

### Missing one-line explanations

| Where | Exact wording |
|---|---|
| Sets page, replacing the intro | "A set is a collection you build for one question: the datasets that bear on it, how they look on the map, and any index you make from them. New sets are private until you publish them." |
| Set bar, when working in a set | "Anything you add goes into this set." |
| Set bar, when not | "Choose a set to collect datasets and layers as you go." |
| Draft set, under the status | "Only you can see this set, unless you share its link." |
| Beside "Save view" | "Everyone on the team can open it." |
| Map, Layers tab | "Each layer is one measure, such as homeownership or life expectancy. Turn on two or more to score counties on them together." |
| Weights editor | "An index is one score per county, made from the layers you choose and how much each one counts." |
| Analysis, replacing the intro | "Tools for looking into places and data, and what the team has made with them." |
| Place report warning | "This opens a place report for [county]: every source we have that covers it, checked at once. You will leave this page." |
| Shared draft's message | "Copied. Anyone on the team with this link can open it; it is not in the library yet." (It now says "Anyone with this link", but the link needs a login.) |
| Archive a conversation | "Archive “[title]”? You will not be able to open it again here." |

### Help recipes to correct (`lib/helpRecipes.ts`)

- "press "Start" on the "Compare" card": the button reads **Open the
  comparison**. The recipe is being rewritten now for marked places and still
  says "Start".
- "Held, Indexed, Map layers": the filters read **Our archive, External
  source, Public map**.
- ""Group the datasets by"": it reads **Grouped by**, with **Publisher**, not
  Organization.
- ""Run" … or "Cancel"" for chat proposals: the button is **Dismiss**.
- "Keep what you got with "Save as note" or "Add to page…"": these are now
  behind **Keep this…**, and the last reads **Choose a page…**.
- "A document" and "Many documents" panels on New: now **Link** and **File**.
- In the page editor, "ask a question on the Ask page first": that page is
  now **Chat**.
- No recipe covers sets, publishing, indexes or weights.

### Proposed glossary

**Nouns**

| Word | Meaning |
|---|---|
| **Library** | Everything the team has collected, written and made. |
| **Dataset** | A table of data. *Our archive* means we have a copy. |
| **External source** | Data someone else hosts, which we look up when asked. |
| **Layer** | One thing the map can show, such as life expectancy by county. |
| **Index** | One score per county, made from several layers and how much each counts. |
| **Set** | A collection built for one question: datasets, layers and indexes. *Private* until *published* to the team. |
| **Current set** | The set you are working in; what you add goes there. |
| **Marked places** | The counties a set is keeping an eye on. |
| **Saved view** | A map, table or comparison saved to come back to. |
| **Place report** | Everything our sources say about one address or county. |
| **Page** | Something the team wrote. (*Document*: a file we uploaded. *Note*: something short.) |

**Verbs**

| Word | Meaning |
|---|---|
| **Add** | Put something into a set or the library. Always names where. |
| **Mark** | Put a county on a set's marked places. |
| **Save** | Keep what you made. Says when the team will see it. |
| **Publish / Unpublish** | Let the team see a set / make it private again. |
| **Archive / Restore** | Take out of lists, links still work / bring back. |
| **Remove** | Take out of a set. The thing itself stays in the library. |
| **Delete** | Gone, apart from any Undo offered. |
| **Show on map** | See it on a map. Nothing is saved. |
| **Open** | Go to its page. |
| **Ask** | Put a question to the assistant. |
| **Compare** | Put counties side by side. |

**Worth keeping as they are:** "Publish to the library", "Add to [set name]",
"In this set ✓", "Place report", "Where it lives", "Your work", "Keep it", the
Archive and Delete confirm sentences, and all three welcome
buttons.

---

## 6. Bugs noticed along the way

Not wording problems. None were changed.

1. **"Insert citation" in the page editor can never offer anything new.** It
   lists recent questions, but nothing in the app records them any more:
   `rememberQuestion` in `lib/ask.ts` has no caller. [code; empty state seen]
2. **On dataset and item pages the set bar sits beside the page, not above
   it**, pushing the content right and touching the back link. `.entry-view`
   lays its children out in a row. [seen]
3. **On the logged-in map, the set bar overlaps the map panel's title.**
   [seen] The current working tree has a fix in `Lens.vue`.
4. **"Add to set" runs off the edge of the county rail** on longer rows, such
   as Life Expectancy. [seen]
5. **A set's own library page offers "Add to" that same set.** The button is
   shown for every kind of item, including notes and unfiled links. I did not
   check whether the server refuses it. [seen]
6. **County details shows "Every public measure: 3.29 of 5.0".** That number
   is the Livability Index; the heading changed and the score stayed. [seen]
7. **A dismissed chat proposal says "It stays here if you change your mind"
   but leaves no button.** It returns only when the conversation is reopened.
   [code]
8. **An archived conversation cannot be reopened** from the interface. [code]
9. **On a 414 px phone, logged out, the Ask box was below the bottom of the
   screen** (at 858 px in an 844 px window), with the header wrapped to three
   lines. Check on a real phone. [seen, unconfirmed]

---

## 7. What I could not see

**How it was done.** A clean copy of `main` ran locally against a stand-in for
the server, with a small invented library. Labels, styling and layout are the
product's own. Item titles, counts and held numbers are not.

**Looked at in screenshots:** map logged out (welcome, layers, county rail) and
logged in (layers, county rail, county details, linked map), phone map;
library home; help drawer; quick search; Datasets with and without a set;
dataset Overview and Data; external source; unfiled link as an admin; a set's
library page; Sets; a set's Map, Counties (with a column menu open) and
Datasets tabs, its phone layout, and a draft with the publish form open;
Analysis, with a set opened and with the new-set map; Compare, filled and
empty; place report, empty and filled; Chat with a proposal and Keep open;
Search; Docs; a page reading, embedding and citing; New with a source and with
a file; Account as an admin; a layer's page.

**Read from source only:** the rankings panel and "Walk through"; land
listings; weighting controls and filters on layers; the "Scratch" state; the
weights editor; "Compare two versions"; the hold form after pressing it; the
combined-ranking and proximity forms; the fetch-for-a-place panel; uploading
many files; link inspection results; metadata "Keep / Edit / Clear" rows.

**Not covered:** the About page's prose, the chat context page (a team
debugging tool), the login page, the staging gate, error and expired-session
states, tablet widths, and the marked-places feature.

**Treat with care**

- The map canvas was blank because Mapbox is blocked here. Popups and
  map-click behaviour were not seen, and a panel that read "BLO Livability
  Index" while other layers were ticked may only be a side effect of that.
- The stand-in does not filter saved views by kind, so a map appearing under
  "Saved comparisons" is my data, not a bug. The same goes for "0 datasets" on
  the set's library page.
- "Newcomer would think" is my judgement, not user testing. The quickest check
  is to show two or three organizers a set page and ask what "Unpublish",
  "Hold as dataset" and "Work in this set" would do.
- Other work was under way in the main tree during this audit. Where I saw a
  finding already being changed, I said so; other lines may be out of date by
  the time this is read.
