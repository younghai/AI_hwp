import { Router } from 'express'
import crypto from 'crypto'
import { AI_PROVIDERS } from '../lib/providers-config.js'
import { rememberState, consumeState, oauthCorrelationCookieName, oauthResultPage } from '../lib/oauth.js'
import { setOAuthToken } from '../lib/oauthTokens.js'
import { currentUser, tokenOwnerKey, AUTH_MODE } from '../lib/authGuard.js'

export function createAuthRouter({ oauthBase, clientOrigin }) {
  const router = Router()
  const secureCookies = new URL(oauthBase).protocol === 'https:'

  function stateCookieOptions(providerKey, includeMaxAge = true) {
    return {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureCookies,
      path: `/auth/${providerKey}/callback`,
      ...(includeMaxAge ? { maxAge: 10 * 60 * 1000 } : {})
    }
  }

  router.get('/auth/:provider', (req, res) => {
    const providerKey = req.params.provider
    const provider = AI_PROVIDERS[providerKey]
    if (!provider?.oauth) {
      return res.status(400).send('이 프로바이더는 OAuth를 지원하지 않습니다.')
    }
    const clientId = process.env[provider.oauth.clientIdEnv]
    if (!clientId) {
      return res.status(400).send(`OAuth 설정이 필요합니다. .env에 ${provider.oauth.clientIdEnv}를 설정하세요.`)
    }
    // SEC-1: 토큰은 사용자별 버킷에 저장되므로 protected 모드에서는 로그인한
    // 세션만 연결할 수 있다 — 익명 연결은 아무도 읽지 못하는 버킷에 들어갈 뿐이다.
    const sessionUser = currentUser(req)
    if (AUTH_MODE === 'protected' && !sessionUser) {
      return res.status(401).send('로그인 후 AI 프로바이더를 연결할 수 있습니다.')
    }

    const state = crypto.randomBytes(16).toString('hex')
    const correlation = crypto.randomBytes(32).toString('hex')
    const ownerKey = tokenOwnerKey(sessionUser)
    if (!rememberState(state, providerKey, { correlation, ownerKey })) {
      return res.status(503).send('OAuth 연결 요청이 많습니다. 잠시 후 다시 시도해 주세요.')
    }
    res.cookie(oauthCorrelationCookieName('provider', state), correlation, stateCookieOptions(providerKey))

    const redirectUri = `${oauthBase}/auth/${providerKey}/callback`
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: provider.oauth.scope,
      state
    })
    res.redirect(`${provider.oauth.authorizeUrl}?${params}`)
  })

  router.get('/auth/:provider/callback', async (req, res) => {
    const providerKey = req.params.provider
    const provider = AI_PROVIDERS[providerKey]
    const { code, state, error } = req.query

    const sessionUser = currentUser(req)
    if (AUTH_MODE === 'protected' && !sessionUser) {
      return res.send(oauthResultPage(false, '로그인 세션이 만료되었습니다. 다시 로그인한 뒤 연결해 주세요.', clientOrigin))
    }
    const cookieName = oauthCorrelationCookieName('provider', state)
    const correlation = cookieName ? req.cookies?.[cookieName] : null
    const saved = consumeState(state, { correlation, ownerKey: tokenOwnerKey(sessionUser) })
    if (cookieName) res.clearCookie(cookieName, stateCookieOptions(providerKey, false))
    if (!saved) {
      return res.send(oauthResultPage(false, '잘못된 인증 요청이거나 세션이 만료되었습니다.', clientOrigin))
    }
    if (error) {
      return res.send(oauthResultPage(false, `인증 거부: ${error}`, clientOrigin))
    }
    if (saved.provider !== providerKey) {
      return res.send(oauthResultPage(false, '인증 세션이 일치하지 않습니다.', clientOrigin))
    }
    if (!provider?.oauth) {
      return res.send(oauthResultPage(false, 'OAuth 미지원 프로바이더입니다.', clientOrigin))
    }
    if (!code) return res.send(oauthResultPage(false, '인증 코드가 없습니다.', clientOrigin))

    const clientId = process.env[provider.oauth.clientIdEnv]
    const clientSecret = process.env[provider.oauth.clientSecretEnv]
    const redirectUri = `${oauthBase}/auth/${providerKey}/callback`

    try {
      const tokenRes = await fetch(provider.oauth.tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          client_id: clientId,
          client_secret: clientSecret
        })
      })
      const tokenData = await tokenRes.json()
      if (!tokenRes.ok || !tokenData.access_token) {
        return res.send(oauthResultPage(false, tokenData.error_description || tokenData.error || '토큰 교환에 실패했습니다.', clientOrigin))
      }
      // Store in the OAuth token store (in-memory, with expiry + refresh), NOT
      // the .env API-key slot — see lib/oauthTokens.js / review BE-05.
      // Scoped to the requesting user's bucket (SEC-1).
      setOAuthToken(tokenOwnerKey(sessionUser), providerKey, {
        accessToken: tokenData.access_token,
        refreshToken: tokenData.refresh_token,
        expiresInSec: tokenData.expires_in
      })
      res.send(oauthResultPage(true, `${provider.label} OAuth 연결 완료!`, clientOrigin))
    } catch (err) {
      res.send(oauthResultPage(false, `토큰 교환 오류: ${err.message}`, clientOrigin))
    }
  })

  return router
}
