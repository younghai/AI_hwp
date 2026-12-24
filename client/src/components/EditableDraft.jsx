import { renderDiagramSvg } from '../lib/diagrams.js'
import { diagramTableRows, isEditableDiagram } from '../../../shared/diagramTables.js'

function DraftDiagram({ diagram }) {
  if (isEditableDiagram(diagram.type)) {
    const [header, ...rows] = diagramTableRows(diagram)
    if (!header) return null
    return (
      <div className="diagram-preview">
        <table className="draft-diagram-table">
          {diagram.title && <caption>{diagram.title}</caption>}
          <thead><tr>{header.map((text, index) => <th key={index} scope="col">{text}</th>)}</tr></thead>
          <tbody>{rows.map((row, index) => (
            <tr key={index}>{row.map((text, column) => <td key={column}>{text}</td>)}</tr>
          ))}</tbody>
        </table>
      </div>
    )
  }
  const svg = renderDiagramSvg(diagram)
  return svg ? <div className="diagram-preview" dangerouslySetInnerHTML={{ __html: svg }} /> : null
}

// Editable review surface for the AI draft (review PO-01). Every edit flows
// straight into the draft state, so the built HWPX reflects exactly what the
// user sees here — the "생성 → 검토·수정 → 확정" loop.
export function EditableDraft({
  draft,
  isOptimistic,
  building,
  canRegenerate,
  canBuild = true,
  onTitleChange,
  onSectionChange,
  onAddSection,
  onRemoveSection,
  onMoveSection,
  onRegenerateSection,
  onBuild
}) {
  const sections = draft.sections || []

  return (
    <div className="editable-draft">
      <div className="editable-draft-head">
        <label className="editable-title-field">
          <span>문서 제목</span>
          <input
            value={draft.title || ''}
            onChange={(e) => onTitleChange(e.target.value)}
            placeholder="문서 제목"
          />
        </label>
        {draft.summary && <p className="editable-draft-summary">{draft.summary}</p>}
      </div>

      {isOptimistic ? (
        <>
          <p className="editable-draft-hint">AI가 초안을 작성하는 중입니다. 잠시 후 이 자리에 실제 내용이 채워집니다.</p>
          <ol className="editable-sections" aria-busy="true">
            {sections.map((section, index) => (
              <li key={section.id || index} className="editable-section is-skeleton">
                <div className="editable-section-toolbar">
                  <span className="editable-section-num">{index + 1}</span>
                  <span className="skeleton-heading">{section.heading}</span>
                </div>
                <div className="skeleton-lines">
                  <span className="skeleton-line" />
                  <span className="skeleton-line" />
                  <span className="skeleton-line short" />
                </div>
              </li>
            ))}
          </ol>
        </>
      ) : (
      <ol className="editable-sections">
        {sections.map((section, index) => {
          // id 우선 매칭(heading 폴백) — python 의 배치 규칙(afterSectionId exact,
          // legacy substring 폴백)과 대칭이어야 heading 리네임 후에도
          // 미리보기 == 다운로드가 유지된다 (SPEC-P1b).
          const diagrams = (draft.diagrams || []).filter((d) =>
            d.afterSectionId ? d.afterSectionId === section.id : d.afterSection === section.heading
          )
          return (
            <li key={section.id || index} className="editable-section">
              <div className="editable-section-toolbar">
                <span className="editable-section-num">{index + 1}</span>
                <input
                  className="editable-section-heading"
                  value={section.heading}
                  onChange={(e) => onSectionChange(index, { heading: e.target.value })}
                  placeholder="섹션 제목"
                  aria-label={`섹션 ${index + 1} 제목`}
                />
                <div className="editable-section-actions">
                  <button type="button" onClick={() => onMoveSection(index, -1)} disabled={index === 0} aria-label="위로" title="위로">↑</button>
                  <button type="button" onClick={() => onMoveSection(index, 1)} disabled={index === sections.length - 1} aria-label="아래로" title="아래로">↓</button>
                  {canRegenerate && (
                    <button
                      type="button"
                      className="editable-regen"
                      onClick={() => onRegenerateSection(index)}
                      disabled={section.regenerating}
                      title="이 섹션만 AI로 다시 생성"
                    >
                      {section.regenerating ? '생성 중…' : '↻ AI'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="editable-remove"
                    onClick={() => onRemoveSection(index)}
                    disabled={sections.length <= 1}
                    aria-label="섹션 삭제"
                    title="섹션 삭제"
                  >✕</button>
                </div>
              </div>
              <textarea
                className="editable-section-body"
                value={section.body}
                onChange={(e) => onSectionChange(index, { body: e.target.value })}
                placeholder="섹션 본문을 입력하거나 AI 생성 결과를 수정하세요."
                rows={Math.max(3, Math.ceil((section.body || '').length / 45))}
                aria-label={`섹션 ${index + 1} 본문`}
              />
              {diagrams.map((diagram, index) => <DraftDiagram key={index} diagram={diagram} />)}
              <button type="button" className="editable-add-between" onClick={() => onAddSection(index)}>
                + 여기에 섹션 추가
              </button>
            </li>
          )
        })}
      </ol>
      )}

      {!isOptimistic && (
        <div className="editable-draft-footer">
          <button type="button" className="secondary-button" onClick={() => onAddSection(sections.length - 1)}>
            + 섹션 추가
          </button>
          <button type="button" className="primary-button" onClick={onBuild} disabled={building || !canBuild}>
            {building ? 'HWPX 생성 중…' : canBuild ? '이 초안으로 HWPX 생성' : '원본 문서를 다시 업로드해 주세요'}
          </button>
        </div>
      )}
    </div>
  )
}
