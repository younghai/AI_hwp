import { getSession } from './session.js'
import { AUTH_MODE, SESSION_COOKIE } from './config.js'

// AUTH_MODE=local (default) keeps the localhost single-user experience friction-
// less: routes pass through without a session. AUTH_MODE=protected enforces a
// valid session cookie on state-changing / cost-incurring routes, which is what
// an external deployment must run with (review BE-01/BE-02).
export { AUTH_MODE, SESSION_COOKIE }

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost'])

function isConfiguredCredential(value) {
  const normalized = value.trim().toLowerCase()
  if (!normalized) return false
  if (normalized.startsWith('your_') || normalized.startsWith('your-')) return false
  if (normalized.includes('replace') || normalized.includes('example') || normalized === 'xxxx') return false
  return true
}

export function assertSafeAuthConfiguration({
  authMode = AUTH_MODE,
  host,
  allowInsecureLocalAuth = process.env.ALLOW_INSECURE_LOCAL_AUTH === 'true',
  googleClientId = process.env.GOOGLE_CLIENT_ID || '',
  googleClientSecret = process.env.GOOGLE_CLIENT_SECRET || ''
}) {
  const rawAuthMode = process.env.AUTH_MODE
  if (rawAuthMode && !['local', 'protected'].includes(rawAuthMode)) {
    throw new Error(`Invalid AUTH_MODE: ${rawAuthMode}. Use local or protected.`)
  }
  if (!['local', 'protected'].includes(authMode)) {
    throw new Error(`Invalid AUTH_MODE: ${authMode}. Use local or protected.`)
  }
  if (authMode === 'protected') {
    if (!isConfiguredCredential(googleClientId)
      || !googleClientId.includes('.apps.googleusercontent.com')
      || !isConfiguredCredential(googleClientSecret)) {
      throw new Error('AUTH_MODE=protected requires real GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET values.')
    }
    return
  }
  if (!LOOPBACK_HOSTS.has(host) && !allowInsecureLocalAuth) {
    throw new Error('AUTH_MODE=local on a non-loopback host requires ALLOW_INSECURE_LOCAL_AUTH=true.')
  }
}

export function currentUser(req) {
  return getSession(req.cookies?.[SESSION_COOKIE])
}

// Owner bucket for per-user provider OAuth tokens (SEC-1, lib/oauthTokens.js).
// Local single-user mode has no login → everything shares 'local', which keeps
// the frictionless localhost behavior; protected mode scopes by the Google user.
export function tokenOwnerKey(user) {
  return user?.id || user?.email || 'local'
}

// Gate for protected routes. No-op in local mode; 401 in protected mode without
// a valid session. Always attaches req.user when a session exists.
export function requireSession(req, res, next) {
  const user = currentUser(req)
  if (user) req.user = user
  if (AUTH_MODE === 'local') return next()
  if (!user) {
    return res.status(401).json({ ok: false, code: 'UNAUTHENTICATED', error: '로그인이 필요합니다.' })
  }
  return next()
}
