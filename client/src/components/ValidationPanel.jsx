import { useMemo, useState } from 'react'

const AXIS_META = {
  rule:      { label: '규칙 적합성',    icon: '📋', color: '#dc2626', desc: '폰트/크기/스타일 조직 규정 준수' },
  structure: { label: '구조 무결성',    icon: '🔗', color: '#7c3aed', desc: '단락·스타일 cross-reference 일관성' },
  container: { label: '컨테이너 건전성', icon: '📦', color: '#0891b2', desc: 'ZIP/mimetype/필수 엔트리' },
  schema:    { label: '스키마 적합성',  icon: '📐', color: '#059669', desc: 'KS X 6101 표준 XML' },
  other:     { label: '기타',           icon: '•',  color: '#6b7280', desc: '' }
}

function severityIcon(sev) {
  if (sev === 'error') return '✗'
  if (sev === 'warning') return '⚠'
  return 'ⓘ'
}

function ViolationList({ items, technical = false }) {
  return (
    <ul className="validation-violations">
      {items.map((violation, index) => (
        <li key={`${violation.code}-${index}`} className={`validation-violation is-${violation.severity}`}>
          <span className="vv-icon" aria-hidden="true">{severityIcon(violation.severity)}</span>
          <div className="vv-body">
            {technical && <code className="vv-code">{violation.code}</code>}
            <p className="vv-message">{violation.message || <em className="vv-empty-message">(메시지 없음)</em>}</p>
            {violation.location && <small className="vv-location">{violation.location}</small>}
            {technical && violation.source && <small className="vv-source">출처: {violation.source}</small>}
          </div>
        </li>
      ))}
    </ul>
  )
}

export function ValidationPanel({ validation }) {
  const [expanded, setExpanded] = useState(new Set())

  const grouped = useMemo(() => {
    if (!validation?.violations) return {}
    const out = {}
    for (const v of validation.violations) {
      const axis = v.axis === 'content' || AXIS_META[v.axis] ? v.axis : 'other'
      if (!out[axis]) out[axis] = []
      out[axis].push(v)
    }
    return out
  }, [validation])

  if (!validation) return null

  const { content = [], ...technical } = grouped
  const technicalGroups = Object.entries(technical)
  const total = validation.errorCount + validation.warningCount
  const overallStatus = !validation.ok
    ? 'error'
    : validation.warningCount > 0
      ? 'warning'
      : 'ok'

  // Plain-language headline so a non-technical user knows what the result means
  // without reading V-codes (review PO-09/2-9).
  const plainSummary = overallStatus === 'error'
    ? `한컴 오피스에서 열 때 문제가 될 수 있는 항목 ${validation.errorCount}건이 있습니다. 아래 상세를 확인해 주세요.`
    : content.length > 0
      ? '다운로드 전에 아래 항목을 확인해 주세요. 수정한 내용은 HWPX를 다시 생성하면 반영됩니다.'
      : overallStatus === 'warning'
        ? '형식 검증 경고가 있습니다. 기술 상세와 한컴 오피스에서 최종 문서를 확인해 주세요.'
        : '설치된 검증기의 검사를 통과했습니다. 한컴 오피스에서 최종 문서를 열어 검토해 주세요.'

  function toggle(axis) {
    setExpanded((curr) => {
      const next = new Set(curr)
      if (next.has(axis)) next.delete(axis); else next.add(axis)
      return next
    })
  }

  return (
    <div className={`validation-panel is-${overallStatus}`} role="region" aria-label="HWPX 검증 결과">
      <header className="validation-header">
        <div className="validation-summary">
          <span className="validation-icon" aria-hidden="true">
            {overallStatus === 'ok' ? '✓' : overallStatus === 'warning' ? '⚠' : '✗'}
          </span>
          <div>
            <strong>
              {overallStatus === 'ok' && '검증 통과'}
              {overallStatus === 'warning' && `경고 ${validation.warningCount}건`}
              {overallStatus === 'error' && `에러 ${validation.errorCount}건${validation.warningCount > 0 ? ` · 경고 ${validation.warningCount}건` : ''}`}
            </strong>
            <small>
              엔진: {(validation.engines || []).map((e) => `${e.name}${e.available ? '' : '(미설치)'}`).join(' · ') || 'n/a'}
            </small>
          </div>
        </div>
      </header>

      <p className="validation-plain">{plainSummary}</p>
      {validation.budgetChecks && (
        <p className="validation-plain">예산표 검산 · 일치 {validation.budgetChecks.matched || 0}개 · 불일치 {validation.budgetChecks.mismatch || 0}개 · 수동 확인 {validation.budgetChecks.manual || 0}개</p>
      )}

      {total === 0 && (
        <p className="validation-empty">실행된 검사에서 오류와 경고가 발견되지 않았습니다.</p>
      )}
      {content.length > 0 && (
        <div className="validation-content" aria-live="polite">
          <strong>문서 내용 확인 {content.length}건</strong>
          <ViolationList items={content} />
        </div>
      )}
      {technicalGroups.length > 0 && (
        <>
        <p className="validation-detail-label">기술 상세 (선택)</p>
        <ul className="validation-axis-list">
          {technicalGroups.map(([axis, items]) => {
            const meta = AXIS_META[axis]
            const isOpen = expanded.has(axis)
            const errCount = items.filter((i) => i.severity === 'error').length
            const warnCount = items.filter((i) => i.severity === 'warning').length
            return (
              <li key={axis} className="validation-axis-item">
                <button
                  type="button"
                  className={`validation-axis-toggle ${isOpen ? 'is-open' : ''}`}
                  onClick={() => toggle(axis)}
                  aria-expanded={isOpen}
                >
                  <span className="validation-axis-icon" style={{ color: meta.color }}>{meta.icon}</span>
                  <span className="validation-axis-label">
                    <strong>{meta.label}</strong>
                    <small>{meta.desc}</small>
                  </span>
                  <span className="validation-axis-count">
                    {errCount > 0 && <span className="vc-error">에러 {errCount}</span>}
                    {warnCount > 0 && <span className="vc-warning">경고 {warnCount}</span>}
                  </span>
                  <span className="validation-axis-chevron">{isOpen ? '▾' : '▸'}</span>
                </button>
                {isOpen && <ViolationList items={items} technical />}
              </li>
            )
          })}
        </ul>
        </>
      )}
    </div>
  )
}
