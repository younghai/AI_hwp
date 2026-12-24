import { useEffect, useState } from 'react'

export function useFormCells(file, invalidateOutput) {
  const [attempt, setAttempt] = useState(0)
  const [analysis, setAnalysis] = useState(null)
  const [edits, setEdits] = useState({})

  useEffect(() => {
    if (!file) return
    const controller = new AbortController()
    async function inspect() {
      try {
        const data = new FormData()
        data.append('file', file)
        const response = await fetch('/api/form-cells', { method: 'POST', body: data, signal: controller.signal })
        const body = await response.json()
        if (!response.ok || !body.ok) throw new Error(body.error || '입력 칸을 읽을 수 없습니다.')
        if (!controller.signal.aborted) setAnalysis({ file, ...body })
      } catch (error) {
        if (!controller.signal.aborted) setAnalysis({ file, error: error.message })
      }
    }
    inspect()
    return () => controller.abort()
  }, [file, attempt])

  const current = file && analysis?.file === file ? analysis : null
  const cells = current?.cells || []
  const changes = cells.filter((cell) => edits[cell.id] !== undefined && edits[cell.id] !== cell.original)
    .map(({ id }) => ({ id, value: edits[id] }))
  return {
    cells, edits, error: current?.error, loading: Boolean(file && !current),
    patch: changes.length ? { sourceHash: current.sourceHash, changes } : null,
    reset() {
      setAnalysis(null)
      setEdits({})
    },
    retry() {
      setAnalysis(null)
      setAttempt((value) => value + 1)
    },
    edit(id, value) {
      invalidateOutput()
      setEdits((previous) => ({ ...previous, [id]: value }))
    }
  }
}
