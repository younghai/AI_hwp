import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { ValidationPanel } from '../components/ValidationPanel.jsx'

it('shows checked, mismatched and manually reviewed budget tables', () => {
  render(<ValidationPanel validation={{
    ok: true, warningCount: 0, errorCount: 0, violations: [], budgetChecks: { matched: 1 }
  }} />)
  expect(screen.getByText('예산표 검산 · 일치 1개 · 불일치 0개 · 수동 확인 0개')).toBeTruthy()
})

it('shows content warnings and their locations without opening technical details', () => {
  render(<ValidationPanel validation={{
    ok: true,
    errorCount: 0,
    warningCount: 2,
    violations: [
      { axis: 'structure', code: 'V11020', severity: 'warning', message: '사용되지 않는 스타일' },
      { axis: 'content', code: 'V14002', severity: 'warning', message: '문서 입력 600,000원 · 계산 500,000원', location: 'section0 · 문단 5' },
    ]
  }} />)

  expect(screen.getByText('문서 내용 확인 1건')).toBeVisible()
  expect(screen.getByText('문서 입력 600,000원 · 계산 500,000원')).toBeVisible()
  expect(screen.getByText('section0 · 문단 5')).toBeVisible()
  expect(screen.queryByText('사용되지 않는 스타일')).toBeNull()
})
