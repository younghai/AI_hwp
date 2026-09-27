import http from 'node:http'
import express from 'express'
import { afterEach, describe, expect, it } from 'vitest'

import { clearOAuthToken, getValidAccessToken, hasOAuthToken, setOAuthToken } from '../lib/oauthTokens.js'
import { AI_PROVIDERS } from '../lib/providers-config.js'
import draftRouter from '../routes/draft.js'
import { buildDraftWithAI } from '../services/draft.js'
import { mockDraftJson } from '../services/mockAi.js'

const owner = 'oauth-refresh@example.test'
const providerKey = 'openai'
const openai = AI_PROVIDERS.openai
const originalTokenUrl = openai.oauth.tokenUrl
const originalBaseUrl = openai.baseUrl
const originalApiKey = process.env.OPENAI_API_KEY

async function listen(handler) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    url: `http://127.0.0.1:${port}/token`,
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

function provider(tokenUrl) {
  return { oauth: { tokenUrl, clientIdEnv: 'TEST_CLIENT_ID', clientSecretEnv: 'TEST_CLIENT_SECRET' } }
}

function expiredToken() {
  setOAuthToken(owner, providerKey, { accessToken: 'expired', refreshToken: 'refresh', expiresInSec: -10 })
}

function tokenResponse(res, accessToken = 'fresh') {
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ access_token: accessToken, refresh_token: 'refresh-2', expires_in: 3600 }))
}

afterEach(() => {
  clearOAuthToken(owner, providerKey)
  clearOAuthToken('local', providerKey)
  openai.oauth.tokenUrl = originalTokenUrl
  openai.baseUrl = originalBaseUrl
  if (originalApiKey === undefined) delete process.env.OPENAI_API_KEY
  else process.env.OPENAI_API_KEY = originalApiKey
})

describe.sequential('OAuth refresh reliability', () => {
  it('deduplicates OAuth refresh across five simultaneous draft generations', async () => {
    let refreshCalls = 0
    let generationCalls = 0
    const validDraft = mockDraftJson({ toc: ['개요', '결론'], docLabel: '보고서', companyName: '테스트', goal: '점검' })
    const endpoint = await listen((req, res) => {
      if (req.url === '/token') {
        refreshCalls += 1
        setTimeout(() => tokenResponse(res), 30)
        return
      }
      generationCalls += 1
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify(validDraft) } }],
        usage: { prompt_tokens: 100, completion_tokens: 10 }
      }))
    })
    openai.oauth.tokenUrl = endpoint.url
    openai.baseUrl = endpoint.url.replace('/token', '/chat')
    process.env.OPENAI_API_KEY = 'fallback-key'
    setOAuthToken('local', providerKey, { accessToken: 'expired', refreshToken: 'refresh', expiresInSec: -10 })
    const app = express()
    app.use(express.json())
    app.use(draftRouter)
    const api = await listen(app)

    try {
      const responses = await Promise.all(Array.from(
        { length: 5 },
        () => fetch(api.url.replace('/token', '/api/generate-draft'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ aiProvider: 'openai', sourceText: '동시 생성 테스트' })
        }).then((response) => response.json())
      ))
      expect(responses.every((response) => response.ok && response.draft.sections.length === 2)).toBe(true)
      expect(refreshCalls).toBe(1)
      expect(generationCalls).toBe(5)
    } finally {
      await api.close()
      await endpoint.close()
    }
  })

  it('lets one waiter cancel without canceling the shared refresh for another waiter', async () => {
    let resolveStarted
    const started = new Promise((resolve) => { resolveStarted = resolve })
    let finish
    const canFinish = new Promise((resolve) => { finish = resolve })
    const endpoint = await listen(async (_req, res) => {
      resolveStarted()
      await canFinish
      tokenResponse(res)
    })
    expiredToken()
    const canceled = new AbortController()
    const active = new AbortController()

    try {
      const first = getValidAccessToken(provider(endpoint.url), owner, providerKey, { signal: canceled.signal })
      const second = getValidAccessToken(provider(endpoint.url), owner, providerKey, { signal: active.signal })
      await started
      canceled.abort()
      finish()
      await expect(first).rejects.toMatchObject({ code: 'REQUEST_ABORTED' })
      await expect(second).resolves.toBe('fresh')
    } finally {
      await endpoint.close()
    }
  })

  it('aborts the shared refresh when every waiter cancels', async () => {
    let calls = 0
    let resolveStarted
    const started = new Promise((resolve) => { resolveStarted = resolve })
    let resolveClosed
    const closed = new Promise((resolve) => { resolveClosed = resolve })
    const endpoint = await listen((_req, res) => {
      calls += 1
      resolveStarted()
      res.on('close', resolveClosed)
      setTimeout(() => {
        if (!res.writableEnded) tokenResponse(res)
      }, 500)
    })
    expiredToken()
    const firstController = new AbortController()
    const secondController = new AbortController()

    try {
      const first = getValidAccessToken(provider(endpoint.url), owner, providerKey, { signal: firstController.signal })
      const second = getValidAccessToken(provider(endpoint.url), owner, providerKey, { signal: secondController.signal })
      await started
      const startedAt = Date.now()
      firstController.abort()
      secondController.abort()
      await Promise.all([
        expect(first).rejects.toMatchObject({ code: 'REQUEST_ABORTED' }),
        expect(second).rejects.toMatchObject({ code: 'REQUEST_ABORTED' })
      ])
      await closed
      expect(Date.now() - startedAt).toBeLessThan(300)
      expect(calls).toBe(1)
    } finally {
      await endpoint.close()
    }
  })

  it('propagates draft request cancellation through OAuth refresh before provider generation', async () => {
    let generationCalls = 0
    let resolveStarted
    const started = new Promise((resolve) => { resolveStarted = resolve })
    let resolveClosed
    const closed = new Promise((resolve) => { resolveClosed = resolve })
    const endpoint = await listen((req, res) => {
      if (req.url === '/token') {
        resolveStarted()
        res.on('close', resolveClosed)
        return
      }
      generationCalls += 1
      tokenResponse(res)
    })
    openai.oauth.tokenUrl = endpoint.url
    openai.baseUrl = endpoint.url.replace('/token', '/chat')
    process.env.OPENAI_API_KEY = 'fallback-key'
    setOAuthToken('local', providerKey, { accessToken: 'expired', refreshToken: 'refresh', expiresInSec: -10 })
    const controller = new AbortController()

    try {
      const pending = buildDraftWithAI(
        { aiProvider: 'openai', sourceText: 'OAuth 취소 테스트' },
        { signal: controller.signal }
      )
      await started
      controller.abort()
      await expect(pending).rejects.toMatchObject({ code: 'REQUEST_ABORTED' })
      await closed
      expect(generationCalls).toBe(0)
    } finally {
      await endpoint.close()
    }
  })

  it('does not resurrect a token cleared while refresh is in flight', async () => {
    let resolveStarted
    const started = new Promise((resolve) => { resolveStarted = resolve })
    let finish
    const canFinish = new Promise((resolve) => { finish = resolve })
    const endpoint = await listen(async (_req, res) => {
      resolveStarted()
      await canFinish
      tokenResponse(res, 'late-token')
    })
    expiredToken()

    try {
      const pending = getValidAccessToken(provider(endpoint.url), owner, providerKey)
      await started
      clearOAuthToken(owner, providerKey)
      finish()
      await expect(pending).resolves.toBeNull()
      expect(hasOAuthToken(owner, providerKey)).toBe(false)
    } finally {
      await endpoint.close()
    }
  })

  it('does not overwrite a replacement token set while refresh is in flight', async () => {
    let resolveStarted
    const started = new Promise((resolve) => { resolveStarted = resolve })
    let finish
    const canFinish = new Promise((resolve) => { finish = resolve })
    const endpoint = await listen(async (_req, res) => {
      resolveStarted()
      await canFinish
      tokenResponse(res, 'late-token')
    })
    expiredToken()

    try {
      const pending = getValidAccessToken(provider(endpoint.url), owner, providerKey)
      await started
      setOAuthToken(owner, providerKey, { accessToken: 'replacement', refreshToken: 'replacement-refresh', expiresInSec: 3600 })
      finish()
      await expect(pending).resolves.toBe('replacement')
      await expect(getValidAccessToken(provider(endpoint.url), owner, providerKey)).resolves.toBe('replacement')
    } finally {
      await endpoint.close()
    }
  })

  it('bounds an unresponsive refresh and falls back without retaining the expired token', async () => {
    const endpoint = await listen((_req, res) => {
      setTimeout(() => {
        res.writeHead(503, { 'Content-Type': 'application/json' })
        res.end('{}')
      }, 500)
    })
    expiredToken()
    const startedAt = Date.now()

    try {
      await expect(getValidAccessToken(
        provider(endpoint.url),
        owner,
        providerKey,
        { timeoutMs: 30 }
      )).resolves.toBeNull()
      expect(Date.now() - startedAt).toBeLessThan(300)
      expect(hasOAuthToken(owner, providerKey)).toBe(false)
    } finally {
      await endpoint.close()
    }
  })
})
