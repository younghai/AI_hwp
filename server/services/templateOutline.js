import fs from 'node:fs/promises'
import path from 'node:path'
import { createHttpError } from '../lib/errors.js'
import { pythonCmd, repoRoot, scriptsDir, workDirectory } from '../lib/paths.js'
import { runProcess } from '../lib/utils.js'
import { assertValidUpload } from '../lib/upload.js'
import { MAX_UPLOAD_BYTES } from '../../shared/limits.js'
import { normalizeTemplateOutline } from '../../shared/templateOutline.js'
import { logger } from '../lib/logger.js'

// 양식 구조 분석은 업로드된 HWPX 를 풀어 제목/본문 섹션을 읽는 Python 워커다.
// 실패해도 초안 생성은 계속되어야 하므로(아웃라인은 보조 정보) null 을 돌려준다.
const outlineScript = path.join(scriptsDir, 'template_outline.py')
const OUTLINE_TIMEOUT_MS = 15000

export async function analyzeTemplateOutline(file, { signal } = {}) {
  if (!file) throw createHttpError('원본 HWPX 양식을 업로드해 주세요.', 422)
  if (file.size > MAX_UPLOAD_BYTES) throw createHttpError('양식 파일이 너무 큽니다.', 413)
  assertValidUpload(file)

  await fs.mkdir(workDirectory, { recursive: true })
  const dir = await fs.mkdtemp(path.join(workDirectory, 'outline-'))
  const input = path.join(dir, 'source.hwpx')
  try {
    await fs.writeFile(input, file.buffer)
    const result = await runProcess(pythonCmd, [outlineScript, input], repoRoot, {
      timeoutMs: OUTLINE_TIMEOUT_MS,
      signal
    })
    if (!result.ok) {
      logger.warn(
        { reason: result.reason, stderr: String(result.stderr || '').slice(0, 400) },
        'template outline worker failed'
      )
      return null
    }
    let payload
    try {
      payload = JSON.parse(result.stdout)
    } catch {
      logger.warn('template outline worker returned non-JSON output')
      return null
    }
    return normalizeTemplateOutline(payload)
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}
