import { afterEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import fs from 'node:fs/promises'
import http from 'node:http'
import { once } from 'node:events'
import os from 'node:os'
import path from 'node:path'

import { createProcessRunner } from '../lib/utils.js'
import { createBoundedMultipart } from '../lib/multipart.js'

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function listen(app) {
  const server = http.createServer(app)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  return { server, url: `http://127.0.0.1:${port}` }
}

function multipartApp(options) {
  const app = express()
  app.post('/upload', createBoundedMultipart(options), (req, res) => {
    res.json({
      ok: true,
      fileSize: req.file?.size,
      fileCount: Object.values(req.files || {}).flat().length
    })
  })
  return app
}

describe('bounded worker runner', () => {
  const runners = []

  afterEach(async () => {
    await Promise.all(runners.splice(0).map((runner) => runner.close()))
  })

  it('rejects work beyond the active and queued capacity with a safe 503 error', async () => {
    const runner = createProcessRunner({ maxSpawns: 1, maxQueued: 1, queueWaitMs: 1000, killGraceMs: 20 })
    runners.push(runner)
    const active = runner.runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 300)'], process.cwd())
    const queued = runner.runProcess(process.execPath, ['-e', 'process.exit(0)'], process.cwd())

    await expect(runner.runProcess(process.execPath, ['-e', 'process.exit(0)'], process.cwd())).rejects.toMatchObject({
      code: 'WORKER_BUSY',
      statusCode: 503
    })
    await expect(active).resolves.toMatchObject({ ok: true })
    await expect(queued).resolves.toMatchObject({ ok: true })
  })

  it('expires queued work with a safe 503 error', async () => {
    const runner = createProcessRunner({ maxSpawns: 1, maxQueued: 1, queueWaitMs: 30, killGraceMs: 20 })
    runners.push(runner)
    const active = runner.runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 200)'], process.cwd())

    await expect(runner.runProcess(process.execPath, ['-e', 'process.exit(0)'], process.cwd())).rejects.toMatchObject({
      code: 'WORKER_QUEUE_TIMEOUT',
      statusCode: 503
    })
    await active
  })

  it('removes aborted queued work without consuming the next slot', async () => {
    const runner = createProcessRunner({ maxSpawns: 1, maxQueued: 2, queueWaitMs: 1000, killGraceMs: 20 })
    runners.push(runner)
    const active = runner.runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 150)'], process.cwd())
    const controller = new AbortController()
    const aborted = runner.runProcess(process.execPath, ['-e', 'process.exit(2)'], process.cwd(), { signal: controller.signal })
    controller.abort()
    const next = runner.runProcess(process.execPath, ['-e', 'process.exit(0)'], process.cwd())

    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' })
    await expect(active).resolves.toMatchObject({ ok: true })
    await expect(next).resolves.toMatchObject({ ok: true })
  })

  it('aborts an active child and does not reuse its slot until close', async () => {
    const runner = createProcessRunner({ maxSpawns: 1, maxQueued: 1, queueWaitMs: 1000, killGraceMs: 300 })
    runners.push(runner)
    const controller = new AbortController()
    const startedAt = Date.now()
    const active = runner.runProcess(
      process.execPath,
      ['-e', "process.on('SIGTERM', () => setTimeout(() => process.exit(0), 100)); setInterval(() => {}, 1000)"],
      process.cwd(),
      { signal: controller.signal }
    )
    await delay(40)
    controller.abort()
    const next = runner.runProcess(process.execPath, ['-e', 'process.exit(0)'], process.cwd())

    await expect(active).rejects.toMatchObject({ name: 'AbortError' })
    await expect(next).resolves.toMatchObject({ ok: true })
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(100)
  })

  it('waits for a killed output-flooding child to close before reusing its slot', async () => {
    const runner = createProcessRunner({ maxSpawns: 1, maxQueued: 1, queueWaitMs: 1000, killGraceMs: 80 })
    runners.push(runner)
    const startedAt = Date.now()
    const active = runner.runProcess(
      process.execPath,
      ['-e', "process.on('SIGTERM', () => {}); process.stdout.write('x'.repeat(10000)); setInterval(() => {}, 1000)"],
      process.cwd(),
      { maxOutputBytes: 100 }
    )
    const next = runner.runProcess(process.execPath, ['-e', 'process.exit(0)'], process.cwd())

    await expect(active).resolves.toMatchObject({ ok: false, reason: 'output limit exceeded' })
    await expect(next).resolves.toMatchObject({ ok: true })
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(70)
  })
})

describe('bounded multipart parser', () => {
  const servers = []

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))))
  })

  it('rejects a chunked multipart body after the aggregate byte limit', async () => {
    const { server, url } = await listen(multipartApp({
      fileFields: [{ name: 'file', maxCount: 1, maxBytes: 1024 }],
      totalBytes: 160,
      maxConcurrent: 1,
      singleField: 'file'
    }))
    servers.push(server)
    const boundary = 'audit-boundary'
    const response = new Promise((resolve, reject) => {
      const req = http.request(`${url}/upload`, {
        method: 'POST',
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }
      }, (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => { body += chunk })
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }))
      })
      req.on('error', reject)
      req.write(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.hwpx"\r\nContent-Type: application/octet-stream\r\n\r\n`)
      req.write(Buffer.alloc(256, 1))
      req.end(`\r\n--${boundary}--\r\n`)
    })

    await expect(response).resolves.toMatchObject({ status: 413, body: { code: 'MULTIPART_TOO_LARGE' } })
  })

  it('enforces a smaller per-field file limit before retaining the full file', async () => {
    const { server, url } = await listen(multipartApp({
      fileFields: [
        { name: 'sourceFile', maxCount: 1, maxBytes: 1024 },
        { name: 'diagramImages', maxCount: 2, maxBytes: 32 }
      ],
      totalBytes: 4096,
      maxConcurrent: 1
    }))
    servers.push(server)
    const form = new FormData()
    form.append('diagramImages', new Blob([Buffer.alloc(64)]), 'diagram.png')

    const response = await fetch(`${url}/upload`, { method: 'POST', body: form })
    expect(response.status).toBe(413)
    await expect(response.json()).resolves.toMatchObject({ code: 'MULTIPART_FILE_TOO_LARGE' })
  })

  it('rejects large numeric field indexes before object expansion', async () => {
    const { server, url } = await listen(multipartApp({
      fileFields: [{ name: 'file', maxCount: 1, maxBytes: 1024 }],
      totalBytes: 4096,
      maxConcurrent: 1,
      singleField: 'file'
    }))
    servers.push(server)
    const form = new FormData()
    form.append('metadata[999999]', 'x')

    const response = await fetch(`${url}/upload`, { method: 'POST', body: form })
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({ code: 'LIMIT_FIELD_ARRAY_INDEX' })
  })

  it('rejects a concurrent parser immediately with 503', async () => {
    const { server, url } = await listen(multipartApp({
      fileFields: [{ name: 'file', maxCount: 1, maxBytes: 1024 }],
      totalBytes: 4096,
      maxConcurrent: 1,
      singleField: 'file'
    }))
    servers.push(server)
    const boundary = 'slow-boundary'
    const slow = http.request(`${url}/upload`, {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }
    })
    slow.on('error', () => {})
    slow.write(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="slow.hwpx"\r\n\r\n`)
    await delay(20)

    const form = new FormData()
    form.append('file', new Blob(['ok']), 'ok.hwpx')
    const response = await fetch(`${url}/upload`, { method: 'POST', body: form })
    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({ code: 'MULTIPART_BUSY' })
    slow.destroy()
    await delay(20)

    const retryForm = new FormData()
    retryForm.append('file', new Blob(['ok']), 'retry.hwpx')
    const retry = await fetch(`${url}/upload`, { method: 'POST', body: retryForm })
    expect(retry.status).toBe(200)
  })

  it('holds admission while parsed file buffers are retained by the handler', async () => {
    let finishFirst
    let handlerStarted
    const started = new Promise((resolve) => { handlerStarted = resolve })
    const app = express()
    const middleware = createBoundedMultipart({
      fileFields: [{ name: 'file', maxCount: 1, maxBytes: 1024 }],
      totalBytes: 4096,
      maxConcurrent: 1,
      singleField: 'file'
    })
    app.post('/upload', middleware, (_req, res) => {
      handlerStarted()
      finishFirst = () => res.json({ ok: true })
    })
    const { server, url } = await listen(app)
    servers.push(server)
    const firstForm = new FormData()
    firstForm.append('file', new Blob(['first']), 'first.hwpx')
    const first = fetch(`${url}/upload`, { method: 'POST', body: firstForm })
    await started

    const secondForm = new FormData()
    secondForm.append('file', new Blob(['second']), 'second.hwpx')
    const second = await fetch(`${url}/upload`, { method: 'POST', body: secondForm })
    expect(second.status).toBe(503)

    finishFirst()
    await expect(first).resolves.toMatchObject({ status: 200 })
  })
})

describe('converter cancellation cleanup', () => {
  afterEach(() => {
    vi.doUnmock('fs')
    vi.doUnmock('child_process')
    vi.doUnmock('../lib/utils.js')
    vi.resetModules()
  })

  it('removes a partially written converter output before rethrowing abort', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'converter-abort-'))
    let partialOutput
    vi.doMock('fs', () => ({ existsSync: () => true }))
    vi.doMock('child_process', async () => {
      const actual = await vi.importActual('child_process')
      return { ...actual, spawnSync: () => ({ status: 0 }) }
    })
    vi.doMock('../lib/utils.js', () => ({
      runProcess: vi.fn(async (_command, args) => {
        partialOutput = args.at(-1)
        await fs.writeFile(partialOutput, 'partial converter output')
        const error = new Error('request aborted')
        error.name = 'AbortError'
        error.code = 'ABORT_ERR'
        throw error
      })
    }))
    vi.resetModules()
    const { extractMarkdown } = await import('../services/hwpConvert.js')

    try {
      await expect(extractMarkdown(path.join(directory, 'input.hwp'), directory)).rejects.toMatchObject({
        name: 'AbortError',
        code: 'ABORT_ERR'
      })
      await expect(fs.access(partialOutput)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await fs.rm(directory, { recursive: true, force: true })
    }
  })
})
