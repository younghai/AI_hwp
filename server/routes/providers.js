import { Router } from 'express'
import { AI_PROVIDERS } from '../lib/providers-config.js'
import { parseSettingsOverrides, writeEnvFile } from '../lib/env.js'
import { sendError } from '../lib/errors.js'
import { callAnthropic, callOpenAICompatible } from '../services/ai.js'
import { isHwpConverterAvailable, isMarkdownExtractorAvailable } from '../services/hwpConvert.js'
import { AUTH_MODE, requireSession, currentUser, tokenOwnerKey } from '../lib/authGuard.js'
import { hasOAuthToken } from '../lib/oauthTokens.js'

const router = Router()

router.get('/api/providers', (req, res) => {
  // SEC-1: OAuth 연결 상태는 요청 사용자의 토큰 버킷 기준으로 표시한다.
  const owner = tokenOwnerKey(currentUser(req))
  const list = Object.entries(AI_PROVIDERS).map(([key, val]) => ({
    key,
    label: val.label,
    demo: Boolean(val.demo),
    defaultModel: val.defaultModel,
    models: (val.models || []).map((m) => ({ id: m.id, label: m.label })),
    // Demo needs no key, so it's always "configured"; real providers require an
    // env key or a stored OAuth token.
    configured: val.demo ? true : (Boolean(process.env[val.envKey]) || hasOAuthToken(owner, key)),
    oauthSupported: Boolean(val.oauth && process.env[val.oauth?.clientIdEnv])
  }))
  res.json({
    ok: true,
    providers: list,
    capabilities: {
      hwpConvert: isHwpConverterAvailable(),
      markdownExtract: isMarkdownExtractorAvailable(),
      requiresSession: AUTH_MODE === 'protected',
      settingsWritable: AUTH_MODE === 'local'
    }
  })
})

router.post('/api/settings', requireSession, async (req, res) => {
  if (AUTH_MODE === 'protected') {
    return res.status(403).json({
      ok: false,
      code: 'SETTINGS_DEPLOYMENT_MANAGED',
      error: '보호 모드의 API 키와 OAuth 설정은 배포 환경에서만 변경할 수 있습니다.'
    })
  }
  try {
    const safeKeys = parseSettingsOverrides(req.body)
    await writeEnvFile(safeKeys)
    for (const [envName, value] of Object.entries(safeKeys)) {
      process.env[envName] = value
    }
    res.json({ ok: true, message: 'API 키가 저장되었습니다.' })
  } catch (error) {
    if (error instanceof TypeError) {
      return res.status(400).json({ ok: false, code: 'INVALID_SETTINGS', error: error.message })
    }
    sendError(res, error)
  }
})

router.post('/api/test-provider', requireSession, async (req, res) => {
  const { provider: providerKey, apiKey } = req.body || {}
  const provider = AI_PROVIDERS[providerKey]
  if (!provider) {
    return res.status(400).json({ ok: false, error: '알 수 없는 프로바이더입니다.' })
  }
  const key = apiKey || process.env[provider.envKey] || ''
  if (!key) {
    return res.status(400).json({ ok: false, error: 'API 키가 없습니다.' })
  }
  try {
    const { text } = providerKey === 'anthropic'
      ? await callAnthropic(provider, key, '한 문장으로 자기소개를 해 주세요.')
      : await callOpenAICompatible(provider, key, '한 문장으로 자기소개를 해 주세요.')
    res.json({ ok: true, message: (text || '').slice(0, 200) })
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message })
  }
})

export default router
