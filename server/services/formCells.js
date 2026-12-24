import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHttpError } from '../lib/errors.js'
import { generatedDirectory, pythonCmd, repoRoot, scriptsDir, workDirectory } from '../lib/paths.js'
import { assertValidUpload, decodeOriginalName } from '../lib/upload.js'
import { runProcess, slugify } from '../lib/utils.js'
import { validateHwpx } from './validator.js'

// The analysis and fill operations use the same worker and address scheme.
export async function processFormCells(file, { rawPatch, signal } = {}) {
  if (!file) throw createHttpError('원본 HWPX 양식을 업로드해 주세요.', 422)
  const originalName = decodeOriginalName(file.originalname)
  if (!originalName.toLowerCase().endsWith('.hwpx')) throw createHttpError('칸 지정 입력에는 HWPX 양식이 필요합니다.', 415)
  assertValidUpload(file)
  const filling = rawPatch !== undefined
  await fs.mkdir(workDirectory, { recursive: true })
  const dir = await fs.mkdtemp(path.join(workDirectory, 'form-'))
  const input = path.join(dir, 'source.hwpx')
  let output
  let completed = false
  try {
    await fs.writeFile(input, file.buffer)
    const args = [path.join(scriptsDir, 'form_cells.py'), input]
    const fileName = `${slugify(path.parse(originalName).name).slice(0, 65) || 'form'}-${crypto.randomUUID()}.hwpx`
    if (filling) {
      if (typeof rawPatch !== 'string' || !rawPatch) throw createHttpError('변경할 칸을 선택해 주세요.', 422)
      const patchFile = path.join(dir, 'changes.json')
      await fs.writeFile(patchFile, rawPatch)
      output = path.join(generatedDirectory, fileName)
      args.push('--patch', patchFile, '--output', output)
    }
    const result = await runProcess(pythonCmd, args, repoRoot, { signal })
    let payload
    try { payload = JSON.parse(result.stdout) } catch { /* truncated or failed worker */ }
    if (!result.ok || !payload) {
      if (result.reason === 'exit 3' && payload?.error) {
        const error = createHttpError(payload.error, 500)
        error.code = 'FORM_OUTPUT_MISMATCH'
        throw error
      }
      if (result.reason === 'exit 2' && payload?.error) throw createHttpError(payload.error, 422)
      throw createHttpError('양식의 입력 칸을 처리하지 못했습니다.', 500)
    }
    if (!filling) return payload
    if (!Array.isArray(payload.changedCells) || !payload.changedCells.length ||
        !Number.isSafeInteger(payload.verifiedCellCount) || payload.verifiedCellCount < payload.changedCells.length) {
      throw createHttpError('저장한 파일의 입력 칸 검증 결과를 확인할 수 없습니다.', 500)
    }
    const validation = await validateHwpx(output, { signal })
    if (!validation.ok) throw createHttpError('생성된 양식이 형식 검증을 통과하지 못했습니다.', 422)
    completed = true
    return {
      fileName, downloadUrl: `/generated/${fileName}`, templateMode: 'form-fill',
      changedCells: payload.changedCells, verifiedCellCount: payload.verifiedCellCount, validation,
      message: `선택한 ${payload.changedCells.length}개 칸에 입력했습니다.`
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
    if (output && !completed) await fs.rm(output, { force: true })
  }
}
