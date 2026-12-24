import { Router } from 'express'
import { sendError } from '../lib/errors.js'
import { requireSession } from '../lib/authGuard.js'
import { decodeOriginalName } from '../lib/upload.js'
import { MAX_UPLOAD_BYTES } from '../../shared/limits.js'
import { createBoundedMultipart } from '../lib/multipart.js'
import { requestAbortSignal } from '../lib/requestAbort.js'
import { analyzeTemplateOutline } from '../services/templateOutline.js'

const router = Router()

const uploadOutlineFile = createBoundedMultipart({
  fileFields: [{ name: 'file', maxCount: 1, maxBytes: MAX_UPLOAD_BYTES }],
  totalBytes: MAX_UPLOAD_BYTES + 64 * 1024,
  maxFields: 0,
  singleField: 'file'
})

// 업로드 직후 양식의 본문 구조(제목/섹션/본문 단락 수)를 돌려준다. 분석 실패는
// HTTP 200 + ok:false — 클라이언트는 아웃라인 없이 기존 휴리스틱으로 계속한다.
router.post('/api/template-outline', requireSession, uploadOutlineFile, async (req, res) => {
  const signal = requestAbortSignal(req, res)
  try {
    const file = req.file
    if (!file) return res.status(400).json({ ok: false, error: '파일이 없습니다.' })
    file.originalname = decodeOriginalName(file.originalname)
    if (!file.originalname.toLowerCase().endsWith('.hwpx')) {
      return res.json({ ok: false, reason: 'unsupported' })
    }

    const outline = await analyzeTemplateOutline(file, { signal })
    if (signal.aborted) return
    if (!outline) return res.json({ ok: false, reason: 'unmappable' })
    res.json({ ok: true, outline })
  } catch (error) {
    if (signal.aborted) return
    sendError(res, error)
  }
})

export default router
