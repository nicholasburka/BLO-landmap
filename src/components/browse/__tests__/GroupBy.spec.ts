import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'
import GroupBy from '../GroupBy.vue'

const OPTIONS = [
  { id: 'organization', label: 'Publisher' },
  { id: 'topic', label: 'Topic' },
  { id: 'type', label: 'Type' },
]

function mountIt(modelValue = 'organization') {
  return mount(GroupBy, { props: { modelValue, options: OPTIONS, label: 'Group the datasets by' } })
}

describe('GroupBy (UX audit 2026-11-27)', () => {
  it('offers every grouping in one menu, the one in use selected', () => {
    const w = mountIt()
    expect(w.findAll('option').map(o => o.text())).toEqual(['Publisher', 'Topic', 'Type'])
    expect((w.get('[data-testid="group-select"]').element as HTMLSelectElement).value).toBe('organization')
    expect(w.text()).toContain('Grouped by')
  })

  it('asks for the grouping that was chosen', async () => {
    const w = mountIt()
    await w.get('[data-testid="group-select"]').setValue('topic')
    expect(w.emitted('update:modelValue')).toEqual([['topic']])
  })

  it('says what it is choosing, for a screen reader', () => {
    expect(mountIt().get('[data-testid="group-select"]').attributes('aria-label')).toBe('Group the datasets by')
  })
})
