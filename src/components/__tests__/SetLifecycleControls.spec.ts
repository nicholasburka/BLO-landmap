import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { createRouter, createMemoryHistory, type Router } from 'vue-router'

/**
 * What can be done to a working set (DP-B2).
 *
 * Only the lifecycle calls are faked. **Which controls are drawn, every
 * confirm, the publish form's validation and the twin's two answers are the
 * real component** — that is the whole of this ticket, and the thing a reader
 * meets.
 */
vi.mock('@/lib/workingSets', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/workingSets')>()),
  publishWorkingSet: vi.fn(),
  unpublishWorkingSet: vi.fn(),
  archiveWorkingSet: vi.fn(),
  restoreWorkingSet: vi.fn(),
  deleteWorkingSetDraft: vi.fn(),
  undeleteWorkingSetDraft: vi.fn(),
  forkWorkingSet: vi.fn(),
  setCurrentSet: vi.fn(),
}))

const userRef = ref<{ username: string; role: 'admin' | 'internal' } | null>({
  username: 'maria',
  role: 'internal',
})
vi.mock('@/composables/useAuth', () => ({
  useAuth: () => ({ internalUser: userRef }),
  registerLogoutHook: vi.fn(),
}))

import {
  archiveWorkingSet,
  deleteWorkingSetDraft,
  forkWorkingSet,
  publishWorkingSet,
  restoreWorkingSet,
  setCurrentSet,
  undeleteWorkingSetDraft,
  unpublishWorkingSet,
  type WorkingSetDetailRow,
  type WorkingSetRow,
} from '@/lib/workingSets'
import { resetCurrentSetForTests, useCurrentSet } from '@/composables/useCurrentSet'
import SetLifecycleControls from '../SetLifecycleControls.vue'

const mockedPublish = vi.mocked(publishWorkingSet)
const mockedUnpublish = vi.mocked(unpublishWorkingSet)
const mockedArchive = vi.mocked(archiveWorkingSet)
const mockedRestore = vi.mocked(restoreWorkingSet)
const mockedDelete = vi.mocked(deleteWorkingSetDraft)
const mockedUndelete = vi.mocked(undeleteWorkingSetDraft)
const mockedFork = vi.mocked(forkWorkingSet)
const mockedCurrent = vi.mocked(setCurrentSet)

function row(over: Partial<WorkingSetDetailRow> = {}): WorkingSetDetailRow {
  return {
    slug: 'infrastructure-access',
    name: 'Infrastructure access',
    purpose: 'Which counties can be served',
    description: '',
    datasets: ['a', 'b', 'c', 'd', 'e', 'f'],
    layers: ['internal-a'],
    sites: 'a',
    derivedCount: 1,
    savedBy: 'maria',
    savedAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-10T10:00:00Z',
    views: [],
    members: [],
    missing: [],
    status: 'draft',
    owner: 'maria',
    shareKey: 'f'.repeat(32),
    shareHref: `/sets/infrastructure-access?share=${'f'.repeat(32)}`,
    ...over,
  } as WorkingSetDetailRow
}

let router: Router

async function mountIt(set: WorkingSetDetailRow | WorkingSetRow = row(), compact = false) {
  router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: { template: '<div />' } }],
  })
  await router.push('/sets/infrastructure-access')
  await router.isReady()
  const w = mount(SetLifecycleControls, {
    props: { set, compact },
    global: { plugins: [router] },
  })
  await flushPromises()
  return w
}

beforeEach(() => {
  vi.clearAllMocks()
  userRef.value = { username: 'maria', role: 'internal' }
  vi.unstubAllGlobals()
})

describe('the standing, and which controls go with it', () => {
  it('names a draft, who owns it and when it last moved', async () => {
    const w = await mountIt(row(), false)
    expect(w.get('[data-testid="set-status-pill"]').text()).toBe('Draft')
    expect(w.get('[data-testid="set-owner-line"]').text()).toContain('maria')
    expect(w.get('[data-testid="set-owner-line"]').text()).toContain('edited')
  })

  it('names the other two standings too — a blank pill would read as "we do not know"', async () => {
    const published = await mountIt(row({ status: 'published' }))
    expect(published.get('[data-testid="set-status-pill"]').text()).toBe('Published')
    const archived = await mountIt(row({ status: 'archived' }))
    expect(archived.get('[data-testid="set-status-pill"]').text()).toBe('Archived')
  })

  it('reads a row that does not say as published, never as a draft', async () => {
    const w = await mountIt(row({ status: undefined, shareHref: undefined }))
    expect(w.get('[data-testid="set-status-pill"]').text()).toBe('Published')
    expect(w.find('[data-testid="set-publish"]').exists()).toBe(false)
  })

  it('offers a draft: publish, share, delete — and never archive, which the route refuses', async () => {
    const w = await mountIt()
    expect(w.find('[data-testid="set-publish"]').exists()).toBe(true)
    expect(w.find('[data-testid="set-share"]').exists()).toBe(true)
    expect(w.find('[data-testid="set-delete"]').exists()).toBe(true)
    expect(w.find('[data-testid="set-archive"]').exists()).toBe(false)
    expect(w.find('[data-testid="set-unpublish"]').exists()).toBe(false)
    expect(w.find('[data-testid="set-restore"]').exists()).toBe(false)
  })

  it('offers a published set unpublish and archive, and NEVER delete', async () => {
    const w = await mountIt(row({ status: 'published', shareHref: undefined }))
    expect(w.find('[data-testid="set-unpublish"]').exists()).toBe(true)
    expect(w.find('[data-testid="set-archive"]').exists()).toBe(true)
    // The route answers 409 saying to archive it; a control that can only
    // refuse is not offered.
    expect(w.find('[data-testid="set-delete"]').exists()).toBe(false)
    expect(w.find('[data-testid="set-publish"]').exists()).toBe(false)
  })

  it('offers an archived set restore, and nothing else that writes', async () => {
    const w = await mountIt(row({ status: 'archived', shareHref: undefined }))
    expect(w.find('[data-testid="set-restore"]').exists()).toBe(true)
    expect(w.find('[data-testid="set-archive"]').exists()).toBe(false)
    expect(w.find('[data-testid="set-delete"]').exists()).toBe(false)
  })

  it('shows a reader who owns none of it no way to change it', async () => {
    userRef.value = { username: 'nick', role: 'internal' }
    const w = await mountIt(row({ status: 'published', owner: 'maria', shareHref: undefined }))
    expect(w.get('[data-testid="set-status-pill"]').text()).toBe('Published')
    expect(w.find('[data-testid="set-unpublish"]').exists()).toBe(false)
    expect(w.find('[data-testid="set-archive"]').exists()).toBe(false)
    expect(w.find('[data-testid="set-delete"]').exists()).toBe(false)
  })

  it('lets an admin unpublish and archive somebody else’s set — and not delete their draft', async () => {
    userRef.value = { username: 'nick', role: 'admin' }
    const published = await mountIt(row({ status: 'published', owner: 'maria', shareHref: undefined }))
    expect(published.find('[data-testid="set-unpublish"]').exists()).toBe(true)
    expect(published.find('[data-testid="set-archive"]').exists()).toBe(true)

    // Unfinished work is not an admin's to throw away.
    const draft = await mountIt(row({ owner: 'maria' }))
    expect(draft.find('[data-testid="set-delete"]').exists()).toBe(false)
    expect(draft.find('[data-testid="set-publish"]').exists()).toBe(true)
  })
})

describe('publishing', () => {
  it('asks for both lines and will not submit without them', async () => {
    const w = await mountIt(row({ purpose: '', whatItAnswers: '' }))
    await w.get('[data-testid="set-publish"]').trigger('click')
    expect(w.get('[data-testid="publish-submit"]').attributes('disabled')).toBeDefined()
    expect(w.get('[data-testid="publish-why"]').text()).toBe(
      'Both lines are needed before a set goes into the library.',
    )

    await w.get('[data-testid="publish-purpose"]').setValue('Which counties can be served')
    expect(w.get('[data-testid="publish-submit"]').attributes('disabled')).toBeDefined()
    await w.get('[data-testid="publish-answers"]').setValue('Where water and power already reach')
    expect(w.get('[data-testid="publish-submit"]').attributes('disabled')).toBeUndefined()
    expect(mockedPublish).not.toHaveBeenCalled()
  })

  it('opens the form on what the set already says, and sends both lines', async () => {
    mockedPublish.mockResolvedValue({ published: { ...row(), status: 'published' } as WorkingSetRow })
    const w = await mountIt(row({ whatItAnswers: 'Where water and power already reach' }))
    await w.get('[data-testid="set-publish"]').trigger('click')
    expect((w.get('[data-testid="publish-purpose"]').element as HTMLInputElement).value).toBe(
      'Which counties can be served',
    )
    expect((w.get('[data-testid="publish-answers"]').element as HTMLInputElement).value).toBe(
      'Where water and power already reach',
    )
    await w.get('[data-testid="publish-form"]').trigger('submit')
    await flushPromises()
    expect(mockedPublish).toHaveBeenCalledWith('infrastructure-access', {
      purpose: 'Which counties can be served',
      whatItAnswers: 'Where water and power already reach',
    })
    expect(w.get('[data-testid="set-lifecycle-note"]').text()).toBe('Published to the library.')
    expect(w.emitted('changed')).toHaveLength(1)
  })

  it('names the set that already holds exactly these, with both answers', async () => {
    mockedPublish.mockResolvedValue({ twin: { slug: 'redevelopment-dashboard', title: 'Redevelopment dashboard' } })
    const w = await mountIt(row({ whatItAnswers: 'Where water and power already reach' }))
    await w.get('[data-testid="set-publish"]').trigger('click')
    await w.get('[data-testid="publish-form"]').trigger('submit')
    await flushPromises()
    expect(w.get('[data-testid="publish-twin-line"]').text()).toBe(
      '“Redevelopment dashboard” already has exactly these: 6 datasets · 1 layer.',
    )
    expect(w.get('[data-testid="publish-twin-open"]').attributes('href')).toBe('/sets/redevelopment-dashboard')
    expect(w.get('[data-testid="publish-twin-open"]').text()).toBe('Open it')
    // Not an error: the form is still open and nothing was published.
    expect(w.find('[data-testid="set-lifecycle-error"]').exists()).toBe(false)
    expect(w.emitted('changed')).toBeUndefined()
  })

  it('publishes anyway when that is the answer, and says force once', async () => {
    mockedPublish.mockResolvedValueOnce({
      twin: { slug: 'redevelopment-dashboard', title: 'Redevelopment dashboard' },
    })
    mockedPublish.mockResolvedValueOnce({ published: { ...row(), status: 'published' } as WorkingSetRow })
    const w = await mountIt(row({ whatItAnswers: 'Where water and power already reach' }))
    await w.get('[data-testid="set-publish"]').trigger('click')
    await w.get('[data-testid="publish-form"]').trigger('submit')
    await flushPromises()
    await w.get('[data-testid="publish-force"]').trigger('click')
    await flushPromises()
    expect(mockedPublish).toHaveBeenLastCalledWith('infrastructure-access', {
      purpose: 'Which counties can be served',
      whatItAnswers: 'Where water and power already reach',
      force: true,
    })
    expect(w.find('[data-testid="publish-form"]').exists()).toBe(false)
    expect(w.get('[data-testid="set-lifecycle-note"]').text()).toBe('Published to the library.')
  })

  it('shows the server’s own sentence when it refuses', async () => {
    mockedPublish.mockRejectedValue(new Error('Say what questions this set answers before publishing it.'))
    const w = await mountIt(row({ whatItAnswers: 'x' }))
    await w.get('[data-testid="set-publish"]').trigger('click')
    await w.get('[data-testid="publish-form"]').trigger('submit')
    await flushPromises()
    expect(w.get('[data-testid="set-lifecycle-error"]').text()).toBe(
      'Say what questions this set answers before publishing it.',
    )
  })
})

describe('archive, restore and unpublish', () => {
  it('asks once before archiving, and says what archiving does', async () => {
    mockedArchive.mockResolvedValue({ ...row(), status: 'archived' } as WorkingSetRow)
    const w = await mountIt(row({ status: 'published', shareHref: undefined }))
    await w.get('[data-testid="set-archive"]').trigger('click')
    expect(w.get('[data-testid="set-archive-ask"]').text()).toBe(
      'Archive “Infrastructure access”? It leaves lists; links keep working. Restore any time.',
    )
    expect(mockedArchive).not.toHaveBeenCalled()

    // And it can be called off.
    await w.get('[data-testid="set-archive-cancel"]').trigger('click')
    expect(w.find('[data-testid="set-archive-ask"]').exists()).toBe(false)
    expect(mockedArchive).not.toHaveBeenCalled()

    await w.get('[data-testid="set-archive"]').trigger('click')
    await w.get('[data-testid="set-archive-confirm"]').trigger('click')
    await flushPromises()
    expect(mockedArchive).toHaveBeenCalledWith('infrastructure-access')
    expect(w.get('[data-testid="set-lifecycle-note"]').text()).toBe('Archived. Links to it keep working.')
    expect(w.emitted('changed')).toHaveLength(1)
  })

  it('restores an archived set in one press — nothing was destroyed', async () => {
    mockedRestore.mockResolvedValue({ ...row(), status: 'published' } as WorkingSetRow)
    const w = await mountIt(row({ status: 'archived', shareHref: undefined }))
    await w.get('[data-testid="set-restore"]').trigger('click')
    await flushPromises()
    expect(mockedRestore).toHaveBeenCalledWith('infrastructure-access')
    expect(w.get('[data-testid="set-lifecycle-note"]').text()).toBe('Restored to the library.')
  })

  it('asks before unpublishing, naming what the team and old links lose', async () => {
    mockedUnpublish.mockResolvedValue({ ...row(), status: 'draft' } as WorkingSetRow)
    const w = await mountIt(row({ status: 'published', shareHref: undefined }))
    await w.get('[data-testid="set-unpublish"]').trigger('click')
    expect(w.get('[data-testid="set-unpublish-ask"]').text().replace(/\s+/g, ' ')).toBe(
      'Take “Infrastructure access” back to a private draft? Your team will lose access and links you have shared ' +
        'will stop working. You can publish it again.',
    )
    expect(mockedUnpublish).not.toHaveBeenCalled()

    await w.get('[data-testid="set-unpublish-cancel"]').trigger('click')
    expect(w.find('[data-testid="set-unpublish-ask"]').exists()).toBe(false)
    expect(mockedUnpublish).not.toHaveBeenCalled()

    await w.get('[data-testid="set-unpublish"]').trigger('click')
    await w.get('[data-testid="set-unpublish-confirm"]').trigger('click')
    await flushPromises()
    expect(mockedUnpublish).toHaveBeenCalledWith('infrastructure-access')
    expect(w.get('[data-testid="set-lifecycle-note"]').text()).toBe(
      'Back to a private draft. Links you shared before no longer work; it has a new one.',
    )
  })

  it('puts Unpublish last and fills it only once it is being confirmed', async () => {
    for (const compact of [false, true]) {
      const w = await mountIt(row({ status: 'published', shareHref: undefined }), compact)
      const filled = () => w.findAll('.blo-act--write').map(b => b.attributes('data-testid'))
      expect(w.findAll('[data-testid="set-verbs"] .blo-act').at(-1)!.attributes('data-testid')).toBe('set-unpublish')
      expect(filled()).toEqual([])
      await w.get('[data-testid="set-unpublish"]').trigger('click')
      expect(filled()).toEqual(['set-unpublish-confirm'])
    }
  })

  it('fills one control at a time on a draft, and none in a row', async () => {
    const page = await mountIt()
    const filled = () => page.findAll('.blo-act--write').map(b => b.attributes('data-testid'))
    expect(filled()).toEqual(['set-publish'])
    await page.get('[data-testid="set-delete"]').trigger('click')
    expect(filled()).toEqual(['set-delete-confirm'])
    expect((await mountIt(row(), true)).find('.blo-act--write').exists()).toBe(false)
  })

  it('tells its owner, and nobody else, that only they can see a draft', async () => {
    const mine = await mountIt()
    expect(mine.get('[data-testid="set-draft-private"]').text()).toBe(
      'Only you can see this set, unless you share its link.',
    )
    expect((await mountIt(row({ owner: 'sam' }))).find('[data-testid="set-draft-private"]').exists()).toBe(false)
    expect((await mountIt(row({ status: 'published' }))).find('[data-testid="set-draft-private"]').exists()).toBe(false)
  })
})

describe('deleting a draft', () => {
  it('asks once, and says both that it is undoable and for how long', async () => {
    const w = await mountIt()
    await w.get('[data-testid="set-delete"]').trigger('click')
    expect(w.get('[data-testid="set-delete-ask"]').text()).toBe(
      'Delete the draft “Infrastructure access”? Nothing else is deleted, and you can undo this for a day.',
    )
    expect(mockedDelete).not.toHaveBeenCalled()
    await w.get('[data-testid="set-delete-cancel"]').trigger('click')
    expect(w.find('[data-testid="set-delete-ask"]').exists()).toBe(false)
  })

  it('leaves an Undo where the controls were, and takes it back', async () => {
    mockedDelete.mockResolvedValue({
      slug: 'infrastructure-access',
      name: 'Infrastructure access',
      undo: '/api/working-sets/infrastructure-access/undelete',
      undoDays: 1,
    })
    mockedUndelete.mockResolvedValue(row() as WorkingSetRow)
    const w = await mountIt()
    await w.get('[data-testid="set-delete"]').trigger('click')
    await w.get('[data-testid="set-delete-confirm"]').trigger('click')
    await flushPromises()
    expect(mockedDelete).toHaveBeenCalledWith('infrastructure-access')
    expect(w.get('[data-testid="set-deleted"]').text()).toContain('Deleted')
    expect(w.get('[data-testid="set-undo"]').text()).toBe('Undo')
    expect(w.emitted('deleted')).toEqual([['infrastructure-access']])
    // The row must still be here: the Undo is the only way back.
    expect(w.find('[data-testid="set-delete"]').exists()).toBe(false)

    await w.get('[data-testid="set-undo"]').trigger('click')
    await flushPromises()
    expect(mockedUndelete).toHaveBeenCalledWith('infrastructure-access')
    expect(w.get('[data-testid="set-lifecycle-note"]').text()).toBe('Brought back.')
    expect(w.find('[data-testid="set-deleted"]').exists()).toBe(false)
  })
})

describe('share', () => {
  it('copies a draft’s share link and says who can use it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const w = await mountIt()
    await w.get('[data-testid="set-share"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith(
      `${window.location.origin}/sets/infrastructure-access?share=${'f'.repeat(32)}`,
    )
    expect(w.get('[data-testid="set-lifecycle-note"]').text()).toBe(
      'Copied. Anyone on the team with this link can open it; it is not in the library yet.',
    )
  })

  it('copies a published set’s own address, and says the team can open it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const w = await mountIt(row({ status: 'published', shareHref: undefined, shareKey: undefined }))
    await w.get('[data-testid="set-share"]').trigger('click')
    await flushPromises()
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/sets/infrastructure-access`)
    expect(w.get('[data-testid="set-lifecycle-note"]').text()).toBe('Copied. Anyone on the team can open it.')
  })

  it('offers no Share on a draft whose link it does not have', async () => {
    // A list row carries no share key, and a link that would not open is
    // worse than no button.
    const w = await mountIt(row({ shareHref: undefined, shareKey: undefined }))
    expect(w.find('[data-testid="set-share"]').exists()).toBe(false)
  })

  it('hands over the link itself when the browser refuses the clipboard', async () => {
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('not focused')) } })
    const w = await mountIt()
    await w.get('[data-testid="set-share"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="set-lifecycle-note"]').text()).toContain('The browser would not take it. The link is')
    expect(w.get('[data-testid="set-lifecycle-note"]').text()).toContain('?share=')
    // Not an error — nothing the reader did failed.
    expect(w.find('[data-testid="set-lifecycle-error"]').exists()).toBe(false)
  })
})

describe('work in this set', () => {
  beforeEach(() => resetCurrentSetForTests())
  afterEach(() => resetCurrentSetForTests())

  it('puts the slug on the profile’s preference', async () => {
    mockedCurrent.mockResolvedValue('saved')
    const w = await mountIt()
    await w.get('[data-testid="set-work-here"]').trigger('click')
    await flushPromises()
    expect(mockedCurrent).toHaveBeenCalledWith('infrastructure-access')
    // The control becomes the answer, and it is not a button any more.
    expect(w.find('[data-testid="set-work-here"]').exists()).toBe(false)
    const here = w.get('[data-testid="set-working-here"]')
    expect(here.text()).toBe('Working in this set ✓')
    expect(here.element.tagName).toBe('SPAN')
    // The bar and every "Mark" read this same state.
    expect(useCurrentSet().currentSlug.value).toBe('infrastructure-access')
    expect((await mountIt(row({ slug: 'another' }))).find('[data-testid="set-work-here"]').exists()).toBe(true)
  })

  it('is not offered on a set this reader cannot add to', async () => {
    for (const set of [row({ status: 'draft', owner: 'sam' }), row({ status: 'archived' })]) {
      expect((await mountIt(set)).find('[data-testid="set-work-here"]').exists()).toBe(false)
    }
  })

  it('degrades quietly when this build has no preference route', async () => {
    mockedCurrent.mockResolvedValue('unavailable')
    const w = await mountIt()
    await w.get('[data-testid="set-work-here"]').trigger('click')
    await flushPromises()
    expect(w.get('[data-testid="set-lifecycle-note"]').text()).toBe(
      'Your current set could not be remembered. Try again in a moment.',
    )
    expect(w.find('[data-testid="set-lifecycle-error"]').exists()).toBe(false)
  })
})

describe('in a row, rather than on the set’s own page', () => {
  it('trades the pill, Share and Work-in-this-set for Open — and Make my own copy on a published set', async () => {
    const draft = await mountIt(row(), true)
    expect(draft.find('[data-testid="set-standing"]').exists()).toBe(false)
    expect(draft.find('[data-testid="set-share"]').exists()).toBe(false)
    expect(draft.find('[data-testid="set-work-here"]').exists()).toBe(false)
    expect(draft.get('[data-testid="set-open"]').attributes('href')).toBe('/sets/infrastructure-access')
    expect(draft.find('[data-testid="set-fork"]').exists()).toBe(false)

    const published = await mountIt(row({ status: 'published', shareHref: undefined }), true)
    expect(published.get('[data-testid="set-fork"]').text()).toBe('Make my own copy')
  })

  it('copies a published set into a draft of your own, naming where it came from', async () => {
    mockedFork.mockResolvedValue({ slug: 'infrastructure-access-fork', name: 'Infrastructure access (my copy)' })
    const w = await mountIt(row({ status: 'published', shareHref: undefined }), true)
    await w.get('[data-testid="set-fork"]').trigger('click')
    await flushPromises()
    expect(mockedFork).toHaveBeenCalledTimes(1)
    expect(w.get('[data-testid="set-lifecycle-note"]').text()).toBe(
      'Copied as a private draft of your own: Infrastructure access (my copy).',
    )
    expect(w.emitted('forked')).toEqual([[{ slug: 'infrastructure-access-fork', name: 'Infrastructure access (my copy)' }]])
  })
})
