import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FormCells } from '../components/FormCells.jsx'
import { useFormCells } from '../hooks/useFormCells.js'
import { useDraft } from '../hooks/useDraft.js'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('exports the chosen duplicate by address and clears its download when edited again', async () => {
  const file = new File(['sample'], '공문.hwpx')
  const contacts = ['기획팀', '운영팀'].map((original, index) => ({
    id: `1.2.${index + 1}.2`, section: 1, table: 2, row: index + 1, column: 2, label: '담당자', original
  }))
  let sent
  vi.stubGlobal('fetch', vi.fn(async (url, { body }) => {
    let data
    if (url === '/api/form-cells') data = { sourceHash: 'hash', cells: contacts }
    else if (url === '/api/export-hwpx') {
      expect(body.get('sourceMode')).toBe('form-fill')
      expect(body.has('sections')).toBe(false)
      sent = JSON.parse(body.get('formPatch'))
      data = { downloadUrl: '/generated/result.hwpx', verifiedCellCount: contacts.length, changedCells: [{ ...contacts[1], value: '사업지원팀' }] }
    } else throw new Error('unexpected URL ' + url)
    return { ok: true, json: async () => ({ ok: true, ...data }) }
  }))

  function Form() {
    const [, setStatus] = useState('')
    const draft = useDraft({ setParseStatus: setStatus })
    const fields = useFormCells(file, draft.invalidateBuiltOutput)
    return <>
      <FormCells form={fields} changedCells={draft.exportState.changedCells} verifiedCellCount={draft.exportState.verifiedCellCount} />
      <button disabled={!fields.patch} onClick={() => draft.buildHwpx({ sourceFile: file, formPatch: fields.patch })}>생성</button>
      <button disabled={!draft.exportState.url}>다운로드</button>
    </>
  }
  render(<Form />)
  const second = await screen.findByRole('textbox', { name: /담당자.*2행/ })
  expect(screen.getByRole('button', { name: '생성' })).toBeDisabled()
  fireEvent.change(second, { target: { value: '사업지원팀' } })
  expect(screen.getByRole('textbox', { name: /담당자.*1행/ })).toHaveValue('기획팀')
  fireEvent.click(screen.getByRole('button', { name: '생성' }))
  await screen.findByText('반영된 칸 1개')
  expect(screen.getByText(/입력 칸 2개를 확인했습니다. 원본 값 유지 1개/)).toBeInTheDocument()
  expect(sent).toEqual({ sourceHash: 'hash', changes: [{ id: '1.2.2.2', value: '사업지원팀' }] })
  expect(screen.getByRole('button', { name: '다운로드' })).toBeEnabled()
  fireEvent.change(second, { target: { value: '운영팀' } })
  await waitFor(() => expect(screen.getByRole('button', { name: '다운로드' })).toBeDisabled())
  expect(screen.getByRole('button', { name: '생성' })).toBeDisabled()
  expect(screen.queryByText(/저장된 HWPX에서/)).toBeNull()
})
