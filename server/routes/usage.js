import { Router } from 'express'
import { sendError } from '../lib/errors.js'
import { requireSession, tokenOwnerKey } from '../lib/authGuard.js'
import { usageStore } from '../lib/usageStore.js'

const router = Router()

// 로그인 사용자(로컬 모드는 단일 로컬 버킷)의 최근 24시간 AI 사용량과 한도 여유.
router.get('/api/usage', requireSession, (req, res) => {
  try {
    res.json({ ok: true, usage: usageStore.getSummary(tokenOwnerKey(req.user)) })
  } catch (error) {
    sendError(res, error)
  }
})

export default router
