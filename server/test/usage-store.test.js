import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'

import { AI_PROVIDERS } from '../lib/providers-config.js'
import { createUsageStore } from '../lib/usageStore.js'
import usageRouter from '../routes/usage.js'
import { buildDraftWithAI, regenerateSectionWithAI } from '../services/draft.js'
import { mockDraftJson } from '../services/mockAi.js'

const NOW = new Date('2026-12-14T12:00:00.000Z')
const LIMITS = { tokens: 1_000, costUsd: 1, requests: 10 }
const stores = []
const provider = AI_PROVIDERS.xai
const savedBaseUrl = provider.baseUrl
const savedApiKey = process.env.XAI_API_KEY

function memoryStore() {
  const store = createUsageStore(':memory:', { now: () => NOW })
  stores.push(store)
  return store
}

async function listen(handler) {
  const server = http.createServer(handler)
  server.listen(0, '127.0.0.1')
  await new Promise((resolve) => server.once('listening', resolve))
  const address = server.address()
  return {
    url: `http://127.0.0.1:${address.port}/chat`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

function jsonResponse(res, body) {
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

function draftInput(extra = {}) {
  return {
    aiProvider: 'xai',
    docType: 'report',
    companyName: '테스트',
    targetTitle: '사용량 점검',
    sourceText: '원본 문서',
    ...extra
  }
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  provider.baseUrl = savedBaseUrl
  if (savedApiKey === undefined) delete process.env.XAI_API_KEY
  else process.env.XAI_API_KEY = savedApiKey
})

describe('usageStore', () => {
  it('reserves projected usage, finalizes actual usage, and isolates owners', () => {
    const store = memoryStore()
    const reservation = store.reserve({
      ownerKey: 'user-a',
      operation: 'ai_draft',
      providerKey: 'xai',
      model: 'grok-3-mini',
      inputTokens: 500,
      outputTokens: 400,
      estimatedCostUsd: 0.2,
      createdAt: NOW
    }, { limits: LIMITS, at: NOW })

    expect(store.getSummary('user-a', { at: NOW, limits: LIMITS }).totalTokens).toBe(900)
    expect(() => store.reserve({
      ownerKey: 'user-a',
      operation: 'ai_draft',
      providerKey: 'xai',
      model: 'grok-3-mini',
      inputTokens: 200,
      outputTokens: 1,
      estimatedCostUsd: 0,
      createdAt: NOW
    }, { limits: LIMITS, at: NOW })).toThrowError(expect.objectContaining({
      statusCode: 429,
      code: 'USAGE_LIMIT_EXCEEDED',
      limitDimension: 'tokens'
    }))

    expect(store.finalize(reservation.id, {
      status: 'success',
      inputTokens: 100,
      outputTokens: 20,
      estimatedCostUsd: 0.01,
      attempts: 2,
      usageComplete: true,
      elapsedMs: 123
    })).toBe(true)

    const summary = store.getSummary('user-a', { at: NOW, limits: LIMITS })
    expect(summary).toMatchObject({
      requests: 1,
      totalRequests: 1,
      inputTokens: 100,
      outputTokens: 20,
      totalTokens: 120,
      costUsd: 0.01,
      remaining: { tokens: 880, costUsd: 0.99, requests: 9 }
    })
    expect(store.getSummary('user-b', { at: NOW, limits: LIMITS }).totalTokens).toBe(0)
  })

  it('excludes demo usage from billable quota totals and events outside the window', () => {
    const store = memoryStore()
    store.record({
      ownerKey: 'user-a',
      operation: 'ai_draft',
      providerKey: 'mock',
      model: 'mock',
      billable: false,
      inputTokens: 500,
      outputTokens: 500,
      estimatedCostUsd: 0,
      createdAt: NOW
    })
    store.record({
      ownerKey: 'user-a',
      operation: 'ai_draft',
      providerKey: 'xai',
      model: 'grok-3-mini',
      inputTokens: 500,
      outputTokens: 500,
      estimatedCostUsd: 1,
      createdAt: new Date(NOW.getTime() - 25 * 60 * 60 * 1000)
    })

    expect(store.getSummary('user-a', { at: NOW, limits: LIMITS })).toMatchObject({
      requests: 0,
      totalRequests: 1,
      totalTokens: 0,
      costUsd: 0
    })
  })

  it('persists finalized events across reopening the same database file', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-hwp-usage-'))
    const dbPath = path.join(dir, 'usage.sqlite')
    try {
      const first = createUsageStore(dbPath, { now: () => NOW })
      stores.push(first)
      first.record({
        ownerKey: 'user-a',
        operation: 'section_regenerate',
        providerKey: 'xai',
        model: 'grok-3-mini',
        inputTokens: 40,
        outputTokens: 10,
        estimatedCostUsd: 0.005,
        createdAt: NOW
      })
      first.close()
      stores.splice(stores.indexOf(first), 1)

      const second = createUsageStore(dbPath, { now: () => NOW })
      stores.push(second)
      expect(second.getSummary('user-a', { at: NOW, limits: LIMITS })).toMatchObject({
        requests: 1,
        totalTokens: 50,
        costUsd: 0.005
      })
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe('draft usage accounting', () => {
  it('records a real draft and returns the remaining quota summary', async () => {
    let calls = 0
    const validDraft = mockDraftJson({ toc: ['개요', '결론'], docLabel: '보고서', companyName: '테스트' })
    const fake = await listen((_req, res) => {
      calls += 1
      jsonResponse(res, {
        choices: [{ message: { content: JSON.stringify(validDraft) } }],
        usage: { prompt_tokens: 100, completion_tokens: 20 }
      })
    })
    provider.baseUrl = fake.url
    process.env.XAI_API_KEY = 'test-key'
    const store = memoryStore()
    const limits = { tokens: 10_000, costUsd: 1, requests: 10 }

    try {
      const draft = await buildDraftWithAI(draftInput(), { userKey: 'user-a', usageStore: store, usageLimits: limits })
      expect(calls).toBe(1)
      expect(draft.usage).toMatchObject({
        estInputTokens: 100,
        estOutputTokens: 20,
        quota: { requests: 1, totalTokens: 120, remaining: { tokens: 9_880 } }
      })
      expect(store.getSummary('user-a', { limits }).totalTokens).toBe(120)
    } finally {
      await fake.close()
    }
  })

  it('rejects before calling the provider when projected usage exceeds the quota', async () => {
    let calls = 0
    const fake = await listen((_req, res) => {
      calls += 1
      jsonResponse(res, { choices: [{ message: { content: '{}' } }] })
    })
    provider.baseUrl = fake.url
    process.env.XAI_API_KEY = 'test-key'
    const store = memoryStore()
    store.record({
      ownerKey: 'user-a',
      operation: 'ai_draft',
      providerKey: 'xai',
      model: 'grok-3-mini',
      inputTokens: 900,
      outputTokens: 0,
      estimatedCostUsd: 0,
      createdAt: NOW
    })

    try {
      await expect(buildDraftWithAI(draftInput(), {
        userKey: 'user-a',
        usageStore: store,
        usageLimits: LIMITS
      })).rejects.toMatchObject({
        statusCode: 429,
        code: 'USAGE_LIMIT_EXCEEDED',
        limitDimension: 'tokens'
      })
      expect(calls).toBe(0)
    } finally {
      await fake.close()
    }
  })

  it('records section regeneration usage and leaves demo calls non-billable', async () => {
    const fake = await listen((_req, res) => {
      jsonResponse(res, {
        choices: [{ message: { content: '재생성된 본문입니다.' } }],
        usage: { prompt_tokens: 50, completion_tokens: 10 }
      })
    })
    provider.baseUrl = fake.url
    process.env.XAI_API_KEY = 'test-key'
    const store = memoryStore()
    const limits = { tokens: 100_000, costUsd: 1, requests: 10 }

    try {
      const regenerated = await regenerateSectionWithAI(
        draftInput({ heading: '개요', title: '문서' }),
        { userKey: 'user-a', usageStore: store, usageLimits: limits }
      )
      expect(regenerated).toMatchObject({
        body: '재생성된 본문입니다.',
        usage: { estInputTokens: 50, estOutputTokens: 10, quota: { totalTokens: 60 } }
      })

      const demo = await buildDraftWithAI(
        { ...draftInput({ aiProvider: 'mock' }) },
        { userKey: 'user-a', usageStore: store, usageLimits: limits }
      )
      expect(demo.sections.length).toBeGreaterThan(0)
      expect(store.getSummary('user-a', { limits })).toMatchObject({
        requests: 1,
        totalRequests: 2,
        totalTokens: 60
      })
    } finally {
      await fake.close()
    }
  })
})

describe('GET /api/usage', () => {
  it('returns the current owner summary without prompt or document content', async () => {
    const req = Object.assign(Readable.from(['']), {
      method: 'GET',
      url: '/api/usage',
      originalUrl: '/api/usage',
      cookies: {},
      headers: {}
    })
    const result = await new Promise((resolve, reject) => {
      const res = Object.assign(new EventEmitter(), {
        statusCode: 200,
        status(code) { this.statusCode = code; return this },
        json(body) { this.emit('finish'); resolve({ status: this.statusCode, body }) }
      })
      usageRouter.handle(req, res, reject)
    })

    expect(result.status).toBe(200)
    expect(result.body.ok).toBe(true)
    expect(result.body.usage).toMatchObject({
      windowHours: 24,
      limits: { tokens: 2_000_000, costUsd: 20, requests: 200 }
    })
    expect(JSON.stringify(result.body)).not.toContain('원본 문서')
  })
})
