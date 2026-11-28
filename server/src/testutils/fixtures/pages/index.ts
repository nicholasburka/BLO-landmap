/**
 * Captured-shape web pages for the page reader (P16-8).
 *
 * Readable literals rather than saved bytes, for the reason the other fixture
 * files give: a reviewer has to be able to see exactly what the readability
 * pass is being asked to throw away. The SHAPE is what real agency pages have
 * — a skip link, a menu of forty, breadcrumbs, a related-links aside, a
 * "share this page" row, a footer of sibling programmes — because that
 * boilerplate is exactly what must not reach the model.
 */

function navLinks(): string {
  const sections = [
    'about', 'leadership', 'careers', 'newsroom', 'events', 'contact', 'accessibility', 'privacy',
    'foia', 'budget', 'grants', 'permits', 'inspections', 'enforcement', 'training', 'library',
    'publications', 'maps', 'espanol', 'site-map', 'help', 'feedback', 'newsletter', 'jobs',
  ]
  return sections.map(s => `<li><a href="/${s}">${s.replace(/[-/]/g, ' ')}</a></li>`).join('\n      ')
}

/** The page's own title, exactly as `<title>` has it. */
export const AGENCY_PAGE_TITLE = 'Heirs’ Property Relending Program — Farm Service Agency'

/** Sentences that are the article and must survive the readability pass. */
export const AGENCY_PAGE_BODY_PHRASES = [
  'lends to cooperatives and community development financial institutions',
  'applications reopened on 14 January and close on 31 March',
  'an heir cannot borrow against land they cannot prove they own',
]

/** Boilerplate that must NOT reach the model. */
export const AGENCY_PAGE_BOILERPLATE = ['Skip to main content', 'Sign up for our newsletter', 'Share this page', 'espanol']

export const AGENCY_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${AGENCY_PAGE_TITLE}</title>
  <meta name="description" content="A revolving loan fund for resolving heirs' property ownership.">
</head>
<body>
  <a class="skip" href="#main">Skip to main content</a>
  <header>
    <nav aria-label="Primary"><ul>
      ${navLinks()}
    </ul></nav>
    <form action="/search"><label for="q">Search</label><input id="q" name="q"></form>
  </header>
  <nav aria-label="Breadcrumb"><a href="/">Home</a> › <a href="/programs">Programs</a> › Relending</nav>
  <main id="main">
    <h1>Heirs’ Property Relending Program</h1>
    <article>
      <p>The Heirs’ Property Relending Program ${AGENCY_PAGE_BODY_PHRASES[0]} so that they in turn
        can make loans to heirs working to resolve ownership of farmland they inherited without a
        will. The fund is capitalised at 300 million dollars, lends to intermediaries at one per
        cent for up to thirty years, and the intermediary sets the terms it offers heirs.</p>
      <p>For the 2026 cycle, ${AGENCY_PAGE_BODY_PHRASES[1]}. An intermediary must have at least ten
        years of experience making agricultural loans, must be able to document its servicing
        capacity, and must show that it has already worked with landowners whose title is clouded.
        The agency expects to announce awards in the summer and to disburse within the fiscal year.</p>
      <p>The programme exists because ${AGENCY_PAGE_BODY_PHRASES[2]}, and that single fact has cost
        Black farming families more land than any other mechanism of the last century. Clearing a
        title costs money up front — a survey, a probate filing, a buy-out of a distant cousin’s
        fractional share — and until this fund there was nowhere to borrow it.</p>
    </article>
    <p class="share"><a href="/share?u=relending">Share this page</a> · <a href="/print">Print</a></p>
  </main>
  <aside aria-label="Related"><h2>Related programs</h2><ul>
    <li><a href="/programs/microloans">Microloans</a></li>
    <li><a href="/programs/down-payment">Down payment loans</a></li>
  </ul></aside>
  <footer>
    <p>Sign up for our newsletter</p>
    <ul><li><a href="/programs/air">Air</a></li><li><a href="/programs/water">Water</a></li></ul>
  </footer>
</body>
</html>
`

/** A page whose article is `paragraphs` long paragraphs — the truncation case,
 *  built rather than checked in so the size is visible at the call site. */
export function longArticlePage(paragraphs: number): string {
  const sentence =
    'The county recorded another parcel lost to a tax sale this quarter, and the clerk’s index shows the same three buyers behind most of them. '
  const body = Array.from({ length: paragraphs }, () => `<p>${sentence.repeat(12)}</p>`).join('\n')
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Tax sales, quarter by quarter</title></head>
<body><nav><a href="/about">about</a></nav><main><h1>Tax sales</h1>${body}</main><footer>Share this page</footer></body></html>`
}
