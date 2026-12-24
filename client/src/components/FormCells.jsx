function address(cell) {
  return `구역 ${cell.section} · 표 ${cell.table} · ${cell.row}행 ${cell.column}열`
}

export function FormCells({ form, changedCells, verifiedCellCount }) {
  if (form.loading) return <p role="status">양식에서 입력할 칸을 찾고 있습니다.</p>
  if (form.error) return <div role="alert">{form.error} <button type="button" onClick={form.retry}>다시 분석</button></div>
  if (!form.cells.length) return <p>이 양식에서 입력할 칸을 찾지 못했습니다. 본문 표에서 항목명 바로 오른쪽에 일반 텍스트 한 문단이 있는 칸을 지원합니다.</p>
  return <>
    <p className="helper">위치를 확인하고 바꿀 값만 입력하세요. 그대로 둔 칸은 원본 값을 유지합니다.</p>
    {form.cells.map((cell) => {
      const value = form.edits[cell.id] ?? cell.original
      return <label key={cell.id}>
        <span>{cell.label} <small>{address(cell)}</small></span>
        <input value={value} maxLength={1000} onChange={(e) => form.edit(cell.id, e.target.value)} />
        <small className="helper">{value !== cell.original ? `변경 전 · ${cell.original || '(빈 칸)'}` : value ? '원본 값 유지' : '미입력'}</small>
      </label>
    })}
    {changedCells?.length > 0 && <div aria-live="polite">
      <strong>반영된 칸 {changedCells.length}개</strong>
      {Number.isInteger(verifiedCellCount) && (
        <p className="helper">저장된 HWPX에서 입력 칸 {verifiedCellCount}개를 확인했습니다. 원본 값 유지 {verifiedCellCount - changedCells.length}개.</p>
      )}
      <ul>{changedCells.map((cell) => <li key={cell.id}>
        {cell.label} ({address(cell)}) · {cell.original || '(빈 칸)'} → {cell.value || '(빈 칸)'}
      </li>)}</ul>
    </div>}
  </>
}
