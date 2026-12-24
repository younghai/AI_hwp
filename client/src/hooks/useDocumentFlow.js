import { useCallback, useEffect, useRef, useState } from 'react'
import { diagramReportFeedback, usageMessage, validationFeedback } from '../lib/feedback.js'
import { triggerDownload } from '../lib/helpers.js'
import { requestHwpConversion } from '../lib/convertHwp.js'

function scrollToPreview(previewPanelRef) {
  requestAnimationFrame(() => {
    previewPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  })
}

function showFeedback(feedback, toast) {
  if (!feedback) return
  if (feedback.kind === 'success') return toast.success(feedback.text)
  if (feedback.kind === 'info') return toast.info(feedback.text)
  return toast.error(feedback.text)
}

export function useDocumentFlow({ rhwp, draftApi, toast, providersInfo, previewPanelRef, outputInvalidationRef, form }) {
  const [stage, setStage] = useState('idle')
  const [editing, setEditing] = useState(false)
  const [pdfBusy, setPdfBusy] = useState(false)
  const [hwpBusy, setHwpBusy] = useState(false)
  const generationJobRef = useRef(0)
  const pdfControllerRef = useRef(null)
  const hwpControllerRef = useRef(null)
  const outputToastIdsRef = useRef([])
  const dismissToast = toast.dismiss
  const sourceReady = Boolean(form.sourceFile && rhwp.parsedFile === form.sourceFile)

  const invalidateOutput = useCallback(() => {
    setStage((current) => current === 'done' ? 'idle' : current)
    outputToastIdsRef.current.forEach((id) => dismissToast(id))
    outputToastIdsRef.current = []
    pdfControllerRef.current?.abort()
    hwpControllerRef.current?.abort()
    pdfControllerRef.current = null
    hwpControllerRef.current = null
    setPdfBusy(false)
    setHwpBusy(false)
  }, [dismissToast])

  useEffect(() => {
    if (!outputInvalidationRef) return undefined
    outputInvalidationRef.current = invalidateOutput
    return () => {
      if (outputInvalidationRef.current === invalidateOutput) outputInvalidationRef.current = null
    }
  }, [invalidateOutput, outputInvalidationRef])

  function showOutputFeedback(feedback) {
    const id = showFeedback(feedback, toast)
    if (id !== undefined) outputToastIdsRef.current.push(id)
  }

  function draftContext() {
    return {
      docType: form.docType,
      companyName: form.companyName,
      goal: form.goal,
      notes: form.notes,
      docFields: form.docFields,
      sourceText: rhwp.sourceInsight.extractedText,
      aiProvider: providersInfo.effectiveProvider,
      model: providersInfo.effectiveModel
    }
  }

  function handleCancel() {
    generationJobRef.current += 1
    draftApi.cancelAll()
    rhwp.cancelParsing?.()
    setStage('idle')
    rhwp.setParseStatus(stage === 'analyzing'
      ? '문서 분석을 취소했습니다. 다시 분석하려면 원본 파일을 선택해 주세요.'
      : '작업을 취소했습니다.')
  }

  async function handleFileSelect(file) {
    generationJobRef.current += 1
    const selectionJob = generationJobRef.current
    const preserveRecoveredDraft = Boolean(!form.sourceFile && draftApi.draft)
    rhwp.cancelParsing?.()
    setEditing(false)
    if (!file) {
      setStage('idle')
      form.setSourceFile(null)
      draftApi.cancelAll()
      draftApi.setDraft(null)
      rhwp.clearBuiltPreview()
      rhwp.clearSource?.()
      rhwp.setParseStatus('업로드한 문서를 분석하면 여기 상태가 표시됩니다.')
      return
    }
    form.setSourceFile(file)
    draftApi.cancelAll()
    if (!preserveRecoveredDraft) draftApi.setDraft(null)
    rhwp.clearBuiltPreview()
    setStage('analyzing')
    // HC-2: 변환기 가용 시 서버 MD 추출로 표 구조 보존 원문을 채택 (실패=flat 폴백)
    await rhwp.parseFile(file, {
      serverExtract: Boolean(providersInfo.markdownExtractAvailable),
      serverOutline: true
    })
    if (generationJobRef.current !== selectionJob) return
    setStage('idle')
    if (!form.targetTitle) {
      form.setTargetTitle((title) => title || file.name.replace(/\.(hwp|hwpx)$/i, ''))
    }
  }

  async function handleTrySample({ file, sample }) {
    if (sample?.suggestedTitle) form.setTargetTitle(sample.suggestedTitle)
    if (sample?.docType) form.setDocType(sample.docType)
    toast.info(`샘플 "${sample.label}" 을 불러왔습니다.`)
    await handleFileSelect(file)
  }

  async function handleGenerate() {
    if (!sourceReady) {
      toast.error('원본 문서 분석이 완료되지 않았습니다.')
      return
    }
    if (!providersInfo.hasConfigured && !providersInfo.hasDemo) {
      toast.error('먼저 우측 상단 ⚙ 버튼에서 AI 키를 설정해주세요.', {
        action: { label: '설정 열기', onClick: providersInfo.openSettings }
      })
      return
    }
    if (providersInfo.usingDemo) {
      toast.info(providersInfo.guestDemo
        ? '체험용 초안을 생성합니다. 실제 AI 생성은 로그인 후 사용할 수 있습니다.'
        : '데모 모드로 예시 초안을 생성합니다. API 키를 연결하면 실제 AI로 생성할 수 있습니다.')
    }
    rhwp.clearBuiltPreview()
    generationJobRef.current += 1
    const jobId = generationJobRef.current
    setEditing(true)
    setStage('generating')
    const next = await draftApi.generateDraft({
      sourceFile: form.sourceFile,
      sourceInsight: rhwp.sourceInsight,
      docType: form.docType,
      companyName: form.companyName,
      goal: form.goal,
      notes: form.notes,
      targetTitle: form.targetTitle,
      docFields: form.docFields,
      aiProvider: providersInfo.effectiveProvider,
      aiModel: providersInfo.effectiveModel,
      onOptimistic: () => scrollToPreview(previewPanelRef)
    })
    if (generationJobRef.current !== jobId) return
    if (!next) {
      setStage('error')
      scrollToPreview(previewPanelRef)
      toast.error('AI 초안 생성에 실패했습니다. 우측 패널의 메시지를 확인해주세요.')
      return
    }
    if (next.title) form.setTargetTitle(next.title)
    if (next.usage) toast.info(usageMessage(next.usage))
    setStage('idle')
    rhwp.setParseStatus('AI 초안이 준비됐습니다. 내용을 검토·수정한 뒤 "이 초안으로 HWPX 생성"을 누르세요.')
    scrollToPreview(previewPanelRef)
  }

  async function handleBuild() {
    const formPatch = form.fillMode ? form.formPatch : undefined
    if (form.fillMode ? !formPatch : !draftApi.draft) return
    const jobId = ++generationJobRef.current
    if (!sourceReady) {
      setEditing(true)
      setStage('idle')
      rhwp.setParseStatus('HWPX를 생성하려면 원본 문서를 다시 업로드하고 분석이 끝날 때까지 기다려 주세요.')
      return
    }
    setEditing(false)
    setStage('building')
    rhwp.setParseStatus(formPatch ? '선택한 칸에 입력하고 있습니다…' : '초안 내용을 바탕으로 HWPX 파일을 생성하는 중입니다...')
    const built = await draftApi.buildHwpx({
      draftOverride: draftApi.draft,
      sourceFile: form.sourceFile,
      sourceInsight: rhwp.sourceInsight,
      docType: form.docType,
      docFields: form.docFields, formPatch
    })
    if (generationJobRef.current !== jobId) return
    if (built?.stale) {
      setEditing(true)
      setStage('idle')
      return
    }
    if (built?.incomplete) {
      setEditing(true)
      setStage('error')
      showOutputFeedback(diagramReportFeedback(built.diagramReport))
      scrollToPreview(previewPanelRef)
      return
    }
    if (built?.url) {
      setStage('rendering')
      rhwp.setParseStatus('HWPX를 렌더링해 미리보기에 반영합니다...')
      const rendered = await rhwp.renderBuiltHwpx(built.previewUrl || built.url, built.fileName)
      if (generationJobRef.current !== jobId) return
      if (!draftApi.isBuildCurrent(built)) {
        setEditing(true)
        setStage('idle')
        return
      }
      rhwp.setParseStatus(rendered
        ? '미리보기와 다운로드 파일이 동일한 HWPX로 생성되었습니다.'
        : 'HWPX 파일이 생성되었습니다. 다운로드 버튼으로 받을 수 있습니다.')
      setStage('done')
      showOutputFeedback(diagramReportFeedback(built.diagramReport))
      showOutputFeedback(validationFeedback(built.validation))
    } else {
      setEditing(true)
      setStage('error')
      toast.error('HWPX 빌드에 실패했습니다.')
    }
    scrollToPreview(previewPanelRef)
  }

  function resetWorkMode() {
    generationJobRef.current += 1
    draftApi.cancelAll()
    setStage('idle')
    setEditing(false)
    rhwp.setParseStatus('')
  }

  function handleRegenerateSection(index) {
    if (form.sourceFile && !sourceReady) return
    return draftApi.regenerateSection(index, draftContext())
  }

  function handleEditAgain() {
    setEditing(true)
    setStage('idle')
  }

  async function handleDownloadPdf() {
    if (pdfBusy) return
    pdfControllerRef.current?.abort()
    const controller = new AbortController()
    pdfControllerRef.current = controller
    const revision = draftApi.exportState.revision
    setPdfBusy(true)
    try {
      const ok = await rhwp.exportBuiltPdf(draftApi.exportState.fileName, { signal: controller.signal })
      if (pdfControllerRef.current !== controller || !draftApi.isExportCurrent(revision)) return
      if (ok) toast.success('PDF를 내려받았습니다. (미리보기 기준 — 원본 서식은 HWPX가 정확합니다)')
      else toast.error('PDF로 변환할 문서가 없습니다. 먼저 HWPX를 생성해 주세요.')
    } catch (err) {
      if (err.name === 'AbortError') return
      console.warn('pdf export failed', err)
      toast.error('PDF 변환에 실패했습니다.')
    } finally {
      if (pdfControllerRef.current === controller) {
        pdfControllerRef.current = null
        setPdfBusy(false)
      }
    }
  }

  async function handleDownloadHwp() {
    if (hwpBusy || !draftApi.exportState.fileName) return
    hwpControllerRef.current?.abort()
    const controller = new AbortController()
    hwpControllerRef.current = controller
    const revision = draftApi.exportState.revision
    const fileName = draftApi.exportState.fileName
    setHwpBusy(true)
    try {
      const result = await requestHwpConversion(fileName, { signal: controller.signal })
      if (hwpControllerRef.current !== controller || !draftApi.isExportCurrent(revision)) return
      if (result?.ok && result.downloadUrl) {
        triggerDownload(result.downloadUrl, result.fileName)
        toast.success('구버전 호환용 HWP 변환본을 내려받았습니다. 미리보기와 동일한 원본은 HWPX입니다.')
      } else {
        toast.error('HWP 변환에 실패했습니다. HWPX 다운로드를 이용해 주세요.')
      }
    } catch (error) {
      if (error.name === 'AbortError') return
      toast.error('HWP 변환에 실패했습니다. HWPX 다운로드를 이용해 주세요.')
    } finally {
      if (hwpControllerRef.current === controller) {
        hwpControllerRef.current = null
        setHwpBusy(false)
      }
    }
  }

  return {
    stage,
    sourceReady,
    editing,
    pdfBusy,
    hwpBusy,
    showEmptyState: !form.sourceFile && !draftApi.draft && !rhwp.builtPreview.svgs.length,
    showEditor: Boolean(draftApi.draft) && (editing || !rhwp.builtPreview.svgs.length),
    handleCancel, resetWorkMode,
    handleFileSelect,
    handleTrySample,
    handleGenerate,
    handleBuild,
    handleDownload: draftApi.downloadBuilt,
    handleDownloadPdf,
    handleDownloadHwp,
    handleRegenerateSection,
    handleEditAgain
  }
}
