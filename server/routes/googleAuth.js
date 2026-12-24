import { Router } from 'express'
import crypto from 'crypto'
import { createSession, getSession, destroySession } from '../lib/session.js'
import { clearGuestPreview, ensureGuestPreviewOwner, guestPreviewOwner } from '../lib/guestPreview.js'
import { createOAuthStateStore, oauthCorrelationCookieName } from '../lib/oauth.js'
import { popupResultPage } from '../lib/popupPage.js'
import { AUTH_MODE, CLIENT_ORIGIN, OAUTH_REDIRECT_BASE, IS_PRODUCTION, SESSION_COOKIE } from '../lib/config.js'
import { logger } from '../lib/logger.js'

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || ''
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || ''

// Reject obvious placeholder values (.env 에 진짜 값 없이 템플릿 문자열만 들어있는 경우)
// 진짜 Google Client ID 포맷: "<숫자>-<영숫자>.apps.googleusercontent.com"
function isPlaceholderCredential(value) {
  if (!value) return true
  const v = value.trim().toLowerCase()
  if (v.startsWith('your_') || v.startsWith('your-') || v === 'your_client_id') return true
  if (v.includes('replace') || v.includes('example') || v === 'xxxx') return true
  return false
}

const CLIENT_ID_CONFIGURED = !isPlaceholderCredential(GOOGLE_CLIENT_ID)
  && GOOGLE_CLIENT_ID.includes('.apps.googleusercontent.com')
const CLIENT_SECRET_CONFIGURED = !isPlaceholderCredential(GOOGLE_CLIENT_SECRET)

// Mock login issues a session for any email with no verification — a dev-only
// convenience. It must NEVER be reachable in production, else it's a total auth
// bypass (review BE-08). Only allowed when not production AND real OAuth is
// unconfigured (i.e. genuinely a local dev box).
const ALLOW_MOCK = !IS_PRODUCTION
  && AUTH_MODE === 'local'
  && (!CLIENT_ID_CONFIGURED || !CLIENT_SECRET_CONFIGURED)

// Session cookie flags. `secure` in production (HTTPS-only). `sameSite: 'lax'`
// is CSRF-protective for the API's cross-site POST/fetch (lax cookies aren't
// sent on those) while still surviving the top-level OAuth redirect return.
function cookieOptions(extra = {}) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: IS_PRODUCTION,
    maxAge: 24 * 60 * 60 * 1000,
    ...extra
  }
}

const STATE_TTL_MS = 10 * 60 * 1000
const googleStates = createOAuthStateStore({ ttlMs: STATE_TTL_MS, maxEntries: 2_000 })

function stateCookieOptions(includeMaxAge = true) {
  return cookieOptions({
    path: '/auth/google/callback',
    ...(includeMaxAge ? { maxAge: STATE_TTL_MS } : { maxAge: undefined })
  })
}

function resultPage(success, message) {
  return popupResultPage({
    title: 'Google 로그인',
    successHeading: '로그인 완료',
    failHeading: '로그인 실패',
    success,
    message,
    postMessageType: 'google-auth-result',
    origin: CLIENT_ORIGIN
  })
}

function mockLoginPage() {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Mock 로그인</title>
<style>body{font-family:Arial,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#f6f1e7}
.card{background:#fff;border-radius:24px;padding:40px;text-align:center;box-shadow:0 20px 50px rgba(0,0,0,0.1);max-width:420px}
h2{margin:0 0 12px;color:#161616}
p{color:#74716a;margin:0 0 16px;font-size:0.95rem;line-height:1.5}
input{width:100%;padding:12px 14px;border-radius:14px;border:1px solid rgba(0,0,0,0.12);margin-bottom:12px;font-size:1rem;box-sizing:border-box}
button{width:100%;padding:14px 24px;border:none;border-radius:999px;background:#161616;color:#fff;font-weight:700;cursor:pointer;font-size:1rem;margin-bottom:10px}
.mock-btn{background:linear-gradient(135deg,#ffd438,#ffcb05);color:#161616}
.guide{font-size:0.82rem;color:#8f7044;margin-top:14px}
</style></head><body>
<div class="card">
<h2>Google OAuth 미설정</h2>
<p>GOOGLE_CLIENT_ID가 설정되지 않았거나 placeholder 값입니다.<br>개발/테스트를 위해 Mock 로그인을 사용하세요.</p>
<form method="GET" action="/auth/google/mock">
  <input type="email" name="email" value="developer@localhost" placeholder="이메일" />
  <input type="text" name="name" value="개발자" placeholder="이름" />
  <button type="submit" class="mock-btn">Mock 로그인</button>
</form>
<button type="button" onclick="window.opener?.postMessage({type:'google-auth-result',success:false},'${CLIENT_ORIGIN}');window.close()">닫기</button>
<p class="guide">실제 Google 로그인을 원하면 server/.env 에 실제 클라이언트 ID를 입력하세요.</p>
</div>
</body></html>`
}

const router = Router()

router.get('/auth/google', (_req, res) => {
  if (!CLIENT_ID_CONFIGURED || !CLIENT_SECRET_CONFIGURED) {
    const missing = []
    if (!CLIENT_ID_CONFIGURED) missing.push('GOOGLE_CLIENT_ID')
    if (!CLIENT_SECRET_CONFIGURED) missing.push('GOOGLE_CLIENT_SECRET')
    logger.warn({ missing }, 'googleAuth 설정 누락')
    if (!ALLOW_MOCK) {
      return res.status(503).send(resultPage(false, 'Google 로그인이 구성되지 않았습니다. 관리자에게 문의하세요.'))
    }
    return res.status(200).send(mockLoginPage())
  }
  const state = crypto.randomBytes(16).toString('hex')
  const correlation = crypto.randomBytes(32).toString('hex')
  if (!googleStates.remember(state, 'google', { correlation, ownerKey: 'google-login' })) {
    return res.status(503).send(resultPage(false, '로그인 요청이 많습니다. 잠시 후 다시 시도해 주세요.'))
  }
  res.cookie(oauthCorrelationCookieName('google', state), correlation, stateCookieOptions())

  const redirectUri = `${OAUTH_REDIRECT_BASE}/auth/google/callback`
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    scope: 'openid email profile',
    state
  })
  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`)
})

router.get('/auth/google/callback', async (req, res) => {
  const { code, state, error } = req.query
  const cookieName = oauthCorrelationCookieName('google', state)
  const correlation = cookieName ? req.cookies?.[cookieName] : null
  const saved = googleStates.consume(state, { correlation, ownerKey: 'google-login' })
  if (cookieName) res.clearCookie(cookieName, stateCookieOptions(false))
  if (!saved) {
    return res.send(resultPage(false, '잘못된 인증 요청이거나 세션이 만료되었습니다.'))
  }
  if (error) {
    return res.send(resultPage(false, `인증 거부: ${error}`))
  }
  if (!code) return res.send(resultPage(false, '인증 코드가 없습니다.'))

  const redirectUri = `${OAUTH_REDIRECT_BASE}/auth/google/callback`
  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET
      })
    })
    const tokenData = await tokenRes.json()
    if (!tokenRes.ok || !tokenData.access_token) {
      return res.send(resultPage(false, tokenData.error_description || tokenData.error || '토큰 교환에 실패했습니다.'))
    }

    const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` }
    })
    const userData = await userRes.json()
    if (!userRes.ok) {
      return res.send(resultPage(false, '사용자 정보를 가져오지 못했습니다.'))
    }

    const user = {
      id: userData.id,
      email: userData.email,
      name: userData.name,
      picture: userData.picture
    }
    if (!user.id || !user.email) return res.send(resultPage(false, 'Google 계정 식별 정보를 확인하지 못했습니다.'))
    const sid = createSession(user, { previewOwnerId: guestPreviewOwner(req) })
    if (!sid) return res.status(503).send(resultPage(false, '로그인 세션이 가득 찼습니다. 잠시 후 다시 시도해 주세요.'))
    clearGuestPreview(req, res)
    res.cookie(SESSION_COOKIE, sid, cookieOptions())
    res.send(resultPage(true, `${user.name || user.email}님, 환영합니다!`))
  } catch (err) {
    res.send(resultPage(false, `로그인 오류: ${err.message}`))
  }
})

if (ALLOW_MOCK) {
  router.get('/auth/google/mock', (req, res) => {
    const email = String(req.query.email || 'developer@localhost').trim()
    const name = String(req.query.name || '개발자').trim()
    const user = { id: `mock:${email.toLowerCase()}`, email, name, picture: '' }
    const sid = createSession(user)
    if (!sid) return res.status(503).send(resultPage(false, '로그인 세션이 가득 찼습니다. 잠시 후 다시 시도해 주세요.'))
    res.cookie(SESSION_COOKIE, sid, cookieOptions())
    res.send(resultPage(true, `${name} (${email})님, Mock 로그인 완료!`))
  })
}

router.get('/api/me', (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE]
  const user = getSession(sid)
  if (!user && AUTH_MODE === 'protected') ensureGuestPreviewOwner(req, res)
  res.set('Cache-Control', 'private, no-store')
  res.json({ ok: true, user })
})

router.post('/api/logout', (req, res) => {
  const sid = req.cookies?.[SESSION_COOKIE]
  destroySession(sid)
  res.clearCookie(SESSION_COOKIE, cookieOptions({ maxAge: undefined }))
  res.json({ ok: true })
})

export default router
