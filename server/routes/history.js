import { Router } from 'express'
import { requireSession } from '../lib/authGuard.js'
import { sendError } from '../lib/errors.js'
import { listAuthorizedArtifacts } from '../lib/artifacts.js'
import { sessionPreviewOwner } from '../lib/guestPreview.js'

const router = Router()
const MAX_HISTORY = 20

router.get('/api/history', requireSession, async (req, res) => {
  try {
    const artifacts = await listAuthorizedArtifacts(req.user, {
      limit: MAX_HISTORY, extension: '.hwpx', previewOwnerId: sessionPreviewOwner(req)
    })
    const items = artifacts
      .map((artifact) => ({
        fileName: artifact.fileName,
        downloadUrl: `/generated/${encodeURIComponent(artifact.fileName)}`,
        sizeKb: Math.max(1, Math.round(artifact.stat.size / 1024)),
        createdAt: new Date(artifact.stat.mtimeMs).toISOString()
      }))

    res.json({ ok: true, items })
  } catch (error) {
    sendError(res, error)
  }
})

export default router
