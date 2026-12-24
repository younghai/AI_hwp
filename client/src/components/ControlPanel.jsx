import { DOC_TYPES, getDocTypeMeta } from '../lib/helpers.js'
import { FormCells } from './FormCells.jsx'
import { Uploader } from './Uploader.jsx'
import { MAX_GOAL_CHARS, MAX_NOTES_CHARS } from '../../../shared/limits.js'
import { countOutlineBodySlots, normalizeTemplateOutline } from '../../../shared/templateOutline.js'

const GOAL_MAX = MAX_GOAL_CHARS
const NOTES_MAX = MAX_NOTES_CHARS

export function ControlPanel({
  onFileSelect,
  sourceFile,
  sourceInsight, fillMode = false, formCells, onFillModeChange, onFill,
  docType, setDocType,
  docFields = {}, setDocField,
  onExportInputsChange,
  companyName, setCompanyName,
  targetTitle, setTargetTitle,
  goal, setGoal,
  notes, setNotes,
  activeModels = [], aiModel, setAiModel,
  hwpConvertAvailable = false,
  canGenerate,
  onGenerate, onDownload,
  onDownloadPdf, canDownloadPdf, pdfBusy,
  onDownloadHwp, hwpBusy,
  draftLoading, exportState, hasDraft, usingDemo,
  parseStatus
}) {
  const hasFile = Boolean(sourceFile)
  const isTemplateMode = sourceInsight.mode === 'hwpx-template'
  const templateOutline = isTemplateMode ? normalizeTemplateOutline(sourceInsight.templateOutline) : null
  const outlineBodySlots = countOutlineBodySlots(templateOutline)
  const bannerVariant = isTemplateMode || hwpConvertAvailable ? 'template' : 'source'
  const diagramIncomplete = Boolean(
    exportState.diagramReport && exportState.diagramReport.embeddedCount < exportState.diagramReport.requestedCount
  )

  return (
    <section className="control-column">
      <div className="panel">
        <p className="section-label">1. 원본 문서 업로드</p>
        <Uploader
          onFileSelect={onFileSelect}
          currentFile={sourceFile}
          currentInsight={sourceInsight}
        />
        {!fillMode && hasFile && sourceInsight.mode ? (
          <div className={`mode-banner mode-banner--${bannerVariant}`} role="status">
            <span className="mode-banner-icon" aria-hidden="true">
              {isTemplateMode ? '🧩' : '✍️'}
            </span>
            <span className="mode-banner-text">
              {isTemplateMode
                ? <><strong>양식 유지 모드</strong> — 업로드한 HWPX 서식·표·레이아웃을 그대로 두고 본문만 AI로 채웁니다.</>
                : hwpConvertAvailable
                  ? <><strong>HWP 변환 모드</strong> — 업로드한 HWP를 HWPX로 변환해 원본 서식·표·이미지를 유지하고 본문만 AI로 채웁니다.</>
                  : <><strong>HWP 변환 불가</strong> — 원본을 HWPX로 저장한 뒤 다시 업로드해 주세요.</>}
            </span>
          </div>
        ) : (
          <p className="helper">
            {fillMode ? '선택한 표의 칸에만 값을 입력합니다.' : 'HWP 또는 HWPX 양식을 업로드하면 새 문서의 양식으로 사용합니다.'}
          </p>
        )}
        {!fillMode && templateOutline && (
          <div className="template-outline" aria-label="양식 구조">
            {templateOutline.mode === 'sections' ? <>
              <p className="template-outline-head">
                <strong>채울 섹션 {templateOutline.sections.length}개</strong>
                <span>본문 단락 {outlineBodySlots}개 공간</span>
              </p>
              <ol className="template-outline-list">
                {templateOutline.sections.map((section, index) => (
                  <li key={`${section.heading}-${index}`}>
                    <span>{section.heading}</span>
                    <small>{section.bodySlots > 0 ? `본문 ${section.bodySlots}단락` : '본문 새로 삽입'}</small>
                  </li>
                ))}
              </ol>
            </> : templateOutline.mode === 'append' ? (
              <p className="template-outline-note"><strong>새 섹션 추가 방식</strong> — 제목 아래에 AI 섹션을 새로 넣습니다.</p>
            ) : (
              <p className="template-outline-note"><strong>본문 구조 확인 필요</strong> — 채울 섹션을 찾지 못했습니다. 초안 생성 후 섹션 구성을 확인해 주세요.</p>
            )}
          </div>
        )}
      </div>

      <div className={`panel ${hasFile ? '' : 'panel--dimmed'}`} aria-disabled={!hasFile}>
        <p className="section-label">2. 생성 조건</p>
        {!hasFile && (
          <p className="panel-dim-hint">먼저 위에서 문서를 업로드하면 생성 조건을 설정할 수 있습니다.</p>
        )}
        {hasFile && isTemplateMode && <label>
          <span>작업 방식</span>
          <select value={fillMode ? 'fill' : 'draft'} disabled={!canGenerate || draftLoading || exportState.loading}
            onChange={(e) => onFillModeChange(e.target.value === 'fill')}>
            <option value="draft">예시 서식으로 AI 초안 작성</option>
            <option value="fill">양식의 지정 칸만 채우기</option>
          </select>
        </label>}
        {fillMode ? <FormCells form={formCells} changedCells={exportState.changedCells} verifiedCellCount={exportState.verifiedCellCount} /> : <>
          <label>
            <span>문서 유형</span>
            <select value={docType} onChange={(e) => {
              setDocType(e.target.value)
              onExportInputsChange?.()
            }}>
              {DOC_TYPES.map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
            <small className="helper">생성할 문서의 성격을 선택하세요.</small>
          </label>
          {getDocTypeMeta(docType).fields.map((field) => (
            <label key={field.key}>
              <span>{field.label}</span>
              <input
                value={docFields[field.key] || ''}
                onChange={(e) => {
                  setDocField(field.key, e.target.value)
                  onExportInputsChange?.()
                }}
                placeholder={field.placeholder}
              />
            </label>
          ))}
          {activeModels.length > 1 && (
            <label>
              <span>AI 모델</span>
              <select value={aiModel} onChange={(e) => setAiModel(e.target.value)}>
                {activeModels.map((m) => (
                  <option key={m.id} value={m.id}>{m.label}</option>
                ))}
              </select>
              <small className="helper">품질·속도·비용이 다릅니다. 응답 후 실제 사용 토큰 기준 비용이 표시됩니다.</small>
            </label>
          )}
          <label>
            <span>회사명</span>
            <input
              value={companyName}
              onChange={(e) => setCompanyName(e.target.value)}
              placeholder="예: Bizmatrixx"
            />
            <small className="helper">문서 전반에 삽입될 회사/기관 이름입니다.</small>
          </label>
          <label>
            <span>목표 제목</span>
            <input
              value={targetTitle}
              onChange={(e) => setTargetTitle(e.target.value)}
              placeholder="예: 2026 상반기 AI 문서 자동화 제안서"
            />
            <small className="helper">비워두면 업로드 파일명에서 자동으로 생성됩니다.</small>
          </label>
          <label>
            <span>생성 요청</span>
            <textarea
              rows="4"
              value={goal}
              maxLength={GOAL_MAX}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="예: 임원 검토용 요약과 실행 계획을 중심으로 재구성해 주세요."
            />
            <small className="helper helper-counter">
              핵심 목적/독자/톤을 1–2문장으로 적어주세요. <span>{goal.length}/{GOAL_MAX}</span>
            </small>
          </label>
          <label>
            <span>추가 메모</span>
            <textarea
              rows="4"
              value={notes}
              maxLength={NOTES_MAX}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="예: 3분기 KPI 수치는 초안 단계에서 제외해 주세요."
            />
            <small className="helper helper-counter">
              반영할 제약·선호 사항을 자유롭게 남겨주세요. <span>{notes.length}/{NOTES_MAX}</span>
            </small>
          </label>
        </>}
        <div className="button-row">
          {fillMode ? <button className="primary-button" type="button" onClick={onFill}
            disabled={!canGenerate || !formCells.patch || exportState.loading}>
            {exportState.loading ? '양식 생성 중…' : '입력한 칸으로 HWPX 생성'}
          </button> : (
            <button className="primary-button" type="button" onClick={onGenerate} disabled={!canGenerate || draftLoading || exportState.loading}>
            {draftLoading
              ? '초안 생성 중...'
              : exportState.loading
                ? 'HWPX 생성 중...'
                : hasDraft ? '초안 재생성' : usingDemo ? '데모로 초안 생성' : '초안 생성'}
            </button>
          )}
          <button className="secondary-button" type="button" onClick={onDownload} disabled={!exportState.url || exportState.loading}>
            HWPX 다운로드
          </button>
          {hwpConvertAvailable && exportState.url && (
            <button className="secondary-button" type="button" onClick={onDownloadHwp} disabled={hwpBusy}>
              {hwpBusy ? 'HWP 변환 중…' : 'HWP로 받기'}
            </button>
          )}
        </div>
        {canDownloadPdf && (
          <button className="secondary-button pdf-button" type="button" onClick={onDownloadPdf} disabled={pdfBusy}>
            {pdfBusy ? 'PDF 변환 중…' : '📄 PDF로 받기 (미리보기 기준)'}
          </button>
        )}
        {exportState.url && (
          <button className="download-link" type="button" onClick={onDownload}>
            {exportState.fileName} 다운로드
          </button>
        )}
        {diagramIncomplete && (
          <p className="status-message" role="alert">
            다이어그램 {exportState.diagramReport.embeddedCount}/{exportState.diagramReport.requestedCount}개만 반영되어 다운로드를 차단했습니다. 누락된 다이어그램을 제거하거나 다시 생성해 주세요.
          </p>
        )}
        <p className="status-message">{parseStatus}</p>
      </div>
    </section>
  )
}
