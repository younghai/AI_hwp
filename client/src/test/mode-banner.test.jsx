import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { ControlPanel } from '../components/ControlPanel.jsx'

afterEach(() => {
  cleanup()
})

function renderControlPanel({ mode, hwpConvertAvailable = false, templateOutline = null }) {
  return render(
    <ControlPanel
      onFileSelect={vi.fn()}
      sourceFile={{ name: mode === 'hwpx-template' ? 'template.hwpx' : 'source.hwp', size: 1024 }}
      sourceInsight={{ mode, pageCount: 1, templateOutline }}
      docType="report"
      setDocType={vi.fn()}
      docFields={{}}
      setDocField={vi.fn()}
      companyName="Bizmatrixx"
      setCompanyName={vi.fn()}
      targetTitle=""
      setTargetTitle={vi.fn()}
      goal=""
      setGoal={vi.fn()}
      notes=""
      setNotes={vi.fn()}
      activeModels={[]}
      aiModel=""
      setAiModel={vi.fn()}
      hwpConvertAvailable={hwpConvertAvailable}
      onGenerate={vi.fn()}
      onDownload={vi.fn()}
      onDownloadPdf={vi.fn()}
      canDownloadPdf={false}
      pdfBusy={false}
      draftLoading={false}
      exportState={{ loading: false, url: '', fileName: '' }}
      hasDraft={false}
      usingDemo={false}
      parseStatus=""
    />
  )
}

describe('mode banner', () => {
  it('keeps the HWPX template text for uploaded templates', () => {
    renderControlPanel({ mode: 'hwpx-template', hwpConvertAvailable: true })

    expect(screen.getByRole('status')).toHaveClass('mode-banner--template')
    expect(screen.getByText('양식 유지 모드')).toBeInTheDocument()
    expect(screen.getByText(/업로드한 HWPX 서식·표·레이아웃을 그대로 두고 본문만 AI로 채웁니다/)).toBeInTheDocument()
  })

  it('shows HWP conversion text when the converter is available', () => {
    renderControlPanel({ mode: 'hwp-source', hwpConvertAvailable: true })

    expect(screen.getByRole('status')).toHaveClass('mode-banner--template')
    expect(screen.getByText('HWP 변환 모드')).toBeInTheDocument()
    expect(screen.getByText(/업로드한 HWP를 HWPX로 변환해 원본 서식·표·이미지를 유지하고 본문만 AI로 채웁니다/)).toBeInTheDocument()
  })

  it('shows the fillable template sections and their body-space counts', () => {
    renderControlPanel({
      mode: 'hwpx-template',
      templateOutline: {
        mode: 'sections',
        title: '원본 제목',
        sections: [
          { heading: '개요', bodySlots: 2 },
          { heading: '실행 일정', bodySlots: 0 }
        ]
      }
    })

    expect(screen.getByText('채울 섹션 2개')).toBeInTheDocument()
    expect(screen.getByText('본문 단락 2개 공간')).toBeInTheDocument()
    expect(screen.getByText('개요')).toBeInTheDocument()
    expect(screen.getByText('본문 2단락')).toBeInTheDocument()
    expect(screen.getByText('실행 일정')).toBeInTheDocument()
    expect(screen.getByText('본문 새로 삽입')).toBeInTheDocument()
  })

  it('explains append mode without inventing template sections', () => {
    renderControlPanel({
      mode: 'hwpx-template',
      templateOutline: { mode: 'append', title: '원본 제목', sections: [] }
    })

    expect(screen.getByText('새 섹션 추가 방식')).toBeInTheDocument()
    expect(screen.getByText(/제목 아래에 AI 섹션을 새로 넣습니다/)).toBeInTheDocument()
  })

  it('offers HWPX upload when HWP conversion is unavailable', () => {
    renderControlPanel({ mode: 'hwp-source', hwpConvertAvailable: false })

    expect(screen.getByRole('status')).toHaveClass('mode-banner--source')
    expect(screen.getByText('HWP 변환 불가')).toBeInTheDocument()
    expect(screen.getByText(/원본을 HWPX로 저장한 뒤 다시 업로드/)).toBeInTheDocument()
  })
})
