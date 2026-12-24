import { useRef, useState } from 'react'
import initRhwp, { HwpDocument } from '@rhwp/core'
import { extractTextFromSvg } from '../lib/helpers.js'
import { buildPdfFromSvgs } from '../lib/pdf.js'
import { MAX_SOURCE_TEXT_CHARS, pickSourceText, fetchServerExtract } from '../lib/extractText.js'
import { fetchTemplateOutline } from '../lib/templateOutline.js'

// Hard cap on PDF pages so a pathological doc can't hang the browser (review C3).
const MAX_PDF_PAGES = 100

const BUILT_INITIAL = { svgs: [], pageCount: 0, fileName: '', url: '' }
const SOURCE_INITIAL = { fileName: '', pageCount: 0, previewSvg: '', extractedText: '', mode: '', templateOutline: null }

// Full-document context extraction bounds (review PO-02).
// 문자 예산은 서버 MD 채택(HC-2)과 공유 — lib/extractText.js 가 정본.
const MAX_CONTEXT_PAGES = 50
const MAX_CONTEXT_CHARS = MAX_SOURCE_TEXT_CHARS

async function readLocalText({ document, totalPages, initialText, shouldStop }) {
  const pages = [initialText]
  let total = initialText.length
  const pageLimit = Math.min(totalPages, MAX_CONTEXT_PAGES)
  for (let i = 1; i < pageLimit && total < MAX_CONTEXT_CHARS; i += 1) {
    if (shouldStop()) return ''
    const text = extractTextFromSvg(document.renderPageSvg(i))
    pages.push(text)
    total += text.length + 1
    if (i % 5 === 0) await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return pages.join('\n').trim().slice(0, MAX_CONTEXT_CHARS)
}

async function resolveSourceText({ file, document, totalPages, initialText, serverExtract, signal }) {
  let markdown
  const serverResult = serverExtract
    ? fetchServerExtract(file, { signal }).catch(() => null).then((result) => {
      const picked = pickSourceText('', result)
      if (picked.engine === 'hwpconverter') markdown = picked
    })
    : null

  // Publish the preview before rendering more pages, and skip that work for fast Markdown responses.
  if (serverResult || totalPages > 1) {
    const nextTask = new Promise((resolve) => setTimeout(resolve, 0))
    await (serverResult ? Promise.race([serverResult, nextTask]) : nextTask)
  }
  const shouldStop = () => signal.aborted || Boolean(markdown)
  const localRead = shouldStop() ? '' : readLocalText({ document, totalPages, initialText, shouldStop })
  const [local] = await Promise.allSettled([localRead, serverResult])
  if (markdown) return markdown
  if (local.status === 'rejected') throw local.reason
  return { text: local.value, engine: 'rhwp' }
}

export function useRhwp() {
  const docRef = useRef(null)
  const builtDocRef = useRef(null)
  const initPromiseRef = useRef(null)
  const parseJobRef = useRef(0)
  const parseControllerRef = useRef(null)
  const renderJobRef = useRef(0)
  const renderControllerRef = useRef(null)

  const [sourceInsight, setSourceInsight] = useState(SOURCE_INITIAL)
  const [parsedFile, setParsedFile] = useState(null)
  const [builtPreview, setBuiltPreview] = useState(BUILT_INITIAL)
  const [parseStatus, setParseStatus] = useState('업로드한 문서를 분석하면 여기 상태가 표시됩니다.')

  async function ensureRhwp() {
    if (initPromiseRef.current) return initPromiseRef.current

    let canvasContext = null
    let lastFont = ''
    globalThis.measureTextWidth = (font, text) => {
      if (!canvasContext) {
        canvasContext = document.createElement('canvas').getContext('2d')
      }
      if (!canvasContext) return Math.max(0, String(text || '').length * 8)
      if (font !== lastFont) {
        canvasContext.font = font
        lastFont = font
      }
      return canvasContext.measureText(text).width
    }

    initPromiseRef.current = initRhwp()
    return initPromiseRef.current
  }

  async function parseFile(file, { serverExtract = false, serverOutline = false } = {}) {
    if (!file) return null
    parseControllerRef.current?.abort()
    const controller = new AbortController()
    parseControllerRef.current = controller
    setSourceInsight(SOURCE_INITIAL)
    setParsedFile(null)
    setParseStatus('문서를 로컬 브라우저에서 파싱하는 중입니다...')
    parseJobRef.current += 1
    const jobId = parseJobRef.current

    try {
      await ensureRhwp()
      if (controller.signal.aborted || parseJobRef.current !== jobId) return null
      const buffer = await file.arrayBuffer()
      if (controller.signal.aborted || parseJobRef.current !== jobId) return null
      if (docRef.current) docRef.current.free()
      const bytes = new Uint8Array(buffer)
      const document = new HwpDocument(bytes)
      docRef.current = document
      const totalPages = document.pageCount() || 1
      const previewSvg = document.renderPageSvg(0)
      const firstPageText = extractTextFromSvg(previewSvg).trim()
      const isHwpx = file.name.toLowerCase().endsWith('.hwpx')

      const insight = {
        fileName: file.name,
        pageCount: totalPages,
        previewSvg,
        extractedText: firstPageText,
        extractEngine: 'rhwp',
        mode: isHwpx ? 'hwpx-template' : 'hwp-source',
        templateOutline: null
      }
      setSourceInsight(insight)
      setParseStatus('첫 페이지를 표시했습니다. 초안에 사용할 원문을 추출하는 중입니다...')

      // 양식 구조 분석은 원문 추출과 병렬로 시작하되, 완료가 파일 준비를 늦추지 않는다.
      const outlineRequest = isHwpx && serverOutline
        ? fetchTemplateOutline(file, { signal: controller.signal }).catch(() => null)
        : null

      const picked = await resolveSourceText({ file, document, totalPages, initialText: firstPageText, serverExtract, signal: controller.signal })
      if (controller.signal.aborted || parseJobRef.current !== jobId) return null
      const finalInsight = { ...insight, extractedText: picked.text, extractEngine: picked.engine }
      setSourceInsight(finalInsight)
      setParsedFile(file)
      const status = isHwpx
        ? 'HWPX 양식이 분석되었습니다. 업로드한 양식을 결과 문서 템플릿으로 재사용할 수 있습니다.'
        : 'HWP 문서가 분석되었습니다. 원문 내용을 바탕으로 새 HWPX 초안을 생성합니다.'
      setParseStatus(picked.engine === 'hwpconverter' ? `${status} · 표 구조 보존 추출 적용` : status)
      if (outlineRequest) {
        void outlineRequest.then((outline) => {
          if (!outline || controller.signal.aborted || parseJobRef.current !== jobId) return
          setSourceInsight((current) => (
            current.fileName === file.name ? { ...current, templateOutline: outline } : current
          ))
        })
      }
      return finalInsight
    } catch (error) {
      if (error.name === 'AbortError' || controller.signal.aborted || parseJobRef.current !== jobId) return null
      controller.abort()
      console.error('[useRhwp] parseFile failed:', error)
      setParseStatus(`문서 분석에 실패했습니다: ${error.message}`)
      return null
    }
  }

  async function renderBuiltHwpx(url, fileName) {
    if (!url) return null
    renderControllerRef.current?.abort()
    const controller = new AbortController()
    renderControllerRef.current = controller
    renderJobRef.current += 1
    const jobId = renderJobRef.current
    try {
      await ensureRhwp()
      const response = await fetch(url, { signal: controller.signal })
      if (!response.ok) throw new Error(`HWPX 다운로드 실패: HTTP ${response.status}`)
      const buffer = await response.arrayBuffer()
      if (renderJobRef.current !== jobId) return null
      if (builtDocRef.current) {
        builtDocRef.current.free()
        builtDocRef.current = null
      }
      const bytes = new Uint8Array(buffer)
      const document = new HwpDocument(bytes)
      builtDocRef.current = document
      const pageCount = document.pageCount() || 1
      const maxPages = Math.min(pageCount, 5)
      const svgs = []
      for (let i = 0; i < maxPages; i += 1) {
        if (renderJobRef.current !== jobId) return null
        svgs.push(document.renderPageSvg(i))
      }
      if (renderJobRef.current !== jobId) return null
      const next = { svgs, pageCount, fileName: fileName || '', url }
      setBuiltPreview(next)
      return next
    } catch (error) {
      if (error.name === 'AbortError') return null
      setBuiltPreview(BUILT_INITIAL)
      setParseStatus(`생성된 HWPX 미리보기 렌더링 실패: ${error.message}`)
      return null
    }
  }

  function clearBuiltPreview() {
    renderJobRef.current += 1
    renderControllerRef.current?.abort()
    renderControllerRef.current = null
    if (builtDocRef.current) {
      builtDocRef.current.free()
      builtDocRef.current = null
    }
    setBuiltPreview(BUILT_INITIAL)
  }

  function cancelParsing() {
    parseJobRef.current += 1
    parseControllerRef.current?.abort()
    parseControllerRef.current = null
  }

  function clearSource() {
    cancelParsing()
    setSourceInsight(SOURCE_INITIAL)
    setParsedFile(null)
  }

  // Render EVERY page of the built document (not just the 5 preview pages) and
  // assemble a downloadable PDF (review C3). Reuses the already-parsed doc.
  async function exportBuiltPdf(fileName, { signal } = {}) {
    const document = builtDocRef.current
    if (!document) return false
    const total = Math.min(document.pageCount() || 1, MAX_PDF_PAGES)
    const svgs = []
    for (let i = 0; i < total; i += 1) {
      if (signal?.aborted) return false
      svgs.push(document.renderPageSvg(i))
      if (i % 5 === 4) await new Promise((resolve) => setTimeout(resolve, 0)) // yield
    }
    return buildPdfFromSvgs(svgs, fileName || builtPreview.fileName || 'document.hwpx', { signal })
  }

  return {
    sourceInsight,
    parsedFile,
    parseStatus,
    setParseStatus,
    parseFile,
    cancelParsing,
    clearSource,
    builtPreview,
    renderBuiltHwpx,
    clearBuiltPreview,
    exportBuiltPdf
  }
}
