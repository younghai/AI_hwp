import { Router } from 'express'
import fs from 'fs/promises'
import path from 'path'
import { buildHwpx } from '../services/hwpxBuilder.js'
import { sendError, createHttpError } from '../lib/errors.js'
import { requireSession } from '../lib/authGuard.js'
import { artifactOwnerId, registerArtifact, removeArtifactMetadata } from '../lib/artifacts.js'
import { generatedDirectory } from '../lib/paths.js'
import { requestAbortSignal } from '../lib/requestAbort.js'
import { createBoundedMultipart } from '../lib/multipart.js'
import {
  MAX_DIAGRAMS,
  MAX_DIAGRAM_PNG_BYTES,
  MAX_EXPORT_BYTES,
  MAX_UPLOAD_BYTES
} from '../../shared/limits.js'

const router = Router()
const uploadExportFiles = createBoundedMultipart({
  fileFields: [
    { name: 'sourceFile', maxCount: 1, maxBytes: MAX_UPLOAD_BYTES },
    { name: 'diagramImages', maxCount: MAX_DIAGRAMS, maxBytes: MAX_DIAGRAM_PNG_BYTES }
  ],
  totalBytes: MAX_EXPORT_BYTES,
  maxFields: 8
})

// docFields arrives as a JSON string in the multipart body. A malformed payload
// degrades to undefined (the worker just skips label/value fill) rather than
// failing the export — the section bodies are the critical content.
function parseDocFields(raw) {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw)
    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : undefined
  } catch {
    return undefined
  }
}

router.post('/api/export-hwpx', requireSession, uploadExportFiles, async (req, res) => {
  let generatedFileName = null
  try {
    const ownerId = artifactOwnerId(req.user)
    if (!ownerId) throw createHttpError('문서 소유자를 확인할 수 없습니다.', 401)
    const signal = requestAbortSignal(req, res)
    const result = await buildHwpx({
      title: String(req.body?.title || '').trim(),
      sourceMode: String(req.body?.sourceMode || '').trim(),
      sourceFile: req.files?.sourceFile?.[0] || null,
      diagramImages: req.files?.diagramImages || [],
      rawSections: req.body?.sections || '',
      rawDiagrams: req.body?.diagrams || '[]',
      docType: String(req.body?.docType || '').trim() || undefined,
      docFields: parseDocFields(req.body?.docFields),
      edited: req.body?.edited === 'true',
      signal
    })
    generatedFileName = result.fileName
    await registerArtifact({ fileName: result.fileName, ownerId, kind: 'generated-hwpx' })
    res.json({ ok: true, ...result })
  } catch (error) {
    if (generatedFileName) {
      await Promise.all([
        fs.rm(path.join(generatedDirectory, generatedFileName), { force: true }),
        removeArtifactMetadata(generatedFileName)
      ]).catch(() => {})
    }
    sendError(res, error)
  }
})

export default router
