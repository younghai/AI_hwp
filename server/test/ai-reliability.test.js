import http from 'node:http'
import express from 'express'
import { afterEach, describe, expect, it } from 'vitest'

import { AI_PROVIDERS } from '../lib/providers-config.js'
import draftRouter from '../routes/draft.js'
import { buildDraftWithAI, regenerateSectionWithAI } from '../services/draft.js'
import { mockDraftJson } from '../services/mockAi.js'

const provider = AI_PROVIDERS.xai
const originalBaseUrl = provider.baseUrl
const originalApiKey = process.env.XAI_API_KEY

async function listen(handler) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  return {
    url: `http://127.0.0.1:${address.port}/chat`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

function jsonResponse(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

function draftInput() {
  return {
    aiProvider: 'xai',
    docType: 'report',
    companyName: '테스트',
    targetTitle: '신뢰성 점검',
    sourceText: '원본 문서'
  }
}

afterEach(() => {
  provider.baseUrl = originalBaseUrl
  if (originalApiKey === undefined) delete process.env.XAI_API_KEY
  else process.env.XAI_API_KEY = originalApiKey
})

describe.sequential('AI provider reliability', () => {
  it('does not retry a deterministic provider 401 or expose its response body', async () => {
    let calls = 0
    const fake = await listen((_req, res) => {
      calls += 1
      jsonResponse(res, 401, { error: { message: 'secret-provider-detail sk-test-sensitive' } })
    })
    provider.baseUrl = fake.url
    process.env.XAI_API_KEY = 'test-key'

    try {
      await expect(buildDraftWithAI(draftInput())).rejects.toMatchObject({
        statusCode: 502,
        code: 'AI_PROVIDER_HTTP_ERROR',
        upstreamStatus: 401
      })
      expect(calls).toBe(1)
      await expect(buildDraftWithAI(draftInput())).rejects.not.toThrow(/secret-provider-detail|sk-test-sensitive/)
    } finally {
      await fake.close()
    }
  })

  it('retries malformed output once and aggregates measured usage across both responses', async () => {
    let calls = 0
    const validDraft = mockDraftJson({ toc: ['개요', '결론'], docLabel: '보고서', companyName: '테스트', goal: '점검' })
    const fake = await listen((_req, res) => {
      calls += 1
      jsonResponse(res, 200, {
        choices: [{ message: { content: calls === 1 ? '{not-json' : JSON.stringify(validDraft) } }],
        usage: calls === 1
          ? { prompt_tokens: 100, completion_tokens: 10 }
          : { prompt_tokens: 200, completion_tokens: 20 }
      })
    })
    provider.baseUrl = fake.url
    process.env.XAI_API_KEY = 'test-key'

    try {
      const draft = await buildDraftWithAI(draftInput())
      expect(calls).toBe(2)
      expect(draft.usage).toMatchObject({
        attempts: 2,
        estInputTokens: 300,
        estOutputTokens: 30,
        tokensMeasured: true,
        usageComplete: true
      })
    } finally {
      await fake.close()
    }
  })

  it('marks aggregate usage uncertain when any completed response omits usage', async () => {
    let calls = 0
    const validDraft = mockDraftJson({ toc: ['개요', '결론'], docLabel: '보고서', companyName: '테스트', goal: '점검' })
    const fake = await listen((_req, res) => {
      calls += 1
      jsonResponse(res, 200, {
        choices: [{ message: { content: calls === 1 ? '{not-json' : JSON.stringify(validDraft) } }],
        ...(calls === 2 ? { usage: { prompt_tokens: 200, completion_tokens: 20 } } : {})
      })
    })
    provider.baseUrl = fake.url
    process.env.XAI_API_KEY = 'test-key'

    try {
      const draft = await buildDraftWithAI(draftInput())
      expect(calls).toBe(2)
      expect(draft.usage).toMatchObject({ attempts: 2, tokensMeasured: false, usageComplete: false })
      expect(draft.usage.estInputTokens).toBeGreaterThan(200)
      expect(draft.usage.estOutputTokens).toBeGreaterThan(20)
    } finally {
      await fake.close()
    }
  })

  it('aborts the provider connection and does not retry after cancellation', async () => {
    let calls = 0
    let resolveStarted
    const started = new Promise((resolve) => { resolveStarted = resolve })
    let resolveClosed
    const closed = new Promise((resolve) => { resolveClosed = resolve })
    const fake = await listen((_req, res) => {
      calls += 1
      resolveStarted()
      res.on('close', resolveClosed)
      setTimeout(() => {
        if (!res.writableEnded) jsonResponse(res, 200, { choices: [{ message: { content: '{}' } }] })
      }, 500)
    })
    provider.baseUrl = fake.url
    process.env.XAI_API_KEY = 'test-key'
    const controller = new AbortController()

    try {
      const startedAt = Date.now()
      const pending = buildDraftWithAI(draftInput(), { signal: controller.signal })
      await started
      controller.abort()
      await expect(pending).rejects.toMatchObject({ code: 'REQUEST_ABORTED' })
      await closed
      expect(calls).toBe(1)
      expect(Date.now() - startedAt).toBeLessThan(300)
    } finally {
      await fake.close()
    }
  })

  it('propagates cancellation through section regeneration', async () => {
    let resolveStarted
    const started = new Promise((resolve) => { resolveStarted = resolve })
    const fake = await listen((_req, res) => {
      resolveStarted()
      setTimeout(() => jsonResponse(res, 200, { choices: [{ message: { content: '늦은 응답입니다.' } }] }), 500)
    })
    provider.baseUrl = fake.url
    process.env.XAI_API_KEY = 'test-key'
    const controller = new AbortController()

    try {
      const pending = regenerateSectionWithAI(
        { ...draftInput(), heading: '개요', title: '문서' },
        { signal: controller.signal }
      )
      await started
      controller.abort()
      await expect(pending).rejects.toMatchObject({ code: 'REQUEST_ABORTED' })
    } finally {
      await fake.close()
    }
  })

  it('turns an HTTP client disconnect into provider cancellation', async () => {
    let calls = 0
    let resolveProviderStarted
    const providerStarted = new Promise((resolve) => { resolveProviderStarted = resolve })
    let resolveProviderClosed
    const providerClosed = new Promise((resolve) => { resolveProviderClosed = resolve })
    const fake = await listen((_req, res) => {
      calls += 1
      resolveProviderStarted()
      res.on('close', resolveProviderClosed)
    })
    provider.baseUrl = fake.url
    process.env.XAI_API_KEY = 'test-key'

    const app = express()
    app.use(express.json())
    app.use(draftRouter)
    const api = await listen(app)
    const apiUrl = new URL('/api/generate-draft', api.url)
    const body = JSON.stringify(draftInput())
    const request = http.request(apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    })
    request.on('error', () => {})
    request.end(body)

    try {
      await providerStarted
      const startedAt = Date.now()
      request.destroy()
      await providerClosed
      expect(Date.now() - startedAt).toBeLessThan(300)
      expect(calls).toBe(1)
    } finally {
      await api.close()
      await fake.close()
    }
  })
})
