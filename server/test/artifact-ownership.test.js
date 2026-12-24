import { afterEach, describe, expect, it, vi } from 'vitest'
import crypto from 'crypto'
import fs from 'fs/promises'
import path from 'path'
import cookieParser from 'cookie-parser'
import express from 'express'

import { generatedDirectory } from '../lib/paths.js'
import { artifactMetadataPath } from '../lib/artifacts.js'

const fixtureNames = new Set()

function mockResponse(resolve) {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(body) { this.body = body; resolve({ status: this.statusCode, body }); return this },
    setHeader() {},
    getHeader() {},
    end() { resolve({ status: this.statusCode, body: this.body }) },
    sendFile(filePath) { resolve({ status: this.statusCode, filePath }); return this }
  }
}

async function dispatch(router, { method, url, body = {}, cookies = {} }) {
  return new Promise((resolve, reject) => {
    const req = { method, url, originalUrl: url, headers: {}, cookies, body, params: {} }
    const match = /^\/generated\/([^/?]+)$/.exec(url)
    if (match) req.params.fileName = decodeURIComponent(match[1])
    router.handle(req, mockResponse(resolve), reject)
  })
}

async function createSessionCookie(user) {
  const [{ createSession }, { SESSION_COOKIE }] = await Promise.all([
    import('../lib/session.js'),
    import('../lib/authGuard.js')
  ])
  return { [SESSION_COOKIE]: createSession(user) }
}

async function createGeneratedFixture(extension = '.hwpx') {
  await fs.mkdir(generatedDirectory, { recursive: true })
  const fileName = `ownership-${crypto.randomUUID()}${extension}`
  fixtureNames.add(fileName)
  await fs.writeFile(path.join(generatedDirectory, fileName), 'synthetic artifact')
  return fileName
}

describe('generated artifact ownership', () => {
  afterEach(async () => {
    vi.resetModules()
    vi.doUnmock('../services/hwpxBuilder.js')
    vi.unstubAllEnvs()
    await Promise.all([...fixtureNames].flatMap((name) => [
      fs.rm(path.join(generatedDirectory, name), { force: true }),
      fs.rm(artifactMetadataPath(name), { force: true })
    ]))
    fixtureNames.clear()
  })

  it('hides an ownerless legacy artifact from protected history', async () => {
    vi.stubEnv('AUTH_MODE', 'protected')
    vi.resetModules()
    const fileName = await createGeneratedFixture()
    const cookies = await createSessionCookie({ id: 'user-b', email: 'b@example.com' })
    const { default: historyRouter } = await import('../routes/history.js')

    const response = await dispatch(historyRouter, { method: 'GET', url: '/api/history', cookies })

    expect(response.status).toBe(200)
    expect(response.body.items.some((item) => item.fileName === fileName)).toBe(false)
  })

  it('denies conversion before checking the converter when the artifact is ownerless', async () => {
    vi.stubEnv('AUTH_MODE', 'protected')
    vi.stubEnv('JAVA_BIN', '__missing_java_for_ownership_test__')
    vi.resetModules()
    const fileName = await createGeneratedFixture()
    const cookies = await createSessionCookie({ id: 'user-b', email: 'b@example.com' })
    const { default: convertRouter } = await import('../routes/convertHwp.js')

    const response = await dispatch(convertRouter, {
      method: 'POST',
      url: '/api/convert-hwp',
      body: { fileName },
      cookies
    })

    expect(response.status).toBe(404)
  })

  it('allows only the registered owner to list and download after modules reload', async () => {
    vi.stubEnv('AUTH_MODE', 'protected')
    vi.resetModules()
    const fileName = await createGeneratedFixture()
    const owner = { id: 'google-sub-a', email: 'a@example.com' }
    const other = { id: 'google-sub-b', email: 'b@example.com' }
    const { registerArtifact } = await import('../lib/artifacts.js')
    await registerArtifact({ fileName, ownerId: owner.id, kind: 'generated-hwpx' })

    vi.resetModules()
    const [{ default: generatedRouter }, { default: historyRouter }] = await Promise.all([
      import('../routes/generated.js'),
      import('../routes/history.js')
    ])
    const ownerCookies = await createSessionCookie(owner)
    const otherCookies = await createSessionCookie(other)

    const ownerDownload = await dispatch(generatedRouter, {
      method: 'GET',
      url: `/generated/${encodeURIComponent(fileName)}`,
      cookies: ownerCookies
    })
    const otherDownload = await dispatch(generatedRouter, {
      method: 'GET',
      url: `/generated/${encodeURIComponent(fileName)}`,
      cookies: otherCookies
    })
    const anonymousDownload = await dispatch(generatedRouter, {
      method: 'GET',
      url: `/generated/${encodeURIComponent(fileName)}`
    })
    const ownerHistory = await dispatch(historyRouter, { method: 'GET', url: '/api/history', cookies: ownerCookies })
    const otherHistory = await dispatch(historyRouter, { method: 'GET', url: '/api/history', cookies: otherCookies })

    expect(ownerDownload).toMatchObject({ status: 200, filePath: path.join(generatedDirectory, fileName) })
    expect(otherDownload.status).toBe(404)
    expect(anonymousDownload.status).toBe(401)
    expect(ownerHistory.body.items.some((item) => item.fileName === fileName)).toBe(true)
    expect(otherHistory.body.items.some((item) => item.fileName === fileName)).toBe(false)
  })

  it('fails closed when protected metadata is corrupt but keeps local legacy access', async () => {
    const fileName = await createGeneratedFixture()
    await fs.mkdir(path.dirname(artifactMetadataPath(fileName)), { recursive: true })
    await fs.writeFile(artifactMetadataPath(fileName), '{not-json')

    vi.stubEnv('AUTH_MODE', 'protected')
    vi.resetModules()
    let artifacts = await import('../lib/artifacts.js')
    expect(await artifacts.authorizeArtifact(fileName, { id: 'google-sub-a' })).toBeNull()

    vi.stubEnv('AUTH_MODE', 'local')
    vi.resetModules()
    artifacts = await import('../lib/artifacts.js')
    expect(await artifacts.authorizeArtifact(fileName, null)).toMatchObject({ fileName })
  })

  it('does not serve non-document files from the generated directory', async () => {
    vi.stubEnv('AUTH_MODE', 'local')
    vi.resetModules()
    const fileName = await createGeneratedFixture('.json')
    const { default: generatedRouter } = await import('../routes/generated.js')

    const response = await dispatch(generatedRouter, {
      method: 'GET',
      url: `/generated/${encodeURIComponent(fileName)}`
    })

    expect(response.status).toBe(404)
  })

  it('registers converted output to the source owner before returning it', async () => {
    vi.stubEnv('AUTH_MODE', 'protected')
    vi.resetModules()
    const fileName = await createGeneratedFixture()
    const hwpName = fileName.replace(/\.hwpx$/, '.hwp')
    fixtureNames.add(hwpName)
    const owner = { id: 'google-sub-a', email: 'a@example.com' }
    const other = { id: 'google-sub-b', email: 'b@example.com' }
    let artifacts = await import('../lib/artifacts.js')
    await artifacts.registerArtifact({ fileName, ownerId: owner.id, kind: 'generated-hwpx' })
    vi.doMock('../services/hwpConvert.js', () => ({
      isHwpConverterAvailable: () => true,
      convertHwpxToHwp: async (_inputPath, outDir) => {
        const tempPath = path.join(outDir, `ownership-${crypto.randomUUID()}-temp.hwp`)
        await fs.writeFile(tempPath, 'converted')
        return tempPath
      }
    }))
    const { default: convertRouter } = await import('../routes/convertHwp.js')
    const ownerCookies = await createSessionCookie(owner)
    const otherCookies = await createSessionCookie(other)

    const denied = await dispatch(convertRouter, {
      method: 'POST',
      url: '/api/convert-hwp',
      body: { fileName },
      cookies: otherCookies
    })

    const conversion = await dispatch(convertRouter, {
      method: 'POST',
      url: '/api/convert-hwp',
      body: { fileName },
      cookies: ownerCookies
    })

    artifacts = await import('../lib/artifacts.js')
    expect(denied.status).toBe(404)
    expect(conversion).toMatchObject({ status: 200, body: { ok: true, fileName: hwpName } })
    expect(await artifacts.authorizeArtifact(hwpName, owner)).toMatchObject({ fileName: hwpName })
    expect(await artifacts.authorizeArtifact(hwpName, other)).toBeNull()
  })

  it('publishes an exported document only after durable owner registration', async () => {
    vi.stubEnv('AUTH_MODE', 'protected')
    vi.resetModules()
    const fileName = `ownership-${crypto.randomUUID()}.hwpx`
    fixtureNames.add(fileName)
    vi.doMock('../services/hwpxBuilder.js', () => ({
      buildHwpx: async ({ signal }) => {
        expect(signal.aborted).toBe(false)
        await fs.mkdir(generatedDirectory, { recursive: true })
        await fs.writeFile(path.join(generatedDirectory, fileName), 'synthetic export')
        return { fileName, downloadUrl: `/generated/${fileName}` }
      }
    }))
    const owner = { id: 'google-sub-a', email: 'a@example.com' }
    const [{ default: exportRouter }, { createSession }, { SESSION_COOKIE }] = await Promise.all([
      import('../routes/export.js'),
      import('../lib/session.js'),
      import('../lib/authGuard.js')
    ])
    const app = express()
    app.use(cookieParser())
    app.use(exportRouter)
    app.use((await import('../routes/generated.js')).default)
    const server = await new Promise((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening))
    })

    try {
      const form = new FormData()
      form.set('title', 'Ownership test')
      const cookie = `${SESSION_COOKIE}=${createSession(owner)}`
      const baseUrl = `http://127.0.0.1:${server.address().port}`
      const response = await fetch(`${baseUrl}/api/export-hwpx`, {
        method: 'POST',
        headers: { Cookie: cookie },
        body: form
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ ok: true, fileName })
      const download = await fetch(`${baseUrl}/generated/${fileName}`, { headers: { Cookie: cookie } })
      expect(download.status).toBe(200)
      expect(download.headers.get('cache-control')).toBe('private, no-store')
    } finally {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    }

    vi.resetModules()
    const artifacts = await import('../lib/artifacts.js')
    expect(await artifacts.authorizeArtifact(fileName, owner)).toMatchObject({ fileName })
    expect(await artifacts.authorizeArtifact(fileName, { id: 'google-sub-b' })).toBeNull()
  })
})
