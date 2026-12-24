// HC-2: 서버 MD 추출(표 구조 보존) 채택 로직 — 순수 함수 + 얇은 fetch 래퍼.
// 설계: docs/design-hc2-md-context.md. 미리보기 렌더에는 관여하지 않고
// sourceInsight.extractedText(AI 프롬프트 원문 컨텍스트)만 다룬다.

import { MAX_SOURCE_TEXT_CHARS } from '../../../shared/limits.js'

// 원문 컨텍스트의 단일 예산 (PO-02). useRhwp 의 flat 추출과 서버 MD 채택이 같은
// 상한을 공유하고, 서버도 같은 값(shared/limits.js)으로 초과 요청을 거절한다.
export { MAX_SOURCE_TEXT_CHARS }
const SERVER_EXTRACT_TIMEOUT_MS = 10000

// 서버 MD 결과가 쓸 만하면 예산 내로 잘라 채택, 아니면 flat 유지.
export function pickSourceText(flatText, mdResult) {
  const markdown = mdResult?.ok ? String(mdResult.markdown || '').trim() : ''
  if (!markdown) return { text: flatText, engine: 'rhwp' }
  return { text: markdown.slice(0, MAX_SOURCE_TEXT_CHARS), engine: 'hwpconverter' }
}

// 추출이 지연되거나 실패하면 브라우저에서 추출한 원문을 사용한다.
export async function fetchServerExtract(file, { signal } = {}) {
  const controller = new AbortController()
  const cancel = () => controller.abort(signal.reason)
  if (signal?.aborted) cancel()
  signal?.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(() => controller.abort(), SERVER_EXTRACT_TIMEOUT_MS)
  try {
    const body = new FormData()
    body.append('file', file, file.name)
    const res = await fetch('/api/extract', { method: 'POST', body, credentials: 'include', signal: controller.signal })
    if (!res.ok) return null
    return await res.json()
  } catch (error) {
    if (signal?.aborted) throw error
    return null
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
  }
}
