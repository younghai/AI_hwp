import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { ControlPanel } from '../components/ControlPanel.jsx'
import { EditableDraft } from '../components/EditableDraft.jsx'
import { useDocumentFlow } from '../hooks/useDocumentFlow.js'
import { useToast } from '../hooks/useToast.js'

function controlProps(overrides = {}) {
  return {
    onFileSelect: vi.fn(),
    sourceFile: new File(['source'], 'source.hwpx'),
    sourceInsight: { mode: 'hwpx-template', fileName: 'source.hwpx' },
    docType: 'minutes',
    setDocType: vi.fn(),
    docFields: { meetingDate: '' },
    setDocField: vi.fn(),
    onExportInputsChange: vi.fn(),
    companyName: 'Bizmatrixx',
    setCompanyName: vi.fn(),
    targetTitle: 'Title',
    setTargetTitle: vi.fn(),
    goal: '',
    setGoal: vi.fn(),
    notes: '',
    setNotes: vi.fn(),
    activeModels: [],
    aiModel: '',
    setAiModel: vi.fn(),
    canGenerate: true,
    onGenerate: vi.fn(),
    onDownload: vi.fn(),
    onDownloadPdf: vi.fn(),
    onDownloadHwp: vi.fn(),
    draftLoading: false,
    exportState: { loading: false, url: '/generated/old.hwpx', fileName: 'old.hwpx' },
    hasDraft: true,
    usingDemo: false,
    parseStatus: 'ready',
    ...overrides
  }
}

function flowFixture() {
  let resolveGenerate
  const draftApi = {
    draft: { title: 'Draft', sections: [{ id: 's1', heading: 'A', body: 'B' }] },
    exportState: { loading: false, url: '', fileName: '' },
    generateDraft: vi.fn(() => new Promise((resolve) => { resolveGenerate = resolve })),
    cancelAll: vi.fn(),
    setDraft: vi.fn(),
    buildHwpx: vi.fn(),
    downloadBuilt: vi.fn(),
    regenerateSection: vi.fn()
  }
  const rhwp = {
    sourceInsight: { mode: 'hwpx-template', fileName: 'source.hwpx', extractedText: '' },
    builtPreview: { svgs: [] },
    clearBuiltPreview: vi.fn(),
    cancelParsing: vi.fn(),
    setParseStatus: vi.fn(),
    parseFile: vi.fn(async () => {})
  }
  const toast = { info: vi.fn(), success: vi.fn(), error: vi.fn() }
  const form = {
    sourceFile: new File(['source'], 'source.hwpx'),
    setSourceFile: vi.fn(),
    docType: 'report',
    setDocType: vi.fn(),
    companyName: 'Bizmatrixx',
    goal: '',
    notes: '',
    targetTitle: 'Title',
    setTargetTitle: vi.fn(),
    docFields: {}
  }
  rhwp.parsedFile = form.sourceFile
  draftApi.exportState = { loading: false, url: '/generated/result.hwpx', fileName: 'result.hwpx', revision: 1 }
  draftApi.isExportCurrent = vi.fn(() => true)
  const providersInfo = {
    hasConfigured: true,
    hasDemo: false,
    usingDemo: false,
    effectiveProvider: 'openai',
    effectiveModel: 'gpt-4o',
    markdownExtractAvailable: false,
    openSettings: vi.fn()
  }
  return { draftApi, rhwp, toast, form, providersInfo, resolveGenerate: () => resolveGenerate }
}

describe('review follow-up regressions', () => {
  it('dismisses output validation and diagram feedback when that output invalidates', async () => {
    const fixture = flowFixture()
    fixture.draftApi.buildHwpx.mockResolvedValue({
      url: '/generated/result.hwpx', fileName: 'result.hwpx', revision: 1,
      validation: { ok: true, warningCount: 4, errorCount: 0 },
      diagramReport: { requestedCount: 1, embeddedCount: 1 }
    })
    fixture.draftApi.isBuildCurrent = vi.fn(() => true)
    fixture.rhwp.renderBuiltHwpx = vi.fn(async () => true)
    const outputInvalidationRef = { current: null }
    const { result } = renderHook(() => {
      const toast = useToast()
      const flow = useDocumentFlow({ ...fixture, toast, outputInvalidationRef, previewPanelRef: { current: null } })
      return { toast, flow }
    })

    act(() => { result.current.toast.info('Unrelated provider notification') })
    await act(async () => { await result.current.flow.handleBuild() })
    expect(result.current.toast.toasts).toHaveLength(3)

    act(() => { outputInvalidationRef.current() })
    expect(result.current.toast.toasts.map((toast) => toast.message)).toEqual(['Unrelated provider notification'])
  })

  it('invalidates a completed export when docType or docFields changes', () => {
    const onExportInputsChange = vi.fn()
    render(<ControlPanel {...controlProps({ onExportInputsChange })} />)

    fireEvent.change(screen.getByRole('combobox', { name: /문서 유형/ }), { target: { value: 'report' } })
    fireEvent.change(screen.getByPlaceholderText('예: 2026-07-03 14:00'), { target: { value: '2026-09-19 13:00' } })

    expect(onExportInputsChange).toHaveBeenCalledTimes(2)
  })

  it('keeps draft generation disabled while source extraction is pending', () => {
    const props = controlProps({ canGenerate: false })
    const { rerender } = render(<ControlPanel {...props} />)
    const generate = screen.getByRole('button', { name: '초안 재생성' })
    expect(generate).toBeDisabled()
    fireEvent.click(generate)
    expect(props.onGenerate).not.toHaveBeenCalled()

    rerender(<ControlPanel {...props} canGenerate />)
    expect(generate).toBeEnabled()
  })

  it('disables recovered-draft build until the original document is parsed again', () => {
    render(<EditableDraft
      draft={{ title: 'Recovered', sections: [{ id: 's1', heading: 'A', body: 'B' }] }}
      isOptimistic={false}
      building={false}
      canRegenerate={false}
      canBuild={false}
      onTitleChange={vi.fn()}
      onSectionChange={vi.fn()}
      onAddSection={vi.fn()}
      onRemoveSection={vi.fn()}
      onMoveSection={vi.fn()}
      onRegenerateSection={vi.fn()}
      onBuild={vi.fn()}
    />)

    expect(screen.getByRole('button', { name: '원본 문서를 다시 업로드해 주세요' })).toBeDisabled()
  })

  it('rejects a build handler call when neither source nor parsed file exists', async () => {
    const fixture = flowFixture()
    fixture.form.sourceFile = null
    fixture.rhwp.parsedFile = null
    const { result } = renderHook(() => useDocumentFlow({
      ...fixture,
      previewPanelRef: { current: null }
    }))

    await act(async () => { await result.current.handleBuild() })

    expect(fixture.draftApi.buildHwpx).not.toHaveBeenCalled()
    expect(fixture.rhwp.setParseStatus).toHaveBeenCalledWith(expect.stringContaining('원본 문서를 다시 업로드'))
  })

  it('preserves a recovered draft when its original document is uploaded again', async () => {
    const fixture = flowFixture()
    fixture.form.sourceFile = null
    fixture.rhwp.parsedFile = null
    const { result } = renderHook(() => useDocumentFlow({
      ...fixture,
      previewPanelRef: { current: null }
    }))
    const restoredSource = new File(['restored'], 'restored.hwpx')

    await act(async () => { await result.current.handleFileSelect(restoredSource) })

    expect(fixture.draftApi.setDraft).not.toHaveBeenCalled()
    expect(fixture.rhwp.parseFile).toHaveBeenCalledWith(restoredSource, { serverExtract: false, serverOutline: true })
  })

  it('does not show a generation error after the user cancels intentionally', async () => {
    const fixture = flowFixture()
    const { result } = renderHook(() => useDocumentFlow({
      ...fixture,
      previewPanelRef: { current: null }
    }))

    let generation
    act(() => { generation = result.current.handleGenerate() })
    await waitFor(() => expect(fixture.draftApi.generateDraft).toHaveBeenCalled())
    act(() => result.current.handleCancel())
    fixture.resolveGenerate()(null)
    await act(async () => { await generation })

    expect(result.current.stage).toBe('idle')
    expect(fixture.toast.error).not.toHaveBeenCalled()
  })

  it('does not show a generation error when a new file replaces the active job', async () => {
    const fixture = flowFixture()
    const { result } = renderHook(() => useDocumentFlow({
      ...fixture,
      previewPanelRef: { current: null }
    }))

    let generation
    act(() => { generation = result.current.handleGenerate() })
    await waitFor(() => expect(fixture.draftApi.generateDraft).toHaveBeenCalled())
    await act(async () => { await result.current.handleFileSelect(new File(['next'], 'next.hwpx')) })
    fixture.resolveGenerate()(null)
    await act(async () => { await generation })

    expect(fixture.toast.error).not.toHaveBeenCalled()
    expect(fixture.rhwp.parseFile).toHaveBeenCalled()
  })

  it('does not download a late HWP conversion after the draft invalidates', async () => {
    let resolveFetch
    vi.stubGlobal('fetch', vi.fn(() => new Promise((resolve) => { resolveFetch = resolve })))
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const fixture = flowFixture()
    const outputInvalidationRef = { current: null }
    const { result } = renderHook(() => useDocumentFlow({
      ...fixture,
      outputInvalidationRef,
      previewPanelRef: { current: null }
    }))

    let download
    act(() => { download = result.current.handleDownloadHwp() })
    await waitFor(() => expect(resolveFetch).toBeTypeOf('function'))
    act(() => {
      fixture.draftApi.isExportCurrent.mockReturnValue(false)
      outputInvalidationRef.current()
    })
    resolveFetch({ ok: true, json: async () => ({ ok: true, downloadUrl: '/generated/late.hwp', fileName: 'late.hwp' }) })
    await act(async () => { await download })

    expect(click).not.toHaveBeenCalled()
    expect(fixture.toast.success).not.toHaveBeenCalled()
    click.mockRestore()
  })

  it('does not save a late PDF after the draft invalidates', async () => {
    let resolvePdf
    const fixture = flowFixture()
    fixture.rhwp.exportBuiltPdf = vi.fn(() => new Promise((resolve) => { resolvePdf = resolve }))
    const outputInvalidationRef = { current: null }
    const { result } = renderHook(() => useDocumentFlow({
      ...fixture,
      outputInvalidationRef,
      previewPanelRef: { current: null }
    }))

    let download
    act(() => { download = result.current.handleDownloadPdf() })
    await waitFor(() => expect(resolvePdf).toBeTypeOf('function'))
    act(() => {
      fixture.draftApi.isExportCurrent.mockReturnValue(false)
      outputInvalidationRef.current()
    })
    resolvePdf(true)
    await act(async () => { await download })

    expect(fixture.toast.success).not.toHaveBeenCalled()
  })

  it('does not let an older file selection replace the newer target title', async () => {
    let resolveFirst
    const fixture = flowFixture()
    fixture.form.targetTitle = ''
    fixture.rhwp.parseFile
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
      .mockResolvedValueOnce({})
    const { result } = renderHook(() => useDocumentFlow({
      ...fixture,
      previewPanelRef: { current: null }
    }))
    const first = new File(['first'], 'first.hwpx')
    const second = new File(['second'], 'second.hwpx')

    let firstSelection
    act(() => { firstSelection = result.current.handleFileSelect(first) })
    await waitFor(() => expect(resolveFirst).toBeTypeOf('function'))
    await act(async () => { await result.current.handleFileSelect(second) })
    resolveFirst({})
    await act(async () => { await firstSelection })

    expect(fixture.form.setTargetTitle).toHaveBeenCalledTimes(1)
    const [updateTitle] = fixture.form.setTargetTitle.mock.calls[0]
    expect(updateTitle('')).toBe('second')
    expect(updateTitle('수정한 제목')).toBe('수정한 제목')
  })
})
