import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import request from 'supertest'

process.env.SESSION_HMAC_SECRET =
  process.env.SESSION_HMAC_SECRET || 'test-secret-0123456789abcdef0123456789abcdef'

const { createApp } = await import('../app.js')
const { createToken } = await import('../middleware/auth.js')
const { listingsQuery, _resetListingsCache } = await import('./listings.js')

const app = createApp()
const auth = () => ({ Authorization: `Bearer ${createToken()}` })

describe('listingsQuery', () => {
  it('takes a city and state, and fixes everything else', () => {
    const p = listingsQuery({ city: 'Memphis', state: 'tn', limit: '500', propertyType: 'Condo' })!
    expect(Object.fromEntries(p)).toEqual({ city: 'Memphis', state: 'TN', propertyType: 'Land', status: 'Active', limit: '60' })
  })

  it('takes a point, rounded, with the fixed radius', () => {
    const p = listingsQuery({ lat: '35.14953', lng: '-90.04898', radius: '5000' })!
    expect(Object.fromEntries(p)).toMatchObject({ latitude: '35.150', longitude: '-90.049', radius: '100', limit: '60' })
  })

  it('refuses a place it cannot read', () => {
    expect(listingsQuery({})).toBeNull()
    expect(listingsQuery({ lat: '91', lng: '0' })).toBeNull()
    expect(listingsQuery({ lat: 'x', lng: '0' })).toBeNull()
    expect(listingsQuery({ city: 'Memphis' })).toBeNull()
    expect(listingsQuery({ city: 'Memphis&limit=500', state: 'TN' })).toBeNull()
    expect(listingsQuery({ city: ['a', 'b'], state: 'TN' })).toBeNull()
  })
})

describe('GET /api/listings', () => {
  const fetchMock = vi.fn()
  beforeEach(() => {
    _resetListingsCache()
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    process.env.RENTCAST_API_KEY = 'rentcast-key-not-real'
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    delete process.env.RENTCAST_API_KEY
  })

  it('is closed without the session token', async () => {
    const res = await request(app).get('/api/listings?lat=35&lng=-90')
    expect(res.status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('asks RentCast with the server’s key and hands back the rows', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify([{ id: 'a' }]), { status: 200 }))
    const res = await request(app).get('/api/listings?lat=35&lng=-90').set(auth())
    expect(res.status).toBe(200)
    expect(res.body).toEqual([{ id: 'a' }])
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toMatch(/^https:\/\/api\.rentcast\.io\/v1\/listings\/sale\?latitude=35\.000&longitude=-90\.000&radius=100/)
    expect(init.headers['X-Api-Key']).toBe('rentcast-key-not-real')
    // The key never comes back.
    expect(JSON.stringify(res.body) + JSON.stringify(res.headers)).not.toContain('rentcast-key-not-real')
  })

  it('answers the same search from its cache', async () => {
    fetchMock.mockResolvedValue(new Response('[]', { status: 200 }))
    await request(app).get('/api/listings?city=Memphis&state=TN').set(auth())
    await request(app).get('/api/listings?city=Memphis&state=TN').set(auth())
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('says 400 for no place, 503 with no key and 502 when RentCast fails — without leaking why', async () => {
    expect((await request(app).get('/api/listings').set(auth())).status).toBe(400)
    fetchMock.mockResolvedValue(new Response('{"message":"bad key rentcast-key-not-real"}', { status: 401 }))
    const failed = await request(app).get('/api/listings?lat=1&lng=1').set(auth())
    expect(failed.status).toBe(502)
    expect(JSON.stringify(failed.body)).not.toContain('rentcast-key-not-real')
    delete process.env.RENTCAST_API_KEY
    expect((await request(app).get('/api/listings?lat=2&lng=2').set(auth())).status).toBe(503)
  })
})
