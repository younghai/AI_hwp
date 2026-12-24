import { useRef, useState } from 'react'
import { TopBar } from './components/TopBar.jsx'
import { LoginOverlay } from './components/LoginOverlay.jsx'
import { ProviderSettings } from './components/ProviderSettings.jsx'
import { ControlPanel } from './components/ControlPanel.jsx'
import { PreviewPanel } from './components/PreviewPanel.jsx'
import { ProgressStepper } from './components/ProgressStepper.jsx'
import { ValidationPanel } from './components/ValidationPanel.jsx'
import { HistoryPanel } from './components/HistoryPanel.jsx'
import { EmptyState } from './components/EmptyState.jsx'
import { ErrorBoundary } from './components/ErrorBoundary.jsx'
import { ToastContainer } from './components/Toast.jsx'
import { RecoveryBanner } from './components/RecoveryBanner.jsx'
import { useProviders } from './hooks/useProviders.js'
import { useRhwp } from './hooks/useRhwp.js'
import { useFormCells } from './hooks/useFormCells.js'
import { useDraft } from './hooks/useDraft.js'
import { useAuth } from './hooks/useAuth.js'
import { useDownloadLogin } from './hooks/useDownloadLogin.js'
import { useToast } from './hooks/useToast.js'
import { useDocumentFlow } from './hooks/useDocumentFlow.js'
import { providerListErrorMessage } from './lib/feedback.js'

export default function App() {
  const previewPanelRef = useRef(null)
  const outputInvalidationRef = useRef(null)

  const [sourceFile, setSourceFile] = useState(null)
  const [fillMode, setFillMode] = useState(false)
  const [docType, setDocType] = useState('report')
  const [companyName, setCompanyName] = useState('Bizmatrixx')
  const [goal, setGoal] = useState('업로드한 문서의 핵심 내용을 바탕으로 임원 검토용 초안을 만들어 주세요.')
  const [notes, setNotes] = useState('핵심 메시지는 유지하고, 목차는 더 명확하게 재구성해 주세요.')
  const [targetTitle, setTargetTitle] = useState('')
  const [docFields, setDocFields] = useState({})
  const [showSettings, setShowSettings] = useState(false)

  function handleDocTypeChange(next) {
    setDocType(next)
    setDocFields({})
  }
  function setDocField(key, value) {
    setDocFields((prev) => ({ ...prev, [key]: value }))
  }

  const { user, logout, loginWithPopup } = useAuth()
  const toast = useToast()

  const providersInfo = useProviders((err) => {
    console.warn('providers fetch failed', err)
    toast.error(providerListErrorMessage())
  }, user?.id)

  const guestDemo = providersInfo.capabilities?.requiresSession === true && !user
  const hasConfigured = providersInfo.hasConfigured && !guestDemo
  const usingDemo = guestDemo || (!hasConfigured && providersInfo.hasDemo)
  const effectiveProvider = usingDemo ? 'mock' : providersInfo.aiProvider
  const effectiveModel = usingDemo ? 'mock' : providersInfo.aiModel
  const hwpConvertAvailable = Boolean(providersInfo.capabilities?.hwpConvert)
  const markdownExtractAvailable = !guestDemo && Boolean(providersInfo.capabilities?.markdownExtract ?? hwpConvertAvailable)
  const rhwp = useRhwp()
  const draftApi = useDraft({
    setParseStatus: rhwp.setParseStatus,
    onDraftInvalidated: () => {
      rhwp.clearBuiltPreview()
      outputInvalidationRef.current?.()
    }
  })
  const formCells = useFormCells(fillMode ? sourceFile : null, draftApi.invalidateBuiltOutput)
  const downloadLogin = useDownloadLogin({ user, outputUrl: draftApi.exportState.url })
  const flow = useDocumentFlow({
    rhwp,
    draftApi,
    toast,
    providersInfo: {
      hasConfigured, hasDemo: providersInfo.hasDemo, usingDemo, guestDemo,
      effectiveProvider, effectiveModel, markdownExtractAvailable, openSettings: () => setShowSettings(true)
    },
    previewPanelRef,
    outputInvalidationRef,
    form: {
      sourceFile, setSourceFile, docType, setDocType, companyName, goal, notes,
      targetTitle, setTargetTitle, docFields, fillMode, formPatch: formCells.patch
    }
  })

  return (
    <ErrorBoundary>
      <div className="app-shell">
        {downloadLogin.showLogin && (
          <LoginOverlay onLogin={loginWithPopup} onClose={downloadLogin.dismissLogin} />
        )}
      <TopBar
        hasConfigured={hasConfigured}
        usingDemo={usingDemo}
        activeProviderLabel={providersInfo.activeProvider?.label}
        onOpenSettings={() => setShowSettings(true)}
        user={user}
        onLogin={loginWithPopup}
        onLogout={logout}
      />

      <ProviderSettings
        open={showSettings}
        providers={providersInfo.providers}
        aiProvider={providersInfo.aiProvider}
        setAiProvider={providersInfo.setAiProvider}
        settingsWritable={providersInfo.capabilities?.settingsWritable !== false}
        refreshProviders={providersInfo.refresh}
        onClose={() => setShowSettings(false)}
      />

      <main className="workspace">
        <ControlPanel
          onFileSelect={(file) => {
            formCells.reset()
            setFillMode(false)
            flow.handleFileSelect(file)
          }}
          fillMode={fillMode} formCells={formCells}
          onFillModeChange={(enabled) => {
            formCells.reset()
            flow.resetWorkMode()
            setFillMode(enabled)
          }}
          onFill={flow.handleBuild}
          sourceFile={sourceFile}
          sourceInsight={rhwp.sourceInsight}
          docType={docType} setDocType={handleDocTypeChange}
          docFields={docFields} setDocField={setDocField}
          onExportInputsChange={draftApi.invalidateBuiltOutput}
          companyName={companyName} setCompanyName={setCompanyName}
          targetTitle={targetTitle} setTargetTitle={setTargetTitle}
          goal={goal} setGoal={setGoal}
          notes={notes} setNotes={setNotes}
          activeModels={guestDemo ? [] : providersInfo.activeModels} aiModel={providersInfo.aiModel} setAiModel={providersInfo.setAiModel}
          hwpConvertAvailable={hwpConvertAvailable}
          canGenerate={flow.sourceReady}
          onGenerate={flow.handleGenerate}
          onDownload={() => downloadLogin.requestDownload(flow.handleDownload)}
          onDownloadPdf={() => downloadLogin.requestDownload(flow.handleDownloadPdf)}
          onDownloadHwp={() => downloadLogin.requestDownload(flow.handleDownloadHwp)}
          canDownloadPdf={rhwp.builtPreview.svgs.length > 0}
          pdfBusy={flow.pdfBusy}
          hwpBusy={flow.hwpBusy}
          draftLoading={draftApi.draftLoading}
          exportState={draftApi.exportState}
          hasDraft={Boolean(draftApi.draft)}
          usingDemo={usingDemo}
          parseStatus={rhwp.parseStatus}
        />

        <div className="preview-column">
          {!fillMode && draftApi.recoverable && !draftApi.draft && (
            <RecoveryBanner recoverable={draftApi.recoverable} onRecover={draftApi.recoverDraft} onDismiss={draftApi.dismissRecovery} />
          )}

          {flow.showEmptyState && <EmptyState onTrySample={(selection) => {
            formCells.reset()
            setFillMode(selection.sample.workMode === 'form-fill')
            flow.handleTrySample(selection)
          }} />}

          <ProgressStepper stage={flow.stage} fillMode={fillMode} onCancel={flow.handleCancel} />

          <PreviewPanel
            ref={previewPanelRef}
            draft={draftApi.draft}
            sourceInsight={rhwp.sourceInsight}
            docType={fillMode ? null : docType}
            parseStatus={rhwp.parseStatus}
            builtPreview={rhwp.builtPreview}
            showEditor={!fillMode && flow.showEditor}
            editing={flow.editing}
            building={draftApi.exportState.loading}
            canRegenerate={(providersInfo.hasConfigured || providersInfo.hasDemo) && (!sourceFile || flow.sourceReady)}
            canBuild={flow.sourceReady}
            onTitleChange={draftApi.updateTitle}
            onSectionChange={draftApi.updateSection}
            onAddSection={draftApi.addSection}
            onRemoveSection={draftApi.removeSection}
            onMoveSection={draftApi.moveSection}
            onRegenerateSection={flow.handleRegenerateSection}
            onBuild={flow.handleBuild}
            onEditAgain={fillMode ? null : flow.handleEditAgain}
          />

          {draftApi.exportState.validation && (
            <ValidationPanel validation={draftApi.exportState.validation} />
          )}

          {user && <HistoryPanel key={user.id} refreshKey={draftApi.exportState.url} />}
        </div>
      </main>

      <ToastContainer toasts={toast.toasts} onDismiss={toast.dismiss} />
    </div>
    </ErrorBoundary>
  )
}
