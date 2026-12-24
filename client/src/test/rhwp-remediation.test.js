import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

const { renderPageSvg, fetchServerExtract, fetchTemplateOutline } = vi.hoisted(() => ({
  renderPageSvg: vi.fn((page) => `<svg><text>page-${page}</text></svg>`),
  fetchServerExtract: vi.fn(),
  fetchTemplateOutline: vi.fn()
}))

vi.mock('@rhwp/core', () => ({
  default: vi.fn(async () => {}),
  HwpDocument: vi.fn(function MockDocument() {
    return {
      pageCount: () => 50,
      renderPageSvg,
      free: vi.fn()
    }
  })
}))

vi.mock('../lib/extractText.js', () => ({
  MAX_SOURCE_TEXT_CHARS: 12000,
  pickSourceText: (flatText, result) => result?.ok
    ? { text: result.markdown, engine: 'hwpconverter' }
    : { text: flatText, engine: 'rhwp' },
  fetchServerExtract
}))

vi.mock('../lib/templateOutline.js', () => ({ fetchTemplateOutline }))

import { useRhwp } from '../hooks/useRhwp.js'
import { useDocumentFlow } from '../hooks/useDocumentFlow.js'
import { useDraft } from '../hooks/useDraft.js'

describe('useRhwp extraction work', () => {
  beforeEach(() => {
    renderPageSvg.mockClear()
    fetchServerExtract.mockReset()
    fetchTemplateOutline.mockReset()
    fetchTemplateOutline.mockResolvedValue(null)
  })

  it.each([
    { kind: 'Markdown', markdown: { ok: true, markdown: '| 첫 페이지 | 뒤쪽 표 |' }, sourceText: '| 첫 페이지 | 뒤쪽 표 |' },
    { kind: 'local fallback', markdown: null, sourceText: Array.from({ length: 50 }, (_, page) => `page-${page}`).join('\n') }
  ])('waits for $kind before submitting the draft request', async ({ markdown, sourceText }) => {
    let resolveExtraction
    fetchServerExtract.mockImplementation(() => new Promise((resolve) => { resolveExtraction = resolve }))
    const draft = { title: '테스트', sections: [{ heading: '개요', body: '본문.' }] }
    const fetchMock = vi.fn(async () => new Response(`event: result\ndata: ${JSON.stringify({ draft })}\n\n`))
    vi.stubGlobal('fetch', fetchMock)
    const file = { name: 'source.hwpx', arrayBuffer: async () => new Uint8Array([1]).buffer }
    const { result } = renderHook(() => {
      const rhwp = useRhwp()
      const draftApi = useDraft({ setParseStatus: rhwp.setParseStatus })
      const flow = useDocumentFlow({
        rhwp, draftApi,
        toast: { info: vi.fn(), error: vi.fn() },
        providersInfo: { hasConfigured: true, effectiveProvider: 'mock' },
        previewPanelRef: { current: null },
        form: { sourceFile: file, docType: 'report', setTargetTitle: vi.fn() }
      })
      return { rhwp, flow }
    })

    let firstPageRendered
    const firstPage = new Promise((resolve) => { firstPageRendered = resolve })
    renderPageSvg.mockImplementationOnce((page) => {
      firstPageRendered()
      return `<svg><text>page-${page}</text></svg>`
    })
    let parsing
    try {
      await act(async () => {
        parsing = result.current.rhwp.parseFile(file, { serverExtract: true })
        await firstPage
      })
      expect(result.current.rhwp.sourceInsight.previewSvg).toContain('page-0')
      await act(async () => { await result.current.flow.handleGenerate() })
      expect(fetchMock).not.toHaveBeenCalled()

      await act(async () => { resolveExtraction(markdown); await parsing })
      await act(async () => { await result.current.flow.handleGenerate() })
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [url, request] = fetchMock.mock.calls[0]
      expect(url).toBe('/api/generate-draft/stream')
      expect(JSON.parse(request.body)).toMatchObject({ fileName: 'source.hwpx', sourceText })
    } finally {
      await act(async () => {
        result.current.rhwp.cancelParsing()
        resolveExtraction?.(null)
        await parsing
      })
      vi.unstubAllGlobals()
    }
  })

  it('adds a late template outline without delaying file readiness', async () => {
    let resolveOutline
    const outline = {
      mode: 'sections',
      title: 'OOO 보고서',
      sections: [{ heading: '개요', bodySlots: 2 }]
    }
    fetchTemplateOutline.mockImplementation(() => new Promise((resolve) => { resolveOutline = resolve }))
    fetchServerExtract.mockResolvedValue(null)
    const file = { name: 'source.hwpx', arrayBuffer: async () => new Uint8Array([1]).buffer }
    const { result } = renderHook(() => useRhwp())

    await act(async () => {
      await result.current.parseFile(file, { serverExtract: false, serverOutline: true })
    })

    expect(result.current.parsedFile).toBe(file)
    expect(result.current.sourceInsight.templateOutline).toBeNull()

    await act(async () => { resolveOutline(outline) })
    await waitFor(() => expect(result.current.sourceInsight.templateOutline).toEqual(outline))
    act(() => result.current.cancelParsing())
  })

  it('stops local page extraction when the server extraction succeeds', async () => {
    fetchServerExtract.mockResolvedValue({ ok: true, markdown: 'table-preserving markdown' })
    const file = { name: 'source.hwpx', arrayBuffer: vi.fn(async () => new Uint8Array([1, 2, 3]).buffer) }
    const { result } = renderHook(() => useRhwp())

    await act(async () => {
      await result.current.parseFile(file, { serverExtract: true })
    })
    await waitFor(() => expect(result.current.sourceInsight.extractEngine).toBe('hwpconverter'))

    expect(result.current.sourceInsight.extractedText).toBe('table-preserving markdown')
    expect(renderPageSvg).toHaveBeenCalledTimes(1)
    expect(renderPageSvg).toHaveBeenCalledWith(0)
  })

  it('does not publish a built preview after the render is invalidated', async () => {
    let resolveFetch
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { resolveFetch = resolve })))
    const { result } = renderHook(() => useRhwp())

    let renderPromise
    act(() => { renderPromise = result.current.renderBuiltHwpx('/generated/old.hwpx', 'old.hwpx') })
    await waitFor(() => expect(resolveFetch).toBeTypeOf('function'))
    act(() => result.current.clearBuiltPreview())
    resolveFetch({ ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer })

    let rendered
    await act(async () => { rendered = await renderPromise })
    expect(rendered).toBeNull()
    expect(result.current.builtPreview.svgs).toEqual([])
    expect(result.current.builtPreview.url).toBe('')
  })

  it('aborts the previous extraction and prevents a late file read from replacing the new selection', async () => {
    let resolveFirstBuffer
    fetchServerExtract.mockResolvedValue(null)
    const first = {
      name: 'first.hwpx',
      arrayBuffer: vi.fn(() => new Promise((resolve) => { resolveFirstBuffer = resolve }))
    }
    const second = {
      name: 'second.hwpx',
      arrayBuffer: vi.fn(async () => new Uint8Array([4, 5, 6]).buffer)
    }
    const { result } = renderHook(() => useRhwp())

    let firstParse
    act(() => { firstParse = result.current.parseFile(first, { serverExtract: true }) })
    await waitFor(() => expect(first.arrayBuffer).toHaveBeenCalled())
    await act(async () => { await result.current.parseFile(second, { serverExtract: false }) })
    resolveFirstBuffer(new Uint8Array([1, 2, 3]).buffer)
    await act(async () => { await firstParse })

    expect(result.current.sourceInsight.fileName).toBe('second.hwpx')
    act(() => result.current.cancelParsing())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  })

  it('aborts a pending server extraction when another file is selected', async () => {
    let extractionSignal
    fetchServerExtract.mockImplementation((_file, options) => {
      extractionSignal = options.signal
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
      })
    })
    const first = { name: 'first.hwpx', arrayBuffer: vi.fn(async () => new Uint8Array([1]).buffer) }
    const second = { name: 'second.hwpx', arrayBuffer: vi.fn(async () => new Uint8Array([2]).buffer) }
    const { result } = renderHook(() => useRhwp())

    let firstParse
    act(() => { firstParse = result.current.parseFile(first, { serverExtract: true }) })
    await waitFor(() => expect(extractionSignal).toBeTruthy())
    await act(async () => { await result.current.parseFile(second, { serverExtract: false }) })
    await expect(firstParse).resolves.toBeNull()

    expect(extractionSignal.aborted).toBe(true)
    expect(result.current.sourceInsight.fileName).toBe('second.hwpx')
    expect(result.current.parsedFile).toBe(second)
    act(() => result.current.cancelParsing())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  })

  it('clears parsed identity and old insight when a same-name replacement fails', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchServerExtract.mockResolvedValue(null)
    const first = { name: 'same.hwpx', arrayBuffer: vi.fn(async () => new Uint8Array([1]).buffer) }
    const replacement = { name: 'same.hwpx', arrayBuffer: vi.fn(async () => { throw new Error('broken file') }) }
    const { result } = renderHook(() => useRhwp())

    await act(async () => { await result.current.parseFile(first, { serverExtract: false }) })
    expect(result.current.parsedFile).toBe(first)
    await act(async () => { await result.current.parseFile(replacement, { serverExtract: false }) })

    expect(result.current.parsedFile).toBeNull()
    expect(result.current.sourceInsight.fileName).toBe('')
    expect(result.current.sourceInsight.extractedText).toBe('')
    expect(errorLog).toHaveBeenCalled()
    errorLog.mockRestore()
    act(() => result.current.cancelParsing())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  })

  it('does not let a late rejected file read overwrite the newer parse status', async () => {
    let rejectFirst
    const first = {
      name: 'first.hwpx',
      arrayBuffer: vi.fn(() => new Promise((_resolve, reject) => { rejectFirst = reject }))
    }
    const second = { name: 'second.hwpx', arrayBuffer: vi.fn(async () => new Uint8Array([2]).buffer) }
    const { result } = renderHook(() => useRhwp())

    let firstParse
    act(() => { firstParse = result.current.parseFile(first, { serverExtract: false }) })
    await waitFor(() => expect(first.arrayBuffer).toHaveBeenCalled())
    await act(async () => { await result.current.parseFile(second, { serverExtract: false }) })
    const newerStatus = result.current.parseStatus
    rejectFirst(new Error('late failure'))
    await act(async () => { await firstParse })

    expect(result.current.parseStatus).toBe(newerStatus)
    expect(result.current.sourceInsight.fileName).toBe('second.hwpx')
    act(() => result.current.cancelParsing())
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
  })
})
