import { Router } from 'express'
import { queryHaiku } from '../services/haiku.js'
import { listInternalLayers } from '../services/internalLayers.js'
import { isLibraryEnabled } from '../services/libraryDb.js'
import { settleReservation } from '../middleware/budget.js'
import { recordUsage, hashIp } from '../services/usageStore.js'
import { costUsd } from '../services/modelPrices.js'
import { extractThemes } from '../prompt/themes.js'

const router = Router()

router.post('/api/query', async (req, res) => {
  const { prompt } = req.body

  if (!prompt || typeof prompt !== 'string') {
    res.status(400).json({ error: 'Prompt is required' })
    return
  }

  if (prompt.length > 500) {
    res.status(400).json({ error: 'Prompt must be under 500 characters' })
    return
  }

  const clientIp = (res.locals.clientIp as string) || 'unknown'
  const reserved = (res.locals.budgetReservation as number) || 0
  const tier = (res.locals.authTier as string) || 'normal'
  const themes = extractThemes(prompt)
  const start = Date.now()
  try {
    const internal = res.locals.internalUser && isLibraryEnabled() ? await listInternalLayers().catch(() => []) : []
    const result = await queryHaiku(prompt.trim(), internal)
    settleReservation(clientIp, reserved, result.usedTokens)
    recordUsage({
      ts: start,
      path: '/api/query',
      status: 200,
      durationMs: Date.now() - start,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      tier,
      themes,
      ipHash: hashIp(clientIp),
      model: result.served.servedModel,
      provider: result.served.servedProvider,
      cacheReadTokens: result.usage.cacheRead,
      reasoningTokens: result.usage.reasoning,
      costUsd: costUsd(result.served.servedModel, result.usage),
    })
    res.json(result.response)
  } catch (err) {
    settleReservation(clientIp, reserved, 0)
    recordUsage({
      ts: start,
      path: '/api/query',
      status: 502,
      durationMs: Date.now() - start,
      inputTokens: 0,
      outputTokens: 0,
      tier,
      themes,
      ipHash: hashIp(clientIp),
    })
    console.error('Query error:', err)
    res.status(502).json({ error: 'Service temporarily unavailable' })
  }
})

export default router
