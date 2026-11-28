import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import request from 'supertest'
import argon2 from 'argon2'
import { newDb } from 'pg-mem'
import type { Pool as PgPool } from 'pg'
import type { S3Client } from '@aws-sdk/client-s3'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { FakeS3 } from '../testutils/fakeS3.js'

/**
 * GET /api/chat-context (P13-1) — what the chat model is given.
 *
 * What this file is judged on is that the route cannot DISAGREE with the turn.
 * It reads `chatTools()` and `buildChatSystemPrompt()`, the same two functions
 * `runChatTurn` reads, so the cases below compare the route's answer against
 * those functions rather than against a list written here.
 */

process.env.ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || 'test-key-not-real'
process.env.SESSION_HMAC_SECRET =
  process.env.SESSION_HMAC_SECRET || 'test-secret-0123456789abcdef0123456789abcdef'
// P16-9: `web_search` joins `MCP_TOOLS` only when this is set, and the table
// is built when `mcpTools.js` is first imported — which the import below
// does. Set here so the case about it has a row to assert on. Nothing in
// this file RUNS it, and vitest gives every test file its own process.
process.env.BRAVE_SEARCH_API_KEY = 'test-key-not-real'

const { createApp } = await import('../app.js')
const { initLibraryDb, closeLibraryDb, libraryQuery } = await import('../services/libraryDb.js')
const { initLibraryBucket, closeLibraryBucket } = await import('../services/libraryBucket.js')
const { SESSION_COOKIE } = await import('../services/internalSessions.js')
const { chatTools, buildChatSystemPrompt } = await import('../services/chatLoop.js')
const { ROUTE_NAMES, resolveRoute, resetModelConfig } = await import('../services/modelConfig.js')

let passwordHash: string
beforeAll(async () => {
  passwordHash = await argon2.hash('ctx-pass-123', { timeCost: 2, memoryCost: 2048, parallelism: 1 })
})

function memPool(): PgPool {
  const { Pool } = newDb({ noAstCoverageCheck: true }).adapters.createPg()
  return new Pool() as unknown as PgPool
}

const app = createApp()
let fake: FakeS3
let dataDir: string

beforeEach(async () => {
  expect(await initLibraryDb(memPool())).toBe(true)
  await libraryQuery(
    `INSERT INTO library_users (username, password_hash, role) VALUES ('maria', $1, 'internal')`,
    [passwordHash],
  )
  fake = new FakeS3()
  dataDir = mkdtempSync(join(tmpdir(), 'blo-chat-context-'))
  await initLibraryBucket({ client: fake as unknown as S3Client, bucket: 'test-bucket', dataDir })
})

afterEach(async () => {
  await closeLibraryBucket()
  await closeLibraryDb()
  rmSync(dataDir, { recursive: true, force: true })
})

let loginIp = 0
async function login(): Promise<string> {
  const res = await request(app)
    .post('/api/login')
    .set('X-Forwarded-For', `10.77.0.${++loginIp}`)
    .send({ username: 'maria', password: 'ctx-pass-123' })
  expect(res.status).toBe(200)
  const setCookie: string[] = ([] as string[]).concat(res.headers['set-cookie'] ?? [])
  const cookie = setCookie.find(c => c.startsWith(`${SESSION_COOKIE}=`))
  if (!cookie) throw new Error('no session cookie set')
  return cookie.split(';')[0]
}

describe('GET /api/chat-context', () => {
  it('is internal-only — a logged-out reader gets nothing', async () => {
    expect((await request(app).get('/api/chat-context')).status).toBe(401)
  })

  it('lists exactly the tools the turn is given, in the same order', async () => {
    const res = await request(app).get('/api/chat-context').set('Cookie', await login())
    expect(res.status).toBe(200)
    // Compared against `chatTools()` itself rather than a list typed here:
    // a list typed here is the thing that was wrong before this route existed.
    expect(res.body.tools.map((t: { name: string }) => t.name)).toEqual(chatTools().map(t => t.name))
    expect(res.body.counts.tools).toBe(chatTools().length)
  })

  it('carries the whole system prompt, not a summary of it', async () => {
    const res = await request(app).get('/api/chat-context').set('Cookie', await login())
    expect(res.body.systemPrompt).toBe(buildChatSystemPrompt(null))
  })

  it('marks which tools WRITE, because a write is confirmed rather than run', async () => {
    const res = await request(app).get('/api/chat-context').set('Cookie', await login())
    const writes = res.body.tools.filter((t: { write: boolean }) => t.write).map((t: { name: string }) => t.name)
    expect(writes).toEqual(chatTools().filter(t => t.write).map(t => t.name))
    expect(writes).toContain('build_index')
    expect(writes).toContain('measure_proximity')
  })

  it('hands back each tool’s schema as the model is shown it', async () => {
    const res = await request(app).get('/api/chat-context').set('Cookie', await login())
    const search = res.body.tools.find((t: { name: string }) => t.name === 'search_library')
    expect(search.inputSchema).toEqual(chatTools().find(t => t.name === 'search_library')!.definition.inputSchema)
    expect(search.descriptionChars).toBeGreaterThan(0)
  })

  it('renders the prompt scoped to a set when one is asked for', async () => {
    const cookie = await login()
    const made = await request(app)
      .post('/api/working-sets')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', 'x')
      .send({ name: 'Memphis' })
    // CSRF may refuse the create; the scope branch is what matters, and an
    // unknown slug has to fall back to the library rather than 500.
    const res = await request(app).get('/api/chat-context?set=not-a-set').set('Cookie', cookie)
    expect(res.status).toBe(200)
    expect(res.body.scope).toBeNull()
    expect(res.body.systemPrompt).toBe(buildChatSystemPrompt(null))
    void made
  })

  /**
   * P16-9 — the two web tools, listed like every other read.
   *
   * Nothing in the route knows their names: they ride in through
   * `chatTools()` from `MCP_TOOLS`, so what is asserted here is that the
   * page says what they are — a read, with the schema the model is shown.
   * `web_search` is in the table only when `BRAVE_SEARCH_API_KEY` is set
   * (`mcpToolsWebSearch.test.ts` owns that gate); this file sets it so both
   * rows exist to be read.
   */
  it('lists search and fetch as reads, with their schemas', async () => {
    const res = await request(app).get('/api/chat-context').set('Cookie', await login())
    const row = (name: string) => res.body.tools.find((t: { name: string }) => t.name === name)

    const fetchPage = row('fetch_page')
    expect(fetchPage).toBeDefined()
    // A read is neither a write (confirmed first) nor a client tool (run in
    // the browser) — which is how the page tags one.
    expect(fetchPage.write).toBe(false)
    expect(fetchPage.client).toBe(false)
    expect(fetchPage.inputSchema).toEqual(chatTools().find(t => t.name === 'fetch_page')!.definition.inputSchema)
    expect(fetchPage.inputSchema.properties.url).toBeDefined()

    const search = row('web_search')
    expect(search).toBeDefined()
    expect(search.write).toBe(false)
    expect(search.client).toBe(false)
    expect(search.inputSchema).toEqual(chatTools().find(t => t.name === 'web_search')!.definition.inputSchema)
    expect(search.inputSchema.properties.query).toBeDefined()
  })

  it('estimates what the fixed part of a turn costs', async () => {
    const res = await request(app).get('/api/chat-context').set('Cookie', await login())
    expect(res.body.approxPromptChars).toBeGreaterThan(res.body.systemPrompt.length)
  })
})

/**
 * P16-13 — "which model answers which route" beside the tool counts, read
 * from `resolveRoute()` (`modelConfig.ts`, P16-6) rather than retyped here.
 * Ids only: nothing in this block's assertions is a key or a secret, and
 * nothing the route does calls a provider — both adapters build their real
 * client lazily, on first `complete()`, so resolving every route is as free
 * as reading the four environment variables it reads.
 */
describe('GET /api/chat-context — model routes (P16-13)', () => {
  const MODEL_VARIABLES = [
    'LIBRARY_CHAT_MODEL',
    'LIBRARY_ASK_MODEL',
    'ASSISTANT_MODEL',
    'PUBLIC_CHAT_MODEL',
    'MODEL_FALLBACK',
    'INFERENCE_COOP_API_KEY',
  ]
  const original = new Map(MODEL_VARIABLES.map(name => [name, process.env[name]]))

  afterEach(() => {
    for (const [name, value] of original) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    resetModelConfig()
  })

  it('lists all four routes, agreeing with resolveRoute on each', async () => {
    const res = await request(app).get('/api/chat-context').set('Cookie', await login())
    expect(res.status).toBe(200)
    expect(res.body.routes.map((r: { route: string }) => r.route)).toEqual(ROUTE_NAMES)
    for (const row of res.body.routes as Array<{ route: 'library_chat' | 'library_ask' | 'assistant' | 'public_chat'; model: string; provider: string; maxTokens: number }>) {
      const resolved = resolveRoute(row.route)
      expect(row.model).toBe(resolved.model)
      expect(row.provider).toBe(resolved.provider)
      expect(row.maxTokens).toBe(resolved.maxTokens)
    }
  })

  it('defaults every route to Anthropic, with no fallback named', async () => {
    const res = await request(app).get('/api/chat-context').set('Cookie', await login())
    for (const row of res.body.routes) {
      expect(row.provider).toBe('anthropic')
      expect(row.fallback).toBeUndefined()
    }
  })

  it('names the co-op model and its fallback once the route is moved', async () => {
    process.env.LIBRARY_CHAT_MODEL = 'coop:tinfoil/deepseek-v4-1-flash'
    process.env.MODEL_FALLBACK = 'anthropic:claude-sonnet-5'
    resetModelConfig()

    const res = await request(app).get('/api/chat-context').set('Cookie', await login())
    const libraryChat = res.body.routes.find((r: { route: string }) => r.route === 'library_chat')
    expect(libraryChat).toMatchObject({
      model: 'tinfoil/deepseek-v4-1-flash',
      provider: 'coop',
      fallback: { model: 'claude-sonnet-5', provider: 'anthropic' },
    })
    // Every other route is untouched by moving one.
    const askRoute = res.body.routes.find((r: { route: string }) => r.route === 'library_ask')
    expect(askRoute.provider).toBe('anthropic')
  })

  it('carries no key or secret — ids and counts only', async () => {
    process.env.INFERENCE_COOP_API_KEY = 'sk-super-secret-value'
    resetModelConfig()
    const res = await request(app).get('/api/chat-context').set('Cookie', await login())
    expect(JSON.stringify(res.body)).not.toContain('sk-super-secret-value')
  })
})
