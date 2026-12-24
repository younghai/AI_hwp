import { renderDiagramSvg } from './diagrams.js'
import { svgToPngBlob } from './rasterize.js'
import { MAX_DIAGRAMS } from '../../../shared/limits.js'
import { isEditableDiagram } from '../../../shared/diagramTables.js'

const RASTER_WORKERS = 3

function throwIfAborted(signal) {
  if (signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError')
}

export async function buildExportFormData({ draft, sourceFile, sourceInsight, docType, docFields, formPatch, signal }) {
  throwIfAborted(signal)
  if (formPatch) {
    const data = new FormData()
    data.append('sourceMode', 'form-fill')
    data.append('sourceFile', sourceFile)
    data.append('formPatch', JSON.stringify(formPatch))
    return data
  }
  const diagrams = draft.diagrams || []
  if (diagrams.length > MAX_DIAGRAMS) {
    throw new Error(`다이어그램은 최대 ${MAX_DIAGRAMS}개까지 생성할 수 있습니다.`)
  }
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

  const imageDiagrams = diagrams.map((diagram, index) => ({ diagram, index }))
    .filter(({ diagram }) => !isEditableDiagram(diagram.type))
  // Preserve original indices so flows still match when tables are interleaved.
  // When local rasterization fails the server can render its own PNG.
  let cursor = 0
  const rasterized = new Array(diagrams.length)
  async function rasterWorker() {
    while (cursor < imageDiagrams.length) {
      throwIfAborted(signal)
      const { diagram, index } = imageDiagrams[cursor++]
      try {
        const svg = renderDiagramSvg(diagram)
        if (!svg) continue
        const blob = await svgToPngBlob(svg, undefined, undefined, signal)
        throwIfAborted(signal)
        rasterized[index] = blob
      } catch (err) {
        if (err.name === 'AbortError') throw err
        console.warn(`diagram ${index} 래스터화 실패 — 서버 렌더링으로 대체`, err)
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(RASTER_WORKERS, imageDiagrams.length) }, rasterWorker))
  rasterized.forEach((blob, k) => {
    if (blob) formData.append('diagramImages', blob, `diagram-${k}.png`)
  })

  return formData
}
