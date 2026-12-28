/**
 * In-app help recipes (P5-43). The intern's manual, kept next to the thing
 * it describes instead of in a document nobody opens.
 *
 * Rules for anything added here:
 *  - One recipe answers one "how do I…", in the order you would actually do it.
 *  - One plain sentence per step. No jargon, no "simply", no screenshots to
 *    go stale. Quote the button labels the app really shows, so the words on
 *    screen and the words here are the same words.
 *  - Only describe what EXISTS. A recipe for a half-built feature is worse
 *    than no recipe: it makes the person doubt themselves, not the app.
 *  - `href` points at the surface the recipe describes, so "Take me there"
 *    always lands somewhere real. Its path must be a route (see the spec).
 */
import { ref } from 'vue'
import { shortcut } from '@/lib/shortcut'

/** The shelves of the manual, in the order the drawer lists them. */
export const RECIPE_TAGS = ['Find things', 'Ask', 'Look at data', 'Maps', 'Sets', 'Add things', 'Read'] as const

export type RecipeTag = (typeof RECIPE_TAGS)[number]

export interface HelpRecipe {
  id: string
  title: string
  steps: string[]
  href: string
  tag: RecipeTag
}

export const HELP_RECIPES: readonly HelpRecipe[] = [
  // ---------------------------------------------------------------- Find things
  {
    id: 'search-everything',
    title: 'Find anything, from anywhere',
    tag: 'Find things',
    href: '/search',
    steps: [
      `Press ${shortcut('K')} from any page, or click "Search" in the top bar.`,
      'Type a few words — datasets, pages, analyses, documents, notes, layers and sources are all searched at once.',
      'The results are grouped by kind, each with a badge and one line about it; press one to open it.',
      'Narrow them with the chips: kind, publisher, topic, type, purpose.',
      'When little else matches, an "Inside documents" group lists the pages of documents the phrase appears on.',
      'In the search box, ↑ and ↓ move through the results and Enter opens the highlighted one; Enter with nothing highlighted opens the full Search page.',
    ],
  },
  {
    id: 'browse-datasets',
    title: 'Browse the datasets',
    tag: 'Find things',
    href: '/datasets',
    steps: [
      'Click "Datasets" in the row of tabs under the title.',
      'Every kind of dataset is here: the tables we have a copy of, the ones someone else hosts, and the map’s own layers.',
      'Use "Grouped by" on the results line to arrange them by Publisher, Topic or Type; your choice is remembered.',
      'Narrow the list with the search box, then with "Our archive", "External source" or "Public map", and by topic; "More filters" has the rest.',
      'Every row says where the data lives and what it is ready for.',
      'The web address carries the grouping and the filters, so the view you are looking at is a link you can send.',
    ],
  },
  {
    id: 'browse-docs',
    title: 'Browse the pages, documents and notes',
    tag: 'Find things',
    href: '/docs',
    steps: [
      'Click "Docs" in the row of tabs under the title.',
      'Type a few words in the search box, or use the Purpose, Topic and Kind chips to narrow the list.',
      'Use "Grouped by" to arrange what is left by purpose, topic or kind.',
      'Anything you added and have not described yet appears at the top under "To file"; admins see everybody’s.',
      'Click a title to open it.',
    ],
  },
  {
    id: 'layer-about',
    title: "Read up on a map layer before you use it",
    tag: 'Find things',
    href: '/datasets',
    steps: [
      'Open "Datasets" and press "Public map" under "Where it lives".',
      'Search by the layer name, or by what it measures.',
      'Click the layer to see what the numbers are, which direction counts as good, the range they run between, and where they came from.',
      'Scroll to "County by county" to search, sort and download the layer county by county.',
      'Click "Show on map" when you want to see it drawn instead of described.',
    ],
  },

  // ----------------------------------------------------------------------- Ask
  {
    id: 'ask-question',
    title: 'Ask a question and check the answer',
    tag: 'Ask',
    href: '/chat',
    steps: [
      'Click "Chat" in the top bar and type your question in plain English.',
      'The answer is written as it arrives, with a collapsed line for every tool the assistant used along the way.',
      'Read the answer, then read the "Where this came from" list under it — the [1], [2] markers point at the material each part came from.',
      'Open a source and check it yourself before you use the answer anywhere: it is a starting point, not a citation.',
      'Press "Keep this…" to make the answer a new page, a note, or part of a page you already have ("Choose a page…"); press "Open" when the answer is an analysis you can look at.',
      'Ask a follow-up in the same thread — it remembers the turn before. "New chat" starts a fresh one.',
    ],
  },
  {
    id: 'chat-writes',
    title: 'Let Chat add something for you',
    tag: 'Ask',
    href: '/chat',
    steps: [
      'Ask for the thing you want done — "add this link", "save that as a note", "put this on the Georgia page".',
      'The assistant never writes anything by itself: it proposes the change and shows you exactly what it would do.',
      'Read the proposal, then press the button that names the change — "Save the note", "Add to the page", "Add the link" — to let it happen.',
      'Press "Not now" to leave it; the proposal stays in the conversation with its button, in case you change your mind.',
      'Once it is done, the conversation says so, with "Open it" where there is something to open.',
    ],
  },
  {
    id: 'check-a-place',
    title: 'Check a property or county for risks',
    tag: 'Ask',
    href: '/analysis',
    steps: [
      'Click "Analysis" in the row of tabs, then "Run a place report" on the "Place report" card — or "Place report" on a county in the map.',
      'Type a street address, or search for a county, and set how far around the point to look.',
      'Press "Run report" and wait — it says "Checking 14 sources…" while it asks every data source that covers the place.',
      'Read the summary first, then the sources under it: each one says how many results it found, nothing within the radius, or that it has to be checked by hand.',
      'Click "See all rows" on any source that found something, and "About this source" for who publishes it.',
      'Keep it with "Save as note" or "Add to page…", or take the list of sources away with "Download CSV".',
      'Press "Update the numbers" when you want today\'s numbers rather than the copy from earlier this week.',
    ],
  },
  {
    id: 'ask-dataset',
    title: 'Ask about one dataset',
    tag: 'Ask',
    href: '/datasets',
    steps: [
      'Open the dataset from "Datasets" and click its "Data" tab.',
      'Type your question in the "Ask about this data…" box above the table and press "Ask in Chat →".',
      'Chat opens with your question already sent; name the dataset in the question, because Chat can look at the whole library.',
      'Read the "Where this came from" list under the answer, and open the table to check any number you plan to use.',
    ],
  },

  // --------------------------------------------------------------- Look at data
  {
    id: 'open-table',
    title: "Open a dataset's table",
    tag: 'Look at data',
    href: '/datasets',
    steps: [
      'Open the dataset from "Datasets" — press "Our archive" under "Where it lives" to see only the tables we have a copy of.',
      'Click the "Data" tab — it only appears on items that have a table in them.',
      'The line above the table says how many rows there are, how many match your filters, and how many columns.',
      'Click any row to open a panel showing every column for that one record; Esc closes it.',
      'Use "← Prev" and "Next →" at the bottom to page through, or change "Rows per page".',
    ],
  },
  {
    id: 'filter-sort',
    title: 'Filter and sort a table',
    tag: 'Look at data',
    href: '/datasets',
    steps: [
      'Click a column name to sort by it: once for A→Z (or smallest first), again to reverse it, a third time to turn sorting off.',
      'Click the small ⌄ next to a column name to filter on that column.',
      'Choose how to match — contains, is, ≥, ≤, is empty, is not empty — type a value, then press "Apply".',
      'Each filter appears as a chip above the table; click its × to take it off.',
      'The "Search all columns…" box searches every column at once, and "Clear all" resets the search, the filters and the sorting.',
      'The web address carries your filters, so you can copy it to a colleague or paste it into a page.',
    ],
  },
  {
    id: 'summaries',
    title: 'See what is in a column, and count rows by it',
    tag: 'Look at data',
    href: '/datasets',
    steps: [
      'On the "Data" tab, click "Summaries" to open the panel beside the table.',
      'Every column is listed with how much of it is filled in; click one to look closer.',
      'Number columns show the smallest, middle, largest and average value, and how the values spread out; text columns show the most common values.',
      'Click "Group by this column" for a "Rows counted by …" table of counts and shares.',
      'Click any value or bar to filter the table down to it, or press "Download this table as CSV" to keep the counts.',
      'Summaries always describe the rows matching your current filters, not the whole file.',
    ],
  },
  {
    id: 'download-csv',
    title: 'Download exactly the rows you are looking at',
    tag: 'Look at data',
    href: '/datasets',
    steps: [
      'Search, filter and sort the table until it shows what you want.',
      'Use "Columns" to hide the columns you do not need.',
      'Click "Download filtered CSV": you get the rows that matched, in the order on screen, with only the columns still showing.',
      'For counts rather than rows, use "Download this table as CSV" inside a group-by summary instead.',
    ],
  },
  {
    id: 'county-context',
    title: 'Add county numbers next to your rows',
    tag: 'Look at data',
    href: '/datasets',
    steps: [
      'Open a dataset that has counties in it (a GEOID or FIPS column, or rows that were geocoded) and go to its "Data" tab.',
      'Press "Add county context" and tick up to six map layers, such as Percent Black or Median home value.',
      'Each layer appears as a new column with that county\'s number; sort by it, open a row to see it, and share the page link — the layers travel with it.',
      'Use "Download this page with county context" to take the joined rows with you.',
    ],
  },

  // ---------------------------------------------------------------------- Maps
  {
    id: 'compare-counties',
    title: 'Put a few counties side by side',
    tag: 'Maps',
    href: '/analysis',
    steps: [
      'Mark counties as you go: "Mark this county" on the map, "Mark" in a layer\'s county table, or the + in a set\'s "Counties" tab.',
      'A set\'s own page marks them in that set; anywhere else they go to the set you are working in, and its "Marked places" tab keeps them in order.',
      'With no set chosen the button reads "Add to shortlist": up to 12 counties, kept in this browser until you choose a set to mark them in.',
      'The "Analysis" tab carries a badge with how many you have.',
      'Open "Analysis" and press "Open the comparison" on the "Compare" card: it opens on your marked places and the set\'s own layers.',
      'Change the layers or counties if you need to, then keep the comparison with "Save view".',
    ],
  },
  {
    id: 'layers-from-link',
    title: 'Turn a layer on from a link',
    tag: 'Maps',
    href: '/',
    steps: [
      'Any "Show on map" button — in search results, on a dataset, on a layer page — opens the map with that layer already on.',
      'The web address carries the layers with it, so copying it shares exactly what you are looking at.',
      'Add more layers by clicking "Show on map" somewhere else, or from the map\'s own Layers panel.',
      'Internal layers only draw once you are logged in; a colleague who is logged out just sees the public map.',
    ],
  },
  {
    id: 'save-view',
    title: 'Save a map view so you can come back to it',
    tag: 'Maps',
    href: '/',
    steps: [
      'Set the map up the way you want it: layers on, filters set, the area you care about on screen.',
      'Click "Save view" in the panel at the bottom left of the map — it only shows when you are logged in.',
      'Type a name and press "Save". Everyone on the team can open what you save.',
      'The confirmation gives you the short code for putting the view inside a page.',
      'Find the view again under "Recent analyses" on the "Analysis" tab, and send its link to anyone on the team.',
    ],
  },
  {
    id: 'open-record',
    title: 'Open a record you clicked on the map',
    tag: 'Maps',
    href: '/',
    steps: [
      'Turn on a layer of points; each record is a dot, and dots gather into numbered circles until you zoom in.',
      'Click a dot: a popup shows that record, and the list beside the map scrolls to the same one.',
      'Click "Open record →" in the popup to land on the dataset table with that record already searched for.',
      'Or search the list beside the map by name, and click a row to fly to it.',
    ],
  },

  // ---------------------------------------------------------------------- Sets
  {
    id: 'collect-in-a-set',
    title: 'Collect data in a set',
    tag: 'Sets',
    href: '/sets',
    steps: [
      'A set is a collection you build for one question: datasets, the layers they draw, and any index you make from them.',
      'Open "Sets" and press "New set", or open a set you already have and press "Work in this set".',
      'Browse as usual: the "Add to…" button on a dataset, and "Add to set" on a map layer, now put it in that set.',
      'The set you are working in is named above the datasets and in the map’s panel; press "Change" to pick another, or "Leave set" to stop.',
      'Open the set to see its map, its counties, its marked places and its datasets.',
      'A new set is private: only you can see it until you publish it.',
    ],
  },
  {
    id: 'publish-a-set',
    title: 'Let the team see a set',
    tag: 'Sets',
    href: '/sets',
    steps: [
      'Open your set from "Sets". While it is a draft, only you can see it, unless you send someone its link with "Copy link".',
      'Press "Publish to the library", then say what the set is for and what it answers; both lines are needed.',
      'Press "Publish". It now appears in "Sets" for everyone on the team.',
      'To make it private again, press "Unpublish"; your team loses access and links you have shared stop working.',
      'To put a finished set away, press "Archive"; it leaves the lists, its links keep working, and "Restore" brings it back.',
      'To try another version without touching the published one, press "Make my own copy" beside it under "Your work" in "Sets".',
    ],
  },
  {
    id: 'make-an-index',
    title: 'Make an index and change its weights',
    tag: 'Sets',
    href: '/',
    steps: [
      'An index is one score per county, made from the layers you choose and how much each one counts.',
      'On the map, choose the set you are working in, then turn on two or more layers in the "Layers" tab.',
      'Move each layer’s "Weight" to say how much it counts; the map redraws and shows "Your score", from 0 to 100.',
      'Open the "Legend" tab, press "Save as an index", type a name and press "Save"; it is added to your set.',
      'To change it later, open the set’s "Map" tab and press "Change the weights" on the index.',
      'Filters are not part of an index: every county gets a score.',
    ],
  },
  {
    id: 'mark-places',
    title: 'Keep an eye on a few counties',
    tag: 'Sets',
    href: '/sets',
    steps: [
      'Marked places are the counties a set is keeping an eye on.',
      'Click a county on the map and press "Mark this county"; it goes to the set you are working in, which the button names.',
      'In a set, the "Counties" tab has a + beside each county that marks it in that set.',
      'The set’s "Marked places" tab lists them in order; "Only marked places" narrows the Counties tab and the map to them.',
      'Press "Unmark" to take one off; "Undo" is offered for a minute afterwards.',
    ],
  },

  // --------------------------------------------------------------- Add things
  {
    id: 'drop-link',
    title: 'Add a link you cannot download yet',
    tag: 'Add things',
    href: '/new',
    steps: [
      'Click "New" in the top bar and choose "Link".',
      'Paste the address. The title and the note are optional.',
      'Use the note for what a colleague would need to know: what it is, what format we would want, whether it needs a login.',
      'Press "Add link". Without a title it waits under "To file" in "Docs", so nothing is lost until someone describes it.',
    ],
  },
  {
    id: 'inspect-link',
    title: 'Found a dataset? Add the link and see what it is',
    tag: 'Add things',
    href: '/new',
    steps: [
      'Add the link as usual. We read it straight away and say what we found.',
      'Open its page. "What this is, and how it comes in" says whether it is map data, a table, a file we could copy, a page listing downloads, or just a web page.',
      'If it is a page listing downloads, press "Add this one" next to the one you want; that becomes an item of its own.',
      'If it is a real dataset, press "Add as an external source"; anything marked "inferred" was worked out by the machine, so read it before you save.',
      'Ask an admin to decide how we use it: only link to it, look it up for each place, or copy it into our archive.',
    ],
  },
  {
    id: 'upload-files',
    title: 'Upload a document, or a whole folder of them',
    tag: 'Add things',
    href: '/new',
    steps: [
      'Click "New" in the top bar and choose "File". Drag one file or several in, or pick "a whole folder".',
      'With one file, fill in the title and the rest, then press "Save to library" — or "Upload now, describe later".',
      'With several, the assistant reads each file and suggests a title, a summary, a publisher, a topic and tags; you see the cost before it starts.',
      'Nothing it suggests is kept on its own: each row shows it in grey, with "Save to library" and "Edit".',
      'If the assistant is unavailable the files are still added; "Read it again" tries once more later.',
    ],
  },
  {
    id: 'to-file',
    title: 'What "To file" means, and how to clear it',
    tag: 'Add things',
    href: '/docs',
    steps: [
      'Anything added with "Upload now, describe later", and any link added without a title, still needs describing.',
      'It appears under "To file" at the top of "Docs" — yours, and everybody’s if you are an admin.',
      'Open one and fill in "Describe this item": a title, a topic or purpose, tags, and a note about what it is.',
      'Press "Save to library". This never touches the file itself — it only adds the description around it.',
    ],
  },
  {
    id: 'write-page',
    title: 'Write a page',
    tag: 'Add things',
    href: '/docs',
    steps: [
      'Open "Docs", type a title into "New page title…", and press "New page".',
      'Write on the left; the preview beside it shows how the page will read (on a narrow screen, swap between "Write" and "Preview").',
      `Use the toolbar for headings, bold, lists, links and tables. ${shortcut('B')}, ${shortcut('I')} and ${shortcut('K')} do the same job.`,
      'Press "Create page" to save it. After that the button says "Save".',
      'If you wander off mid-sentence your text is kept as a draft, and the editor offers it back when you return.',
    ],
  },
  {
    id: 'embed-in-page',
    title: 'Put a dataset or a saved map view inside a page',
    tag: 'Add things',
    href: '/docs',
    steps: [
      'Edit the page and put the cursor on a blank line where the card should sit.',
      'Click "Embed", search the library, and click the item or saved view you want.',
      'It writes a short code into the page; that code becomes a card when the page is saved.',
      'The card links straight to the item, its table, or the map, so readers do not have to go hunting.',
      'Use "Insert citation" the same way to quote an answer: ask the question in Chat first, then pick it from the list.',
    ],
  },

  // ---------------------------------------------------------------------- Read
  {
    id: 'open-document',
    title: 'Open a PDF or a document without downloading it',
    tag: 'Read',
    href: '/docs',
    steps: [
      'Open the document from "Docs" and click its "Files" tab.',
      'Click the file name. PDFs, images, Markdown, plain text, CSV and JSON all open right there in the page.',
      'Click "← Files" to go back to the list, or "Download" to keep your own copy.',
      'Files over 25 MB, and file types the viewer cannot show, offer a download instead and say so.',
    ],
  },
  {
    id: 'find-in-document',
    title: 'Find a phrase inside a document',
    tag: 'Read',
    href: '/docs',
    steps: [
      'Open the document in the app first: its "Files" tab, then the file name.',
      'For a PDF, press "Text" above the page to switch to the extracted text, then type in the "Find in document" box; Enter jumps to the next match and the counter shows where you are.',
      'Word and RTF files open as text straight away, with the same find box.',
      'To find WHICH document mentions something, rather than where in one, use Search: when little else matches it lists "Inside documents" with the page numbers, and each opens the PDF there.',
    ],
  },
]

/** Case-insensitive match on title, steps and shelf — the drawer's filter. */
export function searchRecipes(query: string, recipes: readonly HelpRecipe[] = HELP_RECIPES): HelpRecipe[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...recipes]
  return recipes.filter(r =>
    [r.title, r.tag, ...r.steps].some(text => text.toLowerCase().includes(needle)),
  )
}

/** Recipes on their shelves, empty shelves dropped. */
export function groupRecipes(recipes: readonly HelpRecipe[]): Array<{ tag: RecipeTag; recipes: HelpRecipe[] }> {
  return RECIPE_TAGS.map(tag => ({ tag, recipes: recipes.filter(r => r.tag === tag) })).filter(g => g.recipes.length > 0)
}

/**
 * Whether the drawer is open. The drawer itself lives in the header (next to
 * the ⌘K box) but the knowledge-base landing also opens it, so the flag is
 * shared module state rather than a prop threaded through two unrelated trees.
 */
export const helpDrawerOpen = ref(false)

export function openHelpDrawer(): void {
  helpDrawerOpen.value = true
}

export function closeHelpDrawer(): void {
  helpDrawerOpen.value = false
}
