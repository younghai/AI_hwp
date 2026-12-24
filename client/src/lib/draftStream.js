export function phaseLabel(p) {
  const secs = p?.elapsedMs ? ` · ${Math.round(p.elapsedMs / 1000)}초` : ''
  switch (p?.phase) {
    case 'prompt': return `AI 프롬프트를 구성했습니다. 응답을 기다리는 중…${secs}`
    case 'calling': return p.attempt > 1
      ? `AI 응답 형식이 맞지 않아 다시 요청합니다 (${p.attempt}차)…${secs}`
      : `${p.provider || 'AI'}가 초안을 작성하는 중입니다…${secs}`
    case 'writing': return p.sections > 0
      ? `${p.provider || 'AI'}가 ${p.sections}번째 섹션을 작성하는 중입니다…${secs}`
      : `${p.provider || 'AI'}가 초안을 작성하는 중입니다…${secs}`
    case 'parsing': return `AI 응답을 검증하는 중…${secs}`
    default: return `생성 중…${secs}`
  }
}

// POST to the SSE stream endpoint and parse progress/result/error events.
export async function streamGenerateDraft(body, signal, onPhase) {
  let res
  try {
    res = await fetch('/api/generate-draft/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal
    })
  } catch (err) {
    if (err.name === 'AbortError') throw err
    throw new Error('AI 연결이 끊겼습니다. 중복 생성을 방지하기 위해 자동 재시도하지 않았습니다. 다시 생성해 주세요.', { cause: err })
  }
  if (!res.ok) throw new Error(`AI 생성 요청에 실패했습니다 (HTTP ${res.status}). 자동 재시도하지 않았습니다.`)
  if (!res.body) throw new Error('AI 진행 응답을 읽을 수 없습니다. 중복 생성을 방지하기 위해 자동 재시도하지 않았습니다.')

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  let result = null
  let genError = null
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    let sep
    while ((sep = buf.indexOf('\n\n')) !== -1) {
      const raw = buf.slice(0, sep)
      buf = buf.slice(sep + 2)
      const ev = (raw.match(/^event:\s*(.+)$/m) || [])[1] || 'message'
      const dataLine = (raw.match(/^data:\s*(.+)$/m) || [])[1]
      if (!dataLine) continue
      let data
      try { data = JSON.parse(dataLine) } catch { continue }
      if (ev === 'progress') onPhase?.(data)
      else if (ev === 'result') result = data
      else if (ev === 'error') {
        genError = new Error(data.error || '초안 생성에 실패했습니다.')
        genError.code = data.code
      }
    }
  }
  if (genError) throw genError
  if (!result?.draft) throw new Error('AI 응답이 완료되기 전에 연결이 종료됐습니다. 중복 생성을 방지하기 위해 자동 재시도하지 않았습니다.')
  return result.draft
}
