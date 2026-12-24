// Separate store for provider OAuth tokens (review BE-05). Previously the OAuth
// access_token was written into the provider's API-key env slot, which (a) mixed
// a short-lived token into a long-lived secret and (b) dropped the refresh_token,
// so calls failed silently forever once the token expired.
//
// Tokens are held in memory only — not persisted to .env — so a plaintext bearer
// never lands on disk. On restart the user re-authorizes (or uses an API key).
//
// SEC-1: entries are scoped per token OWNER (see authGuard.tokenOwnerKey). A
// global providerKey-only store meant that in AUTH_MODE=protected one user's
// connected account silently paid for every other user's generations. Local
// single-user mode has no login, so everything shares the 'local' bucket —
// behaviorally identical to the old global store.
const store = new Map()  // `${owner}\u0000${providerKey}` -> { accessToken, refreshToken, expiresAt }
const refreshes = new Map()
const EXPIRY_SKEW_MS = 60 * 1000  // refresh a minute early
const REFRESH_TIMEOUT_MS = 10 * 1000

// NUL separator: cannot appear in an email address or provider key, so the
// composite key can never collide across owners.
function entryKey(owner, providerKey) {
  return `${owner}\u0000${providerKey}`
}

export function setOAuthToken(owner, providerKey, { accessToken, refreshToken, expiresInSec }) {
  const key = entryKey(owner, providerKey)
  store.set(key, {
    accessToken,
    refreshToken: refreshToken || store.get(key)?.refreshToken || null,
    expiresAt: expiresInSec ? Date.now() + expiresInSec * 1000 : null
  })
}

export function hasOAuthToken(owner, providerKey) {
  return store.has(entryKey(owner, providerKey))
}

export function clearOAuthToken(owner, providerKey) {
  store.delete(entryKey(owner, providerKey))
}

function requestAbortError() {
  const error = new Error('요청이 취소되었습니다.')
  error.statusCode = 499
  error.code = 'REQUEST_ABORTED'
  return error
}

function refreshTimeoutError() {
  const error = new Error('OAuth 토큰 갱신 시간이 초과되었습니다.')
  error.code = 'OAUTH_REFRESH_TIMEOUT'
  return error
}

function currentAccessToken(key, expectedEntry) {
  const current = store.get(key)
  return current === expectedEntry ? undefined : current?.accessToken || null
}

function deleteExpiredEntry(key, expectedEntry, task) {
  if (refreshes.get(key) === task && store.get(key) === expectedEntry) store.delete(key)
}

async function refreshAccessToken(provider, key, entry, task) {
  try {
    const res = await fetch(provider.oauth.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: entry.refreshToken,
        client_id: process.env[provider.oauth.clientIdEnv] || '',
        client_secret: process.env[provider.oauth.clientSecretEnv] || ''
      }),
      signal: task.controller.signal
    })
    const data = await res.json()
    const replacement = currentAccessToken(key, entry)
    if (replacement !== undefined) return replacement
    if (!res.ok || !data.access_token) {
      deleteExpiredEntry(key, entry, task)
      return null
    }
    store.set(key, {
      accessToken: data.access_token,
      refreshToken: data.refresh_token || entry.refreshToken,
      expiresAt: data.expires_in ? Date.now() + data.expires_in * 1000 : null
    })
    return data.access_token
  } catch {
    const replacement = currentAccessToken(key, entry)
    if (replacement !== undefined) return replacement
    deleteExpiredEntry(key, entry, task)
    return null
  }
}

function createRefresh(provider, key, entry, timeoutMs) {
  const task = {
    controller: new AbortController(),
    entry,
    waiters: new Set(),
    promise: null
  }
  const boundedTimeoutMs = Math.max(1, Number(timeoutMs) || REFRESH_TIMEOUT_MS)
  const timer = setTimeout(() => task.controller.abort(refreshTimeoutError()), boundedTimeoutMs)
  task.promise = refreshAccessToken(provider, key, entry, task).finally(() => {
    clearTimeout(timer)
    if (refreshes.get(key) === task) refreshes.delete(key)
  })
  refreshes.set(key, task)
  return task
}

function waitForRefresh(task, signal) {
  if (signal?.aborted) return Promise.reject(requestAbortError())
  const waiter = Symbol('oauth-refresh-waiter')
  task.waiters.add(waiter)

  return new Promise((resolve, reject) => {
    let settled = false
    const cleanup = () => {
      task.waiters.delete(waiter)
      signal?.removeEventListener('abort', onAbort)
    }
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      cleanup()
      callback(value)
    }
    const onAbort = () => {
      finish(reject, requestAbortError())
      if (task.waiters.size === 0 && !task.controller.signal.aborted) {
        task.controller.abort(requestAbortError())
      }
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    task.promise.then(
      (value) => finish(resolve, value),
      (error) => finish(reject, error)
    )
  })
}

// Return a currently-valid access token for this owner, refreshing it if expired
// and a refresh token + provider token endpoint are available. Returns null if
// unavailable.
export async function getValidAccessToken(provider, owner, providerKey, { signal, timeoutMs = REFRESH_TIMEOUT_MS } = {}) {
  if (signal?.aborted) throw requestAbortError()
  const key = entryKey(owner, providerKey)
  const entry = store.get(key)
  if (!entry) return null

  const stillValid = !entry.expiresAt || entry.expiresAt - EXPIRY_SKEW_MS > Date.now()
  if (stillValid) return entry.accessToken

  if (!entry.refreshToken || !provider.oauth?.tokenUrl) {
    // Expired and unrefreshable — drop it so callers fall back to the API key.
    store.delete(key)
    return null
  }

  let task = refreshes.get(key)
  if (!task || task.controller.signal.aborted || task.entry !== entry) {
    task = createRefresh(provider, key, entry, timeoutMs)
  }
  return waitForRefresh(task, signal)
}
