import fs from 'fs/promises'
import path from 'path'
import crypto from 'crypto'
import { createHttpError } from '../lib/errors.js'
import { repoRoot, scriptsDir, generatedDirectory, workDirectory, pythonCmd } from '../lib/paths.js'
import { runProcess, slugify } from '../lib/utils.js'
import { decodeOriginalName, assertValidUpload } from '../lib/upload.js'
import { parseSectionsPayload } from '../lib/sections.js'
import { resolveDocFieldValues } from '../../shared/docTypes.js'
import { MAX_DIAGRAM_PNG_BYTES } from '../../shared/limits.js'
import { validateHwpx } from './validator.js'
import { convertHwpToHwpx, isHwpConverterAvailable } from './hwpConvert.js'
import { logger } from '../lib/logger.js'
import { record } from '../lib/metrics.js'

const buildScript = path.join(scriptsDir, 'build_hwpx.py')

// 이 서비스가 두 디렉토리의 쓰기 주체이므로 생성도 여기서 보장한다
// (경로 상수 자체는 lib/paths.js 가 단일 출처).
await fs.mkdir(generatedDirectory, { recursive: true })
await fs.mkdir(workDirectory, { recursive: true })

// Map build_hwpx.py's structured stdout error (see its _emit_error) to a
// user-safe message + HTTP status. Falls back to a generic message so raw
// tracebacks never reach the client (CLAUDE.md R4).
const WORKER_ERROR_STATUS = {
  TEMPLATE_NOT_FOUND: 422,
  SECTIONS_PARSE_ERROR: 422,
  UNSUPPORTED_SECTION_LAYOUT: 422,
  TABLE_VERIFICATION_FAILED: 500,
  BUILD_FAILED: 500
}

function parseWorkerError(stdout) {
  const line = String(stdout || '')
    .split('\n')
    .find((l) => l.startsWith('HWPX_BUILD_ERROR '))
  if (line) {
    try {
      const parsed = JSON.parse(line.slice('HWPX_BUILD_ERROR '.length))
      if (parsed && typeof parsed.message === 'string') {
        return {
          message: parsed.message,
          status: WORKER_ERROR_STATUS[parsed.error_code] || 500,
          code: parsed.error_code || 'HWPX_BUILD_FAILED'
        }
      }
    } catch {
      /* fall through to generic */
    }
  }
  return {
    message: 'HWPX 생성에 실패했습니다. 잠시 후 다시 시도해 주세요.',
    status: 500,
    code: 'HWPX_BUILD_FAILED'
  }
}

function codedHttpError(message, statusCode, code) {
  const error = createHttpError(message, statusCode)
  error.code = code
  return error
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47])

// Persist client pre-rendered diagram PNGs to the work dir and attach each one's
// path to the matching diagram entry in `combined` (review B1). The client names
// each upload `diagram-{k}.png`, k indexing its diagram list; the k-th diagram
// entry (in order) gets `_pngPath`, so the Python worker embeds those exact bytes
// (preview == download) with no cairosvg needed. Returns the written paths for
// cleanup. Rejects non-PNG or oversized uploads defensively.
async function attachDiagramPngs(combined, diagramImages, workDirPath) {
  const written = []
  if (!Array.isArray(diagramImages) || !diagramImages.length) return written

  try {
    const diagrams = combined.filter((entry) => entry?._diagram === true)
    const pngByIndex = new Map()
    for (const img of diagramImages) {
      const match = /^diagram-(\d+)\.png$/i.exec(img?.originalname || '')
      if (!match || !img.buffer) continue
      const index = Number(match[1])
      if (!diagrams[index] || diagrams[index]._tableRows) continue
      if (img.buffer.length > MAX_DIAGRAM_PNG_BYTES) continue
      if (!img.buffer.subarray(0, 4).equals(PNG_SIGNATURE)) continue
      const p = path.join(workDirPath, `${crypto.randomUUID()}-diagram.png`)
      written.push(p)
      await fs.writeFile(p, img.buffer)
      pngByIndex.set(index, p)
    }
    for (const [index, pngPath] of pngByIndex) diagrams[index]._pngPath = pngPath
    return written
  } catch (error) {
    for (const pngPath of written) await fs.unlink(pngPath).catch(() => {})
    throw error
  }
}

export async function buildHwpx({ title, sourceMode, sourceFile, diagramImages = [], rawSections, rawDiagrams, docType, docFields, edited = false, signal }) {
  if (!title) throw createHttpError('제목이 비어 있습니다.', 422)

  if (sourceFile) {
    sourceFile.originalname = decodeOriginalName(sourceFile.originalname)
    assertValidUpload(sourceFile)
  }

  // Unpredictable, collision-free output name (review BE-04/BE-12). The slug is
  // kept as a human hint; the UUID prevents enumeration and same-ms collisions.
  const outputName = `${slugify(title) || 'generated'}-${crypto.randomUUID()}.hwpx`
  const outputPath = path.join(generatedDirectory, outputName)

  let templatePath = null
  let uploadedHwpPath = null
  let templateMode = 'generated'
  const sourceDocumentName = (sourceFile?.originalname || 'uploaded-document').normalize('NFC')
  let sectionsJsonPath = null
  let docFieldsJsonPath = null
  let diagramPngPaths = []
  let completed = false
  const reportJsonPath = path.join(workDirectory, `${crypto.randomUUID()}-report.json`)

  try {
    if (sourceFile && sourceFile.originalname.toLowerCase().endsWith('.hwpx')) {
      // Uploaded original goes to the private work dir, never the served dir.
      const uploadPath = path.join(workDirectory, `${crypto.randomUUID()}.hwpx`)
      templatePath = uploadPath
      await fs.writeFile(uploadPath, sourceFile.buffer)
      templateMode = 'hwpx'
    } else if (sourceFile && sourceFile.originalname.toLowerCase().endsWith('.hwp')) {
      if (!isHwpConverterAvailable()) {
        throw codedHttpError('HWP 양식 변환기를 사용할 수 없습니다.', 503, 'HWP_CONVERTER_UNAVAILABLE')
      }
      uploadedHwpPath = path.join(workDirectory, `${crypto.randomUUID()}.hwp`)
      await fs.writeFile(uploadedHwpPath, sourceFile.buffer)
      templatePath = await convertHwpToHwpx(uploadedHwpPath, workDirectory, { signal })
      if (!templatePath) {
        throw codedHttpError('업로드한 HWP 양식을 변환하지 못했습니다. HWPX로 저장한 뒤 다시 업로드해 주세요.', 422, 'HWP_TEMPLATE_CONVERSION_FAILED')
      }
      templateMode = 'converted-hwp'
    }

    if (!sourceFile && sourceMode === 'hwpx-template') {
      throw createHttpError('HWPX 양식 기반으로 내보내려면 원본 파일이 필요합니다.', 422)
    }

    const combined = parseSectionsPayload(rawSections, rawDiagrams, {
      onDiagramWarning: (err) => logger.warn({ err: err.message }, 'diagrams JSON parse failed — proceeding without diagrams')
    })
    const requestedDiagrams = combined?.filter((entry) => entry?._diagram === true) || []
    const requestedDiagramCount = requestedDiagrams.length
    if (combined) {
      diagramPngPaths = await attachDiagramPngs(combined, diagramImages, workDirectory)
      sectionsJsonPath = path.join(workDirectory, `${crypto.randomUUID()}-sections.json`)
      await fs.writeFile(sectionsJsonPath, JSON.stringify(combined), 'utf-8')
    }

    const resolvedFields = resolveDocFieldValues(docType, docFields)
    if (resolvedFields.length) {
      docFieldsJsonPath = path.join(workDirectory, `${crypto.randomUUID()}-docfields.json`)
      await fs.writeFile(docFieldsJsonPath, JSON.stringify(resolvedFields), 'utf-8')
    }

    // Diagram embed report (review D2): the worker writes requested/embedded/skipped
    // here so we can surface "N/M개 반영" and warn on silent drops.
    const args = [
      buildScript,
      '--template', 'gonmun',
      '--output', outputPath,
      '--title', title,
      '--source-document', sourceDocumentName,
      '--report-json', reportJsonPath
    ]
    if (templatePath) args.push('--template-file', templatePath)
    if (sectionsJsonPath) args.push('--sections-json', sectionsJsonPath)
    if (docFieldsJsonPath) args.push('--doc-fields', docFieldsJsonPath)

    // macOS: Homebrew의 libcairo 는 dyld 기본 검색 경로 밖에 있어
    // cairosvg(다이어그램 PNG 변환)가 못 찾는다 → fallback 경로 주입
    const pythonEnv = process.platform === 'darwin'
      ? {
          DYLD_FALLBACK_LIBRARY_PATH: ['/opt/homebrew/lib', '/usr/local/lib', process.env.DYLD_FALLBACK_LIBRARY_PATH]
            .filter(Boolean)
            .join(':')
        }
      : undefined

    const buildStarted = Date.now()
    const result = await runProcess(pythonCmd, args, repoRoot, { env: pythonEnv, signal })
    let diagramReport = null
    let fieldWarnings = []
    try {
      const { fieldWarnings: warnings = [], ...diagrams } = JSON.parse(await fs.readFile(reportJsonPath, 'utf-8'))
      diagramReport = diagrams
      fieldWarnings = Array.isArray(warnings) ? warnings : []
    } catch {
      diagramReport = null
    }
    record('hwpx_build', { ok: result.ok, ms: Date.now() - buildStarted })

    if (!result.ok) {
      // Clean up any partially-written output so it is never served (review PY-03).
      await fs.unlink(outputPath).catch(() => {})
      const { message, status, code } = parseWorkerError(result.stdout)
      if (result.stderr) logger.error({ stderr: result.stderr.slice(0, 1200) }, 'build_hwpx worker failed')
      throw codedHttpError(message, status, code)
    }

    if (requestedDiagramCount > 0 && (
      !diagramReport ||
      diagramReport.requestedCount !== requestedDiagramCount ||
      diagramReport.embeddedCount !== requestedDiagramCount ||
      requestedDiagrams.some((spec, index) => spec._tableRows && (
        diagramReport.embedded?.[index]?.type !== spec.type ||
        diagramReport.embedded[index].verifiedRowCount !== spec.data.length
      ))
    )) {
      throw codedHttpError(
        '요청한 다이어그램을 문서에 모두 반영하지 못했습니다.',
        422,
        'HWPX_DIAGRAM_INCOMPLETE'
      )
    }

    // Edit rate (review C4): on a successful build, `ok` counts drafts the user
    // edited before building, `fail` counts unedited — so ok/total = edit rate, a
    // signal of how often the AI's first output needs manual fixing.
    record('draft_edited', { ok: Boolean(edited) })

    // v4: 생성된 HWPX 에 대해 native + polaris 검증 실행.
    // docType 이 지정되면 v4/specs/<docType>.json 으로 polaris 규칙 적용.
    const validation = await validateHwpx(outputPath, { docType, signal, fieldWarnings })
    if (!validation.ok) {
      throw codedHttpError(
        '생성된 문서가 형식 검증을 통과하지 못했습니다.',
        500,
        'HWPX_VALIDATION_FAILED'
      )
    }
    const message = templateMode === 'converted-hwp'
      ? '업로드한 HWP 양식을 HWPX로 변환해 새 문서를 생성했습니다.'
      : templateMode === 'hwpx'
        ? '업로드한 HWPX 양식을 기준으로 새 문서를 생성했습니다.'
        : '업로드한 문서 내용을 바탕으로 기본 HWPX 양식의 새 문서를 생성했습니다.'

    completed = true
    return {
      fileName: outputName,
      downloadUrl: `/generated/${outputName}`,
      message,
      templateMode,
      validation,
      diagramReport
    }
  } finally {
    if (templatePath) await fs.unlink(templatePath).catch(() => {})
    if (uploadedHwpPath) await fs.unlink(uploadedHwpPath).catch(() => {})
    if (sectionsJsonPath) await fs.unlink(sectionsJsonPath).catch(() => {})
    if (docFieldsJsonPath) await fs.unlink(docFieldsJsonPath).catch(() => {})
    await fs.unlink(reportJsonPath).catch(() => {})
    for (const pngPath of diagramPngPaths) await fs.unlink(pngPath).catch(() => {})
    if (!completed) await fs.unlink(outputPath).catch(() => {})
  }
}
