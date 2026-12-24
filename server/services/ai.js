import { DEFAULT_MAX_OUTPUT_TOKENS } from '../lib/providers-config.js'
import { logger } from '../lib/logger.js'

// 비스트리밍 요청 전체 상한.
const REQUEST_TIMEOUT_MS = 120_000
// 스트리밍: 이 시간 동안 아무 이벤트도 오지 않으면 끊는다. 전체 상한은 별도로 둔다 —
// 긴 문서는 총 소요 시간이 길어도 이벤트가 계속 오면 정상이다.
const STREAM_IDLE_TIMEOUT_MS = 45_000
const STREAM_TOTAL_TIMEOUT_MS = 5 * 60_000

function serviceError(message, statusCode, code, usage) {
  const error = new Error(message)
  error.statusCode = statusCode
  error.code = code
  // 잘림·거절 응답도 이미 토큰을 소모했을 수 있어 호출부가 사용량을 원장에 남길 수 있다.
  if (usage) error.usage = usage
  return error
}

function providerError(provider, code, status) {
  const suffix = status ? ` (${status})` : ''
  const error = serviceError(`${provider.label} 서비스가 요청을 처리하지 못했습니다.${suffix}`, 502, code)
  if (status) error.upstreamStatus = status
  return error
}

// 요청 하나의 중단 조건(전체 시간, 무응답 시간, 호출자 취소)을 한 signal 로 묶는다.
function createAbortScope(externalSignal, { totalMs, idleMs }) {
  const controller = new AbortController()
  const abortOnTimeout = () => controller.abort(
    serviceError('AI 공급자 응답 시간이 초과되었습니다.', 504, 'AI_PROVIDER_TIMEOUT')
  )
  const totalTimer = setTimeout(abortOnTimeout, totalMs)
  let idleTimer = null
  const touch = () => {
    if (!idleMs) return
    clearTimeout(idleTimer)
    idleTimer = setTimeout(abortOnTimeout, idleMs)
  }
  const onExternalAbort = () => controller.abort(
    serviceError('요청이 취소되었습니다.', 499, 'REQUEST_ABORTED')
  )
  if (externalSignal?.aborted) onExternalAbort()
  else externalSignal?.addEventListener('abort', onExternalAbort, { once: true })
  touch()
  return {
    signal: controller.signal,
    touch,
    clear: () => {
      clearTimeout(totalTimer)
      clearTimeout(idleTimer)
      externalSignal?.removeEventListener('abort', onExternalAbort)
    }
  }
}

// 제공자 호출 하나를 감싸 실패를 구조화된 오류로 바꾼다. 응답 본문은 사용자에게
// 노출하지 않는다 (제공자 오류 메시지에 키·내부 정보가 섞일 수 있다).
async function withProvider(provider, externalSignal, timeouts, run) {
  const scope = createAbortScope(externalSignal, timeouts)
  try {
    return await run(scope)
  } catch (error) {
    if (scope.signal.aborted) throw scope.signal.reason
    if (error?.code?.startsWith('AI_')) throw error
    throw providerError(provider, 'AI_PROVIDER_UNAVAILABLE')
  } finally {
    scope.clear()
  }
}

// 응답이 끝까지 생성됐는지 확인한다. 잘린 응답을 JSON 파싱 실패로 취급하면 같은
// 프롬프트를 유료로 다시 보내 또 잘리므로, 별도 오류로 구분해 재시도하지 않는다.
function assertCompleteResponse(provider, { truncated, refused, usage }) {
  if (truncated) {
    throw serviceError(
      'AI 응답이 길이 한도에 걸려 중간에 끊겼습니다. 섹션 수나 원문 분량을 줄인 뒤 다시 생성해 주세요.',
      502,
      'AI_OUTPUT_TRUNCATED',
      usage
    )
  }
  if (refused) {
    throw serviceError(
      `${provider.label}가 이 요청의 작성을 거절했습니다. 입력 내용을 확인한 뒤 다시 시도해 주세요.`,
      422,
      'AI_PROVIDER_REFUSED',
      usage
    )
  }
}

function outputLimit(provider, maxTokens) {
  return maxTokens || provider.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS
}

const DEFAULT_SYSTEM = '당신은 한국어 공식 문서 작성 전문가입니다. 요청받은 JSON 형식으로만 응답하세요.'

// Server-Sent Events 본문을 읽어 data 줄의 JSON 을 하나씩 넘긴다.
async function readSseEvents(response, onEvent, touch) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      touch()
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
      let boundary
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const rawEvent = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const data = rawEvent.split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n')
        if (!data) continue
        let parsed
        try { parsed = JSON.parse(data) } catch { continue }
        onEvent(parsed)
      }
    }
  } finally {
    // 오류로 빠져나갈 때 제공자 연결이 열린 채 남지 않게 한다 (정상 종료 후에는 no-op).
    reader.cancel().catch(() => {})
  }
}

async function streamAnthropic(provider, apiKey, body, scope, onText) {
  const response = await fetch(provider.baseUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify(body),
    signal: scope.signal
  })
  if (!response.ok) throw providerError(provider, 'AI_PROVIDER_HTTP_ERROR', response.status)
  if (!response.body) throw providerError(provider, 'AI_PROVIDER_RESPONSE_ERROR')

  let text = ''
  let stopReason = null
  let finished = false
  let inputTokens = null
  let outputTokens = null
  await readSseEvents(response, (event) => {
    if (event.type === 'message_start') {
      inputTokens = event.message?.usage?.input_tokens ?? inputTokens
    } else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
      text += event.delta.text || ''
      onText?.(text)
    } else if (event.type === 'message_delta') {
      stopReason = event.delta?.stop_reason ?? stopReason
      outputTokens = event.usage?.output_tokens ?? outputTokens
    } else if (event.type === 'message_stop') {
      finished = true
    } else if (event.type === 'error') {
      throw providerError(provider, 'AI_PROVIDER_STREAM_ERROR')
    }
  }, scope.touch)

  // 스트림이 message_stop 없이 닫히면 응답이 끝까지 왔는지 알 수 없다.
  if (!finished) throw providerError(provider, 'AI_PROVIDER_RESPONSE_ERROR')
  const usage = inputTokens === null && outputTokens === null
    ? null
    : { inputTokens: inputTokens || 0, outputTokens: outputTokens || 0 }
  assertCompleteResponse(provider, {
    truncated: stopReason === 'max_tokens',
    refused: stopReason === 'refusal',
    usage
  })
  return { text, usage, stopReason }
}

// Both callers return { text, usage, stopReason } where usage carries the
// provider-reported token counts (review PO-05) — null if the provider omitted them.
//
// Anthropic 은 항상 스트리밍으로 받는다: 긴 초안이 요청 타임아웃에 걸리지 않고,
// onText 로 작성 진행 상황을 전달할 수 있다. `schema` 를 주면 구조화 출력으로
// 형식을 강제한다.
export async function callAnthropic(provider, apiKey, prompt, {
  systemPrompt, model, signal, maxTokens, schema, onText,
  idleTimeoutMs = STREAM_IDLE_TIMEOUT_MS, totalTimeoutMs = STREAM_TOTAL_TIMEOUT_MS
} = {}) {
  const body = {
    model: model || provider.defaultModel,
    max_tokens: outputLimit(provider, maxTokens),
    stream: true,
    ...(systemPrompt ? { system: systemPrompt } : {}),
    messages: [{ role: 'user', content: prompt }]
  }
  const timeouts = { totalMs: totalTimeoutMs, idleMs: idleTimeoutMs }
  const send = (withSchema) => withProvider(provider, signal, timeouts, (scope) => streamAnthropic(
    provider,
    apiKey,
    withSchema ? { ...body, output_config: { format: { type: 'json_schema', schema } } } : body,
    scope,
    onText
  ))

  if (!schema) return send(false)
  try {
    return await send(true)
  } catch (error) {
    // 400 은 생성 전에 거절된 요청이라 과금되지 않는다. 스키마를 받지 못하는 모델·조직
    // 설정일 수 있으므로 스키마 없이 한 번 더 보내고, 형식은 프롬프트와 검증에 맡긴다.
    if (error?.code !== 'AI_PROVIDER_HTTP_ERROR' || error.upstreamStatus !== 400) throw error
    logger.warn({ provider: provider.label, model: body.model }, 'structured output rejected (400) — retrying without schema')
    return send(false)
  }
}

export async function callOpenAICompatible(provider, apiKey, prompt, { systemPrompt, model, jsonMode, signal, maxTokens } = {}) {
  const data = await withProvider(provider, signal, { totalMs: REQUEST_TIMEOUT_MS }, async (scope) => {
    const response = await fetch(provider.baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: model || provider.defaultModel,
        max_tokens: outputLimit(provider, maxTokens),
        // Force valid JSON output where the provider supports it (openai);
        // the prompt already instructs JSON so json_object mode is satisfied.
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: systemPrompt || DEFAULT_SYSTEM },
          { role: 'user', content: prompt }
        ]
      }),
      signal: scope.signal
    })
    if (!response.ok) throw providerError(provider, 'AI_PROVIDER_HTTP_ERROR', response.status)
    try {
      return await response.json()
    } catch {
      throw providerError(provider, 'AI_PROVIDER_RESPONSE_ERROR')
    }
  })

  const choice = data.choices?.[0]
  const usage = data.usage
    ? { inputTokens: data.usage.prompt_tokens || 0, outputTokens: data.usage.completion_tokens || 0 }
    : null
  assertCompleteResponse(provider, {
    truncated: choice?.finish_reason === 'length',
    refused: choice?.finish_reason === 'content_filter',
    usage
  })
  return { text: choice?.message?.content || '', usage, stopReason: choice?.finish_reason || null }
}
