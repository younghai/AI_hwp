export function usageMessage(usage) {
  if (!usage) return ''
  const prefix = usage.tokensMeasured ? '' : '추정 '
  const cost = usage.estCostUsd > 0 ? ` · ${prefix}비용 $${usage.estCostUsd.toFixed(4)}` : ''
  const remainingTokens = usage.quota?.remaining?.tokens
  const remaining = Number.isFinite(remainingTokens)
    ? ` · 최근 24시간 토큰 ${Math.floor(remainingTokens).toLocaleString('ko-KR')} 남음`
    : ''
  return `AI 응답 ${(usage.elapsedMs / 1000).toFixed(1)}초${cost}${remaining}`
}

export function providerListErrorMessage() {
  return 'AI provider 목록을 불러오지 못했습니다.'
}

export function diagramReportFeedback(dr) {
  if (!dr || dr.requestedCount <= 0) return null
  if (dr.embeddedCount === dr.requestedCount) {
    const tables = (dr.embedded || []).filter(({ source }) => source === 'native-table')
    if (tables.length > 0) {
      const counts = tables.filter((table) => Number.isInteger(table.verifiedRowCount))
        .map((table) => `${table.type === 'timeline' ? '일정표' : '비교표'} ${table.verifiedRowCount}행`)
      const verified = counts.length ? ` 저장 확인 · ${counts.join(', ')}` : ''
      return { kind: 'info', text: `한글에서 셀을 수정할 수 있는 표 ${tables.length}개가 문서에 들어갔습니다.${verified}` }
    }
    return {
      kind: 'info',
      text: `다이어그램 ${dr.embeddedCount}/${dr.requestedCount}개가 문서에 반영되었습니다.`
    }
  }
  if (dr.embeddedCount === 0) {
    return {
      kind: 'error',
      text: `다이어그램 ${dr.requestedCount}개가 문서에 반영되지 못했습니다. 미리보기를 다시 생성하거나 브라우저를 새로고침해 보세요.`
    }
  }
  return {
    kind: 'error',
    text: `다이어그램 ${dr.embeddedCount}/${dr.requestedCount}개만 반영되었습니다. 일부 다이어그램이 누락됐습니다.`
  }
}

export function validationFeedback(v) {
  if (!v) return null
  if (!v.ok) {
    return {
      kind: 'error',
      text: `HWPX 검증: 에러 ${v.errorCount}건, 경고 ${v.warningCount}건. 우측 검증 패널을 확인하세요.`
    }
  }
  if (v.warningCount > 0) {
    return {
      kind: 'info',
      text: `HWPX 검증: 경고 ${v.warningCount}건. 상세 내용을 확인해 주세요.`
    }
  }
  return {
    kind: 'success',
    text: 'HWPX 검증 통과! 다운로드할 수 있습니다.'
  }
}
