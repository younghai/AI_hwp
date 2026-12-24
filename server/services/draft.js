import { tryExtractJson, validateDraftPayload, ValidationError } from '../../shared/validate.js'
import { DRAFT_JSON_SCHEMA } from '../../shared/schema.js'
import {
  MAX_GOAL_CHARS,
  MAX_NOTES_CHARS,
  MAX_OTHER_HEADINGS,
  MAX_SHORT_FIELD_CHARS,
  MAX_SOURCE_TEXT_CHARS
} from '../../shared/limits.js'
import { buildToc, deriveTitle, labelForDocType, getDocTypeMeta } from '../../shared/docTypes.js'
import { countOutlineBodySlots, normalizeTemplateOutline } from '../../shared/templateOutline.js'
import { AI_PROVIDERS, DEFAULT_MAX_OUTPUT_TOKENS, resolveModel } from '../lib/providers-config.js'
import { createHttpError } from '../lib/errors.js'
import { callAnthropic, callOpenAICompatible } from './ai.js'
import { mockDraftJson, mockSectionBody } from './mockAi.js'
import { getValidAccessToken } from '../lib/oauthTokens.js'
import { record } from '../lib/metrics.js'
import { buildDocFieldLines, buildPrompt, buildSectionPrompt, SECTION_SYSTEM_PROMPT } from './promptBuilder.js'
import { estimateUsage } from '../lib/usage.js'
import { usageStore as defaultUsageStore } from '../lib/usageStore.js'
import { logger } from '../lib/logger.js'

// Prefer a valid OAuth access token (refreshed if needed) for OAuth-connected
// providers, falling back to the static API key. See review BE-05.
// userKey scopes the token lookup to the requesting user (SEC-1) — 'local' in
// the no-login localhost mode.
async function resolveApiKey(provider, providerKey, userKey = 'local', signal) {
  const oauthToken = await getValidAccessToken(provider, userKey, providerKey, { signal })
  return oauthToken || process.env[provider.envKey] || ''
}

function callProviderOnce({ providerKey, provider, apiKey, model }, prompt, { systemPrompt, jsonMode, schema, onText, signal } = {}) {
  return providerKey === 'anthropic'
    ? callAnthropic(provider, apiKey, prompt, { systemPrompt, model, schema, onText, signal })
    : callOpenAICompatible(provider, apiKey, prompt, { systemPrompt, model, jsonMode, signal })
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return
  const error = new Error('요청이 취소되었습니다.')
  error.statusCode = 499
  error.code = 'REQUEST_ABORTED'
  throw error
}

function inputTooLarge(message) {
  const error = createHttpError(message, 413)
  error.code = 'INPUT_TOO_LARGE'
  return error
}

function usageStoreUnavailable(error) {
  const wrapped = createHttpError('AI 사용량 원장을 사용할 수 없습니다. 잠시 후 다시 시도해 주세요.', 503)
  wrapped.code = 'USAGE_STORE_UNAVAILABLE'
  wrapped.cause = error
  return wrapped
}

// 실제 제공자 호출 전 예상 토큰/비용으로 원장 슬롯을 잡는다. 원장을 읽을 수 없으면
// 유료 호출을 진행하지 않고(fail-closed), 한도 초과는 그대로 429 로 전파한다.
function reserveUsage(store, limits, event) {
  try {
    return store.reserve(event, { limits })
  } catch (error) {
    if (error?.code === 'USAGE_LIMIT_EXCEEDED') throw error
    throw usageStoreUnavailable(error)
  }
}

function bestEffortUsage(action, context) {
  try {
    return action()
  } catch (error) {
    logger.warn({ err: error, ...context }, 'AI usage ledger update failed')
    return null
  }
}

function estimateProjectedUsage(prompt, model, provider, attempts = 1) {
  const inputTokens = Math.ceil(prompt.length / 3) * attempts + 512 * attempts
  const outputTokens = (provider.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS) * attempts
  const estimatedCostUsd = (
    inputTokens * (model.priceIn || 0) + outputTokens * (model.priceOut || 0)
  ) / 1_000_000
  return { inputTokens, outputTokens, estimatedCostUsd }
}

function buildUsageEstimate({ prompt, outputText = '', usageFromApi, model, elapsedMs = 0, attempts = 1, usageComplete = true, provider }) {
  const estimate = estimateUsage({
    promptText: prompt,
    outputText,
    usageFromApi,
    priceIn: model.priceIn || 0,
    priceOut: model.priceOut || 0,
    elapsedMs
  })
  return {
    elapsedMs: estimate.elapsedMs,
    attempts,
    estInputTokens: estimate.estInputTokens,
    estOutputTokens: estimate.estOutputTokens,
    tokensMeasured: estimate.tokensMeasured,
    usageComplete,
    estCostUsd: estimate.estCostUsd,
    provider: provider.label,
    model: model.id
  }
}

// 요청 입력 강제변환과 길이 검사의 단일 지점 (SPEC-P3-e). 세 생성 함수가 각자
// 흩뿌리던 String(input.x || …).trim() 묶음의 단일 출처 — 필드를 추가하면 여기 한
// 곳만 고친다. falsy 일 때만 fallback, 이후 trim. 상한을 넘는 입력은 조용히 자르지
// 않고 거절한다: 프롬프트로 가는 분량(=비용)을 서버가 최종적으로 통제한다.
function normalizeDraftInput(input) {
  const s = (value, fallback, label, limit) => {
    const text = String(value || fallback).trim()
    if (text.length > limit) throw inputTooLarge(`${label} 입력이 너무 깁니다. ${limit.toLocaleString('ko-KR')}자 이하로 줄여 주세요.`)
    return text
  }
  const short = (value, fallback, label) => s(value, fallback, label, MAX_SHORT_FIELD_CHARS)
  const rawHeadings = Array.isArray(input.otherHeadings) ? input.otherHeadings.filter(Boolean) : []
  if (rawHeadings.length > MAX_OTHER_HEADINGS) throw inputTooLarge(`섹션은 ${MAX_OTHER_HEADINGS}개까지 사용할 수 있습니다.`)
  const rawFields = (input.docFields && typeof input.docFields === 'object' && !Array.isArray(input.docFields))
    ? input.docFields
    : {}
  const docFields = Object.fromEntries(
    Object.entries(rawFields).map(([key, value]) => [key, short(value, '', '문서 정보 항목')])
  )
  return {
    sourceText: s(input.sourceText, '', '원문 텍스트', MAX_SOURCE_TEXT_CHARS),
    docType: short(input.docType, 'report', '문서 유형'),
    companyName: short(input.companyName, '회사명', '회사명'),
    goal: s(input.goal, '', '작성 목표', MAX_GOAL_CHARS),
    notes: s(input.notes, '', '추가 참고', MAX_NOTES_CHARS),
    fileName: short(input.fileName, 'uploaded-document', '파일 이름'),
    targetTitle: short(input.targetTitle, '', '문서 제목'),
    heading: short(input.heading, '', '섹션 제목'),
    title: short(input.title, '문서', '문서 제목'),
    providerKey: short(input.aiProvider, 'anthropic', 'AI 제공자'),
    otherHeadings: rawHeadings.map((heading) => short(heading, '', '섹션 제목')),
    docFields,
    // 클라이언트가 보낸 양식 구조는 프롬프트로 들어가므로 서버 경계에서 다시 정규화한다.
    templateOutline: normalizeTemplateOutline(input.templateOutline)
  }
}

// 스트리밍 중 받은 부분 JSON 에서 지금까지 시작된 섹션 수를 센다 (진행 표시용).
function countStartedSections(partialText) {
  return (partialText.match(/"heading"\s*:/g) || []).length
}

const WRITING_PROGRESS_INTERVAL_MS = 400

export async function buildDraftWithAI(input, { onProgress, userKey = 'local', signal, usageStore = defaultUsageStore, usageLimits } = {}) {
  // Optional progress sink for the streaming route (review B2). No-op for the
  // plain JSON endpoint. Kept best-effort — a throwing sink never breaks generation.
  const emit = (evt) => { try { onProgress?.(evt) } catch { /* ignore */ } }
  const { sourceText, docType, companyName, goal, notes, fileName, targetTitle, providerKey, docFields, templateOutline } = normalizeDraftInput(input)

  const effectiveText = sourceText
    || `제목: ${targetTitle || '문서 초안'}\n목표: ${goal || '일반 문서 작성'}\n메모: ${notes || '없음'}\n회사: ${companyName}`

  const provider = AI_PROVIDERS[providerKey]
  if (!provider) {
    throw createHttpError(`지원하지 않는 AI 프로바이더입니다: ${providerKey}`, 400)
  }

  // SEC-2: 요청 body 의 키는 받지 않는다 — 키는 env(설정 UI가 .env 에 저장) 또는
  // 사용자별 OAuth 스토어에서만 온다. client 는 원래 생성 요청에 키를 싣지 않는다.
  const apiKey = await resolveApiKey(provider, providerKey, userKey, signal)
  if (!provider.demo && !apiKey) {
    throw createHttpError(`API 키가 설정되지 않았습니다. 환경변수 ${provider.envKey}를 설정하거나 UI에서 직접 입력해 주세요.`, 401)
  }

  const hasUploadedTemplate = Boolean(sourceText)
  const fallbackToc = buildToc(docType)
  const title = targetTitle || deriveTitle(fileName, docType)
  const docLabel = labelForDocType(docType)
  const templateBodySlots = templateOutline ? countOutlineBodySlots(templateOutline) : (Number(input.templateBodySlots) || null)
  const mockToc = templateOutline?.mode === 'sections'
    ? templateOutline.sections.map((section) => section.heading)
    : fallbackToc

  const meta = getDocTypeMeta(docType)
  const docFieldLines = buildDocFieldLines(meta, docFields)

  const prompt = buildPrompt({
    effectiveText, hasUploadedTemplate, title, docLabel, companyName, goal, notes, fallbackToc, templateBodySlots, templateOutline,
    guidance: meta.guidance, docFieldLines
  })
  emit({ phase: 'prompt' })

  const chosenModel = resolveModel(provider, input.model)
  const store = usageStore || defaultUsageStore
  let reservation = null
  if (!provider.demo) {
    const projected = estimateProjectedUsage(prompt, chosenModel, provider, 2)
    reservation = reserveUsage(store, usageLimits, {
      ownerKey: userKey,
      operation: 'ai_draft',
      providerKey,
      model: chosenModel.id,
      status: 'reserved',
      billable: true,
      ...projected,
      attempts: 1,
      usageComplete: false
    })
  }
  const providerCall = { providerKey, provider, apiKey, model: chosenModel.id }
  const callOnce = () => {
    if (provider.demo) {
      // No network — synthesize a placeholder draft that still flows through the
      // same tryExtractJson + validateDraftPayload pipeline below.
      return Promise.resolve({
        text: JSON.stringify(mockDraftJson({ toc: mockToc, docLabel, companyName, goal })),
        usage: null
      })
    }
    return callProviderOnce(providerCall, prompt, {
      jsonMode: provider.jsonMode,
      schema: provider.structuredOutput ? DRAFT_JSON_SCHEMA : undefined,
      onText: reportWriting,
      signal
    })
  }

  const aggregateUsage = { inputTokens: 0, outputTokens: 0 }
  let usageComplete = true

  const startedAt = Date.now()
  let attempts = 0
  let lastWritingReport = 0
  const reportWriting = (partialText) => {
    const now = Date.now()
    if (now - lastWritingReport < WRITING_PROGRESS_INTERVAL_MS) return
    lastWritingReport = now
    emit({ phase: 'writing', attempt: attempts, provider: provider.label, sections: countStartedSections(partialText) })
  }
  let validated = null
  let lastError = null
  let lastResponseText = ''
  let usageRecorded = false
  const addErrorUsage = (error) => {
    if (!error?.usage) return
    const errorUsage = estimateUsage({
      promptText: prompt,
      outputText: '',
      usageFromApi: error.usage,
      priceIn: 0,
      priceOut: 0,
      elapsedMs: 0
    })
    aggregateUsage.inputTokens += errorUsage.estInputTokens
    aggregateUsage.outputTokens += errorUsage.estOutputTokens
  }
  const finalizeUsage = (status) => {
    if (usageRecorded) return
    usageRecorded = true
    const elapsedMs = Date.now() - startedAt
    const estimate = estimateUsage({
      promptText: prompt,
      outputText: lastResponseText,
      usageFromApi: aggregateUsage,
      priceIn: chosenModel.priceIn || 0,
      priceOut: chosenModel.priceOut || 0,
      elapsedMs
    })
    const event = {
      ownerKey: userKey,
      operation: 'ai_draft',
      providerKey,
      model: chosenModel.id,
      status,
      billable: !provider.demo,
      inputTokens: estimate.estInputTokens,
      outputTokens: estimate.estOutputTokens,
      estimatedCostUsd: estimate.estCostUsd,
      attempts: Math.max(1, attempts),
      usageComplete,
      elapsedMs
    }
    if (reservation) {
      bestEffortUsage(() => store.finalize(reservation.id, event), { operation: 'ai_draft_finalize' })
    } else if (provider.demo) {
      bestEffortUsage(() => store.record(event), { operation: 'ai_draft_record' })
    }
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (signal?.aborted) finalizeUsage('failed')
    throwIfAborted(signal)
    attempts += 1
    emit({ phase: 'calling', attempt: attempts, provider: provider.label, model: chosenModel.id })
    let text
    try {
      const res = await callOnce()
      text = res.text
      lastResponseText = text
      const attemptUsage = estimateUsage({
        promptText: prompt,
        outputText: text,
        usageFromApi: res.usage,
        priceIn: 0,
        priceOut: 0,
        elapsedMs: 0
      })
      aggregateUsage.inputTokens += attemptUsage.estInputTokens
      aggregateUsage.outputTokens += attemptUsage.estOutputTokens
      if (!res.usage) usageComplete = false
    } catch (err) {
      addErrorUsage(err)
      finalizeUsage('failed')
      record('ai_draft', { ok: false, ms: Date.now() - startedAt })
      throw err
    }
    emit({ phase: 'parsing', attempt: attempts })
    const parsed = tryExtractJson(text)
    if (!parsed) {
      lastError = createHttpError('AI 응답에서 JSON을 추출할 수 없습니다.', 502)
      if (signal?.aborted) finalizeUsage('failed')
      throwIfAborted(signal)
      continue
    }
    try {
      validated = validateDraftPayload(parsed)
      break
    } catch (err) {
      if (err instanceof ValidationError) {
        lastError = createHttpError(`AI 응답 형식 오류: ${err.message}`, 502)
        if (signal?.aborted) finalizeUsage('failed')
        throwIfAborted(signal)
        continue
      }
      finalizeUsage('failed')
      throw err
    }
  }
  if (!validated) {
    finalizeUsage('failed')
    record('ai_draft', { ok: false, ms: Date.now() - startedAt })
    throw lastError || createHttpError('AI 응답을 처리할 수 없습니다.', 502)
  }
  const elapsedMs = Date.now() - startedAt
  record('ai_draft', { ok: true, ms: elapsedMs })
  finalizeUsage('success')
  const quota = bestEffortUsage(
    () => store.getSummary(userKey, { limits: usageLimits }),
    { operation: 'ai_usage_summary' }
  )
  const usageEstimate = estimateUsage({
    promptText: prompt,
    outputText: lastResponseText,
    usageFromApi: aggregateUsage,
    priceIn: chosenModel.priceIn || 0,
    priceOut: chosenModel.priceOut || 0,
    elapsedMs
  })

  const usage = {
    elapsedMs: usageEstimate.elapsedMs,
    attempts,
    estInputTokens: usageEstimate.estInputTokens,
    estOutputTokens: usageEstimate.estOutputTokens,
    tokensMeasured: usageComplete,
    usageComplete,
    estCostUsd: usageEstimate.estCostUsd,
    provider: provider.label,
    model: chosenModel.id,
    ...(quota ? { quota } : {})
  }

  return {
    usage,
    title,
    summary: validated.summary || `${companyName} 기준으로 ${docLabel} 초안을 생성했습니다.`,
    toc: validated.sections.map((s) => s.heading),
    sections: validated.sections,
    diagrams: validated.diagrams,
    ...(templateOutline ? { templateOutline } : {}),
    engine: provider.label
  }
}

// Regenerate the body of a single section (review PO-01, section-level regenerate).
// Returns plain body text — no JSON wrapper — so the OpenAI-compatible path is
// given a plain-text system prompt instead of the JSON-forcing default.
export async function regenerateSectionWithAI(input, { userKey = 'local', signal, usageStore = defaultUsageStore, usageLimits } = {}) {
  const { heading, title, docType, companyName, goal, notes, sourceText, otherHeadings, providerKey } = normalizeDraftInput(input)

  if (!heading) throw createHttpError('섹션 제목이 비어 있습니다.', 422)

  const provider = AI_PROVIDERS[providerKey]
  if (!provider) throw createHttpError(`지원하지 않는 AI 프로바이더입니다: ${providerKey}`, 400)

  const apiKey = await resolveApiKey(provider, providerKey, userKey, signal)
  if (!provider.demo && !apiKey) throw createHttpError(`API 키가 설정되지 않았습니다. 환경변수 ${provider.envKey}를 설정하거나 UI에서 입력해 주세요.`, 401)

  const docLabel = labelForDocType(docType)
  const prompt = buildSectionPrompt({ title, docLabel, heading, sourceText, companyName, goal, notes, otherHeadings })
  const chosenModel = resolveModel(provider, input.model)
  const store = usageStore || defaultUsageStore
  const startedAt = Date.now()

  if (provider.demo) {
    const body = mockSectionBody({ heading, companyName, docLabel })
    const usage = buildUsageEstimate({
      prompt,
      outputText: body,
      usageFromApi: null,
      model: chosenModel,
      elapsedMs: Date.now() - startedAt,
      attempts: 1,
      usageComplete: false,
      provider
    })
    bestEffortUsage(() => store.record({
      ownerKey: userKey,
      operation: 'section_regenerate',
      providerKey,
      model: chosenModel.id,
      status: 'success',
      billable: false,
      inputTokens: usage.estInputTokens,
      outputTokens: usage.estOutputTokens,
      estimatedCostUsd: usage.estCostUsd,
      attempts: 1,
      usageComplete: false,
      elapsedMs: usage.elapsedMs
    }), { operation: 'section_regenerate_record' })
    return { body, usage }
  }

  const projected = estimateProjectedUsage(prompt, chosenModel, provider, 1)
  const reservation = reserveUsage(store, usageLimits, {
    ownerKey: userKey,
    operation: 'section_regenerate',
    providerKey,
    model: chosenModel.id,
    status: 'reserved',
    billable: true,
    ...projected,
    attempts: 1,
    usageComplete: false
  })
  let usageRecorded = false
  const finalizeUsage = (status, usageFromApi) => {
    if (usageRecorded) return null
    usageRecorded = true
    const usage = buildUsageEstimate({
      prompt,
      outputText: '',
      usageFromApi,
      model: chosenModel,
      elapsedMs: Date.now() - startedAt,
      attempts: 1,
      usageComplete: Boolean(usageFromApi),
      provider
    })
    bestEffortUsage(() => store.finalize(reservation.id, {
      status,
      inputTokens: usage.estInputTokens,
      outputTokens: usage.estOutputTokens,
      estimatedCostUsd: usage.estCostUsd,
      attempts: 1,
      usageComplete: usage.usageComplete,
      elapsedMs: usage.elapsedMs
    }), { operation: 'section_regenerate_finalize' })
    return usage
  }

  let responseUsage = null
  try {
    throwIfAborted(signal)
    const res = await callProviderOnce(
      { providerKey, provider, apiKey, model: chosenModel.id },
      prompt,
      { systemPrompt: SECTION_SYSTEM_PROMPT, signal }
    )
    responseUsage = res.usage

    const body = String(res.text || '').trim()
    if (!body) throw createHttpError('AI가 빈 응답을 반환했습니다.', 502)

    const usage = buildUsageEstimate({
      prompt,
      outputText: body,
      usageFromApi: res.usage,
      model: chosenModel,
      elapsedMs: Date.now() - startedAt,
      attempts: 1,
      usageComplete: Boolean(res.usage),
      provider
    })
    usageRecorded = true
    bestEffortUsage(() => store.finalize(reservation.id, {
      status: 'success',
      inputTokens: usage.estInputTokens,
      outputTokens: usage.estOutputTokens,
      estimatedCostUsd: usage.estCostUsd,
      attempts: 1,
      usageComplete: usage.usageComplete,
      elapsedMs: usage.elapsedMs
    }), { operation: 'section_regenerate_finalize' })
    const quota = bestEffortUsage(
      () => store.getSummary(userKey, { limits: usageLimits }),
      { operation: 'ai_usage_summary' }
    )
    return { body, usage: { ...usage, ...(quota ? { quota } : {}) } }
  } catch (error) {
    finalizeUsage('failed', error?.usage || responseUsage)
    throw error
  }
}

// (A-rec 7, spec-12) 실험 스파이크 buildDraftParallel 은 제거됐다 — 자기 문서로
// "strictly lower quality", client 발신 경로 없음(실사용 0), usage shape 상이.
// 복원이 필요하면 git 이력의 C2 spike 를 참조.
