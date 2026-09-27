import express from 'express'
import cookieParser from 'cookie-parser'
import { afterEach, describe, expect, it, vi } from 'vitest'

async function withServer(router, run) {
  const app = express()
  app.use(express.json())
  app.use(cookieParser())
  app.use(router)
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener))
  })
  try {
    const { port } = server.address()
    await run(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  }
}

function isolateEnvWriter() {
  const writeEnvFile = vi.fn()
  vi.doMock('../lib/env.js', async (importOriginal) => ({
    ...await importOriginal(),
    writeEnvFile
  }))
  return writeEnvFile
}

afterEach(() => {
  vi.doUnmock('../lib/env.js')
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('settings boundary', () => {
  it('rejects non-string and control-character values before serialization', async () => {
    // Given
    const { parseSettingsOverrides } = await import('../lib/env.js')

    // When / Then
    expect(() => parseSettingsOverrides({ OPENAI_API_KEY: 123 })).toThrow(/문자열/)
    expect(() => parseSettingsOverrides({ OPENAI_API_KEY: 'safe\nAUTH_MODE=local' })).toThrow(/제어 문자/)
    expect(() => parseSettingsOverrides({ UNKNOWN_KEY: 'value' })).toThrow(/허용되지 않은/)
    expect(() => parseSettingsOverrides({ OPENAI_API_KEY: '`unsafe`' })).not.toThrow()
    const { serializeEnvValue } = await import('../lib/env.js')
    expect(() => serializeEnvValue('`unsafe`')).toThrow(/백틱/)
  })

  it('round-trips printable values through dotenv serialization', async () => {
    // Given
    const dotenv = await import('dotenv')
    const { serializeEnvValue } = await import('../lib/env.js')
    const value = 'key with spaces # and "quotes"'

    // When
    const parsed = dotenv.parse(`OPENAI_API_KEY=${serializeEnvValue(value)}\n`)

    // Then
    expect(parsed.OPENAI_API_KEY).toBe(value)
  })

  it('returns 403 for authenticated protected-mode settings writes', async () => {
    // Given
    vi.stubEnv('AUTH_MODE', 'protected')
    vi.stubEnv('NODE_ENV', 'test')
    vi.resetModules()
    const writeEnvFile = isolateEnvWriter()
    const [{ default: router }, { createSession }, { SESSION_COOKIE }] = await Promise.all([
      import('../routes/providers.js'),
      import('../lib/session.js'),
      import('../lib/config.js')
    ])
    const sid = createSession({ email: 'user@example.test' })

    // When / Then
    await withServer(router, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: `${SESSION_COOKIE}=${sid}` },
        body: JSON.stringify({ OPENAI_API_KEY: 'synthetic-only' })
      })
      expect(response.status).toBe(403)
      expect((await response.json()).code).toBe('SETTINGS_DEPLOYMENT_MANAGED')
      expect(writeEnvFile).not.toHaveBeenCalled()
    })
  })

  it('returns 400 for malformed local settings without touching the environment file', async () => {
    // Given
    vi.stubEnv('AUTH_MODE', 'local')
    vi.stubEnv('NODE_ENV', 'test')
    vi.resetModules()
    const writeEnvFile = isolateEnvWriter()
    const { default: router } = await import('../routes/providers.js')

    // When / Then
    await withServer(router, async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/settings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ OPENAI_API_KEY: 'synthetic\nAUTH_MODE=local' })
      })
      expect(response.status).toBe(400)
      expect((await response.json()).code).toBe('INVALID_SETTINGS')
      expect(writeEnvFile).not.toHaveBeenCalled()
    })
  })
})

describe('bounded TTL store', () => {
  it('rejects new entries at capacity while allowing an existing key update', async () => {
    // Given
    const { createTtlStore } = await import('../lib/ttlStore.js')
    const store = createTtlStore(60_000, { maxEntries: 1 })

    // When / Then
    expect(store.set('first', 'one')).toBe(true)
    expect(store.set('second', 'two')).toBe(false)
    expect(store.set('first', 'updated')).toBe(true)
    expect(store.get('first')).toBe('updated')
    expect(store.get('second')).toBeNull()
  })
})

describe('startup auth safety', () => {
  it('allows loopback local auth and requires explicit opt-in on non-loopback hosts', async () => {
    // Given
    const { assertSafeAuthConfiguration } = await import('../lib/authGuard.js')

    // When / Then
    expect(() => assertSafeAuthConfiguration({ authMode: 'local', host: '0.0.0.0', isProduction: false, allowInsecureLocalAuth: false })).toThrow(/ALLOW_INSECURE_LOCAL_AUTH/)
    expect(() => assertSafeAuthConfiguration({ authMode: 'local', host: '127.0.0.1', isProduction: false, allowInsecureLocalAuth: false })).not.toThrow()
    expect(() => assertSafeAuthConfiguration({ authMode: 'local', host: '0.0.0.0', isProduction: true, allowInsecureLocalAuth: true })).not.toThrow()
  })

  it('rejects invalid modes and protected startup without real Google credentials', async () => {
    // Given
    const { assertSafeAuthConfiguration } = await import('../lib/authGuard.js')

    // When / Then
    expect(() => assertSafeAuthConfiguration({ authMode: 'typo', host: '127.0.0.1' })).toThrow(/Invalid AUTH_MODE/)
    expect(() => assertSafeAuthConfiguration({ authMode: 'protected', host: '0.0.0.0', googleClientId: '', googleClientSecret: '' })).toThrow(/GOOGLE_CLIENT_ID/)
    expect(() => assertSafeAuthConfiguration({ authMode: 'protected', host: '0.0.0.0', googleClientId: '123-real.apps.googleusercontent.com', googleClientSecret: 'your_secret' })).toThrow(/GOOGLE_CLIENT_ID/)
    expect(() => assertSafeAuthConfiguration({ authMode: 'protected', host: '0.0.0.0', googleClientId: '123-real.apps.googleusercontent.com', googleClientSecret: 'secret' })).not.toThrow()
    vi.stubEnv('AUTH_MODE', 'typo')
    expect(() => assertSafeAuthConfiguration({ authMode: 'local', host: '127.0.0.1' })).toThrow(/Invalid AUTH_MODE/)
  })
})

describe('OAuth state binding', () => {
  it('requires both the initiating browser correlation and protected user owner', async () => {
    // Given
    const { rememberState, consumeState } = await import('../lib/oauth.js')
    expect(rememberState('state-a', 'openai', { correlation: 'browser-secret', ownerKey: 'user-a' })).toBe(true)

    // When / Then
    expect(consumeState('state-a', { correlation: 'wrong-browser', ownerKey: 'user-a' })).toBeNull()
    expect(consumeState('state-a', { correlation: 'browser-secret', ownerKey: 'user-b' })).toBeNull()
    expect(consumeState('state-a', { correlation: 'browser-secret', ownerKey: 'user-a' })).toEqual({ provider: 'openai', ownerKey: 'user-a' })
    expect(consumeState('state-a', { correlation: 'browser-secret', ownerKey: 'user-a' })).toBeNull()
  })

  it('sets an HttpOnly correlation cookie and rejects a callback from another browser', async () => {
    // Given
    vi.stubEnv('AUTH_MODE', 'local')
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('OPENAI_CLIENT_ID', 'synthetic-client')
    vi.resetModules()
    const { createAuthRouter } = await import('../routes/auth.js')
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    // When / Then
    await withServer(createAuthRouter({ oauthBase: 'http://127.0.0.1:8792', clientOrigin: 'http://127.0.0.1:5192' }), async (baseUrl) => {
      const start = await fetch(`${baseUrl}/auth/openai`, { redirect: 'manual' })
      const location = start.headers.get('location')
      expect(start.status).toBe(302)
      expect(start.headers.get('set-cookie')).toMatch(/HttpOnly/i)
      const state = new URL(location).searchParams.get('state')
      const callback = await fetch(`${baseUrl}/auth/openai/callback?code=synthetic&state=${state}`)
      expect(await callback.text()).toContain('잘못된 인증 요청')
      expect(fetchSpy).toHaveBeenCalledTimes(2)
    })
  })
})

describe('protected Google login', () => {
  it('never registers the arbitrary-email mock login route in protected mode', async () => {
    // Given
    vi.stubEnv('AUTH_MODE', 'protected')
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('GOOGLE_CLIENT_ID', '')
    vi.stubEnv('GOOGLE_CLIENT_SECRET', '')
    vi.resetModules()
    const { default: router } = await import('../routes/googleAuth.js')

    // When / Then
    await withServer(router, async (baseUrl) => {
      const login = await fetch(`${baseUrl}/auth/google`)
      const mock = await fetch(`${baseUrl}/auth/google/mock?email=attacker@example.test`)
      expect(login.status).toBe(503)
      expect(mock.status).toBe(404)
    })
  })
})
