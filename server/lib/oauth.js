import crypto from 'crypto'
import { createTtlStore } from './ttlStore.js'
import { popupResultPage } from './popupPage.js'

const OAUTH_STATE_TTL_MS = 10 * 60 * 1000
const MAX_OAUTH_STATES = 2_000

function correlationDigest(correlation) {
  return crypto.createHash('sha256').update(correlation).digest()
}

function correlationsMatch(actual, expectedDigest) {
  if (typeof actual !== 'string' || !actual) return false
  const actualDigest = correlationDigest(actual)
  return actualDigest.length === expectedDigest.length && crypto.timingSafeEqual(actualDigest, expectedDigest)
}

export function createOAuthStateStore({ ttlMs = OAUTH_STATE_TTL_MS, maxEntries = MAX_OAUTH_STATES } = {}) {
  const states = createTtlStore(ttlMs, { maxEntries })
  return {
    remember(state, provider, { correlation, ownerKey }) {
      if (!state || !provider || !correlation || !ownerKey) return false
      return states.set(state, { provider, ownerKey, correlationDigest: correlationDigest(correlation) })
    },
    consume(state, { correlation, ownerKey }) {
      const saved = state ? states.get(state) : null
      if (!saved || saved.ownerKey !== ownerKey || !correlationsMatch(correlation, saved.correlationDigest)) return null
      states.delete(state)
      return { provider: saved.provider, ownerKey: saved.ownerKey }
    }
  }
}

const oauthStates = createOAuthStateStore()

export function rememberState(state, providerKey, binding) {
  return oauthStates.remember(state, providerKey, binding)
}

export function consumeState(state, binding) {
  return oauthStates.consume(state, binding)
}

export function oauthCorrelationCookieName(namespace, state) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(state || '')) return null
  return `ai_hwp_${namespace}_oauth_${state}`
}

export function oauthResultPage(success, message, clientOrigin) {
  return popupResultPage({
    title: 'OAuth 인증',
    successHeading: '연결 완료',
    failHeading: '연결 실패',
    success,
    message,
    postMessageType: 'oauth-result',
    origin: clientOrigin
  })
}
