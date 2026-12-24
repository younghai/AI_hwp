import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('../components/TopBar.jsx', () => ({ TopBar: () => null }))
vi.mock('../components/LoginOverlay.jsx', () => ({ LoginOverlay: () => null }))
vi.mock('../components/ProviderSettings.jsx', () => ({ ProviderSettings: () => null }))
vi.mock('../components/ControlPanel.jsx', () => ({ ControlPanel: () => null }))
vi.mock('../components/ProgressStepper.jsx', () => ({ ProgressStepper: () => null }))
vi.mock('../components/ValidationPanel.jsx', () => ({ ValidationPanel: () => null }))
vi.mock('../components/HistoryPanel.jsx', () => ({ HistoryPanel: () => null }))
vi.mock('../components/EmptyState.jsx', () => ({ EmptyState: () => null }))
vi.mock('../components/Toast.jsx', () => ({ ToastContainer: () => null }))
vi.mock('../components/RecoveryBanner.jsx', () => ({ RecoveryBanner: () => null }))
vi.mock('../components/PreviewPanel.jsx', async () => {
  const { forwardRef } = await import('react')
  return {
    PreviewPanel: forwardRef(function PreviewPanel({ canBuild }, _ref) {
      return <button disabled={!canBuild}>build recovered draft</button>
    })
  }
})

vi.mock('../hooks/useAuth.js', () => ({
  useAuth: () => ({ user: null, logout: vi.fn(), loginWithPopup: vi.fn() })
}))
vi.mock('../hooks/useProviders.js', () => ({
  useProviders: () => ({
    providers: [],
    capabilities: {},
    hasConfigured: false,
    hasDemo: true,
    aiProvider: 'mock',
    aiModel: 'mock',
    activeModels: [],
    setAiProvider: vi.fn(),
    setAiModel: vi.fn(),
    refresh: vi.fn()
  })
}))
vi.mock('../hooks/useRhwp.js', () => ({
  useRhwp: () => ({
    parsedFile: null,
    sourceInsight: {},
    parseStatus: '',
    builtPreview: { svgs: [] },
    setParseStatus: vi.fn(),
    clearBuiltPreview: vi.fn()
  })
}))
vi.mock('../hooks/useDraft.js', () => ({
  useDraft: () => ({
    draft: { title: 'Recovered', sections: [{ id: 's1', heading: 'A', body: 'B' }] },
    recoverable: null,
    exportState: { loading: false, url: '', fileName: '' },
    updateTitle: vi.fn(),
    updateSection: vi.fn(),
    addSection: vi.fn(),
    removeSection: vi.fn(),
    moveSection: vi.fn(),
    invalidateBuiltOutput: vi.fn()
  })
}))
vi.mock('../hooks/useToast.js', () => ({
  useToast: () => ({ toasts: [], dismiss: vi.fn(), error: vi.fn() })
}))
vi.mock('../hooks/useDocumentFlow.js', () => ({
  useDocumentFlow: () => ({
    showEmptyState: false,
    showEditor: true,
    editing: true,
    stage: 'idle',
    pdfBusy: false,
    hwpBusy: false,
    handleCancel: vi.fn(),
    handleBuild: vi.fn()
  })
}))

import App from '../App.jsx'

describe('App build gating', () => {
  it('does not treat a missing source and missing parsed file as a valid match', () => {
    render(<App />)

    expect(screen.getByRole('button', { name: 'build recovered draft' })).toBeDisabled()
  })
})
