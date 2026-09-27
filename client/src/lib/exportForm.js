import { renderDiagramSvg } from './diagrams.js'
import { svgToPngBlob } from './rasterize.js'
import { MAX_DIAGRAMS } from '../../../shared/limits.js'

const RASTER_WORKERS = 3

function throwIfAborted(signal) {
  if (signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError')
}

export async function buildExportFormData({ draft, sourceFile, sourceInsight, docType, docFields, signal }) {
  const diagrams = draft.diagrams || []
  if (diagrams.length > MAX_DIAGRAMS) {
    throw new Error(`다이어그램은 최대 ${MAX_DIAGRAMS}개까지 생성할 수 있습니다.`)
  }
  throwIfAborted(signal)
  const formData = new FormData()
  formData.append('title', draft.title)
  formData.append('sections', JSON.stringify(draft.sections))
  formData.append('diagrams', JSON.stringify(draft.diagrams || []))
  formData.append('sourceFile', sourceFile)
  formData.append('sourceMode', sourceInsight.mode)
  formData.append('edited', String(Boolean(draft.edited)))  // edit-rate KPI (C4)
  if (docType) formData.append('docType', docType)
  // C1: send docFields so the server can fill label/value form-table cells
  // (e.g. 회의록 일시/참석자). Only when non-empty — otherwise a plain no-op.
  if (docFields && Object.keys(docFields).length) formData.append('docFields', JSON.stringify(docFields))

  // B1: rasterize each diagram to a PNG so the server embeds the exact
  // preview pixels (no cairosvg needed). A failure just omits that PNG —
  // the server then falls back to its own render.
  let cursor = 0
  const rasterized = new Array(diagrams.length)
  async function rasterWorker() {
    while (cursor < diagrams.length) {
      throwIfAborted(signal)
      const k = cursor
      cursor += 1
      try {
        const svg = renderDiagramSvg(diagrams[k])
        if (!svg) continue
        const blob = await svgToPngBlob(svg, undefined, undefined, signal)
        throwIfAborted(signal)
        rasterized[k] = blob
      } catch (err) {
        if (err.name === 'AbortError') throw err
        console.warn(`diagram ${k} 래스터화 실패 — 서버 렌더링으로 대체`, err)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(RASTER_WORKERS, diagrams.length) }, rasterWorker))
  rasterized.forEach((blob, k) => {
    if (blob) formData.append('diagramImages', blob, `diagram-${k}.png`)
  })

  return formData
}
