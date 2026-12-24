// 양식 구조 분석 API 호출 래퍼. 분석은 보조 정보이므로 실패해도 초안 흐름을
// 막지 않고 null 을 돌려준다(호출부는 기존 휴리스틱으로 폴백한다).

import { normalizeTemplateOutline } from '../../../shared/templateOutline.js'

const TEMPLATE_OUTLINE_TIMEOUT_MS = 15000

export async function fetchTemplateOutline(file, { signal } = {}) {
  if (!file?.name?.toLowerCase().endsWith('.hwpx')) return null

  const controller = new AbortController()
  const cancel = () => controller.abort(signal?.reason)
  if (signal?.aborted) cancel()
  signal?.addEventListener('abort', cancel, { once: true })
  const timeout = setTimeout(() => controller.abort(), TEMPLATE_OUTLINE_TIMEOUT_MS)
  try {
    const body = new FormData()
    body.append('file', file, file.name)
    const res = await fetch('/api/template-outline', {
      method: 'POST',
      body,
      credentials: 'include',
      signal: controller.signal
    })
    if (!res.ok) return null
    const payload = await res.json()
    return payload?.ok ? normalizeTemplateOutline(payload.outline) : null
  } catch (error) {
    if (signal?.aborted) throw error
    return null
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', cancel)
  }
}
