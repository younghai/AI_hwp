import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { expect, it } from 'vitest'
import router from '../routes/export.js'
import { repoRoot, generatedDirectory } from '../lib/paths.js'
import { artifactMetadataPath } from '../lib/artifacts.js'

// Feed real multipart bytes to the mounted router without binding a TCP port.
async function post(url, form) {
  const request = new Request(new URL(url, 'http://localhost'), { method: 'POST', body: form })
  const bytes = Buffer.from(await request.arrayBuffer())
  const req = Object.assign(Readable.from([bytes]), {
    method: 'POST', url, originalUrl: url, cookies: {},
    headers: { ...Object.fromEntries(request.headers), 'content-length': String(bytes.length) }
  })
  return new Promise((resolve, reject) => {
    const res = Object.assign(new EventEmitter(), {
      statusCode: 200,
      status(code) { this.statusCode = code; return this },
      json(body) { this.emit('finish'); resolve({ status: this.statusCode, body }) }
    })
    router.handle(req, res, reject)
  })
}

it('maps a single-file upload, publishes one addressed change and rejects a stale source', async () => {
  const source = await fs.readFile(path.join(repoRoot, 'templates/samples/gonmun-contact-sample.hwpx'))
  const file = new File([source], 'sample.hwpx', { type: 'application/hwp+zip' })
  const analyze = new FormData()
  analyze.append('file', file)
  const { status, body } = await post('/api/form-cells', analyze)
  expect(status).toBe(200)
  const contacts = body.cells.filter((c) => c.label === '담당자')
  expect(contacts.map((c) => c.row)).toEqual([1, 2])
  const patch = { sourceHash: body.sourceHash, changes: [{ id: contacts[1].id, value: '사업지원팀' }] }
  const fill = new FormData()
  fill.append('sourceFile', file)
  fill.append('sourceMode', 'form-fill')
  fill.append('formPatch', JSON.stringify(patch))
  const result = await post('/api/export-hwpx', fill)
  expect(result.status).toBe(200)
  const output = path.join(generatedDirectory, result.body.fileName)
  try {
    expect(result.body.changedCells).toEqual([{ ...contacts[1], value: '사업지원팀' }])
    expect(result.body.verifiedCellCount).toBe(body.cells.length)
    expect(result.body.validation.ok).toBe(true)
    expect(result.body.previewUrl).toBe(result.body.downloadUrl)
    expect((await fs.readFile(output)).subarray(0, 4).toString('hex')).toBe('504b0304')
    await fs.access(artifactMetadataPath(result.body.fileName))
    fill.set('formPatch', JSON.stringify({ ...patch, sourceHash: 'stale' }))
    expect((await post('/api/export-hwpx', fill)).status).toBe(422)
  } finally {
    await fs.rm(output, { force: true })
    await fs.rm(artifactMetadataPath(result.body.fileName), { force: true })
  }
})
