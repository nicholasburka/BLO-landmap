import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import ChatProposedAction from '../ChatProposedAction.vue'
import type { ChatToolCall } from '@/lib/libraryChat'
import type { ActionState } from '@/composables/useLibraryChat'

/**
 * DP-A8 — the proposal card for a change to a working set.
 *
 * The live walkthrough: "add drinking water to the infrastructure set" put up
 * a card reading *Change "energy" to hold 1 datasets*. The headline is the
 * server's (`setProposalSummary` in `chatLoop.ts`, which can read the set and
 * so can say what it keeps); what this file is judged on is the card not
 * undoing that underneath — a set named twice, slugs as JSON, and "Done." in
 * place of what actually happened.
 */

const RouterLink = { props: ['to'], template: '<a><slot /></a>' }

function mountIt(call: ChatToolCall, state: ActionState = 'proposed') {
  return mount(ChatProposedAction, {
    props: { call, state },
    global: { stubs: { RouterLink } },
  })
}

const ADD: ChatToolCall = {
  id: 'c1',
  tool: 'add_working_set_datasets',
  kind: 'write',
  status: 'proposed',
  summary: 'Add “Drinking water quality” to “Infrastructure access” · keeps 6',
  args: { workingSet: 'infrastructure-access', datasets: ['drinking-water-quality'] },
}

describe('the headline is the diff, verbatim', () => {
  it('shows the sentence the server wrote', () => {
    const card = mountIt(ADD)
    expect(card.get('[data-testid="chat-proposal-summary"]').text()).toBe(
      'Add “Drinking water quality” to “Infrastructure access” · keeps 6',
    )
  })

  it('reads as a replace, with the before-count, for the replace tool', () => {
    const card = mountIt({
      ...ADD,
      tool: 'set_working_set_datasets',
      summary: 'Replace what “Infrastructure access” holds with 1 dataset (was 7)',
    })
    const text = card.get('[data-testid="chat-proposal-summary"]').text()
    expect(text).toContain('Replace what')
    expect(text).toContain('1 dataset (was 7)')
    // The bug, pinned where a reader would see it.
    expect(card.text()).not.toContain('1 datasets')
  })

  it('reads as a publish for the publish tool', () => {
    const card = mountIt({
      ...ADD,
      tool: 'publish_working_set',
      summary: 'Publish “Infrastructure access” to the library',
      args: { workingSet: 'infrastructure-access', purpose: 'Siting', whatItAnswers: 'Which counties' },
    })
    expect(card.get('[data-testid="chat-proposal-summary"]').text()).toBe(
      'Publish “Infrastructure access” to the library',
    )
  })
})

describe('the arguments under a set proposal', () => {
  it('counts the datasets and lists them as words, not as JSON', () => {
    const args = mountIt(ADD).get('[data-testid="chat-proposal-args"]')
    expect(args.text()).toContain('datasets (1 dataset)')
    expect(args.text()).toContain('drinking-water-quality')
    expect(args.text()).not.toContain('["')
  })

  it('says "2 datasets" for two of them', () => {
    const args = mountIt({
      ...ADD,
      args: { workingSet: 'infrastructure-access', datasets: ['a', 'b'] },
    }).get('[data-testid="chat-proposal-args"]')
    expect(args.text()).toContain('datasets (2 datasets)')
    expect(args.text()).toContain('a, b')
  })

  /** The set is already named in the headline, in its own words rather than
   *  as a slug, so repeating the slug under it buys the reader nothing. */
  it('does not repeat the set slug under a headline that already names it', () => {
    expect(mountIt(ADD).get('[data-testid="chat-proposal-args"]').text()).not.toContain('workingSet')
  })

  it('leaves every other tool’s arguments exactly as they were', () => {
    const note: ChatToolCall = {
      id: 'c2',
      tool: 'create_note',
      kind: 'write',
      status: 'proposed',
      summary: 'Write a note “Shelby follow-up”',
      args: { title: 'Shelby follow-up', tags: ['shelby', 'tn'] },
    }
    const args = mountIt(note).get('[data-testid="chat-proposal-args"]')
    expect(args.text()).toContain('Shelby follow-up')
    expect(args.text()).toContain('["shelby","tn"]')
  })
})

describe('the button says what it does', () => {
  const label = (tool: string, args: Record<string, unknown> = {}) =>
    mountIt({ ...ADD, tool, args }).get('[data-testid="chat-proposal-run"]').text()

  it.each([
    ['create_note', 'Save the note'],
    ['append_to_page', 'Add to the page'],
    ['drop_link', 'Add the link'],
    ['add_working_set_datasets', 'Add to the set'],
    ['publish_working_set', 'Publish to the library'],
    ['something_new', 'Yes, do it'],
  ])('%s → %s', (tool, words) => expect(label(tool)).toBe(words))

  it('does not call a page that may be new a replacement', () => {
    expect(label('update_page')).toBe('Replace the page')
    expect(label('update_page', { create: true })).toBe('Save the page')
  })

  it('is no longer filled once the reader has said Not now', async () => {
    const card = mountIt(ADD)
    expect(card.get('[data-testid="chat-proposal-run"]').classes()).toContain('proposal-run')
    await card.get('[data-testid="chat-proposal-dismiss"]').trigger('click')
    expect(card.get('[data-testid="chat-proposal-run"]').classes()).not.toContain('proposal-run')
  })
})

describe('once it has run', () => {
  it('says what the set holds now instead of only "Done."', () => {
    const card = mountIt(
      {
        ...ADD,
        status: 'done',
        result: {
          slug: 'infrastructure-access',
          added: ['drinking-water-quality'],
          removed: [],
          now: 7,
          keeps: 6,
          adoptedLayers: ['internal-drinking-water-quality'],
          removedLayers: [],
          href: '/sets/infrastructure-access',
        },
      },
      'done',
    )
    const line = card.get('[data-testid="chat-proposal-done-line"]').text()
    expect(line).toBe('added 1 · now 7 datasets · 1 layer drawn.')
    expect(card.find('[data-testid="chat-proposal-open"]').exists()).toBe(true)
  })

  it('says what left, and what stopped drawing with it', () => {
    const card = mountIt(
      {
        ...ADD,
        tool: 'remove_working_set_datasets',
        status: 'done',
        result: {
          added: [],
          removed: ['drinking-water-quality'],
          now: 5,
          adoptedLayers: [],
          removedLayers: ['internal-drinking-water-quality', 'internal-drinking-water-quality~viol'],
        },
      },
      'done',
    )
    expect(card.get('[data-testid="chat-proposal-done-line"]').text()).toBe(
      'removed 1 · now 5 datasets · 2 layers off the map.',
    )
  })

  it('says a publish landed, by name', () => {
    const card = mountIt(
      {
        ...ADD,
        tool: 'publish_working_set',
        status: 'done',
        result: { slug: 'infrastructure-access', name: 'Infrastructure access', status: 'published' },
      },
      'done',
    )
    expect(card.get('[data-testid="chat-proposal-done-line"]').text()).toBe(
      'Infrastructure access is in the library.',
    )
  })

  it('falls back to "Done." for a tool that reports no counts', () => {
    const card = mountIt(
      {
        id: 'c3',
        tool: 'create_note',
        kind: 'write',
        status: 'done',
        summary: 'Write a note “Shelby follow-up”',
        args: { title: 'Shelby follow-up' },
        result: { slug: 'shelby-follow-up', href: '/library/shelby-follow-up' },
      },
      'done',
    )
    expect(card.get('[data-testid="chat-proposal-done-line"]').text()).toBe('Done.')
  })
})
