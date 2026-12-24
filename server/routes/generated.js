import { Router } from 'express'

import { requireSession } from '../lib/authGuard.js'
import { authorizeArtifact, authorizeGuestPreview } from '../lib/artifacts.js'
import { guestPreviewOwner, sessionPreviewOwner } from '../lib/guestPreview.js'
import { sendError } from '../lib/errors.js'

const router = Router()

router.get('/generated/:fileName', requireSession, async (req, res) => {
  try {
    const artifact = await authorizeArtifact(req.params.fileName, req.user, sessionPreviewOwner(req))
    if (!artifact) return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: '파일을 찾을 수 없습니다.' })
    return res.sendFile(artifact.filePath, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return sendError(res, error)
  }
})

router.get('/api/guest-preview/:fileName', async (req, res) => {
  try {
    const ownerId = sessionPreviewOwner(req) || guestPreviewOwner(req)
    const artifact = await authorizeGuestPreview(req.params.fileName, ownerId)
    if (!artifact) return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: '미리보기 파일을 찾을 수 없습니다.' })
    return res.sendFile(artifact.filePath, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return sendError(res, error)
  }
})

export default router
