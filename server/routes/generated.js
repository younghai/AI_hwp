import { Router } from 'express'

import { requireSession } from '../lib/authGuard.js'
import { authorizeArtifact } from '../lib/artifacts.js'
import { sendError } from '../lib/errors.js'

const router = Router()

router.get('/generated/:fileName', requireSession, async (req, res) => {
  try {
    const artifact = await authorizeArtifact(req.params.fileName, req.user)
    if (!artifact) return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: '파일을 찾을 수 없습니다.' })
    return res.sendFile(artifact.filePath, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return sendError(res, error)
  }
})

export default router
