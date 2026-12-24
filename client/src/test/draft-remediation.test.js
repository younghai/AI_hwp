import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useDraft } from '../hooks/useDraft.js'

vi.mock('../lib/rasterize.js', () => ({
  svgToPngBlob: vi.fn(async () => new Blob(['png'], { type: 'image/png' }))
}))

const sourceFile = new File(['source'], 'source.hwpx', { type: 'application/haansofthwpx' })
const sourceInsight = { mode: 'hwpx-template', extractedText: '', fileName: 'source.hwpx' }

function draft(title = 'Before') {
  return { title, engine: 'edited', sections: [{ id: 's1', heading: 'A', body: 'B' }], diagrams: [] }
}

function successPayload(extra = {}) {
  return {
    ok: true,
    downloadUrl: '/generated/result.hwpx',
    fileName: 'result.hwpx',
    message: 'ok',
    validation: { ok: true, errorCount: 0, warningCount: 0 },
    diagramReport: { requestedCount: 0, embeddedCount: 0 },
    ...extra
  }
}

describe('useDraft output revision guards', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    cleanup()
  })

  it('uses a synchronous title edit when build starts in the same turn', async () => {
    const fetchMock = vi.fn(async (_url, options) => ({
      ok: true,
      json: async () => successPayload(),
      submittedTitle: options.body.get('title')
    }))
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useDraft({ setParseStatus: vi.fn(), onDraftInvalidated: vi.fn() }))

    act(() => result.current.setDraft(draft()))
    let built
    await act(async () => {
      result.current.updateTitle('After')
      built = await result.current.buildHwpx({ sourceFile, sourceInsight, docType: 'report', docFields: {} })
    })

    expect(built.url).toBe('/generated/result.hwpx')
    expect(fetchMock.mock.calls[0][1].body.get('title')).toBe('After')
  })

  it('rejects a build response when the draft changes while the request is pending', async () => {
    let resolveFetch
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { resolveFetch = resolve })))
    const onDraftInvalidated = vi.fn()
    const { result } = renderHook(() => useDraft({ setParseStatus: vi.fn(), onDraftInvalidated }))
    act(() => result.current.setDraft(draft()))

    let buildPromise
    act(() => {
      buildPromise = result.current.buildHwpx({ sourceFile, sourceInsight, docType: 'report', docFields: {} })
    })
    await waitFor(() => expect(resolveFetch).toBeTypeOf('function'))
    act(() => result.current.updateTitle('Edited while building'))
    resolveFetch({ ok: true, json: async () => successPayload() })

    let built
    await act(async () => { built = await buildPromise })
    expect(built).toEqual({ stale: true })
    expect(result.current.exportState.url).toBe('')
    expect(onDraftInvalidated).toHaveBeenCalled()
  })

  it('treats an aborted in-flight build as stale instead of a build failure', async () => {
    vi.stubGlobal('fetch', vi.fn((_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
    })))
    const { result } = renderHook(() => useDraft({ setParseStatus: vi.fn(), onDraftInvalidated: vi.fn() }))
    act(() => result.current.setDraft(draft()))

    let buildPromise
    act(() => {
      buildPromise = result.current.buildHwpx({ sourceFile, sourceInsight, docType: 'report', docFields: {} })
    })
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    act(() => result.current.updateTitle('Abort current build'))

    let built
    await act(async () => { built = await buildPromise })
    expect(built).toEqual({ stale: true })
    expect(result.current.exportState.url).toBe('')
  })

  it('invalidates a completed export after any draft edit', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => successPayload() })))
    const onDraftInvalidated = vi.fn()
    const setParseStatus = vi.fn()
    const { result } = renderHook(() => useDraft({ setParseStatus, onDraftInvalidated }))
    act(() => result.current.setDraft(draft()))

    await act(async () => {
      await result.current.buildHwpx({ sourceFile, sourceInsight, docType: 'report', docFields: {} })
    })
    expect(result.current.exportState.url).toBe('/generated/result.hwpx')

    act(() => result.current.updateSection(0, { body: 'Changed' }))
    expect(result.current.exportState.url).toBe('')
    expect(result.current.exportState.validation).toBeNull()
    expect(setParseStatus).toHaveBeenLastCalledWith('초안 또는 문서 정보가 변경되었습니다. HWPX를 다시 생성해 주세요.')
    expect(onDraftInvalidated).toHaveBeenCalled()
  })

  it('keeps an incomplete diagram report and blocks the download URL', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => successPayload({ diagramReport: { requestedCount: 2, embeddedCount: 1 } })
    })))
    const { result } = renderHook(() => useDraft({ setParseStatus: vi.fn(), onDraftInvalidated: vi.fn() }))
    act(() => result.current.setDraft(draft()))

    let built
    await act(async () => {
      built = await result.current.buildHwpx({ sourceFile, sourceInsight, docType: 'report', docFields: {} })
    })

    expect(built.incomplete).toBe(true)
    expect(result.current.exportState.url).toBe('')
    expect(result.current.exportState.diagramReport).toEqual({ requestedCount: 2, embeddedCount: 1 })
  })

  it('sends the normalized template outline with generation requests', async () => {
    const responseDraft = { title: 'Generated', sections: [{ heading: '개요', body: '본문.' }] }
    const fetchMock = vi.fn(async () => new Response(
      `event: result\ndata: ${JSON.stringify({ draft: responseDraft })}\n\n`
    ))
    vi.stubGlobal('fetch', fetchMock)
    const { result } = renderHook(() => useDraft({ setParseStatus: vi.fn(), onDraftInvalidated: vi.fn() }))
    const outlineInsight = {
      ...sourceInsight,
      templateOutline: {
        mode: 'sections',
        title: '원본\n제목',
        sections: [
          { heading: '개요', bodySlots: 2 },
          { heading: '예산', bodySlots: 999 }
        ]
      }
    }

    await act(async () => {
      await result.current.generateDraft({
        sourceFile,
        sourceInsight: outlineInsight,
        docType: 'report',
        companyName: 'Test',
        goal: '',
        notes: '',
        targetTitle: 'Generated',
        docFields: {},
        aiProvider: 'mock',
        aiModel: 'mock'
      })
    })

    const requestBody = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(requestBody.templateBodySlots).toBe(32)
    expect(requestBody.templateOutline).toEqual({
      mode: 'sections',
      title: '원본 제목',
      sections: [
        { heading: '개요', bodySlots: 2 },
        { heading: '예산', bodySlots: 30 }
      ]
    })
  })

  it('ignores a streamed generation result after the optimistic draft is edited', async () => {
    const encoder = new TextEncoder()
    let streamController
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      body: new ReadableStream({ start(controller) { streamController = controller } })
    })))
    const { result } = renderHook(() => useDraft({ setParseStatus: vi.fn(), onDraftInvalidated: vi.fn() }))

    let generationPromise
    act(() => {
      generationPromise = result.current.generateDraft({
        sourceFile,
        sourceInsight,
        docType: 'report',
        companyName: 'Test',
        goal: '',
        notes: '',
        targetTitle: 'Optimistic',
        docFields: {},
        aiProvider: 'mock',
        aiModel: 'mock'
      })
    })
    await waitFor(() => expect(streamController).toBeTruthy())
    act(() => result.current.updateTitle('User edit'))
    streamController.enqueue(encoder.encode('event: result\ndata: {"ok":true,"draft":{"title":"Stale","sections":[{"heading":"A","body":"B"}]}}\n\n'))
    streamController.close()

    let generated
    await act(async () => { generated = await generationPromise })
    expect(generated).toBeNull()
    expect(result.current.draft.title).toBe('User edit')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('cancels regeneration and ignores its response after sections are reordered', async () => {
    let resolveFetch
    vi.stubGlobal('fetch', vi.fn((_url, options) => new Promise((resolve) => {
      resolveFetch = () => resolve({ ok: true, json: async () => ({ ok: true, body: 'Stale regenerated body' }) })
      options.signal.addEventListener('abort', () => {}, { once: true })
    })))
    const { result } = renderHook(() => useDraft({ setParseStatus: vi.fn(), onDraftInvalidated: vi.fn() }))
    act(() => result.current.setDraft({
      title: 'T',
      engine: 'edited',
      sections: [
        { id: 's1', heading: 'One', body: 'Original one' },
        { id: 's2', heading: 'Two', body: 'Original two' }
      ]
    }))

    let regenerationPromise
    act(() => { regenerationPromise = result.current.regenerateSection(0, {}) })
    await waitFor(() => expect(resolveFetch).toBeTypeOf('function'))
    act(() => result.current.moveSection(0, 1))
    resolveFetch()
    await act(async () => { await regenerationPromise })

    expect(result.current.draft.sections.map((section) => section.id)).toEqual(['s2', 's1'])
    expect(result.current.draft.sections.find((section) => section.id === 's1').body).toBe('Original one')
  })
})
