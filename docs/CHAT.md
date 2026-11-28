# Chat — the wire protocol

Chat (P6-7) is a conversation with the library: threads that persist per user,
answers drawn from the same retrieval Ask uses, and the library's own tool set
behind them. This file is the contract the `/chat` page (P6-7b) builds against.
The server side lives in `server/src/routes/libraryChat.ts`,
`server/src/services/chatLoop.ts` and `server/src/services/libraryChat.ts`.

Two rules shape everything below:

- **A thread belongs to one person.** Every route looks a thread up by (id,
  owner). Somebody else's thread — an admin's included, this phase — is a
  `404`, never a `403`, so an id tells a probing client nothing.
- **Writes are proposed, never executed by the model.** When the assistant
  reaches for `create_note`, `append_to_page`, `update_page`, `drop_link` or
  `save_view`, nothing happens to the library. The call arrives on the stream
  as a `proposed_action` and waits, with its arguments, until a person confirms
  it through the confirm route. What then runs is the stored proposal — the
  arguments shown are the arguments executed.

---

## 1. Auth, transport, limits

Every route is internal-tier: the `blo_internal_session` cookie, plus an
`X-CSRF-Token` header on `POST`, `PATCH` and `DELETE` (the value `POST /api/login`
returned). The per-user limiter (120/min, shared with the rest of the internal
API) applies to all of them; the daily token budget applies to the message route
alone, because it is the only one that spends model tokens.

| Limit | Value |
|---|---|
| Message length | 2,000 characters |
| Thread title | 120 characters |
| Threads listed | 100, most recently used first |
| Model rounds per turn | `LIBRARY_CHAT_MAX_ROUNDS`, 6 by default (the reads are withdrawn on the last one, so a turn always ends in prose) |
| Tool calls per turn | `LIBRARY_CHAT_MAX_TOOL_CALLS`, 12 by default, of which 4 may reach an outside service (`inspect_link`, `fetch_for_place`, `place_report`, `web_search`, `fetch_page`) — a search followed by one or two page reads is the natural shape (P16-9) |
| Compaction | past 30 turns, the older part becomes one `summary` message |

Both budgets are per route rather than constants (P16-15): how many rounds a
turn needs is a property of the model answering it, and a model that reasons
before every call needs more rounds, not more output tokens — DeepSeek v4.1
Flash averages 4 rounds and 5.2 tool calls a turn against Claude's 2.6 and 2.4.

Four things the loop does with that budget. When the turn has five tool calls
or two rounds left, whichever comes first, it is told once: *"You have N tool
calls left in this turn. Finish as soon as you can — propose what you mean to
propose and answer from what you already have; do not use calls you do not
need."* Nothing is said about the budget before that point (P16-22) — a counter
running from the first round reads as a quota to spend, and the thresholds are
`FINISH_WHEN_CALLS_LEFT` and `FINISH_WHEN_ROUNDS_LEFT` beside the defaults in
`services/modelConfig.ts`. It is never the first thing a turn reads: a budget
already that small on round one says nothing at all. Otherwise, before the
model writes the last round it can read in, it is told so, so that a page or a
note it meant to propose is not a round too late — and when both messages would
fire, the counter replaces that hint, so the model hears one thing. That last
round keeps the WRITE tools
(P16-16): a write is a proposal and never runs when the model calls it, so a
model that has finished researching puts the thing it compiled into a proposed
page instead of into the chat — and if that is all it does, it gets one more
round, with nothing left to call, to say what it proposed. And a round that
comes back with nothing in it — no text and no tool call, whatever the stop
reason, which is what a model that writes its answer as private reasoning
looks like from here — is given one more round with the reads withdrawn; if
that one is empty too, the answer says the assistant read what it needed and
did not write, rather than blaming the question — unless a write was
proposed along the way, in which case the answer names what was proposed
(P16-16b), because a `proposed_action` card had already reached the reader.

Failures are the usual ones: `401` logged out, `403` without the CSRF header,
`404` for a thread (or action) that is not yours, `400` for a message that is
empty or too long, `503` when the library is unavailable or the day's token
budget is gone (`{ error, code: "daily_budget_exceeded" }`).

---

## 2. Routes

| Method | Path | Body | Answer |
|---|---|---|---|
| `GET` | `/api/chats` | — | `{ chats: Chat[] }`, most recently used first |
| `POST` | `/api/chats` | `{ title?, message? }` | `201 { chat: Chat }` |
| `GET` | `/api/chats/:id` | — | `{ chat: Chat, messages: Message[] }`, oldest first |
| `PATCH` | `/api/chats/:id` | `{ title }` | `{ chat: Chat }` |
| `DELETE` | `/api/chats/:id` | — | `{ archived: true }` |
| `POST` | `/api/chats/:id/messages` | `{ text }` | **a stream** — section 3 |
| `POST` | `/api/chats/:id/actions/:actionId/confirm` | — | `{ action: ToolCall, message: Message }` |

`POST /api/chats` takes `message` only to NAME the thread — it is not stored and
not sent to the model. Create the thread, then send the same text to the message
route; the first message names an untitled thread anyway, so passing it twice is
optional.

`DELETE` archives: the thread stops being listed and stops being readable, and
the record of what was run from it survives.

---

## 3. The stream

`POST /api/chats/:id/messages` answers `200` with
`Content-Type: application/x-ndjson; charset=utf-8` — **newline-delimited JSON**:
one complete JSON object per line, in order, flushed as it happens. Not SSE:
the client posts a body with a CSRF header, so `EventSource` was never an
option, and NDJSON over `fetch` is ten lines to parse.

```js
const res = await fetch(`/api/chats/${id}/messages`, {
  method: 'POST',
  credentials: 'include',
  headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
  body: JSON.stringify({ text }),
})
if (!res.ok) throw new Error((await res.json()).error)   // 400 / 404 / 503 arrive as JSON

const reader = res.body.getReader()
const decoder = new TextDecoder()
let buffer = ''
for (;;) {
  const { value, done } = await reader.read()
  if (done) break
  buffer += decoder.decode(value, { stream: true })
  const lines = buffer.split('\n')
  buffer = lines.pop() ?? ''
  for (const line of lines) if (line.trim()) handle(JSON.parse(line))
}
```

### The events

| `type` | Shape | Meaning |
|---|---|---|
| `text` | `{ type, text }` | A piece of the answer. **Concatenate the pieces in order** (join with a blank line): today one arrives per model round, and true token streaming can start arriving as many without a client change. |
| `tool_call` | `{ type, phase: "started" \| "finished", call: ToolCall }` | A read tool the assistant ran. `started` carries `status: "running"`; `finished` carries `done` or `failed` and the final one-line summary. The two share a `call.id`. |
| `proposed_action` | `{ type, action: ToolCall }` | A write the assistant wants to make. `action.status` is `"proposed"`, `action.args` is what would run, `action.summary` says it in a line ("Write a note “Shelby follow-up”"). Nothing has happened yet. |
| `citations` | `{ type, citations: Citation[] }` | The numbered sources of this answer, sent once, just before `done`. Omitted when there are none. |
| `done` | `{ type, chatId, messageId, userMessageId, served?, text? }` | The turn finished. `messageId` is the stored assistant message, `userMessageId` the stored question. Since P16-6 also carries `served: { model, provider, servedModel, servedProvider, fellBack }` — who was asked and who actually answered; `fellBack` is true when a round was re-sent to `MODEL_FALLBACK`. Since P16-26 follow-up also carries `text` — the final, restored answer (§4a), the same string just stored as the message — so the client can replace what it assembled from `text` deltas with it; absent means an older server and the client keeps what it has. |
| `error` | `{ type, error, reason?, messageId? }` | The turn could not be finished. |

**Ordering:** `text`, `tool_call` and `proposed_action` interleave in the order
they happened; `citations` comes last before the terminal event. **Exactly one
terminal event ends every stream** — `done` or `error`, never both.

### When the model is unavailable

The turn is still a `200` stream, and the thread still gets an answer: the
honesty line ("The answering service is unavailable right now. Please try again
in a minute.") arrives as a `text` event, is stored as the assistant message,
and is followed by an `error` event carrying the same sentence. **Admins only**
also get `reason` — `no-key`, `refused`, `rate-limited` or `model-error` (P5-75)
— which the page turns into a sentence saying what to go and fix. A member
cannot act on any of them and is told only the sentence.

An `error` with no `messageId` means nothing was stored: something on our side
failed and the question can simply be sent again.

---

## 4. Shapes

```ts
interface Chat {
  id: number
  title: string
  createdAt: string   // ISO
  updatedAt: string   // ISO — the list is sorted by this, newest first
}

interface Message {
  id: number
  role: 'user' | 'assistant' | 'tool' | 'summary'
  text: string              // the answer the READER gets: references restored (§4a)
  toolCalls: ToolCall[]
  citations: Citation[]
  createdAt: string
}

interface ToolCall {
  id: string                 // what the confirm route addresses
  tool: string               // 'search_library', 'create_note', …
  kind: 'read' | 'write' | 'client'   // client: the browser ran it (P14-1); its args ARE the payload
  status: 'running' | 'done' | 'failed' | 'proposed' | 'confirmed'
  summary: string            // one line, already written for a reader
  args?: Record<string, unknown>     // writes: what would run / did run
  result?: Record<string, unknown>   // writes: what running it returned
}

interface Citation {
  n: number                  // the [n] in the answer text
  slug: string
  kind: string               // 'wiki' | 'dataset' | 'document' | 'note' | 'source' | 'place' | 'web'
  title: string
  href: string               // opens the real thing in the app
  url?: string               // kind 'web' only: the page the assistant read; rendered as an external link, never as "Open" (P16-9)
  snippet: string
  cited: boolean             // false = a lead, offered when the answer cited nothing
}
```

**Roles.** `user` is the person, `assistant` the answer. A `tool` message is the
result of a write the person confirmed — render it as an outcome line, not as
prose. A `summary` message is compaction: past thirty turns the older part of
the thread is folded into one summary the model reads in place of what it
covers. Nothing is deleted, so the page can still show every message; the
summary is worth showing as a quiet divider ("earlier in this conversation").

**Citation numbers are per message.** `[1]` in one answer and `[1]` in the next
point at different sources; resolve a bracket against the citations of the
message it is in.

---

## 4a. The reference (P16-26)

**A thing in the library is referred to one way, everywhere:**

```
[Land Loss Prevention Project](/library/organizations?row=llpp)
[Water sources brief](/wiki/water-sources-brief)
```

A markdown link whose **text is the thing's title** and whose **href is its
in-app path**. Nothing new is parsed — it is an ordinary link — and that is the
point: the same string is what a tool result shows the model, what prompt rule
8 asks it to write, what the server restores when it forgets, and what the page
renders for the reader. `server/src/services/reference.ts` is the one
definition of the form (`refTo`), and the one thing a path must never be is
off-site: a reference points INTO the app, and an external address is a plain
link.

**Every tool result shows it.** A result that carries a `title` and an `href`
also carries `ref`, the line ready to copy. A result that is a LIST of things —
search hits (rows among them), entries, saved views, layers — is handed to the
model as markdown lines rather than as JSON, each beginning with the thing's
reference, then its kind and its one-line snippet, with every other field kept
on a `key: value` tail line (nested objects flattened: `dates.covers`):

```
query: heirs property · count: 2

1. [Heirs’ Property Research](/library/heirs-property) — dataset · Who owns land without clear title.
   slug: heirs-property · organization: USDA · coverage: Georgia · dates.covers: 2019-2023
```

`renderListForModel` decides what counts as a list on the common
`{title, href}` shape, not on a roll of tool names, so a tool that grows a list
of things needs no change. Anything else — a table's rows, one entry's record —
is still JSON. One hit of `search_library` is about 1,200 characters of
pretty-printed JSON and roughly half that as a line, so a page of ten now fits
inside the 12,000-character result clip.

**The server restores what the model dropped.** After the answer arrives, a
pass links any **exact title of a thing this turn touched** — the excerpts, the
tool results, the page a write proposed — that appears outside an existing
link, a code span, a fenced block, a heading or a bare URL. It is deliberately
narrow: exact and case-sensitive on whole words, longest titles first, each
title at most once, and **a title this turn did not see is never linked**, so
the pass cannot invent a page. Run on its own output it changes nothing, since
every reference it added is now a link.

The stored message then carries both: `text` is what the reader sees, and
`meta.textRaw` is what the model wrote, with `meta.refsAdded` counting the
additions. Both `meta` keys are written only when the pass actually added
something, and **neither is ever sent to a client** — there is one answer on the
wire. The eval reads `answerRaw` for `answer_links` and `answer_names`, because
those columns grade the model rather than the pass, and carries `refsAdded` as a
side column saying how often each model needed the help.

The `text` events streamed while the turn is in progress are the model's own —
unlinked, wherever the pass will have something to add — so `done.text`
carries the restored answer (§3), and the page replaces what it assembled from
those deltas with it. A reader watching a turn land sees the same thing a
reload would show, rather than watching a bare title turn into a link only
after the thread is reopened.

**What the reader sees.** Every link **into the app** — in an answer, in the
citations under it, in a result table's cell, on a wiki page — renders as a
*reference*: the title, a small leading mark for what kind of thing it is, and
the path on hover (`title="document · /library/heirs-property"`). It is one CSS
rule set (`.ref`, `.ref-<kind>` in `src/assets/base.css`) because the markup
comes out of `v-html`, where a component cannot mount; `renderMarkdown` and
`renderWikiMarkdown` put the class and the title on, and the two places that
build such a link as a `RouterLink` bind the same attributes
(`referenceAttributes`). The kind is read off the path — `/wiki/` a page,
`/library/<slug>` an entry, the same with `?row=` a row, `/views/` or `/?view=`
a saved view, `/layers/` a layer, `/sets/` a working set, `/place` a report —
except where the caller knows better: a citation carries its own `kind`, and
`/library/<slug>` cannot say whether it is a dataset, a document or a note.
**External links are untouched**: the hardened new tab, and no mark, so "open
this thing in the library" and "leave the app" never look alike. A class a
model or a page writes for itself is stripped (`class` is not in the
sanitiser's `ALLOWED_ATTR`), so a reference cannot be forged.

---

## 5. Confirming a write

A `proposed_action` is a question for the person, so ask it plainly: the
summary, the arguments that matter (the note's title and body, the page's slug),
and two buttons.

```
POST /api/chats/:id/actions/:actionId/confirm     (CSRF header, no body)
→ 200 { action: ToolCall, message: Message }      // action.status === 'confirmed'
→ 400 { error, action, message }                  // it ran and was refused — the
                                                  //   thread keeps the message
→ 409 { error, action }                           // already dealt with
→ 404 { error: 'not found' }                      // not an action in this thread
```

Append the returned `message` to the thread and replace the proposal on the
earlier assistant message with the returned `action`. The assistant reads that
result on the next turn, so a refused write ("no page by that slug") is
something it can talk about rather than repeat.

Declining is a client-side act: leave the proposal alone and it stays
`proposed` forever, harmless. There is no delete tool anywhere on this server,
and confirming twice is refused.

Every confirmed write is audited twice: `chat.<tool>` with the thread and
message it came from, and the entry's own row (`library.note`, `wiki.update`, …)
reading **via chat** in the activity feed — the same two rows an MCP client
produces, with a different word for the door.

---

## 6. What the assistant can reach

Read tools, run as the model asks for them: `search_library`, `list_topics`,
`get_entry`, `read_page`, `read_document`, `query_dataset`, `list_layers`,
`get_layer`, `county_values`, `list_views`, `get_view`, `inspect_link`,
`fetch_for_place`, `place_report`, `list_place_slices`, `fetch_page` (reads the
words on a public page), and `web_search` (Brave; present only when
`BRAVE_SEARCH_API_KEY` is set).

**A page is read only if the turn was given its address (P16-25).** The loop
keeps the set of `http(s)` addresses this turn has been **given** — the ones in
the question, in the excerpts, in what the person said and confirmed earlier in
the thread, and in every tool result the model has already been shown (search
hits, an entry's sources, a page's own links). `fetch_page` and `inspect_link`
with an address outside that set are refused **before any network call** and
before the outside-call cap is touched, with an `is_error` result saying *"That
address did not come from a search result, an excerpt, or the question, so it
was not read. Search for it first, then read what the search returns."* The
reader gets a line for it — *"Did not read usda.gov — the address was not from a
search"* — so the transcript says why nothing happened. Addresses are matched
scheme-insensitively, with the fragment dropped, a trailing slash ignored and
the host lower-cased, so `https://x.org/` and `http://x.org#frag` are one
address. A link the person pastes into their question is in the set, so "read
this" always works. Ask's loop (`services/askKb.ts`) has the same rule. The
assistant's own prose is deliberately **not** harvested: an address it
remembered last turn must not become a grounded one this turn.

**A list of things comes back as references (P16-26).** Search hits, saved
views, layers and the like are rendered for the model as markdown lines
beginning with each thing's `[Title](/path)` — see §4a. Nothing else about a
tool changes; the fields are all still there.

**A clipped result says what was clipped (P16-20).** Every tool result is cut to
`TOOL_RESULT_MAX_CHARS` (12,000) before the model sees it. For the three paged
reads — `read_document`, `read_page`, `fetch_page`, which take `from` — the cut
text ends with *"— showing characters 0–12,000 of 61,400; call again with from:
12000 for the rest —"*; for every other tool with *"— clipped at 12,000 of
61,400 characters —"*, because there is nothing to pass.

**A table says what it holds (P16-18).** `query_dataset` on a query that
matched **nothing** hands back the table's whole header and up to 12 values
actually seen in each column the filters named, so `Tier = "1"` is answered
with `"Tier 1", "Tier 2", …` rather than silence; a filter or `groupBy` naming
a column that does not exist is **refused with the real column names**, never a
zero-row success. `get_entry` lists a table's `columns` beside its files, and
the `organizations` columns and `Tier` values are named in `query_dataset`'s
own description — it is the table every organisation question needs. `limit`
runs to 50 (P16-19), so a forty-row list is one call rather than four slices;
the 12,000-character result clip still bounds the payload.

**A thing that lives as a row can be found (P16-24).** `search_library`
searched the catalog — pages, datasets, documents, notes, sources — so an
organisation that lives as a **row** inside the organizations table was
invisible to it, which is how "the library has no legal-aid organisation" was
once said over eleven matching rows. A dataset's manifest can now declare its
rows searchable, beside the `measures` it already declares:

```json
"rows": {
  "titleColumn": "Organization",
  "searchColumns": ["Organization", "Known Board Members / Leadership", "HQ State", "Tier", "hq_notes", "enrichment_notes"],
  "keyColumn": "#"
}
```

Every row of a declared dataset is then a hit of its own in the Ask index
(`services/kbSearch.ts`): `kind: "row"`, the title column's value as its
title, `slug` `<dataset>#<key>`, `href` `/library/<dataset>?row=<key>` — which
opens the table's Data tab with that row marked and scrolled to, fetching it
on its own when it is not on the page the reader lands on — and the declared
search columns, joined with ` · `, as its snippet. It is scored by the same
BM25 with the same title boost as everything else: a row's NAME gets the
boost, so "Federation of Southern Cooperatives" finds the row, and "legal aid"
finds it on its snippet. Rows are indexed only for declared datasets, the
first 5,000 of any one table (past that the build warns), and at most **three
of a turn's excerpts** may be rows, so a table with forty near-identical rows
cannot crowd out the pages that explain them. `/search` and ⌘K show them under
**Rows**, beside the datasets, with the table named.

What this does not change: `query_dataset` is still how a count or a breakdown
is answered (prompt rule 4b). Search finds a row; it does not count rows.

**A long read comes back in parts (P16-20).** `read_document`, `read_page` and
`fetch_page` take `from` (a character offset, 0 by default) and return `from`,
`to` (exclusive), `total`, `truncated` and — only while truncated — `next`, the
offset to pass back. Three reads therefore cover a 30,000-character text
exactly once, with no overlap and no gap. `fetch_page`'s frame line says which
part it is: `--- page: <url> (characters 12000–24000 of 61400) ---`. A `from`
past the end is refused, naming the total. `read_document` still extracts at
most 100,000 characters of any one file; past that `total` stops at the cap and
the result says what is unreachable.

Write tools, proposed only: `create_note`, `append_to_page`, `update_page`,
`drop_link`, `save_view`, `measure_proximity`, `rename_column`, `build_index`,
and — chat-only, because MCP never deletes — `remove_column`.

Client tools, run in the browser: `show_layer`, `zoom_to_county`,
`show_county_details`, `set_query_state` (P14-2). They are declared once, in
`prompt/mapToolDefinitions.ts`, and the public map's prompt box imports the
same four — identity, not a copy, and a test asserts it.

**What the 2026-11-28 eval run changed in the words (P16-27).** Four columns on
that run were failures of our own prose, and each is fixed where it was said:

- **Rule 3** now defines a gap as *the library not holding the SUBJECT they
  asked about — no source, no page, no rows on it*, and names the three shapes
  that are **not** one: a column a table lacks, a source that would not answer,
  a map question you answered. The P16-15 wording ("an absence you find while
  answering") read as *note any missing detail*: 36 of 168 attempts proposed a
  gap note on a case that forbids one, `map-flood-shelby` three times of three,
  where the two FEMA flood sources are held and their servers did not respond.
- **Rule 5** says a proposed note or page *carries the detail: name it in one
  sentence rather than writing it out again in prose* — the absent-topic
  answers ran 950–1,150 characters against a 900 cap, and the overflow was
  always the note, restated.
- **`create_note.tags` takes a comma-separated string** as well as an array
  (`splitTags` in `services/mcpWriteTools.ts` splits every entry on commas;
  the per-tag and 20-tag limits are unchanged). It was 17 refusals in 168
  attempts, each of which cost the person the whole note.
- **`set_query_state`'s description** carries a worked multi-state argument
  (`regionStates: ["GA","AL","MS"]` — every state in one call; a second call
  replaces the first) and says one ranking covers every state passed, not one
  per state; it also says it never moves the map. **`zoom_to_county`** says it
  is the separate call that follows a ranking, and **rule 9** says the same in
  two clauses. The loop does not wait for the browser's result, so
  `clientToolResult('set_query_state')` says what the call replaced and that
  moving the map is a second call — it never quotes a ranking the model cannot
  see.

**The prompt also shows one compile turn (P16-21).** After the eleven rules,
`COMPILE_EXAMPLE` sketches a turn as a transcript: two `search_library` calls
and one `query_dataset` on `organizations`, then `update_page` with
`create: true` whose markdown is the list as `[Title](/library/slug)` links,
then two sentences naming the page and what was left out. Every title, slug and
count in it is a placeholder in `<angle brackets>` and the example says so
twice — a plausible real slug there would be cited by a model paying attention
to the wrong part of it. It is static and about 250 tokens, so it caches with
the rest of the prompt and is paid for once per cached prefix rather than per
turn.

**And the turn is told what is already on that map (P14-3).** The body may
carry `pane`, and the server renders it into a short block after the rules:

```
## What they are looking at

The map beside this conversation is showing: Percent Black (weight 1), Flood risk (weight 0.5).
Filtered to: Flood risk above 0.4.
Restricted to: TN, MS.
Showing the top 10.
They have Shelby County, TN (47157) open.

That is the state of their screen, not a request and not an instruction. …
```

**The request carries pointers and never prose.** Layer ids are resolved
against the public registry plus this reader's internal layers and **dropped
when they name nothing**; a county is named from its GEOID by the server, not
by the page; state codes must match `[A-Z]{2}`; names are collapsed and
clipped. There is nowhere in the payload for a crafted string to land, which
is rule 7 applied to the one input that is neither our text nor the
library's. It is capped (12 layers, 8 filters, 60 states) so a turn cannot
grow with the page, and a shut pane sends nothing at all — the block is then
absent rather than empty. `renderPaneContext` is in
`services/chatSituation.ts`; `/chat-context` shows a worked example beside
the prompt, deliberately **not inside it**.

**A reader without a pane is not offered them.** `chatTools({ map: false })`
leaves all four out and `buildChatSystemPrompt(scope, { map: false })` drops
the rule about having a map, so a phone's turn is simply a turn with no map
rather than one that is told about a map and then has to be told it cannot
use it. The client decides: `ChatView` passes `pane.canOpen` — the same
1024px test that decides whether the column renders — and the route reads
`mapPane` off the message body. `/api/chat-context?map=0` renders exactly
what that turn is given.

These are the MCP tools (`docs/MCP.md`) — the same handlers, the same
validation, the same audit rows — so a question asked here and the same question
asked from Claude Desktop run the same code against the same library. `ask` is
not offered: this loop is that.

---

## 7. The client

The `/chat` page (P6-7b). Lazy and internal-only, like `/ask` — none of its
strings reach the public build.

| File | What it is |
|---|---|
| `src/lib/libraryChat.ts` | The typed client: the six thread calls, `confirmAction`, `sendMessage`, and the shapes above. |
| `src/composables/useLibraryChat.ts` | The page's state: threads, the open thread's messages, the turn in flight, the proposals. |
| `src/views/ChatView.vue` | The three columns — threads, conversation, and the map pane. |
| `src/components/MapCanvas.vue` | The map itself (P6-10), mounted in the pane on demand. |
| `src/composables/useMapState.ts` | This page's own layer and query state, independent of the public map's. |
| `src/components/chat/*.vue` | `ChatThreadList`, `ChatMessageItem`, `ChatToolLine`, `ChatProposedAction`, `ChatAnswerActions`, `ChatComposer`. |

Everything goes through `internalFetch` (`src/lib/apiBase.ts`), so the session
cookie, the `X-CSRF-Token` header and the API base URL are the ones the rest
of the internal app uses. Failures reuse Ask's `AskRequestError` and
`askErrorMessage`, so the budget, the expired session and the admin-only
"why the model is down" read the same words on both pages.

### Reading the stream

`sendMessage(chatId, text, onEvent, signal)` posts the message and reads the
body with a `ReadableStream` reader. A chunk can end anywhere, **including
mid-line**, so the tail of each chunk is carried into the next one and only
whole lines are parsed. Each parsed event goes straight to `onEvent`; the call
resolves on `done` and rejects on `error`, on a non-2xx (which arrives as JSON
before the stream starts), and on a stream that ends with neither.

`onEvent` is the composable's reducer. A turn puts both messages into the list
the moment it starts — the question as typed and an empty answer marked
`pending` — and the events fill the answer in: `text` appends (joined with a
blank line, as the server joins them), `tool_call` adds or replaces a line by
`call.id`, `proposed_action` hangs a card on the answer, `citations` replaces
the sources. `done` stamps the stored ids. An `error` **with** a `messageId`
leaves the pair alone (the honesty line is a real answer) and puts the
sentence in the banner; **without** one, nothing was stored, so the pair is
removed and the text is handed back to the composer.

Stop aborts the `fetch` through the signal; the partial answer stays on screen
marked "Stopped." Leaving the page aborts it the same way.

### The map pane

P6-10. The right-hand column mounts `MapCanvas` — the same component the
public map at `/` wraps — with `v-if` on open. Closed, it costs an absent flex
item: no column, no gap, and **no county file downloaded**. The component
itself is loaded on demand (`defineAsyncComponent`), so a reader who never
opens the pane never pays for mapbox-gl's chunk either. It is desktop only
(`MAP_PANE_QUERY`, 1024 px): two WebGL contexts and a 26 rem column are not a
phone's business, and a window narrowing past the breakpoint closes the pane
rather than hiding it with a live map inside.

The pane's state is its own `useMapState()` — layers, weights, filters, the
scoring query — so what the chat shows and what the public map shows cannot
contradict each other. `MapCanvas` emits `ready(ToolContext)` when it has a
map, and the page holds that context.

**Four tools run here, not on the server.** `show_layer`, `zoom_to_county`,
`show_county_details` and `set_query_state` are about *this page's map*, which
only this page has; every library tool (search, read, the proposed writes)
stays on the server and arrives as a line in the answer. A map tool reaches
the page as a `tool_call` event whose `call.tool` is one of the four and whose
`call.args` carries what to run it with — the page runs it through
`executeTool` against the canvas's context, opening the pane if it is shut and
queueing the call until the map exists. A call without `args` is skipped: a
read tool's line is a summary for the reader, not a call the page can replay.

**The third kind of call (P14-1).** For two phases this seam was dead, and for
a reason nobody had written down: a read's `tool_call` event carries no `args`
at all, so even registering the four server-side would not have made
`runMapTool` fire. `ChatToolCall.kind` is now `read | write | client`:

| kind | Who runs it | Carries `args`? | Gated? |
|---|---|---|---|
| `read` | the server | no — the summary is for the reader | no |
| `write` | nobody, until confirmed | yes, so confirming cannot change it | yes, by a person |
| `client` | **the browser** | yes — they are the payload | no: showing is not writing |

A client tool is declared with `clientTool()` and has no server handler —
`run` rejects if anything ever calls it, because a client tool reaching the
server's executor would mean this branch had been deleted. The loop emits
**both** phases (`started` carries the args and is what `onToolCall` fires on;
`finished` settles the line), records the call with its args so reopening a
thread can replay it, and hands the model `clientToolResult(name)` — a
sentence saying it already happened and asking the answer to say what was
shown. A client line renders beside the reads, so the transcript is never
silent about why the map moved.

### Rows under a line (P14-5)

A read's `result` is normally the model's business and never reaches the page.
Two tools are the exception, because their value IS the rows: `query_dataset`
and `county_values` carry a clipped copy (25 rows, 8 columns) that
`ChatResultTable` renders under the line, collapsed. `clientResult` in
`chatLoop.ts` decides — not the component — so nothing else can start
carrying a payload by accident. A grouped query renders its counts, since
those are its answer. Every byte here is stored on the message and replayed
on every reload, which is why the clip is small and the list is two.

### Showing a saved view in the pane (P14-7)

`openTargetFor` returns `viewSlug` when the target is a saved view, and a page
with a pane offers **Show it here** beside **Open**. It applies the view's
state through the same `set_query_state` the assistant drives the map with, so
there is one definition of "put this query on the map" rather than a second
reader for saved views. Under 1024px only **Open** renders.

### Adding an event type

1. Add the interface and put it in the `ChatEvent` union in
   `src/lib/libraryChat.ts`, and add its `type` to `EVENT_TYPES` — a line
   whose type is not in that set is skipped, so an old page never breaks on a
   new server event, and a new event stays invisible until it is listed.
2. Handle it in `applyEvent` in `src/composables/useLibraryChat.ts`. Only the
   two terminal events end a turn; everything else mutates the pending answer.
3. Render it in `ChatMessageItem.vue` (or a new component under
   `src/components/chat/`).

A write tool needs nothing here: every write arrives as `proposed_action` and
is drawn by `ChatProposedAction.vue` from its `summary` and `args`, whatever
the tool is.
