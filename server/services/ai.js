const AI_TIMEOUT_MS = 45000

function serviceError(message, statusCode, code) {
  const error = new Error(message)
  error.statusCode = statusCode
  error.code = code
  return error
}

function providerError(provider, code, status) {
  const suffix = status ? ` (${status})` : ''
  const error = serviceError(`${provider.label} 서비스가 요청을 처리하지 못했습니다.${suffix}`, 502, code)
  if (status) error.upstreamStatus = status
  return error
}

function withTimeout(ms, externalSignal) {
  const controller = new AbortController()
  const timeoutReason = serviceError('AI 공급자 응답 시간이 초과되었습니다.', 504, 'AI_PROVIDER_TIMEOUT')
  const timer = setTimeout(() => controller.abort(timeoutReason), ms)
  const onExternalAbort = () => controller.abort(
    serviceError('요청이 취소되었습니다.', 499, 'REQUEST_ABORTED')
  )
  if (externalSignal?.aborted) onExternalAbort()
  else externalSignal?.addEventListener('abort', onExternalAbort, { once: true })
  return {
    signal: controller.signal,
    clear: () => {
      clearTimeout(timer)
      externalSignal?.removeEventListener('abort', onExternalAbort)
    }
  }
}

async function requestJson(provider, options, externalSignal) {
  const { signal, clear } = withTimeout(AI_TIMEOUT_MS, externalSignal)
  try {
    const response = await fetch(provider.baseUrl, { ...options, signal })
    if (!response.ok) throw providerError(provider, 'AI_PROVIDER_HTTP_ERROR', response.status)
    try {
      return await response.json()
    } catch {
      throw providerError(provider, 'AI_PROVIDER_RESPONSE_ERROR')
    }
  } catch (error) {
    if (signal.aborted) throw signal.reason
    if (error?.code?.startsWith('AI_PROVIDER_')) throw error
    throw providerError(provider, 'AI_PROVIDER_UNAVAILABLE')
  } finally {
    clear()
  }
}

const DEFAULT_SYSTEM = '당신은 한국어 공식 문서 작성 전문가입니다. 요청받은 JSON 형식으로만 응답하세요.'

// Both callers return { text, usage } where usage carries the provider-reported
// token counts (review PO-05) — null if the provider omitted them.
export async function callAnthropic(provider, apiKey, prompt, { systemPrompt, model, signal } = {}) {
  const data = await requestJson(provider, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: model || provider.defaultModel,
      max_tokens: 4096,
      ...(systemPrompt ? { system: systemPrompt } : {}),
      messages: [{ role: 'user', content: prompt }]
    })
  }, signal)

  const block = data.content?.find((b) => b.type === 'text')
  const usage = data.usage
    ? { inputTokens: data.usage.input_tokens || 0, outputTokens: data.usage.output_tokens || 0 }
    : null
  return { text: block?.text || '', usage }
}

export async function callOpenAICompatible(provider, apiKey, prompt, { systemPrompt, model, jsonMode, signal } = {}) {
  const data = await requestJson(provider, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: model || provider.defaultModel,
      max_tokens: 4096,
      // Force valid JSON output where the provider supports it (openai);
      // the prompt already instructs JSON so json_object mode is satisfied.
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: systemPrompt || DEFAULT_SYSTEM },
        { role: 'user', content: prompt }
      ]
    })
  }, signal)

  const usage = data.usage
    ? { inputTokens: data.usage.prompt_tokens || 0, outputTokens: data.usage.completion_tokens || 0 }
    : null
  return { text: data.choices?.[0]?.message?.content || '', usage }
}
