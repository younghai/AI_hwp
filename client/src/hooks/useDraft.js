import { useEffect, useRef, useState } from 'react'
import { buildOptimisticDraft, triggerDownload, estimateTemplateSlots, withSectionIds, newSectionId } from '../lib/helpers.js'
import { clearSavedDraft, loadSavedDraft, saveDraft } from '../lib/draftAutosave.js'
import { phaseLabel, streamGenerateDraft } from '../lib/draftStream.js'
import { buildExportFormData } from '../lib/exportForm.js'
import { countOutlineBodySlots, normalizeTemplateOutline } from '../../../shared/templateOutline.js'

const EXPORT_INITIAL = { loading: false, url: '', fileName: '', message: '', validation: null, diagramReport: null }

export function useDraft({ setParseStatus, onDraftInvalidated }) {
  const [draft, setDraft] = useState(null)
  const [draftLoading, setDraftLoading] = useState(false)
  const [exportState, setExportState] = useState(EXPORT_INITIAL)
  const [recoverable, setRecoverable] = useState(loadSavedDraft)
  const draftRef = useRef(null)
  const draftRevisionRef = useRef(0)
  const draftControllerRef = useRef(null)
  const exportControllerRef = useRef(null)
  const completedBuildRef = useRef(null)
  const regenerationControllersRef = useRef(new Map())

  useEffect(() => {
    if (!draft || draft.engine === 'optimistic-preview') return
    saveDraft(draft)
  }, [draft])

  function recoverDraft() {
    if (recoverable?.draft) {
      // 구버전 autosave 에는 섹션 id 가 없을 수 있다 — 복구 시 정규화(SPEC-P1b).
      replaceDraft(withSectionIds(recoverable.draft))
      setParseStatus('이전에 작업하던 초안을 복구했습니다. 원본 파일을 다시 업로드하면 이 초안으로 HWPX를 생성할 수 있습니다.')
    }
    setRecoverable(null)
  }

  function dismissRecovery() {
    setRecoverable(null)
    clearSavedDraft()
  }

  function resetExport() {
    completedBuildRef.current = null
    setExportState(EXPORT_INITIAL)
  }

  function cancelRegenerations() {
    for (const controller of regenerationControllersRef.current.values()) controller.abort()
    regenerationControllersRef.current.clear()
  }

  function invalidateBuiltOutput() {
    const needsRebuild = Boolean(completedBuildRef.current || exportControllerRef.current)
    exportControllerRef.current?.abort()
    exportControllerRef.current = null
    resetExport()
    onDraftInvalidated?.()
    if (needsRebuild) setParseStatus('초안 또는 문서 정보가 변경되었습니다. HWPX를 다시 생성해 주세요.')
  }

  function replaceDraft(nextOrUpdater, { invalidate = true, cancelRegeneration = true } = {}) {
    const current = draftRef.current
    const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(current) : nextOrUpdater
    if (next === current) return current
    if (cancelRegeneration) cancelRegenerations()
    draftRef.current = next
    draftRevisionRef.current += 1
    setDraft(next)
    if (invalidate) invalidateBuiltOutput()
    return next
  }

  async function generateDraft({ sourceFile, sourceInsight, docType, companyName, goal, notes, targetTitle, docFields, aiProvider, aiModel, onOptimistic }) {
    if (!sourceFile) {
      setParseStatus('먼저 HWP 또는 HWPX 문서를 업로드해 주세요.')
      return null
    }

    draftControllerRef.current?.abort()
    const controller = new AbortController()
    draftControllerRef.current = controller

    setDraftLoading(true)
    resetExport()
    const optimistic = buildOptimisticDraft({ sourceInsight, docType, companyName, goal, notes, targetTitle })
    replaceDraft(optimistic)
    const generationRevision = draftRevisionRef.current
    setParseStatus('오른쪽에 초안 미리보기를 먼저 표시했습니다. 서버 응답이 오면 최신 내용으로 갱신됩니다.')
    onOptimistic?.()

    try {
      const templateOutline = sourceInsight.mode === 'hwpx-template'
        ? normalizeTemplateOutline(sourceInsight.templateOutline)
        : null
      const templateBodySlots = templateOutline
        ? countOutlineBodySlots(templateOutline)
        : (sourceInsight.mode === 'hwpx-template' ? estimateTemplateSlots(sourceInsight.extractedText) : 0)
      const body = {
        fileName: sourceInsight.fileName, sourceText: sourceInsight.extractedText,
        docType, companyName, goal, notes, targetTitle, aiProvider,
        docFields: docFields || {}, model: aiModel, templateBodySlots,
        ...(templateOutline ? { templateOutline } : {})
      }

      const nextDraft = await streamGenerateDraft(body, controller.signal, (p) => setParseStatus(phaseLabel(p)))
      if (draftControllerRef.current !== controller || draftRevisionRef.current !== generationRevision) return null

      const normalized = withSectionIds(nextDraft)
      replaceDraft(normalized, { cancelRegeneration: false })
      setParseStatus('업로드 문서를 바탕으로 새 문서 초안이 생성되었고, 오른쪽 미리보기에 바로 반영되었습니다.')
      return normalized
    } catch (error) {
      if (error.name === 'AbortError') return null
      if (draftControllerRef.current === controller && draftRevisionRef.current === generationRevision) {
        replaceDraft(null)
      }
      setParseStatus(`AI 초안 생성 실패: ${error.message}`)
      return null
    } finally {
      if (draftControllerRef.current === controller) {
        draftControllerRef.current = null
        setDraftLoading(false)
      }
    }
  }

  async function buildHwpx({ draftOverride, sourceFile, sourceInsight, docType, docFields, formPatch }) {
    const activeDraft = draftRef.current || draftOverride
    if ((!activeDraft && !formPatch) || !sourceFile) {
      setParseStatus('먼저 문서를 업로드하고 초안을 생성해 주세요.')
      return null
    }

    exportControllerRef.current?.abort()
    const controller = new AbortController()
    exportControllerRef.current = controller
    const buildRevision = draftRevisionRef.current

    completedBuildRef.current = null
    setExportState({ ...EXPORT_INITIAL, loading: true })

    try {
      const formData = await buildExportFormData({ draft: activeDraft, sourceFile, sourceInsight, docType, docFields, formPatch, signal: controller.signal })
      if (draftRevisionRef.current !== buildRevision || exportControllerRef.current !== controller) return { stale: true }

      const response = await fetch('/api/export-hwpx', { method: 'POST', body: formData, signal: controller.signal })
      const payload = await response.json()
      if (!response.ok || !payload.ok) throw new Error(payload.error || 'HWPX 생성에 실패했습니다.')
      if (draftRevisionRef.current !== buildRevision || exportControllerRef.current !== controller) return { stale: true }
      const diagramReport = payload.diagramReport || null
      const diagramIncomplete = Boolean(diagramReport && diagramReport.embeddedCount < diagramReport.requestedCount)
      const result = {
        url: diagramIncomplete ? '' : payload.downloadUrl,
        previewUrl: diagramIncomplete ? '' : (payload.previewUrl || payload.downloadUrl),
        generatedUrl: payload.downloadUrl,
        fileName: payload.fileName,
        message: payload.message,
        validation: payload.validation || null,
        diagramReport,
        changedCells: payload.changedCells,
        verifiedCellCount: payload.verifiedCellCount,
        incomplete: diagramIncomplete,
        revision: buildRevision
      }
      if (!diagramIncomplete) completedBuildRef.current = result
      setExportState({ loading: false, ...result })
      setParseStatus(diagramIncomplete
        ? `HWPX 생성이 완료되지 않았습니다. 다이어그램 ${diagramReport.embeddedCount}/${diagramReport.requestedCount}개만 반영되었습니다.`
        : payload.message)
      return result
    } catch (error) {
      if (error.name === 'AbortError') return { stale: true }
      resetExport()
      setParseStatus(error.message)
      return null
    }
  }

  function downloadBuilt() {
    if (!exportState.url) return setParseStatus('다운로드할 HWPX가 아직 준비되지 않았습니다.')
    triggerDownload(exportState.url, exportState.fileName)
  }

  function cancelAll() {
    draftControllerRef.current?.abort()
    exportControllerRef.current?.abort()
    draftControllerRef.current = null
    exportControllerRef.current = null
    cancelRegenerations()
    setDraftLoading(false)
    resetExport()
    onDraftInvalidated?.()
  }

  function patchDraft(mutator, options) {
    const current = draftRef.current
    if (!current) return current
    draftControllerRef.current?.abort()
    draftControllerRef.current = null
    setDraftLoading(false)
    const next = mutator(current)
    if (!next || next === current) return current
    return replaceDraft({
      ...next,
      engine: next.engine === 'optimistic-preview' ? next.engine : (next.engine || 'edited'),
      edited: true
    }, options)
  }

  function updateSection(index, patch) {
    patchDraft((d) => {
      const sections = d.sections.map((s, i) => (i === index ? { ...s, ...patch } : s))
      return { ...d, sections, toc: sections.map((s) => s.heading) }
    })
  }

  function addSection(afterIndex) {
    patchDraft((d) => {
      const sections = [...d.sections]
      const at = typeof afterIndex === 'number' ? afterIndex + 1 : sections.length
      sections.splice(at, 0, { id: newSectionId(), heading: '새 섹션', body: '' })
      return { ...d, sections, toc: sections.map((s) => s.heading) }
    })
  }

  function removeSection(index) {
    patchDraft((d) => {
      if (d.sections.length <= 1) return d
      const sections = d.sections.filter((_, i) => i !== index)
      return { ...d, sections, toc: sections.map((s) => s.heading) }
    })
  }

  function moveSection(index, dir) {
    patchDraft((d) => {
      const target = index + dir
      if (target < 0 || target >= d.sections.length) return d
      const sections = [...d.sections]
      ;[sections[index], sections[target]] = [sections[target], sections[index]]
      return { ...d, sections, toc: sections.map((s) => s.heading) }
    })
  }

  function updateTitle(title) {
    patchDraft((d) => ({ ...d, title }))
  }

  async function regenerateSection(index, context) {
    const current = draftRef.current
    if (!current || !current.sections[index]) return
    const section = current.sections[index]
    const sectionId = section.id
    regenerationControllersRef.current.get(sectionId)?.abort()
    const controller = new AbortController()
    regenerationControllersRef.current.set(sectionId, controller)
    invalidateBuiltOutput()
    replaceDraft((latest) => ({
      ...latest,
      sections: latest.sections.map((item) => item.id === sectionId ? { ...item, regenerating: true } : item)
    }), { invalidate: false, cancelRegeneration: false })
    try {
      const response = await fetch('/api/regenerate-section', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          heading: section.heading, title: current.title,
          otherHeadings: current.sections.filter((_, i) => i !== index).map((s) => s.heading),
          ...context
        }),
        signal: controller.signal
      })
      const payload = await response.json()
      if (!response.ok || !payload.ok) throw new Error(payload.error || '섹션 재생성에 실패했습니다.')
      if (regenerationControllersRef.current.get(sectionId) !== controller) return null
      patchDraft((latest) => {
        if (!latest.sections.some((item) => item.id === sectionId)) return latest
        const sections = latest.sections.map((item) => item.id === sectionId
          ? { ...item, body: payload.body, regenerating: false }
          : item)
        return { ...latest, sections }
      }, { cancelRegeneration: false })
      return payload.body
    } catch (error) {
      if (error.name === 'AbortError') return null
      replaceDraft((latest) => latest ? ({
        ...latest,
        sections: latest.sections.map((item) => item.id === sectionId ? { ...item, regenerating: false } : item)
      }) : latest, { invalidate: false, cancelRegeneration: false })
      setParseStatus(`섹션 재생성 실패: ${error.message}`)
      return null
    } finally {
      if (regenerationControllersRef.current.get(sectionId) === controller) {
        regenerationControllersRef.current.delete(sectionId)
      }
    }
  }

  function isBuildCurrent(result) {
    return Boolean(result && completedBuildRef.current === result && draftRevisionRef.current === result.revision)
  }

  function isExportCurrent(revision) {
    return Boolean(completedBuildRef.current && completedBuildRef.current.revision === revision)
  }

  return {
    draft, setDraft: replaceDraft, draftLoading, exportState, generateDraft, buildHwpx, downloadBuilt, cancelAll,
    invalidateBuiltOutput, isBuildCurrent, isExportCurrent,
    updateSection, addSection, removeSection, moveSection, updateTitle, regenerateSection, recoverable, recoverDraft, dismissRecovery
  }
}
