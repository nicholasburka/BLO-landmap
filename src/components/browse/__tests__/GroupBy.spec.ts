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

/** DW-9: the Order select is an optional companion — the docs browser mounts
 *  this component with no `order` props and must keep seeing only "Grouped
 *  by". */
describe('GroupBy’s optional Order companion (DW-9)', () => {
  const ORDER_OPTIONS = [
    { id: '', label: 'Catalog order' },
    { id: 'newest', label: 'Newest data first' },
  ]

  it('renders no order select when no orderOptions are given', () => {
    const w = mountIt()
    expect(w.find('[data-testid="order-select"]').exists()).toBe(false)
  })

  it('offers the order choices, the one in use selected', () => {
    const w = mount(GroupBy, {
      props: { modelValue: 'organization', options: OPTIONS, label: 'Group the datasets by', order: 'newest', orderOptions: ORDER_OPTIONS },
    })
    expect(w.findAll('[data-testid="order-select"] option').map(o => o.text())).toEqual(['Catalog order', 'Newest data first'])
    expect((w.get('[data-testid="order-select"]').element as HTMLSelectElement).value).toBe('newest')
    expect(w.text()).toContain('Ordered by')
  })

  it('asks for the order that was chosen', async () => {
    const w = mount(GroupBy, {
      props: { modelValue: 'organization', options: OPTIONS, label: 'Group the datasets by', order: '', orderOptions: ORDER_OPTIONS },
    })
    await w.get('[data-testid="order-select"]').setValue('newest')
    expect(w.emitted('update:order')).toEqual([['newest']])
  })
})
