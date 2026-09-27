import { afterEach, describe, expect, it } from 'vitest'
import express from 'express'
import pino from 'pino'
import { Writable } from 'node:stream'
import { costLimiter, COST_LIMITED_PATHS, requestLogger, configureProxy } from '../lib/httpMiddleware.js'

const servers = []
async function start(app) {
  const server = await new Promise((resolve) => {
    const handle = app.listen(0, '127.0.0.1', () => resolve(handle))
  })
  servers.push(server)
  return `http://127.0.0.1:${server.address().port}`
}
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  }
})

describe('assembled HTTP middleware boundaries', () => {
  it('trusts only an explicitly configured positive proxy hop count', () => {
    const app = express()
    configureProxy(app, '')
    expect(app.get('trust proxy')).toBe(false)
    expect(() => configureProxy(app, 'true')).toThrow(/TRUST_PROXY_HOPS/)
    configureProxy(app, '1')
    expect(app.get('trust proxy')).toBe(1)
  })
  it('charges a streaming generation exactly once', async () => {
    const app = express()
    for (const endpoint of COST_LIMITED_PATHS) app.use(endpoint, costLimiter)
    app.post('/api/generate-draft/stream', (_req, res) => res.json({ ok: true }))
    const response = await fetch(`${await start(app)}/api/generate-draft/stream`, { method: 'POST' })
    expect(response.status).toBe(200)
    expect(response.headers.get('ratelimit-remaining')).toBe('29')
  })

  it('never logs OAuth code or state query values', async () => {
    let output = ''
    const destination = new Writable({ write(chunk, _encoding, done) { output += chunk; done() } })
    const log = pino({ level: 'info' }, destination)
    const app = express()
    app.use(requestLogger({ log }))
    app.get('/auth/google/callback', (_req, res) => {
      res.set('set-cookie', 'sid=SECRET_RESPONSE_SESSION; HttpOnly')
      res.set('location', '/done?token=SECRET_LOCATION')
      res.end('done')
    })
    await fetch(`${await start(app)}/auth/google/callback?code=SECRET_CODE&state=SECRET_STATE`, {
      headers: { cookie: 'sid=SECRET_SESSION', authorization: 'Bearer SECRET_BEARER' }
    })
    expect(output).toContain('/auth/google/callback')
    expect(output).not.toContain('SECRET_CODE')
    expect(output).not.toContain('SECRET_STATE')
    for (const secret of ['SECRET_SESSION', 'SECRET_BEARER', 'SECRET_RESPONSE_SESSION', 'SECRET_LOCATION']) {
      expect(output).not.toContain(secret)
    }
  })
})
