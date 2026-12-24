import { Router } from 'express'
import { buildDraftWithAI, regenerateSectionWithAI } from '../services/draft.js'
import { sendError } from '../lib/errors.js'
import { currentUser, requireSession, tokenOwnerKey } from '../lib/authGuard.js'
import { record } from '../lib/metrics.js'
import { requestAbortSignal } from '../lib/requestAbort.js'

const router = Router()

function allowDemoOrRequireSession(req, res, next) {
  if (req.body?.aiProvider !== 'mock') return requireSession(req, res, next)
  req.user = currentUser(req)
  return next()
}

router.post('/api/generate-draft', allowDemoOrRequireSession, async (req, res) => {
  const signal = requestAbortSignal(req, res)
  try {
    const draft = await buildDraftWithAI(req.body || {}, { userKey: tokenOwnerKey(req.user), signal })
    if (signal.aborted) return
    res.json({ ok: true, draft })
  } catch (error) {
    if (signal.aborted) return
    sendError(res, error)
  }
})

// Streaming variant (review B2): emits SSE progress events (phase/attempt/elapsed)
// during generation, then a final `result` or `error` event.
router.post('/api/generate-draft/stream', allowDemoOrRequireSession, async (req, res) => {
  const signal = requestAbortSignal(req, res)
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  })
  const started = Date.now()
  const send = (event, data) => {
    if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }
  try {
    const draft = await buildDraftWithAI(req.body || {}, {
      onProgress: (evt) => send('progress', { ...evt, elapsedMs: Date.now() - started }),
      userKey: tokenOwnerKey(req.user),
      signal
    })
    send('result', { ok: true, draft })
  } catch (error) {
    if (!signal.aborted) send('error', { ok: false, code: error.code || 'INTERNAL_ERROR', error: error.message || '초안 생성에 실패했습니다.' })
  } finally {
    if (!res.writableEnded && !res.destroyed) res.end()
  }
})

router.post('/api/regenerate-section', allowDemoOrRequireSession, async (req, res) => {
  // Section-regenerate rate is a prompt-quality signal (review C4): a high rate
  // vs. ai_draft count means users often reject the first section output.
  const started = Date.now()
  const signal = requestAbortSignal(req, res)
  try {
    const { body, usage } = await regenerateSectionWithAI(req.body || {}, { userKey: tokenOwnerKey(req.user), signal })
    if (signal.aborted) return
    record('section_regenerate', { ok: true, ms: Date.now() - started })
    res.json({ ok: true, body, ...(usage ? { usage } : {}) })
  } catch (error) {
    record('section_regenerate', { ok: false, ms: Date.now() - started })
    if (signal.aborted) return
    sendError(res, error)
  }
})

export default router
